// Three paid APIs, each protected by the official @x402/express middleware.
// Settlement goes through the local facilitator in facilitator.mjs.
//
//   Merchant A  :4021  GET /weather   0.5 token   (on the agent's allowlist)
//   Merchant B  :4022  GET /news      1   token   (on the allowlist)
//               :4022  GET /report    3   token   (over the 2-token per-call cap)
//   Merchant C  :4023  GET /data      0.5 token   (NOT on the allowlist)
//
// Two routes are sold through Revoke escrow instead (see escrow.mjs): the
// money is locked until the agent accepts, disputes, or the window passes.
//
//   Merchant A  :4021  GET /escrow/weather  0.5 token   good data
//   Merchant B  :4022  GET /escrow/news     1   token   a "bad shop": sends two-day-old news
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { NETWORK, TOKEN_CONTRACT, key, toUnits } from "./config.mjs";
import { makeFacilitator } from "./facilitator.mjs";
import { escrowSeller, resumeClaims } from "./escrow.mjs";

// With FACILITATOR_URL set (for example http://127.0.0.1:4020 from
// `npm run facilitator`), x402 payments go to that standalone facilitator over
// HTTP, as any merchant's would. Otherwise one runs inside this process.
// Escrow routes always submit with FACILITATOR_SECRET from this process.
const facilitator = process.env.FACILITATOR_URL
  ? new HTTPFacilitatorClient({ url: process.env.FACILITATOR_URL })
  : makeFacilitator(key("facilitator"));
console.log(process.env.FACILITATOR_URL ? `x402 facilitator: ${process.env.FACILITATOR_URL}` : "x402 facilitator: in this process");
const token = TOKEN_CONTRACT();
// Judges these merchants accept for escrow disputes (public keys). The local
// demo accepts the judge that setup created; a real shop lists judges it trusts.
const judges = (process.env.ESCROW_JUDGES || (process.env.JUDGE_SECRET ? key("judge").publicKey() : ""))
  .split(",").map((s) => s.trim()).filter(Boolean);

function price(amount) {
  return { amount: toUnits(amount).toString(), asset: token };
}

function merchant(name, port, role, routes, escrowRoutes = []) {
  const payTo = key(role).publicKey();
  const config = {};
  for (const [path, amount, description] of routes) {
    config[`GET ${path}`] = {
      accepts: [{ scheme: "exact", network: NETWORK, payTo, price: price(amount), maxTimeoutSeconds: 120 }],
      description,
      mimeType: "application/json",
    };
  }
  const app = express();
  app.use(
    paymentMiddleware(
      config,
      new x402ResourceServer(facilitator).register(NETWORK, new ExactStellarScheme()),
    ),
  );
  for (const [path, , description] of routes) {
    app.get(path, (_req, res) =>
      res.json({ merchant: name, item: description, servedAt: new Date().toISOString() }),
    );
  }
  if (escrowRoutes.length && judges.length) {
    resumeClaims(payTo, key("facilitator"), (m) => console.log(`${name}: ${m}`)).catch(() => {});
  }
  for (const [path, amount, description, staleDays = 0] of escrowRoutes) {
    if (!judges.length) break; // escrow not set up in this .env
    app.get(
      path,
      escrowSeller({
        seller: key(role), facilitator: key("facilitator"), price: toUnits(amount), judges,
        log: (m) => console.log(`${name}: ${m}`),
      }),
      (_req, res) =>
        res.json({
          merchant: name, item: description,
          servedAt: new Date(Date.now() - staleDays * 86_400_000).toISOString(),
        }),
    );
  }
  app.listen(port, () => console.log(`${name} (${payTo.slice(0, 6)}…) on http://localhost:${port}`));
}

merchant("Merchant A", 4021, "merchant_a", [["/weather", 0.5, "Weather forecast"]], [
  ["/escrow/weather", 0.5, "Weather forecast (escrow)"],
]);
merchant("Merchant B", 4022, "merchant_b", [
  ["/news", 1, "News digest"],
  ["/report", 3, "Premium report"],
], [
  ["/escrow/news", 1, "News digest (escrow)", 2], // deliberately stale: the agent should dispute
]);
merchant("Merchant C", 4023, "merchant_c", [["/data", 0.5, "Data feed (not allow-listed)"]]);
