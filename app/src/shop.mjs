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
import { Keypair } from "@stellar/stellar-sdk";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { LIVE_ACCOUNT, LIVE_AGENT, NETWORK, TRY_MERCHANTS, XLM_SAC, toUnits } from "./config.mjs";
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

const keypair = (name) => (process.env[name] ? Keypair.fromSecret(process.env[name]) : null);
const facilitatorKp = keypair("HOSTED_FACILITATOR_SECRET");
const agentKp = keypair("HOSTED_AGENT_SECRET");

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

/** The x402 routes for every item. */
export function shopRoutes() {
  const routes = {};
  for (const it of ITEMS) {
    routes[`GET ${it.path}`] = {
      accepts: [{ scheme: "exact", network: NETWORK, payTo: it.payTo, price: { amount: toUnits(it.price).toString(), asset: XLM_SAC }, maxTimeoutSeconds: 120 }],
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
