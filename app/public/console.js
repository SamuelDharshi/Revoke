// Shared script for the owner console pages in /console/. A page holds only some
// of the containers below; every renderer skips the ones that are missing.
import { DEAL_OUTCOME, adminDetail, agentStatus, allowanceSummary, checkAllowance, dealsFrom, esc, isAccountId, merchantLabel, short, spentTodayAt, tok, units, untilDeadline, withAccount } from "/console-lib.js";
import { TESTNET, oneTimeKey, testKey, walletById } from "/wallet.js";
import { itemLabel, livePay, resultHtml } from "/live.js";

const $ = (id) => document.getElementById(id);
// The page redraws itself every 5 seconds. draw() leaves a part alone when its
// HTML has not changed (so a list that is open stays open), and when it has,
// gives keyboard focus back to the same control in the new HTML, so a refresh
// never throws a keyboard user out of the page.
const drawn = new WeakMap(); // element -> [the HTML drawn, the browser's copy of it]
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";
function draw(el, html) {
  const was = drawn.get(el);
  if (was && was[0] === html && was[1] === el.innerHTML) return;
  const active = document.activeElement;
  const had = active !== el && el.contains(active) ? active : null;
  const same = had?.outerHTML;
  const at = had ? [...el.querySelectorAll(FOCUSABLE)].indexOf(had) : -1;
  el.innerHTML = html;
  drawn.set(el, [html, el.innerHTML]);
  if (!had) return;
  const all = [...el.querySelectorAll(FOCUSABLE)];
  (all.find((x) => x.outerHTML === same) || all[Math.min(at, all.length - 1)])?.focus({ preventScroll: true });
}
const put = (id, html) => {
  const el = $(id);
  if (el) draw(el, html);
  return el;
};
const when = (t) => new Date(t).toLocaleString();
const txLink = (h) =>
  h ? `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/tx/${esc(h)}">${esc(h.slice(0, 10))}…</a>` : "";
/** Newest first, cut to the container's data-limit if it has one. */
const newest = (list, el) => list.slice().reverse().slice(0, Number(el.dataset.limit) || undefined);
const table = (head, rows, cls = "") =>
  `<table${cls ? ` class="${cls}"` : ""}><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;

const PILL = { active: "ok", frozen: "bad", expired: "warn", revoked: "bad", none: "muted" };
const DEAL_PILL = { Held: "info", Disputed: "warn", Released: "ok", Refunded: "muted" };
const LABEL = { active: "active", frozen: "frozen", expired: "expired", revoked: "revoked", none: "no allowance" };

let last = null; // { s, e } from the latest refresh
let prefilled = false;

// ---------- messages ----------
let toastTimer;
function toast(html, keep = false) {
  const el = $("toast");
  if (!el) return;
  clearTimeout(toastTimer);
  el.hidden = !html;
  el.innerHTML = html ? `<span>${html}</span><button type="button" class="toast-x" aria-label="Dismiss">×</button>` : "";
  if (html && !keep) toastTimer = setTimeout(() => (el.hidden = true), 10000);
}

// ---------- which account ----------
// ?account=C… opens any Revoke account, and the console remembers the last
// one, so after creating an account the pages show it. ?try=1 opens the
// shared test account ("Try as demo"). With neither, the console offers the
// three ways in: connect a wallet, create an account, or try it.
const ACCOUNT_KEY = "revoke-account";
const params = new URLSearchParams(location.search);
const config = fetch("/api/config").then((r) => r.json()).catch(() => ({ tokens: [], merchants: [] }));
let tryId = null; // the shared test account that "Try as demo" opens
config.then((c) => (tryId = c.tryAccount || null));
let merchantNames = {}; // names for this console's own test merchants (from /api/config)
const asked = params.get("account");
if (isAccountId(asked)) localStorage.setItem(ACCOUNT_KEY, asked);
let account = isAccountId(asked) ? asked : (isAccountId(localStorage.getItem(ACCOUNT_KEY)) ? localStorage.getItem(ACCOUNT_KEY) : "");
if (params.has("try")) {
  const { tryAccount } = await config;
  if (isAccountId(tryAccount)) {
    account = tryAccount;
    localStorage.setItem(ACCOUNT_KEY, account);
    params.delete("try");
    params.set("account", account);
    history.replaceState(null, "", `${location.pathname}?${params}${location.hash}`);
  }
}
const api = (path) => withAccount(path, account);

/** Keep the chosen account when moving between console pages. */
function carryAccount() {
  if (!account) return;
  document.querySelectorAll('a[href^="/console/"]').forEach((a) => {
    const u = new URL(a.getAttribute("href"), location.origin);
    if (u.pathname.endsWith("/create.html")) return;
    a.setAttribute("href", withAccount(u.pathname, account) + u.hash);
  });
}

/** Switch the console to another account, or with "" back to the choice of account. */
function openAccount(id) {
  if (id) localStorage.setItem(ACCOUNT_KEY, id);
  else localStorage.removeItem(ACCOUNT_KEY);
  location.href = id ? withAccount(location.pathname, id) : location.pathname;
}

let owned = { address: null, list: [] }; // accounts the connected wallet owns
async function loadOwned() {
  if (!wallet) return;
  if (owned.address === wallet.address) return;
  owned = { address: wallet.address, list: [] };
  try {
    const ids = rememberedIds(wallet.address).join(",");
    owned.list = (await (await fetch(`/api/accounts?owner=${wallet.address}${ids ? `&ids=${ids}` : ""}`)).json()).accounts || [];
  } catch {}
  renderAccountPick();
}

/** Accounts this browser remembers for an owner: made here, or open last. The console checks their owner on chain. */
function rememberedIds(owner) {
  let made = [];
  try { made = JSON.parse(localStorage.getItem("revoke-created") || "[]"); } catch {}
  return [...new Set([...made.filter((m) => m.owner === owner).map((m) => m.id), localStorage.getItem(ACCOUNT_KEY)].filter(isAccountId))];
}

/** Try as demo: whose account this is and who signs, with a way out. */
function tryNote(s) {
  const exit = `<button type="button" class="link" data-exit-try>Exit</button>`;
  return s.serverSigning
    ? `<span class="try-note"><b>Try as demo</b> · a shared test account on Stellar testnet. Without its owner's wallet, this console signs owner actions with its own test key from <span class="mono">app/.env</span>, so you can try them all. ${exit}</span>`
    : `<span class="try-note"><b>Try as demo</b> · a shared Revoke account on Stellar testnet, view only: this console holds no key for it. To act as an owner, <a href="/console/create.html">create your own account</a> with a wallet, or run <span class="mono">npm run setup</span> for a full local copy. ${exit}</span>`;
}

async function renderAccountPick() {
  const el = $("account-pick");
  if (!el || !last?.s) return;
  const cfg = await config;
  const current = last.s.contractId;
  const mine = (id) => owned.list.some((a) => a.id === id) || (id === current && wallet && last.s.owner === wallet.address);
  const label = (id) => (id === cfg.tryAccount ? "Try as demo" : mine(id) ? "your account" : "account");
  const ids = [...new Set([current, ...owned.list.map((a) => a.id), cfg.tryAccount].filter(isAccountId))];
  draw(el, `${current === cfg.tryAccount ? tryNote(last.s) : ""}<label class="pick">Account <select id="account-select">${ids.map((id) =>
    `<option value="${esc(id)}"${id === current ? " selected" : ""}>${esc(short(id))} · ${esc(label(id))}</option>`).join("")}</select></label>
    <a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/contract/${esc(current)}">${esc(short(current))} ↗</a>
    · <a href="/console/create.html">Create a new account</a>`);
  $("account-select").onchange = (ev) => openAccount(ev.target.value);
}

// ---------- wallet ----------
// The wallet's own code sits behind /wallet.js (Varial, the Stellar
// Development Foundation's wallet formerly called Freighter, is the default).
const REMEMBER = "revoke-wallet";
let wallet = null; // { address, w } once connected
const remembered = () => localStorage.getItem(REMEMBER);
const walletFor = (id) => walletById(id === "1" ? "varial" : id);

function walletRole(address) {
  const s = last?.s;
  if (!s) return "";
  if (address === s.owner) return "owner";
  if (address === s.guardian) return "guardian";
  return "not the owner";
}

function renderWallet() {
  const el = $("wallet");
  if (!el) return;
  if (!wallet) {
    draw(el, `<button type="button" class="wallet-btn" data-wallet="connect">Connect wallet</button>`);
    return;
  }
  const role = walletRole(wallet.address);
  const cls = role === "owner" ? "ok" : role === "guardian" ? "warn" : "bad";
  const key = wallet.w.id === testKey.id
    ? `<button type="button" class="wallet-key" data-testkey="panel" aria-label="This browser's test key: copy or forget it" title="This browser's test key">test key</button>` : "";
  draw(el, `<span class="wallet-on" title="${esc(wallet.address)}"><span class="mono">${short(wallet.address)}</span>${role ? `<span class="pill ${cls}">${esc(role)}</span>` : ""}${key}<button type="button" class="wallet-x" data-wallet="disconnect" aria-label="Disconnect wallet" title="Disconnect">×</button></span>`);
}

/** Where the connected wallet signs, for the messages below. */
const signsIn = () => (wallet?.w.asks === false ? "with this browser's test key" : "in your wallet");
const NO_WALLET_TEST_KEY = `Or <button type="button" class="link" data-wallet-pick="testkey">use a test key in this browser</button>: a new Stellar testnet key, kept only in this browser.`;

/** The test key's own controls: what it is, copy its secret, forget it. */
function testKeyAction(btn) {
  const what = btn.dataset.testkey;
  if (what === "panel") {
    return toast(`This browser's test key <span class="mono">${esc(short(wallet?.address || ""))}</span> signs for Stellar testnet only. It is kept in this browser's storage: anyone who can use this browser can use it, and clearing this site's data deletes it.
      <button type="button" class="link" data-testkey="copy">Copy its secret key</button> (for the CLI) · <button type="button" class="link" data-testkey="forget">Forget it</button>`, true);
  }
  if (what === "copy") {
    return navigator.clipboard.writeText(testKey.secret() || "")
      .then(() => toast(`<span class="ok">Secret key copied.</span> Keep it private: it owns whatever this test key owns.`, true))
      .catch(() => toast(`<span class="bad">The browser did not allow copying.</span>`, true));
  }
  if (what === "forget") {
    return confirmClick(btn, () => {
      testKey.forget();
      if (wallet?.w.id === testKey.id) disconnectWallet();
      toast("The test key is deleted from this browser. Accounts it owned can no longer be managed here.", true);
    });
  }
}

/** Ask the wallet for the account; quiet = only if the site was approved before. */
async function connectWallet(quiet = false, id = remembered() || "varial") {
  const w = walletFor(id);
  try {
    if (!(await w.available())) {
      if (!quiet) toast(`No Stellar wallet found. Install Varial (formerly Freighter) from <a target="_blank" rel="noopener" href="https://varialwallet.com/">varialwallet.com</a>, then reload this page. ${NO_WALLET_TEST_KEY}`, true);
      return;
    }
    if (quiet && !(await w.allowed())) return;
    const address = await w.connect(quiet);
    const net = await w.network();
    if (net.passphrase !== TESTNET) {
      if (!quiet) toast(`<span class="bad">Your wallet is on ${esc(net.name || "another network")}. Switch it to Testnet and connect again.</span>`, true);
      return;
    }
    if (account && !last) {
      // The role needs the account's owner and guardian.
      if (!quiet) toast(`<span class="muted">Loading the account first…</span>`, true);
      await refresh();
    }
    wallet = { address, w };
    localStorage.setItem(REMEMBER, w.id);
    renderWallet();
    if (!account) {
      // No account open: on a click, open the first account this wallet owns.
      // A quiet reconnect on page load leaves the choice to the user, so Exit stays out.
      if (quiet) return;
      await loadOwned();
      if (owned.list.length) return openAccount(owned.list[0].id);
      if (!quiet) toast(`Wallet connected. This console knows no Revoke account owned by ${short(address)} yet: <a href="/console/create.html">create yours</a>, or <a href="${esc(location.pathname)}?try=1">try as demo</a>.`, true);
      return;
    }
    loadOwned();
    if (!quiet) {
      const role = walletRole(wallet.address);
      const create = owned.list.length ? "" : ` <a href="/console/create.html">Create your own account</a>.`;
      toast(role === "owner"
        ? `<span class="ok">Wallet connected.</span> Owner actions on this page are now signed ${signsIn()}.`
        : role === "guardian"
          ? `Wallet connected as the guardian. A guardian can freeze the account; everything else needs the owner.`
          : last?.s?.serverSigning
            ? `Wallet connected. ${short(wallet.address)} is not this shared test account's owner, so this console keeps signing its owner actions with its own test key.${create}`
            : `Wallet connected, but ${short(wallet.address)} is not the owner of this account, so owner actions will be refused.${create}`, role !== "owner");
    }
  } catch (err) {
    if (!quiet) toast(`<span class="bad">${esc(err.message)}</span>`, true);
  }
}

function disconnectWallet() {
  wallet?.w.disconnect();
  wallet = null;
  owned = { address: null, list: [] };
  localStorage.removeItem(REMEMBER);
  renderWallet();
  renderAccountPick();
  toast(last?.s?.serverSigning ? "Wallet disconnected. On this shared test account, this console signs owner actions with its own test key." : "Wallet disconnected.");
}

const postJSON = async (url, body) => {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-revoke-console": "1" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};

/** Build on the server, sign in the wallet, relay. Returns the transaction hash. */
async function signedByWallet(action, body) {
  // Varial signs only for its own address, so it cannot sign the account's
  // authorization that a withdrawal needs: take the money out another way.
  if (action === "withdraw" && wallet.w.asks !== false) return takeOutOnce(body);
  const withAcct = account ? { ...body, account } : body;
  let xdr, networkPassphrase;
  if (action === "withdraw") {
    // Two signatures: the owner's authorization for the account, then the transaction.
    const p = await postJSON("/api/wallet/withdraw/prepare", { ...withAcct, source: wallet.address });
    toast(`<span class="muted">Signing the withdrawal's authorization with this browser's test key (1 of 2)…</span>`, true);
    const signature = await wallet.w.signAuthEntry(p.preimage, p.networkPassphrase, wallet.address);
    ({ xdr, networkPassphrase } = await postJSON("/api/wallet/withdraw/finish", { id: p.id, signature }));
  } else {
    ({ xdr, networkPassphrase } = await postJSON("/api/wallet/prepare", { ...withAcct, action, source: wallet.address }));
  }
  toast(`<span class="muted">${wallet.w.asks === false ? `Signing the ${esc(action)} transaction with this browser's test key…` : `Approve the ${esc(action)} transaction in your wallet…`}</span>`, true);
  return signAndSend(action, xdr, networkPassphrase);
}

/** The wallet signs a prepared transaction, and the console relays it. Returns the transaction hash. */
async function signAndSend(action, xdr, networkPassphrase) {
  const signed = await wallet.w.signTransaction(xdr, networkPassphrase, wallet.address);
  toast(`<span class="muted">Sending ${esc(action)} to Stellar testnet…</span>`, true);
  return (await postJSON("/api/wallet/submit", { xdr: signed, account })).tx;
}

/**
 * Take money out with a wallet that signs only for its own address (Varial).
 * A key made in this page, never saved, gets test XLM for its fee. The owner
 * approves in the wallet a one-time allowance for it: only to the owner's own
 * address, this amount, one payment, for one day. The key then moves the
 * money to the owner, authorizing it as the account's delegate the way an
 * agent pays. Last, the owner approves removing the allowance.
 */
async function takeOutOnce({ amount, token }) {
  const s = last.s;
  if (s.frozen) throw new Error("Unfreeze the account first. With Varial, Take out works through a one-time agent key, and a frozen account lets no agent pay.");
  const sym = esc((await config).tokens?.find((t) => t.contract === token)?.symbol || "XLM");
  const key = await oneTimeKey();
  const agent = key.publicKey();
  const step = (n, html) => toast(`<span class="muted"><b>Take out, ${n} of 4.</b> ${html}</span>`, true);
  const inWallet = async (action, body) => {
    const { xdr, networkPassphrase } = await postJSON("/api/wallet/prepare", { ...body, account, action, source: wallet.address });
    return signAndSend(action, xdr, networkPassphrase);
  };
  step(1, `Your wallet signs only for its own address, so the money comes out through a one-time key, ${short(agent)}, made in this page and never saved. Getting it test XLM for its fee from friendbot…`);
  await postJSON("/api/friendbot", { address: agent });
  step(2, `Approve in your wallet a one-time allowance for ${short(agent)}: it may pay only your own address, at most ${esc(amount)} ${sym}, once, within one day…`);
  const granted = await inWallet("grant", { agent, budget: amount, perCall: amount, maxCalls: 1, window: 60, days: 1, merchants: [`${s.owner}:${amount}`], token });
  let moved, failure;
  try {
    step(3, `The one-time key moves ${esc(amount)} ${sym} to your address…`);
    const p = await postJSON("/api/wallet/takeout/prepare", { account, agent, amount, token });
    const signature = await key.signPreimage(p.preimage);
    const { xdr } = await postJSON("/api/wallet/takeout/finish", { account, agent, entry: p.entry, expiration: p.expiration, signature });
    moved = (await postJSON("/api/wallet/submit", { xdr: key.signTransaction(xdr), account })).tx;
  } catch (err) {
    failure = err;
  }
  step(4, `Approve in your wallet removing the one-time allowance${moved ? "" : " (the money was not moved)"}…`);
  let removed = null;
  try {
    removed = await inWallet("revoke", { agent });
  } catch {} // it ends within a day anyway, pays only the owner, and its key is gone
  const left = "The allowance was not removed: it ends within a day, can pay only your own address, and its key was never saved.";
  if (!moved) throw new Error(`The one-time key could not move the money, so it stays in the account: ${failure?.message || failure}. ${removed ? "The one-time allowance was removed." : left}`);
  return {
    html: `<span class="ok">Took out ${esc(amount)} ${sym} to your address</span> · allowance approved in your wallet ${txLink(granted)} · moved by the one-time key ${txLink(moved)} · ${
      removed ? `allowance removed ${txLink(removed)}` : esc(left)}`,
  };
}

// ---------- owner actions ----------
// The owner's wallet signs when it is connected (the guardian's may freeze).
// Otherwise, on the shared test account whose owner key this console holds
// (app/.env), the console signs with that key. Any wallet may add money.
function signer(action) {
  const s = last?.s;
  if (!s) return null;
  if (wallet && (wallet.address === s.owner || (action === "freeze" && wallet.address === s.guardian))) return "wallet";
  if (s.serverSigning) return "console";
  if (wallet && action === "fund") return "wallet";
  return null;
}

/** Say at once, before any confirm click, when nobody here can sign this action. */
function canSign(action) {
  if (!last || signer(action)) return true;
  toast(wallet
    ? `${short(wallet.address)} is not this account's owner${action === "freeze" ? " or guardian" : ""}, so it cannot sign this.`
    : last.s.contractId === tryId
      ? `Try as demo is view only on this console. <a href="/console/create.html">Create your own account</a> to try owner actions.`
      : `Connect the owner's wallet first (<b>Connect wallet</b>, top right).`, true);
  return false;
}

async function owner(action, body = {}) {
  if (!last) await refresh();
  if (!last) return toast(`Open an account first.`, true);
  if (!canSign(action)) return;
  const by = signer(action);
  toast(`<span class="muted">${by === "wallet" ? "Preparing" : "Sending"} ${esc(action)}…</span>`, true);
  const buttons = [...document.querySelectorAll(".console button")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const tx = by === "wallet" ? await signedByWallet(action, body) : (await postJSON(`/api/owner/${action}`, account ? { ...body, account } : body)).tx;
    toast(tx?.html ?? `<span class="ok">${esc(action)} confirmed</span> · ${by === "wallet" ? `signed ${signsIn()}` : "signed by this console's test key"} ${txLink(tx)}`);
  } catch (err) {
    toast(`<span class="bad">${esc(err.message)}</span>`, true);
  }
  buttons.forEach((b) => (b.disabled = false));
  refresh();
}

/** Where payments come from: npm run agent for app/.env's account, the user's own agent otherwise. */
function howToPay(cli) {
  return last?.s?.demo
    ? `Run <span class="mono">npm run agent</span>, or ${cli}.`
    : `Your agent pays with ${cli}, <span class="mono">payingFetch()</span> or the MCP server: see <a href="/console/start.html#developer">How to use it</a>.`;
}

// Dangerous buttons need a second click within 4 seconds (no browser dialog).
function confirmClick(btn, run) {
  if (btn.dataset.armed) {
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.label;
    return run();
  }
  btn.dataset.label = btn.textContent;
  btn.dataset.armed = "1";
  btn.textContent = "Click again to confirm";
  setTimeout(() => {
    if (btn.dataset.armed) {
      delete btn.dataset.armed;
      btn.textContent = btn.dataset.label;
    }
  }, 4000);
}

// ---------- allowance form (agents page) ----------
const form = () => $("grant");
const formValues = () => Object.fromEntries(new FormData(form()));

/** The symbol of the token chosen in the allowance form. */
const formSymbol = () => form()?.token?.selectedOptions?.[0]?.dataset.symbol || last?.s?.symbol || "XLM";

function preview() {
  if (form()) put("summary", esc(allowanceSummary(formValues(), formSymbol())));
}

/** Fill the token lists (allowance form, money card) with the tokens the explorer knows. */
async function fillTokens() {
  const cfg = await config;
  document.querySelectorAll("select[data-tokens]").forEach((sel) => {
    if (sel.options.length) return;
    sel.innerHTML = (cfg.tokens || []).map((t) => `<option value="${esc(t.contract)}" data-symbol="${esc(t.symbol)}">${esc(t.symbol)}</option>`).join("");
  });
  preview();
}

/** Put an agent's current allowance in the form, ready to change. */
function fillForm(agent, scroll = false) {
  const f = form();
  if (!f) return;
  f.agent.value = agent;
  const g = last?.s?.agents?.find((a) => a.agent === agent)?.grant;
  if (g) {
    if (f.token && [...f.token.options].some((o) => o.value === g.token)) f.token.value = g.token;
    f.budget.value = units(g.daily_budget);
    f.perCall.value = units(g.per_call_cap);
    f.maxCalls.value = g.max_calls;
    f.window.value = Number(g.window_secs) || 60;
    f.days.value = Math.max(1, Math.ceil((Number(g.expires_at) - Date.now() / 1000) / 86400));
    f.merchants.value = g.merchants.map(([m, cap]) => `${m}:${units(cap)}`).join("\n");
  }
  put("form-problems", "");
  preview();
  if (scroll) {
    f.scrollIntoView({ behavior: "smooth", block: "start" });
    f.budget.focus({ preventScroll: true });
  }
}

function submitGrant(ev) {
  ev.preventDefault();
  const v = formValues();
  const problems = checkAllowance(v);
  put("form-problems", problems.length ? `<ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : "");
  if (problems.length) return;
  owner("grant", { ...v, merchants: v.merchants.split(/\r?\n/).map((m) => m.trim()).filter(Boolean) });
}

// ---------- rendering ----------
function render(s, e) {
  const now = Date.now();
  const symbol = esc(s.symbol || "");
  const agents = s.agents || [];
  const spends = e.events.filter((x) => x.kind === "spend");
  const revoked = new Set(e.events.filter((x) => x.kind === "revoked").map((x) => x.topics[0]));
  const status = (a) => agentStatus(a, s.frozen, now / 1000, revoked.has(a.agent));
  const counts = agents.reduce((c, a) => ((c[status(a)] = (c[status(a)] || 0) + 1), c), {});
  const paying = agents.filter((a) => ["active", "frozen"].includes(status(a)));
  const deals = dealsFrom(e.events);
  const open = deals.filter((d) => d.status === "Held" || d.status === "Disputed");

  put("status", `<span class="dot ${s.frozen ? "bad" : "ok"}"></span><b class="${s.frozen ? "bad" : "ok"}">${s.frozen ? "Frozen" : "Active"}</b><span class="muted net">· Testnet${s.syncing ? " · syncing history…" : ""}</span>`);
  document.querySelectorAll("[data-contract]").forEach((el) => {
    draw(el, `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/contract/${esc(e.contractId)}">${short(e.contractId)} ↗</a>`);
  });
  const banner = $("banner");
  if (banner) banner.hidden = !s.frozen;

  const without = [["expired", "expired"], ["revoked", "revoked"], ["none", "never granted"]]
    .filter(([k]) => counts[k]).map(([k, label]) => `${counts[k]} ${label}`).join(" · ");
  const spentToday = paying.reduce((t, a) => t + Number(a.spent), 0);
  const budgets = paying.reduce((t, a) => t + Number(a.grant.daily_budget), 0);
  put("tiles", `
    <div class="tile"><div class="k">Account</div><div class="v ${s.frozen ? "bad" : "ok"}">${s.frozen ? "Frozen" : "Active"}</div><div class="k">${s.frozen ? "no agent can pay" : "agents can pay"}${held(s)}</div></div>
    <div class="tile"><div class="k">Agents with an allowance</div><div class="v">${paying.length}</div><div class="k">${without || "none without one"}</div></div>
    <div class="tile"><div class="k">Spent today</div><div class="v">${tok(spentToday)}</div><div class="k">of ${tok(budgets)} ${symbol} in daily budgets</div></div>
    <div class="tile"><div class="k">Payments indexed</div><div class="v">${spends.length}</div><div class="k">${s.syncing ? "syncing history, more to come…" : `${spends.filter((x) => x.rail === "x402").length} x402 · ${spends.filter((x) => x.rail === "escrow").length} escrow`}</div></div>
    <div class="tile"><div class="k">Locked in escrow</div><div class="v">${tok(open.reduce((t, d) => t + Number(d.amount), 0))}</div><div class="k">${open.filter((d) => d.status === "Held").length} held · ${open.filter((d) => d.status === "Disputed").length} disputed</div></div>
    <div class="tile"><div class="k">Alerts</div><div class="v ${e.alerts.length ? "warn" : ""}">${e.alerts.length}</div><div class="k">${e.alerts.filter((a) => a.freezeTx).length} auto-freezes</div></div>`);

  renderAgents(agents, status, e.events, now, deals);
  if (form() && !prefilled && agents.length) {
    const wanted = new URLSearchParams(location.search).get("agent");
    fillForm(wanted || (paying[0] || agents[0]).agent);
    prefilled = true;
  }
  renderAlerts(e.alerts);
  renderSpends(spends, symbol);
  renderDeals(deals, now, s.escrow);
  renderPolicy(e.events.filter((x) => x.kind !== "spend" && x.kind !== "deal"));
}

/** " · holds 98 XLM" from the account's balances. */
const held = (s) => {
  const list = (s.balances || []).filter((b) => Number(b.amount) > 0);
  return list.length ? ` · holds ${list.map((b) => `${tok(b.amount)} ${esc(b.symbol)}`).join(" + ")}` : " · holds nothing yet";
};

function renderDeals(deals, now, cfg) {
  const el = $("deals");
  if (!el || el.querySelector("[data-armed]")) return;
  const closed = deals.filter((d) => d.status === "Released" || d.status === "Refunded");
  put("escrow-sum", cfg
    ? `${deals.length} deal${deals.length === 1 ? "" : "s"}, ${closed.length} settled. Judge <span class="mono" title="${esc(cfg.judge)}">${short(cfg.judge)}</span>, ${esc(cfg.window_secs)}s to complain, escrow contract <a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/contract/${esc(cfg.contract)}">${short(cfg.contract)} ↗</a>.`
    : "Escrow is not set up for this account.");
  draw(el, deals.length
    ? table("<th>Deal</th><th>Agent</th><th>Merchant</th><th class=\"num\">Amount</th><th>Status</th><th>Deadline / outcome</th><th>Transactions</th><th></th>",
      newest(deals, el).map((d) => {
        const last = d.history[d.history.length - 1];
        const outcome = d.status === "Held" ? `complaints close ${untilDeadline(d.releaseAt, now / 1000)}`
          : d.status === "Disputed" ? "waiting for the judge" : esc(DEAL_OUTCOME[last.action] || last.action);
        const txs = d.history.map((h) => `${esc(h.action)} ${txLink(h.tx)}`).join("<br>");
        const acts = d.status === "Held"
          ? `<button type="button" data-deal-accept="${esc(d.id)}">Accept</button>${d.releaseAt > now / 1000 ? `<button type="button" class="danger" data-deal-dispute="${esc(d.id)}">Dispute</button>` : ""}`
          : d.status === "Disputed" ? `<button type="button" data-deal-accept="${esc(d.id)}" title="Withdraw the complaint and pay the merchant">Accept anyway</button>` : "";
        return `<tr><td>#${esc(d.id)}</td><td class="mono">${short(d.agent)}</td><td>${merchantLabel(d.merchant, merchantNames)}</td><td class="num">${tok(d.amount)}</td>
          <td><span class="pill ${DEAL_PILL[d.status]}">${esc(d.status)}</span></td><td>${outcome}</td><td class="mono">${txs}</td><td class="acts">${acts}</td></tr>`;
      }).join(""))
    : `<div class="empty">No escrow deals yet. ${howToPay("<span class=\"mono\">stellar revoke pay --escrow &lt;url&gt;</span>")}</div>`);
}

function renderAgents(agents, status, events, now, deals = []) {
  const el = $("agents");
  // Re-rendering would reset a Revoke button that is waiting for its second click.
  if (!el || el.querySelector("[data-armed]")) return;
  const compact = el.dataset.view === "compact";
  if (!agents.length) {
    draw(el, `<div class="empty">No agents yet.${compact ? "" : " Give one an allowance below."}</div>`);
    return;
  }
  const rows = agents.map((a) => {
    const st = status(a);
    const g = a.grant;
    const disputes = deals.filter((d) => d.agent === a.agent && d.history.some((h) => h.action === "disputed")).length;
    const pill = `<span class="pill ${PILL[st]}">${LABEL[st]}</span>${disputes && !compact ? `<div class="k">${disputes} escrow dispute${disputes === 1 ? "" : "s"}</div>` : ""}`;
    const who = `<span class="mono" title="${esc(a.agent)}">${short(a.agent)}</span>`;
    if (!g) {
      return compact
        ? `<tr><td>${who}</td><td>${pill}</td><td colspan="2" class="muted">No allowance</td></tr>`
        : `<tr><td>${who}</td><td>${pill}</td><td colspan="5" class="muted">No allowance</td><td class="acts"><button type="button" data-edit="${esc(a.agent)}">Give an allowance</button></td></tr>`;
    }
    const pct = Math.min(100, (Number(a.spent) / Number(g.daily_budget)) * 100);
    const spent = `${tok(a.spent)} / ${tok(g.daily_budget)}<div class="bar"><i style="width:${pct}%"></i></div>`;
    const expires = new Date(Number(g.expires_at) * 1000).toLocaleDateString();
    if (compact) return `<tr><td>${who}</td><td>${pill}</td><td>${spent}</td><td>${expires}</td></tr>`;
    const merchants = g.merchants
      .map(([m, cap]) => `${merchantLabel(m, merchantNames)} · ${tok(spentTodayAt(events, a.agent, m, now))} / ${tok(cap)}`)
      .join("<br>");
    return `<tr><td>${who}</td><td>${pill}</td><td>${spent}</td><td class="num">${tok(g.per_call_cap)}</td>
      <td>${Number(g.max_calls) ? `${g.max_calls} per ${esc(g.window_secs)}s` : `<span class="muted">none</span>`}</td>
      <td>${merchants}</td><td>${expires}</td>
      <td class="acts"><button type="button" data-edit="${esc(a.agent)}">Edit</button><button type="button" class="danger" data-revoke="${esc(a.agent)}">Revoke</button></td></tr>`;
  }).join("");
  draw(el, compact
    ? table("<th>Agent</th><th>Status</th><th>Spent today</th><th>Expires</th>", rows, "compact")
    : table("<th>Agent</th><th>Status</th><th>Spent today</th><th class=\"num\">Per payment</th><th>Rate limit</th><th>Merchants · today / cap</th><th>Expires</th><th></th>", rows));
}

function renderAlerts(alerts) {
  const el = $("alerts");
  if (!el) return;
  draw(el, alerts.length
    ? table("<th>When</th><th>Rule</th><th>What</th><th>Action</th>", newest(alerts, el).map((a) =>
      `<tr><td>${when(a.at)}</td><td><span class="pill warn">${esc(a.rule)}</span></td><td>${esc(a.message)}</td><td>${
        a.freezeTx ? `Auto-frozen ${txLink(a.freezeTx)}` : a.freezeError ? `<span class="bad">freeze failed</span>` : a.note ? `${esc(a.note)}${a.frozenTx ? ` ${txLink(a.frozenTx)}` : ""}` : "alert only"}</td></tr>`).join(""))
    : `<div class="empty">No unusual spending detected.</div>`);
}

// Testnet's RPC hands out about 7 days of events; this console keeps what it has read.
const HISTORY = "Testnet keeps about 7 days of history, so older payments show only if this console saw them at the time.";
function renderSpends(spends, symbol) {
  const total = spends.reduce((t, x) => t + Number(x.data.amount), 0);
  put("spends-sum", `${spends.length} payment${spends.length === 1 ? "" : "s"} indexed, ${tok(total)} ${symbol} in total. Amounts are in ${symbol}. ${HISTORY}`);
  const el = $("spends");
  if (!el) return;
  // A payment to the owner is money taken out through a one-time allowance.
  const owner = last?.s?.owner;
  const names = owner ? { ...merchantNames, [owner]: "the owner (taken out)" } : merchantNames;
  draw(el, spends.length
    ? table("<th>When</th><th>Rail</th><th>Agent</th><th>Merchant</th><th class=\"num\">Amount</th><th class=\"num\">Agent's day total</th><th>Tx</th>", newest(spends, el).map((x) =>
      `<tr><td>${when(x.at)}</td><td><span class="pill ${x.rail === "x402" ? "ok" : x.rail === "escrow" ? "info" : "muted"}">${esc(x.rail || "…")}</span></td><td class="mono">${short(x.topics[0])}</td><td>${merchantLabel(x.topics[1], names)}</td><td class="num">${tok(x.data.amount)}</td><td class="num">${tok(x.data.day_total)}</td><td>${txLink(x.tx)}</td></tr>`).join(""))
    : `<div class="empty">No payments yet. ${howToPay("<span class=\"mono\">stellar revoke pay &lt;url&gt;</span>")} ${HISTORY}</div>`);
}

function renderPolicy(events) {
  const el = $("admin");
  if (!el) return;
  draw(el, events.length
    ? table("<th>When</th><th>Event</th><th>Detail</th><th>Tx</th>", newest(events, el).map((x) =>
      `<tr><td>${when(x.at)}</td><td>${esc(x.kind)}</td><td class="mono">${esc(adminDetail(x))}</td><td>${txLink(x.tx)}</td></tr>`).join(""))
    : `<div class="empty">None yet.</div>`);
}

let choosing = false;
/** No account open: offer the three ways in. */
function showChooser() {
  if (choosing) return;
  choosing = true;
  const tryHref = `${esc(location.pathname)}?try=1`;
  put("status", `<span class="dot"></span><b>No account open</b>`);
  // Every page: say so, and switch off the owner forms until an account is open.
  put("account-pick", `<span>No account open. <button type="button" class="link" data-wallet="connect">Connect wallet</button>, <a href="/console/create.html">create your account</a> or <a href="${tryHref}">try as demo</a>.</span>`);
  ownerButtons().forEach((b) => (b.disabled = true));
  // Pages that show an account's data (not How to use it) show the choice in its place.
  const host = document.querySelector(".console");
  if (!host || !["tiles", "agents", "spends", "deals", "alerts"].some((id) => $(id))) return;
  host.insertAdjacentHTML("afterbegin", `<section id="chooser">
    <h2><svg aria-hidden="true"><use href="#spark"/></svg>Open an account</h2>
    <div class="tiles">
      <div class="tile"><div class="k">Have an account?</div><div class="v go"><button type="button" class="link" data-wallet="connect">Connect wallet →</button></div><div class="k">Opens the account your wallet owns</div></div>
      <div class="tile"><div class="k">New here?</div><div class="v go"><a href="/console/create.html">Create your account →</a></div><div class="k">With Varial, or a test key in this browser</div></div>
      <div class="tile"><div class="k">Just looking?</div><div class="v go"><a href="${tryHref}">Try as demo →</a></div><div class="k">A shared test account, no wallet needed</div></div>
    </div></section>`);
  document.body.classList.add("no-account");
}

const ownerButtons = () => document.querySelectorAll("#grant button, #money button, #freeze, #unfreeze");
let unreadable = false; // owner buttons are off because the account could not be read
// Errors that pass on their own: testnet's RPC is overloaded or out of reach.
const PASSING = /preflight|queue full|retry later|timed? ?out|too many requests|\b(429|502|503|504)\b|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|busy|unavailable|could not reach testnet/i;
let busySince = 0; // when reads of an account not yet on screen began failing with such an error

/** The account is not on screen: say why, on every page, with a way to open another, and no owner buttons. */
function notOpen(status, why, tile) {
  put("status", status);
  put("tiles", `<div class="tile">${tile}</div>`);
  put("account-pick", `<span>${why} <button type="button" class="link" data-exit-try>Choose another account</button></span>`);
  ownerButtons().forEach((b) => (b.disabled = true));
  unreadable = true;
}

async function refresh() {
  if (!account) return showChooser();
  let s, e;
  try {
    [s, e] = await Promise.all(["/api/state", "/api/events"].map((u) => fetch(api(u)).then((r) => r.json())));
  } catch {
    // No answer from this console's own server. An account on screen keeps what it shows.
    if (last?.s?.contractId === account) {
      put("status", `<span class="dot bad"></span><b>Retrying</b><span class="muted net">· no answer from the console</span>`);
      return;
    }
    put("status", `<span class="dot bad"></span><b class="bad">Offline</b>`);
    put("tiles", `<div class="tile"><div class="k">Explorer API unreachable</div><div class="k">${/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? `Start it with <span class="mono">npm run explorer</span>` : "Trying again every few seconds"}</div></div>`);
    ownerButtons().forEach((b) => (b.disabled = true));
    unreadable = true;
    return;
  }
  if (s.noAccount) return showChooser();
  const error = s.error || e.error;
  if (error) {
    // Any error on an account already on screen (for example "preflight queue
    // full"): keep what it shows and try again on the next refresh.
    if (last?.s?.contractId === account) {
      put("status", `<span class="dot bad"></span><b>Retrying</b><span class="muted net">· testnet is busy</span>`);
      return;
    }
    const passing = PASSING.test(error);
    if (passing && !busySince) busySince = Date.now();
    // A busy testnet at the first read: say so for a minute, then show its error. Every refresh tries again.
    if (passing && Date.now() - busySince < 60000) {
      return notOpen(`<span class="dot bad"></span><b>Retrying</b><span class="muted net">· testnet is busy</span>`,
        `Opening ${esc(short(account))}: testnet is busy, trying again…`,
        `<div class="k">Testnet is busy</div><div class="k">Reading the account again every few seconds…</div>`);
    }
    return notOpen(`<span class="dot bad"></span><b class="bad">Error</b>${passing ? `<span class="muted net">· still trying</span>` : ""}`,
      `Could not open ${esc(short(account))}: ${passing ? `${esc(String(error).replace(/[.\s]+$/, ""))}. Still trying every few seconds.` : esc(error)}`,
      `<div class="k">The explorer could not read the account</div><div class="k">${esc(error)}</div>`);
  }
  busySince = 0;
  if (unreadable) {
    ownerButtons().forEach((b) => (b.disabled = false));
    unreadable = false;
  }
  last = { s, e };
  merchantNames = (await config).merchantNames || {};
  renderWallet();
  renderAccountPick();
  try {
    render(s, e);
  } catch (err) {
    console.error("console render failed", err);
  }
  renderLive();
}

// ---------- live payments (only on the live site's own account) ----------
const LIVE_LOG = "revoke-live-log";
const liveLog = () => {
  try { return JSON.parse(sessionStorage.getItem(LIVE_LOG) || "[]"); } catch { return []; }
};
let livePaying = false;
async function renderLive() {
  const box = $("live-pay");
  if (!box) return;
  const c = await config;
  const on = Boolean(c.live && account === c.live.account);
  box.hidden = !on;
  if (!on) return;
  if (!box.dataset.ready) {
    box.dataset.ready = "1";
    const cities = Object.entries(c.live.cities || {}).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("");
    const refusals = c.live.items.filter((it) => it.expect);
    put("live-items", c.live.items.map((it) =>
      `<button type="button" data-live-pay="${esc(it.id)}"${it.expect ? "" : ' class="primary"'}>${esc(itemLabel(it))}</button>` +
      (it.id === "weather" && cities ? `<label class="live-city">in <select id="live-city" aria-label="City for the weather">${cities}</select></label>` : "")).join("") +
      (refusals.length ? `<p class="muted live-note">Expect the “Try” ones to be refused: ${refusals.map((it) => `the ${esc(it.name.toLowerCase())} because it is ${esc(it.expect.replace(/^Merchant C is /, ""))}`).join("; ")}.</p>` : ""));
  }
  if (!livePaying) put("live-log", liveLog().map((x) => `<li><span class="muted">${esc(new Date(x.at).toLocaleTimeString())}</span> ${resultHtml(x.r)}</li>`).join(""));
  document.querySelectorAll("[data-live-pay]").forEach((b) => (b.disabled = livePaying));
}
async function runLive(id) {
  if (livePaying) return;
  livePaying = true;
  document.querySelectorAll("[data-live-pay]").forEach((b) => (b.disabled = true));
  const li = document.createElement("li");
  li.innerHTML = `<span class="muted">Paying: the agent signs, the facilitator settles, and Stellar confirms in about 10 seconds…</span>`;
  $("live-log")?.prepend(li);
  const r = await livePay(id, $("live-city")?.value);
  sessionStorage.setItem(LIVE_LOG, JSON.stringify([{ at: Date.now(), r }, ...liveLog()].slice(0, 8)));
  livePaying = false;
  await renderLive();
  refresh();
}

// ---------- wiring ----------
async function copy(btn) {
  const text = btn.dataset.copy ?? $(btn.dataset.copyFrom)?.textContent ?? "";
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied";
  } catch {
    btn.textContent = "Select it";
  }
  setTimeout(() => (btn.textContent = "Copy"), 1500);
}

// Move money (Overview): fund from the owner's wallet, or take money out.
const money = $("money");
if (money) {
  money.onsubmit = (ev) => ev.preventDefault();
  const amount = () => Number(money.amount.value);
  const moveMoney = (action) => {
    if (!(amount() > 0)) return toast(`<span class="bad">Enter an amount above 0.</span>`, true);
    owner(action, { amount: money.amount.value, token: money.token.value });
  };
  $("fund").onclick = () => moveMoney("fund");
  const out = $("withdraw");
  out.onclick = () => canSign("withdraw") && confirmClick(out, () => moveMoney("withdraw"));
}
fillTokens();

const freezeBtn = $("freeze");
if (freezeBtn) freezeBtn.onclick = () => canSign("freeze") && confirmClick(freezeBtn, () => owner("freeze"));
const unfreezeBtn = $("unfreeze");
if (unfreezeBtn) unfreezeBtn.onclick = () => owner("unfreeze");
const grantForm = form();
if (grantForm) {
  grantForm.onsubmit = submitGrant;
  grantForm.addEventListener("input", preview);
  grantForm.addEventListener("reset", () => setTimeout(() => { put("form-problems", ""); preview(); }));
  preview();
}
document.addEventListener("click", (ev) => {
  const lp = ev.target.closest("[data-live-pay]");
  if (lp) return runLive(lp.dataset.livePay);
  const accept = ev.target.closest("[data-deal-accept]");
  if (accept) return canSign("escrow_accept") && confirmClick(accept, () => owner("escrow_accept", { id: accept.dataset.dealAccept }));
  const dispute = ev.target.closest("[data-deal-dispute]");
  if (dispute) return canSign("escrow_dispute") && confirmClick(dispute, () => owner("escrow_dispute", { id: dispute.dataset.dealDispute }));
  const revoke = ev.target.closest("[data-revoke]");
  if (revoke) return canSign("revoke") && confirmClick(revoke, () => owner("revoke", { agent: revoke.dataset.revoke }));
  if (ev.target.closest("[data-exit-try]")) return openAccount("");
  const edit = ev.target.closest("[data-edit]");
  if (edit) return fillForm(edit.dataset.edit, true);
  const c = ev.target.closest("[data-copy], [data-copy-from]");
  if (c) return copy(c);
  if (ev.target.closest(".toast-x")) toast("");
  const pick = ev.target.closest("[data-wallet-pick]");
  if (pick) return connectWallet(false, pick.dataset.walletPick);
  const tk = ev.target.closest("[data-testkey]");
  if (tk) return testKeyAction(tk);
  const w = ev.target.closest("[data-wallet]");
  if (w) return w.dataset.wallet === "connect" ? connectWallet() : disconnectWallet();
});

/** Follow account switches made inside the wallet. */
async function followWallet() {
  if (!wallet) return;
  try {
    const address = await wallet.w.address();
    if (!wallet) return;
    if (!address) {
      wallet = null;
      renderWallet();
    } else if (address !== wallet.address) {
      wallet = { ...wallet, address };
      renderWallet();
      loadOwned();
      toast(`Your wallet switched to ${short(address)} (${esc(walletRole(address) || "checking")}).`);
    }
  } catch {}
}

carryAccount();
renderWallet();
if (remembered()) connectWallet(true);
refresh();
setInterval(() => {
  refresh();
  followWallet();
}, 5000);
