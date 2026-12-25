// A scripted "agent" that buys data from the merchants, showing what Revoke
// allows and what it blocks. Run `npm run merchants` (and, for the escrow
// steps, `npm run explorer`) first.
import { payFor, payingFetch } from "./pay.mjs";
import { escrowFetch } from "./escrow.mjs";

const link = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;

const steps = [
  ["Buy weather from Merchant A (allowed)", "http://localhost:4021/weather"],
  ["Ask for the same weather again (duplicate guard: no second payment)", "http://localhost:4021/weather"],
  ["Buy news from Merchant B (allowed)", "http://localhost:4022/news"],
  ["Buy a 3-token report (over per-call cap)", "http://localhost:4022/report"],
  ["Buy data from Merchant C (not allow-listed)", "http://localhost:4023/data"],
];

const f = payingFetch();
for (const [label, url] of steps) {
  process.stdout.write(`\n▶ ${label}\n  ${url}\n`);
  const r = await payFor(url, f);
  if (r.cached) {
    console.log(`  ♻️  reused the answer bought at ${r.cached}; nothing paid`);
  } else if (r.ok) {
    console.log(`  ✅ paid — tx ${r.tx}`);
    console.log(`     ${link(r.tx)}`);
  } else {
    console.log(`  ⛔ blocked (status ${r.status}) ${r.error || JSON.stringify(r.body)?.slice(0, 200) || ""}`);
  }
}

// This owner allows at most 3 payments a minute, and the watcher freezes the
// account on 3 payments within a minute. Pause so the escrow purchases below
// are not refused (or frozen) for that reason.
const PAUSE_S = Number(process.env.AGENT_PAUSE_S ?? 65);
if (PAUSE_S > 0) {
  console.log(`\n⏳ Waiting ${PAUSE_S}s: the owner allows at most 3 payments a minute, and 3 in a minute would trip the burst watcher.`);
  await new Promise((r) => setTimeout(r, PAUSE_S * 1000));
}

// Escrow: the money is locked until the agent has checked what it bought.
const escrowSteps = [
  ["Buy weather through escrow from Merchant A (good data → accept)", "http://localhost:4021/escrow/weather"],
  ["Buy news through escrow from Merchant B (this shop sends stale news → dispute)", "http://localhost:4022/escrow/news"],
];
for (const [label, url] of escrowSteps) {
  process.stdout.write(`\n▶ ${label}\n  ${url}\n`);
  const r = await escrowFetch(url);
  if (!r.deal) {
    console.log(`  ⛔ not bought: ${r.error}`);
    continue;
  }
  console.log(`  🔒 paid into escrow — deal #${r.deal}, tx ${r.payTx}`);
  console.log(`     ${link(r.payTx)}`);
  if (r.error) {
    console.log(`  ⚠️  ${r.action || "settle"} failed: ${r.error} (the merchant can claim after the deadline; the owner can still dispute)`);
  } else if (r.action === "accept") {
    console.log(`  ✅ data checked out → accepted, merchant paid — tx ${r.settleTx}`);
    console.log(`     ${link(r.settleTx)}`);
  } else {
    console.log(`  ❌ ${r.reason} → disputed, money stays locked for the judge — tx ${r.settleTx}`);
    console.log(`     ${link(r.settleTx)}`);
    console.log(`     The judge decides with: stellar revoke judge ${r.deal} refund   (or: pay)`);
  }
}
