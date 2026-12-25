// Simulates a runaway agent: several quick payments in a row. Every payment is
// within policy, so the contract allows each one, but the explorer's watcher
// sees the burst and freezes the account with the guardian key. Each request
// has a different query string, as a looping agent's would, so the agent's
// duplicate guard (pay.mjs) does not hide the loop.
// Run `npm run merchants` and `npm run explorer` first.
import { payFor, payingFetch } from "./pay.mjs";

const n = Number(process.argv[2] || 4);
const f = payingFetch();
for (let i = 1; i <= n; i++) {
  const r = await payFor(`http://localhost:4021/weather?city=chennai&try=${i}`, f);
  console.log(`${i}/${n}`, r.ok ? `✅ paid ${r.tx}` : `⛔ blocked: ${r.error || JSON.stringify(r.body)}`.slice(0, 220));
}
