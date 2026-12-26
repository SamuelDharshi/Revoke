// Revoke escrow payments, off-chain side. Shared by the merchants (sell), the
// agent (buy, then accept or dispute) and the explorer (relays the agent's
// accept or dispute).
//
// The flow (a Revoke-specific protocol the demo merchants opt into; standard
// x402 "exact" payments are unchanged and still pay the merchant directly):
//
//   1. agent GET /escrow/…            → 402 with escrow terms and a one-time memo
//   2. agent signs pay_escrow(agent, merchant, amount, memo) on its Revoke account
//      and retries with that transaction in the X-Revoke-Escrow header
//   3. the merchant's facilitator submits it, then reads the deal for that memo
//      from the escrow contract it trusts and serves the data only if the deal
//      is for this merchant, this price, a judge it accepts, and still Held
//   4. the agent checks the data (checks.mjs) and signs accept or dispute;
//      the owner's explorer relays it
//   5. no answer before the deadline: the merchant claims the money
import { randomBytes } from "node:crypto";
import { Address, Operation, StrKey, TransactionBuilder, contract, rpc, scValToNative } from "@stellar/stellar-sdk";
import { ESCROW_CONTRACT, NETWORK, PASSPHRASE, REVOKE_CONTRACT, RPC_URL, TOKEN_CONTRACT, fromUnits, key, server } from "./config.mjs";
import { checkPurchase, dealProblem } from "./checks.mjs";
import { explainRejection } from "./explain.mjs";
import { view as accountView } from "./accounts.mjs";

export const PAY_HEADER = "x-revoke-escrow";
export const DEAL_HEADER = "x-revoke-escrow-deal";
export const TX_HEADER = "x-revoke-escrow-tx";
/** The relay pays the network fee; it refuses anything dearer (0.1 XLM, as the x402 facilitator). */
export const MAX_RELAY_FEE = 1_000_000;

const STATUS = ["Held", "Disputed", "Released", "Refunded"];
const statusName = (s) => (s && typeof s === "object" ? s.tag : STATUS[s] ?? String(s));
const brief = (e) => String(e?.message || e).replace(/\s+/g, " ").slice(0, 300);

// ---------------------------------------------------------------- contracts
const clients = new Map();
async function clientFor(contractId, kp) {
  const k = `${contractId}:${kp ? kp.publicKey() : "-"}`;
  if (!clients.has(k)) {
    clients.set(k, await contract.Client.from({
      contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE,
      ...(kp ? { publicKey: kp.publicKey(), ...contract.basicNodeSigner(kp, PASSPHRASE) } : {}),
    }));
  }
  return clients.get(k);
}

export async function getDeal(id) {
  const d = (await (await clientFor(ESCROW_CONTRACT())).get_deal({ id: BigInt(id) })).result;
  if (!d) return null;
  return {
    id: String(id), payer: d.payer, agent: d.agent, merchant: d.merchant, token: d.token,
    amount: BigInt(d.amount), judge: d.judge, openedAt: Number(d.opened_at), releaseAt: Number(d.release_at),
    memo: Buffer.from(d.memo).toString("hex"), status: statusName(d.status),
  };
}

export async function dealFor(merchant, memoHex) {
  const r = (await (await clientFor(ESCROW_CONTRACT())).deal_for({ merchant, memo: Buffer.from(memoHex, "hex") })).result;
  return r === undefined || r === null ? null : String(r);
}

/** Send an escrow call as `kp` (claim needs no one's signature; refund needs the merchant's). */
export async function sendEscrow(kp, method, args) {
  const tx = await (await clientFor(ESCROW_CONTRACT(), kp))[method](args);
  const sent = await tx.signAndSend();
  return sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
}

// ---------------------------------------------------------------- relay
/**
 * Submit someone else's already-signed contract call, paying the fee from
 * `source`. `allow(contract, fn, args)` (may be async) decides what this relay will send.
 * `expect(events)`, if given, must return true for the simulated contract
 * events ({contract, topics, data}), so nothing is paid for a call that
 * would not do what it claims. Returns { hash, returnValue }.
 */
export async function relay(xdrB64, source, allow, expect) {
  let parsed;
  try {
    parsed = TransactionBuilder.fromXDR(String(xdrB64), PASSPHRASE);
  } catch {
    throw new Error("not a Stellar transaction");
  }
  const op = parsed.operations?.length === 1 ? parsed.operations[0] : null;
  const call = op?.type === "invokeHostFunction" ? op.func?.value : null;
  let target = null;
  try {
    target = Address.fromScAddress(call.contractAddress).toString();
  } catch {}
  const fn = String(call?.functionName ?? "");
  const args = (call?.args ?? []).map((a) => {
    try { return scValToNative(a); } catch { return undefined; }
  });
  if (!target || !(await allow(target, fn, args))) throw new Error("this relay does not send that call");

  // Every authorization must be a signature by someone other than the relay.
  // An entry with source-account credentials (or for the relay's own address)
  // would be authorized by the relay's key once it becomes the source.
  const auth = op.auth ?? [];
  if (auth.length === 0) throw new Error("the call carries no signed authorization");
  for (const e of auth) {
    const c = e.credentials;
    const a = c?.address ?? c?.addressV2 ?? c?.addressWithDelegates?.addressCredentials;
    if (!a) throw new Error("only address-signed authorizations are relayed");
    if (Address.fromScAddress(a.address).toString() === source.publicKey()) throw new Error("the relay cannot sign for itself");
  }

  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeHostFunction({ func: op.func, auth }))
    .setTimeout(60)
    .build();
  let sim;
  try {
    sim = await server.simulateTransaction(tx);
  } catch (e) {
    throw new Error(`the call fails: ${brief(e)}`, { cause: e });
  }
  if (rpc.Api.isSimulationError(sim)) throw new Error(`the call fails: ${brief(sim.error)}`);
  if (expect && !expect(simEvents(sim))) throw new Error("the call would not do what it claims (checked before paying any fee)");
  const prepared = rpc.assembleTransaction(tx, sim).build();
  // Simulation must not have added any authorization of its own.
  if ((prepared.operations[0].auth ?? []).length !== auth.length) throw new Error("simulation changed the authorizations");
  if (Number(prepared.fee) > MAX_RELAY_FEE) {
    throw new Error(`the network fee (${fromUnits(prepared.fee)} XLM) is over this relay's ${fromUnits(MAX_RELAY_FEE)} XLM limit`);
  }
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`the network rejected the transaction (${sent.errorResult?.result?.type || "error"})`);
  for (let i = 0; i < 30; i++) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === "SUCCESS") {
      return { hash: sent.hash, returnValue: got.returnValue ? scValToNative(got.returnValue) : undefined };
    }
    if (got.status === "FAILED") throw new Error(`the transaction failed on-chain (${sent.hash.slice(0, 10)}…)`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`still pending after 30 seconds (${sent.hash.slice(0, 10)}…)`);
}

/** Contract events from a simulation, decoded: [{ contract, topics, data }]. */
function simEvents(sim) {
  const out = [];
  for (const d of sim.events ?? []) {
    try {
      const e = d.event;
      const body = e.body?.value ?? e.body?.v0?.();
      if (!e.contractId || !body) continue;
      out.push({
        contract: StrKey.encodeContract(Buffer.from(e.contractId.value ?? e.contractId)),
        topics: body.topics.map((t) => scValToNative(t)),
        data: scValToNative(body.data),
      });
    } catch {}
  }
  return out;
}

// ---------------------------------------------------------------- agent (buy)
async function signAsAgent(tx, agent) {
  const latest = (await server.getLatestLedger()).sequence;
  await tx.signAuthEntries({
    address: agent.publicKey(),
    signAuthEntry: contract.basicNodeSigner(agent, PASSPHRASE).signAuthEntry,
    expiration: latest + 60, // about 5 minutes
  });
  await tx.simulate();
  return tx;
}

/** The agent's signed pay_escrow call, checked against the policy by simulation. */
export async function signEscrowPayment({ agent, account, merchant, amount, memo }) {
  const c = await clientFor(account);
  const why = () => explainRejection(agent.publicKey(), undefined, merchant, amount, (m, a) => accountView(account, m, a));
  let tx;
  try {
    tx = await c.pay_escrow({ agent: agent.publicKey(), merchant, amount: BigInt(amount), memo: Buffer.from(memo, "hex") });
  } catch {
    throw new Error(`Revoke refused the payment: ${await why()}`);
  }
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Error(`Revoke refused the payment: ${await why()}`);
  await signAsAgent(tx, agent);
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Error(`Revoke refused the payment: ${await why()}`);
  return tx.built.toXDR();
}

/** The agent's signed accept or dispute for a deal. */
export async function signEscrowSettle({ agent, id, action }) {
  if (!["accept", "dispute"].includes(action)) throw new Error(`unknown action ${action}`);
  const tx = await (await clientFor(ESCROW_CONTRACT()))[action]({ id: BigInt(id), by: agent.publicKey() });
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Error(`${action} would fail: ${tx.simulation.error}`);
  await signAsAgent(tx, agent);
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Error(`${action} would fail: ${tx.simulation.error}`);
  return tx.built.toXDR();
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

/**
 * Buy `url` through escrow, check what came back, then accept or dispute.
 * Never throws. Returns
 * { ok, status, body, deal, payTx, action: "accept"|"dispute"|null, reason, settleTx, error }.
 */
export async function escrowFetch(url, o = {}) {
  const agent = o.agent ?? key("agent");
  const account = o.account ?? REVOKE_CONTRACT();
  const relayUrl = o.relayUrl ?? process.env.ESCROW_RELAY ?? "http://localhost:4000/api/escrow/settle";
  const maxAmount = BigInt(o.maxAmount ?? 50_000_000); // client-side guard: 5 tokens
  const out = { ok: false, status: 0, body: null, deal: null, payTx: null, action: null, reason: null, settleTx: null, error: null };
  try {
    const first = await fetch(url);
    if (first.status !== 402) {
      out.status = first.status;
      out.body = await first.text();
      out.ok = first.ok;
      return out;
    }
    const terms = (await first.json()).escrow;
    if (!terms || terms.network !== NETWORK) throw new Error("the merchant did not offer escrow on this network");
    if (BigInt(terms.amount) > maxAmount) throw new Error(`price ${fromUnits(terms.amount)} is over this agent's ${fromUnits(maxAmount)} limit`);
    const cfg = await accountView(account, "get_escrow");
    if (!cfg) throw new Error("this Revoke account has no escrow set up");
    if (cfg.contract !== terms.escrow) throw new Error("the merchant uses a different escrow contract");
    if (!terms.judges?.includes(cfg.judge)) throw new Error("the merchant does not accept this account's judge");

    const xdr = await signEscrowPayment({ agent, account, merchant: terms.payTo, amount: terms.amount, memo: terms.memo });
    const paid = await fetch(url, { headers: { [PAY_HEADER]: Buffer.from(JSON.stringify({ memo: terms.memo, xdr })).toString("base64") } });
    out.status = paid.status;
    out.deal = paid.headers.get(DEAL_HEADER);
    out.payTx = paid.headers.get(TX_HEADER);
    const text = await paid.text();
    try { out.body = JSON.parse(text); } catch { out.body = text; }
    if (!out.deal) throw new Error(`the merchant did not open a deal: ${typeof out.body === "object" ? out.body?.error : text}`.slice(0, 300));

    out.reason = (o.check ?? checkPurchase)({ status: paid.status, text }, o.checkOptions);
    out.action = out.reason ? "dispute" : "accept";
    if (o.settle === false) {
      out.action = null;
      out.ok = true;
      return out;
    }
    // Try twice: a dispute that never arrives lets the merchant claim the money.
    let lastErr;
    for (let attempt = 1; attempt <= 2 && !out.settleTx; attempt++) {
      try {
        const settleXdr = await signEscrowSettle({ agent, id: out.deal, action: out.action });
        out.settleTx = (await postJSON(relayUrl, { xdr: settleXdr })).tx;
      } catch (e) {
        lastErr = e;
        if (attempt === 1) await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (!out.settleTx) {
      const d = await getDeal(out.deal).catch(() => null);
      const left = d ? Math.max(0, Math.round(d.releaseAt - Date.now() / 1000)) : 0;
      throw new Error(`could not ${out.action} deal #${out.deal}: ${brief(lastErr)}. The owner can still ${out.action} it in the console${left ? ` within ${left}s` : ""}`);
    }
    out.ok = true;
  } catch (e) {
    out.error = brief(e).replace(/^Error: /, "");
  }
  return out;
}

// ---------------------------------------------------------------- merchant (sell)
const MAX_PENDING = 10_000; // unanswered 402 memos kept per route

/**
 * Express middleware that sells one route through escrow.
 * @param {{seller: Keypair, facilitator: Keypair, price: bigint, judges: string[], maxWindowSecs?: number, log?: Function}} o
 */
export function escrowSeller(o) {
  const payTo = o.seller.publicKey();
  const maxWindowSecs = o.maxWindowSecs ?? 3600;
  const log = o.log ?? (() => {});
  const issued = new Map(); // memo -> expiry (ms)
  return async (req, res, next) => {
    const now = Date.now();
    for (const [m, exp] of issued) if (exp < now) issued.delete(m);
    const header = req.get(PAY_HEADER);
    if (!header) {
      // Bound the memory a flood of unpaid requests can take.
      if (issued.size >= MAX_PENDING) return res.status(503).set("retry-after", "30").json({ error: "too many pending escrow requests; try again shortly" });
      const memo = randomBytes(32).toString("hex");
      issued.set(memo, now + 5 * 60_000);
      return res.status(402).json({
        error: "payment required (escrow)",
        escrow: {
          version: 1, network: NETWORK, escrow: ESCROW_CONTRACT(), payTo, asset: TOKEN_CONTRACT(),
          amount: String(o.price), judges: o.judges, maxWindowSecs, memo,
        },
      });
    }
    let p;
    try {
      p = JSON.parse(Buffer.from(header, "base64").toString());
    } catch {
      return res.status(400).json({ error: "unreadable X-Revoke-Escrow header" });
    }
    if (!issued.has(p.memo)) return res.status(402).json({ error: "unknown or expired request reference; ask again" });
    issued.delete(p.memo); // one try per reference
    let hash;
    try {
      ({ hash } = await relay(
        p.xdr, o.facilitator,
        (_c, fn, args) => fn === "pay_escrow" && args[1] === payTo,
        // Before paying the fee: the escrow contract we trust must open a deal
        // for us at our price. A look-alike payer contract gets nothing.
        (events) => events.some((e) => e.contract === ESCROW_CONTRACT() && e.topics[0] === "deal" &&
          e.data?.action === "opened" && e.data.merchant === payTo && BigInt(e.data.amount) === BigInt(o.price)),
      ));
    } catch (e) {
      return res.status(402).json({ error: brief(e) });
    }
    // Trust only the escrow contract's own record for this merchant and memo.
    const id = await dealFor(payTo, p.memo).catch(() => null);
    const deal = id ? await getDeal(id).catch(() => null) : null;
    const problem = dealProblem(deal, { payTo, token: TOKEN_CONTRACT(), price: o.price, judges: o.judges, memo: p.memo, maxWindowSecs });
    if (problem) {
      // Money we will not serve for goes straight back.
      if (deal && ["Held", "Disputed"].includes(deal.status)) await sendEscrow(o.seller, "refund", { id: BigInt(id) }).catch(() => {});
      return res.status(402).json({ error: `escrow deal not accepted: ${problem}`, tx: hash });
    }
    log(`escrow deal #${id} opened: ${fromUnits(deal.amount)} held until ${new Date(deal.releaseAt * 1000).toISOString()} (tx ${hash})`);
    claimWhenDue(deal, o.facilitator, log);
    res.set(DEAL_HEADER, id).set(TX_HEADER, hash);
    next();
  };
}

/**
 * On start, find this merchant's deals that are still Held (for example after
 * a restart lost the timers) and claim each one when its window ends.
 */
export async function resumeClaims(merchant, kp, log = () => {}, max = 500) {
  let found = 0;
  for (let id = 1; id <= max; id++) {
    const d = await getDeal(id).catch(() => null);
    if (!d) break;
    if (d.merchant === merchant && d.status === "Held") {
      found++;
      claimWhenDue(d, kp, log);
    }
  }
  if (found) log(`resumed ${found} held escrow deal${found === 1 ? "" : "s"}`);
}

/** After the complaint window, release an undisputed deal to the merchant. */
export function claimWhenDue(deal, kp, log = () => {}, tries = 0) {
  const wait = Math.max(deal.releaseAt * 1000 - Date.now(), 0) + 10_000; // ledger time can lag a little
  setTimeout(async () => {
    try {
      const d = await getDeal(deal.id);
      if (!d || d.status !== "Held") return; // accepted, disputed or refunded meanwhile
      const h = await sendEscrow(kp, "claim", { id: BigInt(deal.id) });
      log(`escrow deal #${deal.id} claimed after the deadline (tx ${h})`);
    } catch (e) {
      if (tries < 5) claimWhenDue({ ...deal, releaseAt: Date.now() / 1000 }, kp, log, tries + 1);
      else log(`escrow deal #${deal.id}: claim failed: ${brief(e)}`);
    }
  }, wait).unref?.();
}
