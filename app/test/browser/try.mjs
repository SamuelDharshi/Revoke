// Try as demo in headless Chrome: the landing page's buttons and live line, the
// console's three ways in, try mode (banner, labels, Exit), who signs an owner
// action, merchant names, the other pages, phone widths, and a bad remembered
// account. Owner and wallet requests are intercepted (see cdp.mjs).
//
//   node test/browser/try.mjs [base-url]      (default http://localhost:4000)
import { consoleInfo, launch, reporter } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check } = r;
let page;
try {
  const { account: TRY, signing } = await consoleInfo(base);
  console.log(`${base}: Try as demo opens ${TRY}, ${signing ? "with this console's own test key" : "view only"}`);
  page = await launch();
  const { js, until, text, clickNav, shot } = page;
  const open = (path) => page.go(base + path);
  /** Every visible "demo" must be part of "Try as demo". */
  const strayDemo = () => js(`(() => {
    const t = document.body.innerText;
    const all = (t.match(/demo/gi) || []).length, ok = (t.match(/try as demo/gi) || []).length;
    if (all === ok) return "";
    return [...t.matchAll(/.{0,40}demo.{0,40}/gi)].map((m) => m[0]).filter((s) => !/try as demo/i.test(s)).join(" | ");
  })()`);
  await page.size(1280, 900);

  // A. Landing page.
  await open("/");
  await js(`localStorage.clear(); sessionStorage.clear()`);
  await open("/");
  const hero = await js(`[...document.querySelectorAll(".hero .btn-row a")].map((a) => [a.textContent.trim(), a.getAttribute("href")])`);
  check(hero[0]?.[0] === "Try as demo" && hero[0]?.[1] === "/console/?try=1", "landing: first hero button is Try as demo -> /console/?try=1", JSON.stringify(hero));
  check(hero[1]?.[0] === "Create your account", "landing: second hero button is Create your account", JSON.stringify(hero));
  // A fresh console indexes the account's history first: allow it time.
  check(await until(`document.getElementById("live").innerText.includes("shared test account")`, 60000), "landing: live line follows the shared test account", await text("#live"));
  check(await until(`document.getElementById("live").innerText.includes(${JSON.stringify(TRY.slice(0, 6))})`), "landing: live line links the account", await text("#live"));
  check(await until(`!document.getElementById("live").innerText.includes("syncing")`, 120000), "landing: history synced (no syncing note left)", await text("#live"));
  check(!(await strayDemo()), "landing: no 'demo' except 'Try as demo'", await strayDemo());
  const liveLine = await text("#live");
  const landing = { agents: Number(liveLine.match(/(\d+) agents? with an allowance/)?.[1]), payments: Number(liveLine.match(/(\d+) payments indexed/)?.[1]) };
  await shot("landing_hero");

  // B. Console with no account open: the chooser.
  await open("/console/");
  check(await until(`document.getElementById("status").innerText.includes("No account open")`), "chooser: status says No account open", await text("#status"));
  const tiles = await text("#chooser");
  check(tiles.includes("Connect wallet") && tiles.includes("Create your account") && tiles.includes("Try as demo"), "chooser: three ways in", tiles);
  check(await js(`document.getElementById("tiles").offsetParent === null && document.getElementById("freeze").offsetParent === null`), "chooser: the account's sections are hidden");
  check((await text("#account-pick")).includes("No account open"), "chooser: account line says so", await text("#account-pick"));
  check(await js(`["freeze","unfreeze","fund","withdraw"].every((i) => document.getElementById(i).disabled)`), "chooser: owner buttons switched off");
  check(!(await strayDemo()), "chooser: no 'demo' except 'Try as demo'", await strayDemo());
  await shot("console_chooser", 560);

  // B2. Console sub-pages with no account open.
  await open("/console/agents.html");
  check(await until(`!!document.querySelector("#chooser")`), "agents, no account: the choice is shown", await text("#account-pick"));
  check(await js(`document.getElementById("agents").offsetParent === null && document.getElementById("grant").offsetParent === null`), "agents, no account: empty table and form hidden");
  await open("/console/activity.html");
  check(await until(`!!document.querySelector("#chooser")`), "activity, no account: the choice is shown");
  check(await js(`document.getElementById("spends").offsetParent === null && document.getElementById("deals").offsetParent === null`), "activity, no account: empty tables hidden");
  await open("/console/start.html");
  check(await until(`document.getElementById("status").innerText.includes("No account open")`), "how-to, no account: status says so");
  check(await js(`!document.querySelector("#chooser") && document.getElementById("owner").offsetParent !== null`), "how-to, no account: instructions stay readable");
  check(await js(`!/Loading/.test(document.body.innerText)`), "sub-pages, no account: no stuck Loading text");
  await open("/console/");

  // C. Try as demo from the chooser.
  await clickNav(`#chooser a[href$="?try=1"]`);
  check(await until(`location.search.includes("account=${TRY}") && !location.search.includes("try=")`), "try: URL names the account, try flag gone", await js("location.href"));
  check(await js(`localStorage.getItem("revoke-account") === "${TRY}"`), "try: account remembered");
  check(await until(`!!document.querySelector("#account-pick .try-note")`), "try: banner shown");
  const note = await text("#account-pick .try-note");
  if (signing) check(note.includes("shared test account") && note.includes("own test key") && note.includes("Exit"), "try: banner says the console signs with its own test key", note);
  else check(note.includes("view only") && note.includes("holds no key") && note.includes("Exit"), "try: banner says view only", note);
  check(await until(`/Active|Frozen/.test(document.getElementById("status").innerText)`), "try: status shows the account state", await text("#status"));
  const opts = await js(`[...document.querySelectorAll("#account-select option")].map((o) => o.textContent)`);
  check(opts.some((o) => o.includes("Try as demo")) && !opts.some((o) => /your account/.test(o) && o.includes(TRY.slice(0, 6))),
    "try: picker labels it Try as demo, never 'your account'", JSON.stringify(opts));
  check(await until(`!document.getElementById("tiles").innerText.includes("Loading")`), "try: tiles loaded", await text("#tiles"));
  check(await until(`!document.getElementById("status").innerText.includes("syncing")`, 120000), "try: history synced (no syncing note left)", await text("#status"));
  const tileNum = (label) => js(`Number([...document.querySelectorAll("#tiles .tile")].find((t) => t.querySelector(".k")?.textContent === ${JSON.stringify(label)})?.querySelector(".v")?.textContent)`);
  const consoleNums = { agents: await tileNum("Agents with an allowance"), payments: await tileNum("Payments indexed") };
  check(landing.agents === consoleNums.agents && landing.agents > 0, "try: landing and console agree on agents with an allowance", JSON.stringify({ landing, console: consoleNums }));
  check(landing.payments === consoleNums.payments, "try: landing and console agree on payments indexed", JSON.stringify({ landing, console: consoleNums }));
  check(!(await strayDemo()), "try: no 'demo' except 'Try as demo'", await strayDemo());
  await shot(`console_try_${signing ? "signing" : "viewonly"}`, 620);

  // D. Who signs a freeze (intercepted: nothing is sent).
  page.calls.length = 0;
  await js(`document.getElementById("freeze").click()`);
  await new Promise((res) => setTimeout(res, 200));
  if (signing) {
    check(await js(`document.getElementById("freeze").textContent.includes("Click again")`), "freeze: asks for a second click");
    await js(`document.getElementById("freeze").click()`);
    check(await until(`document.getElementById("toast").innerText.includes("confirmed")`), "freeze: confirmed (intercepted)", await text("#toast"));
    const c = page.calls.find((x) => x.path === "/api/owner/freeze");
    check(c && c.body.account === TRY, "freeze: console route with the shared account", JSON.stringify(page.calls));
    check((await text("#toast")).includes("signed by this console's test key"), "freeze: toast names the console's test key", await text("#toast"));
  } else {
    check(await until(`document.getElementById("toast").innerText.includes("view only")`), "freeze: refused at once, view only", await text("#toast"));
    check(!(await js(`document.getElementById("freeze").textContent.includes("Click again")`)), "freeze: no confirm step when nobody can sign");
    check(page.calls.length === 0, "freeze: nothing sent", JSON.stringify(page.calls));
  }

  // E. Other pages keep the account and the banner, and name the console's own merchants.
  await clickNav(`a[href^="/console/agents.html"]`);
  check(await js(`location.search.includes("account=${TRY}")`), "agents page: account carried in the link", await js("location.href"));
  check(await until(`!!document.querySelector("#account-pick .try-note")`), "agents page: banner shown");
  check(await until(`[...document.querySelectorAll("#agents td")].some((td) => /Merchant [AB]/.test(td.innerText))`),
    "agents page: allowed merchants shown by name", await text("#agents"));
  check(await js(`[...document.querySelectorAll("#agents td span[title]")].some((s) => /^G[A-Z2-7]{55}$/.test(s.title))`), "agents page: full merchant address in the tooltip");
  check(!(await strayDemo()), "agents page: no 'demo' except 'Try as demo'", await strayDemo());
  await open("/console/activity.html");
  check(await until(`!!document.querySelector("#account-pick .try-note")`), "activity page: remembered account, banner shown");
  if (landing.payments > 0) {
    check(await until(`[...document.querySelectorAll("#spends td")].some((td) => /Merchant [AB]/.test(td.innerText))`), "activity page: payments name their merchant", await text("#spends"));
  } else r.skip("activity page: payments name their merchant", "no payments in the window RPC keeps");
  check(!(await strayDemo()), "activity page: no 'demo' except 'Try as demo'", await strayDemo());
  await open("/console/start.html");
  check(!(await strayDemo()), "how-to page: no 'demo' except 'Try as demo'", await strayDemo());
  await open("/console/create.html");
  check(!(await strayDemo()), "create page: no 'demo' except 'Try as demo'", await strayDemo());

  // F. Phone widths.
  for (const [w, h] of [[390, 844], [360, 800], [320, 800]]) {
    await page.size(w, h, true);
    await open("/");
    check(await js(`document.documentElement.scrollWidth <= innerWidth`), `phone ${w}px: landing has no sideways scroll`, await js(`document.documentElement.scrollWidth`));
    await open("/console/");
    await until(`!!document.querySelector("#account-pick .try-note")`);
    check(await js(`document.documentElement.scrollWidth <= innerWidth`), `phone ${w}px: no sideways scroll in try mode`, await js(`document.documentElement.scrollWidth`));
    if (w === 390) await shot(`phone_try_${signing ? "signing" : "viewonly"}`, 844);
  }
  await page.size(1280, 900);

  // G. Exit goes back to the chooser.
  await open("/console/");
  await until(`!!document.querySelector("[data-exit-try]")`);
  await clickNav(`[data-exit-try]`);
  check(await js(`location.pathname === "/console/" && !location.search`), "exit: back to /console/", await js("location.href"));
  check(await js(`localStorage.getItem("revoke-account") === null`), "exit: remembered account cleared");
  check(await until(`document.getElementById("status").innerText.includes("No account open")`), "exit: chooser shown", await text("#status"));

  // H. A bad remembered account offers a way out.
  await js(`localStorage.setItem("revoke-account", "C" + "A".repeat(55))`);
  await open("/console/");
  check(await until(`!!document.querySelector("#account-pick [data-exit-try]")`), "bad account: offers Choose another account", await text("#account-pick"));
  await js(`localStorage.clear()`);

  check(page.errors.length === 0, "no exceptions or console errors", page.errors.join(" | "));
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : `ALL PASS${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
  process.exit(r.failures ? 1 : 0);
}
