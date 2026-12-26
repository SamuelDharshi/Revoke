// Accessibility in headless Chrome, on the landing page and every console page.
// At desktop and phone width: the page's language and title, one main landmark
// and one h1, headings that skip no level, no repeated ids, zoom allowed, and
// every control and image named in Chrome's own accessibility tree. At desktop
// width: text contrast (WCAG AA: 4.5:1, or 3:1 for large text), and the
// keyboard: Tab reaches every control, the control with focus is on screen,
// not hidden under anything (tabbing forward and back), and shows a focus ring
// with 3:1 contrast, and Tab never gets stuck. At phone width: tap targets of
// at least 24 by 24 pixels, or spaced the way WCAG allows. Nothing here clicks
// a button that sends anything, and owner and wallet requests are intercepted
// anyway (see cdp.mjs).
//
//   node test/browser/a11y.mjs [base-url]      (default http://localhost:4000)
import { consoleInfo, launch, reporter, sleep } from "./cdp.mjs";

const base = (process.argv[2] || "http://localhost:4000").replace(/\/$/, "");
const r = reporter();
const { check } = r;
let page;

// In-page helpers, as source text: any CSS colour to RGBA through a canvas,
// WCAG luminance and contrast, and the solid colour behind an element.
const HELPERS = `
  const cv = document.createElement("canvas"); cv.width = cv.height = 1;
  const g2 = cv.getContext("2d", { willReadFrequently: true });
  const rgba = (c) => { g2.clearRect(0, 0, 1, 1); g2.fillStyle = "#000"; g2.fillStyle = c; g2.fillRect(0, 0, 1, 1); const d = g2.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (t, u) => { const a = t[3] + u[3] * (1 - t[3]); return a ? [0, 1, 2].map((i) => (t[i] * t[3] + u[i] * u[3] * (1 - t[3])) / a).concat(a) : [0, 0, 0, 0]; };
  const lum = (c) => { const v = c.slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = (c) => "#" + c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
  const behind = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== "none") return null;
      const c = rgba(s.backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let bg = [255, 255, 255, 1];
    for (const c of layers.reverse()) bg = over(c, bg);
    return bg;
  };
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility === "visible" && !e.closest("[inert]");
  const focusables = () => {
    const all = [...document.querySelectorAll("a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=true]")]
      .filter((e) => e.tabIndex >= 0 && !e.disabled && e.type !== "hidden" && shown(e));
    return all.filter((e) => {
      if (e.type !== "radio" || !e.name) return true;
      const group = [...document.querySelectorAll("input[type=radio]")].filter((x) => x.name === e.name);
      return e === (group.find((x) => x.checked) || group[0]);
    });
  };
  const tag = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + [...e.classList].slice(0, 2).map((c) => "." + c).join("");
`;

const VIEWS = { desktop: [1280, 900, false], phone: [390, 844, true] };
const PAGES = {
  landing: "/", chooser: "/console/", overview: "/console/?try=1", agents: "/console/agents.html",
  activity: "/console/activity.html", start: "/console/start.html", create: "/console/create.html",
};

try {
  const { account } = await consoleInfo(base);
  console.log(`${base}: Try as demo opens ${account}`);
  page = await launch();
  const { js, until } = page;
  await page.send("DOM.enable");
  await page.send("Accessibility.enable");
  // Instant scrolling (the pages honour reduced motion): the keyboard checks
  // look at where a focused control ends up, the same with a smooth scroll.
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  async function open(name, view) {
    await page.size(...VIEWS[view]);
    if (name === "chooser") {
      await page.go(base + "/");
      await js("localStorage.clear(); sessionStorage.clear()");
    }
    page.errors.length = 0;
    await page.go(base + PAGES[name]);
    const ready = `!/Loading…|Connecting/.test(document.body.innerText)`;
    if (!(await until(ready, 45000))) {
      console.log(`      ${view} ${name}: still loading after 45s (a slow testnet read); reloading once`);
      await page.go(base + PAGES[name]);
      await until(ready, 45000);
    }
    await sleep(700);
  }

  /** Wait for a smooth scroll to finish (at most 1.5 seconds). */
  const settle = async () => {
    await sleep(40);
    let prev = "";
    for (let i = 0; i < 30; i++) {
      const now = await js("scrollX + ',' + scrollY");
      if (now === prev) return;
      prev = now;
      await sleep(50);
    }
  };
  const key = async (k, code, vk, modifiers = 0) => {
    const ev = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...ev });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...ev });
  };

  /** Chrome's accessibility tree: controls and images that have no name. */
  async function unnamed() {
    const { nodes } = await page.send("Accessibility.getFullAXTree");
    const CONTROLS = new Set(["button", "link", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "switch", "tab", "menuitem", "spinbutton", "slider"]);
    const IMAGES = new Set(["image", "img", "graphics-document", "graphics-symbol"]);
    const out = { controls: [], images: [] };
    for (const n of nodes) {
      const role = n.role?.value;
      if (n.ignored || String(n.name?.value ?? "").trim()) continue;
      const list = CONTROLS.has(role) ? out.controls : IMAGES.has(role) ? out.images : null;
      if (!list) continue;
      let html = "";
      try {
        const { object } = await page.send("DOM.resolveNode", { backendNodeId: n.backendDOMNodeId });
        html = (await page.send("Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true,
          functionDeclaration: "function () { return this.outerHTML.replace(/\\s+/g, ' ').slice(0, 120); }" })).result.value;
      } catch {}
      list.push(`${role}: ${html}`);
    }
    return out;
  }

  for (const view of Object.keys(VIEWS)) {
    for (const name of Object.keys(PAGES)) {
      await open(name, view);
      const at = `${view} ${name}`;
      const b = await js(`(() => { ${HELPERS}
        const ids = new Map();
        for (const e of document.querySelectorAll("[id]")) ids.set(e.id, (ids.get(e.id) || 0) + 1);
        const vp = document.querySelector("meta[name=viewport]")?.getAttribute("content") || "";
        const levels = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(shown).map((h) => [Number(h.tagName[1]), h.textContent.trim().slice(0, 40)]);
        const skips = levels.filter((l, i) => i > 0 && l[0] > levels[i - 1][0] + 1).map((l) => "h" + l[0] + " " + l[1]);
        return {
          lang: document.documentElement.lang, title: document.title.trim(),
          mains: [...document.querySelectorAll("main, [role=main]")].filter(shown).length,
          h1: [...document.querySelectorAll("h1")].filter(shown).length,
          dup: [...ids].filter(([, n]) => n > 1).map(([id]) => id),
          zoom: !/user-scalable *= *(no|0)|maximum-scale *= *1(\\.0*)?(?![0-9.])/i.test(vp),
          positive: [...document.querySelectorAll("[tabindex]")].filter((e) => e.tabIndex > 0).map(tag),
          skips,
        };
      })()`);
      check(b.lang === "en" && b.title.length > 0, `${at}: page language and title set`, JSON.stringify({ lang: b.lang, title: b.title }));
      check(b.mains === 1 && b.h1 === 1, `${at}: one main landmark and one h1`, JSON.stringify({ mains: b.mains, h1: b.h1 }));
      check(b.skips.length === 0, `${at}: headings skip no level`, b.skips.join(" | "));
      check(b.dup.length === 0, `${at}: no repeated ids`, b.dup.join(", "));
      check(b.zoom, `${at}: zoom allowed`);
      const ax = await unnamed();
      check(ax.controls.length === 0, `${at}: every control has a name`, ax.controls.slice(0, 5).join(" | "));
      check(ax.images.length === 0, `${at}: every image is described or hidden`, ax.images.slice(0, 5).join(" | "));

      if (view === "desktop") {
        // Text contrast, WCAG AA.
        const c = await js(`(() => { ${HELPERS}
          const bad = new Map(); let measured = 0, unknown = 0;
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const seen = new Set();
          for (let n; (n = walk.nextNode()); ) {
            const el = n.parentElement;
            if (!n.nodeValue.trim() || !el || seen.has(el)) continue;
            seen.add(el);
            if (el.closest("[aria-hidden=true], script, style, noscript, template, option, svg")) continue;
            if (el.closest("button:disabled, input:disabled, select:disabled, textarea:disabled, fieldset:disabled, [aria-disabled=true]")) continue;
            const rect = el.getBoundingClientRect();
            if (!shown(el) || rect.width <= 1 || rect.height <= 1) continue;
            const s = getComputedStyle(el);
            let op = 1;
            for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
            if (op === 0) continue;
            const bg = behind(el);
            if (!bg) { unknown++; continue; }
            measured++;
            const fg0 = rgba(s.color), fg = over([fg0[0], fg0[1], fg0[2], fg0[3] * op], bg);
            const cr = ratio(fg, bg), size = parseFloat(s.fontSize), weight = Number(s.fontWeight) || 400;
            const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
            if (cr < need - 0.005) {
              const k = tag(el) + " " + hex(fg) + " on " + hex(bg);
              if (!bad.has(k)) bad.set(k, k + " " + cr.toFixed(2) + ":1 (needs " + need + ") \\"" + n.nodeValue.trim().slice(0, 30) + "\\"");
            }
          }
          return { measured, unknown, bad: [...bad.values()] };
        })()`);
        check(c.bad.length === 0, `${at}: text contrast at least 4.5:1, 3:1 if large (${c.measured} measured, ${c.unknown} on images or gradients not measured)`, c.bad.slice(0, 6).join(" | "));

        // The keyboard, forward through every control and back.
        const total = await js(`(() => { ${HELPERS}
          document.querySelectorAll("[data-a11y]").forEach((e) => delete e.dataset.a11y);
          const keep = focusables();
          keep.forEach((e, i) => (e.dataset.a11y = String(i)));
          return keep.length;
        })()`);
        const focusNow = () => js(`(() => { ${HELPERS}
          const e = document.activeElement;
          if (!e || e === document.body || e === document.documentElement) {
            // Leaving the page after its last control is normal; anywhere else focus was lost.
            const prev = window.__a11yLast;
            return { body: true, lost: !!prev && (!prev.isConnected || focusables().at(-1) !== prev) };
          }
          window.__a11yLast = e;
          const s = getComputedStyle(e), rect = e.getBoundingClientRect();
          const px = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1), py = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
          const hit = document.elementFromPoint(px, py);
          const ring = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? rgba(s.outlineColor) : null;
          const bg = behind(e.parentElement || e);
          return {
            i: e.dataset.a11y ?? null, what: tag(e) + " \\"" + (e.innerText || e.value || e.getAttribute("aria-label") || "").trim().slice(0, 30) + "\\"",
            onScreen: rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth,
            covered: !!hit && hit !== e && !e.contains(hit) && !hit.contains(e) ? tag(hit) : "",
            style: [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.backgroundColor, s.borderTopColor, s.color, s.textDecorationLine].join("|"),
            ring: ring && bg ? ratio(over(ring, bg), bg) : null,
          };
        })()`);
        await js("document.activeElement?.blur(); window.__a11yLast = null; window.scrollTo(0, 0)");
        await settle();
        const forward = [];
        let wrapped = false, lostAfter = "";
        for (let i = 0; i < total + 15; i++) {
          await key("Tab", "Tab", 9);
          await settle();
          const f = await focusNow();
          if (f.body) {
            if (!forward.length) continue;
            if (f.lost) lostAfter = forward.at(-1).what;
            else wrapped = true;
            break;
          }
          if (forward.some((x) => x.i !== null && x.i === f.i)) { wrapped = true; break; }
          forward.push(f);
        }
        const backward = [];
        for (let i = 0; i < total + 15; i++) {
          await key("Tab", "Tab", 9, 8); // Shift+Tab
          await settle();
          const f = await focusNow();
          if (f.body || backward.some((x) => x.i !== null && x.i === f.i)) break;
          backward.push(f);
        }
        await js("document.activeElement?.blur()");
        await sleep(100);
        const plain = Object.fromEntries(await js(`[...document.querySelectorAll("[data-a11y]")].map((e) => { const s = getComputedStyle(e);
          return [e.dataset.a11y, [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.backgroundColor, s.borderTopColor, s.color, s.textDecorationLine].join("|")]; })`));
        const reached = new Set(forward.map((f) => f.i));
        const missed = await js(`[...document.querySelectorAll("[data-a11y]")].filter((e) => !${JSON.stringify([...reached])}.includes(e.dataset.a11y))
          .map((e) => e.tagName.toLowerCase() + " \\"" + (e.innerText || e.getAttribute("aria-label") || "").trim().slice(0, 30) + "\\"")`);
        check(!lostAfter, `${at}: focus stays on the page while it refreshes`, lostAfter && `focus dropped to the page after ${lostAfter}`);
        check(wrapped || !!lostAfter, `${at}: Tab never gets stuck (it comes back round after ${forward.length} stops)`);
        check(missed.length === 0, `${at}: Tab reaches all ${total} controls`, missed.slice(0, 5).join(" | "));
        check(b.positive.length === 0, `${at}: no tabindex above 0`, b.positive.join(", "));
        const hidden = [...forward, ...backward].filter((f) => !f.onScreen || f.covered).map((f) => `${f.what}${f.covered ? ` under ${f.covered}` : " off screen"}`);
        check(hidden.length === 0, `${at}: the control with focus is on screen and not covered (${forward.length} forward, ${backward.length} back)`, [...new Set(hidden)].slice(0, 5).join(" | "));
        const unmarked = forward.filter((f) => f.i !== null && plain[f.i] === f.style).map((f) => f.what);
        check(unmarked.length === 0, `${at}: every control shows that it has focus`, unmarked.slice(0, 5).join(" | "));
        const faint = forward.filter((f) => f.ring !== null && f.ring < 3).map((f) => `${f.what} ${f.ring.toFixed(2)}:1`);
        check(faint.length === 0, `${at}: focus rings have at least 3:1 contrast with what is behind them`, faint.slice(0, 5).join(" | "));
        await js("window.scrollTo(0, 0)");
      } else {
        // Tap targets, WCAG 2.5.8: 24 by 24 pixels, or a 24-pixel circle on
        // each small one touches no other target. Links inside a sentence are exempt.
        const small = await js(`(() => { ${HELPERS}
          const els = [...document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab]")]
            .filter((e) => shown(e) && !e.disabled);
          const box = (e) => ((e.type === "checkbox" || e.type === "radio") && e.labels?.length ? e.labels[0] : e).getBoundingClientRect();
          const inline = (e) => /^inline/.test(getComputedStyle(e).display) && !!e.parentElement && e.parentElement.textContent.trim().length > e.textContent.trim().length;
          const all = els.map((e) => ({ e, r: box(e) })).filter((t) => t.r.width > 1 && t.r.height > 1);
          const centre = (r) => [r.left + r.width / 2, r.top + r.height / 2];
          const tiny = all.filter((t) => (t.r.width < 24 || t.r.height < 24) && !inline(t.e));
          return tiny.filter((t) => {
            const [x, y] = centre(t.r);
            return all.some((o) => {
              if (o.e === t.e || o.e.contains(t.e) || t.e.contains(o.e)) return false;
              const nx = Math.max(o.r.left, Math.min(x, o.r.right)), ny = Math.max(o.r.top, Math.min(y, o.r.bottom));
              if (Math.hypot(nx - x, ny - y) < 12) return true;
              const [ox, oy] = centre(o.r);
              return tiny.includes(o) && Math.hypot(ox - x, oy - y) < 24;
            });
          }).map((t) => tag(t.e) + " " + Math.round(t.r.width) + "x" + Math.round(t.r.height) + " \\"" + (t.e.innerText || t.e.getAttribute("aria-label") || "").trim().slice(0, 24) + "\\"");
        })()`);
        check(small.length === 0, `${at}: tap targets at least 24 by 24 pixels, or spaced apart`, small.slice(0, 6).join(" | "));
      }
      check(page.errors.length === 0, `${at}: no exceptions or console errors`, page.errors.join(" | "));
    }
  }

  // The landing page's tabs: the arrow keys move between them (roving focus).
  await open("landing", "desktop");
  await js(`document.querySelector('[role=tab][aria-selected=true]').focus()`);
  const firstTab = await js("document.activeElement.id");
  await key("ArrowRight", "ArrowRight", 39);
  await sleep(150);
  const moved = await js(`({ id: document.activeElement.id, selected: document.activeElement.getAttribute("aria-selected"),
    panel: !document.getElementById(document.activeElement.getAttribute("aria-controls")).hidden })`);
  check(moved.id !== firstTab && moved.selected === "true" && moved.panel, "landing: ArrowRight moves to the next tab and shows its panel", JSON.stringify(moved));
  await key("ArrowLeft", "ArrowLeft", 37);
  await sleep(150);
  check((await js("document.activeElement.id")) === firstTab, "landing: ArrowLeft moves back");
} catch (e) {
  check(false, "harness", e.message);
} finally {
  await page?.close();
  console.log(r.failures ? `${r.failures} FAILED` : `ALL PASS${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
  process.exit(r.failures ? 1 : 0);
}
