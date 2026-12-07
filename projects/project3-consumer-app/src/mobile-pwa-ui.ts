import { DEVICE_SIGNING_CLIENT_JS } from "./device-signing-client.ts";
import { MOBILE_APP_SCRIPT } from "./mobile-pwa-script.ts";

/**
 * Project 3 — Customer UPI app (`GET /mobile` + `GET /manifest.webmanifest`).
 *
 * Works like a real UPI app: one-time setup (mobile number, SMS code, UPI PIN), then pay a
 * UPI ID, phone number, QR code or bank account; review before paying; clear success,
 * pending and failure screens; payment history; incoming money requests; AutoPay approvals.
 * Large tap targets, screen-reader announcements and "honest pending" when the network drops.
 */

export interface MobileMandateApprovalItem {
  id: string;
  merchantName: string;
  umrn: string;
  maxAmountPaise: number;
  frequency: string;
  state: "PENDING_APPROVAL" | "ACTIVE" | "PAUSED" | "REVOKED";
  updatedAt: string;
}

/**
 * Returns the Web App Manifest JSON for installing the customer app on a phone.
 */
export function buildConsumerPwaManifest(): Record<string, unknown> {
  return {
    name: "Fintech UPI",
    short_name: "UPI Pay",
    start_url: "./mobile",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#1f5fd6",
    description: "Pay anyone with UPI, approve AutoPay and see every payment's real status.",
  };
}

/**
 * Renders the customer app shell (`GET /mobile`).
 */
export function renderConsumerMobilePwaHtml(): string {
  return `<!doctype html>
<html lang="en-IN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <link rel="manifest" href="./manifest.webmanifest" />
  <meta name="theme-color" content="#1f5fd6" />
  <title>UPI Pay</title>
  <style>
    :root { --bg:#e9edf2; --surface:#ffffff; --ink:#121826; --muted:#5f6b7a; --accent:#1f5fd6; --ok:#11683f; --warn:#8a5300; --err:#a5221c; --border:#d5dae2; --soft:#f3f5f8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); display:flex; justify-content:center; min-height:100vh; }
    .phone { width:100%; max-width:420px; background:var(--surface); min-height:100vh; display:flex; flex-direction:column; }
    @media (min-width: 480px) { body { padding:16px; } .phone { min-height:calc(100vh - 32px); border-radius:24px; box-shadow:0 10px 30px rgba(18,24,38,.12); overflow:hidden; } }
    .hdr { display:flex; justify-content:space-between; align-items:center; padding:16px 18px 10px; }
    .hdr h1 { font-size:19px; margin:0; }
    .hdr .who { font-size:12.5px; color:var(--muted); }
    .chip { display:inline-block; font-size:12.5px; background:var(--soft); border-radius:999px; padding:4px 10px; margin-top:4px; }
    .test { font-size:11.5px; font-weight:600; color:var(--warn); background:#fff3d6; border-radius:999px; padding:3px 9px; }
    main { flex:1; padding:6px 18px 18px; overflow-y:auto; }
    .view { display:none; } .view.active { display:block; }
    h2 { font-size:17px; margin:8px 0 4px; }
    .lead { font-size:14px; color:var(--muted); margin:0 0 14px; }
    label { display:block; font-size:13.5px; font-weight:600; margin:14px 0 6px; }
    input, select { width:100%; min-height:50px; padding:10px 14px; font-size:17px; border:1px solid var(--border); border-radius:12px; font-family:inherit; background:#fff; }
    input:focus, select:focus, button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
    .amount { font-size:36px; font-weight:700; text-align:center; border:none; border-bottom:2px solid var(--border); border-radius:0; font-variant-numeric:tabular-nums; }
    .help { font-size:12.5px; color:var(--muted); margin-top:6px; }
    .cta { width:100%; min-height:54px; margin-top:18px; border:0; border-radius:14px; background:var(--accent); color:#fff; font-size:16.5px; font-weight:700; cursor:pointer; font-family:inherit; }
    .cta:disabled { opacity:.6; cursor:wait; }
    .ghost { background:transparent; color:var(--accent); border:1px solid var(--border); }
    .err { margin-top:12px; padding:12px 14px; border-radius:12px; background:#fff6f5; color:var(--err); font-size:14px; border:1px solid #f3c0bb; }
    .actions { display:grid; grid-template-columns:repeat(2,1fr); gap:10px; margin:12px 0 18px; }
    .act { min-height:84px; border:1px solid var(--border); border-radius:14px; background:#fff; font-size:14px; font-weight:600; cursor:pointer; display:flex; flex-direction:column; align-items:flex-start; justify-content:flex-end; padding:12px; gap:4px; text-align:left; font-family:inherit; color:var(--ink); }
    .act span { font-size:22px; }
    .list { display:flex; flex-direction:column; gap:8px; }
    .item { border:1px solid var(--border); border-radius:12px; padding:12px; }
    .item .top { display:flex; justify-content:space-between; gap:8px; align-items:center; }
    .item .sub { font-size:12.5px; color:var(--muted); margin-top:4px; }
    .item .btns { display:flex; gap:8px; margin-top:10px; }
    .mbtn { min-height:48px; padding:8px 14px; border-radius:10px; border:0; background:var(--accent); color:#fff; font-weight:700; cursor:pointer; font-size:14px; font-family:inherit; }
    .mbtn.alt { background:var(--soft); color:var(--ink); }
    .badge { font-size:12px; font-weight:700; padding:3px 9px; border-radius:999px; white-space:nowrap; }
    .badge.ok { background:#e3f5ea; color:var(--ok); } .badge.warn { background:#fff3d6; color:var(--warn); } .badge.err { background:#fde8e6; color:var(--err); } .badge.neutral { background:var(--soft); color:var(--muted); }
    .empty { text-align:center; color:var(--muted); font-size:14px; padding:24px 8px; }
    .review { background:var(--soft); border-radius:14px; padding:16px; text-align:center; }
    .review .big { font-size:32px; font-weight:700; margin:6px 0; font-variant-numeric:tabular-nums; }
    .review .to { font-size:15px; font-weight:600; }
    .review .from { font-size:13px; color:var(--muted); margin-top:8px; }
    .result { text-align:center; padding-top:20px; }
    .circle { width:72px; height:72px; border-radius:50%; margin:0 auto 14px; display:flex; align-items:center; justify-content:center; color:#fff; font-size:34px; font-weight:700; }
    .result h2 { font-size:21px; }
    .result p { color:var(--muted); font-size:14.5px; margin:6px 0 0; }
    dl { display:grid; grid-template-columns:auto 1fr; gap:8px 14px; text-align:left; font-size:14px; margin:18px 0 0; padding:14px; background:var(--soft); border-radius:12px; }
    dt { color:var(--muted); } dd { margin:0; word-break:break-all; }
    .tabs { display:grid; grid-template-columns:repeat(4,1fr); border-top:1px solid var(--border); background:#fff; position:sticky; bottom:0; }
    .tabs button { min-height:58px; border:0; background:none; font-size:12.5px; font-weight:600; color:var(--muted); cursor:pointer; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px; font-family:inherit; }
    .tabs button span { font-size:19px; }
    .tabs button.active { color:var(--accent); }
    .back { border:0; background:none; color:var(--accent); font-size:15px; font-weight:600; padding:6px 0; cursor:pointer; font-family:inherit; }
    .steps { font-size:12.5px; color:var(--muted); font-weight:600; margin:4px 0 6px; }
    .toastm { position:fixed; left:50%; transform:translateX(-50%); bottom:84px; background:#131a2a; color:#fff; padding:12px 16px; border-radius:12px; font-size:14px; max-width:360px; width:calc(100% - 40px); text-align:center; z-index:9; }
    .hidden { display:none !important; }
  </style>
</head>
<body>
  <div class="phone" aria-label="UPI Pay">
    <header class="hdr">
      <div>
        <h1 id="hello">UPI Pay</h1>
        <div id="myVpa" class="chip hidden" title="Your UPI ID"></div>
      </div>
      <span class="test" title="Every bank and payment here is simulated">Test mode</span>
    </header>

    <main>
      <!-- Setup -->
      <section id="view-setup1" class="view">
        <div class="steps">Step 1 of 3</div>
        <h2>Verify your mobile number</h2>
        <p class="lead">We'll send a 6-digit code by SMS to the number linked to your bank account.</p>
        <label for="suName">Your name</label><input id="suName" value="Anita Sharma" autocomplete="name" />
        <label for="suMobile">Mobile number</label><input id="suMobile" inputmode="numeric" maxlength="10" value="9876543210" autocomplete="tel-national" />
        <button class="cta" id="suSend">Send code</button>
        <div id="suErr1" class="err hidden" role="alert"></div>
      </section>
      <section id="view-setup2" class="view">
        <div class="steps">Step 2 of 3</div>
        <h2>Enter the code</h2>
        <p class="lead" id="suSentTo"></p>
        <label for="suOtp">6-digit code</label><input id="suOtp" inputmode="numeric" maxlength="6" autocomplete="one-time-code" />
        <p class="help">Test mode: the code is always 123456.</p>
        <button class="cta" id="suVerify">Verify</button>
        <button class="back" id="suBack">Change number</button>
        <div id="suErr2" class="err hidden" role="alert"></div>
      </section>
      <section id="view-setup3" class="view">
        <div class="steps">Step 3 of 3</div>
        <h2>Set your UPI PIN</h2>
        <p class="lead">You'll enter this PIN to approve every payment. Don't share it with anyone, not even bank staff.</p>
        <label for="suPin">New 4-digit UPI PIN</label><input id="suPin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" />
        <label for="suPin2">Enter it again</label><input id="suPin2" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" />
        <button class="cta" id="suFinish">Finish setup</button>
        <div id="suErr3" class="err hidden" role="alert"></div>
      </section>

      <!-- Home -->
      <section id="view-home" class="view">
        <h2>Pay</h2>
        <div class="actions">
          <button class="act" data-pay="VPA"><span aria-hidden="true">@</span>To UPI ID</button>
          <button class="act" data-pay="MOBILE"><span aria-hidden="true">☏</span>To phone number</button>
          <button class="act" data-pay="QR"><span aria-hidden="true">▦</span>Scan QR code</button>
          <button class="act" data-pay="BANK_IFSC"><span aria-hidden="true">🏦</span>To bank account</button>
        </div>
        <h2>Recent</h2>
        <div id="homeRecent" class="list"></div>
      </section>

      <!-- Pay -->
      <section id="view-pay" class="view">
        <button class="back" data-go="home">← Back</button>
        <h2 id="payTitle">Pay to UPI ID</h2>
        <label for="payTarget" id="payTargetLabel">UPI ID</label>
        <input id="payTarget" autocomplete="off" />
        <div id="ifscWrap" class="hidden"><label for="payIfsc">IFSC code</label><input id="payIfsc" autocomplete="off" style="text-transform:uppercase" /></div>
        <p id="payHelp" class="help"></p>
        <label for="payAmt">Amount</label>
        <input id="payAmt" class="amount" inputmode="decimal" placeholder="₹0" aria-label="Amount in rupees" />
        <label for="payNote">Note (optional)</label><input id="payNote" maxlength="40" placeholder="What's it for?" />
        <button class="cta" id="payNext">Continue</button>
        <div id="payErr" class="err hidden" role="alert"></div>
      </section>

      <!-- Confirm with PIN -->
      <section id="view-confirm" class="view">
        <button class="back" data-go="pay">← Edit</button>
        <div class="review" aria-live="polite">
          <div class="help" style="margin:0;">You're paying</div>
          <div class="big" id="cfAmt"></div>
          <div class="to" id="cfTo"></div>
          <div class="from" id="cfFrom"></div>
        </div>
        <label for="cfPin">Enter UPI PIN to pay</label>
        <input id="cfPin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" />
        <p class="help">Test PIN: the one you set during setup.</p>
        <button class="cta" id="cfPay">Pay</button>
        <div id="cfErr" class="err hidden" role="alert"></div>
      </section>

      <!-- Result -->
      <section id="view-result" class="view">
        <div class="result" role="status" aria-live="assertive">
          <div id="rsIcon" class="circle"></div>
          <h2 id="rsTitle"></h2>
          <p id="rsText"></p>
          <dl id="rsList"></dl>
        </div>
        <button class="cta" data-go="home">Done</button>
        <button class="cta ghost" id="rsCheck">Check status</button>
      </section>

      <!-- History -->
      <section id="view-history" class="view">
        <h2>Payments</h2>
        <p class="lead">Payments from this phone. A pending payment updates when you check its status. Don't pay again while it's pending.</p>
        <div id="historyList" class="list"></div>
      </section>

      <!-- Requests -->
      <section id="view-requests" class="view">
        <h2>Money requests</h2>
        <p class="lead">When someone requests money, it appears here. Only pay people you know.</p>
        <div id="requestList" class="list"></div>
        <button class="cta ghost" id="rqSimulate">Get a test request from a shop</button>
      </section>

      <!-- AutoPay -->
      <section id="view-mandates" class="view">
        <h2>AutoPay</h2>
        <p class="lead">Subscriptions that charge you automatically. You'll get a reminder 24 hours before each charge.</p>
        <div id="mandateList" class="list"></div>
      </section>
    </main>

    <div id="toast" class="toastm hidden" role="status" aria-live="polite"></div>
    <nav id="tabs" class="tabs hidden" aria-label="App sections">
      <button data-view="home" class="active"><span aria-hidden="true">₹</span>Pay</button>
      <button data-view="history"><span aria-hidden="true">≡</span>History</button>
      <button data-view="requests"><span aria-hidden="true">⇅</span>Requests</button>
      <button data-view="mandates"><span aria-hidden="true">↻</span>AutoPay</button>
    </nav>
  </div>

  <script>
    const base = window.location.pathname.startsWith("/p3/") ? "/p3" : "";
    ${DEVICE_SIGNING_CLIENT_JS}
    ${MOBILE_APP_SCRIPT}
  </script>
</body>
</html>`;
}
