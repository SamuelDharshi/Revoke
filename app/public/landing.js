// Landing page: the live status line, use-case tabs, rotating audience, copy buttons.
// The owner console itself lives in /console/ (console.js).
(() => {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

  // The live line follows the shared test account that "Try as demo" opens:
  // app/.env's account; on the live site, the account its agent pays from;
  // or else, on a fresh clone, this project's own shared account.
  const live = document.getElementById("live");
  let tryAccount = "";
  async function status() {
    try {
      if (!tryAccount) tryAccount = (await (await fetch("/api/config")).json()).tryAccount || "";
      const q = tryAccount ? `?account=${encodeURIComponent(tryAccount)}` : "";
      const [s, e] = await Promise.all(["/api/state", "/api/events"].map((u) => fetch(u + q).then((r) => r.json())));
      if (s.noAccount) {
        live.innerHTML = `<span class="dot"></span><b>Testnet</b> · no account on this console yet · <a href="/console/create.html">create one with your wallet →</a>`;
        return;
      }
      if (s.error) {
        live.innerHTML = `<span class="dot bad"></span><span class="bad">${esc(s.error)}</span>`;
        return;
      }
      const active = (s.agents || []).filter((a) => a.grant).length;
      const payments = e.events.filter((x) => x.kind === "spend").length;
      live.innerHTML = `<span class="dot ${s.frozen ? "bad" : "ok"}"></span><b>Live on testnet</b> · shared test account <b class="${s.frozen ? "bad" : "ok"}">${s.frozen ? "frozen" : "active"}</b> · ${active} agent${active === 1 ? "" : "s"} with an allowance · ${payments} payments indexed${s.syncing ? " so far (syncing history…)" : ""} · <a target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/contract/${esc(e.contractId)}">${short(e.contractId)} ↗</a>`;
    } catch {
      live.innerHTML = `<span class="dot bad"></span>Console offline. Start it with <span class="mono">npm run explorer</span>`;
    }
  }
  if (live) {
    status();
    setInterval(status, 10000);
  }

  // Live payments, on a console that makes them (the live site): its agent
  // pays a test merchant through x402, and the contract approves or refuses.
  const liveTry = document.getElementById("live-try");
  if (liveTry) (async () => {
    const c = await fetch("/api/config").then((r) => r.json()).catch(() => ({}));
    if (!c.live) return;
    const { livePay, resultHtml } = await import("/live.js");
    const out = document.getElementById("live-try-out");
    liveTry.hidden = false;
    liveTry.addEventListener("click", async (ev) => {
      const b = ev.target.closest("[data-live-pay]");
      if (!b) return;
      const all = liveTry.querySelectorAll("[data-live-pay]");
      all.forEach((x) => (x.disabled = true));
      out.innerHTML = `<span class="muted">Paying: about 10 seconds on testnet…</span>`;
      const r = await livePay(b.dataset.livePay);
      out.innerHTML = `${resultHtml(r)} · <a href="/console/?try=1">see it in the console →</a>`;
      all.forEach((x) => (x.disabled = false));
      if (live) status();
    });
  })();

  const tabs = [...document.querySelectorAll('[role="tab"]')];
  function selectTab(t) {
    for (const x of tabs) {
      const on = x === t;
      x.setAttribute("aria-selected", String(on));
      x.tabIndex = on ? 0 : -1;
      document.getElementById(x.getAttribute("aria-controls")).hidden = !on;
    }
  }
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => selectTab(t));
    t.addEventListener("keydown", (ev) => {
      const d = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
      if (d) {
        const n = tabs[(i + d + tabs.length) % tabs.length];
        selectTab(n);
        n.focus();
      }
    });
  });

  const words = ["AI agents", "agent platforms", "teams with many agents", "finance and security teams"];
  const rot = document.getElementById("rotate");
  if (rot && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    let w = 0;
    setInterval(() => {
      rot.style.opacity = 0;
      setTimeout(() => {
        w = (w + 1) % words.length;
        rot.textContent = words[w];
        rot.style.opacity = 1;
      }, 300);
    }, 2800);
  }

  document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Select it";
    }
    setTimeout(() => (b.textContent = "Copy"), 1500);
  }));
})();
