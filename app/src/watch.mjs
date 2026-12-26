// The scheduled watcher's two halves, apart from the HTTP server so they can
// be tested on their own. Hosted, nothing runs between requests, so
// .github/workflows/watch.yml calls GET /api/watch every few minutes
// (explorer.mjs): it reads recent spending from every account on testnet with
// recentSpends(), and findBursts() picks out the agents that paid too often.
import { scValToNative, xdr } from "@stellar/stellar-sdk";

const SPEND = xdr.ScVal.scvSymbol("spend").toXDR("base64");

/**
 * Every "spend" event on the network since `startLedger`, from any contract
 * (the caller checks which ones run Revoke's code): [{ account, agent, at, tx }],
 * with `at` in seconds.
 */
export async function recentSpends(server, startLedger, { pages = 10, limit = 200 } = {}) {
  const filters = [{ type: "contract", topics: [[SPEND, "*", "*"]] }];
  const out = [];
  let req = { startLedger, filters, limit };
  for (let page = 0; page < pages; page++) {
    const res = await server.getEvents(req);
    for (const e of res.events || []) {
      const account = typeof e.contractId === "string" ? e.contractId : e.contractId?.contractId?.();
      let agent = null;
      try { agent = scValToNative(e.topic[1]); } catch { /* not an address: not Revoke's spend event */ }
      if (account && typeof agent === "string") out.push({ account, agent, at: Date.parse(e.ledgerClosedAt) / 1000, tx: e.txHash });
    }
    if ((res.events || []).length < limit || !res.cursor) break;
    req = { cursor: res.cursor, filters, limit };
  }
  return out;
}

/**
 * Agents that made `count` or more payments within `windowS` seconds, where
 * the last of them is at most `maxAgeS` old at `now` (seconds). One entry per
 * account and agent, for its latest burst: [{ account, agent, count, lastAt }].
 */
export function findBursts(spends, { now, count = 3, windowS = 60, maxAgeS = 1800 }) {
  const byAgent = new Map();
  for (const s of spends) {
    const k = `${s.account}|${s.agent}`;
    if (!byAgent.has(k)) byAgent.set(k, []);
    byAgent.get(k).push(s.at);
  }
  const bursts = [];
  for (const [k, times] of byAgent) {
    times.sort((a, b) => a - b);
    let found = null;
    for (let last = 0, first = 0; last < times.length; last++) {
      while (times[last] - times[first] > windowS) first++;
      const n = last - first + 1;
      if (n >= count && now - times[last] <= maxAgeS) found = { count: n, lastAt: times[last] };
    }
    if (found) {
      const [account, agent] = k.split("|");
      bursts.push({ account, agent, ...found });
    }
  }
  return bursts;
}
