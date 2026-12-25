// What an agent checks before it accepts an escrow purchase. Pure functions,
// no network: the same input always gives the same verdict, so a dispute can
// be explained and repeated.
//
// These catch data that is missing, broken or out of date. They cannot tell
// whether a well-formed answer is true; that is what the judge is for.

/**
 * @param {{status:number, contentType?:string, text:string}} res  the merchant's answer
 * @param {{required?: string[], timestampField?: string, maxAgeSecs?: number, now?: number}} opts
 * @returns {string|null} why the purchase should be disputed, or null if it looks right
 */
export function checkPurchase(res, opts = {}) {
  const { required = [], timestampField = "servedAt", maxAgeSecs = 300, now = Date.now() } = opts;
  if (res.status !== 200) return `the merchant answered HTTP ${res.status} instead of the data`;
  const text = String(res.text ?? "").trim();
  if (!text) return "the merchant sent an empty answer";
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return "the answer is not valid JSON";
  }
  if (body === null || typeof body !== "object" || Object.keys(body).length === 0) {
    return "the answer has no data in it";
  }
  const missing = required.filter((f) => body[f] === undefined || body[f] === null || body[f] === "");
  if (missing.length) return `the answer is missing ${missing.join(", ")}`;
  if (timestampField && body[timestampField] !== undefined) {
    const t = Date.parse(body[timestampField]);
    if (Number.isNaN(t)) return `${timestampField} is not a date`;
    const age = (now - t) / 1000;
    if (age > maxAgeSecs) return `the data is out of date (${formatAge(age)} old, at most ${formatAge(maxAgeSecs)} allowed)`;
    if (age < -60) return `${timestampField} is in the future`;
  }
  return null;
}

function formatAge(secs) {
  if (secs >= 86400) return `${Math.round(secs / 86400)} days`;
  if (secs >= 3600) return `${Math.round(secs / 3600)} hours`;
  if (secs >= 60) return `${Math.round(secs / 60)} minutes`;
  return `${Math.round(secs)} seconds`;
}

/**
 * What a merchant checks before it serves an escrow purchase.
 * @param {null|{merchant, token, amount: bigint, judge, memo, status, openedAt, releaseAt}} deal  read from the escrow contract
 * @param {{payTo, token, price: bigint, judges: string[], memo, maxWindowSecs}} want
 * @returns {string|null} why the deal is not acceptable, or null
 */
export function dealProblem(deal, want) {
  if (!deal) return "no escrow deal was opened for this request";
  if (deal.merchant !== want.payTo) return "the deal pays someone else";
  if (deal.token !== want.token) return "the deal is in another token";
  if (BigInt(deal.amount) !== BigInt(want.price)) return `the deal is for ${deal.amount}, the price is ${want.price}`;
  if (deal.memo !== want.memo) return "the deal is for another request";
  if (!want.judges.includes(deal.judge)) return "the deal names a judge this merchant does not accept";
  if (deal.status !== "Held") return `the deal is ${deal.status}, not Held`;
  if (deal.releaseAt - deal.openedAt > want.maxWindowSecs) return "the deal's complaint window is longer than this merchant allows";
  return null;
}
