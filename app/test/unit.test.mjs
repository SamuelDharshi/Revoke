// Unit tests for the off-chain pieces. No network: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { createEd25519Signer } from "@x402/stellar";

const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 7));
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 9));
process.env.TOKEN_CONTRACT ??= TOKEN;
process.env.REVOKE_CONTRACT ??= ACCOUNT;

const { buildGrant } = await import("../src/revokeClient.mjs");
const { revokeSigner } = await import("../src/revokeSigner.mjs");
const { DelegatedExactStellarScheme } = await import("../src/facilitator.mjs");

const agent = Keypair.random();
const facilitatorKey = Keypair.random();
const merchant = Keypair.random().publicKey();

// ---------- buildGrant ----------
test("buildGrant converts units and sorts merchants", () => {
  const [a, b] = [Keypair.random().publicKey(), Keypair.random().publicKey()].sort().reverse();
  const g = buildGrant({ budget: "10", perCall: "2", merchants: [`${a}:5`, `${b}:1.5`], maxCalls: 3 });
  assert.equal(g.daily_budget, 100_000_000n);
  assert.equal(g.per_call_cap, 20_000_000n);
  assert.deepEqual([...g.merchants.keys()], [b, a]); // sorted
  assert.equal(g.merchants.get(b), 15_000_000n);
  assert.equal(g.max_calls, 3);
  assert.equal(g.window_secs, 60n); // default window when a limit is set
});

test("buildGrant rejects bad input", () => {
  assert.throws(() => buildGrant({ budget: "0", perCall: "1", merchants: ["G:1"] }));
  assert.throws(() => buildGrant({ budget: "10", perCall: "1", merchants: [] }));
});

// ---------- auth entries ----------
function unsignedEntry() {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(ACCOUNT).toScAddress(),
        nonce: 1n,
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: new Address(TOKEN).toScAddress(), functionName: "transfer", args: [] }),
      ),
      subInvocations: [],
    }),
  });
}

const signedByAgent = () => revokeSigner(agent, ACCOUNT).authorizeEntry(unsignedEntry(), null, 100);

test("revokeSigner turns the entry into a Zipper delegated entry signed by the agent", async () => {
  const e = await signedByAgent();
  assert.equal(e.credentials.type, "sorobanCredentialsAddressWithDelegates");
  const c = e.credentials.addressWithDelegates;
  assert.equal(Address.fromScAddress(c.addressCredentials.address).toString(), ACCOUNT);
  assert.equal(c.addressCredentials.signature.type, "scvVoid"); // the account itself signs nothing
  assert.equal(c.delegates.length, 1);
  assert.equal(Address.fromScAddress(c.delegates[0].address).toString(), agent.publicKey());
  assert.notEqual(c.delegates[0].signature.type, "scvVoid");
});

// ---------- facilitator ----------
const scheme = new DelegatedExactStellarScheme([createEd25519Signer(facilitatorKey.secret(), "stellar:testnet")]);
const check = (entries, from = ACCOUNT) =>
  scheme.validateAuthEntries({ auth: entries }, scheme.facilitatorSafetyAddresses, from, 100);

test("facilitator accepts a signed delegated entry from the payer", async () => {
  assert.equal(check([await signedByAgent()]), undefined);
});

test("facilitator rejects an unsigned entry", () => {
  assert.equal(check([unsignedEntry()]).invalidReason, "invalid_exact_stellar_payload_unexpected_pending_signatures");
});

test("facilitator rejects when the payer did not sign", async () => {
  const other = StrKey.encodeContract(Buffer.alloc(32, 3));
  assert.equal(check([await signedByAgent()], other).invalidReason, "invalid_exact_stellar_payload_missing_payer_signature");
});

test("facilitator rejects itself as a delegate", async () => {
  const e = await revokeSigner(facilitatorKey, ACCOUNT).authorizeEntry(unsignedEntry(), null, 100);
  assert.equal(check([e]).invalidReason, "invalid_exact_stellar_payload_facilitator_in_auth");
});

test("facilitator rejects a far-future signature expiry", async () => {
  const e = await revokeSigner(agent, ACCOUNT).authorizeEntry(unsignedEntry(), null, 10_000);
  assert.equal(check([e]).invalidReason, "invalid_exact_stellar_signature_expiration_too_far");
});

// ---------- simulation events ----------
function event(contract, topics, data) {
  return {
    event: {
      type: { name: "contract" },
      contractId: new Address(contract).toScAddress().contractId,
      body: { v0: { topics, data } },
    },
  };
}
const sym = (s) => xdr.ScVal.scvSymbol(s);
const addr = (a) => new Address(a).toScVal();
const i128 = (n) => xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: BigInt(n) }));
const transfer = (amount) => event(TOKEN, [sym("transfer"), addr(ACCOUNT), addr(merchant)], i128(amount));
const spendRecord = () => event(ACCOUNT, [sym("spend"), addr(agent.publicKey()), addr(merchant)], i128(1));
const events = (list) => scheme.validateSimulationEvents(list, ACCOUNT, merchant, 5_000_000n, TOKEN);

test("payer's own bookkeeping event is set aside; the transfer is still checked", () => {
  assert.equal(events([spendRecord(), transfer(5_000_000)]), undefined);
  assert.equal(events([spendRecord(), transfer(4_000_000)]).invalidReason, "invalid_exact_stellar_payload_event_wrong_amount");
});

test("events from any other contract are still rejected", () => {
  const stranger = StrKey.encodeContract(Buffer.alloc(32, 5));
  const r = events([event(stranger, [sym("spend"), addr(ACCOUNT), addr(merchant)], i128(1)), transfer(5_000_000)]);
  assert.equal(r.invalidReason, "invalid_exact_stellar_payload_event_not_transfer");
});

// ---------- readable refusals ----------
const { explainRejection } = await import("../src/explain.mjs");
const shop = Keypair.random().publicKey();
function fakeChain({ frozen = false, grant, spent = 0n, atMerchant = 0n } = {}) {
  return async (method) =>
    ({ frozen, get_grant: grant, spent_today: spent, spent_today_at: atMerchant })[method];
}
const baseGrant = () => ({
  token: TOKEN,
  daily_budget: 100_000_000n,
  per_call_cap: 20_000_000n,
  merchants: [[shop, 50_000_000n]],
  expires_at: BigInt(Math.floor(Date.now() / 1000) + 3600),
  max_calls: 3,
  window_secs: 60n,
});
const why = (state, amount = 5_000_000n, to = shop, token = TOKEN) =>
  explainRejection(agent.publicKey(), token, to, amount, fakeChain(state));

test("explains each rule in the order the contract checks it", async () => {
  assert.equal(await why({ frozen: true, grant: baseGrant() }), "the account is frozen");
  assert.match(await why({ grant: null }), /no allowance/);
  assert.match(await why({ grant: { ...baseGrant(), expires_at: 1n } }), /expired/);
  assert.match(await why({ grant: baseGrant() }, 5n, shop, ACCOUNT), /token/);
  assert.match(await why({ grant: baseGrant() }, 5n, Keypair.random().publicKey()), /allowed list/);
  assert.equal(await why({ grant: baseGrant() }, 30_000_000n), "3 is over the 2 per-payment cap");
  assert.match(await why({ grant: baseGrant(), spent: 99_000_000n }), /daily budget/);
  assert.match(await why({ grant: baseGrant(), atMerchant: 48_000_000n }), /merchant's daily cap/);
  assert.match(await why({ grant: baseGrant() }), /rate limit: at most 3 payments in any 60s/);
});

// ---------- owner console helpers (public/console-lib.js) ----------
const lib = await import("../public/console-lib.js");

test("console: agent status covers every state", () => {
  const grant = { expires_at: "2000" };
  assert.equal(lib.agentStatus({ grant: null }, false, 1000, true), "revoked");
  assert.equal(lib.agentStatus({ grant: null }, false, 1000, false), "none");
  assert.equal(lib.agentStatus({ grant }, false, 2000), "expired");
  assert.equal(lib.agentStatus({ grant }, true, 1000), "frozen");
  assert.equal(lib.agentStatus({ grant }, false, 1000), "active");
});

test("console: the allowance form is checked like the contract's check_policy", () => {
  const shopA = Keypair.random().publicKey();
  const ok = { agent: agent.publicKey(), budget: "10", perCall: "2", maxCalls: "3", window: "60", days: "30", merchants: `${shopA}:5` };
  assert.deepEqual(lib.checkAllowance(ok), []);
  assert.deepEqual(lib.checkAllowance({ ...ok, maxCalls: "0", window: "" }), []); // no rate limit needs no window
  assert.match(lib.checkAllowance({ ...ok, perCall: "11" }).join(), /more than the daily budget/);
  assert.match(lib.checkAllowance({ ...ok, maxCalls: "51" }).join(), /0 to 50/);
  assert.match(lib.checkAllowance({ ...ok, window: "0" }).join(), /1 to 86400/);
  assert.match(lib.checkAllowance({ ...ok, agent: "GABC" }).join(), /agent address/);
  assert.match(lib.checkAllowance({ ...ok, merchants: `${shopA}:0` }).join(), /daily cap above 0/);
  assert.match(lib.checkAllowance({ ...ok, merchants: "" }).join(), /at least one merchant/);
});

test("console: the allowance summary reads like the policy", () => {
  const shopA = Keypair.random().publicKey();
  const f = { budget: "10", perCall: "2", maxCalls: "3", window: "60", days: "30", merchants: `${shopA}:5` };
  assert.equal(lib.allowanceSummary(f, "XLM"),
    `Up to 10 XLM a day, at most 2 per payment, only at 1 merchant (${lib.short(shopA)} up to 5 a day), at most 3 payments every 60 seconds, for 30 days.`);
  assert.match(lib.allowanceSummary({ ...f, maxCalls: "0", days: "1" }), /with no rate limit, for 1 day\.$/);
});

test("console: a merchant shows the name this console gives it, with its address in the tooltip", () => {
  const [a, b] = [1, 2].map(() => Keypair.random().publicKey());
  const names = { [a]: "Merchant A" };
  assert.equal(lib.merchantLabel(a, names), `<span title="${a}">Merchant A</span>`);
  assert.equal(lib.merchantLabel(b, names), `<span class="mono" title="${b}">${lib.short(b)}</span>`);
  assert.equal(lib.merchantLabel(b), `<span class="mono" title="${b}">${lib.short(b)}</span>`);
  assert.equal(lib.merchantLabel(a, { [a]: "<b>x</b>" }), `<span title="${a}">&lt;b&gt;x&lt;/b&gt;</span>`);
  assert.equal(lib.merchantLabel("constructor", {}), `<span class="mono" title="constructor">${lib.short("constructor")}</span>`);
});

test("console: per-merchant spend counts only today's UTC payments to that merchant", () => {
  const [who, m1, m2] = [1, 2, 3].map(() => Keypair.random().publicKey());
  const spend = (at, to, amount) => ({ kind: "spend", at, topics: [who, to], data: { amount: String(amount) } });
  const events = [
    spend("2026-12-24T00:00:01Z", m1, 5_000_000),
    spend("2026-12-24T15:59:00Z", m1, 10_000_000),
    spend("2026-12-23T23:59:59Z", m1, 70_000_000), // the day before (UTC)
    spend("2026-12-24T10:00:00Z", m2, 20_000_000), // another merchant
    { kind: "granted", at: "2026-12-24T10:00:00Z", topics: [who], data: {} },
  ];
  assert.equal(lib.spentTodayAt(events, who, m1, Date.parse("2026-12-24T16:00:00Z")), 15_000_000);
});

// ---------- escrow: what the agent checks before accepting ----------
const { checkPurchase, dealProblem } = await import("../src/checks.mjs");

test("escrow: the agent accepts fresh, complete data", () => {
  const now = Date.parse("2026-12-25T10:00:00Z");
  const fresh = JSON.stringify({ item: "weather", servedAt: "2026-12-25T09:59:00Z" });
  assert.equal(checkPurchase({ status: 200, text: fresh }, { now, required: ["item"] }), null);
});

test("escrow: the agent disputes missing, broken or stale data", () => {
  const now = Date.parse("2026-12-25T10:00:00Z");
  const c = (status, text, o = {}) => checkPurchase({ status, text }, { now, ...o });
  assert.match(c(500, "oops"), /HTTP 500/);
  assert.match(c(200, "   "), /empty/);
  assert.match(c(200, "<html>"), /not valid JSON/);
  assert.match(c(200, "{}"), /no data/);
  assert.match(c(200, '{"a":1}', { required: ["a", "b"] }), /missing b/);
  assert.match(c(200, '{"servedAt":"2026-12-23T10:00:00Z"}'), /out of date \(2 days old/);
  assert.match(c(200, '{"servedAt":"yesterday-ish"}'), /not a date/);
  assert.match(c(200, '{"servedAt":"2026-12-26T10:00:00Z"}'), /in the future/);
  assert.equal(c(200, '{"servedAt":"2026-12-25T09:00:00Z"}', { maxAgeSecs: 7200 }), null);
});

test("escrow: the merchant serves only for its own, exact, held deal", () => {
  const judge = Keypair.random().publicKey();
  const want = { payTo: merchant, token: TOKEN, price: 5_000_000n, judges: [judge], memo: "ab".repeat(32), maxWindowSecs: 600 };
  const deal = { merchant, token: TOKEN, amount: 5_000_000n, judge, memo: "ab".repeat(32), status: "Held", openedAt: 1000, releaseAt: 1120 };
  assert.equal(dealProblem(deal, want), null);
  assert.match(dealProblem(null, want), /no escrow deal/);
  assert.match(dealProblem({ ...deal, merchant: Keypair.random().publicKey() }, want), /someone else/);
  assert.match(dealProblem({ ...deal, token: ACCOUNT }, want), /another token/);
  assert.match(dealProblem({ ...deal, amount: 4_999_999n }, want), /the price is/);
  assert.match(dealProblem({ ...deal, memo: "cd".repeat(32) }, want), /another request/);
  assert.match(dealProblem({ ...deal, judge: Keypair.random().publicKey() }, want), /judge/);
  assert.match(dealProblem({ ...deal, status: "Released" }, want), /not Held/);
  assert.match(dealProblem({ ...deal, releaseAt: 1000 + 601 }, want), /window/);
});

// ---------- escrow: deals in the console ----------
const { dealsFrom, untilDeadline } = await import("../public/console-lib.js");

test("console: escrow deals are rebuilt from events, in every outcome", () => {
  const A = Keypair.random().publicKey();
  const ev = (id, action, tx) => ({ kind: "deal", topics: [id, ACCOUNT], at: "2026-12-25T10:00:00Z", tx,
    data: { action, agent: A, merchant, token: TOKEN, amount: "5000000", release_at: "1800000120", by: null } });
  const deals = dealsFrom([
    ev(1, "opened", "t1"), ev(1, "accepted", "t2"),
    ev(2, "opened", "t3"), ev(2, "disputed", "t4"), ev(2, "judge_refund", "t5"),
    ev(3, "opened", "t6"),
    ev(4, "opened", "t7"), ev(4, "disputed", "t8"),
    { kind: "spend", topics: [A, merchant], data: {} },
  ]);
  assert.deepEqual(deals.map((d) => [d.id, d.status, d.history.length]), [
    ["1", "Released", 2], ["2", "Refunded", 3], ["3", "Held", 1], ["4", "Disputed", 2],
  ]);
  assert.equal(deals[1].history[2].tx, "t5");
  assert.equal(untilDeadline(1_800_000_120, 1_800_000_000), "in 2m 0s");
  assert.equal(untilDeadline(1_800_000_120, 1_800_000_100), "in 20s");
  assert.equal(untilDeadline(1_800_000_120, 1_800_000_120), "passed");
});

// ---------- duplicate guard ----------
const { dedupe } = await import("../src/pay.mjs");

test("duplicate guard: the same paid URL is not paid for twice", async () => {
  let calls = 0;
  const fake = async (url) => {
    calls++;
    const paid = !String(url).includes("free");
    return new Response(JSON.stringify({ url, n: calls }), { status: 200, headers: paid ? { "payment-response": "x" } : {} });
  };
  const f = dedupe(fake, 600);
  const a = await f("http://shop/weather");
  const b = await f("http://shop/weather");
  assert.equal(calls, 1);
  assert.deepEqual(await b.json(), await a.json());
  assert.ok(b.headers.get("x-revoke-cached"));
  await f("http://shop/weather?city=b"); // a different request is bought
  await f("http://shop/free");
  await f("http://shop/free"); // nothing was paid, so nothing is cached
  assert.equal(calls, 4);
  const off = dedupe(fake, 0);
  await off("http://shop/x");
  await off("http://shop/x");
  assert.equal(calls, 6);
});

test("duplicate guard: copies sent at the same time share one payment", async () => {
  let calls = 0;
  const slow = async (url) => {
    calls++;
    await new Promise((r) => setTimeout(r, 30));
    return new Response(JSON.stringify({ url, n: calls }), { status: 200, headers: { "payment-response": "x" } });
  };
  const f = dedupe(slow, 600);
  const all = await Promise.all([1, 2, 3].map(() => f("http://shop/weather")));
  assert.equal(calls, 1);
  assert.ok((await Promise.all(all.map((r) => r.json()))).every((b) => b.n === 1));
  assert.equal(all.filter((r) => r.headers.get("x-revoke-cached")).length, 2);
  // A first copy that was not paid lets the others try on their own.
  let tries = 0;
  const refused = async () => {
    tries++;
    await new Promise((r) => setTimeout(r, 10));
    return new Response("{}", { status: 402 });
  };
  const g = dedupe(refused, 600);
  await Promise.all([1, 2].map(() => g("http://shop/x")));
  assert.equal(tries, 2);
});

// ---------- escrow relay: what it refuses before touching the network ----------
process.env.ESCROW_CONTRACT ??= StrKey.encodeContract(Buffer.alloc(32, 5));
const { relay } = await import("../src/escrow.mjs");
const { Account, Asset, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");

function callXdr(fn, auth, op) {
  const src = Keypair.random();
  return new TransactionBuilder(new Account(src.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(op ?? Operation.invokeContractFunction({ contract: ACCOUNT, function: fn, args: [], auth }))
    .setTimeout(60).build().toXDR();
}
const entryFor = (credentials) => new xdr.SorobanAuthorizationEntry({
  credentials,
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(ACCOUNT).toScAddress(), functionName: "pay_escrow", args: [] }),
    ),
    subInvocations: [],
  }),
});
const addressCreds = (addr) => xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
  address: new Address(addr).toScAddress(), nonce: 1n, signatureExpirationLedger: 100, signature: xdr.ScVal.scvVoid(),
}));

test("escrow relay refuses calls it was not told to send, and anything the relay itself would authorize", async () => {
  const me = Keypair.random();
  const yes = () => true;
  await assert.rejects(relay("not xdr", me, yes), /not a Stellar transaction/);
  const payment = Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: "1" });
  await assert.rejects(relay(callXdr(null, [], payment), me, yes), /does not send that call/);
  await assert.rejects(relay(callXdr("pay_escrow", [entryFor(addressCreds(agent.publicKey()))]), me, () => false), /does not send that call/);
  await assert.rejects(relay(callXdr("pay_escrow", []), me, yes), /no signed authorization/);
  await assert.rejects(relay(callXdr("pay_escrow", [entryFor(xdr.SorobanCredentials.sorobanCredentialsSourceAccount())]), me, yes), /only address-signed/);
  await assert.rejects(relay(callXdr("pay_escrow", [entryFor(addressCreds(me.publicKey()))]), me, yes), /cannot sign for itself/);
});

// ---------- wallet transactions the explorer relays (src/accounts.mjs) ----------
const { classifyWalletTx } = await import("../src/accounts.mjs");
const { XLM_SAC, USDC_SAC, ACCOUNT_WASM_HASH, TRY_MERCHANTS, parseEnvLine } = await import("../src/config.mjs");
const sdk = await import("@stellar/stellar-sdk");

test("wallet relay: accepts each console transaction and names its kind", () => {
  const me = Keypair.random().publicKey();
  const guardian = Keypair.random().publicKey();
  const mine = StrKey.encodeContract(Buffer.alloc(32, 3));
  const ctx = { wasmHashes: new Set([ACCOUNT_WASM_HASH]), tokens: new Set([XLM_SAC, USDC_SAC]), accounts: new Map([[mine, { owner: me }]]), maxStartingBalance: 5 };
  const txOf = (source, ...ops) => {
    const b = new sdk.TransactionBuilder(new sdk.Account(source, "1"), { fee: "100", networkPassphrase: sdk.Networks.TESTNET });
    ops.forEach((o) => b.addOperation(o));
    return b.setTimeout(60).build();
  };
  const addr = (a) => sdk.nativeToScVal(a, { type: "address" });
  const create = (o = {}) => sdk.Operation.createCustomContract({
    address: new Address(o.deployer ?? me), wasmHash: Buffer.from(o.wasm ?? ACCOUNT_WASM_HASH, "hex"), salt: Buffer.alloc(32, 1),
    constructorArgs: o.args ?? [addr(me), addr(guardian)],
  });
  const call = (contract, fn, args) => sdk.Operation.invokeContractFunction({ contract, function: fn, args });
  const transfer = (token, from, to) => call(token, "transfer", [addr(from), addr(to), sdk.nativeToScVal(10n, { type: "i128" })]);
  const kind = (tx) => classifyWalletTx(tx, ctx);

  assert.deepEqual(kind(txOf(me, create())), { kind: "create", guardian });
  assert.equal(kind(txOf(me, sdk.Operation.createAccount({ destination: guardian, startingBalance: "2" }))).kind, "open");
  assert.deepEqual(kind(txOf(me, transfer(XLM_SAC, me, mine))), { kind: "fund", account: mine, token: XLM_SAC });
  assert.deepEqual(kind(txOf(me, transfer(USDC_SAC, mine, me))), { kind: "withdraw", account: mine, token: USDC_SAC });
  assert.deepEqual(kind(txOf(me, call(mine, "grant", []))), { kind: "call", account: mine, method: "grant" });
  assert.equal(kind(txOf(me, call(mine, "set_escrow", []))).method, "set_escrow");

  const other = Keypair.random().publicKey();
  assert.throws(() => kind(txOf(me, create({ wasm: "11".repeat(32) }))), /only Revoke accounts/);
  assert.throws(() => kind(txOf(me, create({ deployer: other }))), /created by the wallet/);
  assert.throws(() => kind(txOf(me, create({ args: [addr(other), addr(guardian)] }))), /owner must be the wallet/);
  assert.throws(() => kind(txOf(me, create({ args: [addr(me)] }))), /owner must be the wallet/);
  assert.throws(() => kind(txOf(me, sdk.Operation.createAccount({ destination: guardian, startingBalance: "50" }))), /more than 5 XLM/);
  assert.throws(() => kind(txOf(other, transfer(XLM_SAC, mine, other))), /out of one to its owner/); // not the owner, nor to the owner
  // A one-time key sends a transfer to the owner: relayed, and the account's contract decides.
  assert.deepEqual(kind(txOf(other, transfer(XLM_SAC, mine, me))), { kind: "takeout", account: mine, token: XLM_SAC });
  assert.throws(() => kind(txOf(me, transfer(XLM_SAC, me, other))), /only into a Revoke account/);
  assert.throws(() => kind(txOf(me, transfer(TOKEN, me, mine))), /only console actions/); // unknown token
  assert.throws(() => kind(txOf(me, call(mine, "upgrade", []))), /only console actions/);
  assert.throws(() => kind(txOf(me, call(StrKey.encodeContract(Buffer.alloc(32, 4)), "grant", []))), /only console actions/);
  assert.throws(() => kind(txOf(me, sdk.Operation.payment({ destination: other, asset: sdk.Asset.native(), amount: "1" }))), /only console transactions/);
  assert.throws(() => kind(txOf(me, call(mine, "freeze", []), call(mine, "unfreeze", []))), /single operation/);
  assert.throws(() => kind(txOf(me, sdk.Operation.bumpSequence({ bumpTo: "5" }))), /only console transactions/);
  const sponsored = txOf(me, sdk.Operation.createAccount({ destination: guardian, startingBalance: "1", source: other }));
  assert.throws(() => kind(sponsored), /transaction's source account/);
  const bump = sdk.TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), "200", txOf(me, call(mine, "grant", [])), sdk.Networks.TESTNET);
  assert.throws(() => kind(bump), /fee-bump/);
});

test("take-out: a one-time key's authorization may only move money from the account to its owner", async () => {
  const { checkTakeoutEntry } = await import("../src/accounts.mjs");
  const owner = Keypair.random().publicKey();
  const other = Keypair.random().publicKey();
  const mine = StrKey.encodeContract(Buffer.alloc(32, 3));
  const ctx = { account: mine, owner, tokens: new Set([XLM_SAC]) };
  const a = (x) => new Address(x).toScVal();
  const i128 = (n) => sdk.nativeToScVal(n, { type: "i128" });
  const entry = ({ creds = addressCreds(mine), token = XLM_SAC, fn = "transfer", args = [a(mine), a(owner), i128(10n)], sub = [] } = {}) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: creds,
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({ contractAddress: new Address(token).toScAddress(), functionName: fn, args }),
        ),
        subInvocations: sub,
      }),
    });
  assert.deepEqual(checkTakeoutEntry(entry(), ctx), { token: XLM_SAC, amount: 10n });
  // The page carries the entry as XDR between the two steps.
  assert.equal(checkTakeoutEntry(xdr.SorobanAuthorizationEntry.fromXDR(entry().toXDR("base64"), "base64"), ctx).amount, 10n);
  assert.throws(() => checkTakeoutEntry(entry({ creds: addressCreds(StrKey.encodeContract(Buffer.alloc(32, 4))) }), ctx), /account's own/);
  assert.throws(() => checkTakeoutEntry(entry({ creds: xdr.SorobanCredentials.sorobanCredentialsSourceAccount() }), ctx), /account's own/);
  const signedCreds = xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
    address: new Address(mine).toScAddress(), nonce: 1n, signatureExpirationLedger: 100, signature: xdr.ScVal.scvSymbol("x"),
  }));
  assert.throws(() => checkTakeoutEntry(entry({ creds: signedCreds }), ctx), /no signature yet/);
  assert.throws(() => checkTakeoutEntry(entry({ args: [a(mine), a(other), i128(10n)] }), ctx), /only from the account to its owner/);
  assert.throws(() => checkTakeoutEntry(entry({ args: [a(other), a(owner), i128(10n)] }), ctx), /only from the account to its owner/);
  assert.throws(() => checkTakeoutEntry(entry({ token: USDC_SAC }), ctx), /only a transfer of/);
  assert.throws(() => checkTakeoutEntry(entry({ fn: "approve" }), ctx), /only a transfer of/);
  assert.throws(() => checkTakeoutEntry(entry({ args: [a(mine), a(owner)] }), ctx), /only a transfer of/);
  assert.throws(() => checkTakeoutEntry(entry({ args: [a(mine), a(owner), i128(0n)] }), ctx), /more than 0/);
  assert.throws(() => checkTakeoutEntry(entry({ sub: [entry().rootInvocation] }), ctx), /calls nothing else/);
});

test("buy as your agent: the page's agent key may sign only the item's exact payment to its merchant", async () => {
  const { checkPayEntry } = await import("../src/accounts.mjs");
  const merchant = Keypair.random().publicKey();
  const other = Keypair.random().publicKey();
  const mine = StrKey.encodeContract(Buffer.alloc(32, 9));
  const ctx = { account: mine, payTo: merchant, token: XLM_SAC, amount: 1_000_000n };
  const a = (x) => new Address(x).toScVal();
  const i128 = (n) => sdk.nativeToScVal(n, { type: "i128" });
  const entry = ({ creds = addressCreds(mine), token = XLM_SAC, fn = "transfer", args = [a(mine), a(merchant), i128(1_000_000n)], sub = [] } = {}) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: creds,
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({ contractAddress: new Address(token).toScAddress(), functionName: fn, args }),
        ),
        subInvocations: sub,
      }),
    });
  assert.doesNotThrow(() => checkPayEntry(xdr.SorobanAuthorizationEntry.fromXDR(entry().toXDR("base64"), "base64"), ctx));
  assert.throws(() => checkPayEntry(entry({ creds: addressCreds(StrKey.encodeContract(Buffer.alloc(32, 4))) }), ctx), /account's own/);
  assert.throws(() => checkPayEntry(entry({ args: [a(mine), a(other), i128(1_000_000n)] }), ctx), /item's merchant/);
  assert.throws(() => checkPayEntry(entry({ args: [a(other), a(merchant), i128(1_000_000n)] }), ctx), /item's merchant/);
  assert.throws(() => checkPayEntry(entry({ args: [a(mine), a(merchant), i128(1_000_001n)] }), ctx), /item's price/);
  assert.throws(() => checkPayEntry(entry({ token: USDC_SAC }), ctx), /item's token/);
  assert.throws(() => checkPayEntry(entry({ fn: "approve" }), ctx), /item's token/);
  assert.throws(() => checkPayEntry(entry({ sub: [entry().rootInvocation] }), ctx), /calls nothing else/);
});

test("buildGrant: the allowance's token must be one this console knows", () => {
  const m = Keypair.random().publicKey();
  assert.equal(buildGrant({ budget: "1", perCall: "1", merchants: [`${m}:1`], token: USDC_SAC }).token, USDC_SAC);
  assert.throws(() => buildGrant({ budget: "1", perCall: "1", merchants: [`${m}:1`], token: StrKey.encodeContract(Buffer.alloc(32, 5)) }), /token/i);
});

test("console: account ids and links that carry the account", () => {
  const id = StrKey.encodeContract(Buffer.alloc(32, 6));
  assert.equal(lib.isAccountId(id), true);
  assert.equal(lib.isAccountId(Keypair.random().publicKey()), false);
  assert.equal(lib.isAccountId(`${id} `), false);
  assert.equal(lib.withAccount("/api/state", id), `/api/state?account=${id}`);
  assert.equal(lib.withAccount("/api/events?x=1", id), `/api/events?x=1&account=${id}`);
  assert.equal(lib.withAccount("/api/state", ""), "/api/state");
});

test(".env lines: settings pasted with their comments still load", () => {
  const account = StrKey.encodeContract(Buffer.alloc(32, 8));
  const agent = Keypair.random().publicKey();
  // The lines the Create page's last step shows (the secret is a placeholder here).
  assert.deepEqual(parseEnvLine(`REVOKE_CONTRACT=${account}`), ["REVOKE_CONTRACT", account]);
  assert.deepEqual(parseEnvLine(`AGENT_SECRET=S…   # the secret of ${agent}`), ["AGENT_SECRET", "S…"]);
  assert.deepEqual(parseEnvLine(`TOKEN_CONTRACT=${USDC_SAC}   # USDC: only payingFetch() in code needs this`), ["TOKEN_CONTRACT", USDC_SAC]);
  // The package README's block, and what setup writes.
  assert.deepEqual(parseEnvLine("AGENT_SECRET=S…      # the agent's own key: it signs, it never holds money"), ["AGENT_SECRET", "S…"]);
  assert.deepEqual(parseEnvLine(`TOKEN_SYMBOL=XLM`), ["TOKEN_SYMBOL", "XLM"]);
  assert.equal(parseEnvLine("# Testnet only. Never commit."), null);
  assert.equal(parseEnvLine(""), null);
  // A "#" with no space before it is part of the value; spaces around the value go.
  assert.deepEqual(parseEnvLine("RPC_URL=https://rpc.example/#main"), ["RPC_URL", "https://rpc.example/#main"]);
  assert.deepEqual(parseEnvLine("  FACILITATOR_PORT = 4020  "), ["FACILITATOR_PORT", "4020"]);
  assert.deepEqual(parseEnvLine("ESCROW_RELAY= # none"), ["ESCROW_RELAY", ""]);
});

// ---- the live site's shop (src/shop.mjs) and its result lines (public/live.js) ----
const shopMod = await import("../src/shop.mjs");
const live = await import("../public/live.js");

test("shop: every item is an x402 route paid in XLM to its merchant, at its price in stroops", () => {
  const routes = shopMod.shopRoutes();
  assert.deepEqual(Object.keys(routes), ["GET /shop/a/weather", "GET /shop/b/headline", "GET /shop/b/report", "GET /shop/c/data"]);
  const [a, b, c] = Object.keys(TRY_MERCHANTS);
  const pay = (r) => routes[r].accepts[0];
  assert.equal(pay("GET /shop/a/weather").payTo, a);
  assert.equal(pay("GET /shop/b/headline").payTo, b);
  assert.equal(pay("GET /shop/c/data").payTo, c);
  assert.deepEqual(pay("GET /shop/a/weather").price, { amount: "1000000", asset: XLM_SAC });
  assert.deepEqual(pay("GET /shop/b/report").price, { amount: "30000000", asset: XLM_SAC });
  for (const r of Object.values(routes)) assert.equal(r.accepts[0].network, "stellar:testnet");
  // The pages get no addresses or paths, and the refused items say why up front.
  for (const it of shopMod.catalog()) assert.ok(!("payTo" in it) && !("path" in it));
  assert.deepEqual(shopMod.catalog().filter((it) => it.expect).map((it) => it.id), ["report", "data"]);
});

test("shop: live payments stay off without the hosted keys", async () => {
  assert.equal(shopMod.shopOn, false);
  assert.equal(shopMod.liveOn, false);
  await assert.rejects(shopMod.livePay("weather", "http://127.0.0.1:1"), /makes no live payments/);
});

test("shop: the weather comes from Open-Meteo for a known city, with a note when it does not answer", async () => {
  let asked = "";
  const w = await shopMod.weather("tokyo", async (url) => {
    asked = url;
    return { current: { temperature_2m: 3.4, relative_humidity_2m: 60, wind_speed_10m: 9.5, weather_code: 2, time: "2026-12-26T10:00" } };
  });
  assert.match(asked, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=35\.68&longitude=139\.69&/);
  assert.equal(w.city, "Tokyo");
  assert.equal(w.temperatureC, 3.4);
  assert.equal(w.conditions, "partly cloudy");
  assert.equal((await shopMod.weather("atlantis", async () => ({ current: { weather_code: 0 } }))).city, "Chennai");
  const down = await shopMod.weather("london", async () => { throw new Error("HTTP 503"); });
  assert.match(down.note, /Open-Meteo did not answer \(HTTP 503\)/);
  assert.equal(down.temperatureC, undefined);
});

test("shop: the headline is the top Hacker News story, with a note when it does not answer", async () => {
  const h = await shopMod.headline(async (url) => (url.endsWith("topstories.json") ? [42, 7] : { id: 42, title: "Hello", score: 12, descendants: 3 }));
  assert.equal(h.title, "Hello");
  assert.equal(h.url, "https://news.ycombinator.com/item?id=42");
  assert.equal(h.points, 12);
  const down = await shopMod.headline(async () => { throw new Error("timeout"); });
  assert.match(down.note, /Hacker News did not answer \(timeout\)/);
});

test("live: a result line says what happened, escapes outside text, and links only web addresses", () => {
  const item = { id: "headline", merchant: "Merchant B", price: "0.2", name: "Top Hacker News story" };
  const ok = live.resultHtml({ ok: true, item, tx: "ab".repeat(32), secs: 12, body: { title: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)", points: 5 } });
  assert.match(ok, /Paid 0\.2 XLM to Merchant B<\/span> in 12s/);
  assert.match(ok, /stellar\.expert\/explorer\/testnet\/tx\/abab/);
  assert.ok(!ok.includes("<img"), "the story title is escaped");
  assert.ok(!ok.includes("javascript:"), "a non-web link is not made a link");
  assert.match(live.goods({ title: "A", url: "https://example.com/a", points: 1 }), /href="https:\/\/example\.com\/a"/);
  assert.match(live.resultHtml({ ok: false, refused: true, item, error: "3 is over the 2 per-payment cap" }), /Refused by the contract<\/span>: 3 is over the 2 per-payment cap\. .*No money moved/);
  assert.match(live.resultHtml({ ok: false, busy: true, error: "busy <now>" }), /busy &lt;now&gt;/);
  assert.match(live.resultHtml({ ok: false, error: "x" }), /Not paid<\/span>: x\./);
  assert.equal(live.itemLabel({ name: "Data feed", price: "0.1", merchant: "Merchant C", expect: "not allowed" }), "Try: Data feed, 0.1 XLM from Merchant C");
});

test("live: a refusal from a shared limit says when to try again", () => {
  const at = new Date("2026-12-27T21:55:30Z");
  assert.match(live.refusalHint("rate limit: at most 3 payments in any 60s", at), /shares this account's agent, so try again in about a minute\.$/);
  assert.match(live.refusalHint("rate limit: at most 3 payments in any 300s", at), /in about 5 minutes\.$/);
  assert.match(live.refusalHint("the daily budget would be exceeded (8 of 10 already spent)", at), /start again at 00:00 UTC, in 2 h 5 min\.$/);
  assert.match(live.refusalHint("this merchant's daily cap would be exceeded (5 of 5)", new Date("2026-12-27T22:00:00Z")), /in 2 h\.$/);
  assert.match(live.refusalHint("this merchant's daily cap would be exceeded (5 of 5)", new Date("2026-12-27T23:59:50Z")), /in 1 min\.$/);
  assert.equal(live.refusalHint("this merchant is not on the agent's allowed list", at), "");
  assert.match(live.resultHtml({ refused: true, error: "rate limit: at most 3 payments in any 60s" }), /No money moved\. Every visitor shares/);
});

// ---- the scheduled watcher (src/watch.mjs) ----
const { findBursts, recentSpends } = await import("../src/watch.mjs");

test("watch: a burst is 3 payments by one agent within 60 seconds, acted on for 30 minutes", () => {
  const now = 10_000;
  const spend = (account, agent, at) => ({ account, agent, at });
  const [A1, A2, g1, g2] = ["CA1", "CA2", "G1", "G2"];
  const opts = { now, count: 3, windowS: 60, maxAgeS: 1800 };
  assert.deepEqual(findBursts([spend(A1, g1, 9000), spend(A1, g1, 9030), spend(A1, g1, 9060)], opts), [{ account: A1, agent: g1, count: 3, lastAt: 9060 }]);
  // 61 seconds from first to last is not a burst, and neither are two agents with two payments each.
  assert.deepEqual(findBursts([spend(A1, g1, 9000), spend(A1, g1, 9030), spend(A1, g1, 9061)], opts), []);
  assert.deepEqual(findBursts([spend(A1, g1, 9000), spend(A1, g2, 9001), spend(A1, g1, 9002), spend(A1, g2, 9003)], opts), []);
  // Too old to act on.
  assert.deepEqual(findBursts([spend(A1, g1, 1000), spend(A1, g1, 1001), spend(A1, g1, 1002)], opts), []);
  // Out of order, four in the window, and one entry per account and agent.
  const got = findBursts([spend(A2, g1, 9950), spend(A1, g1, 9910), spend(A2, g1, 9951), spend(A1, g1, 9900), spend(A1, g1, 9905), spend(A2, g1, 9952), spend(A1, g1, 9920)], opts);
  assert.deepEqual(got.sort((a, b) => a.account.localeCompare(b.account)), [
    { account: A1, agent: g1, count: 4, lastAt: 9920 },
    { account: A2, agent: g1, count: 3, lastAt: 9952 },
  ]);
});

test("watch: recentSpends reads spend events from any contract, page by page", async () => {
  const agentKey = Keypair.random().publicKey();
  const asks = [];
  const ev = (n) => ({ contractId: { contractId: () => ACCOUNT }, topic: [sym("spend"), addr(agentKey), addr(merchant)], ledgerClosedAt: `2026-12-26T10:00:0${n}Z`, txHash: `tx${n}` });
  const fake = { getEvents: async (req) => (asks.push(req), req.cursor ? { events: [ev(2)], cursor: "c2" } : { events: [ev(0), ev(1)], cursor: "c1" }) };
  const got = await recentSpends(fake, 123, { limit: 2 });
  assert.equal(asks[0].startLedger, 123);
  assert.equal(asks[1].cursor, "c1");
  assert.equal(asks[1].startLedger, undefined);
  assert.deepEqual(asks[0].filters[0].topics[0].slice(1), ["*", "*"]);
  assert.deepEqual(got.map((s) => [s.account, s.agent, s.tx]), [[ACCOUNT, agentKey, "tx0"], [ACCOUNT, agentKey, "tx1"], [ACCOUNT, agentKey, "tx2"]]);
  assert.equal(got[1].at, Date.parse("2026-12-26T10:00:01Z") / 1000);
});

test("hosted keys: a padded key works, and a bad one turns off only its feature", async () => {
  const { hostedKey } = await import("../src/config.mjs");
  const kp = Keypair.random();
  process.env.TEST_HOSTED_KEY = `  ${kp.secret()}\n`;
  assert.equal(hostedKey("TEST_HOSTED_KEY").publicKey(), kp.publicKey());
  process.env.TEST_HOSTED_KEY = "not a key";
  assert.equal(hostedKey("TEST_HOSTED_KEY"), null);
  delete process.env.TEST_HOSTED_KEY;
  assert.equal(hostedKey("TEST_HOSTED_KEY"), null);
});
