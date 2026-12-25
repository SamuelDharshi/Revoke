// Pure helpers for the owner console. No DOM: the console pages and `npm test` both import this.

const UNIT = 1e7; // stroops per token
const DAY_S = 86400;
const num = (x) => Number(x || 0).toLocaleString("en-US", { maximumFractionDigits: 7 });

/** A token amount from stroops, for display: "5000000" → "0.5". */
export const tok = (stroops) => num(Number(stroops) / UNIT);

/** A token amount from stroops, for a form field (no thousands separators). */
export const units = (stroops) => String(Number(stroops) / UNIT);

/** "GCKU6O…QMYD" */
export const short = (addr) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "");

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * A merchant for display, as HTML: the name this console gives it (its own
 * test merchants, from /api/config), else its short address. The full address
 * stays in the tooltip.
 */
export const merchantLabel = (address, names = {}) => {
  const name = Object.hasOwn(names, address) ? names[address] : null;
  return name
    ? `<span title="${esc(address)}">${esc(name)}</span>`
    : `<span class="mono" title="${esc(address)}">${esc(short(address))}</span>`;
};

/** A contract address (C…), the form of a Revoke account's address. */
export const isAccountId = (s) => /^C[A-Z2-7]{55}$/.test(String(s || ""));

/** `path` with ?account= (or &account=) added when an account is chosen. */
export const withAccount = (path, account) =>
  isAccountId(account) ? `${path}${path.includes("?") ? "&" : "?"}account=${account}` : path;

/** A Stellar account (G…) or contract (C…) address. */
export const isAddress = (s) => /^[GC][A-Z2-7]{55}$/.test(String(s || "").trim());

/**
 * Where an agent stands: "active", "frozen", "expired", "revoked" or "none" (never granted).
 * @param {{grant: object|null}} a  one entry of /api/state's `agents`
 */
export function agentStatus(a, frozen, nowS, wasRevoked = false) {
  if (!a.grant) return wasRevoked ? "revoked" : "none";
  if (nowS >= Number(a.grant.expires_at)) return "expired";
  return frozen ? "frozen" : "active";
}

/** Stroops one agent paid one merchant today (the UTC day, as the contract counts it), from indexed spend events. */
export function spentTodayAt(events, agent, merchant, nowMs) {
  const day = Math.floor(nowMs / 1000 / DAY_S);
  return events
    .filter((e) => e.kind === "spend" && e.topics[0] === agent && e.topics[1] === merchant
      && Math.floor(Date.parse(e.at) / 1000 / DAY_S) === day)
    .reduce((sum, e) => sum + Number(e.data.amount), 0);
}

/** "G…:5" lines → the merchants that parse, and the lines that do not. */
export function parseMerchants(text) {
  const merchants = [];
  const bad = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [address, cap, ...rest] = line.split(":").map((x) => x.trim());
    if (rest.length || !isAddress(address) || !(Number(cap) > 0)) bad.push(line);
    else merchants.push({ address, cap: Number(cap) });
  }
  return { merchants, bad };
}

/**
 * Check the allowance form against the rules the contract enforces (check_policy),
 * so mistakes are caught before a transaction is sent. Returns the problems found.
 * @param {{agent, budget, perCall, maxCalls, window, days, merchants: string}} f
 */
export function checkAllowance(f) {
  const problems = [];
  const n = (x) => Number(x);
  if (!isAddress(f.agent)) problems.push("The agent address should be a Stellar address: G or C followed by 55 letters and digits.");
  if (!(n(f.budget) > 0)) problems.push("The daily budget must be more than 0.");
  if (!(n(f.perCall) > 0)) problems.push("The per-payment cap must be more than 0.");
  else if (n(f.perCall) > n(f.budget)) problems.push("The per-payment cap cannot be more than the daily budget.");
  const calls = n(f.maxCalls || 0);
  if (!Number.isInteger(calls) || calls < 0 || calls > 50) problems.push("Max payments per window must be a whole number from 0 to 50.");
  else if (calls > 0 && !(n(f.window) >= 1 && n(f.window) <= DAY_S)) problems.push("The window must be from 1 to 86400 seconds.");
  if (!(n(f.days) > 0)) problems.push("Days valid must be more than 0.");
  const { merchants, bad } = parseMerchants(f.merchants);
  if (!merchants.length && !bad.length) problems.push("Add at least one merchant.");
  for (const line of bad) problems.push(`"${line}" should be a merchant address, a colon and a daily cap above 0.`);
  return problems;
}

/** The allowance in one plain sentence, shown under the form as it is filled in. */
export function allowanceSummary(f, symbol = "XLM") {
  const { merchants } = parseMerchants(f.merchants);
  const parts = [`Up to ${num(f.budget)} ${symbol} a day`, `at most ${num(f.perCall)} per payment`];
  parts.push(merchants.length
    ? `only at ${merchants.length === 1 ? "1 merchant" : `${merchants.length} merchants`} (${merchants.map((m) => `${short(m.address)} up to ${num(m.cap)} a day`).join(", ")})`
    : "at no merchant yet");
  const calls = Number(f.maxCalls || 0);
  parts.push(calls > 0 ? `at most ${calls} payment${calls === 1 ? "" : "s"} every ${num(f.window)} seconds` : "with no rate limit");
  return `${parts.join(", ")}, for ${num(f.days)} day${Number(f.days) === 1 ? "" : "s"}.`;
}

/** What a policy event changed, for the policy-changes table. */
export function adminDetail(ev) {
  if (ev.kind === "frozen") return `${ev.data.frozen ? "frozen" : "unfrozen"} by ${short(ev.data.by)}`;
  if (ev.kind === "escrow") return `escrow ${short(ev.data.contract)} · judge ${short(ev.data.judge)} · ${ev.data.window_secs}s to complain`;
  if (ev.kind === "owner" || ev.kind === "guardian") return `${short(ev.data.old)} → ${short(ev.data.new)}`;
  return short(ev.topics[0] || "");
}

// ---------- escrow deals ----------
const DEAL_STATE = {
  opened: "Held", disputed: "Disputed",
  accepted: "Released", claimed: "Released", judge_pay: "Released",
  refunded: "Refunded", judge_refund: "Refunded",
};
/** How a closed deal ended, in words. */
export const DEAL_OUTCOME = {
  accepted: "accepted by the buyer",
  claimed: "claimed by the merchant after the deadline",
  judge_pay: "judge paid the merchant",
  refunded: "merchant refunded it",
  judge_refund: "judge refunded the account",
};

/**
 * Every escrow deal, rebuilt from the escrow contract's events (oldest first).
 * @returns {{id, agent, merchant, amount, releaseAt, status, history: {action, at, tx, by}[]}[]}
 */
export function dealsFrom(events) {
  const deals = new Map();
  for (const ev of events) {
    if (ev.kind !== "deal") continue;
    const id = String(ev.topics[0]);
    const d = deals.get(id) ?? {
      id, agent: ev.data.agent, merchant: ev.data.merchant, amount: String(ev.data.amount),
      releaseAt: Number(ev.data.release_at), status: "Held", history: [],
    };
    d.status = DEAL_STATE[ev.data.action] ?? d.status;
    d.history.push({ action: ev.data.action, at: ev.at, tx: ev.tx, by: ev.data.by ?? null });
    deals.set(id, d);
  }
  return [...deals.values()];
}

/** "in 1m 20s" before the deadline, "passed" after. */
export function untilDeadline(releaseAt, nowS) {
  const left = Math.round(releaseAt - nowS);
  if (left <= 0) return "passed";
  const m = Math.floor(left / 60);
  return m ? `in ${m}m ${left % 60}s` : `in ${left}s`;
}
