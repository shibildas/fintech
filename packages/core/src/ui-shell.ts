import { SHELL_CSS } from "./ui-shell-styles.ts";
import { SHELL_CLIENT_JS } from "./ui-shell-client.ts";
import { SHELL_WORDS_JS } from "./ui-shell-words.ts";

/**
 * Shared dashboard frame for the four services: sign-in screen (scrypt DB auth + HttpOnly
 * session cookie), sidebar, page header with a test-mode marker, plain-language action
 * results, toasts and a collapsed "technical details" panel. Zero external dependencies.
 */

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getConfiguredPorts() {
  return {
    p1: Number(process.env.SWITCH_PORT ?? 3001),
    p2: Number(process.env.GATEWAY_PORT ?? 3002),
    p3: Number(process.env.CONSUMER_PORT ?? 3003),
    p4: Number(process.env.MANDATES_PORT ?? 3004),
  };
}

export interface ShellNavTab {
  id: string;
  label: string;
  /** One sentence shown under the page title saying what the page is for. */
  description?: string;
  adminOnly?: boolean;
}

export interface LoginAccountHint {
  username: string;
  role: "user" | "admin";
  label: string;
  /** Only set for the public demo defaults, so one click signs in. Never for real passwords. */
  demoPassword?: string;
}

/**
 * Returns the public demo password only when the operator has not configured their own
 * through the environment, so custom credentials are never printed into the page.
 */
export function demoPasswordFor(envVar: string, publicDefault: string): string | undefined {
  const configured = process.env[envVar];
  return configured && configured.trim() ? undefined : publicDefault;
}

const SERVICE_NAMES: Record<3001 | 3002 | 3003 | 3004, string> = {
  3001: "UPI Switch",
  3002: "Payment Gateway",
  3003: "UPI App & Risk",
  3004: "AutoPay & Billing",
};

export function renderFintechShellHtml(params: {
  title: string;
  subtitle: string;
  activePort: 3001 | 3002 | 3003 | 3004;
  tabs?: ShellNavTab[];
  loginAccounts?: LoginAccountHint[];
  bodyHtml: string;
  scriptJs: string;
}): string {
  const { p1, p2, p3, p4 } = getConfiguredPorts();
  const isCloud = process.env.CLOUD_SINGLE_PORT === "true";
  const hrefs: Record<3001 | 3002 | 3003 | 3004, string> = isCloud
    ? { 3001: "/p1/", 3002: "/p2/", 3003: "/p3/", 3004: "/p4/" }
    : {
        3001: `http://127.0.0.1:${p1}/`,
        3002: `http://127.0.0.1:${p2}/`,
        3003: `http://127.0.0.1:${p3}/`,
        3004: `http://127.0.0.1:${p4}/`,
      };

  const serviceLinksHtml = ([3001, 3002, 3003, 3004] as const)
    .map((slot) => {
      const active = slot === params.activePort;
      return `<a class="svc-link${active ? " active" : ""}" href="${hrefs[slot]}"${active ? ' aria-current="true"' : ""}>${escapeHtml(SERVICE_NAMES[slot])}</a>`;
    })
    .join("");

  const tabsHtml = (params.tabs ?? [])
    .map(
      (t, idx) =>
        `<button class="side-tab${idx === 0 ? " active" : ""}" data-tab="${escapeHtml(t.id)}" data-label="${escapeHtml(t.label)}" data-desc="${escapeHtml(t.description ?? "")}"${t.adminOnly ? ' data-admin="1"' : ""} onclick="switchTab('${escapeHtml(t.id)}', this)"><span>${escapeHtml(t.label)}</span>${t.adminOnly ? '<span class="lock" title="Admins only">Admin</span>' : ""}</button>`
    )
    .join("");

  const accounts = params.loginAccounts ?? [];
  const anyOneClick = accounts.some((a) => a.demoPassword);
  const hintsHtml = accounts
    .map(
      (a) =>
        `<button type="button" class="acct-chip" data-user="${escapeHtml(a.username)}"${a.demoPassword ? ` data-pass="${escapeHtml(a.demoPassword)}"` : ""} onclick="useDemoAccount(this)">
          <strong>${escapeHtml(a.label)}</strong>
          <span class="badge ${a.role === "admin" ? "warn" : "neutral"}">${a.role === "admin" ? "Admin" : "Team member"}</span>
          <small>${escapeHtml(a.username)}</small>
        </button>`
    )
    .join("");

  const firstTab = params.tabs?.[0];
  const safeTitle = escapeHtml(params.title);
  const safeSubtitle = escapeHtml(params.subtitle);

  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%231f5fd6'/%3E%3Cpath d='M9 9h14v2.6h-4.6c.7.7 1.2 1.6 1.4 2.7H23v2.4h-3.2c-.4 2.5-2.3 4.2-5.4 4.5l5.9 5.8h-3.8l-6.1-6.1v-2.1h2.8c2.2 0 3.5-.8 3.9-2.1H9v-2.4h8.1c-.4-1.2-1.5-1.9-3.4-1.9H9V9z' fill='%23ffffff'/%3E%3C/svg%3E" />
  <title>${safeTitle}</title>
  <style>${SHELL_CSS}</style>
</head>
<body>
  <div id="authGate">
    <form id="loginForm" class="login-card" onsubmit="handleUiLogin(event)" novalidate>
      <h1>Sign in to ${safeTitle}</h1>
      <p class="sub">${safeSubtitle}</p>
      ${
        hintsHtml
          ? `<h2>${anyOneClick ? "Try it with a demo account" : "Demo accounts"}</h2><div class="acct-list">${hintsHtml}</div><div class="divider">or sign in with your username</div>`
          : ""
      }
      <div class="row">
        <label>Username<input id="loginUser" autocomplete="username" required /></label>
      </div>
      <div class="row">
        <label>Password<input id="loginPass" type="password" autocomplete="current-password" required /></label>
      </div>
      <div id="loginErr" class="login-err hidden" role="alert"></div>
      <button id="loginBtn" type="submit" style="width:100%;padding:11px;">Sign in</button>
    </form>
  </div>

  <div id="appShell" class="hidden">
    <aside class="sidebar">
      <div class="side-brand">
        <h1>${safeTitle}</h1>
        <div class="sub">${safeSubtitle}</div>
      </div>
      ${tabsHtml ? `<nav aria-label="${safeTitle}"><div class="side-section-title">Menu</div><div class="side-nav">${tabsHtml}</div></nav>` : ""}
      <nav id="sideMicroservices" aria-label="Other apps">
        <div class="side-section-title">Other apps</div>
        <div class="side-nav">
          ${isCloud ? `<a class="svc-link" href="/">← All Workspaces</a>` : ""}
          ${serviceLinksHtml}
        </div>
      </nav>
      <div class="user-box">
        <div class="user-box-top">
          <div id="uAvatar" class="avatar" aria-hidden="true">U</div>
          <div class="user-meta">
            <div id="uDisplay" class="name">Signed in</div>
            <div id="uName" class="uname"></div>
          </div>
        </div>
        <button class="ghost-dark" onclick="handleUiLogout(this)">Sign out</button>
      </div>
    </aside>

    <main class="main-area">
      <header class="topbar">
        <div>
          <h2 id="viewTitle">${escapeHtml(firstTab?.label ?? params.title)}</h2>
          <p id="viewDesc" class="view-desc">${escapeHtml(firstTab?.description ?? "")}</p>
        </div>
        <span class="test-mode" title="Every bank, card and customer here is simulated.">Test mode · no real money moves</span>
      </header>
      <div class="content">
        <section id="adminLock" class="card admin-lock hidden">
          <h3>Only admins can use this page</h3>
          <p class="hint" style="margin:6px auto 0;">You're signed in as a team member. Sign out and sign in with an admin account to change these settings.</p>
        </section>
        ${params.bodyHtml}
        <details class="inspector" id="devInspector">
          <summary>
            <span>Technical details for developers</span>
            <span id="inspectorMeta" class="out-meta"></span>
          </summary>
          <pre id="inspectorOut" class="out">The server's raw response to your last action appears here.</pre>
        </details>
      </div>
    </main>
  </div>

  <div id="toast-root" aria-live="polite"></div>

  <script>
    ${SHELL_WORDS_JS}
    ${SHELL_CLIENT_JS}
    ${params.scriptJs}
  </script>
</body>
</html>`;
}
