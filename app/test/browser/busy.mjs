// A busy testnet in the console: while the test says so, /api/state answers
// with the error RPC gives when it is overloaded. An account already on screen
// must keep its numbers and say "Retrying"; an account that cannot be read at
// first must say so with its owner buttons off, until a read works. Owner and
// wallet requests are intercepted (see cdp.mjs), so nothing is signed or sent.
//
//   node test/browser/busy.mjs [base-url]      (default http://localhost:4000)
import { consoleInfo, launch, reporter } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check } = r;
let page;
try {
  const { account: TRY } = await consoleInfo(base);
  console.log(`${base}: ${TRY}`);
  let busy = false;
  let failed = 0;
  page = await launch({
    patterns: ["*/api/state*"],
    handle: () => {
      if (!busy) return null;
      failed++;
      return { code: 400, body: { error: "preflight queue full; retry later" } };
    },
  });
  const { js, until, text } = page;
  const go = (path) => page.go(base + path);

  // 1. An account on screen, then a busy RPC.
  await go(`/console/?account=${TRY}`);
  check(await until(`/\\d/.test(document.getElementById("tiles").innerText) && !document.getElementById("tiles").innerText.includes("Loading")`, 30000), "account loads", await text("#tiles"));
  await until(`!document.getElementById("status").innerText.includes("syncing")`, 120000);
  const tilesBefore = await text("#tiles");
  busy = true;
  check(await until(`document.getElementById("status").innerText.includes("Retrying")`, 20000), "busy RPC: status says Retrying", await text("#status"));
  check(failed > 0, "busy RPC: the state request did fail", failed);
  check(!(await text("#account-pick")).includes("Could not open"), "busy RPC: no 'Could not open' while data is on screen", await text("#account-pick"));
  check((await text("#tiles")) === tilesBefore, "busy RPC: the tiles keep the last good numbers", await text("#tiles"));
  check(await js(`!document.getElementById("freeze")?.disabled`), "busy RPC: owner buttons stay on");
  busy = false;
  check(await until(`/Active|Frozen/.test(document.getElementById("status").innerText)`, 30000), "RPC back: status shows the account state again", await text("#status"));

  // 2. The very first load fails: an error with no owner buttons, until a load works.
  busy = true;
  await go(`/console/?account=${TRY}`);
  check(await until(`document.getElementById("account-pick").innerText.includes("Could not open")`, 20000), "first load fails: says Could not open", await text("#account-pick"));
  check(await js(`[...document.querySelectorAll("#freeze, #unfreeze, #money button, #grant button")].every((b) => b.disabled)`), "first load fails: owner buttons are off");
  busy = false;
  check(await until(`/Active|Frozen/.test(document.getElementById("status").innerText)`, 30000), "next load works: account shown", await text("#status"));
  check(await js(`[...document.querySelectorAll("#freeze, #money button")].every((b) => !b.disabled)`), "next load works: owner buttons are back on");
  check(page.calls.length === 0, "no owner or wallet request was made", JSON.stringify(page.calls));
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : "ALL PASS");
  process.exit(r.failures ? 1 : 0);
}
