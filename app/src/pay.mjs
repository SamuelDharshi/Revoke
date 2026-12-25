// fetch() that pays x402 challenges from the Revoke account, signing as the agent.
import { x402Client, wrapFetchWithPayment, decodePaymentResponseHeader } from "@x402/fetch";
import { RevokeExactStellarScheme } from "./clientScheme.mjs";
import { NETWORK, REVOKE_CONTRACT, RPC_URL, XLM_SAC, key } from "./config.mjs";
import { revokeSigner } from "./revokeSigner.mjs";

/**
 * Duplicate guard: a GET for a URL this agent already paid for in the last
 * `secs` seconds gets the earlier answer back, with no new payment. Copies of
 * a GET still in flight wait for it rather than paying again. Kept in memory,
 * so it covers one running agent (not separate CLI runs).
 */
export function dedupe(f, secs = 600) {
  const paid = new Map(); // url -> { at, status, headers, body }
  const inFlight = new Map(); // url -> the first copy's request
  const replay = (hit) => new Response(hit.body, { status: hit.status, headers: { ...hit.headers, "x-revoke-cached": new Date(hit.at).toISOString() } });
  const guarded = async (url, init) => {
    const k = String(url);
    const get = !init?.method || init.method.toUpperCase() === "GET";
    if (!(secs > 0 && get)) return f(url, init);
    const hit = paid.get(k);
    if (hit && Date.now() - hit.at < secs * 1000) return replay(hit);
    if (inFlight.has(k)) {
      await inFlight.get(k).catch(() => {});
      return guarded(url, init); // answered from memory if the first copy paid, else tried on its own
    }
    const request = (async () => {
      const now = Date.now();
      const res = await f(url, init);
      const wasPaid = res.headers.get("payment-response") || res.headers.get("x-payment-response");
      if (res.ok && wasPaid) {
        paid.set(k, { at: now, status: res.status, headers: Object.fromEntries(res.headers), body: await res.clone().arrayBuffer() });
      }
      return res;
    })();
    inFlight.set(k, request);
    try {
      return await request;
    } finally {
      inFlight.delete(k);
    }
  };
  return guarded;
}

/**
 * @param agent    the agent's keypair (it signs; it never holds the funds)
 * @param account  the Revoke account (C…) that pays
 * @param token    the token the agent may spend: app/.env's token, else XLM
 * @param maxAmount client-side ceiling for one payment, in stroops (default 5 tokens)
 */
export function payingFetch(agent = key("agent"), account = REVOKE_CONTRACT(), { dedupeSecs = 600, token = process.env.TOKEN_CONTRACT || XLM_SAC, maxAmount = 50_000_000n } = {}) {
  const client = new x402Client()
    .register(NETWORK, new RevokeExactStellarScheme(revokeSigner(agent, account), { url: RPC_URL }))
    // Client-side guard on top of the on-chain policy: only the granted token,
    // and never more than maxAmount (5 tokens by default) in one payment.
    .setSpendControls({
      allowedAssets: [{ network: NETWORK, asset: token, maxAmountPerPayment: String(maxAmount) }],
    });
  return dedupe(wrapFetchWithPayment(fetch, client), dedupeSecs);
}

/** Pay for one URL. Returns { ok, status, body, tx, cached } and never throws. */
export async function payFor(url, f = payingFetch()) {
  try {
    const res = await f(url);
    const cached = res.headers.get("x-revoke-cached");
    if (cached) return { ok: true, status: res.status, body: await res.json().catch(() => null), tx: null, cached };
    const header = res.headers.get("payment-response") || res.headers.get("x-payment-response");
    const settle = header ? decodePaymentResponseHeader(header) : null;
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    let error;
    if (!res.ok) {
      // A failed settlement reports its reason in PAYMENT-RESPONSE; a rejected
      // payment reports it in PAYMENT-REQUIRED (base64 JSON).
      error = settle?.errorReason;
      const pr = res.headers.get("payment-required");
      if (!error && pr) try { error = JSON.parse(Buffer.from(pr, "base64").toString()).error; } catch {}
    }
    return { ok: res.ok, status: res.status, body, tx: settle?.transaction || null, error };
  } catch (e) {
    const msg = String(e?.message || e).replace(/^Failed to create payment payload: /, "");
    return { ok: false, status: 0, body: null, error: msg.slice(0, 400) };
  }
}
