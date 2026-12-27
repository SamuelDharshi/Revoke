// Any Revoke account, not only the one in app/.env: reading its state,
// checking that an address really is a Revoke account (by its contract code),
// building the transactions the console asks a wallet to sign, and deciding
// which signed transactions the explorer relays.
import {
  Address, Contract, Operation, StrKey, TransactionBuilder, authorizeEntry, buildAuthorizationEntryPreimage,
  buildWithDelegatesEntry, contract, nativeToScVal, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { ACCOUNT_WASM_HASH, PASSPHRASE, RPC_URL, server, toUnits } from "./config.mjs";

const opts = (id, extra = {}) => ({ contractId: id, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, ...extra });
const addr = (a) => nativeToScVal(a, { type: "address" });
const hex = (h) => Buffer.from(h?.value ?? h).toString("hex");

// ---------------------------------------------------------------- what is a Revoke account
/** Contract code hashes accepted as Revoke accounts: the public code, plus app/.env's account's. */
export const acceptedHashes = new Set([ACCOUNT_WASM_HASH]);
export const acceptWasmHash = (h) => { if (h) acceptedHashes.add(h); };

const hashCache = new Map();
/** The contract code hash (hex) behind a contract address, or null for a contract without code. */
export async function wasmHashOf(id) {
  if (hashCache.has(id)) return hashCache.get(id);
  const entry = await server.getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
  const exec = entry.val?.contractData?.val?.instance?.executable;
  const h = exec?.wasmHash ? hex(exec.wasmHash) : null;
  hashCache.set(id, h);
  return h;
}

/** True only for a contract that runs the Revoke account code. */
export async function isRevokeAccount(id) {
  if (!StrKey.isValidContract(String(id || ""))) return false;
  try {
    return acceptedHashes.has(await wasmHashOf(id));
  } catch {
    return false; // not found, or not reachable right now
  }
}

// ---------------------------------------------------------------- reading and calling
const specs = new Map();
/** Every Revoke account with the same code shares one contract spec. */
async function specFor(id) {
  const h = await wasmHashOf(id);
  if (!h) throw new Error(`${id} has no contract code`);
  if (!specs.has(h)) {
    specs.set(h, contract.Client.fromWasmHash(h, opts(id)).then((c) => c.spec).catch((e) => {
      specs.delete(h);
      throw e;
    }));
  }
  return specs.get(h);
}

const clients = new Map();
async function clientOf(id, extra = {}, cacheKey = id) {
  if (!clients.has(cacheKey)) clients.set(cacheKey, new contract.Client(await specFor(id), opts(id, extra)));
  return clients.get(cacheKey);
}

/** Simulate a read-only call on any Revoke account (no key needed). */
export async function view(id, method, args = {}) {
  return (await (await clientOf(id))[method](args)).result;
}

/** A client whose calls are built and simulated with `source` as the transaction source, for a wallet to sign. */
export const builder = (id, source) => clientOf(id, { publicKey: source }, `${id}:${source}`);

/** Sign and send a call with a keypair (the guardian's automatic freeze). Returns the tx hash. */
export async function sendAs(id, kp, method, args = {}) {
  const c = await clientOf(id, { publicKey: kp.publicKey(), ...contract.basicNodeSigner(kp, PASSPHRASE) }, `${id}:signer:${kp.publicKey()}`);
  const sent = await (await c[method](args)).signAndSend();
  return sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
}

const tokenClients = new Map();
/** A token balance (stroops, as a string) held by any address. */
export async function tokenBalance(token, holder) {
  if (!tokenClients.has(token)) {
    tokenClients.set(token, contract.Client.from(opts(token)).catch((e) => {
      tokenClients.delete(token);
      throw e;
    }));
  }
  return String((await (await tokenClients.get(token)).balance({ id: holder })).result);
}

/** Whether a Stellar address (G…) exists on the network, and its XLM balance in stroops. */
export async function addressInfo(address) {
  try {
    const entry = await server.getAccountEntry(address);
    return { exists: true, xlm: String(entry.balance?.toString?.() ?? entry.balance) };
  } catch {
    return { exists: false, xlm: "0" };
  }
}

// ---------------------------------------------------------------- transactions for a wallet to sign
async function sourceAccount(address) {
  try {
    return await server.getAccount(address);
  } catch {
    throw new Error(`${address.slice(0, 6)}… does not exist on testnet yet. Get test XLM for it first.`);
  }
}

/**
 * A new Revoke account, deployed from the account code already on testnet and
 * owned by `owner`, who signs as the transaction source. The constructor needs
 * no other signature. Returns { xdr, account, fee } (the new address comes from simulation).
 */
export async function prepareCreate(owner, guardian) {
  const src = await sourceAccount(owner);
  const op = Operation.createCustomContract({
    address: Address.fromString(owner),
    wasmHash: Buffer.from(ACCOUNT_WASM_HASH, "hex"),
    salt: randomBytes(32),
    constructorArgs: [addr(owner), addr(guardian)],
  });
  const tx = new TransactionBuilder(src, { fee: "100", networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(300).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`creating the account would fail: ${String(sim.error).slice(0, 200)}`);
  const account = scValToNative(sim.result.retval);
  const ready = rpc.assembleTransaction(tx, sim).build();
  return { xdr: ready.toXDR(), account, fee: ready.fee };
}

/** A token transfer with `source` as the transaction source, built and simulated. */
async function transfer(source, token, from, to, amount) {
  if (!(Number(amount) > 0)) throw new Error("the amount must be more than 0");
  return contract.AssembledTransaction.build({
    method: "transfer",
    args: [addr(from), addr(to), nativeToScVal(toUnits(amount), { type: "i128" })],
    ...opts(token, { publicKey: source }),
    parseResultXdr: (r) => r,
  });
}

/** `source` moves `amount` of `token` from its own address into `to` (a Revoke account). */
export async function prepareFund(source, token, to, amount) {
  const tx = await transfer(source, token, source, to, amount);
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Error(`the transfer would fail: ${simReason(tx.simulation.error)}`);
  return tx.toXDR();
}

/** Open a new Stellar address (for example the agent's) with a small XLM balance from `source`. */
export async function prepareOpen(source, destination, startingBalance = "2") {
  const src = await sourceAccount(source);
  if ((await addressInfo(destination)).exists) throw new Error(`${destination.slice(0, 6)}… already exists on testnet`);
  return new TransactionBuilder(src, { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.createAccount({ destination, startingBalance: String(startingBalance) }))
    .setTimeout(300).build().toXDR();
}

const simReason = (e) => {
  const s = String(e || "");
  if (/balance is not sufficient|insufficient|resulting balance/i.test(s)) return "the balance is too low";
  if (/trustline/i.test(s)) return "the wallet has no trustline for this token";
  return s.slice(0, 200);
};

// Taking money out of a Revoke account is a transfer *from* the account, which
// the account authorizes in __check_auth when its owner signs as a delegate
// (Protocol 27). The wallet signs that delegate authorization first
// (signAuthEntry), then the transaction itself, so this takes two steps.
const pendingWithdrawals = new Map(); // id -> { tx, expiration, owner, account, at }
const WITHDRAW_TTL_MS = 5 * 60_000;

/** Step 1: build the transfer and return the authorization the owner signs. */
export async function prepareWithdraw(account, owner, token, amount, to = owner) {
  for (const [id, p] of pendingWithdrawals) if (Date.now() - p.at > WITHDRAW_TTL_MS) pendingWithdrawals.delete(id);
  const tx = await transfer(owner, token, account, to, amount);
  if (rpc.Api.isSimulationError(tx.simulation)) throw new Error(`the withdrawal would fail: ${simReason(tx.simulation.error)}`);
  const entry = (tx.simulationData?.result?.auth || []).find((e) => {
    try {
      return Address.fromScAddress((e.credentials.address ?? e.credentials.addressV2)?.address).toString() === account;
    } catch {
      return false;
    }
  });
  if (!entry) throw new Error("the withdrawal needs no authorization from the account; refusing to continue");
  const expiration = (await server.getLatestLedger()).sequence + 60; // about 5 minutes
  const delegated = buildWithDelegatesEntry({ entry, validUntilLedgerSeq: expiration, delegates: [{ address: owner }] });
  const preimage = buildAuthorizationEntryPreimage(delegated, expiration, PASSPHRASE);
  const id = randomBytes(16).toString("hex");
  pendingWithdrawals.set(id, { tx, expiration, owner, account, at: Date.now() });
  return { id, preimage: preimage.toXDR("base64") };
}

/** Step 2: put the owner's signature in, simulate again, and return the transaction for the wallet to sign. */
export async function finishWithdraw(id, signatureB64) {
  const p = pendingWithdrawals.get(String(id));
  if (!p || Date.now() - p.at > WITHDRAW_TTL_MS) throw new Error("this withdrawal has expired; start it again");
  pendingWithdrawals.delete(String(id));
  const raw = String(signatureB64 || "");
  const signature = /^[0-9a-f]{128}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (signature.length !== 64) throw new Error("the wallet did not return a signature");
  await p.tx.signAuthEntries({
    address: p.account,
    expiration: p.expiration,
    authorizeEntry: async (entry, _sign, validUntil) => authorizeEntry(
      buildWithDelegatesEntry({ entry, validUntilLedgerSeq: validUntil, delegates: [{ address: p.owner }] }),
      async () => ({ signature, publicKey: p.owner }), // the SDK checks it against the payload
      validUntil, PASSPHRASE, p.owner,
    ),
  });
  await p.tx.simulate();
  if (rpc.Api.isSimulationError(p.tx.simulation)) throw new Error(`the withdrawal would fail: ${simReason(p.tx.simulation.error)}`);
  return p.tx.toXDR();
}

// ---------------------------------------------------------------- what the explorer relays
/** Functions the console may call on a Revoke account. */
export const CONSOLE_CALLS = ["grant", "revoke", "freeze", "unfreeze", "escrow_accept", "escrow_dispute", "set_escrow"];

const scAddress = (v) => (v?.type === "scvAddress" ? Address.fromScAddress(v.address).toString() : null);

/**
 * Decide whether to relay a transaction a wallet signed. Pure: no network.
 * Relays only single-operation transactions of these kinds:
 *   create   deploy the Revoke account code, owned by the transaction source
 *   fund     a token transfer from the source into a known Revoke account
 *   withdraw a token transfer out of a known Revoke account, sent by its owner
 *   takeout  a token transfer out of a known Revoke account to its owner, sent
 *            by another key: the account's contract decides, so it goes
 *            through only with that key's allowance (see prepareTakeout)
 *   call     a console function on a known Revoke account
 *   open     open a new address with at most `maxStartingBalance` XLM
 * @param {Transaction} tx
 * @param {{wasmHashes: Set<string>, tokens: Set<string>, accounts: Map<string, {owner: string}>, maxStartingBalance: number}} ctx
 * @returns {{kind: string, account?: string, method?: string, token?: string, guardian?: string, destination?: string}}
 */
export function classifyWalletTx(tx, ctx) {
  if (tx.innerTransaction) throw new Error("fee-bump transactions are not relayed");
  const ops = tx.operations || [];
  if (ops.length !== 1) throw new Error("only transactions with a single operation are relayed");
  const op = ops[0];
  if (op.source && op.source !== tx.source) throw new Error("the operation must use the transaction's source account");
  if (op.type === "createAccount") {
    if (!(Number(op.startingBalance) <= ctx.maxStartingBalance)) {
      throw new Error(`opening an address with more than ${ctx.maxStartingBalance} XLM is not relayed`);
    }
    return { kind: "open", destination: op.destination };
  }
  if (op.type !== "invokeHostFunction") throw new Error("only console transactions are relayed");
  const f = op.func;
  if (f?.type === "hostFunctionTypeCreateContractV2") {
    const v = f.value;
    if (v.executable?.type !== "contractExecutableWasm" || !ctx.wasmHashes.has(hex(v.executable.wasmHash))) {
      throw new Error("only Revoke accounts are created through the console");
    }
    if (v.contractIdPreimage?.type !== "contractIdPreimageFromAddress" || Address.fromScAddress(v.contractIdPreimage.value.address).toString() !== tx.source) {
      throw new Error("the account must be created by the wallet that sends the transaction");
    }
    const args = v.constructorArgs || [];
    if (args.length !== 2 || scAddress(args[0]) !== tx.source || !scAddress(args[1])) {
      throw new Error("the new account's owner must be the wallet that creates it");
    }
    return { kind: "create", guardian: scAddress(args[1]) };
  }
  if (f?.type !== "hostFunctionTypeInvokeContract") throw new Error("only console transactions are relayed");
  const target = Address.fromScAddress(f.value.contractAddress).toString();
  const fn = String(f.value.functionName);
  const args = f.value.args || [];
  if (ctx.tokens.has(target) && fn === "transfer" && args.length === 3) {
    const from = scAddress(args[0]);
    const to = scAddress(args[1]);
    if (from === tx.source && ctx.accounts.has(to)) return { kind: "fund", account: to, token: target };
    if (ctx.accounts.has(from) && ctx.accounts.get(from).owner === tx.source) return { kind: "withdraw", account: from, token: target };
    if (ctx.accounts.has(from) && to && to === ctx.accounts.get(from).owner) return { kind: "takeout", account: from, token: target };
    throw new Error("token transfers are relayed only into a Revoke account, or out of one to its owner");
  }
  if (ctx.accounts.has(target) && CONSOLE_CALLS.includes(fn)) return { kind: "call", account: target, method: fn };
  throw new Error("only console actions on a Revoke account are relayed");
}

// ---------------------------------------------------------------- taking money out with a one-time key
// Varial signs only for its own address, so it cannot sign the withdrawal
// authorization above, which is the account's (C…). Instead the owner gives a
// key made in the page a one-time allowance that may pay only the owner. That
// key authorizes the transfer as the account's Protocol 27 delegate, as an
// agent does for a payment, and sends it, paying its own fee. No step keeps
// state here: the page carries the authorization entry from one to the next.

const addressOf = (sc) => {
  try {
    return Address.fromScAddress(sc).toString();
  } catch {
    return null;
  }
};

/**
 * Check that an authorization entry asks for nothing but a take-out:
 * `token.transfer(account, owner, amount)` with `amount` above 0, authorized
 * by the account itself, calling nothing else. Pure: no network.
 * @returns {{token: string, amount: bigint}}
 */
export function checkTakeoutEntry(entry, { account, owner, tokens }) {
  ownUnsigned(entry, account);
  const fn = entry.rootInvocation?.function;
  if (fn?.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("only a token transfer can be taken out");
  const { contractAddress, functionName, args = [] } = fn.contractFn;
  const token = addressOf(contractAddress);
  if (!tokens.has(token) || String(functionName) !== "transfer" || args.length !== 3) {
    throw new Error("only a transfer of XLM, USDC or the console's token can be taken out");
  }
  if (scAddress(args[0]) !== account || scAddress(args[1]) !== owner) throw new Error("a take-out goes only from the account to its owner");
  const amount = args[2]?.type === "scvI128" ? BigInt(scValToNative(args[2])) : 0n;
  if (amount <= 0n) throw new Error("the amount must be more than 0");
  if ((entry.rootInvocation.subInvocations || []).length) throw new Error("a take-out calls nothing else");
  return { token, amount };
}

/** The entry must be `account`'s own authorization, not signed yet. */
function ownUnsigned(entry, account) {
  const c = entry?.credentials;
  const cred = c?.type === "sorobanCredentialsAddressV2" ? c.addressV2 : c?.type === "sorobanCredentialsAddress" ? c.address : null;
  if (!cred || addressOf(cred.address) !== account || cred.signature?.type !== "scvVoid") {
    throw new Error("the authorization must be the account's own, with no signature yet");
  }
}

/**
 * An x402 payment that an agent key kept in the page signs: exactly `amount`
 * (stroops) of `token`, from `account` to `payTo`, calling nothing else.
 * Throws if the entry asks for anything more.
 */
export function checkPayEntry(entry, { account, payTo, token, amount }) {
  ownUnsigned(entry, account);
  const fn = entry.rootInvocation?.function;
  if (fn?.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("only a token transfer can be paid");
  const { contractAddress, functionName, args = [] } = fn.contractFn;
  if (addressOf(contractAddress) !== token || String(functionName) !== "transfer" || args.length !== 3) {
    throw new Error("only a transfer of the item's token can be paid");
  }
  if (scAddress(args[0]) !== account || scAddress(args[1]) !== payTo) throw new Error("the payment must go from the account to the item's merchant");
  const paid = args[2]?.type === "scvI128" ? BigInt(scValToNative(args[2])) : -1n;
  if (paid !== BigInt(amount)) throw new Error("the amount must be the item's price");
  if ((entry.rootInvocation.subInvocations || []).length) throw new Error("a payment calls nothing else");
}

/**
 * Build a transfer of `amount` from `account` to `to`, sent by `agent`, and
 * return the account's authorization for `agent` to sign as its delegate,
 * valid for `ledgers` ledgers.
 */
export async function prepareDelegated(account, to, agent, token, amount, { ledgers = 60, what = "taking it out" } = {}) {
  const tx = await transfer(agent, token, account, to, amount);
  if (rpc.Api.isSimulationError(tx.simulation)) {
    // The token contract's error #10 means the account holds less than `amount`.
    const why = /Error\(Contract, #10\)/.test(String(tx.simulation.error)) ? "the account holds less than that" : simReason(tx.simulation.error);
    throw new Error(`${what} would fail: ${why}`);
  }
  const entry = (tx.simulationData?.result?.auth || []).find((e) => addressOf((e.credentials.addressV2 ?? e.credentials.address)?.address) === account);
  if (!entry) throw new Error("the transfer needs no authorization from the account; refusing to continue");
  const expiration = (await server.getLatestLedger()).sequence + ledgers;
  const delegated = buildWithDelegatesEntry({ entry, validUntilLedgerSeq: expiration, delegates: [{ address: agent }] });
  const preimage = buildAuthorizationEntryPreimage(delegated, expiration, PASSPHRASE);
  return { entry: entry.toXDR("base64"), expiration, preimage: preimage.toXDR("base64") };
}

/** Step 1: build the transfer from `account` to its `owner`, sent by `agent`, and return the authorization the agent signs (about 5 minutes). */
export const prepareTakeout = (account, owner, agent, token, amount) => prepareDelegated(account, owner, agent, token, amount);

/** Step 2: check the entry, put the agent's signature in, simulate, and return the transaction for the agent to sign. */
export async function finishTakeout({ account, owner, agent, entry: entryXdr, expiration, signature: sig, tokens }) {
  let entry;
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXDR(String(entryXdr || ""), "base64");
  } catch {
    throw new Error("the authorization entry is not valid");
  }
  checkTakeoutEntry(entry, { account, owner, tokens });
  const until = Number(expiration);
  const latest = (await server.getLatestLedger()).sequence;
  if (!Number.isInteger(until) || until <= latest) throw new Error("this take-out has expired; start it again");
  if (until > latest + 120) throw new Error("the authorization must end within 10 minutes");
  const raw = String(sig || "");
  const signature = /^[0-9a-f]{128}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (signature.length !== 64) throw new Error("the one-time key did not return a signature");
  const signed = await authorizeEntry(
    buildWithDelegatesEntry({ entry, validUntilLedgerSeq: until, delegates: [{ address: agent }] }),
    async () => ({ signature, publicKey: agent }), // the SDK checks it against the payload
    until, PASSPHRASE, agent,
  );
  const { contractAddress, args } = entry.rootInvocation.function.contractFn;
  const call = new Contract(addressOf(contractAddress)).call("transfer", ...args);
  const op = Operation.invokeHostFunction({ func: call.body.invokeHostFunctionOp.hostFunction, auth: [signed] });
  const tx = new TransactionBuilder(await server.getAccount(agent), { fee: "10000", networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(300).build();
  try {
    return (await server.prepareTransaction(tx)).toXDR();
  } catch (e) {
    const s = String(e?.message || e);
    // The account's __check_auth said no: no live allowance for this key, over it, or frozen.
    if (/Error\(Auth, InvalidAction\)/.test(s)) throw new Error("the account refused the one-time key: it has no allowance for this amount, or the account is frozen", { cause: e });
    throw new Error(`taking it out would fail: ${simReason(s)}`, { cause: e });
  }
}
