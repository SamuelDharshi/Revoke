// Testnet setup with Node alone: no Rust, no Stellar CLI.
//
// Makes fresh keys and gets them test XLM from friendbot, deploys a Revoke
// account from the account contract code already on testnet (the code the
// Create page uses), funds it with 100 XLM, gives the agent the same allowance
// as `npm run setup` and turns on escrow payments through this project's
// public escrow contract with a judge key of your own. Then it writes app/.env,
// so `npm start` runs the merchants, the agent and the console on it.
//
//   npm run quickstart        then        npm start
//
// XLM only. For a trustline token (TESTDOLLAR, USDC), or to build and deploy
// the contracts yourself, use `npm run setup` (needs Rust and the Stellar CLI).
// It never replaces an existing app/.env, and it writes app/.env only once
// every step has worked: if a step fails, run it again (with new keys).
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { ACCOUNT_WASM_HASH, DEFAULT_ESCROW, ROOT, RPC_URL, XLM_SAC, server } from "./config.mjs";
import { prepareCreate, prepareFund, prepareOpen, sendAs, wasmHashOf } from "./accounts.mjs";
import { buildGrant } from "./revokeClient.mjs";
import { friendbot, link, signAndSend as submit } from "./testnet.mjs";

const ENV = join(ROOT, ".env");
if (existsSync(ENV)) {
  console.log("app/.env already exists, so this copy already has a Revoke account: run `npm start`.\n" +
    "quickstart never replaces app/.env. To make a fresh account, move app/.env somewhere else first.");
  process.exit(0);
}

const FUND_XLM = "100";
const ESCROW_WINDOW = 120n; // seconds a buyer has to complain about an escrow payment, as setup's default
const roles = ["owner", "agent", "guardian", "judge", "facilitator", "merchant-a", "merchant-b", "merchant-c"];
const keys = Object.fromEntries(roles.map((r) => [r, Keypair.random()]));
const pub = (r) => keys[r].publicKey();

try {
  console.log("1/6 keys (new, kept only in app/.env)");
  for (const r of roles) console.log(`    ${r.padEnd(11)} ${pub(r)}`);

  console.log("2/6 test XLM from friendbot");
  for (const r of roles.filter((x) => x !== "agent")) {
    await friendbot(pub(r));
    console.log(`    ${r}`);
  }
  // The agent never pays fees or holds the budget; its address only has to
  // exist to sign. The owner opens it with 2 XLM, as setup does.
  await submit(await prepareOpen(pub("owner"), pub("agent"), "2"), keys.owner, "opening the agent's address");
  console.log("    agent (2 XLM from the owner)");

  console.log(`3/6 the Revoke account, from the account code on testnet (${ACCOUNT_WASM_HASH.slice(0, 12)}…)`);
  const startLedger = (await server.getLatestLedger()).sequence - 10;
  const created = await prepareCreate(pub("owner"), pub("guardian"));
  const deployTx = await submit(created.xdr, keys.owner, "creating the account");
  const account = created.account;
  if ((await wasmHashOf(account)) !== ACCOUNT_WASM_HASH) throw new Error(`${account} does not run the expected account code`);
  console.log(`    account  ${account}\n    tx       ${link("tx", deployTx)}`);

  console.log(`4/6 put ${FUND_XLM} XLM in the account`);
  console.log(`    tx       ${link("tx", await submit(await prepareFund(pub("owner"), XLM_SAC, account, FUND_XLM), keys.owner, "funding the account"))}`);

  console.log("5/6 the agent's allowance: 10 XLM a day, 2 per payment, at most 3 payments a minute, merchants A and B at 5 a day each");
  const grant = buildGrant({
    token: XLM_SAC, budget: "10", perCall: "2", days: 30, maxCalls: 3, window: 60,
    merchants: [`${pub("merchant-a")}:5`, `${pub("merchant-b")}:5`],
  });
  console.log(`    tx       ${link("tx", await sendAs(account, keys.owner, "grant", { agent: pub("agent"), grant }))}`);

  console.log(`6/6 escrow payments: escrow ${DEFAULT_ESCROW.slice(0, 8)}… (this project's public one), your judge ${pub("judge").slice(0, 8)}…, ${ESCROW_WINDOW}s to complain`);
  const cfg = { contract: DEFAULT_ESCROW, judge: pub("judge"), window_secs: ESCROW_WINDOW };
  console.log(`    tx       ${link("tx", await sendAs(account, keys.owner, "set_escrow", { cfg }))}`);

  const lines = ["# Testnet only. Never commit. Written by `npm run quickstart`."];
  for (const r of roles) lines.push(`${r.toUpperCase().replace("-", "_")}_SECRET=${keys[r].secret()}`);
  lines.push(`REVOKE_CONTRACT=${account}`, `ESCROW_CONTRACT=${DEFAULT_ESCROW}`, `TOKEN_CONTRACT=${XLM_SAC}`, "TOKEN_SYMBOL=XLM",
    `RPC_URL=${RPC_URL}`, `START_LEDGER=${startLedger}`);
  writeFileSync(ENV, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" }); // wx: never over an existing file
  console.log(`\nDone. Wrote app/.env. Account: ${link("contract", account)}\nNext: npm start`);
} catch (e) {
  console.error(`\nquickstart stopped: ${e.message}\nNothing was written to app/.env. Run npm run quickstart again; it starts over with new keys.`);
  process.exit(1);
}
