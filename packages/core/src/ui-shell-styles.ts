/**
 * Shared stylesheet for every dashboard rendered by `renderFintechShellHtml`.
 * Kept separate from the markup so each file stays focused on one concern.
 */
export const SHELL_CSS = `
    :root {
      --bg: #f6f7f9;
      --surface: #ffffff;
      --subtle: #f1f3f6;
      --border: #e3e6eb;
      --border-strong: #c9ced6;
      --ink: #121826;
      --ink-2: #374151;
      --muted: #5f6b7a;
      --primary: #1f5fd6;
      --primary-hover: #194fb4;
      --primary-soft: #edf3fd;
      --ok-ink: #11683f; --ok-bg: #e3f5ea;
      --warn-ink: #8a5300; --warn-bg: #fff3d6;
      --err-ink: #a5221c; --err-bg: #fde8e6;
      --danger: #c62f26; --danger-hover: #a5221c;
      --radius: 12px;
      --shadow: 0 1px 2px rgba(18, 24, 38, 0.06);
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", sans-serif; background: var(--bg); color: var(--ink); line-height: 1.5; -webkit-font-smoothing: antialiased; }
    .hidden { display: none !important; }
    :focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em; background: var(--subtle); padding: 1px 5px; border-radius: 5px; }

    /* Sign-in */
    #authGate { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; background: #eef1f5; }
    .login-card { width: 100%; max-width: 420px; background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 28px; box-shadow: 0 12px 32px rgba(18, 24, 38, 0.08); }
    .login-card h1 { margin: 0 0 4px; font-size: 21px; letter-spacing: -0.01em; }
    .login-card .sub { margin: 0 0 18px; font-size: 13.5px; color: var(--muted); }
    .login-card h2 { margin: 0 0 8px; font-size: 13px; font-weight: 600; color: var(--ink-2); }
    .acct-list { display: grid; gap: 8px; margin-bottom: 18px; }
    .acct-chip { background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); border-radius: 10px; padding: 10px 12px; text-align: left; display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; cursor: pointer; font-weight: 400; white-space: normal; }
    .acct-chip:hover:not(:disabled) { border-color: var(--primary); background: var(--primary-soft); }
    .acct-chip strong { font-size: 13.5px; }
    .acct-chip small { grid-column: 1 / -1; font-size: 12px; color: var(--muted); }
    .divider { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); margin: 4px 0 14px; }
    .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--border); }
    .login-err { background: var(--err-bg); color: var(--err-ink); border-radius: 8px; padding: 9px 12px; font-size: 13px; margin-bottom: 12px; }

    /* App frame */
    #appShell { display: grid; grid-template-columns: 240px 1fr; min-height: 100vh; }
    @media (max-width: 860px) { #appShell { grid-template-columns: 1fr; } aside.sidebar { position: static; height: auto; } }
    aside.sidebar { background: #131a2a; color: #dfe4ec; padding: 18px 12px; display: flex; flex-direction: column; gap: 18px; position: sticky; top: 0; height: 100vh; overflow-y: auto; }
    .side-brand { padding: 0 8px; }
    .side-brand h1 { margin: 0; font-size: 15px; font-weight: 700; color: #ffffff; }
    .side-brand .sub { font-size: 12px; color: #9aa5b5; margin-top: 3px; }
    .side-section-title { font-size: 12px; font-weight: 600; color: #8792a3; padding: 0 10px; margin-bottom: 6px; }
    .side-nav { display: flex; flex-direction: column; gap: 2px; }
    .side-tab, .svc-link { display: flex; align-items: center; justify-content: space-between; width: 100%; text-align: left; background: transparent; color: #cfd6e1; border: none; border-radius: 8px; padding: 8px 10px; font-size: 13.5px; font-weight: 500; text-decoration: none; cursor: pointer; }
    .side-tab:hover:not(:disabled), .svc-link:hover { background: rgba(255, 255, 255, 0.07); color: #ffffff; }
    .side-tab.active, .svc-link.active { background: rgba(255, 255, 255, 0.12); color: #ffffff; font-weight: 600; box-shadow: inset 3px 0 0 #6ea2ff; }
    .lock { font-size: 11px; color: #f2c46b; font-weight: 500; }
    .user-box { margin-top: auto; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    .user-box-top { display: flex; align-items: center; gap: 10px; }
    .avatar { width: 32px; height: 32px; border-radius: 999px; background: #2b3a57; color: #fff; font-weight: 700; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .user-meta { min-width: 0; }
    .user-meta .name { font-size: 13px; font-weight: 600; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .user-meta .uname { font-size: 12px; color: #9aa5b5; }

    .main-area { display: flex; flex-direction: column; min-width: 0; }
    .topbar { background: var(--surface); border-bottom: 1px solid var(--border); padding: 14px 28px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    .topbar h2 { margin: 0; font-size: 18px; font-weight: 650; }
    .topbar .view-desc { margin: 2px 0 0; font-size: 13px; color: var(--muted); }
    .test-mode { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: var(--warn-ink); background: var(--warn-bg); border: 1px solid #f1d58f; padding: 4px 10px; border-radius: 999px; }
    .content { max-width: 1120px; width: 100%; margin: 22px auto; padding: 0 24px 48px; }

    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; margin-bottom: 20px; }
    .kpi-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px 18px; box-shadow: var(--shadow); }
    .kpi-label { font-size: 13px; color: var(--muted); font-weight: 500; }
    .kpi-value { font-size: 22px; font-weight: 700; color: var(--ink); margin-top: 4px; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
    .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }

    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); gap: 18px; }
    @media (max-width: 560px) { .grid { grid-template-columns: 1fr; } }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 20px; box-shadow: var(--shadow); margin-bottom: 18px; }
    .card h3 { margin: 0 0 4px; font-size: 16px; font-weight: 650; color: var(--ink); }
    .card h4 { margin: 18px 0 8px; font-size: 14px; font-weight: 650; color: var(--ink); }
    .hint { margin: 0 0 14px; font-size: 13.5px; color: var(--muted); max-width: 72ch; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; align-items: flex-start; }
    .row:has(> label) > button { margin-top: 24px; }
    .row.between, .row.between > button { align-items: center; margin-top: 0; }
    .between { justify-content: space-between; align-items: center; }
    label { display: flex; flex-direction: column; font-size: 13px; font-weight: 500; color: var(--ink-2); gap: 5px; flex: 1; min-width: 150px; }
    .field-help { font-size: 12px; color: var(--muted); font-weight: 400; }
    input, select { background: var(--surface); color: var(--ink); border: 1px solid var(--border-strong); border-radius: 8px; padding: 9px 11px; font-size: 14px; font-family: inherit; }
    input:focus, select:focus { outline: none; border-color: var(--primary); box-shadow: 0 0 0 3px rgba(31, 95, 214, 0.15); }
    .money { position: relative; display: flex; align-items: center; }
    .money::before { content: "₹"; position: absolute; left: 11px; color: var(--muted); font-size: 14px; }
    .money input { padding-left: 24px; width: 100%; font-variant-numeric: tabular-nums; }
    input.input-invalid, select.input-invalid { border-color: var(--danger); box-shadow: 0 0 0 3px rgba(198, 47, 38, 0.12); }
    .field-err { font-size: 12px; color: var(--err-ink); font-weight: 500; }
    button { background: var(--primary); color: #ffffff; border: 1px solid transparent; border-radius: 8px; padding: 9px 14px; font-size: 13.5px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 7px; transition: background 140ms ease; white-space: nowrap; font-family: inherit; }
    button:hover:not(:disabled) { background: var(--primary-hover); }
    button:disabled { opacity: 0.6; cursor: wait; }
    button.secondary { background: var(--surface); color: var(--ink-2); border-color: var(--border-strong); }
    button.secondary:hover:not(:disabled) { background: var(--subtle); color: var(--ink); }
    button.danger { background: var(--danger); color: #ffffff; }
    button.danger:hover:not(:disabled) { background: var(--danger-hover); }
    button.small { padding: 5px 10px; font-size: 12.5px; }
    button.ghost-dark { background: rgba(255,255,255,0.08); color: #e2e8f0; width: 100%; font-size: 12.5px; padding: 7px 10px; }
    button.ghost-dark:hover:not(:disabled) { background: rgba(255,255,255,0.16); }

    /* Numbered how-to steps (only where the order matters) */
    ol.steps { margin: 0 0 16px; padding-left: 20px; font-size: 13.5px; color: var(--ink-2); }
    ol.steps li { margin-bottom: 4px; }

    /* Tables */
    .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    th { text-align: left; background: var(--subtle); color: var(--muted); font-weight: 600; font-size: 12.5px; padding: 10px 12px; border-bottom: 1px solid var(--border); }
    td { padding: 10px 12px; border-bottom: 1px solid var(--border); color: var(--ink); }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    tr:last-child td { border-bottom: none; }
    td.empty { color: var(--muted); text-align: center; padding: 22px 12px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
    .muted { color: var(--muted); }

    /* Status, notices, toasts */
    .badge { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; }
    .badge.ok { background: var(--ok-bg); color: var(--ok-ink); }
    .badge.warn { background: var(--warn-bg); color: var(--warn-ink); }
    .badge.err { background: var(--err-bg); color: var(--err-ink); }
    .badge.neutral { background: var(--subtle); color: var(--ink-2); }
    .spinner { width: 13px; height: 13px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: spin 650ms linear infinite; display: inline-block; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .action-result:empty { display: none; }
    .notice { margin-top: 14px; border-radius: 10px; padding: 12px 14px; font-size: 13.5px; border: 1px solid; }
    .notice.ok { background: #f3fbf6; border-color: #b9e3c9; color: var(--ok-ink); }
    .notice.err { background: #fff6f5; border-color: #f3c0bb; color: var(--err-ink); }
    .notice.info { background: var(--primary-soft); border-color: #c6d8f7; color: #173f8a; }
    .notice strong { display: block; font-size: 14px; }
    .notice p { margin: 4px 0 0; color: var(--ink-2); }
    .notice dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 10px 0 0; color: var(--ink); }
    .notice dt { color: var(--muted); }
    .notice dd { margin: 0; font-variant-numeric: tabular-nums; word-break: break-all; }
    .admin-lock { text-align: center; padding: 40px 20px; }
    .admin-lock h3 { font-size: 17px; }

    details.inspector { margin-top: 20px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 16px; }
    details.inspector summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--muted); display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    pre.out { background: #131a2a; color: #e2e8f0; border-radius: 8px; padding: 12px 14px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; overflow-x: auto; max-height: 320px; margin: 10px 0 0; white-space: pre-wrap; }
    pre.out.paper { background: #fffdf7; color: var(--ink); border: 1px solid var(--border); }
    .out-meta { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); }
    #toast-root { position: fixed; bottom: 24px; right: 24px; z-index: 50; display: flex; flex-direction: column; gap: 8px; pointer-events: none; max-width: 360px; }
    .toast { background: #131a2a; color: #ffffff; padding: 10px 14px; border-radius: 10px; font-size: 13.5px; font-weight: 500; box-shadow: 0 10px 26px rgba(18, 24, 38, 0.22); border-left: 4px solid #6ea2ff; opacity: 0; transform: translateY(6px); transition: opacity 180ms ease, transform 180ms ease; }
    .toast.show { opacity: 1; transform: translateY(0); }
    .toast.ok { border-left-color: #3fb574; }
    .toast.err { border-left-color: #f06a5f; }
    @media (prefers-reduced-motion: reduce) { .toast, button { transition: none; } .spinner { animation-duration: 1.6s; } }
`;
