// The live site's test shop, and the agent that buys from it.
//
// Three test merchants sell over standard x402, settled by a facilitator that
// runs in this process. Two of them sell real data from public APIs that need
// no key:
//
//   GET /shop/a/weather?city=…  0.1 XLM  Merchant A  current weather (Open-Meteo)
//   GET /shop/b/headline        0.2 XLM  Merchant B  the top story on Hacker News now
//   GET /shop/b/report          3 XLM    Merchant B  over the agent's 2 XLM per-payment cap
//   GET /shop/c/data            0.1 XLM  Merchant C  not on the agent's allowed list
//
// livePay() makes LIVE_ACCOUNT's agent buy one of them with the same x402
// client the CLI uses, so a visitor can watch the contract approve a payment,
// or refuse it and say why.
//
// Off unless HOSTED_FACILITATOR_SECRET (the shop) is set, and live payments
// also need HOSTED_AGENT_SECRET. Neither key can move money past the on-chain
// allowance: the facilitator only pays network fees, and the contract holds
// the agent to 10 XLM a day, 2 per payment and 3 payments a minute, at
// merchants A and B only.
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { getEstimatedLedgerCloseTimeSeconds } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { authorizeEntry, buildWithDelegatesEntry, xdr } from "@stellar/stellar-sdk";
import { checkPayEntry, prepareDelegated } from "./accounts.mjs";
import { RevokeExactStellarScheme } from "./clientScheme.mjs";
import { LIVE_ACCOUNT, LIVE_AGENT, NETWORK, PASSPHRASE, RPC_URL, TRY_MERCHANTS, XLM_SAC, hostedKey, server, toUnits } from "./config.mjs";
import { makeFacilitator } from "./facilitator.mjs";
import { payFor, payingFetch } from "./pay.mjs";

const [A, B, C] = Object.keys(TRY_MERCHANTS);

/** Cities the weather item knows: [name, latitude, longitude]. */
export const CITIES = {
  chennai: ["Chennai", 13.08, 80.27],
  london: ["London", 51.51, -0.13],
  "new-york": ["New York", 40.71, -74.01],
  tokyo: ["Tokyo", 35.68, 139.69],
  lagos: ["Lagos", 6.52, 3.38],
  "sao-paulo": ["São Paulo", -23.55, -46.63],
};

/** What the shop sells. `expect` is why the contract should refuse it, shown before the click. */
export const ITEMS = [
  { id: "weather", path: "/shop/a/weather", merchant: "Merchant A", payTo: A, price: "0.1", name: "Current weather", source: "Open-Meteo" },
  { id: "headline", path: "/shop/b/headline", merchant: "Merchant B", payTo: B, price: "0.2", name: "Top Hacker News story", source: "Hacker News" },
  { id: "report", path: "/shop/b/report", merchant: "Merchant B", payTo: B, price: "3", name: "Premium report", expect: "over the agent's 2 XLM per-payment cap" },
  { id: "data", path: "/shop/c/data", merchant: "Merchant C", payTo: C, price: "0.1", name: "Data feed", expect: "Merchant C is not on the agent's allowed list" },
];

/** The shop's items as the pages show them (no internal fields). */
export const catalog = () => ITEMS.map(({ id, merchant, price, name, source, expect }) => ({ id, merchant, price, name, source, expect }));

const facilitatorKp = hostedKey("HOSTED_FACILITATOR_SECRET");
const agentKp = hostedKey("HOSTED_AGENT_SECRET");

/** The shop runs when the live site's facilitator key is set. */
export const shopOn = Boolean(facilitatorKp);
/** Its public key, so the console labels the shop's payments x402. */
export const shopFacilitator = facilitatorKp?.publicKey() ?? null;
/** Live payments also need LIVE_ACCOUNT's agent key (and only that one). */
export const liveOn = shopOn && agentKp?.publicKey() === LIVE_AGENT;
if (agentKp && !liveOn) console.error(`HOSTED_AGENT_SECRET is not LIVE_ACCOUNT's agent (${LIVE_AGENT.slice(0, 6)}…): live payments stay off`);

// WMO weather codes, as Open-Meteo reports them.
const WMO = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "rain showers", 81: "rain showers",
  82: "violent rain showers", 85: "snow showers", 86: "snow showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with hail",
};

const getJSON = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

/** Merchant A: the weather now in one of CITIES, from Open-Meteo. */
export async function weather(cityKey, get = getJSON) {
  const [city, lat, lon] = CITIES[cityKey] || CITIES.chennai;
  const base = { merchant: "Merchant A", item: "Current weather", city, source: "Open-Meteo (open-meteo.com)", servedAt: new Date().toISOString() };
  try {
    const c = (await get(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code`)).current;
    return { ...base, temperatureC: c.temperature_2m, humidityPct: c.relative_humidity_2m, windKmh: c.wind_speed_10m, conditions: WMO[c.weather_code] ?? `weather code ${c.weather_code}`, observedAt: c.time };
  } catch (e) {
    return { ...base, note: `Open-Meteo did not answer (${String(e?.message || e).slice(0, 80)}), so there is no reading this time.` };
  }
}

/** Merchant B: the story at the top of Hacker News now. */
export async function headline(get = getJSON) {
  const base = { merchant: "Merchant B", item: "Top Hacker News story", source: "Hacker News API (github.com/HackerNews/API)", servedAt: new Date().toISOString() };
  try {
    const [id] = await get("https://hacker-news.firebaseio.com/v0/topstories.json");
    const s = await get(`https://hacker-news.firebaseio.com/v0/item/${Number(id)}.json`);
    return { ...base, title: String(s.title || ""), url: s.url || `https://news.ycombinator.com/item?id=${Number(s.id)}`, points: s.score ?? 0, comments: s.descendants ?? 0 };
  } catch (e) {
    return { ...base, note: `Hacker News did not answer (${String(e?.message || e).slice(0, 80)}), so there is no story this time.` };
  }
}

/** How long an x402 payment signature may live, in seconds. */
const PAY_WINDOW = 120;

/** The x402 routes for every item. */
export function shopRoutes() {
  const routes = {};
  for (const it of ITEMS) {
    routes[`GET ${it.path}`] = {
      accepts: [{ scheme: "exact", network: NETWORK, payTo: it.payTo, price: { amount: toUnits(it.price).toString(), asset: XLM_SAC }, maxTimeoutSeconds: PAY_WINDOW }],
      description: `${it.name} from ${it.merchant}`,
      mimeType: "application/json",
    };
  }
  return routes;
}

/** Adds the shop to an Express app (nothing, when the shop is off). */
export function mountShop(app) {
  if (!shopOn) return;
  app.get("/shop", (_req, res) => res.json({ network: "stellar:testnet", asset: XLM_SAC, items: catalog().map((it) => ({ ...it, path: ITEMS.find((x) => x.id === it.id).path })) }));
  app.use(paymentMiddleware(shopRoutes(), new x402ResourceServer(makeFacilitator(facilitatorKp)).register(NETWORK, new ExactStellarScheme())));
  app.get("/shop/a/weather", async (req, res) => res.json(await weather(String(req.query.city || ""))));
  app.get("/shop/b/headline", async (_req, res) => res.json(await headline()));
  // Never served to LIVE_ACCOUNT's agent (the contract refuses the payment); any other payer gets this.
  app.get("/shop/b/report", (_req, res) => res.json({ merchant: "Merchant B", item: "Premium report", text: "A test item priced at 3 XLM, to show a per-payment cap at work.", servedAt: new Date().toISOString() }));
  app.get("/shop/c/data", (_req, res) => res.json({ merchant: "Merchant C", item: "Data feed", text: "A test item from a merchant the live account's agent is not allowed to pay.", servedAt: new Date().toISOString() }));
}

const itemOf = (id) => {
  const it = ITEMS.find((x) => x.id === id);
  if (!it) throw new Error("unknown item");
  return it;
};
const itemUrl = (it, origin, city) => {
  const url = new URL(it.path, origin);
  if (it.id === "weather" && CITIES[city]) url.searchParams.set("city", city);
  return url;
};
const ledgersFor = async (secs) => Math.ceil(secs / (await getEstimatedLedgerCloseTimeSeconds(NETWORK, { url: RPC_URL })));

// Buying as your own agent. The page keeps the agent's key and signs only
// the account's authorization; this server builds the payment, checks what
// the page signed, and pays the shop over x402. The key never leaves the page.

/** Step 1: the authorization `agent` signs for `account` to buy item `id`. */
export async function prepareAgentPay(account, agent, id) {
  if (!shopOn) throw new Error("this console has no test shop");
  const it = itemOf(id);
  return prepareDelegated(account, it.payTo, agent, XLM_SAC, it.price, { ledgers: await ledgersFor(PAY_WINDOW), what: "this payment" });
}

/**
 * Step 2: check the entry the page signed, then pay for the item over x402
 * with it. Returns what livePay returns, and never throws for a refused payment.
 */
export async function agentPay({ account, agent, id, city, entry: entryXdr, expiration, signature: sig, origin }) {
  if (!shopOn) throw new Error("this console has no test shop");
  const it = itemOf(id);
  const item = catalog().find((x) => x.id === id);
  let entry;
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXDR(String(entryXdr || ""), "base64");
  } catch {
    throw new Error("the authorization entry is not valid");
  }
  checkPayEntry(entry, { account, payTo: it.payTo, token: XLM_SAC, amount: toUnits(it.price) });
  const until = Number(expiration);
  const latest = (await server.getLatestLedger()).sequence;
  if (!Number.isInteger(until) || until <= latest) throw new Error("this payment's signature has expired; try again");
  if (until > latest + (await ledgersFor(PAY_WINDOW)) + 2) throw new Error(`the signature must end within ${PAY_WINDOW} seconds`);
  const raw = String(sig || "");
  const signature = /^[0-9a-f]{128}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (signature.length !== 64) throw new Error("the agent key did not return a signature");
  const signed = await authorizeEntry(
    buildWithDelegatesEntry({ entry, validUntilLedgerSeq: until, delegates: [{ address: agent }] }),
    async () => ({ signature, publicKey: agent }), // the SDK checks it against the payload
    until, PASSPHRASE, agent,
  );
  // The x402 client builds the payment as usual; where it would sign, it
  // takes the entry the page signed (same transfer; its own nonce).
  const signer = {
    address: account,
    agent,
    signAuthEntry: async () => { throw new Error("signed in the page only"); },
    authorizeEntry: async () => signed,
  };
  const client = new x402Client()
    .register(NETWORK, new RevokeExactStellarScheme(signer, { url: RPC_URL }))
    .setSpendControls({ allowedAssets: [{ network: NETWORK, asset: XLM_SAC, maxAmountPerPayment: toUnits(it.price).toString() }] });
  const r = await payFor(itemUrl(it, origin, city), wrapFetchWithPayment(fetch, client));
  return { ok: r.ok, item, tx: r.tx, body: r.body, error: r.error ? String(r.error).replace(/^Revoke refused the payment: /, "") : undefined, refused: /Revoke refused the payment/.test(String(r.error || "")) };
}

let busy = false;
/**
 * LIVE_ACCOUNT's agent buys one item from the shop at `origin`.
 * Returns { ok, item, tx, body, error, busy } and never throws for a refused payment.
 */
export async function livePay(id, origin, city) {
  if (!liveOn) throw new Error("this console makes no live payments");
  const it = ITEMS.find((x) => x.id === id);
  if (!it) throw new Error("unknown item");
  const item = catalog().find((x) => x.id === id);
  // One payment at a time: the contract's own limit is 3 a minute.
  if (busy) return { ok: false, busy: true, item, error: "The agent is paying for someone else right now. Try again in a few seconds." };
  busy = true;
  try {
    const url = new URL(it.path, origin);
    if (it.id === "weather" && CITIES[city]) url.searchParams.set("city", city);
    const r = await payFor(url, payingFetch(agentKp, LIVE_ACCOUNT, { dedupeSecs: 0, token: XLM_SAC }));
    return { ok: r.ok, item, tx: r.tx, body: r.body, error: r.error ? String(r.error).replace(/^Revoke refused the payment: /, "") : undefined, refused: /Revoke refused the payment/.test(String(r.error || "")) };
  } finally {
    busy = false;
  }
}
