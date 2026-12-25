#!/usr/bin/env node
// Revoke as an MCP server, so an AI agent in Claude, Cursor or any MCP client can
// pay for APIs from a Revoke account. This server signs as the agent; the account's
// on-chain rules (daily budget, per-payment cap, allowed merchants, rate limit,
// expiry, freeze) decide every payment, so a confused or tricked model cannot spend
// past what the owner allowed.
//
// Settings (environment):
//   REVOKE_CONTRACT     the Revoke account (C…) that pays
//   AGENT_SECRET        the agent's secret key (S…): it signs, it never holds money
//   REVOKE_MAX_PAYMENT  optional: refuse any single payment above this many tokens (default 5)
//   ESCROW_RELAY        optional: where escrow accept/dispute is sent
//                       (default http://localhost:4000/api/escrow/settle, the local console)
//   RPC_URL             optional: Soroban RPC (default: public testnet)
// If the MCP client sets neither REVOKE_CONTRACT nor AGENT_SECRET, this repo's
// app/.env demo agent and account are used. Stellar testnet only.
import "./stdio-guard.mjs"; // first: stdout carries the protocol
import { fromClient } from "./mcp-env.mjs"; // before config.mjs fills gaps from app/.env
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { XLM_SAC, fromUnits, symbolOf, toUnits } from "./config.mjs";
import { view } from "./accounts.mjs";
import { payFor, payingFetch } from "./pay.mjs";
import { escrowFetch, getDeal } from "./escrow.mjs";

// ---------------------------------------------------------------- settings
// The client's two settings, or, when it sets neither, app/.env's demo pair.
const fromEnvFile = !fromClient.account && !fromClient.secret;
const account = fromEnvFile ? process.env.REVOKE_CONTRACT || "" : fromClient.account;
const secret = fromEnvFile ? process.env.AGENT_SECRET || "" : fromClient.secret;
const maxTokens = Number(process.env.REVOKE_MAX_PAYMENT ?? 5);
const problems = [];
if (!StrKey.isValidContract(account)) problems.push("set REVOKE_CONTRACT to your Revoke account's address (C…)");
if (!StrKey.isValidEd25519SecretSeed(secret)) problems.push("set AGENT_SECRET to the agent's secret key (S…)");
if (!(maxTokens > 0)) problems.push("REVOKE_MAX_PAYMENT must be a number above 0");
if (problems.length) {
  console.error(`revoke-mcp: ${problems.join("; ")}.`);
  process.exit(1);
}
const agent = Keypair.fromSecret(secret);
const agentId = agent.publicKey();
const maxAmount = toUnits(maxTokens);

// ---------------------------------------------------------------- helpers
const txUrl = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const iso = (s) => new Date(Number(s) * 1000).toISOString();
const MAX_BODY = 20_000;

/** One text result for the model: a line saying what happened, then the response body. */
function reply(line, body, isError = false) {
  let text = line;
  if (body !== undefined && body !== null && body !== "") {
    let b = typeof body === "string" ? body : JSON.stringify(body, null, 2);
    if (b.length > MAX_BODY) b = `${b.slice(0, MAX_BODY)}\n… (${b.length - MAX_BODY} more characters cut)`;
    text += `\n\n${typeof body === "string" ? "Response:" : "Details:"}\n${b}`;
  }
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

const entries = (m) => (m instanceof Map ? [...m] : Array.isArray(m) ? m : Object.entries(m || {}));

async function status() {
  const [frozen, grant, escrow] = await Promise.all([
    view(account, "frozen"),
    view(account, "get_grant", { agent: agentId }),
    view(account, "get_escrow").catch(() => null),
  ]);
  const out = { account, agent: agentId, network: "Stellar testnet", frozen: Boolean(frozen), allowance: null, escrow: null };
  if (grant) {
    const spent = BigInt(await view(account, "spent_today", { agent: agentId }));
    const budget = BigInt(grant.daily_budget);
    const symbol = symbolOf(grant.token);
    out.allowance = {
      symbol,
      token: grant.token,
      dailyBudget: fromUnits(budget),
      spentToday: fromUnits(spent),
      leftToday: fromUnits(budget > spent ? budget - spent : 0n),
      perPaymentCap: fromUnits(grant.per_call_cap),
      merchants: await Promise.all(entries(grant.merchants).map(async ([address, cap]) => ({
        address,
        dailyCap: fromUnits(cap),
        spentToday: fromUnits(await view(account, "spent_today_at", { agent: agentId, merchant: address })),
      }))),
      rateLimit: Number(grant.max_calls) > 0 ? `at most ${grant.max_calls} payments in any ${grant.window_secs}s` : "none",
      expires: iso(grant.expires_at),
      expired: Date.now() / 1000 >= Number(grant.expires_at),
      clientCeilingPerPayment: fromUnits(maxAmount),
    };
  }
  if (escrow) out.escrow = { contract: escrow.contract, judge: escrow.judge, secondsToComplain: Number(escrow.window_secs) };
  return out;
}

// Paying fetches are made with the token the allowance names, so a USDC
// allowance works without another setting.
let fetchers = null;
async function fetchersFor() {
  const grant = await view(account, "get_grant", { agent: agentId }).catch(() => null);
  const token = grant?.token || process.env.TOKEN_CONTRACT || XLM_SAC;
  if (fetchers?.token !== token) {
    fetchers = {
      token,
      once: payingFetch(agent, account, { token, maxAmount }), // the same URL is not paid twice in 10 minutes
      fresh: payingFetch(agent, account, { token, maxAmount, dedupeSecs: 0 }),
    };
  }
  return fetchers;
}

const guard = (fn) => async (args) => {
  try {
    return await fn(args ?? {});
  } catch (e) {
    return reply(`Error: ${String(e?.message || e).slice(0, 400)}`, null, true);
  }
};

// ---------------------------------------------------------------- server
const server = new McpServer(
  { name: "revoke", version: "0.1.0" },
  {
    instructions:
      "Pays for APIs from a Revoke smart account on Stellar testnet, within limits its owner set on chain. " +
      "Call revoke_status to see what this agent may still spend. revoke_pay pays x402 (HTTP 402) prices; " +
      "revoke_pay_escrow buys through escrow, checks the answer, then accepts or disputes. A refused payment costs nothing.",
  },
);

const url = z.string().url().describe("The full http(s) URL to fetch, for example https://api.example.com/weather");

server.registerTool("revoke_status", {
  title: "Revoke allowance",
  description: "Show this agent's Revoke allowance: what it may still spend today, the per-payment cap, the allowed merchants and their daily caps, the rate limit, the expiry, whether the owner froze the account, and the escrow settings. Read-only; costs nothing.",
  annotations: { readOnlyHint: true, openWorldHint: true },
}, guard(async () => {
  const s = await status();
  const line = !s.allowance
    ? `This agent (${agentId}) has no allowance on ${account}: every payment will be refused.`
    : s.frozen
      ? "The owner froze this account: every payment will be refused until they unfreeze it."
      : s.allowance.expired
        ? "This agent's allowance has expired: every payment will be refused."
        : `This agent may spend ${s.allowance.leftToday} more ${s.allowance.symbol} today, at most ${s.allowance.perPaymentCap} per payment, only at the listed merchants.`;
  return reply(line, s);
}));

server.registerTool("revoke_pay", {
  title: "Pay for a URL (x402)",
  description: "Fetch a URL that may charge through x402 (HTTP 402 Payment Required) and pay its price from the Revoke account. The account's on-chain rules decide: a payment over the cap, to a merchant not on the list, past the daily budget, while frozen or after the allowance expired is refused with the reason, and nothing is paid. The same URL is not paid for twice within 10 minutes unless fresh is true.",
  inputSchema: { url, fresh: z.boolean().optional().describe("Pay again even if this URL was bought in the last 10 minutes") },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, guard(async ({ url: u, fresh }) => {
  const f = await fetchersFor();
  const r = await payFor(u, fresh ? f.fresh : f.once);
  if (r.cached) return reply(`Already bought this URL at ${r.cached}; here is that answer again. Nothing was paid.`, r.body);
  if (r.ok) return reply(r.tx ? `Paid from Revoke account ${account}: ${txUrl(r.tx)}` : `No payment was needed (HTTP ${r.status}).`, r.body);
  return reply(`Not paid. ${r.error || `The server answered HTTP ${r.status}.`}`, r.body, true);
}));

server.registerTool("revoke_pay_escrow", {
  title: "Buy a URL through escrow",
  description: "Buy a URL through Revoke escrow, for merchants that offer it: the price is locked in the escrow contract, the answer is checked (a complete, fresh JSON response), then the deal is accepted (the merchant is paid) or disputed (the money stays locked until the judge decides). The account's on-chain rules apply as for revoke_pay.",
  inputSchema: { url },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, guard(async ({ url: u }) => {
  const r = await escrowFetch(u, { agent, account, maxAmount });
  if (!r.deal) {
    if (r.ok) return reply(`No payment was needed (HTTP ${r.status}).`, r.body);
    return reply(`Not bought. ${r.error || `The server answered HTTP ${r.status}.`}`, r.body, true);
  }
  const lines = [`Paid into escrow deal #${r.deal}: ${txUrl(r.payTx)}`];
  if (r.action === "accept" && r.settleTx) lines.push(`The answer checked out, so the deal was accepted and the merchant paid: ${txUrl(r.settleTx)}`);
  if (r.action === "dispute" && r.settleTx) lines.push(`The answer failed the check (${r.reason}), so the deal was disputed; the money stays locked until the judge decides: ${txUrl(r.settleTx)}`);
  if (r.error) lines.push(`Problem: ${r.error}`);
  return reply(lines.join("\n"), r.body, Boolean(r.error));
}));

server.registerTool("revoke_deal", {
  title: "Look up an escrow deal",
  description: "Look up a Revoke escrow deal by its number: amount, merchant, status (Held, Disputed, Released or Refunded) and the deadline to complain. Read-only; costs nothing.",
  inputSchema: { id: z.number().int().nonnegative().describe("The deal number, for example 7") },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, guard(async ({ id }) => {
  const d = await getDeal(id);
  if (!d) return reply(`There is no escrow deal #${id}.`, null, true);
  return reply(`Deal #${d.id}: ${d.status}, ${fromUnits(d.amount)} ${symbolOf(d.token)} to ${d.merchant}.`, {
    id: d.id, status: d.status, amount: fromUnits(d.amount), token: d.token, merchant: d.merchant,
    agent: d.agent, payer: d.payer, fromThisAccount: d.payer === account, judge: d.judge,
    opened: iso(d.openedAt), complainBefore: iso(d.releaseAt),
  });
}));

await server.connect(new StdioServerTransport());
console.error(`revoke-mcp ready: account ${account}, agent ${agentId}${fromEnvFile ? " (the demo pair from app/.env)" : ""}`);
