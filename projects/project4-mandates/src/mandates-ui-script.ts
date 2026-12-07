/**
 * Browser script for the AutoPay & Billing dashboard (Project 4). Uses the shared shell
 * helpers: api, runAction, showNotice, statusBadge, formatInr, formatWhen, validateFields.
 */
export const MANDATES_UI_SCRIPT = String.raw`
      let p4 = { mandates: [], subs: [], reauthId: "", dunningCaseId: "", umrn: "" };
      const RAIL = { UPI_AUTOPAY: "UPI AutoPay", E_NACH: "e-NACH" };
      window.onAppAuthenticated = () => { refreshClock(); loadSavedState(null); syncRailHelp(); };
      function syncRailHelp() {
        const upi = document.getElementById("mRail").value === "UPI_AUTOPAY";
        document.getElementById("mCredLabel").textContent = upi ? "Customer's UPI PIN" : "OTP from the customer's bank";
        document.getElementById("mCredHelp").textContent = upi ? "Test PIN: 1234" : "Test OTP: 654321";
      }
      function showClock(data) {
        const d = new Date(data.utc);
        document.getElementById("clockBadge").textContent = isNaN(d) ? "—" : d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) + " IST";
      }
      async function refreshClock() { const r = await api("GET", "/api/clock"); if (r.status === 200) showClock(r.body); }
      async function advanceClock(btn, body) {
        const res = await runAction(btn, null, "Moving", async () => {
          const out = await api("POST", "/api/clock/advance", body);
          return { ...out, successText: "Test clock moved", silent: true };
        });
        if (res && res.status === 200) { showClock(res.body); toast("Test clock is now " + document.getElementById("clockBadge").textContent, "ok"); loadSavedState(null); }
      }
      function nextCycle(subId) { const s = p4.subs.find(x => x.id === subId); return Number(s?.current_cycle_number ?? 0) + 1; }
      function fillSelect(id, rows, label, empty) {
        const el = document.getElementById(id); const prev = el.value;
        el.innerHTML = rows.length ? rows.map(r => '<option value="' + esc(r.id) + '">' + esc(label(r)) + '</option>').join("") : '<option value="">' + esc(empty) + '</option>';
        if (rows.some(r => r.id === prev)) el.value = prev;
      }
      async function loadSavedState(btn) {
        const res = await runAction(btn, null, "Refreshing", async () => {
          const [m, s] = await Promise.all([api("GET", "/api/mandates"), api("GET", "/api/subscriptions")]);
          return { status: m.status === 200 ? s.status : m.status, body: { mandates: m.body.mandates || [], subscriptions: s.body.subscriptions || [], error: m.body.error || s.body.error }, successText: "Updated", details: false };
        });
        if (!res || res.status !== 200) return;
        p4.mandates = res.body.mandates; p4.subs = res.body.subscriptions;
        document.getElementById("mandateTableBody").innerHTML = p4.mandates.length
          ? p4.mandates.slice(0, 15).map(m => {
              const actions = m.state === "ACTIVE"
                ? '<button class="secondary small" onclick="increaseCap(this, \'' + esc(m.id) + '\')">Raise limit to ₹2,000</button> <button class="secondary small" onclick="revokeMandate(this, \'' + esc(m.id) + '\')">Cancel</button>'
                : m.state === "PENDING_REAUTH" ? '<button class="small" onclick="openReauth(\'' + esc(m.id) + '\')">Get approval</button>' : "";
              return '<tr><td class="mono">' + esc(m.id) + '</td><td>' + esc(RAIL[m.rail] || m.rail) + '</td><td class="mono">' + esc(m.umrn || "Not approved yet") + '</td><td class="num">' + formatInr(m.max_amount_paise) + (m.pending_max_amount_paise ? '<div class="muted">→ ' + formatInr(m.pending_max_amount_paise) + ' pending</div>' : '') + '</td><td>' + statusBadge(m.state) + '</td><td>' + actions + '</td></tr>';
            }).join("")
          : '<tr><td colspan="6" class="empty">No mandates yet. Set one up above.</td></tr>';
        const active = p4.mandates.filter(m => m.state === "ACTIVE");
        fillSelect("subMandate", active, m => (RAIL[m.rail] || m.rail) + " · " + (m.umrn || m.id) + " · up to " + formatInr(m.max_amount_paise), "Set up a mandate first");
        fillSelect("dunSub", p4.subs, s => s.id + " · " + statusText(s.state), "Start a subscription first");
        document.getElementById("subTableBody").innerHTML = p4.subs.length
          ? p4.subs.slice(0, 15).map(s => {
              const live = s.state === "ACTIVE";
              return '<tr><td class="mono">' + esc(s.id) + '</td><td>Day ' + esc(s.anchor_day) + ' of the month</td><td>' + esc(formatWhen(s.next_billing_at)) + '</td><td>' + statusBadge(s.state) + '</td><td>' +
                (live ? '<button class="secondary small" onclick="sendPreDebit(this, \'' + esc(s.id) + '\')">Send reminder</button> <button class="small" onclick="execCycle(this, \'' + esc(s.id) + '\')">Charge</button> ' : '') +
                '<button class="secondary small" onclick="advanceAnchor(this, \'' + esc(s.id) + '\')">Skip to next month</button></td></tr>';
            }).join("")
          : '<tr><td colspan="5" class="empty">No subscriptions yet. Start one above.</td></tr>';
      }
      async function createAndAuthMandate(btn) {
        if (!validateFields([{ id: "mCred", check: V.pin }])) return;
        const rail = document.getElementById("mRail").value;
        const res = await runAction(btn, null, "Setting up", async () => {
          const m1 = await api("POST", "/api/mandates", { rail });
          if (m1.status !== 201 && m1.status !== 200) return m1;
          const a = await api("POST", "/api/mandates/" + encodeURIComponent(m1.body.id) + "/authorize", { authCredential: document.getElementById("mCred").value.trim() });
          if (a.status !== 200) return { ...a, body: { error: /credential|pin|otp/i.test(a.body.error || "") ? "The customer's " + (rail === "E_NACH" ? "OTP" : "UPI PIN") + " was wrong. The mandate wasn't set up." : a.body.error } };
          if (a.body.umrn) p4.umrn = a.body.umrn;
          return { ...a, successText: "Mandate approved", details: [["Reference (UMRN)", a.body.umrn], ["Customer", a.body.payer_vpa + " · " + a.body.account_number_masked], ["Up to per charge", formatInr(a.body.max_amount_paise)], ["Up to per month", formatInr(a.body.monthly_aggregate_cap_paise)]] };
        });
        document.getElementById("mCred").value = "";
        if (res && res.status === 200) loadSavedState(null);
      }
      async function increaseCap(btn, id) {
        const res = await runAction(btn, null, "Requesting", async () => ({ ...(await api("POST", "/api/mandates/" + encodeURIComponent(id) + "/cap", { newMaxAmountPaise: 200000, newMonthlyAggregateCapPaise: 400000 })),
          successText: "New limit needs the customer's approval", note: "Until they approve, charges stay within the old limit.", details: false }));
        if (res && res.status === 200) { await loadSavedState(null); openReauth(id); }
      }
      function openReauth(id) {
        p4.reauthId = id;
        const m = p4.mandates.find(x => x.id === id);
        document.getElementById("reauthCredName").textContent = m && m.rail === "E_NACH" ? "bank OTP (test: 654321)" : "UPI PIN (test: 1234)";
        document.getElementById("reauthBox").classList.remove("hidden");
        document.getElementById("reauthCred").focus();
      }
      async function confirmCapReauth(btn) {
        if (!validateFields([{ id: "reauthCred", check: V.pin }])) return;
        const res = await runAction(btn, null, "Approving", async () => ({ ...(await api("POST", "/api/mandates/" + encodeURIComponent(p4.reauthId) + "/reauth", { authCredential: document.getElementById("reauthCred").value.trim() })),
          successText: "New limit approved", details: false }));
        document.getElementById("reauthCred").value = "";
        if (res && res.status === 200) { document.getElementById("reauthBox").classList.add("hidden"); loadSavedState(null); }
      }
      async function revokeMandate(btn, id) {
        if (!confirm("Cancel this mandate? Subscriptions using it can no longer be charged.")) return;
        const res = await runAction(btn, null, "Cancelling", async () => ({ ...(await api("POST", "/api/mandates/" + encodeURIComponent(id) + "/revoke", {})), successText: "Mandate cancelled", details: false }));
        if (res && res.status === 200) loadSavedState(null);
      }
      async function createSub(btn) {
        const mandateId = document.getElementById("subMandate").value;
        if (!mandateId) { toast("Set up a mandate first", "err"); return; }
        const res = await runAction(btn, null, "Starting", async () => {
          const pr = await api("POST", "/api/plans", { name: "Pro Monthly", amountPaise: 49900 });
          if (pr.status !== 201 && pr.status !== 200) return pr;
          const sr = await api("POST", "/api/subscriptions", { planId: pr.body.id, mandateId, anchorDay: 31, startYear: 2026, startMonth1Based: 1 });
          return { ...sr, successText: "Subscription started", details: sr.body?.id ? [["Subscription", sr.body.id], ["Plan", "Pro Monthly, ₹499.00"], ["First charge", formatWhen(sr.body.next_billing_at)]] : undefined };
        });
        if (res && (res.status === 201 || res.status === 200)) loadSavedState(null);
      }
      async function advanceAnchor(btn, id) {
        const res = await runAction(btn, null, "Moving", async () => {
          const out = await api("POST", "/api/subscriptions/" + encodeURIComponent(id) + "/advance-anchor", {});
          return { ...out, successText: "Next charge moved to " + (out.body?.localDateIso ? new Date(out.body.localDateIso).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : "next month"), details: false };
        });
        if (res && res.status === 200) loadSavedState(null);
      }
      async function sendPreDebit(btn, id) {
        return runAction(btn, null, "Sending", async () => {
          const out = await api("POST", "/api/cycles/pre-debit", { subscriptionId: id, cycleNumber: nextCycle(id) });
          return { ...out, successText: "Reminder sent to the customer", note: "Move the test clock forward at least a day, then charge.", details: out.body?.amount_paise ? [["Amount", formatInr(out.body.amount_paise)], ["Sent", formatWhen(out.body.sent_at)]] : false };
        });
      }
      async function execCycle(btn, id) {
        const res = await runAction(btn, null, "Charging", async () => {
          const out = await api("POST", "/api/cycles/execute", { subscriptionId: id, cycleNumber: nextCycle(id) });
          if (out.status >= 400 && /pre-debit/i.test(out.body?.error || "")) {
            return { ...out, errorTitle: "Too early to charge", body: { error: /24|hour|window/i.test(out.body.error) ? "The reminder went out less than 24 hours ago. Move the test clock forward a day, then charge." : "Send the customer a reminder first, wait 24 hours, then charge." } };
          }
          const e = out.body?.execution;
          return { ...out, successText: e && e.state === "SUCCEEDED" ? formatInr(e.amount_paise) + " charged" : "Charge " + statusText(e?.state).toLowerCase(),
            details: e ? [["UPI reference", e.switch_rrn || "—"], ["Already charged before", out.body.alreadyExecuted ? "Yes, nothing charged twice" : "No"]] : undefined };
        });
        if (res && res.status === 200) loadSavedState(null);
      }
      async function triggerSoftFail(btn) {
        const subscriptionId = document.getElementById("dunSub").value;
        if (!subscriptionId) { toast("Start a subscription first", "err"); return; }
        const res = await runAction(btn, null, "Simulating", async () => {
          const out = await api("POST", "/api/dunning/fail", { subscriptionId, executionKey: subscriptionId + ":cycle:" + Date.now(), amountPaise: 49900, failureCode: "51_INSUFFICIENT_FUNDS" });
          const d = out.body?.dunningCase;
          if (d?.id) p4.dunningCaseId = d.id;
          return { ...out, successText: "Charge failed: not enough money", note: d ? "We told the customer: " + d.customer_message : undefined, details: false };
        });
        if (res && res.status === 200) loadSavedState(null);
      }
      async function processDueRetries(btn) {
        return runAction(btn, null, "Retrying", async () => {
          const out = await api("POST", "/api/dunning/process-due", { simulateSuccess: false });
          const b = out.body || {};
          const total = Number(b.succeeded || 0) + Number(b.failed || 0) + Number(b.halted || 0);
          return { ...out, successText: total ? plural(total, "retry", "retries") + " ran" : "No retries are due yet",
            note: total ? undefined : "Retries happen 1, 3 and 7 days after the failure. Move the test clock forward and try again.",
            details: total ? [["Recovered", String(b.succeeded || 0)], ["Failed again", String(b.failed || 0)], ["Stopped", String(b.halted || 0)]] : false };
        });
      }
      async function payNowRecover(btn) {
        if (!p4.dunningCaseId) { toast("Simulate a failed charge first", "err"); return; }
        const res = await runAction(btn, null, "Paying", async () => ({ ...(await api("POST", "/api/dunning/" + encodeURIComponent(p4.dunningCaseId) + "/pay-now", { cardNumber: "4242424242424242", expiry: "12/29" })),
          successText: "Recovered: the customer paid by card", note: "The subscription is active again.", details: false }));
        if (res && res.status === 200) { p4.dunningCaseId = ""; loadSavedState(null); }
      }
      async function runEnachSample(btn) {
        return runAction(btn, null, "Sending", async () => {
          const out = await api("POST", "/api/enach/run-sample", {});
          const b = out.body || {};
          const missing = (b.missingRecordExceptions || []).length;
          return { ...out, successText: plural(b.succeededCount ?? 0, "charge") + " collected" + (missing ? ", " + missing + " missing from the bank's reply" : ""),
            note: missing ? "Missing charges are flagged for follow-up so they're never silently lost." : undefined,
            details: [["Batch", b.batchId || "—"], ["Failed, will retry", String(b.softFailedCount ?? 0)], ["Failed, final", String(b.hardFailedCount ?? 0)], ["Missing from reply", String(missing)]] };
        });
      }
      async function createPaidInvoice(btn) {
        const sub = p4.subs[0];
        const res = await runAction(btn, "printableBox", "Issuing", async () => {
          const out = await api("POST", "/api/invoices/demo-paid", { subscriptionId: sub?.id || "sub_demo", umrn: p4.umrn || p4.mandates[0]?.umrn || "UMRNBANKA000001", amountPaise: 49900 });
          return { ...out, display: out.status < 300 && out.body.printable ? out.body.printable : out.body, successText: "Invoice " + (out.body?.invoice?.id || "") + " issued", details: false };
        });
        return res;
      }
      function printInvoice() {
        const text = document.getElementById("printableBox").textContent;
        const w = window.open("", "_blank", "width=720,height=900");
        if (!w) { toast("Allow pop-ups to print", "err"); return; }
        w.document.write("<pre style='font:13px/1.5 ui-monospace,Menlo,monospace;padding:24px;'>" + esc(text) + "</pre>");
        w.document.close(); w.focus(); w.print();
      }
      async function checkMrrParity(btn) {
        return runAction(btn, null, "Checking", async () => {
          const out = await api("GET", "/api/invoices/mrr-parity");
          const b = out.body || {};
          return { ...out, successText: b.matches ? "Revenue matches paid invoices" : "Revenue doesn't match paid invoices",
            details: [["Monthly recurring revenue", formatInr(b.mrrSummary?.netMrrPaise)], ["Paid invoices (recurring)", formatInr(b.paidInvoicesRecurringPaise)], ["Paid invoices (one-time)", formatInr(b.paidInvoicesOneTimePaise)]] };
        });
      }
`;
