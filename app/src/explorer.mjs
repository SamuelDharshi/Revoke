// Revoke explorer: indexes Revoke accounts' events and their escrow deals
// from Stellar RPC (getEvents), labels each spend by rail (x402, escrow or
// direct), watches for unusual spending, and auto-freezes an account with
// the guardian key when it sees a burst (if this explorer's guardian key is
// that account's guardian). It also relays the agent's escrow accept /
// dispute (the guardian key pays the network fee), and serves the owner
// console, including the page where a wallet creates a new Revoke account.
//
// It follows the account in app/.env (if any) and every account created or
// opened through the console, up to MAX_ACCOUNTS. With no app/.env at all it
// still runs, for the create page and any account opened by address.
//
//   npm run explorer   →  http://localhost:4000
//
// Hosted on Vercel (server.mjs), the same app runs as one function, with no
// owner key: nothing listens or polls in the background, each request for
// events catches up first, and the index lives in the instance's temp folder.
// There, a scheduled job calls GET /api/watch to run the watcher (below), and
// src/shop.mjs makes the live site's payments.
import express from "express";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { StrKey, scValToNative, TransactionBuilder } from "@stellar/stellar-sdk";
import {
  ACCOUNT_WASM_HASH, DEFAULT_JUDGE, ESCROW_CONTRACT, LIVE_ACCOUNT, LIVE_AGENT, LIVE_FACILITATOR, LIVE_START_LEDGER, LIVE_WATCHER, PASSPHRASE, ROOT, TOKEN_SYMBOL,
  TRY_ACCOUNT, TRY_AGENT, TRY_FACILITATOR, TRY_MERCHANTS, TRY_START_LEDGER, fromUnits, hostedKey, key, knownTokens, optional, publicKeyOf, server, symbolOf,
} from "./config.mjs";
import { CITIES, agentPay, catalog, liveOn, livePay, mountShop, prepareAgentPay, shopFacilitator, shopOn } from "./shop.mjs";
import { findBursts, recentSpends } from "./watch.mjs";
import { buildGrant, fund as fundAsOwner, send, withdraw as withdrawAsOwner } from "./revokeClient.mjs";
import { getDeal, relay } from "./escrow.mjs";
import {
  acceptWasmHash, acceptedHashes, addressInfo, builder, classifyWalletTx, finishTakeout, finishWithdraw, isRevokeAccount,
  prepareCreate, prepareFund, prepareOpen, prepareTakeout, prepareWithdraw, sendAs, tokenBalance, view, wasmHashOf,
} from "./accounts.mjs";

// ---- anomaly rules (override with env) ----
const BURST_COUNT = Number(process.env.BURST_COUNT || 3); // spends ...
const BURST_WINDOW_S = Number(process.env.BURST_WINDOW_S || 60); // ... within this many seconds
const BUDGET_ALERT = Number(process.env.BUDGET_ALERT || 0.8); // alert at 80% of daily budget
// The same purchase again and again, slowly enough to dodge the burst rule:
// this many payments of the same amount to the same merchant ...
const REPEAT_COUNT = Number(process.env.REPEAT_COUNT || 4);
const REPEAT_WINDOW_S = Number(process.env.REPEAT_WINDOW_S || 1800); // ... within 30 minutes
const POLL_MS = 6000;
// Only freeze for spending this recent. Older bursts (for example when the
// index is rebuilt from history) are recorded as alerts but never acted on.
const FREEZE_MAX_AGE_S = Number(process.env.FREEZE_MAX_AGE_S || 300);
// The scheduled check (GET /api/watch) runs only every few minutes, and a
// scheduled job can start late, so it acts on bursts up to 30 minutes old.
const WATCH_MAX_AGE_S = Number(process.env.WATCH_MAX_AGE_S || 1800);
const WATCH_LEDGERS = Math.ceil(WATCH_MAX_AGE_S / 5) + 20; // testnet closes a ledger about every 5 seconds
const MAX_ACCOUNTS = Number(process.env.MAX_ACCOUNTS || 25);
/** The most XLM the console will help an owner send to open an agent's address. */
const MAX_OPEN_XLM = 5;

const envAccount = optional("REVOKE_CONTRACT");
const escrowId = ESCROW_CONTRACT();
// The facilitators whose transactions count as x402: app/.env's, the shared test account's, and the live site's.
const facilitators = new Set([publicKeyOf("facilitator"), TRY_FACILITATOR, LIVE_FACILITATOR, shopFacilitator].filter(Boolean));
// Hosted on Vercel, only the temp folder is writable, and it lasts as long as the instance.
const HOSTED = Boolean(process.env.VERCEL);
// The watcher's key, which can freeze but never spend: app/.env's guardian,
// or on the live site HOSTED_WATCHER_SECRET, which must be LIVE_WATCHER.
const hostedWatcher = HOSTED ? hostedKey("HOSTED_WATCHER_SECRET") : null;
if (hostedWatcher && hostedWatcher.publicKey() !== LIVE_WATCHER) console.error(`HOSTED_WATCHER_SECRET is not LIVE_WATCHER (${LIVE_WATCHER.slice(0, 6)}…): no watcher`);
const guardianKp = process.env.GUARDIAN_SECRET ? key("guardian") : hostedWatcher?.publicKey() === LIVE_WATCHER ? hostedWatcher : null;
const watcherKey = guardianKp?.publicKey() ?? null;
// The escrow relay pays fees with the same key: never on the live site, where anyone could call it.
const relayKp = HOSTED ? null : guardianKp;
const defaultJudge = publicKeyOf("judge") || DEFAULT_JUDGE;
const dataDir = HOSTED ? join(tmpdir(), "revoke-data") : join(ROOT, "data");
mkdirSync(dataDir, { recursive: true });
const short = (a) => `${String(a).slice(0, 6)}…`;

const native = (v) => JSON.parse(JSON.stringify(scValToNative(v), (_, x) => (typeof x === "bigint" ? x.toString() : x)));

// Which rail did a payment come through? An x402 payment is settled by the
// facilitator, so the facilitator is the transaction's source account.
// Returns null when RPC cannot say right now; poll() asks again later.
const railCache = new Map();
async function railOf(txHash) {
  if (railCache.has(txHash)) return railCache.get(txHash);
  try {
    const t = await server.getTransaction(txHash);
    const env = t.envelopeXdr ?? t.envelope;
    if (!env) return null; // not found (yet)
    const tx = TransactionBuilder.fromXDR(env.toXDR ? env.toXDR("base64") : env, PASSPHRASE);
    const src = tx.innerTransaction ? tx.innerTransaction.source : tx.source;
    const rail = facilitators.has(src) ? "x402" : "direct";
    railCache.set(txHash, rail);
    return rail;
  } catch {
    return null; // a passing RPC error
  }
}

// A cursor is a TOID: the ledger sequence sits in the high 32 bits.
function cursorLedger(c) {
  try { return Number(BigInt(c.split("-")[0]) >> 32n); } catch { return 0; }
}

// ---- guardian key ----
// The auto-freeze and the escrow relay both send with the guardian key. Two
// transactions built at once would take the same sequence number and one
// would be dropped, so they run one at a time. The freeze also retries.
let guardianQueue = Promise.resolve();
function asGuardian(fn) {
  const run = guardianQueue.then(fn, fn);
  guardianQueue = run.catch(() => {});
  return run;
}
const withTimeout = (p, ms, what) =>
  Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} timed out after ${ms / 1000}s`)), ms))]);

// ---- one followed account ----
class Tracker {
  constructor(id, { startLedger = null } = {}) {
    this.id = id;
    this.isEnv = id === envAccount;
    this.dbFile = join(dataDir, `events-${id}.json`);
    this.db = existsSync(this.dbFile)
      ? JSON.parse(readFileSync(this.dbFile, "utf8"))
      : { cursor: null, startLedger, events: [], alerts: [] };
    this.rolesCache = { at: 0 };
    this.balanceCache = { at: 0, list: [] };
    this.freezing = false;
    this.synced = false; // true once a poll in this process has paged up to the latest ledger
  }

  save() {
    writeFileSync(this.dbFile, JSON.stringify(this.db, null, 1));
  }

  async poll() {
    const db = this.db;
    const latest = (await server.getLatestLedger()).sequence;
    // RPC keeps about 7 days of events. START_LEDGER (e.g. the deploy ledger)
    // avoids scanning ledgers from before the contract existed.
    // The shared test account starts at its own deploy ledger, so a fresh
    // console shows all of its history that RPC still keeps.
    if (!db.startLedger) {
      db.startLedger = (this.isEnv && Number(process.env.START_LEDGER)) || (this.id === TRY_ACCOUNT && TRY_START_LEDGER) ||
        (this.id === LIVE_ACCOUNT && LIVE_START_LEDGER) || Math.max(latest - 20_000, 1);
    }
    const fresh = [];
    let retried = false;
    let caught = false;
    // getEvents scans a window of ledgers per call (about 10,000 on testnet), so
    // keep paging until the cursor reaches the latest ledger.
    for (let page = 0; page < 30; page++) {
      const req = { filters: [{ type: "contract", contractIds: [this.id, escrowId] }], limit: 200 };
      if (db.cursor) req.cursor = db.cursor;
      else req.startLedger = db.startLedger;
      let res;
      try {
        res = await server.getEvents(req);
      } catch (e) {
        const msg = String(e?.message || e);
        // Start ledger older than RPC keeps (about 7 days): start just inside its
        // window, whose oldest edge moves every ledger, and try again at once.
        const m = msg.match(/ledger range: (\d+)/);
        if (m) { db.startLedger = Number(m[1]) + 12; db.cursor = null; }
        else console.error(`events ${short(this.id)}: ${msg.slice(0, 200)}`);
        if (retried) break;
        retried = true;
        if (!m) await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      await this.ingest(res.events, fresh);
      const moved = res.cursor && res.cursor !== db.cursor;
      db.cursor = res.cursor || db.cursor;
      if (!moved || (res.latestLedger && cursorLedger(db.cursor) >= res.latestLedger)) {
        caught = true;
        break;
      }
    }
    if (caught) this.synced = true;
    // Payments whose rail RPC could not tell yet: ask again, a few per poll.
    for (const s of db.events.filter((x) => x.kind === "spend" && !x.rail).slice(0, 5)) {
      const escrow = db.events.some((d) => d.kind === "deal" && d.tx === s.tx && d.data.action === "opened");
      s.rail = escrow ? "escrow" : await railOf(s.tx);
      // RPC forgets transactions after its window: stop asking after 10 tries.
      if (!s.rail && (s.railTries = (s.railTries || 0) + 1) >= 10) s.rail = "unknown";
    }
    if (fresh.length) {
      await this.watch(fresh);
      await this.watchDeals(fresh);
    }
    this.save();
  }

  async ingest(events, fresh) {
    const db = this.db;
    for (const e of events) {
      const topics = e.topic.map(native);
      const value = native(e.value);
      const ev = {
        id: e.id,
        kind: topics[0],
        ledger: e.ledger,
        at: e.ledgerClosedAt,
        tx: e.txHash,
        topics: topics.slice(1),
        data: value,
      };
      // The escrow contract serves other payers too; keep only this account's deals.
      if (ev.kind === "deal" && ev.topics[1] !== this.id) continue;
      if (ev.kind === "spend") ev.rail = await railOf(e.txHash);
      if (!db.events.some((x) => x.id === ev.id)) {
        db.events.push(ev);
        fresh.push(ev);
      }
      // A spend in the same transaction that opened an escrow deal went to escrow.
      if (ev.kind === "deal" && ev.data.action === "opened") {
        for (const s of db.events) if (s.kind === "spend" && s.tx === ev.tx) s.rail = "escrow";
      }
      if (ev.kind === "spend" && db.events.some((d) => d.kind === "deal" && d.tx === ev.tx && d.data.action === "opened")) {
        ev.rail = "escrow";
      }
    }
  }

  async symbol() {
    for (const a of this.knownAgents()) {
      const g = await view(this.id, "get_grant", { agent: a }).catch(() => null);
      if (g?.token) return symbolOf(g.token);
    }
    return this.isEnv ? TOKEN_SYMBOL() : "XLM";
  }

  // ---- anomaly watcher ----
  async watch(fresh) {
    const db = this.db;
    const spends = db.events.filter((e) => e.kind === "spend");
    for (const ev of fresh.filter((e) => e.kind === "spend")) {
      const t = Date.parse(ev.at) / 1000;
      const agent = ev.topics[0];
      const recent = spends.filter(
        (s) => s.topics[0] === agent && Math.abs(Date.parse(s.at) / 1000 - t) <= BURST_WINDOW_S,
      );
      // One burst alert per agent per burst window.
      const burstKey = `burst:${agent}:${Math.floor(t / BURST_WINDOW_S)}`;
      if (recent.length >= BURST_COUNT && !this.seen(burstKey, agent, t)) {
        await this.alert("burst", `${recent.length} payments by ${short(agent)} within ${BURST_WINDOW_S}s`, ev, true, burstKey);
      }
      // The same purchase repeated slowly (a loop the burst rule does not see).
      const same = spends.filter(
        (s) => s.topics[0] === agent && s.topics[1] === ev.topics[1] && String(s.data.amount) === String(ev.data.amount) &&
          Math.abs(Date.parse(s.at) / 1000 - t) <= REPEAT_WINDOW_S,
      );
      const repeatKey = `repeat:${agent}:${ev.topics[1]}:${ev.data.amount}:${Math.floor(t / REPEAT_WINDOW_S)}`;
      if (same.length >= REPEAT_COUNT && !db.alerts.some((a) => a.rule === "repeat" && a.agent === agent && a.merchant === ev.topics[1] && Math.abs(a.eventAt - t) <= REPEAT_WINDOW_S)) {
        await this.alert("repeat", `${short(agent)} paid ${short(ev.topics[1])} the same ${fromUnits(ev.data.amount)} ${await this.symbol()} ${same.length} times in ${Math.round(REPEAT_WINDOW_S / 60)} minutes`, ev, false, repeatKey, { merchant: ev.topics[1] });
      }
      // One budget alert per agent per UTC day.
      const budgetKey = `budget:${agent}:${Math.floor(t / 86400)}`;
      if (!db.alerts.some((a) => a.key === budgetKey)) {
        const grant = await view(this.id, "get_grant", { agent }).catch(() => null);
        if (grant && Number(ev.data.day_total) >= BUDGET_ALERT * Number(grant.daily_budget)) {
          await this.alert("budget", `${short(agent)} has used ${fromUnits(ev.data.day_total)} of ${fromUnits(grant.daily_budget)} ${symbolOf(grant.token)} today`, ev, false, budgetKey);
        }
      }
    }
  }

  // Disputed escrow deals are worth a look (no freeze: the money is already locked).
  async watchDeals(fresh) {
    for (const ev of fresh.filter((e) => e.kind === "deal" && e.data.action === "disputed")) {
      const d = ev.data;
      await this.alert("dispute", `${short(d.agent)} disputed escrow deal #${ev.topics[0]} (${fromUnits(d.amount)} ${symbolOf(d.token)} to ${short(d.merchant)}); waiting for the judge`,
        { ...ev, topics: [d.agent] }, false, `dispute:${ev.topics[0]}`);
    }
  }

  // A burst already alerted for this agent within the window?
  seen(alertKey, agent, t) {
    return this.db.alerts.some(
      (a) => a.key === alertKey || (a.rule === "burst" && a.agent === agent && Math.abs(a.eventAt - t) <= BURST_WINDOW_S),
    );
  }

  async alert(rule, message, ev, freeze, alertKey, extra = {}) {
    const db = this.db;
    if (db.alerts.some((a) => a.key === alertKey)) return;
    const a = {
      rule, message, key: alertKey, event: ev.id, agent: ev.topics[0],
      eventAt: Date.parse(ev.at) / 1000, at: new Date().toISOString(), freezeTx: null, ...extra,
    };
    db.alerts.push(a);
    console.log(`⚠️  ${short(this.id)} ${rule}: ${message}`);
    const ageS = (Date.now() - Date.parse(ev.at)) / 1000;
    // Frozen soon after the burst already (by the scheduled check, or by hand)?
    const later = freeze && db.events.find((e) => e.kind === "frozen" && e.data?.frozen &&
      Date.parse(e.at) / 1000 >= a.eventAt && Date.parse(e.at) / 1000 - a.eventAt <= WATCH_MAX_AGE_S);
    if (later) {
      a.note = `frozen afterwards by ${later.data.by === watcherKey ? "this console's watcher" : short(later.data.by)}`;
      a.frozenTx = later.tx;
    } else if (freeze && ageS > FREEZE_MAX_AGE_S) a.note = "past activity, not acted on";
    else if (freeze && !(guardianKp && (await this.roles().catch(() => ({}))).guardian === watcherKey)) {
      a.note = "alert only: this console's watcher is not this account's guardian";
    } else if (freeze && !this.freezing && !(await view(this.id, "frozen").catch(() => false))) {
      this.freezing = true;
      for (let attempt = 1; attempt <= 2 && !a.freezeTx; attempt++) {
        try {
          a.freezeTx = await asGuardian(() => withTimeout(sendAs(this.id, guardianKp, "freeze", { by: watcherKey }), 60_000, "freeze"));
          delete a.freezeError;
          console.log(`🧊 ${short(this.id)} auto-frozen by guardian — tx ${a.freezeTx}`);
        } catch (e) {
          a.freezeError = String(e?.message || e).slice(0, 200);
          console.error(`freeze attempt ${attempt} failed: ${a.freezeError}`);
          if (await view(this.id, "frozen").catch(() => false)) break; // someone else froze it meanwhile
        }
      }
      this.freezing = false;
    }
    this.save();
  }

  /** The account's owner, guardian and escrow settings, re-read at most every 30 seconds. */
  async roles(fresh = false) {
    if (fresh || Date.now() - this.rolesCache.at > 30_000) {
      const [owner, guardian, escrow] = await Promise.all([
        view(this.id, "get_owner"), view(this.id, "get_guardian"), view(this.id, "get_escrow").catch(() => null),
      ]);
      this.rolesCache = { at: Date.now(), owner, guardian, escrow: escrow ?? null };
    }
    return this.rolesCache;
  }

  /** What the account holds of each known token, re-read at most every 15 seconds. */
  async balances() {
    if (Date.now() - this.balanceCache.at > 15_000) {
      const list = [];
      for (const t of knownTokens()) {
        const amount = await tokenBalance(t.contract, this.id).catch(() => null);
        if (amount !== null) list.push({ ...t, amount });
      }
      this.balanceCache = { at: Date.now(), list };
    }
    return this.balanceCache.list;
  }

  /**
   * Every agent granted or seen paying on this account in the events RPC still
   * keeps (about 7 days), plus app/.env's agent for app/.env's account and the
   * shared test account's agent, whose grant outlives its event.
   */
  knownAgents() {
    const set = new Set(this.db.events.filter((e) => e.kind === "granted" || e.kind === "spend").map((e) => e.topics[0]));
    if (this.isEnv && process.env.AGENT_SECRET) set.add(key("agent").publicKey());
    if (this.id === TRY_ACCOUNT) set.add(TRY_AGENT);
    if (this.id === LIVE_ACCOUNT) set.add(LIVE_AGENT);
    return [...set];
  }

  async state() {
    const [frozen, roles, balances, symbol] = await Promise.all([view(this.id, "frozen"), this.roles(), this.balances(), this.symbol()]);
    const agents = await Promise.all(
      this.knownAgents().map(async (agent) => ({
        agent,
        grant: await view(this.id, "get_grant", { agent }),
        spent: await view(this.id, "spent_today", { agent }),
      })),
    );
    // serverSigning: whether this console holds the owner key for this account (app/.env's account only).
    // syncing: the history is still being read, so the counts can still grow.
    return {
      contractId: this.id, symbol, frozen, syncing: !this.synced, owner: roles.owner, guardian: roles.guardian, escrow: roles.escrow,
      serverSigning: this.isEnv && Boolean(process.env.OWNER_SECRET), demo: this.isEnv, watcher: watcherKey, balances, agents,
    };
  }
}

// ---- the accounts this explorer follows ----
// app/.env's account, plus accounts created or opened through the console,
// remembered in data/accounts.json so the watcher keeps guarding them.
const registryFile = join(dataDir, "accounts.json");
const registry = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile, "utf8")) : [];
const saveRegistry = () => writeFileSync(registryFile, JSON.stringify(registry, null, 1));
const trackers = new Map();
const starting = new Map();

/** Follow a Revoke account (checked by its contract code). Returns its tracker. */
function track(id, { startLedger = null, how = "opened", owner = null } = {}) {
  if (trackers.has(id)) return Promise.resolve(trackers.get(id));
  if (starting.has(id)) return starting.get(id);
  const p = (async () => {
    if (trackers.size >= MAX_ACCOUNTS) throw new Error(`this console already follows ${MAX_ACCOUNTS} accounts`);
    // No contract, or other code, is final; a busy testnet is not. Say which, so the console knows to retry.
    const code = await wasmHashOf(id).catch((e) => {
      if (e?.code === 404) throw new Error(`there is no contract at ${id} on testnet`);
      throw new Error(`could not reach testnet to check ${id}'s code (${String(e?.message || e).slice(0, 200)})`);
    });
    if (!acceptedHashes.has(code)) throw new Error(`${id} does not run the Revoke account code this console uses (code ${ACCOUNT_WASM_HASH.slice(0, 8)}…)`);
    const t = new Tracker(id, { startLedger });
    trackers.set(id, t);
    if (id !== envAccount && !registry.some((r) => r.id === id)) {
      registry.push({ id, how, owner, startLedger, at: new Date().toISOString() });
      saveRegistry();
    }
    return t;
  })().finally(() => starting.delete(id));
  starting.set(id, p);
  return p;
}

class NoAccount extends Error {}
/** The tracker for the request's account (?account= or body.account), else app/.env's account. */
async function trackerFor(req) {
  const id = String(req.query?.account || req.body?.account || envAccount || "");
  if (!id) throw new NoAccount("No account yet. Create one at /console/create.html, or open one with ?account=C…");
  if (!StrKey.isValidContract(id)) throw new Error("account must be a contract address (C…)");
  return track(id);
}

// ---- HTTP ----
const json = (res, v) =>
  res.type("json").send(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const fail = (res, e) => res.status(e instanceof NoAccount ? 404 : 400)
  .json({ error: String(e?.message || e).slice(0, 300), ...(e instanceof NoAccount ? { noAccount: true } : {}) });

const app = express();
app.use(express.json());
app.use(express.static(join(ROOT, "public")));
// The Varial wallet's official browser library (formerly @stellar/freighter-api),
// served from node_modules rather than a CDN.
app.get("/vendor/varial-sdk.js", (_req, res) => res.sendFile(join(ROOT, "node_modules/@stellar/varial-sdk/build/index.min.js")));
// The Stellar SDK's browser build, which signs for the test key wallet (public/wallet.js).
app.get("/vendor/stellar-sdk.js", (_req, res) => res.sendFile(join(ROOT, "node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js")));
// The live site's test shop (src/shop.mjs): x402 routes under /shop, only when its keys are set.
mountShop(app);

/**
 * The merchants a new allowance starts with: app/.env's local merchants A and B,
 * or else, where this site runs the test shop (src/shop.mjs), the two shop
 * merchants the live account's agent may pay. Merchant C stays out on purpose.
 */
function startMerchants() {
  const local = [["Merchant A", "merchant_a"], ["Merchant B", "merchant_b"]]
    .map(([name, role]) => ({ name, address: publicKeyOf(role) })).filter((m) => m.address);
  if (local.length) return { merchants: local, merchantsFrom: "env" };
  if (!shopOn) return { merchants: [], merchantsFrom: null };
  const [a, b] = Object.keys(TRY_MERCHANTS);
  return { merchants: [{ name: "Merchant A", address: a }, { name: "Merchant B", address: b }], merchantsFrom: "shop" };
}

/** Public settings the console pages need. */
app.get("/api/config", (_req, res) => json(res, {
  network: "testnet",
  defaultAccount: envAccount,
  escrow: escrowId,
  judge: defaultJudge,
  watcher: watcherKey,
  // How often the watcher looks: on the live site, only when the scheduled check runs.
  watchEvery: watcherKey && HOSTED ? "whenever the account is open in this console, and when a scheduled check calls it (set to every 5 minutes on GitHub Actions, which may start it late or not at all)" : null,
  wasmHash: ACCOUNT_WASM_HASH,
  tokens: knownTokens(),
  // "Try as demo" opens app/.env's account, whose owner key this console holds,
  // or else, view only, the live site's account when this console makes live
  // payments, and this project's shared test account otherwise.
  tryAccount: envAccount || (liveOn ? LIVE_ACCOUNT : TRY_ACCOUNT),
  // Live payments from LIVE_ACCOUNT's agent (src/shop.mjs), when this console makes them.
  live: liveOn ? { account: LIVE_ACCOUNT, agent: LIVE_AGENT, items: catalog(), cities: Object.fromEntries(Object.entries(CITIES).map(([k, [name]]) => [k, name])) } : null,
  // The test shop (src/shop.mjs), when this console runs it: an owner's own agent key, kept in the page, can buy there.
  shop: shopOn ? { items: catalog(), cities: Object.fromEntries(Object.entries(CITIES).map(([k, [name]]) => [k, name])) } : null,
  trySigning: Boolean(envAccount && process.env.OWNER_SECRET),
  // The merchants to fill in a new allowance, and where they come from ("env" or "shop").
  ...startMerchants(),
  // Names for the test merchants this console knows (app/.env's, and the
  // shared test account's), shown in place of bare addresses.
  merchantNames: {
    ...TRY_MERCHANTS,
    ...Object.fromEntries([["merchant_a", "Merchant A"], ["merchant_b", "Merchant B"], ["merchant_c", "Merchant C"]]
      .map(([role, name]) => [publicKeyOf(role), name]).filter(([address]) => address)),
  },
}));

/** Hosted: no background loop, so catch up before answering, at most once per POLL_MS. */
async function caughtUp(t) {
  if (!HOSTED) return;
  if (!t.polling && Date.now() - (t.polledAt || 0) >= POLL_MS) {
    t.polling = t.poll()
      .catch((e) => console.error(`poll ${short(t.id)}:`, e?.message || e))
      .finally(() => { t.polledAt = Date.now(); t.polling = null; });
  }
  if (t.polling) await withTimeout(t.polling, 25_000, "catch-up").catch(() => {});
}

app.get("/api/events", async (req, res) => {
  try {
    const t = await trackerFor(req);
    await caughtUp(t);
    json(res, { contractId: t.id, events: t.db.events, alerts: t.db.alerts });
  } catch (e) {
    fail(res, e);
  }
});
app.get("/api/state", async (req, res) => {
  try {
    const t = await trackerFor(req);
    await caughtUp(t); // the agent list comes from indexed grants
    json(res, await t.state());
  } catch (e) {
    fail(res, e);
  }
});

/** Accounts this console follows whose owner is `owner`. */
app.get("/api/accounts", async (req, res) => {
  try {
    const owner = String(req.query.owner || "");
    if (!StrKey.isValidEd25519PublicKey(owner)) throw new Error("owner must be a Stellar address (G…)");
    // Accounts the browser remembers (made or opened there). Hosted, each
    // instance knows only the accounts it opened itself, so follow these too;
    // the owner check below reads each one's owner from the chain.
    const asked = String(req.query.ids || "").split(",").filter((id) => StrKey.isValidContract(id)).slice(0, 10);
    for (const id of asked) await track(id).catch(() => null);
    const mine = [];
    for (const t of trackers.values()) {
      const r = await t.roles().catch(() => null);
      if (r?.owner === owner) mine.push({ id: t.id, demo: t.isEnv });
    }
    json(res, { accounts: mine });
  } catch (e) {
    fail(res, e);
  }
});

/** Whether an address exists on testnet, and its XLM balance (stroops). */
app.get("/api/address", async (req, res) => {
  const a = String(req.query.address || "");
  if (!StrKey.isValidEd25519PublicKey(a)) return fail(res, new Error("address must be a Stellar address (G…)"));
  json(res, await addressInfo(a));
});

// ---- owner console ----
// Without a wallet connected, the console's buttons come here and the explorer
// signs with the owner key from app/.env, only for app/.env's account (the
// shared account "Try as demo" opens). With a wallet, they go through /api/wallet/* below and
// no server key is used.
// Refuse owner actions, wallet and escrow requests, and live payments that do
// not come from this console's own pages. A custom header
// cannot be sent cross-site without a CORS preflight, which this server never
// approves, so another website open in the same browser cannot trigger them.
const hostOf = (o) => { try { return new URL(o).host; } catch { return ""; } };
const consoleOnly = (req, res, next) => {
  const origin = req.get("origin");
  // Locally: only this console's own localhost origin, so a DNS-rebinding page cannot pass.
  // Hosted: the page's origin must be the host Vercel routed the request to.
  const sameOrigin = !origin || (HOSTED
    ? [req.get("x-forwarded-host"), req.get("host")].includes(hostOf(origin))
    : new RegExp(`^http://(localhost|127\\.0\\.0\\.1):${PORT}$`).test(origin));
  if (req.get("x-revoke-console") !== "1" || !sameOrigin || !req.is("application/json")) {
    return res.status(403).json({ error: "this request is only accepted from the Revoke console's own pages" });
  }
  next();
};
const demoAccountOnly = (req, res, next) => {
  const a = req.body?.account;
  if (!envAccount || !process.env.OWNER_SECRET) {
    return res.status(403).json({ error: "this console holds no owner key: connect the owner's wallet" });
  }
  if (a && a !== envAccount) {
    return res.status(403).json({ error: "this console's own key signs only for its shared test account: connect the owner's wallet" });
  }
  next();
};
app.use("/api/owner", consoleOnly, demoAccountOnly);
app.use("/api/wallet", consoleOnly);
app.use("/api/escrow", consoleOnly);
app.use("/api/friendbot", consoleOnly);
app.use("/api/live", consoleOnly);
const ownerAction = (fn) => async (req, res) => {
  try {
    json(res, { tx: await fn(req.body || {}) });
  } catch (e) {
    res.status(400).json({ error: String(e?.message || e).slice(0, 300) });
  }
};
const dealId = (b) => {
  if (!/^\d{1,19}$/.test(String(b.id))) throw new Error("deal id must be a number");
  return BigInt(b.id);
};
const envToken = () => process.env.TOKEN_CONTRACT;
const demoToken = (b) => {
  if (b.token && b.token !== envToken()) throw new Error("this console's own key moves only the shared account's token");
};
app.post("/api/owner/freeze", ownerAction(() => send("owner", "freeze", { by: key("owner").publicKey() })));
app.post("/api/owner/unfreeze", ownerAction(() => send("owner", "unfreeze")));
app.post("/api/owner/revoke", ownerAction(({ agent }) => send("owner", "revoke", { agent })));
app.post("/api/owner/grant", ownerAction((b) => send("owner", "grant", { agent: b.agent, grant: buildGrant(b) })));
app.post("/api/owner/escrow_accept", ownerAction((b) => send("owner", "escrow_accept", { id: dealId(b) })));
app.post("/api/owner/escrow_dispute", ownerAction((b) => send("owner", "escrow_dispute", { id: dealId(b) })));
app.post("/api/owner/fund", ownerAction((b) => { demoToken(b); return fundAsOwner(b.amount); }));
app.post("/api/owner/withdraw", ownerAction((b) => { demoToken(b); return withdrawAsOwner(key("owner").publicKey(), b.amount); }));

// ---- escrow relay for the agent ----
// The agent signs accept or dispute for one of its account's deals; the
// guardian key pays the network fee and submits it. The buyer's side relays,
// so a merchant cannot block a complaint by refusing to send it.
app.post("/api/escrow/settle", async (req, res) => {
  try {
    if (!relayKp) throw new Error(HOSTED ? "the live site does not relay escrow decisions: send them with the CLI (stellar revoke accept or dispute)" : "this console has no guardian key to pay the relay fee");
    // Only accept / dispute on the escrow contract, for a deal paid by an account this console follows.
    const r = await asGuardian(() => relay(req.body?.xdr, relayKp, async (c, fn, args) =>
      c === escrowId && ["accept", "dispute"].includes(fn) && trackers.has((await getDeal(args[0]).catch(() => null))?.payer)));
    json(res, { tx: r.hash });
  } catch (e) {
    res.status(400).json({ error: String(e?.message || e).slice(0, 300) });
  }
});

// ---- the scheduled watcher ----
// Hosted, nothing runs between requests, so .github/workflows/watch.yml is set
// to call this every 5 minutes (GitHub may start it late or not at all, and it
// can be run by hand). It reads the last half hour of spending on testnet and
// freezes any account that runs Revoke's account code, names this console's
// watcher as its guardian, is not frozen yet, and had a burst (BURST_COUNT
// payments by one agent within BURST_WINDOW_S seconds). Anyone may call it:
// it can only freeze accounts that chose this watcher, after a real burst.
let lastWatch = null;
let watching = null;
async function watchNetwork() {
  const latest = (await server.getLatestLedger()).sequence;
  const fromLedger = Math.max(latest - WATCH_LEDGERS, 1);
  const spends = await recentSpends(server, fromLedger);
  const bursts = findBursts(spends, { now: Date.now() / 1000, count: BURST_COUNT, windowS: BURST_WINDOW_S, maxAgeS: WATCH_MAX_AGE_S });
  const found = [];
  for (const b of bursts) {
    const r = { account: b.account, agent: b.agent, payments: b.count, lastAt: new Date(b.lastAt * 1000).toISOString() };
    found.push(r);
    if (!(await isRevokeAccount(b.account))) { r.action = "none: not a Revoke account"; continue; }
    if ((await view(b.account, "get_guardian").catch(() => null)) !== watcherKey) { r.action = "alert only: another key is its guardian"; continue; }
    if (await view(b.account, "frozen").catch(() => false)) { r.action = "already frozen"; continue; }
    const t = trackers.get(b.account);
    if (t?.freezing) { r.action = "being frozen"; continue; }
    if (t) t.freezing = true;
    try {
      r.freezeTx = await asGuardian(() => withTimeout(sendAs(b.account, guardianKp, "freeze", { by: watcherKey }), 60_000, "freeze"));
      r.action = "frozen";
      console.log(`🧊 ${short(b.account)} frozen by the scheduled watcher — tx ${r.freezeTx}`);
      if (t) { t.polledAt = 0; t.rolesCache.at = 0; }
    } catch (e) {
      r.action = "freeze failed";
      r.error = String(e?.message || e).slice(0, 200);
    } finally {
      if (t) t.freezing = false;
    }
  }
  return { watcher: watcherKey, ledgers: [fromLedger, latest], payments: spends.length, bursts: found };
}
app.get("/api/watch", async (_req, res) => {
  try {
    if (!guardianKp) return json(res, { watcher: null, note: "this console has no watcher key" });
    // At most one scan every 20 seconds per instance; callers in between get the last one.
    if (!watching && !(lastWatch && Date.now() - Date.parse(lastWatch.checkedAt) < 20_000)) {
      watching = watchNetwork().then((r) => (lastWatch = { ...r, checkedAt: new Date().toISOString() })).finally(() => { watching = null; });
    }
    json(res, watching ? await watching : { ...lastWatch, cached: true });
  } catch (e) {
    res.status(502).json({ error: String(e?.message || e).slice(0, 300) });
  }
});

// ---- live payments ----
// A visitor picks an item; LIVE_ACCOUNT's agent buys it from the shop through
// x402, and the contract approves or refuses the payment. Hosted, the agent
// reaches the shop at the live site's public address (never the per-deploy
// address, which sits behind Vercel's login); locally, at this console.
const liveOrigin = (req) => {
  if (!HOSTED) return `http://127.0.0.1:${PORT}`;
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return prod ? `https://${prod}` : `${req.get("x-forwarded-proto") || req.protocol}://${req.get("host")}`;
};
app.post("/api/live/pay", async (req, res) => {
  try {
    const r = await livePay(String(req.body?.item || ""), liveOrigin(req), String(req.body?.city || ""));
    // The next request for the live account reads the new payment at once.
    const t = trackers.get(LIVE_ACCOUNT);
    if (t && r.tx) { t.polledAt = 0; t.balanceCache.at = 0; }
    json(res, r);
  } catch (e) {
    res.status(400).json({ error: String(e?.message || e).slice(0, 300) });
  }
});

// ---- test XLM ----
app.post("/api/friendbot", async (req, res) => {
  try {
    const a = String(req.body?.address || "");
    if (!StrKey.isValidEd25519PublicKey(a)) throw new Error("address must be a Stellar address (G…)");
    const r = await fetch(`https://friendbot.stellar.org/?addr=${a}`);
    if (!r.ok && !(await addressInfo(a)).exists) throw new Error(`friendbot answered HTTP ${r.status}`);
    json(res, await addressInfo(a));
  } catch (e) {
    fail(res, e);
  }
});

// ---- wallet signing ----
// The browser asks for an unsigned transaction for the connected address, the
// owner approves and signs it in their wallet, and the explorer only relays the
// signed transaction. No key held by the server is involved, and the wallet's
// own account pays the network fee.
const tokenOf = (t) => {
  const token = t || envToken() || knownTokens()[0].contract;
  if (!knownTokens().some((k) => k.contract === token)) throw new Error("the token must be XLM, USDC or the token in app/.env");
  return token;
};
const judgeOf = (b) => {
  const j = String(b.judge || defaultJudge);
  if (!StrKey.isValidEd25519PublicKey(j) && !StrKey.isValidContract(j)) throw new Error("the judge must be a Stellar address");
  return j;
};
const windowOf = (b) => {
  const w = Number(b.window || 120);
  if (!Number.isInteger(w) || w < 30 || w > 604800) throw new Error("the complaint window must be from 30 seconds to 7 days");
  return BigInt(w);
};
const walletActions = {
  freeze: (source) => ["freeze", { by: source }],
  unfreeze: () => ["unfreeze", {}],
  revoke: (_source, b) => ["revoke", { agent: b.agent }],
  grant: (_source, b) => ["grant", { agent: b.agent, grant: buildGrant({ ...b, token: tokenOf(b.token) }) }],
  escrow_accept: (_source, b) => ["escrow_accept", { id: dealId(b) }],
  escrow_dispute: (_source, b) => ["escrow_dispute", { id: dealId(b) }],
  set_escrow: (_source, b) => ["set_escrow", { cfg: { contract: escrowId, judge: judgeOf(b), window_secs: windowOf(b) } }],
};

app.post("/api/wallet/prepare", async (req, res) => {
  try {
    const { action, source, ...body } = req.body || {};
    if (!StrKey.isValidEd25519PublicKey(String(source))) throw new Error("connect a Stellar account first");
    if (action === "create") {
      // Guardian: this console's watcher (can freeze, never spend), or the owner alone.
      const guardian = body.guardian === "self" || !watcherKey ? source : watcherKey;
      return json(res, { ...(await prepareCreate(source, guardian)), guardian, networkPassphrase: PASSPHRASE });
    }
    if (action === "open") {
      if (!StrKey.isValidEd25519PublicKey(String(body.destination))) throw new Error("the address to open must be a Stellar address (G…)");
      const xlm = Number(body.amount || 2);
      if (!(xlm >= 1 && xlm <= MAX_OPEN_XLM)) throw new Error(`open it with 1 to ${MAX_OPEN_XLM} XLM`);
      return json(res, { xdr: await prepareOpen(source, body.destination, String(xlm)), networkPassphrase: PASSPHRASE });
    }
    const t = await trackerFor(req);
    if (action === "fund") {
      return json(res, { xdr: await prepareFund(source, tokenOf(body.token), t.id, body.amount), networkPassphrase: PASSPHRASE });
    }
    if (!walletActions[action]) throw new Error(`unknown action ${action}`);
    const { owner, guardian } = await t.roles(true);
    if (source !== owner && !(action === "freeze" && source === guardian)) {
      throw new Error(action === "freeze" ? "this wallet is neither the owner nor the guardian of this account" : "this wallet is not the owner of this account");
    }
    const [method, args] = walletActions[action](source, body);
    const tx = await (await builder(t.id, source))[method](args); // built and simulated
    json(res, { xdr: tx.toXDR(), networkPassphrase: PASSPHRASE });
  } catch (e) {
    fail(res, e);
  }
});

// Taking money out: the wallet signs the owner's authorization first, then the transaction.
app.post("/api/wallet/withdraw/prepare", async (req, res) => {
  try {
    const { source, amount, token } = req.body || {};
    const t = await trackerFor(req);
    if (source !== (await t.roles(true)).owner) throw new Error("only the account's owner can take money out");
    json(res, { ...(await prepareWithdraw(t.id, source, tokenOf(token), amount)), networkPassphrase: PASSPHRASE });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/wallet/withdraw/finish", async (req, res) => {
  try {
    json(res, { xdr: await finishWithdraw(req.body?.id, req.body?.signature), networkPassphrase: PASSPHRASE });
  } catch (e) {
    fail(res, e);
  }
});

// Taking money out with a one-time key, for wallets that sign only for their
// own address (Varial): the owner has given `agent`, a key made in the page,
// an allowance to pay the owner once; the page signs with that key.
const oneTimeKeyOf = (agent, owner) => {
  if (!StrKey.isValidEd25519PublicKey(String(agent))) throw new Error("the one-time key must be a Stellar address (G…)");
  if (agent === owner) throw new Error("the one-time key must not be the owner");
  return agent;
};
app.post("/api/wallet/takeout/prepare", async (req, res) => {
  try {
    const { agent, amount, token } = req.body || {};
    const t = await trackerFor(req);
    const { owner } = await t.roles(true);
    json(res, { ...(await prepareTakeout(t.id, owner, oneTimeKeyOf(agent, owner), tokenOf(token), amount)), networkPassphrase: PASSPHRASE });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/wallet/takeout/finish", async (req, res) => {
  try {
    const b = req.body || {};
    const t = await trackerFor(req);
    const { owner } = await t.roles(true);
    const xdr = await finishTakeout({
      account: t.id, owner, agent: oneTimeKeyOf(b.agent, owner), entry: b.entry, expiration: b.expiration, signature: b.signature,
      tokens: new Set(knownTokens().map((k) => k.contract)),
    });
    json(res, { xdr, networkPassphrase: PASSPHRASE });
  } catch (e) {
    fail(res, e);
  }
});

// Buying from the test shop as the owner's own agent: the page keeps the
// agent's key and signs only the account's authorization (src/shop.mjs).
const agentKeyOf = (agent) => {
  if (!StrKey.isValidEd25519PublicKey(String(agent))) throw new Error("the agent key must be a Stellar address (G…)");
  return String(agent);
};
app.post("/api/wallet/agentpay/prepare", async (req, res) => {
  try {
    const b = req.body || {};
    const t = await trackerFor(req);
    json(res, { ...(await prepareAgentPay(t.id, agentKeyOf(b.agent), String(b.item || ""))), networkPassphrase: PASSPHRASE });
  } catch (e) {
    fail(res, e);
  }
});
app.post("/api/wallet/agentpay/finish", async (req, res) => {
  try {
    const b = req.body || {};
    const t = await trackerFor(req);
    const r = await agentPay({
      account: t.id, agent: agentKeyOf(b.agent), id: String(b.item || ""), city: String(b.city || ""),
      entry: b.entry, expiration: b.expiration, signature: b.signature, origin: liveOrigin(req),
    });
    if (r.tx) { t.polledAt = 0; t.balanceCache.at = 0; } // the next read shows the payment at once
    json(res, r);
  } catch (e) {
    fail(res, e);
  }
});

async function submit(tx) {
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`the network rejected the transaction (${sent.errorResult?.result?.type || "error"})`);
  for (let i = 0; i < 30; i++) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") return { hash: sent.hash, got };
    if (got.status === "FAILED") throw new Error(`the transaction failed on-chain (${sent.hash.slice(0, 10)}…)`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`still pending after 30 seconds (${sent.hash.slice(0, 10)}…)`);
}

app.post("/api/wallet/submit", async (req, res) => {
  try {
    const tx = TransactionBuilder.fromXDR(String(req.body?.xdr || ""), PASSPHRASE);
    // Hosted, this instance may not follow the page's account yet.
    if (StrKey.isValidContract(String(req.body?.account || ""))) await track(String(req.body.account)).catch(() => null);
    const accounts = new Map();
    for (const t of trackers.values()) accounts.set(t.id, { owner: (await t.roles().catch(() => ({}))).owner });
    const kind = classifyWalletTx(tx, {
      wasmHashes: acceptedHashes,
      tokens: new Set(knownTokens().map((t) => t.contract)),
      accounts,
      maxStartingBalance: MAX_OPEN_XLM,
    });
    const { hash, got } = await submit(tx);
    if (kind.kind === "create") {
      const id = scValToNative(got.returnValue);
      await track(id, { startLedger: Math.max(Number(got.ledger) - 1, 1), how: "created", owner: tx.source });
      return json(res, { tx: hash, account: id });
    }
    if (kind.account) {
      const t = trackers.get(kind.account);
      if (t) { t.rolesCache.at = 0; t.balanceCache.at = 0; }
    }
    json(res, { tx: hash });
  } catch (e) {
    fail(res, e);
  }
});

// ---- start ----
if (envAccount) {
  acceptWasmHash(await wasmHashOf(envAccount).catch(() => null));
  await track(envAccount).catch((e) => console.error(`app/.env account: ${e.message}`));
}
for (const r of registry) await track(r.id, { startLedger: r.startLedger }).catch((e) => console.error(`${short(r.id)}: ${e.message}`));

const loop = async () => {
  for (const t of trackers.values()) {
    try { await t.poll(); } catch (e) { console.error(`poll ${short(t.id)}:`, e?.message || e); }
  }
  setTimeout(loop, POLL_MS);
};
// Hosted (Vercel): nothing polls in the background or listens; server.mjs exports the app.
if (!HOSTED) loop();
const PORT = Number(process.env.EXPLORER_PORT || 4000);
if (!HOSTED) app.listen(PORT, "127.0.0.1", () => {
  const list = [...trackers.keys()];
  console.log(`Revoke explorer on http://localhost:${PORT} (${list.length ? `contract ${envAccount ?? list[0]}${list.length > 1 ? ` + ${list.length - 1} more` : ""}` : "no account yet: create one at /console/create.html"})`);
});

export default app;
