import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Keypair, Networks, rpc } from "@stellar/stellar-sdk";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * One line of a .env file as [name, value], or null for blank and comment lines.
 * A space then "#" ends the value, so settings pasted with their comments (as the
 * Create page shows them) still load; no key, contract ID or URL has " #" in it.
 */
export function parseEnvLine(line) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
  return m ? [m[1], m[2].replace(/\s+#.*$/, "").trim()] : null;
}

// Minimal .env loader (no extra dependency).
const envFile = join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const kv = parseEnvLine(line);
    if (kv && !(kv[0] in process.env)) process.env[kv[0]] = kv[1];
  }
}

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name}: set it in the environment, or in app/.env inside this repository (see .env.example)`);
  return v;
}

export const NETWORK = "stellar:testnet";
export const PASSPHRASE = Networks.TESTNET;
export const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
export const server = new rpc.Server(RPC_URL);

export const REVOKE_CONTRACT = () => need("REVOKE_CONTRACT");
export const TOKEN_CONTRACT = () => need("TOKEN_CONTRACT");
/** The Revoke escrow contract: setup deploys one; without app/.env, this project's public one. */
export const ESCROW_CONTRACT = () => process.env.ESCROW_CONTRACT || DEFAULT_ESCROW;
/** Display name of the token; setup writes it (XLM, TESTDOLLAR or USDC). */
export const TOKEN_SYMBOL = () => process.env.TOKEN_SYMBOL || "XLM";
export const key = (role) => Keypair.fromSecret(need(`${role.toUpperCase()}_SECRET`));

/** A variable that may be missing (the explorer also runs with no app/.env). */
export const optional = (name) => process.env[name] || null;
/** The public key for a role, or null when app/.env has no secret for it. */
export const publicKeyOf = (role) => (process.env[`${role.toUpperCase()}_SECRET`] ? key(role).publicKey() : null);

// ---- public testnet contracts and keys ----
// The console's "create my account" page deploys new Revoke accounts from the
// account contract code already on testnet (no Rust or Stellar CLI needed),
// and offers this project's escrow contract and judge. app/.env overrides them.
/** sha256 of revoke_account.wasm, the code of the account CBYYDA6O… */
export const ACCOUNT_WASM_HASH = process.env.ACCOUNT_WASM_HASH || "ba7162bd0bcde01cb4a66653eb50f0ecf0d0ae394c8a9e3ead09abc782ffbca5";
export const DEFAULT_ESCROW = "CD2GB24KT7FBQUQ2VG4E6XGEVZBKDOGQBI2BS6GFQRW66JB3T7IROTCZ";
export const DEFAULT_JUDGE = "GDKU2UBUDYIWS4OVQ42K5GLYNCJ7TOQWN5LUGLZWDYRCBZGFGK3FMXKK";
/** This project's own Revoke account on testnet: "Try as demo" opens it, view only, on a console without app/.env. */
export const TRY_ACCOUNT = "CBYYDA6OGPFMGXFWYGTJ6PPUYARR47EYYFMCODACNPMUATZQUU65BQR7";
/** The ledger TRY_ACCOUNT was deployed in: a fresh console indexes its history from here, as far back as RPC keeps. */
export const TRY_START_LEDGER = 6424126;
/** The x402 facilitator that settled TRY_ACCOUNT's payments (the source of those transactions), so a console without app/.env still labels them x402. */
export const TRY_FACILITATOR = "GBYP6AAFZ2GC22PJ5EOVN27D5TUQHJGSUSSMO5A2M73ZYCLNQL3EEDJM";
/** TRY_ACCOUNT's agent (public address). Its grant event leaves RPC's window after about 7 days, but the grant stays on-chain, so a fresh console still lists it. */
export const TRY_AGENT = "GDYPOVVBPHVWKAW4PQ3GLA3DQCUZF5IZMMFFJQUCN7TZEFJKG3IKOMYL";
/** TRY_ACCOUNT's three test merchants (public addresses), so a console without app/.env still shows their names. */
export const TRY_MERCHANTS = {
  GCKU6OPLDOZ4NIXYKSVDPXWPWML55A2P6OKU76SVAQXWCC5WWJCPQMYD: "Merchant A",
  GBAC7QZSHF3TZTQLL5NOQXMKGIDZPV74E4VYTBLHIBHBOBIBOL2UN2MP: "Merchant B",
  GAUDVEVYKED6K5JKOM6UNKPDAGPRB7SFTMA3ULS3NXYAZJNOBQO63HHV: "Merchant C",
};
// ---- the live site's own account (made by `npm run hosted-setup`) ----
// On revoke-stellar.vercel.app, visitors can make this account's agent pay the
// test merchants above, so they never touch TRY_ACCOUNT. Only these public
// values are in the code; the hosted keys are Vercel environment variables.
/** The account the live site pays from; "Try as demo" opens it there. */
export const LIVE_ACCOUNT = "CCCL47ONYOQENXLQNBY37XQGHQFUS4BSK4TSC6B27FNNK5F4B3O6SETO";
/** The ledger LIVE_ACCOUNT was deployed in. */
export const LIVE_START_LEDGER = 6451125;
/** LIVE_ACCOUNT's agent: 10 XLM a day, 2 per payment, 3 payments a minute, merchants A and B only. */
export const LIVE_AGENT = "GB52U3TVHVTWDVQK4TROLIGFZ2QN3KV7ZFN7A3OEXQPMVFGVTWLGN6Q3";
/** The facilitator that pays the fee for the live site's payments, so they are labelled x402. */
export const LIVE_FACILITATOR = "GA22ZKQMCMEAOGE5AY7OLWD7FP5BHTYBFI33DF6GMQAOSWEFGSL2RPEN";
/**
 * A hosted key from the environment (HOSTED_…), or null when it is not set.
 * A value that is not a secret key turns off only the feature that needs it,
 * not the whole site.
 */
export function hostedKey(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) return null;
  try {
    return Keypair.fromSecret(value);
  } catch {
    console.error(`${name} is not a Stellar secret key: the feature that needs it stays off`);
    return null;
  }
}
/** The live site's watcher: guardian of accounts created there (it can freeze, never spend). */
export const LIVE_WATCHER = "GADHTB5WX73XSQVF4IRCGDXPJOPWH7V4RNCAWWYI5YTOVKXK32BUDIRB";
/** Stellar Asset Contracts: native XLM, and Circle's testnet USDC. */
export const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";

/** The tokens the console can fund, grant and show: app/.env's token, XLM and USDC. */
export function knownTokens() {
  const list = [];
  const add = (contract, symbol) => { if (contract && !list.some((t) => t.contract === contract)) list.push({ contract, symbol }); };
  add(process.env.TOKEN_CONTRACT, process.env.TOKEN_SYMBOL || "XLM");
  add(XLM_SAC, "XLM");
  add(USDC_SAC, "USDC");
  return list;
}
export const symbolOf = (contract) => knownTokens().find((t) => t.contract === contract)?.symbol ?? "tokens";

/** Token amounts are in stroops (7 decimals). */
export const toUnits = (x) => BigInt(Math.round(Number(x) * 1e7));
export const fromUnits = (x) => (Number(x) / 1e7).toFixed(7).replace(/\.?0+$/, "");
