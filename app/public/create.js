// "Create your account": a wallet creates a Revoke account that it owns,
// funds it, can turn on escrow, and gives an agent an allowance. The explorer
// builds and simulates each transaction, the wallet signs it (and pays its
// own network fee), and the explorer relays it. Every step's "done" state is
// read back from the chain, not remembered by the page.
import { allowanceSummary, checkAllowance, esc, isAccountId, isAddress, short, tok, withAccount } from "/console-lib.js";
import { TESTNET, agentKey, testKey, walletById } from "/wallet.js";
import { itemLabel, resultHtml } from "/live.js";

const $ = (id) => document.getElementById(id);
const ACCOUNT_KEY = "revoke-account"; // the account the console pages show
const MINE_KEY = "revoke-created"; // accounts created in this browser: [{ id, owner }]
const REMEMBER = "revoke-wallet";
const MIN_XLM = 5e7; // 5 XLM, in stroops: enough for fees and a first deposit
const txLink = (h) =>
  h ? `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/tx/${esc(h)}">${esc(h.slice(0, 10))}…</a>` : "";
const contractLink = (id) =>
  `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/contract/${esc(id)}">${esc(short(id))} ↗</a>`;

let cfg = { tokens: [], merchants: [] };
let wallet = null; // { address, w }
let info = null; // { exists, xlm } for the wallet's address
let account = null; // the account being set up
let state = null; // /api/state for it
let agentInfo = { address: null, exists: null };
let browserAgent = null; // this browser's agent key (wallet.js agentKey), if it has one
let lastBuy = ""; // the latest result of "Try your agent now", as HTML
let busy = false;

// ---------- messages ----------
let toastTimer;
function toast(html, keep = false) {
  const el = $("toast");
  clearTimeout(toastTimer);
  el.hidden = !html;
  el.innerHTML = html ? `<span>${html}</span><button type="button" class="toast-x" aria-label="Dismiss">×</button>` : "";
  if (html && !keep) toastTimer = setTimeout(() => (el.hidden = true), 12000);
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

// ---------- wallet ----------
async function connect(quiet = false, id = null) {
  const w = walletById(id || (localStorage.getItem(REMEMBER) === "1" ? "varial" : localStorage.getItem(REMEMBER) || "varial"));
  try {
    if (!(await w.available())) {
      if (!quiet) toast(`No Stellar wallet found. Install Varial (formerly Freighter) from <a target="_blank" rel="noopener" href="https://varialwallet.com/">varialwallet.com</a>, then reload this page. Or <button type="button" class="link" data-act="connect-testkey">use a test key in this browser</button>: a new Stellar testnet key, kept only in this browser.`, true);
      return;
    }
    if (quiet && !(await w.allowed())) return;
    const address = await w.connect(quiet);
    const net = await w.network();
    if (net.passphrase !== TESTNET) {
      if (!quiet) toast(`<span class="bad">Your wallet is on ${esc(net.name || "another network")}. Switch it to Testnet and connect again.</span>`, true);
      return;
    }
    wallet = { address, w };
    localStorage.setItem(REMEMBER, w.id);
    await pickAccount();
    if (!quiet) toast(w.asks === false
      ? `<span class="ok">Test key ready.</span> Each step below signs one transaction with it, at once.`
      : `<span class="ok">Wallet connected.</span> Each step below asks your wallet to approve one transaction.`);
  } catch (err) {
    if (!quiet) toast(`<span class="bad">${esc(err.message)}</span>`, true);
  }
  await reload();
}

function disconnect() {
  wallet?.w.disconnect();
  wallet = null;
  account = null;
  state = null;
  localStorage.removeItem(REMEMBER);
  reload();
}

function renderWallet() {
  $("wallet").innerHTML = wallet
    ? `<span class="wallet-on" title="${esc(wallet.address)}"><span class="mono">${short(wallet.address)}</span><button type="button" class="wallet-x" data-act="disconnect" aria-label="Disconnect wallet" title="Disconnect">×</button></span>`
    : `<button type="button" class="wallet-btn" data-act="connect">Connect wallet</button>`;
}

// ---------- which account ----------
const mine = () => {
  try { return JSON.parse(localStorage.getItem(MINE_KEY) || "[]"); } catch { return []; }
};

/** The account this wallet is setting up: ?account=, else the last one it created here, else one the console knows it owns. */
async function pickAccount() {
  const asked = new URLSearchParams(location.search).get("account");
  const candidates = [asked, ...mine().filter((m) => m.owner === wallet.address).map((m) => m.id).reverse()];
  try {
    // The console checks each remembered account's owner on chain.
    const ids = [...new Set(candidates.filter(isAccountId))].slice(0, 10).join(",");
    const known = (await (await fetch(`/api/accounts?owner=${wallet.address}${ids ? `&ids=${ids}` : ""}`)).json()).accounts || [];
    candidates.push(...known.filter((a) => !a.demo).map((a) => a.id));
  } catch {}
  account = candidates.find(isAccountId) || null;
  // Keep the account in the address bar, so a reload or a shared link opens the same one.
  if (account) history.replaceState(null, "", withAccount(location.pathname, account));
}

async function reload() {
  if (wallet) info = await fetch(`/api/address?address=${wallet.address}`).then((r) => r.json()).catch(() => null);
  if (account) {
    const r = await fetch(withAccount("/api/state", account)).catch(() => null);
    state = r?.ok ? await r.json() : null;
    // Only an account this wallet owns can be set up here.
    if (state && wallet && state.owner !== wallet.address) {
      account = null;
      state = null;
      history.replaceState(null, "", location.pathname);
    }
  }
  render();
}

// ---------- each step's state ----------
const steps = () => {
  const now = Date.now() / 1000;
  const funded = (state?.balances || []).some((b) => Number(b.amount) > 0);
  const agentOn = (state?.agents || []).some((a) => a.grant && Number(a.grant.expires_at) > now);
  const s = {
    wallet: Boolean(wallet),
    xlm: Boolean(info?.exists && Number(info.xlm) >= MIN_XLM),
    create: Boolean(state),
    fund: funded,
    escrow: Boolean(state?.escrow),
    agent: agentOn,
  };
  s.connect = s.agent;
  return s;
};

function mark(id, done, locked, lockText) {
  const li = $(`step-${id}`);
  li.classList.toggle("done", done);
  li.classList.toggle("locked", locked && !done);
  li.querySelector("[data-state]").innerHTML = done
    ? `<span class="pill ok">Done</span>`
    : locked ? `<span class="pill muted">${esc(lockText)}</span>` : `<span class="pill warn">To do</span>`;
}

const FIELDS = "input[name], select[name], textarea[name]";
const body = (id, html) => {
  const el = $(`step-${id}`).querySelector("[data-body]");
  // Never redraw a field someone is typing in.
  if (el.contains(document.activeElement) && document.activeElement.matches(FIELDS)) return;
  // Redraw, keeping what was typed or chosen in fields that are still there.
  const kept = [...el.querySelectorAll(FIELDS)]
    .filter((f) => f.type !== "radio" || f.checked)
    .map((f) => [f.name, f.value]);
  el.innerHTML = html;
  for (const [name, value] of kept) {
    for (const f of el.querySelectorAll(`[name="${CSS.escape(name)}"]`)) {
      if (f.type === "radio") f.checked = f.value === value;
      else if (f.tagName !== "SELECT" || [...f.options].some((o) => o.value === value)) f.value = value;
    }
  }
};
const disabled = () => (busy ? " disabled" : "");
const tokenOptions = (selected) =>
  cfg.tokens.map((t) => `<option value="${esc(t.contract)}" data-symbol="${esc(t.symbol)}"${t.contract === selected ? " selected" : ""}>${esc(t.symbol)}</option>`).join("");

function render() {
  renderWallet();
  const s = steps();

  mark("wallet", s.wallet, false);
  body("wallet", s.wallet
    ? `<p>Connected as <span class="mono" title="${esc(wallet.address)}">${esc(short(wallet.address))}</span>. This address will own the account: only it can change allowances or take money out.</p>` +
      (wallet.w.id === testKey.id
        ? `<p class="note">This is a test key, kept only in this browser. Anyone who can use this browser can use it, and clearing this site's data deletes it, along with your way to manage the account here. Copy its secret key to keep it, for example to use it with the CLI.</p>
           <div class="row"><button type="button" data-act="copy-key">Copy the secret key</button><button type="button" data-act="forget-key">Forget the test key</button></div>`
        : "")
    : `<p>Use <a target="_blank" rel="noopener" href="https://varialwallet.com/">Varial</a>, the Stellar Development Foundation's browser wallet (formerly Freighter). Install it, create or add an account, and switch it to <b>Testnet</b>.</p>
       <div class="row"><button type="button" class="primary" data-act="connect">Connect wallet</button></div>
       <p class="muted">No wallet? <button type="button" class="link" data-act="connect-testkey">Use a test key in this browser</button>: a new Stellar testnet key, made and kept in this browser. It signs for testnet only, and anyone who can use this browser can use it.</p>`);

  mark("xlm", s.xlm, !s.wallet, "Connect first");
  body("xlm", !s.wallet ? `<p class="muted">Your wallet's address needs a little test XLM for network fees and a first deposit.</p>`
    : s.xlm ? `<p>Your address holds ${tok(info.xlm)} test XLM.</p>`
      : `<p>${info?.exists ? `Your address holds only ${tok(info.xlm)} XLM.` : "Your address does not exist on testnet yet."} Friendbot, Stellar's testnet faucet, sends 10,000 test XLM (no value).</p>
         <div class="row"><button type="button" class="primary" data-act="friendbot"${disabled()}>Get test XLM</button></div>`);

  mark("create", s.create, !s.xlm, "Needs test XLM");
  if (s.create) {
    body("create", `<p>Your Revoke account is ${contractLink(account)}. You are its owner${state.guardian === state.owner ? ", and its only guardian" : state.guardian === cfg.watcher ? `; this console's watcher is its guardian (it can freeze, never spend)` : ""}.</p>
      <div class="row"><a class="btn-link" href="${esc(withAccount("/console/", account))}">Open it in the console →</a><button type="button" data-act="another"${disabled()}>Create another account</button></div>`);
  } else {
    body("create", `<p>This deploys a new account from the Revoke contract code already on testnet (code <span class="mono">${esc(String(cfg.wasmHash || "").slice(0, 8))}…</span>). Your wallet becomes its owner and pays the network fee, a few hundredths of an XLM.</p>
      ${cfg.watcher ? `<fieldset class="choice"><legend>Guardian</legend>
        <label><input type="radio" name="guardian" value="watcher" checked><span>This console's watcher <span class="mono">${esc(short(cfg.watcher))}</span> may freeze the account when it sees a burst of payments. It can never spend.${cfg.watchEvery ? ` On this site it looks ${esc(cfg.watchEvery)}.` : ""}</span></label>
        <label><input type="radio" name="guardian" value="self"><span>No watcher: only you can freeze.</span></label></fieldset>`
        : `<p class="muted">This console has no watcher key, so you will be the account's only guardian.</p>`}
      <div class="row"><button type="button" class="primary" data-act="create"${s.xlm ? disabled() : " disabled"}>Create my account</button></div>`);
  }

  const held = (state?.balances || []).filter((b) => Number(b.amount) > 0).map((b) => `${tok(b.amount)} ${esc(b.symbol)}`).join(" + ");
  mark("fund", s.fund, !s.create, "Create the account first");
  body("fund", `<p>${s.fund ? `The account holds ${held}. Add more any time.` : "Move money from your wallet into the account. Your agent will spend from here, within its allowance."} USDC needs a USDC trustline and balance in your wallet first.</p>
    <form class="row" data-form="fund" novalidate>
      <label>Amount<input name="amount" type="number" step="any" min="0" value="20"></label>
      <label>Token<select name="token">${tokenOptions(cfg.tokens[0]?.contract)}</select></label>
      <button type="submit" class="primary"${s.create ? disabled() : " disabled"}>Add money</button>
    </form>`);

  mark("escrow", s.escrow, !s.create, "Create the account first");
  body("escrow", s.escrow
    ? `<p>Escrow is on: judge <span class="mono">${esc(short(state.escrow.judge))}</span>, ${esc(state.escrow.window_secs)} seconds to complain, escrow contract ${contractLink(state.escrow.contract)}.</p>`
    : `<p>With escrow, your agent can pay into a deal and check the answer before the merchant gets the money. A bad answer is disputed and the judge decides. The default judge is this project's judge key; any Stellar address other than yours can be the judge.</p>
      <form class="row" data-form="escrow" novalidate>
        <label class="wide">Judge<input name="judge" class="mono" value="${esc(cfg.judge || "")}" spellcheck="false" autocomplete="off"></label>
        <label>Seconds to complain<input name="window" type="number" step="1" min="30" max="604800" value="120"></label>
        <button type="submit" class="primary"${s.create ? disabled() : " disabled"}>Turn on escrow</button>
      </form>`);

  mark("agent", s.agent, !s.create, "Create the account first");
  const granted = (state?.agents || []).filter((a) => a.grant);
  // On a console with the test shop, an agent key kept in this browser lets
  // the owner watch the allowance work at once (the last step).
  const agentKeyNote = !cfg.shop ? "" : `<p class="note">To see your allowance at work right away, <button type="button" data-act="make-agent"${s.create ? disabled() : " disabled"}>${browserAgent ? "use this browser's agent key" : "make an agent key in this browser"}</button>, give it an allowance below, then let it buy from this site's test shop in the last step. It is a testnet key kept only in this browser: anyone who can use this browser can use it, and clearing this site's data deletes it.${browserAgent ? ` Its address: <span class="mono">${esc(short(browserAgent))}</span>.` : ""}</p>`;
  body("agent", `<p>${granted.length ? `Agents with an allowance: ${granted.map((a) => `<span class="mono">${esc(short(a.agent))}</span>`).join(", ")}. ` : ""}Your agent makes its own key and gives you only its address (G…). Any Stellar key works: for example, generate one with Stellar Laboratory (<a target="_blank" rel="noopener" href="https://lab.stellar.org/">lab.stellar.org</a>) and give its secret only to your agent, or run <span class="mono">stellar keys generate my-agent</span> if you use the Stellar CLI. The agent never holds your money; it signs, and your account checks every payment.</p>
    ${agentKeyNote}
    <form class="grid-form" data-form="agent" novalidate>
      <label class="wide">Agent address<input name="agent" class="mono" placeholder="G…" spellcheck="false" autocomplete="off"></label>
      <div class="wide" data-agent-open></div>
      <label>Daily budget<input name="budget" type="number" step="any" min="0" value="10"></label>
      <label>Per-payment cap<input name="perCall" type="number" step="any" min="0" value="2"></label>
      <label>Max payments per window<input name="maxCalls" type="number" step="1" min="0" max="50" value="3"></label>
      <label>Window (seconds)<input name="window" type="number" step="1" min="1" max="86400" value="60"></label>
      <label>Days valid<input name="days" type="number" step="1" min="1" value="30"></label>
      <label>Token<select name="token">${tokenOptions(state?.agents?.find((a) => a.grant)?.grant.token || cfg.tokens[0]?.contract)}</select></label>
      <label class="wide"><span>Merchants, one per line as <span class="mono">G…:daily cap</span></span><textarea name="merchants" spellcheck="false">${esc(cfg.merchants.map((m) => `${m.address}:5`).join("\n"))}</textarea><small>${!cfg.merchants.length ? "Payments to any other address are refused."
        : cfg.merchantsFrom === "shop" ? `Filled in: ${cfg.merchants.map((m) => esc(m.name)).join(" and ")}, the test merchants this site's shop sells from, 5 a day each. Payments to any other address are refused.`
          : `Filled in: ${cfg.merchants.map((m) => esc(m.name)).join(" and ")} from this console's setup, 5 a day each.`}</small></label>
      <p class="summary wide" data-summary aria-live="polite"></p>
      <div class="problems wide" data-problems role="alert"></div>
      <div class="wide row"><button type="submit" class="primary"${s.create ? disabled() : " disabled"}>Save allowance</button></div>
    </form>`);
  agentPreview();

  mark("connect", s.connect, !s.agent, "Give an allowance first");
  const agentAddr = granted[0]?.agent;
  // The CLI and the MCP server read the token from the allowance; payingFetch()
  // in code pays XLM unless TOKEN_CONTRACT (or its token option) says otherwise.
  const grantToken = granted[0]?.grant?.token;
  const grantSymbol = cfg.tokens.find((t) => t.contract === grantToken)?.symbol;
  const tokenLine = grantToken && grantSymbol !== "XLM"
    ? `\nTOKEN_CONTRACT=${esc(grantToken)}   # ${esc(grantSymbol || "the allowance's token")}: only payingFetch() in code needs this`
    : "";
  body("connect", s.connect
    ? `<p>Give your agent two settings. Keep the agent's secret on the agent's machine; never paste it into a web page.</p>
      <div class="codebox"><pre><code id="code-env">REVOKE_CONTRACT=${esc(account)}
AGENT_SECRET=S…   # the secret of ${esc(agentAddr || "your agent's key")}${tokenLine}</code></pre><button type="button" class="copy" data-copy-from="code-env">Copy</button></div>
      <p>Then the agent pays with <span class="mono">payingFetch()</span> (see <a href="/console/start.html#developer">How to use it</a>), from the terminal with <span class="mono">stellar revoke pay &lt;url&gt;</span>, or as a tool in Claude or Cursor through the Revoke MCP server (<a href="/console/start.html#mcp">set up</a>).</p>
      <div class="row"><a class="btn-link" href="${esc(withAccount("/console/", account))}">Open your account in the console →</a></div>${tryAgentHtml()}`
    : `<p class="muted">Once an agent has an allowance, this step shows the two settings it needs.</p>`);
}

/** The last step's "Try your agent now": only on a console with the test shop, for this browser's agent key, while its allowance lasts. */
function tryAgentHtml() {
  const now = Date.now() / 1000;
  const live = (state?.agents || []).some((a) => a.agent === browserAgent && a.grant && Number(a.grant.expires_at) > now);
  if (!cfg.shop || !browserAgent || !live) return "";
  const watched = cfg.watcher && state?.guardian === cfg.watcher;
  return `<div class="try-agent" data-try-agent>
      <p><b>Try your agent now.</b> This browser's agent key <span class="mono">${esc(short(browserAgent))}</span> buys from this site's test shop over x402, paying from your account. Your account's contract checks each payment against the allowance you set, and refuses what it does not allow.</p>
      <div class="row">${cfg.shop.items.map((it) => `<button type="button" data-act="buy" data-item="${esc(it.id)}"${disabled()}>${esc(itemLabel(it))}</button>`).join("")}</div>
      <p data-buy-result aria-live="polite">${lastBuy}</p>
      ${watched ? `<p class="note">This site's watcher is your account's guardian: if your agent makes 3 payments within a minute, the watcher freezes the account. That is the automatic freeze at work. Unfreeze it in the console.</p>` : ""}
    </div>`;
}

/** This browser's agent key buys one item: the console builds the payment, the key signs the account's authorization, the console pays over x402. */
async function buyAsAgent(item) {
  if (busy) return;
  busy = true;
  render();
  const started = Date.now();
  let r;
  try {
    toast(`<span class="muted">Your agent is paying…</span>`, true);
    const city = Object.keys(cfg.shop?.cities || {})[0] || "";
    const p = await postJSON("/api/wallet/agentpay/prepare", { account, agent: browserAgent, item });
    const signature = await agentKey.signPreimage(p.preimage);
    r = await postJSON("/api/wallet/agentpay/finish", { account, agent: browserAgent, item, city, entry: p.entry, expiration: p.expiration, signature });
  } catch (err) {
    r = { ok: false, item: cfg.shop?.items.find((x) => x.id === item), error: err.message };
  }
  r.secs = Math.max(1, Math.round((Date.now() - started) / 1000));
  lastBuy = resultHtml(r, { shared: false });
  toast("");
  busy = false;
  await reload();
}

/** The allowance in words, problems, and whether the agent's address exists yet. */
async function agentPreview() {
  const f = document.querySelector('[data-form="agent"]');
  if (!f) return;
  const v = Object.fromEntries(new FormData(f));
  const symbol = f.token.selectedOptions[0]?.dataset.symbol || "XLM";
  f.querySelector("[data-summary]").textContent = allowanceSummary(v, symbol);
  const a = v.agent.trim();
  const slot = f.querySelector("[data-agent-open]");
  if (!/^G[A-Z2-7]{55}$/.test(a)) {
    slot.innerHTML = "";
    return;
  }
  if (agentInfo.address !== a) {
    agentInfo = { address: a, exists: null };
    agentInfo = { address: a, ...(await fetch(`/api/address?address=${a}`).then((r) => r.json()).catch(() => ({ exists: null }))) };
  }
  slot.innerHTML = agentInfo.exists === false
    ? `<p class="note">This address does not exist on Stellar yet, and an address must exist to sign. <button type="button" data-act="open-agent"${disabled()}>Open it with 2 XLM from your wallet</button></p>`
    : "";
}

// ---------- actions ----------
async function signAndSend(action, extra) {
  const prepared = await postJSON("/api/wallet/prepare", { ...extra, action, source: wallet.address });
  toast(`<span class="muted">${wallet.w.asks === false ? "Signing with this browser's test key…" : "Approve the transaction in your wallet…"}</span>`, true);
  const signed = await wallet.w.signTransaction(prepared.xdr, prepared.networkPassphrase, wallet.address);
  toast(`<span class="muted">Sending to Stellar testnet…</span>`, true);
  return { ...prepared, ...(await postJSON("/api/wallet/submit", { xdr: signed })) };
}

async function run(label, fn) {
  if (busy) return;
  busy = true;
  // Let every step redraw (fields keep their values), with its buttons disabled.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  render();
  try {
    const r = await fn();
    toast(`<span class="ok">${esc(label)}</span> ${txLink(r?.tx)}`);
  } catch (err) {
    toast(`<span class="bad">${esc(err.message)}</span>`, true);
  }
  busy = false;
  await reload();
}

const actions = {
  connect: () => connect(),
  "connect-testkey": () => connect(false, testKey.id),
  "copy-key": async () => {
    try {
      await navigator.clipboard.writeText(testKey.secret() || "");
      toast(`<span class="ok">Secret key copied.</span> Keep it private: it owns this account.`, true);
    } catch {
      toast(`<span class="bad">The browser did not allow copying.</span>`, true);
    }
  },
  "forget-key": (btn) => {
    // A second click within 4 seconds deletes it (no browser dialog).
    if (!btn.dataset.armed) {
      btn.dataset.armed = "1";
      btn.textContent = "Click again to delete the key";
      setTimeout(() => { delete btn.dataset.armed; btn.textContent = "Forget the test key"; }, 4000);
      return;
    }
    testKey.forget();
    disconnect();
    toast("The test key is deleted from this browser. Accounts it owned can no longer be managed here.", true);
  },
  disconnect,
  friendbot: () => run("Test XLM received", async () => {
    toast(`<span class="muted">Asking friendbot…</span>`, true);
    await postJSON("/api/friendbot", { address: wallet.address });
  }),
  create: () => run("Account created", async () => {
    const guardian = document.querySelector('input[name="guardian"]:checked')?.value || "self";
    const r = await signAndSend("create", { guardian });
    account = r.account;
    localStorage.setItem(MINE_KEY, JSON.stringify([...mine().filter((m) => m.id !== account), { id: account, owner: wallet.address }]));
    localStorage.setItem(ACCOUNT_KEY, account);
    history.replaceState(null, "", withAccount(location.pathname, account));
    return r;
  }),
  another: () => {
    account = null;
    state = null;
    history.replaceState(null, "", location.pathname);
    render();
  },
  "make-agent": () => run("This browser's agent key is ready: give it an allowance below", async () => {
    browserAgent = await agentKey.address(true);
    toast(`<span class="muted">Getting test XLM for the agent key, so that it exists on Stellar…</span>`, true);
    await postJSON("/api/friendbot", { address: browserAgent });
    const input = document.querySelector('[data-form="agent"] input[name="agent"]');
    if (input) input.value = browserAgent;
    agentInfo = { address: null, exists: null };
  }),
  buy: (btn) => buyAsAgent(btn.dataset.item),
  "open-agent": () => run("Agent address opened", async () => {
    const r = await signAndSend("open", { destination: agentInfo.address, amount: 2 });
    agentInfo = { address: null, exists: null }; // look the address up again
    return r;
  }),
};

const forms = {
  fund: (v) => run("Money added", () => {
    if (!(Number(v.amount) > 0)) throw new Error("Enter an amount above 0.");
    return signAndSend("fund", { account, amount: v.amount, token: v.token });
  }),
  escrow: (v) => run("Escrow turned on", () => signAndSend("set_escrow", { account, judge: v.judge.trim(), window: v.window })),
  agent: (v, f) => {
    const problems = checkAllowance(v);
    f.querySelector("[data-problems]").innerHTML = problems.length ? `<ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : "";
    if (problems.length) return;
    if (!isAddress(v.agent) || !v.agent.trim().startsWith("G")) return toast(`<span class="bad">The agent address should start with G.</span>`, true);
    return run("Allowance saved", () => signAndSend("grant", {
      account, ...v, agent: v.agent.trim(), merchants: v.merchants.split(/\r?\n/).map((m) => m.trim()).filter(Boolean),
    }));
  },
};

document.addEventListener("click", async (ev) => {
  const a = ev.target.closest("[data-act]");
  if (a && actions[a.dataset.act]) return actions[a.dataset.act](a);
  const c = ev.target.closest("[data-copy-from]");
  if (c) {
    try {
      await navigator.clipboard.writeText($(c.dataset.copyFrom).textContent);
      c.textContent = "Copied";
    } catch {
      c.textContent = "Select it";
    }
    setTimeout(() => (c.textContent = "Copy"), 1500);
  }
  if (ev.target.closest(".toast-x")) toast("");
});
document.addEventListener("submit", (ev) => {
  const f = ev.target.closest("[data-form]");
  if (!f) return;
  ev.preventDefault();
  forms[f.dataset.form]?.(Object.fromEntries(new FormData(f)), f);
});
document.addEventListener("input", (ev) => {
  if (ev.target.closest('[data-form="agent"]')) agentPreview();
});

cfg = await fetch("/api/config").then((r) => r.json()).catch(() => cfg);
if (cfg.shop && agentKey.has()) browserAgent = await agentKey.address().catch(() => null);
if (localStorage.getItem(REMEMBER)) await connect(true);
else await reload();
setInterval(() => {
  if (!busy && !document.activeElement?.matches(FIELDS)) reload();
}, 8000);
