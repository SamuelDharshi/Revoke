// Live payments from the live site's account (src/shop.mjs): its agent buys
// one test item over x402, and the account's contract approves the payment or
// refuses it. Shared by the landing page and the console.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const txLink = (h) => `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/tx/${esc(h)}">${esc(String(h).slice(0, 10))}…</a>`;

/** Ask the console's agent to buy one item. Resolves to the console's answer (plus `secs`); never throws. */
export async function livePay(item, city) {
  const started = Date.now();
  const secs = () => Math.max(1, Math.round((Date.now() - started) / 1000));
  try {
    const r = await fetch("/api/live/pay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-revoke-console": "1" },
      body: JSON.stringify({ item, city }),
    });
    const j = await r.json().catch(() => ({ ok: false, error: `the console answered HTTP ${r.status}` }));
    return { ...j, secs: secs() };
  } catch {
    return { ok: false, error: "the console did not answer, so try again", secs: secs() };
  }
}

/** What the agent bought, in one short line of HTML. */
export function goods(body) {
  if (!body || typeof body !== "object") return "";
  if (body.note) return esc(body.note);
  if (body.city && body.temperatureC !== undefined) {
    return `${esc(body.city)}: ${esc(body.temperatureC)}°C, ${esc(body.conditions)}, wind ${esc(body.windKmh)} km/h <span class="muted">(Open-Meteo)</span>`;
  }
  if (body.title) {
    const title = `“${esc(body.title)}”`;
    const linked = /^https?:\/\//.test(String(body.url)) ? `<a target="_blank" rel="noopener noreferrer" href="${esc(body.url)}">${title}</a>` : title;
    return `${linked}, ${esc(body.points)} points <span class="muted">(Hacker News)</span>`;
  }
  return esc(body.text || "");
}

/** One result as HTML: what happened, its transaction, and what was bought. `shared`: the payer is the account every visitor shares. */
export function resultHtml(r, { shared = true } = {}) {
  const it = r.item || {};
  if (r.ok) {
    return `<span class="ok">Paid ${esc(it.price)} XLM to ${esc(it.merchant)}</span> in ${esc(r.secs)}s${r.tx ? ` · ${txLink(r.tx)}` : ""}` +
      (goods(r.body) ? `<br>${goods(r.body)}` : "");
  }
  if (r.busy) return `<span class="warn">${esc(r.error)}</span>`;
  if (r.refused) return `<span class="bad">Refused by the contract</span>: ${esc(r.error)}. <span class="muted">No money moved.${shared ? refusalHint(r.error) : ""}</span>`;
  return `<span class="bad">Not paid</span>: ${esc(r.error || "the payment did not go through")}.`;
}

/** When a limit that every visitor shares will let the next payment through. */
export function refusalHint(error, now = new Date()) {
  const e = String(error || "");
  const secs = /^rate limit: .* in any (\d+)s/.exec(e)?.[1];
  if (secs) {
    const mins = Math.ceil(Number(secs) / 60);
    return ` Every visitor shares this account's agent, so try again in ${mins <= 1 ? "about a minute" : `about ${mins} minutes`}.`;
  }
  if (/daily (budget|cap) would be exceeded/.test(e)) {
    const left = Math.max(1, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now) / 60000));
    const h = Math.floor(left / 60), m = left % 60;
    return ` Every visitor shares this account's daily limits. They start again at 00:00 UTC, in ${[h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(" ")}.`;
  }
  return "";
}

/** The button text for an item. */
export const itemLabel = (it) => (it.expect ? `Try: ${it.name}, ${it.price} XLM from ${it.merchant}` : `Buy: ${it.name}, ${it.price} XLM from ${it.merchant}`);
