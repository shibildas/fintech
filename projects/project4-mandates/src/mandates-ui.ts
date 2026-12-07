import { demoPasswordFor, renderFintechShellHtml } from "@fintech/core";
import { MANDATES_UI_SCRIPT } from "./mandates-ui-script.ts";

/**
 * Project 4 — AutoPay & Billing dashboard: mandates (UPI AutoPay and e-NACH), monthly
 * subscriptions with the RBI 24-hour reminder rule, failed-payment recovery, invoices and
 * reports, plus a test clock to move time forward.
 */
export function renderMandatesUiHtml(): string {
  return renderFintechShellHtml({
    title: "AutoPay & Billing",
    subtitle: "Charge customers every month with their permission, the RBI way.",
    activePort: 3004,
    tabs: [
      {
        id: "mandates",
        label: "Mandates",
        description: "A customer's standing permission to charge their account up to a limit.",
      },
      {
        id: "subs",
        label: "Subscriptions",
        description: "Monthly plans charged against a mandate.",
      },
      {
        id: "dunning",
        label: "Failed payments",
        description: "Recover charges that failed, with automatic retries and a pay-now link.",
      },
      {
        id: "invoices",
        label: "Invoices & reports",
        description: "Tax invoices, bank debit files and revenue checks.",
      },
    ],
    loginAccounts: [
      {
        username: "billing.user",
        role: "user",
        label: "Billing team member",
        demoPassword: demoPasswordFor("P4_USER_PASSWORD", "MandUser#2026"),
      },
      {
        username: "billing.admin",
        role: "admin",
        label: "Billing admin (can move the test clock)",
        demoPassword: demoPasswordFor("P4_ADMIN_PASSWORD", "MandAdmin#2026"),
      },
    ],
    bodyHtml: `
      <div class="card">
        <div class="row between" style="margin:0;">
          <div><h3>Test clock</h3><p class="hint" style="margin:0;">Billing follows this clock, not your computer's. Move it forward to reach the next billing date. Admins only.</p></div>
          <strong id="clockBadge" style="font-size:16px;">Loading…</strong>
        </div>
        <div class="row" style="margin:12px 0 0;">
          <button class="secondary small" onclick="advanceClock(this, { hours: 10 })">+10 hours</button>
          <button class="secondary small" onclick="advanceClock(this, { days: 1 })">+1 day</button>
          <button class="secondary small" onclick="advanceClock(this, { days: 3 })">+3 days</button>
          <button class="secondary small" onclick="advanceClock(this, { days: 7 })">+7 days</button>
          <button class="secondary small" onclick="advanceClock(this, { setIso: '2026-01-31T04:30:00.000Z' })">Reset to 31 Jan 2026</button>
        </div>
      </div>

      <section id="view-mandates" class="view-pane">
        <div class="card">
          <h3>Set up a mandate</h3>
          <p class="hint">The customer approves once with their UPI PIN (UPI AutoPay) or a bank OTP (e-NACH). The bank then gives the mandate a reference number (UMRN).</p>
          <div class="row">
            <label>How the customer pays<select id="mRail" onchange="syncRailHelp()"><option value="UPI_AUTOPAY">UPI AutoPay</option><option value="E_NACH">e-NACH (bank account)</option></select></label>
            <label><span id="mCredLabel">Customer's UPI PIN</span><input id="mCred" type="password" inputmode="numeric" maxlength="6" autocomplete="off" /><span id="mCredHelp" class="field-help">Test PIN: 1234</span></label>
            <button onclick="createAndAuthMandate(this)">Set up mandate</button>
          </div>
        </div>
        <div class="card">
          <div class="row between"><h3>Mandates</h3><button class="secondary" onclick="loadSavedState(this)">Refresh</button></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Mandate</th><th>Type</th><th>Reference (UMRN)</th><th class="num">Up to per charge</th><th>Status</th><th></th></tr></thead>
              <tbody id="mandateTableBody"><tr><td colspan="6" class="empty">Loading mandates…</td></tr></tbody>
            </table>
          </div>
          <div id="reauthBox" class="hidden" style="margin-top:14px;">
            <h4>Customer approval for the new limit</h4>
            <p class="hint">Raising a limit needs the customer to approve again with their <span id="reauthCredName">UPI PIN</span>.</p>
            <div class="row">
              <label>Customer's PIN or OTP<input id="reauthCred" type="password" inputmode="numeric" maxlength="6" autocomplete="off" /></label>
              <button onclick="confirmCapReauth(this)">Approve new limit</button>
            </div>
          </div>
        </div>
      </section>

      <section id="view-subs" class="view-pane hidden">
        <div class="card">
          <h3>Start a subscription</h3>
          <p class="hint">Pro Monthly, ₹499 on the 31st of every month. In shorter months it bills on the last day (28 Feb, 30 Apr).</p>
          <div class="row">
            <label>Charge using mandate<select id="subMandate"></select></label>
            <button onclick="createSub(this)">Start subscription</button>
          </div>
        </div>
        <div class="card">
          <div class="row between"><h3>Subscriptions</h3><button class="secondary" onclick="loadSavedState(this)">Refresh</button></div>
          <ol class="steps">
            <li><strong>Send reminder</strong>: RBI rules say the customer must be told at least 24 hours before a charge.</li>
            <li>Move the test clock forward a day.</li>
            <li><strong>Charge</strong> the customer. Charging too early is blocked.</li>
          </ol>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Subscription</th><th>Bills on</th><th>Next charge</th><th>Status</th><th></th></tr></thead>
              <tbody id="subTableBody"><tr><td colspan="5" class="empty">Loading subscriptions…</td></tr></tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="view-dunning" class="view-pane hidden">
        <div class="card">
          <h3>Recover a failed charge</h3>
          <ol class="steps">
            <li><strong>Simulate a failure</strong>: the customer's bank says there isn't enough money. The subscription becomes overdue.</li>
            <li>The charge is retried automatically on day 1, 3 and 7. Move the test clock, then <strong>run due retries</strong>.</li>
            <li>Or the customer pays straight away with the <strong>pay-now link</strong> we sent them.</li>
          </ol>
          <div class="row">
            <label>Subscription<select id="dunSub"></select></label>
          </div>
          <div class="row">
            <button class="danger" onclick="triggerSoftFail(this)">1. Simulate "not enough money"</button>
            <button class="secondary" onclick="processDueRetries(this)">2. Run due retries</button>
            <button onclick="payNowRecover(this)">3. Customer pays by card</button>
          </div>
        </div>
      </section>

      <section id="view-invoices" class="view-pane hidden">
        <div class="card">
          <h3>Tax invoice</h3>
          <p class="hint">Issue a GST invoice for a paid charge. You can print it or save it as PDF.</p>
          <div class="row">
            <button onclick="createPaidInvoice(this)">Issue invoice</button>
            <button class="secondary" onclick="printInvoice()">Print</button>
          </div>
          <pre id="printableBox" class="out paper">Issue an invoice to preview it here.</pre>
        </div>
        <div class="card">
          <h3>e-NACH bank debit file</h3>
          <p class="hint">Sends this cycle's e-NACH charges to the bank in one file, then reads the bank's reply. Any charge the bank left out is flagged so it isn't lost. The sample file has one missing row.</p>
          <button onclick="runEnachSample(this)">Send sample file</button>
        </div>
        <div class="card">
          <h3>Revenue check</h3>
          <p class="hint">Confirms that monthly recurring revenue (MRR) equals the total of paid invoices.</p>
          <button class="secondary" onclick="checkMrrParity(this)">Check revenue</button>
        </div>
      </section>`,
    scriptJs: MANDATES_UI_SCRIPT,
  });
}
