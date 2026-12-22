import { demoPasswordFor, renderFintechShellHtml } from "@fintech/core";
import { GATEWAY_UI_SCRIPT } from "./gateway-ui-script.ts";

/**
 * Project 2 — Merchant dashboard for the payment gateway: balances, test payments,
 * payments with refunds, payouts, card routing and developer settings.
 */
export function renderGatewayUiHtml(): string {
  return renderFintechShellHtml({
    title: "Payment Gateway",
    subtitle: "Acme Books' merchant dashboard: take payments, refund them and get paid out.",
    activePort: 3002,
    tabs: [
      {
        id: "overview",
        label: "Home",
        description: "Your balances and account health at a glance.",
      },
      {
        id: "checkout",
        label: "Take a test payment",
        description: "Charge a test card or UPI ID, as a customer would at checkout.",
      },
      {
        id: "payments",
        label: "Payments",
        description: "Every payment you've received. Refund one from here.",
      },
      {
        id: "refunds",
        label: "Payouts",
        description: "Move your settled money to your bank account.",
      },
      {
        id: "acquirers",
        label: "Card routing",
        description: "Which card processors are healthy, and outage drills for them.",
        adminOnly: true,
      },
      {
        id: "webhooks",
        label: "Developers",
        description: "Webhook deliveries to your server and your API keys.",
      },
    ],
    loginAccounts: [
      {
        username: "acme.user",
        role: "user",
        label: "Acme operations team member",
        demoPassword: demoPasswordFor("P2_USER_PASSWORD", "GateUser#2026"),
      },
      {
        username: "acme.admin",
        role: "admin",
        label: "Acme finance admin",
        demoPassword: demoPasswordFor("P2_ADMIN_PASSWORD", "GateAdmin#2026"),
      },
    ],
    bodyHtml: `
      <section id="view-overview" class="view-pane">
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">Ready for payout</div><div class="kpi-value" id="kpiAvail">—</div><div class="kpi-sub">Can be sent to your bank now</div></div>
          <div class="kpi-card"><div class="kpi-label">Owed to you</div><div class="kpi-value" id="kpiPayable">—</div><div class="kpi-sub">Captured payments after fees</div></div>
          <div class="kpi-card"><div class="kpi-label">Held as reserve</div><div class="kpi-value" id="kpiReserve">—</div><div class="kpi-sub">10% kept back to cover refunds</div></div>
          <div class="kpi-card"><div class="kpi-label">Fees paid</div><div class="kpi-value" id="kpiFees">—</div><div class="kpi-sub">Gateway fees plus GST</div></div>
        </div>
        <div class="card">
          <div class="row between">
            <div><h3>Account health</h3><p class="hint" style="margin:0;">Two checks that keep your money and your customers' cards safe.</p></div>
            <div class="row" style="margin:0;">
              <button class="secondary" onclick="checkParity(this)">Check balances</button>
              <button class="secondary" onclick="runGrepAudit(this)">Check card storage</button>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <tbody>
                <tr><td><strong>Balances match the books</strong><div class="muted">Your dashboard balance equals the gateway's accounting ledger.</div></td><td id="kpiParity" style="text-align:right;">—</td></tr>
                <tr><td><strong>No card numbers stored</strong><div class="muted">Full card numbers live only in the isolated card vault.</div></td><td id="kpiPci" style="text-align:right;"><span class="badge neutral">Not checked yet</span></td></tr>
              </tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <h3>Card vault fingerprint lookup</h3>
          <p class="hint">Check duplicate or repeat card usage using a vault-keyed HMAC fingerprint (<code>fp_...</code>) without ever exposing raw card numbers.</p>
          <div class="row">
            <label>Card fingerprint<input id="vaultFpInput" placeholder="fp_..." autocomplete="off" /></label>
            <button class="secondary" onclick="lookupVaultFingerprint(this)">Check duplicate tokens</button>
          </div>
          <div id="vaultFpResult"></div>
        </div>
      </section>

      <section id="view-checkout" class="view-pane hidden">
        <div class="card">
          <h3>Charge a test payment</h3>
          <p class="hint">Want to see what your customers see? <a href="./store" target="_blank" rel="noopener">Open the demo store</a> and buy something.</p>
          <div class="row">
            <label>Amount<span class="money"><input id="ordAmt" inputmode="decimal" value="1500" oninput="syncChargeLabel()" /></span></label>
            <label>Payment method<select id="payMethod" onchange="syncMethod()"><option value="UPI">UPI</option><option value="CARD">Card</option></select></label>
          </div>
          <div id="fieldsUPI" class="row">
            <label>Customer's UPI ID<input id="upiVpa" value="anita@psp1" /></label>
            <label>Customer's UPI PIN<input id="upiPin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" /><span class="field-help">Test PIN: 1234</span></label>
          </div>
          <div id="fieldsCARD" class="row hidden">
            <label>Card number<input id="cardPan" inputmode="numeric" value="4242 4242 4242 4242" autocomplete="off" /><span class="field-help">Test card: 4242 4242 4242 4242</span></label>
            <label>OTP from the bank<input id="cardOtp" inputmode="numeric" maxlength="6" autocomplete="off" /><span class="field-help">Test OTP: 123456</span></label>
          </div>
          <button id="chargeBtn" onclick="takePayment(this)">Charge ₹1,500.00</button>
        </div>
      </section>

      <section id="view-payments" class="view-pane hidden">
        <div class="card">
          <div class="row between">
            <div><h3>Payments</h3><p class="hint" style="margin:0;">The 50 most recent payments, newest first.</p></div>
            <button class="secondary" onclick="loadPayments(this)">Refresh</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>When</th><th>Payment</th><th>Method</th><th class="num">Amount</th><th class="num">Refunded</th><th>Status</th><th></th></tr></thead>
              <tbody id="payTableBody"><tr><td colspan="7" class="empty">Loading payments…</td></tr></tbody>
            </table>
          </div>
        </div>
        <div id="refundCard" class="card hidden">
          <h3>Refund <span id="refundFor" class="mono"></span></h3>
          <p class="hint">The customer gets the money back on the method they paid with. You can refund in parts, up to the amount paid.</p>
          <div class="row">
            <label>Refund amount<span class="money"><input id="refAmt" inputmode="decimal" /></span><span id="refMax" class="field-help"></span></label>
            <button onclick="issueRefund(this)">Refund</button>
            <button class="secondary" onclick="closeRefund()">Cancel</button>
          </div>
        </div>
      </section>

      <section id="view-refunds" class="view-pane hidden">
        <div class="card">
          <h3>Pay out to your bank</h3>
          <p class="hint">Sends everything that has settled to your registered bank account, minus fees and GST. You'll get a statement you can download.</p>
          <button onclick="runPayout(this)">Pay out now</button>
        </div>
      </section>

      <section id="view-acquirers" class="view-pane hidden">
        <div class="card">
          <div class="row between">
            <div><h3>Card processors</h3><p class="hint" style="margin:0;">Card payments go to the healthiest processor. If one fails, the next one takes over automatically.</p></div>
            <button class="secondary" onclick="loadAcqHealth(this)">Refresh</button>
          </div>
          <div class="table-wrap" style="margin-bottom:16px;">
            <table>
              <thead><tr><th>Processor</th><th>Status</th><th class="num">Success rate</th><th class="num">Response time (95%)</th><th class="num">Timeouts</th></tr></thead>
              <tbody id="acqTableBody"><tr><td colspan="5" class="empty">Loading processors…</td></tr></tbody>
            </table>
          </div>
          <h4>Outage drill</h4>
          <p class="hint">Take a processor down, charge a test card, and watch the payment move to another processor.</p>
          <div class="row">
            <label>Processor<select id="acqId"><option value="ACQ_ALPHA">Alpha</option><option value="ACQ_BETA">Beta</option><option value="ACQ_GAMMA">Gamma</option></select></label>
            <label>Failed requests (%)<input id="acqFailPct" type="number" value="0" min="0" max="100" /></label>
            <label>Extra delay (ms)<input id="acqLatency" type="number" value="0" min="0" step="100" /></label>
            <button class="danger" onclick="setAcqChaos(this, true)">Take down</button>
            <button class="secondary" onclick="setAcqChaos(this, false)">Restore</button>
          </div>
        </div>
      </section>

      <section id="view-webhooks" class="view-pane hidden">
        <div class="card">
          <div class="row between">
            <div><h3>Webhook deliveries</h3><p class="hint" style="margin:0;">Signed messages sent to your server when a payment, refund or payout changes. Failed ones are retried automatically.</p></div>
            <button class="secondary" onclick="loadWebhooks(this)">Refresh</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Sent</th><th>Event</th><th>Status</th><th class="num">Attempts</th><th></th></tr></thead>
              <tbody id="whTableBody"><tr><td colspan="5" class="empty">Loading deliveries…</td></tr></tbody>
            </table>
          </div>
          <h4>Test what happens when your server is down</h4>
          <div class="row">
            <button class="danger" onclick="setWebhook500(this, true)">Make my server fail</button>
            <button class="secondary" onclick="setWebhook500(this, false)">Make my server work again</button>
          </div>
        </div>
        <div class="card">
          <h3>API keys</h3>
          <p class="hint">Create a new secret if yours may have leaked. The old secret keeps working for 15 minutes so you can update your server without downtime.</p>
          <button onclick="rotateKey(this)">Create new secret</button>
          <div id="newSecret"></div>
        </div>
      </section>`,
    scriptJs: GATEWAY_UI_SCRIPT,
  });
}
