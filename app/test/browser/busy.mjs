// A busy testnet in the console: while the test says so, /api/state answers
// with an error, such as the one RPC gives when it is overloaded. An account
// already on screen must keep its numbers and say "Retrying". An account not
// yet on screen must keep its owner buttons off until a read works: with a busy
// testnet it says so, and after a minute shows the error, still trying; with an
// error that will not pass it says "Could not open" at once. Owner and wallet
// requests are intercepted (see cdp.mjs), so nothing is signed or sent.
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
  const QUEUE_FULL = "preflight queue full; retry later";
  let busy = null; // while set, the error /api/state answers with
  let failed = 0;
  page = await launch({
    patterns: ["*/api/state*"],
    handle: () => {
      if (!busy) return null;
      failed++;
      return { code: 400, body: { error: busy } };
    },
  });
  const ownerOff = `[...document.querySelectorAll("#freeze, #unfreeze, #money button, #grant button")].every((b) => b.disabled)`;
  const { js, until, text } = page;
  const go = (path) => page.go(base + path);

  // 1. An account on screen, then a busy RPC.
  await go(`/console/?account=${TRY}`);
  check(await until(`/\\d/.test(document.getElementById("tiles").innerText) && !document.getElementById("tiles").innerText.includes("Loading")`, 30000), "account loads", await text("#tiles"));
  await until(`!document.getElementById("status").innerText.includes("syncing")`, 120000);
  const tilesBefore = await text("#tiles");
  busy = QUEUE_FULL;
  check(await until(`document.getElementById("status").innerText.includes("Retrying")`, 20000), "busy RPC: status says Retrying", await text("#status"));
  check(failed > 0, "busy RPC: the state request did fail", failed);
  check(!(await text("#account-pick")).includes("Could not open"), "busy RPC: no 'Could not open' while data is on screen", await text("#account-pick"));
  check((await text("#tiles")) === tilesBefore, "busy RPC: the tiles keep the last good numbers", await text("#tiles"));
  check(await js(`!document.getElementById("freeze")?.disabled`), "busy RPC: owner buttons stay on");
  busy = null;
  check(await until(`/Active|Frozen/.test(document.getElementById("status").innerText)`, 30000), "RPC back: status shows the account state again", await text("#status"));

  // 2. A busy testnet at the very first load: says so with no owner buttons,
  //    after a minute shows the error and keeps trying, until a load works.
  busy = QUEUE_FULL;
  await go(`/console/?account=${TRY}`);
  check(await until(`document.getElementById("status").innerText.includes("Retrying")`, 20000), "first load busy: status says Retrying", await text("#status"));
  check((await text("#account-pick")).includes("testnet is busy, trying again"), "first load busy: says testnet is busy, trying again", await text("#account-pick"));
  check(/testnet is busy/i.test(await text("#tiles")), "first load busy: the tiles say testnet is busy", await text("#tiles")); // tile labels are upper case
  check(await js(ownerOff), "first load busy: owner buttons are off");
  check(await until(`document.getElementById("account-pick").innerText.includes("Could not open")`, 80000), "busy for a minute: shows the error", await text("#account-pick"));
  check((await text("#account-pick")).includes("Still trying every few seconds") && (await text("#status")).includes("still trying"),
    "busy for a minute: says it is still trying", `${await text("#status")} | ${await text("#account-pick")}`);
  check(await js(`!!document.querySelector("#account-pick [data-exit-try]") && ${ownerOff}`), "busy for a minute: offers another account, owner buttons still off");
  busy = null;
  check(await until(`/Active|Frozen/.test(document.getElementById("status").innerText)`, 30000), "next load works: account shown", await text("#status"));
  check(await js(`[...document.querySelectorAll("#freeze, #money button")].every((b) => !b.disabled)`), "next load works: owner buttons are back on");

  // 3. An error that will not pass: "Could not open" at once, no owner buttons, until a load works.
  busy = `${TRY} does not run the Revoke account code this console uses`;
  await go(`/console/?account=${TRY}`);
  check(await until(`document.getElementById("account-pick").innerText.includes("Could not open")`, 20000), "unreadable account: says Could not open at once", await text("#account-pick"));
  check(!/Retrying|still trying/.test(await text("#status")), "unreadable account: no Retrying for an error that will not pass", await text("#status"));
  check(await js(ownerOff), "unreadable account: owner buttons are off");
  busy = null;
  check(await until(`/Active|Frozen/.test(document.getElementById("status").innerText)`, 30000), "unreadable account: shown once a read works", await text("#status"));
  check(page.calls.length === 0, "no owner or wallet request was made", JSON.stringify(page.calls));
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : "ALL PASS");
  process.exit(r.failures ? 1 : 0);
}
