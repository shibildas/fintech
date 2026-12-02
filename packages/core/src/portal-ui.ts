import { escapeHtml } from "./ui-shell.ts";

/**
 * Common Workspace Launcher & App Shell (Zero external dependencies).
 *
 * Serves a clean product-grade workspace selector at `/` with live service
 * indicators and a persistent top switcher bar mounting `/p1/?embed=1`..`/p4/?embed=1`
 * inside a same-origin sandboxed `<iframe>`.
 */

export type PortalAppId = "p1" | "p2" | "p3" | "p4";

export interface PortalMicroApp {
  id: PortalAppId;
  name: string;
  shortLabel: string;
  tagline: string;
  route: `/${PortalAppId}/`;
  accent: string;
  accentSoft: string;
  iconSvg: string;
  highlights: readonly string[];
}

export const PORTAL_MICRO_APPS: readonly PortalMicroApp[] = [
  {
    id: "p1",
    name: "UPI Central Switch",
    shortLabel: "Central Switch",
    tagline: "Real-time payment clearing, bank routing, settlement netting, and reconciliation.",
    route: "/p1/",
    accent: "#2563eb",
    accentSoft: "#eff6ff",
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"/><path d="M8 21H3v-5"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>',
    highlights: ["Instant Clearing", "Bank Routing", "Settlement & Recon"],
  },
  {
    id: "p2",
    name: "Merchant Payment Gateway",
    shortLabel: "Payment Gateway",
    tagline: "Accept card and UPI checkouts with smart acquirer failover and refunds.",
    route: "/p2/",
    accent: "#7c3aed",
    accentSoft: "#f5f3ff",
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>',
    highlights: ["Card & UPI Checkout", "Smart Failover", "Refunds & Webhooks"],
  },
  {
    id: "p3",
    name: "Consumer App & Risk",
    shortLabel: "Consumer & Risk",
    tagline: "Customer UPI experience paired with real-time fraud protection and disputes.",
    route: "/p3/",
    accent: "#059669",
    accentSoft: "#ecfdf5",
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    highlights: ["Consumer UPI", "Fraud Protection", "Dispute Resolution"],
  },
  {
    id: "p4",
    name: "Mandates & Subscriptions",
    shortLabel: "Mandates",
    tagline: "Automate UPI AutoPay and e-NACH mandates, recurring billing, and dunning.",
    route: "/p4/",
    accent: "#d97706",
    accentSoft: "#fffbeb",
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
    highlights: ["UPI AutoPay & e-NACH", "Recurring Billing", "Smart Retries"],
  },
];

const VALID_APP_IDS = new Set<string>(PORTAL_MICRO_APPS.map((a) => a.id));

/**
 * Type guard verifying an arbitrary query parameter is a valid PortalAppId.
 */
export function isValidPortalAppId(value: string | null | undefined): value is PortalAppId {
  return typeof value === "string" && VALID_APP_IDS.has(value);
}

/**
 * Renders the Common Workspace Launcher & App Shell HTML page served at `/`.
 */
export function renderPortalShellHtml(options?: {
  initialApp?: string | null;
  environmentLabel?: string;
}): string {
  const safeInitialApp = isValidPortalAppId(options?.initialApp) ? options.initialApp : "";

  const navButtonsHtml = PORTAL_MICRO_APPS.map(
    (app) =>
      `<button type="button" class="nav-pill" data-app="${app.id}" onclick="selectApp('${app.id}')">
        <span class="dot" id="dot-${app.id}" aria-hidden="true"></span>
        <span>${escapeHtml(app.shortLabel)}</span>
      </button>`
  ).join("");

  const cardsHtml = PORTAL_MICRO_APPS.map((app) => {
    const tags = app.highlights.map((h) => `<span class="tag">${escapeHtml(h)}</span>`).join("");
    return `<article class="ws-card" data-card="${app.id}" style="--accent:${app.accent};--accent-soft:${app.accentSoft};" onclick="selectApp('${app.id}')">
      <div class="ws-card-top">
        <div class="ws-icon" aria-hidden="true">${app.iconSvg}</div>
        <span class="status-pill" id="status-${app.id}"><span class="s-dot"></span>Connecting</span>
      </div>
      <h2>${escapeHtml(app.name)}</h2>
      <p class="tagline">${escapeHtml(app.tagline)}</p>
      <div class="tag-row">${tags}</div>
      <div class="card-actions">
        <button type="button" class="btn-launch" onclick="event.stopPropagation();selectApp('${app.id}')">Open Workspace <span aria-hidden="true">&rarr;</span></button>
        <a class="btn-ext" href="${app.route}" target="_blank" rel="noopener" title="Open in new tab" aria-label="Open ${escapeHtml(app.name)} in new tab" onclick="event.stopPropagation()">&#8599;</a>
      </div>
    </article>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%232563eb'/%3E%3Cpath d='M9 9h14v2.6h-4.6c.7.7 1.2 1.6 1.4 2.7H23v2.4h-3.2c-.4 2.5-2.3 4.2-5.4 4.5l5.9 5.8h-3.8l-6.1-6.1v-2.1h2.8c2.2 0 3.5-.8 3.9-2.1H9v-2.4h8.1c-.4-1.2-1.5-1.9-3.4-1.9H9V9z' fill='%23ffffff'/%3E%3C/svg%3E" />
  <title>Fintech Workspace</title>
  <style>
    :root {
      --bg: #f8fafc; --surface: #ffffff; --subtle: #f1f5f9; --border: #e2e8f0;
      --ink: #0f172a; --ink-2: #334155; --muted: #64748b;
      --primary: #2563eb; --primary-hover: #1d4ed8;
      --ok: #16a34a; --ok-bg: #dcfce7; --ok-ink: #15803d;
      --err: #dc2626; --err-bg: #fee2e2; --err-ink: #b91c1c;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; }
    .hidden { display: none !important; }
    .portal-root { display: flex; flex-direction: column; height: 100vh; }

    header.host-bar {
      background: #0f172a; color: #f8fafc; padding: 10px 20px;
      display: flex; align-items: center; justify-content: space-between; gap: 14px;
      border-bottom: 1px solid rgba(255,255,255,0.08); flex-wrap: wrap; flex-shrink: 0;
    }
    .brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 700; font-size: 14.5px; letter-spacing: -0.015em; color: #ffffff; cursor: pointer; background: none; border: none; padding: 0; }
    .brand-logo { width: 26px; height: 26px; border-radius: 7px; background: linear-gradient(135deg, #2563eb, #4f46e5); display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 13px; color: #ffffff; }
    nav.host-nav { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .nav-pill {
      display: inline-flex; align-items: center; gap: 7px; border: 1px solid transparent;
      background: transparent; color: #cbd5e1; border-radius: 8px;
      padding: 6px 12px; font-size: 13px; font-weight: 500; cursor: pointer; transition: all 140ms ease;
    }
    .nav-pill:hover { background: rgba(255,255,255,0.08); color: #ffffff; }
    .nav-pill.active { background: var(--primary); color: #ffffff; font-weight: 600; box-shadow: 0 1px 6px rgba(37, 99, 235, 0.35); }
    .dot { width: 7px; height: 7px; border-radius: 999px; background: #64748b; display: inline-block; }
    .dot.up { background: #22c55e; }
    .dot.down { background: #ef4444; }
    .host-actions { display: flex; align-items: center; gap: 8px; min-width: 118px; justify-content: flex-end; }
    .standalone-link {
      font-size: 12.5px; color: #cbd5e1; text-decoration: none; padding: 6px 11px;
      border-radius: 8px; border: 1px solid rgba(255,255,255,0.14); transition: all 140ms ease;
    }
    .standalone-link:hover { background: rgba(255,255,255,0.1); color: #ffffff; }

    main#overviewPane {
      flex: 1; overflow-y: auto; padding: 48px 24px 64px;
      background:
        radial-gradient(circle at 12% 10%, rgba(37, 99, 235, 0.08), transparent 36%),
        radial-gradient(circle at 88% 12%, rgba(124, 58, 237, 0.07), transparent 36%),
        var(--bg);
    }
    .overview-wrap { max-width: 980px; margin: 0 auto; }
    .hero { text-align: center; margin-bottom: 36px; }
    .eyebrow {
      display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600;
      color: var(--ink-2); background: var(--surface); border: 1px solid var(--border);
      padding: 5px 12px; border-radius: 999px; margin-bottom: 14px;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    }
    .eyebrow-dot { width: 8px; height: 8px; border-radius: 999px; background: #94a3b8; }
    .eyebrow-dot.up { background: #22c55e; box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.2); }
    .hero h1 { margin: 0 0 10px; font-size: 32px; font-weight: 750; letter-spacing: -0.03em; color: var(--ink); }
    .hero p { margin: 0 auto; color: var(--muted); font-size: 15px; max-width: 540px; line-height: 1.6; }

    .ws-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; }
    @media (max-width: 740px) { .ws-grid { grid-template-columns: 1fr; } .hero h1 { font-size: 26px; } }
    .ws-card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 16px;
      padding: 24px; display: flex; flex-direction: column; gap: 14px; cursor: pointer;
      box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04);
      transition: transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease;
    }
    .ws-card:hover {
      transform: translateY(-3px);
      border-color: var(--accent);
      box-shadow: 0 14px 28px rgba(15, 23, 42, 0.08);
    }
    .ws-card-top { display: flex; align-items: center; justify-content: space-between; }
    .ws-icon {
      width: 42px; height: 42px; border-radius: 11px;
      background: var(--accent-soft); color: var(--accent);
      display: inline-flex; align-items: center; justify-content: center;
    }
    .status-pill {
      display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600;
      padding: 4px 10px; border-radius: 999px; background: var(--subtle); color: var(--muted);
    }
    .status-pill .s-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; }
    .status-pill.up { background: var(--ok-bg); color: var(--ok-ink); }
    .status-pill.down { background: var(--err-bg); color: var(--err-ink); }
    .ws-card h2 { margin: 2px 0 0; font-size: 18px; font-weight: 700; letter-spacing: -0.015em; color: var(--ink); }
    .tagline { margin: 0; font-size: 13.5px; color: var(--muted); line-height: 1.55; }
    .tag-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; padding-top: 4px; }
    .tag { font-size: 11.5px; font-weight: 500; color: var(--ink-2); background: var(--subtle); padding: 4px 9px; border-radius: 999px; }
    .card-actions { display: flex; align-items: center; gap: 8px; padding-top: 8px; border-top: 1px solid var(--subtle); }
    .btn-launch {
      background: var(--ink); color: #ffffff; border: none; border-radius: 9px;
      padding: 10px 14px; font-size: 13px; font-weight: 600; cursor: pointer; flex: 1;
      transition: background 140ms ease;
    }
    .ws-card:hover .btn-launch, .btn-launch:hover { background: var(--accent); }
    .btn-ext {
      width: 38px; height: 38px; display: inline-flex; align-items: center; justify-content: center;
      color: var(--muted); background: var(--subtle); border: 1px solid var(--border);
      border-radius: 9px; font-size: 14px; text-decoration: none; transition: all 140ms ease;
    }
    .btn-ext:hover { background: #e2e8f0; color: var(--ink); }

    section#viewportPane { flex: 1; display: flex; min-height: 0; background: var(--bg); }
    iframe#mfeFrame { width: 100%; height: 100%; border: none; display: block; background: var(--bg); }
  </style>
</head>
<body>
  <div class="portal-root">
    <header class="host-bar">
      <button type="button" class="brand" onclick="selectApp('')">
        <span class="brand-logo" aria-hidden="true">&#8377;</span>
        <span>Fintech Workspace</span>
      </button>
      <nav class="host-nav" aria-label="Workspaces">
        <button type="button" class="nav-pill active" data-app="" onclick="selectApp('')">Home</button>
        ${navButtonsHtml}
      </nav>
      <div class="host-actions">
        <a id="standaloneLink" class="standalone-link hidden" href="/" target="_blank" rel="noopener">New Tab &#8599;</a>
      </div>
    </header>

    <main id="overviewPane">
      <div class="overview-wrap">
        <div class="hero">
          <div class="eyebrow">
            <span class="eyebrow-dot" id="globalStatusDot" aria-hidden="true"></span>
            <span id="globalStatusText">Payments Suite</span>
          </div>
          <h1>Choose a workspace</h1>
          <p>Switch seamlessly between payment clearing, merchant checkout, consumer risk, and recurring mandates.</p>
        </div>
        <div class="ws-grid">${cardsHtml}</div>
      </div>
    </main>

    <section id="viewportPane" class="hidden" aria-label="Active workspace">
      <iframe
        id="mfeFrame"
        title="Selected Fintech Workspace"
        sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"
      ></iframe>
    </section>
  </div>

  <script>
    const APP_ROUTES = Object.freeze({
      p1: "/p1/",
      p2: "/p2/",
      p3: "/p3/",
      p4: "/p4/"
    });
    const INITIAL_APP = ${JSON.stringify(safeInitialApp)};
    let activeApp = "";

    function selectApp(appId) {
      const safeId = Object.prototype.hasOwnProperty.call(APP_ROUTES, appId) ? appId : "";
      activeApp = safeId;

      document.querySelectorAll(".nav-pill[data-app]").forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-app") === safeId);
      });

      const overview = document.getElementById("overviewPane");
      const viewport = document.getElementById("viewportPane");
      const frame = document.getElementById("mfeFrame");
      const standalone = document.getElementById("standaloneLink");

      if (!safeId) {
        overview.classList.remove("hidden");
        viewport.classList.add("hidden");
        standalone.classList.add("hidden");
        history.replaceState(null, "", "/");
        return;
      }

      const route = APP_ROUTES[safeId];
      const embedUrl = route + "?embed=1";
      if (frame.getAttribute("src") !== embedUrl) {
        frame.setAttribute("src", embedUrl);
      }
      standalone.setAttribute("href", route);
      standalone.classList.remove("hidden");
      overview.classList.add("hidden");
      viewport.classList.remove("hidden");
      history.replaceState(null, "", "/?app=" + encodeURIComponent(safeId));
    }

    async function refreshPortalStatus() {
      try {
        const res = await fetch("/api/portal/status", { credentials: "same-origin" });
        if (!res.ok) return;
        const data = await res.json();
        const services = Array.isArray(data.services) ? data.services : [];
        let upCount = 0;
        for (const svc of services) {
          const isUp = svc.status === "UP";
          if (isUp) upCount += 1;
          const dot = document.getElementById("dot-" + svc.id);
          if (dot) {
            dot.classList.toggle("up", isUp);
            dot.classList.toggle("down", !isUp);
          }
          const badge = document.getElementById("status-" + svc.id);
          if (badge) {
            badge.className = "status-pill " + (isUp ? "up" : "down");
            badge.innerHTML = '<span class="s-dot"></span>' + (isUp ? "Online" : "Offline");
          }
        }
        const gDot = document.getElementById("globalStatusDot");
        const gText = document.getElementById("globalStatusText");
        if (gDot && gText && services.length > 0) {
          gDot.classList.toggle("up", upCount === services.length);
          gText.textContent = upCount === services.length
            ? "All " + services.length + " workspaces online"
            : upCount + " of " + services.length + " workspaces online";
        }
      } catch {}
    }

    (function bootPortal() {
      const qsApp = new URLSearchParams(location.search).get("app");
      const target = Object.prototype.hasOwnProperty.call(APP_ROUTES, qsApp) ? qsApp : INITIAL_APP;
      if (target) selectApp(target);
      refreshPortalStatus();
    })();
  </script>
</body>
</html>`;
}
