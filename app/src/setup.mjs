// One-time testnet setup: creates and funds keys, prepares the token, builds
// and deploys the Revoke account and the Revoke escrow contract, funds the
// account, grants the agent an allowance and turns on escrow payments with a
// separate judge key. Writes everything to app/.env. Needs the Stellar CLI
// (30.x) and a Rust toolchain.
//
//   npm run setup                         native XLM (default, no trustlines)
//   npm run setup -- --asset testdollar   a self-issued test asset that needs
//                                         trustlines, exactly like USDC
//   npm run setup -- --asset usdc         Circle's testnet USDC: setup adds the
//                                         trustlines, then asks you to fund the
//                                         owner from faucet.circle.com
//   --escrow-window <secs>                how long a buyer has to complain about
//                                         an escrow payment (default 120 for the
//                                         demo; 30 to 604800)
//   add --force to replace an existing app/.env
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./config.mjs";

const REPO = join(ROOT, "..");
const NET = ["--network", "testnet"];
const roles = ["owner", "agent", "guardian", "judge", "facilitator", "merchant-a", "merchant-b", "merchant-c"];
const keyName = (r) => `revoke-${r}`;

function stellar(args, opts = {}) {
  return (execFileSync("stellar", args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }) ?? "").trim();
}
const lastLine = (s) => s.split(/\r?\n/).filter(Boolean).pop();
const address = (r) => stellar(["keys", "address", keyName(r)]);
function ensureKey(r) {
  try {
    address(r);
  } catch {
    if (r === "agent") {
      // The agent never pays fees or holds the budget; its key only has to
      // exist on-chain to sign. The owner opens it with 2 XLM instead of
      // giving it friendbot's 10,000.
      stellar(["keys", "generate", keyName(r), ...NET]);
      stellar(["tx", "new", "create-account", "--source", keyName("owner"), "--destination", address(r),
        "--starting-balance", "20000000", ...NET]);
    } else {
      stellar(["keys", "generate", keyName(r), ...NET, "--fund"]);
    }
  }
  return address(r);
}
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

// Classic assets have 7 decimals, like XLM, so all amounts below work for each.
const ASSETS = {
  xlm: { symbol: "XLM" },
  testdollar: { symbol: "TESTDOLLAR", code: "TESTDOLLAR", issuerRole: "testdollar-issuer" },
  usdc: { symbol: "USDC", code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
};
const choice = String(arg("--asset", "xlm")).toLowerCase();
const asset = ASSETS[choice];
if (!asset) {
  console.error(`Unknown --asset ${choice}. Use one of: ${Object.keys(ASSETS).join(", ")}`);
  process.exit(1);
}
const UNIT = 10_000_000n;
const FUND = 100n * UNIT;
const MIN_USDC = 3n * UNIT;
const ESCROW_WINDOW = Number(arg("--escrow-window", 120));
if (!(ESCROW_WINDOW >= 30 && ESCROW_WINDOW <= 604800)) {
  console.error("--escrow-window must be between 30 and 604800 seconds");
  process.exit(1);
}

if (existsSync(join(ROOT, ".env")) && !process.argv.includes("--force")) {
  console.log("app/.env already exists. Re-run with --force to create a fresh deployment.");
  process.exit(0);
}

console.log("1/7 keys");
for (const r of roles) console.log(`    ${keyName(r)} ${ensureKey(r)}`);
const owner = address("owner");

console.log(`2/7 token: ${asset.symbol}`);
let token;
let fund = FUND;
if (!asset.code) {
  token = stellar(["contract", "id", "asset", "--asset", "native", ...NET]);
} else {
  const issuer = asset.issuer ?? ensureKey(asset.issuerRole);
  const line = `${asset.code}:${issuer}`;
  // Every G-account that holds or receives the asset needs a trustline.
  // The Revoke account is a contract and needs none.
  for (const r of ["owner", "merchant-a", "merchant-b", "merchant-c"]) {
    stellar(["tx", "new", "change-trust", "--source", keyName(r), "--line", line, ...NET]);
    console.log(`    trustline ${keyName(r)}`);
  }
  try {
    stellar(["contract", "asset", "deploy", "--asset", line, "--source", keyName("owner"), ...NET]);
  } catch {
    // Already deployed (always the case for USDC).
  }
  token = stellar(["contract", "id", "asset", "--asset", line, ...NET]);
  if (asset.issuerRole) {
    // Our own test asset: the issuer mints 1,000 to the owner.
    stellar(["contract", "invoke", "--id", token, "--source", keyName(asset.issuerRole), ...NET, "--",
      "mint", "--to", owner, "--amount", String(1000n * UNIT)]);
  } else {
    const balance = BigInt(stellar(["contract", "invoke", "--id", token, "--source", keyName("owner"), ...NET,
      "--send=no", "--", "balance", "--id", owner]).replace(/"/g, ""));
    if (balance < MIN_USDC) {
      console.log(`
The owner account can now hold USDC but has ${Number(balance) / 1e7}.
Get testnet USDC from https://faucet.circle.com (network: Stellar testnet) sent to:

    ${owner}

then run this command again.`);
      process.exit(0);
    }
    fund = balance < FUND ? balance : FUND;
  }
}
console.log(`    token contract ${token}`);

console.log("3/7 build");
stellar(["contract", "build"], { stdio: "inherit" });

console.log("4/7 deploy");
const wasmDir = join(REPO, "target", "wasm32v1-none", "release");
const escrowId = lastLine(stellar([
  "contract", "deploy", "--wasm", join(wasmDir, "revoke_escrow.wasm"), "--source", keyName("owner"), ...NET, "--alias", "revoke-escrow",
]));
console.log(`    escrow   ${escrowId}`);
// A new contract's storage lives about 7 days. Renew the escrow's code and
// instance for 30 days now, as the owner, so the first escrow payment does
// not pay for it (that one-time rent is about 2.4 XLM).
for (const target of [["--id", escrowId], ["--wasm", join(wasmDir, "revoke_escrow.wasm")]]) {
  stellar(["contract", "extend", ...target, "--durability", "persistent", "--ledgers-to-extend", "518400",
    "--source", keyName("owner"), ...NET]);
}
const wasm = join(wasmDir, "revoke_account.wasm");
const contractId = lastLine(stellar([
  "contract", "deploy", "--wasm", wasm, "--source", keyName("owner"), ...NET, "--alias", "revoke",
  "--", "--owner", keyName("owner"), "--guardian", keyName("guardian"),
]));
const startLedger = (await (await fetch("https://soroban-testnet.stellar.org", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }),
})).json()).result.sequence - 10;
console.log(`    account  ${contractId}`);

console.log(`5/7 fund the account with ${Number(fund) / 1e7} ${asset.symbol}`);
stellar(["contract", "invoke", "--id", token, "--source", keyName("owner"), ...NET, "--",
  "transfer", "--from", keyName("owner"), "--to", contractId, "--amount", String(fund)]);

console.log(`6/7 grant the agent: 10 ${asset.symbol}/day, 2 per call, at most 3 payments a minute, merchants A and B at 5/day each`);
const grant = {
  token,
  daily_budget: String(10n * UNIT),
  per_call_cap: String(2n * UNIT),
  merchants: { [address("merchant-a")]: String(5n * UNIT), [address("merchant-b")]: String(5n * UNIT) },
  expires_at: Math.floor(Date.now() / 1000) + 30 * 86400,
  max_calls: 3,
  window_secs: 60,
};
stellar(["contract", "invoke", "--id", contractId, "--source", keyName("owner"), ...NET, "--",
  "grant", "--agent", keyName("agent"), "--grant", JSON.stringify(grant)]);

console.log(`7/7 escrow payments: judge ${address("judge")}, ${ESCROW_WINDOW}s to complain`);
stellar(["contract", "invoke", "--id", contractId, "--source", keyName("owner"), ...NET, "--",
  "set_escrow", "--cfg", JSON.stringify({ contract: escrowId, judge: address("judge"), window_secs: ESCROW_WINDOW })]);

const lines = ["# Testnet only. Never commit."];
for (const r of roles) lines.push(`${r.toUpperCase().replace("-", "_")}_SECRET=${stellar(["keys", "secret", keyName(r)])}`);
lines.push(`REVOKE_CONTRACT=${contractId}`, `ESCROW_CONTRACT=${escrowId}`, `TOKEN_CONTRACT=${token}`, `TOKEN_SYMBOL=${asset.symbol}`,
  "RPC_URL=https://soroban-testnet.stellar.org", `START_LEDGER=${startLedger}`);
writeFileSync(join(ROOT, ".env"), lines.join("\n") + "\n");
console.log(`\nDone. Wrote app/.env. Contract: https://stellar.expert/explorer/testnet/contract/${contractId}`);
