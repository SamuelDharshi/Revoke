// Live payments in headless Chrome, on a console that makes them: the live
// site, or a copy run with its hosted keys. Unlike the other suites, this one
// spends real testnet money from the live site's own account: 0.1 XLM for the
// weather on the landing page and 0.2 XLM for a headline in the console, both
// within the allowance its contract enforces. It also asks for two payments
// the contract refuses, where no money moves. Each result is checked on the
// page, the paid ones on Horizon too, and in the console's payments table.
// Owner and wallet requests stay intercepted (see cdp.mjs).
//
//   node test/browser/live.mjs https://revoke-stellar.vercel.app
import { consoleInfo, launch, reporter, sleep } from "./cdp.mjs";

const HORIZON = "https://horizon-testnet.stellar.org";
const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check, skip } = r;
let page;

/** A transaction and its money movements from Horizon, waiting for Horizon to catch up. */
async function onHorizon(hash) {
  for (let i = 0; i < 15; i++) {
    const tx = await fetch(`${HORIZON}/transactions/${hash}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    if (tx) {
      const ops = await fetch(`${HORIZON}/transactions/${hash}/operations`).then((x) => x.json()).catch(() => ({}));
      return { tx, moves: (ops._embedded?.records || []).flatMap((o) => o.asset_balance_changes || []) };
    }
    await sleep(2000);
  }
  return { tx: null, moves: [] };
}

try {
  const { config } = await consoleInfo(base);
  const live = config.live;
  if (!live) {
    skip("live payments", "this console makes none: only the live site, or a copy with its hosted keys, does");
  } else {
    console.log(`${base}: live payments from ${live.account}, agent ${live.agent.slice(0, 6)}…`);
    const name = (n) => Object.entries(config.merchantNames || {}).find(([, v]) => v === n)?.[0];
    const [merchantA, merchantB] = [name("Merchant A"), name("Merchant B")];
    page = await launch();
    const { js, until, text } = page;
    await page.size(1280, 900);
    const allLocked = (scope) => js(`[...document.querySelectorAll("${scope} [data-live-pay]")].every((b) => b.disabled)`);

    /**
     * Click a live button and wait for the result line. If the agent is busy
     * paying for someone else, or the rate limit (3 a minute, shared by every
     * visitor) refuses a payment that should go through, wait and try again.
     */
    async function pay(scope, id, resultText, { shouldPay }) {
      for (let attempt = 1; ; attempt++) {
        const before = await resultText();
        await js(`document.querySelector('${scope} [data-live-pay="${id}"]').click()`);
        await sleep(150);
        const locked = await allLocked(scope);
        await until(`(${resultText.src})() !== ${JSON.stringify(before)} && !/Paying:/.test((${resultText.src})())`, 120000);
        const out = await resultText();
        const retry = /paying for someone else/.test(out) ? 8000 : shouldPay && /rate limit/.test(out) ? 65000 : 0;
        if (retry && attempt < 3) {
          console.log(`      ${id}: "${out.slice(0, 80)}", trying again in ${retry / 1000}s`);
          await sleep(retry);
          continue;
        }
        return { out, locked };
      }
    }
    const landingOut = Object.assign(() => js(`document.getElementById("live-try-out").innerText`), { src: `() => document.getElementById("live-try-out").innerText` });
    const consoleOut = Object.assign(() => js(`document.querySelector("#live-log li")?.innerText || ""`), { src: `() => document.querySelector("#live-log li")?.innerText || ""` });
    const txIn = (selector) => js(`(document.querySelector(${JSON.stringify(selector)})?.href || "").split("/tx/")[1] || ""`);

    // A. The landing page: a refusal, then the weather.
    await page.go(base + "/");
    check(await until(`!document.getElementById("live-try").hidden`, 30000), "landing: the live payment buttons are shown");
    const ids = await js(`[...document.querySelectorAll("#live-try [data-live-pay]")].map((b) => b.dataset.livePay)`);
    check(ids.join() === "weather,data", "landing: Buy the weather, and Pay a merchant it may not pay", JSON.stringify(ids));

    const no = await pay("#live-try", "data", landingOut, { shouldPay: false });
    check(no.locked, "landing: both buttons wait while a payment runs");
    check(/Refused by the contract: this merchant is not on the agent's allowed list/.test(no.out) && /No money moved/.test(no.out),
      "landing: Merchant C is refused by the contract, and no money moves", no.out);
    check(!(await txIn("#live-try-out a[href*='/tx/']")), "landing: a refusal links no transaction");
    check(await js(`[...document.querySelectorAll("#live-try [data-live-pay]")].every((b) => !b.disabled)`), "landing: the buttons work again afterwards");

    const yes = await pay("#live-try", "weather", landingOut, { shouldPay: true });
    const weatherTx = await txIn("#live-try-out a[href*='/tx/']");
    check(/Paid 0\.1 XLM to Merchant A/.test(yes.out), "landing: the weather is paid, 0.1 XLM to Merchant A", yes.out);
    check(/^[0-9a-f]{64}$/.test(weatherTx), "landing: the result links its transaction on stellar.expert", weatherTx);
    check(/°C/.test(yes.out) && /Open-Meteo/.test(yes.out), "landing: the weather it bought is shown, with its source", yes.out);
    check(await js(`!!document.querySelector('#live-try-out a[href="/console/?try=1"]')`), "landing: the result links to the console");
    if (/^[0-9a-f]{64}$/.test(weatherTx)) {
      const h = await onHorizon(weatherTx);
      check(h.tx?.successful === true, "Horizon: the weather payment succeeded on testnet", JSON.stringify(h.tx || {}).slice(0, 160));
      check(!!merchantA && h.moves.some((m) => m.from === live.account && m.to === merchantA && Number(m.amount) === 0.1),
        "Horizon: 0.1 XLM went from the live account to Merchant A", JSON.stringify(h.moves));
    }

    // B. The console: the panel, a refusal over the per-payment cap, a headline.
    await page.go(base + "/console/?try=1");
    check(await until(`!document.getElementById("live-pay").hidden`, 60000), "console: the live payment panel is shown for the live account");
    await until(`document.querySelectorAll("#live-items [data-live-pay]").length > 0`);
    const labels = await js(`[...document.querySelectorAll("#live-items [data-live-pay]")].map((b) => b.textContent)`);
    check(labels.length === live.items.length, `console: all ${live.items.length} items offered`, JSON.stringify(labels));
    check(labels.filter((t) => t.startsWith("Try:")).length === live.items.filter((it) => it.expect).length
      && labels.filter((t) => t.startsWith("Buy:")).length === live.items.filter((it) => !it.expect).length,
      "console: the ones the contract should refuse say Try, the others Buy", JSON.stringify(labels));
    check((await js(`document.querySelectorAll("#live-city option").length`)) === Object.keys(live.cities).length, "console: a city picker for the weather");
    check(/Expect the “Try” ones to be refused/.test(await text("#live-pay")), "console: says before the click which ones the contract should refuse");

    const cap = await pay("#live-items", "report", consoleOut, { shouldPay: false });
    check(cap.locked, "console: every item waits while a payment runs");
    check(/Refused by the contract: 3 is over the 2 per-payment cap/.test(cap.out) && /No money moved/.test(cap.out),
      "console: the 3 XLM report is refused, over the 2 XLM per-payment cap", cap.out);

    const news = await pay("#live-items", "headline", consoleOut, { shouldPay: true });
    const newsTx = await txIn("#live-log li a[href*='/tx/']");
    check(/Paid 0\.2 XLM to Merchant B/.test(news.out) && /Hacker News/.test(news.out), "console: a headline is paid, 0.2 XLM to Merchant B, and shown", news.out);
    if (/^[0-9a-f]{64}$/.test(newsTx)) {
      const h = await onHorizon(newsTx);
      check(h.tx?.successful === true && !!merchantB && h.moves.some((m) => m.from === live.account && m.to === merchantB && Number(m.amount) === 0.2),
        "Horizon: 0.2 XLM went from the live account to Merchant B", JSON.stringify(h.moves));
    } else check(false, "console: the headline result links its transaction", newsTx);

    // C. What stays: the log survives a reload, and the payments reach the table.
    await page.go(base + "/console/?try=1");
    await until(`!document.getElementById("live-pay").hidden`, 60000);
    check(await until(`document.querySelectorAll("#live-log li").length >= 2`), "console: the payment log survives a reload in this tab", await text("#live-log"));
    for (const [what, tx] of [["weather", weatherTx], ["headline", newsTx]].filter(([, tx]) => tx)) {
      check(await until(`[...document.querySelectorAll("#spends a")].some((a) => a.href.endsWith("${tx}"))`, 120000),
        `console: the ${what} payment shows in Latest payments`, await text("#spends"));
    }
    check(page.errors.length === 0, "no exceptions or console errors", page.errors.join(" | "));
  }
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : `ALL PASS${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
  process.exit(r.failures ? 1 : 0);
}
