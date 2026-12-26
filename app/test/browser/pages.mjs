// Every page at desktop and phone width: no exceptions or console errors,
// live data rendered, every icon present, no sideways scrolling. Then the owner
// controls' wiring on the shared test account: Freeze, the allowance form,
// Edit and Revoke. Owner and wallet requests are intercepted (see cdp.mjs), so
// nothing is signed or sent. On a view-only console, the checks that need
// this console to sign are skipped (try.mjs checks that it refuses instead).
//
//   node test/browser/pages.mjs [base-url]      (default http://localhost:4000)
import { consoleInfo, launch, reporter, sleep } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check, skip } = r;
let page;
try {
  const { account, signing, config } = await consoleInfo(base);
  console.log(`${base}: ${account}, ${signing ? "with this console's own test key" : "view only"}`);
  // A new allowance starts with app/.env's merchants (a console with its own
  // account) or the shop's (the live site). A fresh clone has neither, so its
  // Merchants box should be empty. Read from the console's setup, not from the
  // merchants it reports, so an empty box on the live site still fails.
  const shopUp = await fetch(`${base}/shop`).then((x) => x.ok).catch(() => false);
  const fillsMerchants = Boolean(config.defaultAccount) || shopUp;
  page = await launch();
  const { js, until } = page;
  const owner = (path) => page.calls.filter((c) => c.path === path);
  /** Wait for something on this side (an intercepted request); false after `ms`. */
  const waitFor = async (fn, ms = 8000) => {
    for (const start = Date.now(); Date.now() - start < ms; await sleep(100)) if (fn()) return true;
    return false;
  };

  const VIEWS = { desktop: [1280, 900, false], phone: [390, 844, true] };
  const PAGES = {
    landing: "/", overview: "/console/?try=1", agents: "/console/agents.html?try=1",
    activity: "/console/activity.html?try=1", start: "/console/start.html?try=1", create: "/console/create.html",
  };
  async function open(path, view) {
    await page.size(...VIEWS[view]);
    page.errors.length = 0;
    await page.go(base + path);
    const ready = `!/Loading…|Connecting/.test(document.body.innerText)`;
    if (!(await until(ready, 45000))) {
      // Testnet RPC is sometimes slow for a while; one reload, said out loud.
      console.log(`      ${view} ${path}: still loading after 45s (a slow testnet read); reloading once`);
      page.errors.length = 0;
      await page.go(base + path);
      await until(ready, 45000);
    }
    await sleep(800);
  }

  for (const view of Object.keys(VIEWS)) {
    for (const [name, path] of Object.entries(PAGES)) {
      await open(path, view);
      const text = await js("document.body.innerText");
      check(page.errors.length === 0, `${view} ${name}: no exceptions or console errors`, page.errors.join(" | "));
      check(!/Loading…|Explorer API unreachable|Connecting/.test(text), `${view} ${name}: live data rendered (no Loading, unreachable or Connecting)`);
      check(await js("![...document.querySelectorAll('use')].some((u) => !document.querySelector(u.getAttribute('href')))"), `${view} ${name}: every icon symbol exists`);
      check(await js("document.documentElement.scrollWidth <= innerWidth"), `${view} ${name}: no sideways page scroll`);
      if (name === "landing") {
        check(await js("!document.querySelector('a[href=\"#console\"]') && document.querySelectorAll('.page-card').length === 4"), `${view} landing: 4 console page cards`);
        check(/Live on testnet/.test(text), `${view} landing: live status line`);
      } else if (name === "create") {
        check(await js("/Testnet/.test(document.getElementById('status')?.innerText || '')"), `${view} create: network pill in the header`);
        check(await js("document.querySelectorAll('ol.wizard > li.step').length === 7 && !!document.querySelector('#step-wallet [data-act=connect]')"), `${view} create: 7 steps, Connect wallet offered`);
        const box = "document.querySelector('[data-form=agent] textarea[name=merchants]')";
        const hint = `${box}?.closest('label')?.querySelector('small')?.textContent || ''`;
        if (fillsMerchants) {
          // The allowance starts with merchants A and B (app/.env's, or the live shop's), never an empty box.
          check(await js(`(${box}?.value || '').split('\\n').filter((l) => /^G[A-Z2-7]{55}:5$/.test(l.trim())).length === 2`), `${view} create: Merchants box filled in with two merchants`, await js(`${box}?.value || '(empty)'`));
          check(await js(`/^Filled in: Merchant A and Merchant B/.test(${hint})`), `${view} create: says which merchants are filled in`, await js(hint));
        } else {
          check(await js(`!(${box}?.value || '').trim() && /Payments to any other address are refused/.test(${hint})`), `${view} create: no app/.env and no shop, so the Merchants box starts empty`, await js(`(${box}?.value || '(empty)') + ' | ' + (${hint})`));
        }
      } else {
        check(await js("/Active|Frozen/.test(document.getElementById('status').innerText)"), `${view} ${name}: status pill in the header`);
        check(await js("document.querySelector('.nav-links a[aria-current=page]')?.offsetParent !== null"), `${view} ${name}: page nav visible, current page marked`);
      }
      await page.shot(`pg_${view}_${name}`);
    }
  }

  // ---- the owner controls, with owner requests intercepted ----
  await open("/console/", "desktop");
  check(await js("typeof document.getElementById('freeze').onclick === 'function' && typeof document.getElementById('unfreeze').onclick === 'function'"), "overview: Freeze and Unfreeze are wired");
  check(await js("document.querySelectorAll('#spends tbody tr').length <= 5 && document.querySelectorAll('#alerts tbody tr').length <= 3"), "overview: latest lists are cut to 5 payments and 3 alerts");
  if (signing) {
    await js("document.getElementById('freeze').click()");
    await sleep(300);
    check(owner("/api/owner/freeze").length === 0 && (await js("document.getElementById('freeze').textContent")) === "Click again to confirm", "overview: first Freeze click only arms the button");
    await js("document.getElementById('freeze').click()");
    check(await until("/freeze confirmed/.test(document.getElementById('toast').innerText)"), "overview: second click sends freeze (intercepted), toast reports it");
    check(owner("/api/owner/freeze")[0]?.header === "1", "overview: owner request carries the console header");
  } else skip("overview: Freeze sends after a second click", "view only: this console holds no owner key");

  await open("/console/agents.html", "desktop");
  const agentAddr = await js("document.querySelector('#grant [name=agent]').value");
  check(/^G[A-Z2-7]{55}$/.test(agentAddr), `agents: form filled in with the agent ${agentAddr.slice(0, 6)}…`);
  check(/^Up to [\d.,]+ \S+ a day, at most [\d.,]+ per payment/.test(await js("document.getElementById('summary').innerText")), "agents: summary sentence describes the allowance", await js("document.getElementById('summary').innerText"));
  check(await js("typeof document.getElementById('grant').onsubmit === 'function' && !!document.querySelector('[data-revoke]') && !!document.querySelector('[data-edit]')"), "agents: form, Edit and Revoke are wired");
  const before = page.calls.length;
  await js("(() => { const f = document.getElementById('grant'); f.perCall.value = String(Number(f.budget.value) + 1); f.requestSubmit(); })()");
  await sleep(500);
  check(page.calls.length === before && /more than the daily budget/.test(await js("document.getElementById('form-problems').innerText")), "agents: a cap above the budget is caught before sending");
  if (signing) {
    await js("(() => { const f = document.getElementById('grant'); f.perCall.value = '1'; f.requestSubmit(); })()");
    check(await waitFor(() => owner("/api/owner/grant").length === 1), "agents: Save sends the grant (intercepted)");
    check(await until("/confirmed/.test(document.getElementById('toast').innerText)"), "agents: toast reports the result", await js("document.getElementById('toast').innerText"));
    const body = owner("/api/owner/grant").pop()?.body || {};
    check(body.agent === agentAddr && Number(body.budget) > 0 && body.perCall === "1" && Array.isArray(body.merchants) && body.merchants.length > 0
      && body.merchants.every((m) => /^G[A-Z2-7]{55}:[\d.]+$/.test(m)), "agents: Save sends the allowance the server expects", JSON.stringify(body).slice(0, 200));
    const n = owner("/api/owner/revoke").length;
    await js("document.querySelector('[data-revoke]').click()");
    await sleep(300);
    check(owner("/api/owner/revoke").length === n, "agents: first Revoke click only arms the button");
    await sleep(5500); // a refresh happens meanwhile; the armed button must survive it, then reset
    check((await js("document.querySelector('[data-revoke]')?.textContent")) === "Revoke", "agents: an armed Revoke resets after 4 seconds");
    await js("(() => { const b = document.querySelector('[data-revoke]'); b.click(); b.click(); })()");
    check(await waitFor(() => owner("/api/owner/revoke").length === n + 1), "agents: two clicks send revoke (intercepted)");
    check(owner("/api/owner/revoke")[n]?.body.agent === agentAddr, "agents: revoke names that agent", JSON.stringify(owner("/api/owner/revoke")));
  } else {
    skip("agents: Save sends the allowance", "view only: this console holds no owner key");
    skip("agents: Revoke sends after a second click", "view only: this console holds no owner key");
  }
  console.log(`owner requests intercepted (none reached the console): ${page.calls.map((c) => c.path.replace("/api/", "")).join(", ") || "none"}`);
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : `ALL PASS${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
  process.exit(r.failures ? 1 : 0);
}
