#!/usr/bin/env node
// Stellar CLI plugin: `stellar revoke <command>`.
// The Stellar CLI runs any `stellar-<name>` program on PATH as `stellar <name>`.
// Install with `npm link` from app/.
import { payFor, payingFetch } from "../src/pay.mjs";
import { escrowFetch, getDeal, sendEscrow } from "../src/escrow.mjs";
import { buildGrant, fund, send, view, withdraw } from "../src/revokeClient.mjs";
import { contract } from "@stellar/stellar-sdk";
import { PASSPHRASE, REVOKE_CONTRACT, RPC_URL, XLM_SAC, key, fromUnits, symbolOf } from "../src/config.mjs";

const HELP = `stellar revoke — agent spending you can take back

Usage:
  stellar revoke status                      Grant, today's spend and freeze state
  stellar revoke pay <url>                   Agent checkout: pay an x402 endpoint from the Revoke account
  stellar revoke pay --escrow <url>          Agent: buy through escrow, check the data, then accept or dispute
  stellar revoke grant --budget <n> --per-call <n> --merchant <G…:cap> [--merchant …]
                       [--days <n>] [--max-calls <n> --window <secs>] [--agent <G…>]
                                             Owner: give an agent a new allowance (amounts in tokens)
  stellar revoke revoke                      Owner: remove the agent's allowance now
  stellar revoke fund <amount>               Owner: move tokens from the owner key into the account
  stellar revoke withdraw <amount> [--to G…] Owner: take tokens out of the account (default: to the owner)
  stellar revoke guardian <G…>               Owner: set the key that may freeze (but never spend)
  stellar revoke freeze                      Owner: stop all agent spending
  stellar revoke unfreeze                    Owner: lift a freeze

Escrow:
  stellar revoke deals                       This account's escrow deals and their state
  stellar revoke accept <id>                 Owner: pay the merchant now
  stellar revoke dispute <id>                Owner: lock the deal for the judge (before its deadline)
  stellar revoke claim <id>                  Anyone: release an undisputed deal to the merchant after its deadline
  stellar revoke judge <id> refund|pay       Judge (JUDGE_SECRET): decide a disputed deal

Reads keys and contract IDs from app/.env.`;

const [cmd, ...rest] = process.argv.slice(2);

function opts(args) {
  const o = { merchant: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = args[++i];
    if (k === "merchant") o.merchant.push(v);
    else o[k] = v;
  }
  return o;
}

const agent = () => key("agent").publicKey();

/** The token an allowance names, else app/.env's token, else XLM (as the MCP server picks it). */
const tokenOf = (grant) => grant?.token || process.env.TOKEN_CONTRACT || XLM_SAC;

/** Balance of one token held by the Revoke account. */
async function balance(token) {
  const c = await contract.Client.from({ contractId: token, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, publicKey: agent() });
  return (await c.balance({ id: REVOKE_CONTRACT() })).result;
}
const link = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;

async function main() {
  switch (cmd) {
    case "status": {
      const a = agent();
      const [grant, frozen, spent] = await Promise.all([
        view("get_grant", { agent: a }),
        view("frozen"),
        view("spent_today", { agent: a }),
      ]);
      const token = tokenOf(grant);
      const sym = symbolOf(token);
      console.log(`account   ${REVOKE_CONTRACT()}`);
      console.log(`agent     ${a}`);
      console.log(`state     ${frozen ? "FROZEN" : "active"}`);
      console.log(`balance   ${fromUnits(await balance(token))} ${sym}`);
      if (!grant) return console.log("grant     none (revoked or never granted)");
      if (grant.max_calls) console.log(`rate      at most ${grant.max_calls} payments per ${grant.window_secs}s`);
      console.log(`spent     ${fromUnits(spent)} of ${fromUnits(grant.daily_budget)} ${sym} today (per-call cap ${fromUnits(grant.per_call_cap)})`);
      console.log(`expires   ${new Date(Number(grant.expires_at) * 1000).toISOString()}`);
      for (const [m, cap] of grant.merchants) console.log(`merchant  ${m}  cap ${fromUnits(cap)}/day`);
      return;
    }
    case "pay": {
      if (rest[0] === "--escrow") {
        const url = rest[1];
        if (!url) throw new Error("usage: stellar revoke pay --escrow <url>");
        const r = await escrowFetch(url);
        if (r.body) console.log(typeof r.body === "string" ? r.body : JSON.stringify(r.body, null, 2));
        if (r.payTx) console.error(`paid into escrow: deal #${r.deal} ${link(r.payTx)}`);
        if (r.action === "accept" && r.settleTx) console.error(`checked, accepted: ${link(r.settleTx)}`);
        if (r.action === "dispute" && r.settleTx) console.error(`disputed (${r.reason}): ${link(r.settleTx)}`);
        if (r.error) {
          console.error(`error: ${r.error}`);
          process.exitCode = 1;
        }
        return;
      }
      const url = rest[0];
      if (!url) throw new Error("usage: stellar revoke pay <url>");
      // Pay in the token the allowance names, so a USDC allowance needs no other setting.
      const grant = await view("get_grant", { agent: agent() }).catch(() => null);
      const r = await payFor(url, payingFetch(undefined, undefined, { token: tokenOf(grant) }));
      if (!r.ok) {
        console.error(`blocked (status ${r.status}): ${r.error || JSON.stringify(r.body)}`);
        process.exitCode = 1;
        return;
      }
      console.log(typeof r.body === "string" ? r.body : JSON.stringify(r.body, null, 2));
      console.error(`paid: ${link(r.tx)}`);
      return;
    }
    case "grant": {
      const o = opts(rest);
      if (!o.budget || !o["per-call"] || o.merchant.length === 0) throw new Error("grant needs --budget, --per-call and at least one --merchant G…:cap");
      const h = await send("owner", "grant", {
        agent: o.agent || agent(),
        grant: buildGrant({
          budget: o.budget, perCall: o["per-call"], merchants: o.merchant,
          days: o.days, maxCalls: o["max-calls"], window: o.window,
        }),
      });
      return console.log(`granted: ${link(h)}`);
    }
    case "revoke":
      return console.log(`revoked: ${link(await send("owner", "revoke", { agent: opts(rest).agent || agent() }))}`);
    case "fund":
      if (!(Number(rest[0]) > 0)) throw new Error("usage: stellar revoke fund <amount>");
      return console.log(`funded: ${link(await fund(rest[0]))}`);
    case "withdraw": {
      if (!(Number(rest[0]) > 0)) throw new Error("usage: stellar revoke withdraw <amount> [--to G…]");
      const to = opts(rest.slice(1)).to || key("owner").publicKey();
      return console.log(`withdrawn: ${link(await withdraw(to, rest[0]))}`);
    }
    case "guardian":
      if (!rest[0]) throw new Error("usage: stellar revoke guardian <G…>");
      return console.log(`guardian set: ${link(await send("owner", "set_guardian", { guardian: rest[0] }))}`);
    case "freeze":
      return console.log(`frozen: ${link(await send("owner", "freeze", { by: key("owner").publicKey() }))}`);
    case "unfreeze":
      return console.log(`unfrozen: ${link(await send("owner", "unfreeze"))}`);
    case "deals": {
      const cfg = await view("get_escrow");
      if (!cfg) return console.log("escrow is not set up for this account");
      console.log(`escrow  ${cfg.contract}  judge ${cfg.judge}  ${cfg.window_secs}s to complain`);
      let n = 0;
      for (let id = 1; id <= 1000; id++) {
        const d = await getDeal(id);
        if (!d) break;
        if (d.payer !== REVOKE_CONTRACT()) continue;
        n++;
        const due = d.status === "Held" ? `  deadline ${new Date(d.releaseAt * 1000).toISOString()}` : "";
        console.log(`#${id}  ${d.status.padEnd(8)}  ${fromUnits(d.amount)} ${symbolOf(d.token)} to ${d.merchant}${due}`);
      }
      if (!n) console.log("no deals yet");
      return;
    }
    case "accept":
    case "dispute": {
      if (!/^\d+$/.test(rest[0] || "")) throw new Error(`usage: stellar revoke ${cmd} <id>`);
      const h = await send("owner", `escrow_${cmd}`, { id: BigInt(rest[0]) });
      return console.log(`${cmd === "accept" ? "accepted" : "disputed"}: ${link(h)}`);
    }
    case "claim":
      if (!/^\d+$/.test(rest[0] || "")) throw new Error("usage: stellar revoke claim <id>");
      return console.log(`claimed: ${link(await sendEscrow(key("owner"), "claim", { id: BigInt(rest[0]) }))}`);
    case "judge": {
      const [id, verdict] = rest;
      if (!/^\d+$/.test(id || "") || !["refund", "pay"].includes(verdict)) throw new Error("usage: stellar revoke judge <id> refund|pay");
      const h = await sendEscrow(key("judge"), "resolve", { id: BigInt(id), refund: verdict === "refund" });
      return console.log(`${verdict === "refund" ? "refunded to the account" : "paid to the merchant"}: ${link(h)}`);
    }
    default:
      console.log(HELP);
  }
}

main().catch((e) => {
  console.error(String(e?.message || e).slice(0, 500));
  process.exitCode = 1;
});
