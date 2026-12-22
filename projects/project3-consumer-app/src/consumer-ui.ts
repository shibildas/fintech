import { demoPasswordFor, renderFintechShellHtml } from "@fintech/core";
import { CONSUMER_CONSOLE_SCRIPT } from "./consumer-ui-script.ts";

/**
 * Project 3 — UPI app operations console: the customer app in a phone frame, fraud checks
 * with safe rule testing, and the dispute desk.
 */
export function renderConsumerUiHtml(): string {
  return renderFintechShellHtml({
    title: "UPI App & Risk",
    subtitle: "Run the customer UPI app and keep its payments safe.",
    activePort: 3003,
    tabs: [
      {
        id: "phone",
        label: "Customer app",
        description: "The app your customers use, running here in a phone frame.",
      },
      {
        id: "risk",
        label: "Fraud checks",
        description: "See how a payment would be scored and test new rules safely.",
        adminOnly: true,
      },
      {
        id: "disputes",
        label: "Disputes",
        description: "Handle customer complaints about payments that went wrong.",
        adminOnly: true,
      },
    ],
    loginAccounts: [
      {
        username: "anita.user",
        role: "user",
        label: "Support team member",
        demoPassword: demoPasswordFor("P3_USER_PASSWORD", "ConsUser#2026"),
      },
      {
        username: "risk.admin",
        role: "admin",
        label: "Risk and disputes admin",
        demoPassword: demoPasswordFor("P3_ADMIN_PASSWORD", "RiskAdmin#2026"),
      },
    ],
    bodyHtml: `
      <section id="view-phone" class="view-pane">
        <div class="grid" style="grid-template-columns: minmax(300px, 400px) 1fr; align-items:start;">
          <iframe src="./mobile" title="Customer UPI app" style="width:100%;height:760px;border:10px solid #131a2a;border-radius:36px;background:#fff;"></iframe>
          <div class="card">
            <h3>Try the customer app</h3>
            <ol class="steps">
              <li>Set up: verify the mobile number (test code <code>123456</code>) and choose a UPI PIN.</li>
              <li>Pay someone: tap <strong>To UPI ID</strong> and pay <code>shop@psp2</code>.</li>
              <li>Get a money request in <strong>Requests</strong>, then pay or decline it.</li>
              <li>Approve a subscription in <strong>AutoPay</strong>.</li>
            </ol>
            <p class="hint">Each phone gets its own Ed25519 signing key during setup. The private key never leaves the phone, and every payment is signed with it.</p>
            <p class="hint"><a href="./mobile" target="_blank" rel="noopener">Open the app in its own tab</a>, or on your phone, to install it.</p>
            <h4>What happens when a phone loses signal</h4>
            <p class="hint">Turn this on, pay from the app, and you'll see an honest "pending" screen instead of a false failure. Turn it off and check the payment's status to see it settle. Admins only.</p>
            <div class="row">
              <button class="secondary" onclick="toggleAirplane(this, true)">Cut the phone's connection</button>
              <button class="secondary" onclick="toggleAirplane(this, false)">Restore it</button>
            </div>
          </div>
        </div>
      </section>

      <section id="view-risk" class="view-pane hidden">
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">Last decision</div><div class="kpi-value" id="kpiRiskDec">—</div><div class="kpi-sub">From "Check a payment"</div></div>
          <div class="kpi-card"><div class="kpi-label">New rules agree with current</div><div class="kpi-value" id="kpiShdAgree">—</div><div class="kpi-sub" id="kpiShdTotal">Run a rule test to see</div></div>
        </div>
        <div class="card">
          <h3>Check a payment</h3>
          <p class="hint">Every payment gets a risk score in under 100 ms. Low scores go through, medium scores need an extra check (like OTP), high scores are blocked.</p>
          <div class="row">
            <label>Paying to<input id="rPayee" value="unknown@psp2" /></label>
            <label>Amount<span class="money"><input id="rAmt" inputmode="decimal" value="6000" /></span></label>
            <label>First payment to this person?<select id="rNew"><option value="yes">Yes</option><option value="no">No</option></select></label>
            <button onclick="scoreRisk(this)">Check payment</button>
          </div>
        </div>
        <div class="card">
          <h3>Test new rules before switching</h3>
          <ol class="steps">
            <li><strong>Test</strong> runs the stricter rules alongside today's rules on 100 sample payments. Customers aren't affected.</li>
            <li><strong>Switch</strong> makes the stricter rules live once you're happy with the difference.</li>
          </ol>
          <div class="row">
            <button onclick="runShadow100(this)">1. Test on 100 payments</button>
            <button class="secondary" onclick="promoteShadow(this)">2. Switch to the new rules</button>
          </div>
        </div>
        <div class="card">
          <h3>If the fraud check is slow</h3>
          <p class="hint">Turn on to act as if the fraud engine timed out. Payments then use the safe fallback: small amounts go through, large ones need an extra check.</p>
          <div class="row">
            <button class="danger" onclick="toggleRiskFallback(this, true)">Simulate a slow fraud check</button>
            <button class="secondary" onclick="toggleRiskFallback(this, false)">Back to normal</button>
          </div>
        </div>
      </section>

      <section id="view-disputes" class="view-pane hidden">
        <div class="card">
          <h3>Open a dispute</h3>
          <p class="hint">Use this when a customer says money left their account but didn't reach the person they paid. You must resolve it within 24 hours.</p>
          <div class="row">
            <label>UPI reference (RRN)<input id="dRrn" value="632810000999" inputmode="numeric" maxlength="12" /><span class="field-help">12 digits, from the customer's receipt</span></label>
            <label>Amount<span class="money"><input id="dAmt" inputmode="decimal" value="500" /></span></label>
            <button onclick="openDispute(this)">Open dispute</button>
          </div>
        </div>
        <div id="disputeCard" class="card hidden">
          <div class="row between"><h3>Dispute <span id="dIdLabel" class="mono"></span></h3><span id="dState"></span></div>
          <p class="hint">Choose what happened next.</p>
          <div class="row">
            <button onclick="fireReversal(this)">The bank returned the money</button>
            <button class="danger" onclick="escalateDispute(this)">Escalate to NPCI</button>
            <button class="secondary" onclick="downloadCaseFile(this)">Download case file</button>
          </div>
        </div>
        <div class="card">
          <h3>NPCI UDIR dispute &amp; auto-adjustment</h3>
          <p class="hint">Raise a standardized UDIR case by reason code, walk through representment, or approve an idempotent BankCore credit adjustment.</p>
          <div class="row">
            <label>UDIR reason code<select id="udirCode">
              <option value="U005">U005 — Debited, beneficiary not credited (24h TAT)</option>
              <option value="U010">U010 — Duplicate debit (24h TAT)</option>
              <option value="T1">T1 — Remitter bank timeout (24h TAT)</option>
              <option value="T2">T2 — Beneficiary bank timeout (24h TAT)</option>
              <option value="B1">B1 — Goods/services not delivered (120h TAT)</option>
            </select></label>
            <label>UPI reference (RRN)<input id="udirRrn" placeholder="From the customer's receipt" autocomplete="off" /><span class="field-help">Must match a real payment. Pay from the customer app first.</span></label>
            <label>Amount<span class="money"><input id="udirAmt" inputmode="decimal" value="500" /></span></label>
            <button class="secondary" onclick="useLatestUdirPayment(this)">Use latest payment</button>
            <button onclick="raiseUdirCase(this)">Raise UDIR case</button>
          </div>
          <div id="udirActions" class="hidden" style="margin-top:12px;">
            <div class="row between"><strong>Case <span id="udirCaseId" class="mono"></span></strong><span id="udirState"></span></div>
            <div class="row" style="margin-top:8px;">
              <button class="secondary" onclick="moveUdirState(this, 'UNDER_REVIEW')">1. Move to review</button>
              <button class="secondary" onclick="moveUdirState(this, 'REPRESENTMENT')">2. Representment</button>
              <button onclick="approveUdirCase(this)">Approve &amp; settle adjustment</button>
            </div>
          </div>
        </div>
      </section>`,
    scriptJs: CONSUMER_CONSOLE_SCRIPT,
  });
}
