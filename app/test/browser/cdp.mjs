// A small Chrome DevTools Protocol driver for the browser tests. It starts
// headless Chrome with a throwaway profile and opens one page.
//
// Owner and wallet requests never reach the console: every /api/owner/* and
// /api/wallet/* request is answered here (CDP Fetch domain) before the first
// page loads, with a made-up transaction hash, and recorded in page.calls.
// So a test can click Freeze, Grant or Revoke, and nothing is signed or sent.
//
// Needs Node 22 (fetch, WebSocket) and Chrome, Chromium or Edge. Set CHROME to
// the browser's path if it is not found.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Chrome's path: $CHROME, else the usual install places on Windows, macOS and Linux. */
export function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const places = [];
  for (const dir of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean)) {
    places.push(join(dir, "Google", "Chrome", "Application", "chrome.exe"), join(dir, "Microsoft", "Edge", "Application", "msedge.exe"));
  }
  places.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium");
  for (const dir of (process.env.PATH || "").split(delimiter).filter(Boolean)) {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) places.push(join(dir, name));
  }
  const found = places.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found: set CHROME to the path of Chrome, Chromium or Edge");
  return found;
}

/** PASS / FAIL / SKIP lines, counted. */
export function reporter() {
  const r = { failures: 0, skipped: 0 };
  r.check = (ok, label, extra = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && extra !== "" ? `  -> ${String(extra).slice(0, 300)}` : ""}`);
    if (!ok) r.failures++;
    return ok;
  };
  r.skip = (label, why) => {
    console.log(`SKIP  ${label} (${why})`);
    r.skipped++;
  };
  return r;
}

/** What the console says about itself: the shared test account and whether it signs for it. */
export async function consoleInfo(base) {
  let config;
  for (let i = 0; i < 60 && !config; i++) { // a console that is still starting gets 30 seconds
    try { config = await (await fetch(`${base}/api/config`)).json(); } catch { await sleep(500); }
  }
  if (!config) throw new Error(`no console answers at ${base}: start one with npm run explorer`);
  const account = config.tryAccount;
  let state;
  for (let tries = 1; ; tries++) { // a busy testnet gets 3 more tries, 20 seconds apart
    state = await fetch(`${base}/api/state?account=${account}`).then((r) => r.json()).catch((e) => ({ error: `no answer (${e.message})` }));
    if (!state.error || tries > 3 || !/preflight|queue full|retry later|timed? ?out|too many requests|\b(429|502|503|504)\b|busy|unavailable|no answer|could not reach testnet/i.test(state.error)) break;
    console.log(`(${base}: ${state.error}; trying again in 20 seconds)`);
    await sleep(20000);
  }
  if (state.error) throw new Error(`the console could not read ${account}: ${state.error}`);
  return { config, account, signing: Boolean(config.trySigning), state, local: /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(`${base}/`) };
}

/**
 * Delete throwaway profiles that earlier tests could not remove, and return
 * how many are left. Only Windows needs this: there Chrome can take minutes
 * to let go of a profile's files after it closes. A profile in use keeps its
 * lockfile open, so deleting that file fails and the profile is left alone;
 * one changed in the last 5 seconds may be another run's, still starting.
 * With `wait`, keeps trying for up to that many milliseconds.
 */
export async function sweepProfiles({ wait = 0 } = {}) {
  if (process.platform !== "win32") return 0;
  const list = () => { try { return readdirSync(tmpdir()).filter((n) => n.startsWith("revoke-browser-")); } catch { return []; } };
  for (const end = Date.now() + wait; ; await sleep(5000)) {
    for (const name of list()) {
      const dir = join(tmpdir(), name);
      try {
        if (Date.now() - statSync(dir).mtimeMs < 5000) continue;
        rmSync(join(dir, "lockfile"), { force: true }); // throws while its Chrome runs
        rmSync(dir, { recursive: true, force: true });
      } catch {} // still in use: try again later
    }
    const left = list().length;
    if (!left || Date.now() >= end) return left;
  }
}

/**
 * Start Chrome and open a page. `handle(params)` may answer other requests
 * matched by `patterns` (return { code, body, type }) or let them through
 * (return nothing).
 */
export async function launch({ patterns = [], handle } = {}) {
  await sweepProfiles();
  const profile = mkdtempSync(join(tmpdir(), "revoke-browser-"));
  const args = [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1280,900", "about:blank",
  ];
  if (process.getuid?.() === 0) args.unshift("--no-sandbox"); // Chrome refuses to run as root otherwise
  const chrome = spawn(findChrome(), args, { stdio: "ignore" });

  // Chrome writes the port it picked to DevToolsActivePort.
  let port = 0;
  for (let i = 0; i < 150 && !port; i++) {
    try { port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch {}
    if (!port) await sleep(100);
  }
  if (!port) throw new Error("Chrome did not start");
  let target;
  for (let i = 0; i < 60 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page"); } catch {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error("Chrome opened no page");

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, no) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", no, { once: true }); });
  let id = 0;
  const pending = new Map();
  const handlers = {};
  const page = { calls: [], errors: [], handlers };
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method && handlers[m.method]) handlers[m.method](m.params);
  });
  const send = (page.send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  }));
  const fulfill = (requestId, code, body, type = "application/json") => send("Fetch.fulfillRequest", {
    requestId, responseCode: code, responseHeaders: [{ name: "content-type", value: type }],
    body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)).toString("base64"),
  });

  /** What an intercepted owner or wallet request gets back; a test may replace it ({ status, body } for an error). */
  page.reply = () => ({ tx: "cd".repeat(32) });
  handlers["Fetch.requestPaused"] = async (p) => {
    const url = new URL(p.request.url);
    if (/^\/api\/(owner|wallet)\//.test(url.pathname)) {
      let body = p.request.postData;
      try { body = body && JSON.parse(body); } catch {}
      page.calls.push({ path: url.pathname, body, header: p.request.headers["x-revoke-console"] ?? p.request.headers["X-Revoke-Console"] });
      const r = page.reply(url.pathname, body);
      return r?.status ? fulfill(p.requestId, r.status, r.body) : fulfill(p.requestId, 200, r);
    }
    const answer = handle ? await handle(p) : null;
    if (answer) return fulfill(p.requestId, answer.code ?? 200, answer.body, answer.type);
    return send("Fetch.continueRequest", { requestId: p.requestId });
  };
  await send("Fetch.enable", { patterns: [
    { urlPattern: "*/api/owner/*", requestStage: "Request" },
    { urlPattern: "*/api/wallet/*", requestStage: "Request" },
    ...patterns.map((urlPattern) => ({ urlPattern, requestStage: "Request" })),
  ] });

  handlers["Runtime.exceptionThrown"] = (p) => page.errors.push(`exception: ${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text}`);
  handlers["Runtime.consoleAPICalled"] = (p) => { if (p.type === "error") page.errors.push(`console.error: ${p.args.map((a) => a.value ?? a.description).join(" ")}`); };
  await send("Runtime.enable");
  await send("Page.enable");

  /** Evaluate an expression in the page and return its value. */
  page.js = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${expression.slice(0, 60)}: ${r.exceptionDetails.text}`);
    return r.result.value;
  };
  /** Wait until an expression is true; false after `ms`. */
  page.until = async (expr, ms = 15000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (await page.js(expr).catch(() => false)) return true;
      await sleep(250);
    }
    return false;
  };
  page.text = (selector) => page.js(`(document.querySelector(${JSON.stringify(selector)})?.innerText || "")`);
  /** Load `url` and wait for its load event (at most 20 seconds). */
  page.go = async (url) => {
    const loaded = new Promise((r) => (handlers["Page.loadEventFired"] = r));
    await send("Page.navigate", { url });
    await Promise.race([loaded, sleep(20000)]);
    await sleep(400);
  };
  /** Click something that loads a new page, and wait for it. */
  page.clickNav = async (selector) => {
    const loaded = new Promise((r) => (handlers["Page.loadEventFired"] = r));
    await page.js(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await Promise.race([loaded, sleep(20000)]);
    await sleep(400);
  };
  page.size = (width, height, mobile = false) =>
    send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  /** With SHOTS=<folder> set, save a screenshot of the top of the page there. */
  page.shot = async (name, height) => {
    if (!process.env.SHOTS) return;
    mkdirSync(process.env.SHOTS, { recursive: true });
    const width = await page.js("innerWidth");
    const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height: height || (await page.js("innerHeight")), scale: 1 } });
    writeFileSync(join(process.env.SHOTS, `${name}.png`), Buffer.from(data, "base64"));
  };
  page.close = async () => {
    const exited = new Promise((r) => (chrome.exitCode !== null ? r() : chrome.once("exit", r)));
    // Ask Chrome to close itself first, so it can let go of the profile's
    // files. (On some Windows machines that still takes minutes: then the
    // profile stays, and the next test run deletes it.)
    try { ws.send(JSON.stringify({ id: ++id, method: "Browser.close" })); } catch {}
    if (process.platform !== "win32") await Promise.race([exited, sleep(5000)]);
    // Windows refuses to delete files still in use, so trying is the test.
    const removed = async (ms) => {
      for (const end = Date.now() + ms; existsSync(profile) && Date.now() < end; await sleep(250)) {
        try { rmSync(profile, { recursive: true, force: true }); } catch {}
      }
      return !existsSync(profile);
    };
    let gone = await removed(5000);
    if (chrome.exitCode === null) { // not closed: end the whole process tree
      if (process.platform === "win32") {
        try { execFileSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
      }
      chrome.kill();
    }
    try { ws.close(); } catch {}
    if (!gone) gone = await removed(5000);
    if (!gone) console.log(`note: Chrome is still closing, so ${profile} stays for now (the next test run deletes it)`);
  };
  return page;
}
