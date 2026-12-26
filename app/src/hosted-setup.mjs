// One-time setup for the live site (revoke-stellar.vercel.app): a testnet
// account of its own, so visitors' payments never touch the shared account
// the README's evidence uses (CBYYDA6O…). Node only, like quickstart.
//
//   npm run hosted-setup -- <a file outside this repository>
//
// It makes six keys and gets them test XLM, deploys a Revoke account from the
// account code already on testnet, puts 1,000 XLM in it, gives the agent an
// allowance at this project's test merchants A and B (10 XLM a day, 2 per
// payment, at most 3 payments a minute, for 90 days) and turns on escrow with
// a judge key of its own. Every key goes into that file, never into the
// repository. Three of them go on Vercel, each with one narrow power:
//
//   HOSTED_AGENT_SECRET        signs the live site's payments; the contract holds it to the allowance above
//   HOSTED_FACILITATOR_SECRET  pays each payment's network fee; it holds no budget and cannot move the account's money
//   HOSTED_WATCHER_SECRET      guardian of accounts people create on the live site: it can freeze them, never spend
//
// The owner, guardian and judge keys stay with whoever runs this. Then copy
// the public values it prints into src/config.mjs (LIVE_…).
import { existsSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { ACCOUNT_WASM_HASH, DEFAULT_ESCROW, ROOT, RPC_URL, TRY_MERCHANTS, XLM_SAC, server } from "./config.mjs";
import { prepareCreate, prepareFund, prepareOpen, sendAs, wasmHashOf } from "./accounts.mjs";
import { buildGrant } from "./revokeClient.mjs";
import { friendbot, link, signAndSend } from "./testnet.mjs";

const REPO = resolve(ROOT, "..");
const out = process.argv[2] ? resolve(process.argv[2]) : null;
// Windows paths ignore case, so compare them that way.
const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
if (!out || fold(out) === fold(REPO) || fold(out).startsWith(fold(REPO + sep))) {
  console.error("Give a file outside this repository for the keys, for example:\n  npm run hosted-setup -- ../../revoke-hosted.env");
  process.exit(1);
}
if (existsSync(out)) {
  console.error(`${out} already exists. hosted-setup never replaces a key file: pick a new name.`);
  process.exit(1);
}
if (!existsSync(dirname(out))) {
  console.error(`The folder ${dirname(out)} does not exist.`);
  process.exit(1);
}

const FUND_XLM = "1000";
const ESCROW_WINDOW = 120n;
const [MERCHANT_A, MERCHANT_B] = Object.keys(TRY_MERCHANTS);
const roles = ["owner", "guardian", "agent", "facilitator", "judge", "watcher"];
const keys = Object.fromEntries(roles.map((r) => [r, Keypair.random()]));
const pub = (r) => keys[r].publicKey();

try {
  console.log("1/6 keys (new, written only to the key file)");
  for (const r of roles) console.log(`    ${r.padEnd(11)} ${pub(r)}`);

  console.log("2/6 test XLM from friendbot");
  for (const r of roles.filter((x) => x !== "agent")) {
    await friendbot(pub(r));
    console.log(`    ${r}`);
  }
  await signAndSend(await prepareOpen(pub("owner"), pub("agent"), "2"), keys.owner, "opening the agent's address");
  console.log("    agent (2 XLM from the owner)");

  console.log(`3/6 the Revoke account, from the account code on testnet (${ACCOUNT_WASM_HASH.slice(0, 12)}…)`);
  const startLedger = (await server.getLatestLedger()).sequence - 10;
  const created = await prepareCreate(pub("owner"), pub("guardian"));
  const deployTx = await signAndSend(created.xdr, keys.owner, "creating the account");
  const account = created.account;
  if ((await wasmHashOf(account)) !== ACCOUNT_WASM_HASH) throw new Error(`${account} does not run the expected account code`);
  console.log(`    account  ${account}\n    tx       ${link("tx", deployTx)}`);

  console.log(`4/6 put ${FUND_XLM} XLM in the account`);
  console.log(`    tx       ${link("tx", await signAndSend(await prepareFund(pub("owner"), XLM_SAC, account, FUND_XLM), keys.owner, "funding the account"))}`);

  console.log("5/6 the agent's allowance: 10 XLM a day, 2 per payment, at most 3 payments a minute, merchants A and B at 5 a day each, for 90 days");
  const grant = buildGrant({
    token: XLM_SAC, budget: "10", perCall: "2", days: 90, maxCalls: 3, window: 60,
    merchants: [`${MERCHANT_A}:5`, `${MERCHANT_B}:5`],
  });
  console.log(`    tx       ${link("tx", await sendAs(account, keys.owner, "grant", { agent: pub("agent"), grant }))}`);

  console.log(`6/6 escrow payments: escrow ${DEFAULT_ESCROW.slice(0, 8)}…, judge ${pub("judge").slice(0, 8)}…, ${ESCROW_WINDOW}s to complain`);
  const cfg = { contract: DEFAULT_ESCROW, judge: pub("judge"), window_secs: ESCROW_WINDOW };
  console.log(`    tx       ${link("tx", await sendAs(account, keys.owner, "set_escrow", { cfg }))}`);

  const secret = (r) => keys[r].secret();
  const lines = [
    "# Testnet only. The live site's account, written by `npm run hosted-setup`. Never commit.",
    "# Only the three HOSTED_ keys go on Vercel. The rest stay on this machine.",
    `OWNER_SECRET=${secret("owner")}`,
    `GUARDIAN_SECRET=${secret("guardian")}`,
    `AGENT_SECRET=${secret("agent")}`,
    `FACILITATOR_SECRET=${secret("facilitator")}`,
    `JUDGE_SECRET=${secret("judge")}`,
    `HOSTED_AGENT_SECRET=${secret("agent")}`,
    `HOSTED_FACILITATOR_SECRET=${secret("facilitator")}`,
    `HOSTED_WATCHER_SECRET=${secret("watcher")}`,
    `REVOKE_CONTRACT=${account}`, `ESCROW_CONTRACT=${DEFAULT_ESCROW}`, `TOKEN_CONTRACT=${XLM_SAC}`, "TOKEN_SYMBOL=XLM",
    `RPC_URL=${RPC_URL}`, `START_LEDGER=${startLedger}`,
  ];
  writeFileSync(out, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" });
  console.log(`\nDone. Keys in ${out}\nAccount: ${link("contract", account)}\n`);
  console.log("Public values for src/config.mjs:");
  console.log(`export const LIVE_ACCOUNT = "${account}";`);
  console.log(`export const LIVE_START_LEDGER = ${startLedger};`);
  console.log(`export const LIVE_AGENT = "${pub("agent")}";`);
  console.log(`export const LIVE_FACILITATOR = "${pub("facilitator")}";`);
  console.log(`export const LIVE_WATCHER = "${pub("watcher")}";`);
} catch (e) {
  console.error(`\nhosted-setup stopped: ${e.message}\nNo key file was written. Run it again; it starts over with new keys.`);
  process.exit(1);
}
