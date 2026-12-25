// Turns "the contract said no" into the rule that said no.
//
// When Revoke's __check_auth rejects a payment, the network only reports a
// generic auth failure. This reads the same on-chain state the contract
// checks (grant, freeze flag, today's totals) and names the rule that fails,
// in the order the contract checks them.
import { view } from "./revokeClient.mjs";
import { fromUnits } from "./config.mjs";

/**
 * @param {string} agent   the agent's G… address
 * @param {string} [token] asset contract being paid (omit to skip the token check)
 * @param {string} to      merchant address
 * @param {bigint|string} amount  in stroops
 * @param {Function} read  reads a contract view (injectable for tests)
 * @returns {Promise<string>} a short reason
 */
export async function explainRejection(agent, token, to, amount, read = view) {
  try {
    amount = BigInt(amount);
    if (await read("frozen")) return "the account is frozen";
    const g = await read("get_grant", { agent });
    if (!g) return "this agent has no allowance (never granted, or revoked)";
    if (Date.now() / 1000 >= Number(g.expires_at)) return "the agent's allowance has expired";
    if (token && g.token !== token) return "this token is not the one the agent may spend";
    const merchants = g.merchants instanceof Map ? g.merchants : new Map(g.merchants);
    if (!merchants.has(to)) return "this merchant is not on the agent's allowed list";
    if (amount > BigInt(g.per_call_cap)) return `${fromUnits(amount)} is over the ${fromUnits(g.per_call_cap)} per-payment cap`;
    const spent = BigInt(await read("spent_today", { agent }));
    if (spent + amount > BigInt(g.daily_budget)) {
      return `the daily budget would be exceeded (${fromUnits(spent)} of ${fromUnits(g.daily_budget)} already spent)`;
    }
    const atMerchant = BigInt(await read("spent_today_at", { agent, merchant: to }));
    if (atMerchant + amount > BigInt(merchants.get(to))) {
      return `this merchant's daily cap would be exceeded (${fromUnits(atMerchant)} of ${fromUnits(merchants.get(to))})`;
    }
    if (Number(g.max_calls) > 0) return `rate limit: at most ${g.max_calls} payments in any ${g.window_secs}s`;
    return "the account's policy rejected it";
  } catch {
    return "the account's policy rejected it";
  }
}
