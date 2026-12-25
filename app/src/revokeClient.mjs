// Calls the Revoke contract's owner / guardian / view functions.
import { contract, nativeToScVal } from "@stellar/stellar-sdk";
import { revokeSigner } from "./revokeSigner.mjs";
import { PASSPHRASE, REVOKE_CONTRACT, RPC_URL, TOKEN_CONTRACT, XLM_SAC, key, knownTokens, toUnits } from "./config.mjs";

const cache = new Map();

/** A typed client for the Revoke contract, signing as `role` (owner, guardian, ...). */
export async function revokeAs(role = "owner") {
  if (cache.has(role)) return cache.get(role);
  const kp = key(role);
  const c = await contract.Client.from({
    contractId: REVOKE_CONTRACT(),
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    publicKey: kp.publicKey(),
    ...contract.basicNodeSigner(kp, PASSPHRASE),
  });
  cache.set(role, c);
  return c;
}

/** Simulate a read-only call and return its value. */
export async function view(method, args = {}) {
  // Reads need no signature; any funded account works as the simulation source.
  const c = await revokeAs(process.env.AGENT_SECRET ? "agent" : "owner");
  const tx = await c[method](args);
  return tx.result;
}

/** Sign and submit a state-changing call; returns the tx hash. */
export async function send(role, method, args = {}) {
  const c = await revokeAs(role);
  const tx = await c[method](args);
  const sent = await tx.signAndSend();
  return sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
}

/**
 * Build a Grant from human units.
 * @param {{budget, perCall, merchants: string[] ("G…:cap"), days?, maxCalls?, window?, token?}} o
 *   token: one of the known tokens (app/.env's, XLM or USDC); default app/.env's token, else XLM.
 */
export function buildGrant(o) {
  if (!(Number(o.budget) > 0) || !(Number(o.perCall) > 0)) throw new Error("budget and per-call cap must be positive");
  const token = o.token || process.env.TOKEN_CONTRACT || XLM_SAC;
  if (!knownTokens().some((t) => t.contract === token)) throw new Error("the token must be XLM, USDC or the token in app/.env");
  const list = (o.merchants || []).map((m) => String(m).trim()).filter(Boolean);
  if (list.length === 0) throw new Error("add at least one merchant as G…:cap");
  // Soroban maps must be sorted by key. Same-type strkeys sort like the raw
  // addresses (base32 keeps order; the checksum is last).
  const merchants = new Map(
    list
      .map((m) => m.split(":"))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([addr, cap]) => [addr, toUnits(cap)]),
  );
  return {
    token,
    daily_budget: toUnits(o.budget),
    per_call_cap: toUnits(o.perCall),
    merchants,
    expires_at: BigInt(Math.floor(Date.now() / 1000) + Number(o.days || 30) * 86400),
    max_calls: Number(o.maxCalls || 0),
    window_secs: BigInt(o.window || (o.maxCalls ? 60 : 0)),
  };
}

async function tokenTransfer(from, to, amount, sourceRole, authorize) {
  const kp = key(sourceRole);
  const tx = await contract.AssembledTransaction.build({
    contractId: TOKEN_CONTRACT(),
    method: "transfer",
    args: [
      nativeToScVal(from, { type: "address" }),
      nativeToScVal(to, { type: "address" }),
      nativeToScVal(toUnits(amount), { type: "i128" }),
    ],
    networkPassphrase: PASSPHRASE,
    rpcUrl: RPC_URL,
    publicKey: kp.publicKey(),
    ...contract.basicNodeSigner(kp, PASSPHRASE),
    parseResultXdr: (r) => r,
  });
  if (authorize) {
    await tx.signAuthEntries({ address: from, ...authorize });
    await tx.simulate();
  }
  const sent = await tx.signAndSend();
  return sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
}

/** Owner moves `amount` tokens from their own account into the Revoke account. */
export function fund(amount) {
  return tokenTransfer(key("owner").publicKey(), REVOKE_CONTRACT(), amount, "owner");
}

/** Owner takes `amount` tokens out of the Revoke account, signing as its owner delegate. */
export function withdraw(to, amount) {
  const s = revokeSigner(key("owner"), REVOKE_CONTRACT());
  return tokenTransfer(REVOKE_CONTRACT(), to, amount, "owner", {
    signAuthEntry: s.signAuthEntry,
    authorizeEntry: s.authorizeEntry,
  });
}
