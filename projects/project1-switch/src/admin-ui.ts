import { demoPasswordFor, renderFintechShellHtml } from "../../../packages/core/src/index.ts";

/**
 * Project 1 — UPI Switch operations dashboard: bank balances, sending a test payment,
 * transaction history, outage drills and end-of-day settlement, in plain language.
 */
export function renderSwitchAdminHtml(activeCycleId: string): string {
  const safeCycleJson = JSON.stringify(activeCycleId);
  return renderFintechShellHtml({
    title: "UPI Switch",
    subtitle: "Routes UPI payments between banks and settles them at the end of the day.",
    activePort: 3001,
    tabs: [
      {
        id: "overview",
        label: "Bank balances",
        description: "Money held in each customer account at the member banks.",
      },
      {
        id: "pay",
        label: "Send a payment",
        description: "Send a test UPI payment from one customer to another.",
      },
      {
        id: "txns",
        label: "Transactions",
        description: "Every payment the switch has handled, newest first.",
      },
      {
        id: "chaos",
        label: "Outage drills",
        description: "Make a bank slow or unavailable to check that payments recover.",
        adminOnly: true,
      },
      {
        id: "recon",
        label: "Settlement",
        description: "Work out what each bank owes and check that every record matches.",
      },
      {
        id: "rails",
        label: "Bank rails & ISO 20022",
        description:
          "Send IMPS, NEFT batch, or high-value RTGS transfers and inspect ISO 20022 XML.",
      },
    ],
    loginAccounts: [
      {
        username: "switch.ops",
        role: "user",
        label: "Operations team member",
        demoPassword: demoPasswordFor("P1_USER_PASSWORD", "SwitchUser#2026"),
      },
      {
        username: "switch.admin",
        role: "admin",
        label: "Switch admin",
        demoPassword: demoPasswordFor("P1_ADMIN_PASSWORD", "SwitchAdmin#2026"),
      },
    ],
    bodyHtml: `
      <section id="view-overview" class="view-pane">
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">Total held at member banks</div><div class="kpi-value" id="kpiLiquidity">—</div><div class="kpi-sub">Bank A, Bank B and Bank C</div></div>
          <div class="kpi-card"><div class="kpi-label">Customer accounts</div><div class="kpi-value" id="kpiAcctCount">—</div><div class="kpi-sub">Linked to UPI IDs</div></div>
          <div class="kpi-card"><div class="kpi-label">Today's settlement batch</div><div class="kpi-value mono" style="font-size:16px;" id="kpiCycle">${activeCycleId}</div><div class="kpi-sub">Settled the next working day</div></div>
        </div>
        <div class="card">
          <div class="row between">
            <div><h3>Account balances</h3><p class="hint" style="margin:0;">"Available" is what the customer can spend right now; "Book" also counts money that is still on hold.</p></div>
            <button class="secondary" onclick="loadBalances(this)">Refresh</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Bank</th><th>UPI ID</th><th>Account</th><th class="num">Book balance</th><th class="num">Available</th></tr></thead>
              <tbody id="balTableBody"><tr><td colspan="5" class="empty">Loading balances…</td></tr></tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="view-pay" class="view-pane hidden">
        <div class="card">
          <h3>Send a test payment</h3>
          <p class="hint">The money leaves the payer's bank and reaches the payee's bank through the switch, just like a real UPI payment.</p>
          <div class="row">
            <label>From<input id="payerVpa" value="anita@psp1" list="knownVpas" autocomplete="off" /><span class="field-help">The payer's UPI ID</span></label>
            <label>To<input id="payeeVpa" value="shop@psp2" list="knownVpas" autocomplete="off" /><span class="field-help">The payee's UPI ID</span></label>
          </div>
          <div class="row">
            <label>Amount<span class="money"><input id="amountRupees" inputmode="decimal" value="500" oninput="syncPayLabel()" /></span></label>
            <label>Payer's UPI PIN<input id="rawPin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" /><span class="field-help">Every demo account uses PIN 1234</span></label>
            <button id="payBtn" onclick="sendPay(this)">Pay ₹500.00</button>
          </div>
          <datalist id="knownVpas"></datalist>
          <div id="hopSummary"></div>
        </div>
      </section>

      <section id="view-txns" class="view-pane hidden">
        <div class="card">
          <div class="row between">
            <div><h3>Payments</h3><p class="hint" style="margin:0;">Hover a status to see the bank's response code.</p></div>
            <button class="secondary" onclick="loadTxns(this)">Refresh</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>When</th><th>From → To</th><th class="num">Amount</th><th>Status</th><th>Bank reference</th></tr></thead>
              <tbody id="txnTableBody"><tr><td colspan="5" class="empty">Loading payments…</td></tr></tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="view-chaos" class="view-pane hidden">
        <div class="card">
          <h3>Run an outage drill</h3>
          <p class="hint">Pick a bank and how it should misbehave, then send a payment to see how the switch protects the customer. Set the bank back to "Working normally" when you're done.</p>
          <div class="row">
            <label>Bank<select id="chaosBank"><option value="BANKA">Bank A</option><option value="BANKB">Bank B</option><option value="BANKC">Bank C</option></select></label>
            <label>Behaviour<select id="chaosMode" onchange="describeChaos()">
              <option value="normal">Working normally</option>
              <option value="hang">Takes the money, then stops replying</option>
              <option value="down">Unavailable</option>
            </select></label>
            <label>Extra delay (milliseconds)<input id="chaosLatency" type="number" value="0" min="0" step="100" /></label>
            <button class="danger" onclick="applyChaos(this)">Apply to bank</button>
          </div>
          <p id="chaosExplain" class="hint" style="margin:0;"></p>
        </div>
      </section>

      <section id="view-recon" class="view-pane hidden">
        <div class="card">
          <h3>End-of-day settlement</h3>
          <ol class="steps">
            <li><strong>Settle</strong> adds up the day's payments and works out how much each bank pays or receives. The amounts always add up to zero.</li>
            <li><strong>Check records</strong> compares the switch's records with both banks' records and lists anything that doesn't match.</li>
          </ol>
          <div class="row">
            <button onclick="runSettlement(this)">1. Settle today's payments</button>
            <button class="secondary" onclick="runRecon(this)">2. Check records match</button>
          </div>
          <div id="reconCards"></div>
        </div>
      </section>

      <section id="view-rails" class="view-pane hidden">
        <div class="card">
          <h3>Bank-to-bank rails (IMPS, NEFT, RTGS)</h3>
          <p class="hint">IMPS settles instantly (up to ₹5,00,000), RTGS settles high-value transfers immediately (₹2,00,000+), and NEFT clears in 30-minute batches.</p>
          <div class="row">
            <label>Rail<select id="railType" onchange="syncRailDefaults()">
              <option value="IMPS">IMPS (Instant, up to ₹5,00,000)</option>
              <option value="NEFT">NEFT (30-min Batch Clearing)</option>
              <option value="RTGS">RTGS (High-Value, ₹2,00,000+)</option>
            </select></label>
            <label>Amount<span class="money"><input id="railAmt" inputmode="decimal" value="500" /></span></label>
            <label>Sender PIN<input id="railPin" type="password" inputmode="numeric" maxlength="6" value="1234" autocomplete="off" /></label>
          </div>
          <div class="row">
            <button onclick="sendBankRail(this)">Send rail transfer</button>
            <button id="clearNeftBtn" class="secondary hidden" onclick="clearNeftBatch(this)">Clear queued NEFT batch</button>
          </div>
          <div id="railResult"></div>
        </div>
        <div class="card">
          <h3>ISO 20022 XML inspector (pacs.008 &amp; pacs.002)</h3>
          <p class="hint">Preview the exact ISO 20022 credit transfer and status report XML generated from integer paise.</p>
          <div class="row">
            <label>Amount<span class="money"><input id="isoAmt" inputmode="decimal" value="2499.75" /></span></label>
            <label>Bank status<select id="isoCode">
              <option value="00">00 — Settled (ACSC)</option>
              <option value="51">51 — Insufficient funds (RJCT / AM04)</option>
              <option value="68">68 — Timeout (PDNG / AB05)</option>
              <option value="14">14 — Wrong account (RJCT / AC01)</option>
            </select></label>
            <button class="secondary" onclick="previewIso20022(this)">Generate ISO 20022 XML</button>
          </div>
          <pre id="isoXmlPreview" class="mono" style="margin-top:12px;padding:12px;border-radius:8px;background:#0f172a;color:#e2e8f0;overflow:auto;max-height:260px;font-size:12px;display:none;"></pre>
        </div>
      </section>`,
    scriptJs: `
      const ACTIVE_CYCLE_ID = ${safeCycleJson};
      const BANK_NAMES = { BANKA: "Bank A", BANKB: "Bank B", BANKC: "Bank C" };
      const bankName = id => BANK_NAMES[id] || id;
      window.onAppAuthenticated = () => { loadBalances(null); loadTxns(null); describeChaos(); };
      function syncPayLabel() {
        const p = rupeesOf("amountRupees");
        document.getElementById("payBtn").textContent = p > 0 ? "Pay " + formatInr(p) : "Pay";
      }
      async function loadBalances(btn) {
        const res = await runAction(btn, null, "Refreshing", async () => ({ ...(await api("GET", "/api/balances")), successText: "Balances updated", details: false }));
        if (!res || res.status !== 200 || !res.body?.accounts) return;
        const accts = res.body.accounts;
        document.getElementById("kpiLiquidity").textContent = formatInr(accts.reduce((s, a) => s + Number(a.ledger_balance_paise || 0), 0));
        document.getElementById("kpiAcctCount").textContent = String(accts.length);
        document.getElementById("knownVpas").innerHTML = accts.map(a => '<option value="' + esc(a.vpa) + '">' + esc(bankName(a.bank)) + '</option>').join("");
        document.getElementById("balTableBody").innerHTML = accts.map(a =>
          '<tr><td>' + esc(bankName(a.bank)) + '</td><td class="mono">' + esc(a.vpa) + '</td><td class="mono">' + esc(a.account_masked) + '</td><td class="num">' + formatInr(a.ledger_balance_paise) + '</td><td class="num"><strong>' + formatInr(a.available_balance_paise) + '</strong></td></tr>'
        ).join("");
      }
      async function loadTxns(btn) {
        const res = await runAction(btn, null, "Refreshing", async () => ({ ...(await api("GET", "/transactions")), successText: "Payments updated", details: false }));
        if (!res || res.status !== 200) return;
        const rows = res.body?.transactions || [];
        document.getElementById("txnTableBody").innerHTML = rows.length
          ? rows.slice(0, 25).map(t =>
              '<tr><td>' + esc(formatWhen(t.created_at)) + '</td><td class="mono">' + esc(t.payer_vpa) + ' → ' + esc(t.payee_vpa) + '</td><td class="num"><strong>' + formatInr(t.amount_paise) + '</strong></td><td title="Bank response code ' + esc(t.response_code || "—") + '">' + statusBadge(t.state) + '</td><td class="mono">' + esc(t.rrn) + '</td></tr>'
            ).join("")
          : '<tr><td colspan="5" class="empty">No payments yet. Send one from "Send a payment".</td></tr>';
      }
      async function sendPay(btn) {
        if (!validateFields([
          { id: "payerVpa", check: V.vpa },
          { id: "payeeVpa", check: V.vpa },
          { id: "amountRupees", check: V.rupees },
          { id: "rawPin", check: V.pin }
        ])) return;
        document.getElementById("hopSummary").innerHTML = "";
        const amountPaise = rupeesOf("amountRupees");
        const res = await runAction(btn, null, "Paying", async () => {
          const out = await api("POST", "/api/pay-demo", {
            payerVpa: document.getElementById("payerVpa").value.trim(),
            payeeVpa: document.getElementById("payeeVpa").value.trim(),
            amountPaise,
            rawPin: document.getElementById("rawPin").value.trim()
          });
          const tx = out.body?.transaction;
          if (out.status === 200 && tx && tx.state !== "SUCCESS") {
            return { ...out, status: 200, silent: true };
          }
          return { ...out, successText: formatInr(amountPaise) + " sent to " + document.getElementById("payeeVpa").value.trim(), details: tx ? [
            ["From", tx.payer_vpa + " (" + bankName(tx.remitter_bank_id) + ")"],
            ["To", tx.payee_vpa + " (" + bankName(tx.beneficiary_bank_id) + ")"],
            ["Bank reference (RRN)", tx.rrn],
            ["Status", statusText(tx.state)]
          ] : undefined };
        });
        document.getElementById("rawPin").value = "";
        const tx = res?.body?.transaction;
        if (tx && tx.state !== "SUCCESS") {
          const reversed = tx.state === "REVERSED";
          showNotice(btn, reversed ? "info" : "err", reversed ? "Payment didn't go through. The money was returned." : "Payment " + statusText(tx.state).toLowerCase(),
            [["Amount", formatInr(tx.amount_paise)], ["Bank reference (RRN)", tx.rrn], ["Bank response code", tx.response_code || "—"]],
            reversed ? "The payee's bank didn't confirm, so the switch reversed the debit. The payer has their money back." : "Check the bank's status in Outage drills, then try again.");
        }
        if (res && res.status === 200) { loadBalances(null); loadTxns(null); }
      }
      const CHAOS_TEXT = {
        normal: "The bank answers every request straight away.",
        hang: "The bank takes the money from the payer but never confirms. The switch asks the bank for the status and finishes or reverses the payment, so no one loses money.",
        down: "The bank rejects every request. Payments involving it fail and any money already taken is returned automatically."
      };
      function describeChaos() {
        document.getElementById("chaosExplain").textContent = "What happens: " + CHAOS_TEXT[document.getElementById("chaosMode").value];
      }
      async function applyChaos(btn) {
        const bank = document.getElementById("chaosBank").value;
        const mode = document.getElementById("chaosMode").value;
        const latencyMs = Number(document.getElementById("chaosLatency").value) || 0;
        const payload = { debitThenHang: mode === "hang", forceDown: mode === "down", latencyMs };
        return runAction(btn, null, "Applying", async () => ({
          ...(await api("PUT", "/participants/" + encodeURIComponent(bank) + "/chaos", payload)),
          successText: bankName(bank) + " is now: " + document.getElementById("chaosMode").selectedOptions[0].text.toLowerCase(),
          details: [["Extra delay", latencyMs + " ms"]]
        }));
      }
      async function runSettlement(btn) {
        const res = await runAction(btn, null, "Settling", async () => {
          const out = await api("POST", "/cycles/" + encodeURIComponent(ACTIVE_CYCLE_ID) + "/run", {});
          return { ...out, successText: "Settlement worked out for " + plural(out.body?.total_transactions ?? 0, "payment"), details: [
            ["Total value", formatInr(out.body?.gross_volume_paise)],
            ["Net across all banks", formatInr(out.body?.net_sum_across_banks_paise) + (Number(out.body?.net_sum_across_banks_paise) === 0 ? " (balanced)" : " (out of balance)")]
          ] };
        });
        if (res && res.status === 200) {
          const pos = res.body.bank_positions || [];
          document.getElementById("reconCards").innerHTML = '<h4>What each bank pays or receives</h4><div class="table-wrap"><table><thead><tr><th>Bank</th><th class="num">Money in</th><th class="num">Money out</th><th class="num">Net</th><th>Result</th></tr></thead><tbody>' +
            pos.map(p => '<tr><td>' + esc(bankName(p.bank_id)) + '</td><td class="num">' + formatInr(p.credits_paise) + '</td><td class="num">' + formatInr(p.debits_paise) + '</td><td class="num"><strong>' + formatInr(Math.abs(p.net_paise)) + '</strong></td><td>' + (p.net_paise < 0 ? '<span class="badge warn">Pays</span>' : p.net_paise > 0 ? '<span class="badge ok">Receives</span>' : '<span class="badge neutral">Nothing to settle</span>') + '</td></tr>').join("") +
            '</tbody></table></div>';
        }
      }
      async function runRecon(btn) {
        return runAction(btn, null, "Checking", async () => {
          const out = await api("POST", "/cycles/" + encodeURIComponent(ACTIVE_CYCLE_ID) + "/reconcile", {});
          const s = out.body?.summary || {};
          const open = Number(s.open_exception_count ?? out.body?.exceptionsOpened ?? 0);
          return { ...out,
            successText: open === 0 ? "Every record matches (" + plural(s.matched_count ?? 0, "payment") + ")" : plural(open, "record") + " need a look",
            note: open === 0 ? "The switch and both banks agree on every payment." : "These payments are recorded differently by the switch and a bank. Check them before the banks settle.",
            details: [["Records checked", String(s.total_records ?? 0)], ["Matched", String(s.matched_count ?? 0)], ["Match rate", (s.match_rate_percent ?? 0) + "%"]] };
        });
      }
      let lastNeftBatchId = null;
      function syncRailDefaults() {
        const r = document.getElementById("railType").value;
        document.getElementById("railAmt").value = r === "RTGS" ? "250000" : "500";
      }
      async function sendBankRail(btn) {
        const rail = document.getElementById("railType").value;
        const amountPaise = rupeesOf("railAmt");
        const rawPin = document.getElementById("railPin").value.trim();
        const res = await runAction(btn, null, "Sending", async () => {
          const out = await api("POST", "/api/rails/transfer", { rail, amountPaise, rawPin });
          const t = out.body?.transfer;
          return {
            ...out,
            successText: t ? rail + " " + t.status + " (" + formatInr(t.amountPaise) + ")" : "Transfer submitted",
            details: t ? [["Reference", t.referenceId], ["Status", t.status], ...(t.batchId ? [["NEFT Batch", t.batchId]] : [])] : undefined
          };
        });
        const t = res?.body?.transfer;
        if (t && t.batchId) {
          lastNeftBatchId = t.batchId;
          document.getElementById("clearNeftBtn").classList.remove("hidden");
        }
        if (res && res.status === 200) loadBalances(null);
      }
      async function clearNeftBatch(btn) {
        if (!lastNeftBatchId) return;
        const res = await runAction(btn, null, "Clearing batch", async () => {
          const out = await api("POST", "/api/rails/neft/process", { batchId: lastNeftBatchId });
          const s = out.body?.summary;
          return {
            ...out,
            successText: s?.alreadyProcessed ? "Batch already cleared" : "Cleared " + (s?.settledCount ?? 0) + " NEFT transfer(s)",
            details: s ? [["Batch ID", s.batchId], ["Settled total", formatInr(s.totalSettledPaise)]] : undefined
          };
        });
        if (res && res.status === 200) loadBalances(null);
      }
      async function previewIso20022(btn) {
        const amountPaise = rupeesOf("isoAmt");
        const responseCode = document.getElementById("isoCode").value;
        const res = await runAction(btn, null, "Generating", async () => {
          const out = await api("POST", "/api/iso20022/preview", { amountPaise, responseCode });
          return { ...out, successText: "Generated ISO 20022 pacs.008 & pacs.002 XML", details: false };
        });
        if (res && res.status === 200) {
          const pre = document.getElementById("isoXmlPreview");
          pre.style.display = "block";
          pre.textContent = res.body.pacs008Xml + "\\n\\n" + res.body.pacs002Xml;
        }
      }
    `,
  });
}
