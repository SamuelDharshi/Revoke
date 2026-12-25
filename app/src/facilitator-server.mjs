// Revoke's x402 facilitator as its own HTTP service. Merchants point the
// official x402 middleware at it (HTTPFacilitatorClient) instead of running a
// facilitator inside their own process. It speaks the standard facilitator API:
//
//   GET  /supported   what it settles (exact scheme, stellar:testnet)
//   POST /verify      { x402Version, paymentPayload, paymentRequirements }
//   POST /settle      same body; submits the payment, paying the network fee
//
// It accepts payments from Revoke accounts (delegated auth, checked against the
// account's on-chain rules) as well as plain Stellar ones, and pays fees from
// FACILITATOR_SECRET.
//
//   npm run facilitator                                   → http://127.0.0.1:4020
//   FACILITATOR_URL=http://127.0.0.1:4020 npm run merchants
//
// It listens on 127.0.0.1 unless FACILITATOR_HOST says otherwise: anyone who
// can reach it can have it submit valid payments at its fee cost.
import express from "express";
import { NETWORK, key } from "./config.mjs";
import { makeFacilitator } from "./facilitator.mjs";

const PORT = Number(process.env.FACILITATOR_PORT || 4020);
const HOST = process.env.FACILITATOR_HOST || "127.0.0.1";
const feePayer = key("facilitator");
const facilitator = makeFacilitator(feePayer);
const jsonSafe = (v) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
const brief = (e) => String(e?.message || e).slice(0, 300);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "?");

/** The two objects every verify/settle call carries. */
function paymentOf(req) {
  const { paymentPayload, paymentRequirements } = req.body || {};
  if (!paymentPayload || typeof paymentPayload !== "object" || !paymentRequirements || typeof paymentRequirements !== "object") {
    const e = new Error("send JSON { x402Version, paymentPayload, paymentRequirements }");
    e.status = 400;
    throw e;
  }
  return [paymentPayload, paymentRequirements];
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));

app.get("/", (_req, res) => res.json({
  service: "Revoke x402 facilitator", network: NETWORK, feePayer: feePayer.publicKey(),
  endpoints: ["GET /supported", "POST /verify", "POST /settle"],
}));

app.get("/supported", async (_req, res) => {
  try {
    res.json(jsonSafe(await facilitator.getSupported()));
  } catch (e) {
    res.status(500).json({ error: brief(e) });
  }
});

app.post("/verify", async (req, res) => {
  let p;
  try {
    p = paymentOf(req);
  } catch (e) {
    return res.status(e.status || 400).json({ error: brief(e) });
  }
  try {
    res.json(jsonSafe(await facilitator.verify(...p)));
  } catch (e) {
    // The client reads a 200 with isValid: false as "not valid", with the reason.
    res.json({ isValid: false, invalidReason: "facilitator_error", invalidMessage: brief(e) });
  }
});

app.post("/settle", async (req, res) => {
  let p;
  try {
    p = paymentOf(req);
  } catch (e) {
    return res.status(e.status || 400).json({ error: brief(e) });
  }
  try {
    const r = jsonSafe(await facilitator.settle(...p));
    console.log(r.success
      ? `settled ${r.amount ?? p[1].amount} from ${short(r.payer)} to ${short(p[1].payTo)}: tx ${r.transaction}`
      : `not settled (${r.errorReason}${r.errorMessage ? `: ${r.errorMessage}` : ""})`);
    res.json(r);
  } catch (e) {
    console.log(`settle failed: ${brief(e)}`);
    res.json({ success: false, errorReason: "facilitator_error", errorMessage: brief(e), transaction: "", network: String(p[1].network || NETWORK) });
  }
});

// Malformed JSON and other request errors.
app.use((err, _req, res, _next) => res.status(err.status || 400).json({ error: brief(err) }));

app.listen(PORT, HOST, () => console.log(`Revoke facilitator on http://${HOST}:${PORT} (pays fees from ${short(feePayer.publicKey())})`));
