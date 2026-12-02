import { escapeHtml } from "./ui-shell.ts";

/**
 * Common Microfrontend Host Portal Shell (Zero external dependencies).
 *
 * Serves a unified entry UI at `/` with:
 * - Overview launcher cards for P1–P4 with live `/api/portal/status` health badges
 * - Persistent top switcher bar that mounts `/p1/?embed=1`..`/p4/?embed=1` in a
 *   same-origin sandboxed `<iframe>`
 * - Strict `?app=` allowlist (`p1`..`p4`) to prevent open-iframe redirects or DOM XSS
 */

export type PortalAppId = "p1" | "p2" | "p3" | "p4";

export interface PortalMicroApp {
  id: PortalAppId;
  code: string;
  name: string;
  shortLabel: string;
  tagline: string;
  route: `/${PortalAppId}/`;
  highlights: readonly string[];
  rolesHint: string;
}

export const PORTAL_MICRO_APPS: readonly PortalMicroApp[] = [
  {
    id: "p1",
    code: "P1",
    name: "UPI Central Switch",
    shortLabel: "P1 Switch",
    tagline: "Double-entry ledger, ISO 8583 / UPI routing, bank chaos toggles, settlement & recon.",
    route: "/p1/",
    highlights: [
      "Real-time P2P clearing",
      "Bank chaos & circuit breakers",
      "Netting & reconciliation",
    ],
    rolesHint: "switch.ops (USER) · switch.admin (ADMIN)",
  },
  {
    id: "p2",
    code: "P2",
    name: "Merchant Payment Gateway",
    shortLabel: "P2 Gateway",
    tagline: "HMAC-signed merchant APIs, card/UPI checkout, acquirer routing & parity checks.",
    route: "/p2/",
    highlights: ["Card + UPI checkout", "Acquirer health & failover", "Signed webhooks & audit"],
    rolesHint: "acme.user (USER) · acme.admin (ADMIN)",
  },
  {
    id: "p3",
    code: "P3",
    name: "Consumer App & Risk Engine",
    shortLabel: "P3 Consumer",
    tagline: "Device-bound ECDSA signing, real-time fraud scoring, shadow rules & dispute desk.",
    route: "/p3/",
    highlights: ["SubtleCrypto device binding", "Real-time risk AST rules", "Dispute SLA queue"],
    rolesHint: "anita.user (USER) · risk.admin (ADMIN)",
  },
  {
    id: "p4",
    code: "P4",
    name: "RBI Mandates & Subscriptions",
    shortLabel: "P4 Mandates",
    tagline: "UPI AutoPay & e-NACH mandates, cap re-auth, fake clock & dunning schedules.",
    route: "/p4/",
    highlights: ["AutoPay & e-NACH flows", "Fake clock time-travel", "Pre-debit & MRR metrics"],
    rolesHint: "billing.user (USER) · billing.admin (ADMIN)",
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
 * Renders the Common Microfrontend Host HTML page served at `/`.
 */
export function renderPortalShellHtml(options?: {
  initialApp?: string | null;
  environmentLabel?: string;
}): string {
  const safeInitialApp = isValidPortalAppId(options?.initialApp) ? options.initialApp : "";
  const envLabel = escapeHtml(options?.environmentLabel ?? "Single-Origin MFE Host");

  const navButtonsHtml = PORTAL_MICRO_APPS.map(
    (app) =>
      `<button type="button" class="nav-pill" data-app="${app.id}" onclick="selectApp('${app.id}')">
        <span class="dot" id="dot-${app.id}" aria-hidden="true"></span>
        <span>${escapeHtml(app.shortLabel)}</span>
      </button>`
  ).join("");

  const cardsHtml = PORTAL_MICRO_APPS.map((app) => {
    const tags = app.highlights.map((h) => `<span class="tag">${escapeHtml(h)}</span>`).join("");
    return `<article class="mfe-card" data-card="${app.id}">
      <div class="mfe-card-top">
        <span class="code-badge">${escapeHtml(app.code)}</span>
        <span class="status-pill pending" id="status-${app.id}">Checking…</span>
      </div>
      <h2>${escapeHtml(app.name)}</h2>
      <p class="tagline">${escapeHtml(app.tagline)}</p>
      <div class="tag-row">${tags}</div>
      <div class="roles-hint">Accounts: ${escapeHtml(app.rolesHint)}</div>
      <div class="card-actions">
        <button type="button" class="btn-primary" onclick="selectApp('${app.id}')">Launch Workspace</button>
        <a class="btn-ghost" href="${app.route}" target="_blank" rel="noopener">Standalone ↗</a>
      </div>
    </article>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%232563eb'/%3E%3Cpath d='M9 9h14v2.6h-4.6c.7.7 1.2 1.6 1.4 2.7H23v2.4h-3.2c-.4 2.5-2.3 4.2-5.4 4.5l5.9 5.8h-3.8l-6.1-6.1v-2.1h2.8c2.2 0 3.5-.8 3.9-2.1H9v-2.4h8.1c-.4-1.2-1.5-1.9-3.4-1.9H9V9z' fill='%23ffffff'/%3E%3C/svg%3E" />
  <title>Fintech Infrastructure Stack — Common Portal</title>
  <style>
    :root {
      --bg: #f8fafc; --surface: #ffffff; --subtle: #f1f5f9; --border: #e2e8f0;
      --ink: #0f172a; --ink-2: #334155; --muted: #64748b;
      --primary: #2563eb; --primary-hover: #1d4ed8; --primary-soft: #eff6ff;
      --ok: #16a34a; --ok-bg: #dcfce7; --ok-ink: #15803d;
      --err: #dc2626; --err-bg: #fee2e2; --err-ink: #b91c1c;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; }
    .hidden { display: none !important; }
    .portal-root { display: flex; flex-direction: column; height: 100vh; }

    header.host-bar {
      background: #0f172a; color: #f8fafc; padding: 10px 18px;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      border-bottom: 1px solid #1e293b; flex-wrap: wrap; flex-shrink: 0;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 14px; letter-spacing: -0.01em; }
    .brand-pill { font-size: 10.5px; font-weight: 600; color: #93c5fd; background: rgba(37, 99, 235, 0.22); padding: 2px 8px; border-radius: 999px; }
    nav.host-nav { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .nav-pill {
      display: inline-flex; align-items: center; gap: 7px; border: 1px solid rgba(255,255,255,0.1);
      background: rgba(255,255,255,0.04); color: #cbd5e1; border-radius: 8px;
      padding: 6px 11px; font-size: 12.5px; font-weight: 500; cursor: pointer; transition: background 120ms ease;
    }
    .nav-pill:hover { background: rgba(255,255,255,0.12); color: #ffffff; }
    .nav-pill.active { background: var(--primary); border-color: var(--primary); color: #ffffff; font-weight: 600; }
    .dot { width: 7px; height: 7px; border-radius: 999px; background: #94a3b8; display: inline-block; }
    .dot.up { background: #22c55e; }
    .dot.down { background: #ef4444; }
    .host-actions { display: flex; align-items: center; gap: 8px; }
    .standalone-link {
      font-size: 12px; color: #cbd5e1; text-decoration: none; padding: 6px 10px;
      border-radius: 8px; border: 1px solid rgba(255,255,255,0.14);
    }
    .standalone-link:hover { background: rgba(255,255,255,0.1); color: #ffffff; }

    main#overviewPane { flex: 1; overflow-y: auto; padding: 32px 24px 48px; }
    .overview-wrap { max-width: 1120px; margin: 0 auto; }
    .hero { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
    .hero h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: -0.02em; }
    .hero p { margin: 0; color: var(--muted); font-size: 14px; max-width: 680px; }
    .mfe-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 18px; }
    .mfe-card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
      padding: 20px; display: flex; flex-direction: column; gap: 12px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.05); transition: border-color 140ms ease, transform 140ms ease;
    }
    .mfe-card:hover { border-color: #93c5fd; transform: translateY(-1px); }
    .mfe-card-top { display: flex; align-items: center; justify-content: space-between; }
    .code-badge { font-size: 11px; font-weight: 700; color: var(--primary); background: var(--primary-soft); padding: 3px 9px; border-radius: 999px; }
    .status-pill { font-size: 11.5px; font-weight: 600; padding: 2px 9px; border-radius: 999px; background: var(--subtle); color: var(--muted); }
    .status-pill.up { background: var(--ok-bg); color: var(--ok-ink); }
    .status-pill.down { background: var(--err-bg); color: var(--err-ink); }
    .mfe-card h2 { margin: 0; font-size: 17px; letter-spacing: -0.01em; }
    .tagline { margin: 0; font-size: 13px; color: var(--ink-2); line-height: 1.5; }
    .tag-row { display: flex; flex-wrap: wrap; gap: 6px; }
    .tag { font-size: 11.5px; color: var(--ink-2); background: var(--subtle); padding: 3px 8px; border-radius: 6px; }
    .roles-hint { font-size: 11.5px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: auto; }
    .card-actions { display: flex; align-items: center; gap: 8px; padding-top: 4px; }
    .btn-primary {
      background: var(--primary); color: #ffffff; border: none; border-radius: 8px;
      padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer; flex: 1;
    }
    .btn-primary:hover { background: var(--primary-hover); }
    .btn-ghost {
      color: var(--ink-2); background: var(--subtle); border: 1px solid var(--border);
      border-radius: 8px; padding: 8px 11px; font-size: 12.5px; font-weight: 500; text-decoration: none;
    }
    .btn-ghost:hover { background: #e2e8f0; color: var(--ink); }

    section#viewportPane { flex: 1; display: flex; min-height: 0; background: var(--bg); }
    iframe#mfeFrame { width: 100%; height: 100%; border: none; display: block; background: var(--bg); }
  </style>
</head>
<body>
  <div class="portal-root">
    <header class="host-bar">
      <div class="brand">
        <span>Fintech Infrastructure Stack</span>
        <span class="brand-pill">${envLabel}</span>
      </div>
      <nav class="host-nav" aria-label="Microfrontends">
        <button type="button" class="nav-pill active" data-app="" onclick="selectApp('')">Overview</button>
        ${navButtonsHtml}
      </nav>
      <div class="host-actions">
        <button type="button" class="nav-pill" onclick="refreshPortalStatus()">Refresh Health</button>
        <a id="standaloneLink" class="standalone-link hidden" href="/" target="_blank" rel="noopener">Open Standalone ↗</a>
      </div>
    </header>

    <main id="overviewPane">
      <div class="overview-wrap">
        <div class="hero">
          <div>
            <h1>Payments &amp; Fintech Microfrontend Portal</h1>
            <p>Select any isolated microservice workspace below. Each project owns its UI, SQLite ledger, and scoped HttpOnly session cookie behind one Render-ready origin.</p>
          </div>
        </div>
        <div class="mfe-grid">${cardsHtml}</div>
      </div>
    </main>

    <section id="viewportPane" class="hidden" aria-label="Active microfrontend workspace">
      <iframe
        id="mfeFrame"
        title="Selected Fintech Microfrontend"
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
        for (const svc of services) {
          const isUp = svc.status === "UP";
          const dot = document.getElementById("dot-" + svc.id);
          if (dot) {
            dot.classList.toggle("up", isUp);
            dot.classList.toggle("down", !isUp);
          }
          const badge = document.getElementById("status-" + svc.id);
          if (badge) {
            badge.className = "status-pill " + (isUp ? "up" : "down");
            badge.textContent = isUp ? "UP · " + (svc.latencyMs ?? 0) + " ms" : "DOWN";
          }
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
