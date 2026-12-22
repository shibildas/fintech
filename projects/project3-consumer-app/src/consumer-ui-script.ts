/**
 * Browser script for the UPI app operations console (Project 3). Uses the shared shell
 * helpers: api, runAction, showNotice, statusBadge, formatInr, rupeesOf, validateFields.
 */
export const CONSUMER_CONSOLE_SCRIPT = String.raw`
      let disputeId = "";
      const DECISIONS = { ALLOW: ["Goes through", "ok"], STEP_UP: ["Needs an extra check", "warn"], BLOCK: ["Blocked", "err"], DECLINE: ["Blocked", "err"] };
      function decisionBadge(d) { const w = DECISIONS[d] || [d, "neutral"]; return '<span class="badge ' + w[1] + '">' + esc(w[0]) + '</span>'; }

      async function toggleAirplane(btn, enabled) {
        return runAction(btn, null, "Updating", async () => ({ ...(await api("PUT", "/api/chaos/airplane-mode", { enabled })),
          successText: enabled ? "The app's connection is cut" : "The app's connection is back",
          note: enabled ? "Pay from the app now: you'll see the payment marked as pending." : "In the app, open History and tap Check status on the pending payment.", details: false }));
      }

      async function scoreRisk(btn) {
        if (!validateFields([{ id: "rPayee", check: V.vpa }, { id: "rAmt", check: V.rupees }])) return;
        const res = await runAction(btn, null, "Checking", async () => {
          const out = await api("POST", "/api/risk/score", { payeeVpa: document.getElementById("rPayee").value.trim(), amountPaise: rupeesOf("rAmt"), isNewCounterparty: document.getElementById("rNew").value === "yes" });
          const b = out.body || {};
          const reasons = (b.fired_rules || []).map(r => [r.reason || r.ruleId, "+" + r.weight + " points"]);
          return { ...out, successText: "Decision: " + (DECISIONS[b.decision]?.[0] || b.decision) + " (risk score " + b.total_score + ")",
            note: reasons.length ? "Why:" : "No rules flagged this payment.",
            details: reasons.concat([["Checked in", Number(b.latency_ms ?? 0).toFixed(2) + " ms"], ["Rules version", b.ruleset_version || "—"]]) };
        });
        if (res && res.status === 200) document.getElementById("kpiRiskDec").innerHTML = decisionBadge(res.body.decision);
      }
      async function toggleRiskFallback(btn, enabled) {
        return runAction(btn, null, "Updating", async () => ({ ...(await api("PUT", "/api/risk/timeout-fallback", { enabled })),
          successText: enabled ? "Fraud checks now behave as if they timed out" : "Fraud checks are back to normal", details: false }));
      }
      async function runShadow100(btn) {
        const res = await runAction(btn, null, "Testing", async () => {
          const out = await api("POST", "/api/risk/shadow/run-100", {});
          const b = out.body || {};
          const moves = Object.entries(b.transitions || {}).map(([k, n]) => {
            const [from, to] = k.split("->");
            return [(DECISIONS[from]?.[0] || from) + " → " + (DECISIONS[to]?.[0] || to), plural(n, "payment")];
          });
          if (out.status === 200 && !Number(b.totalPaymentsEvaluated)) {
            return { ...out, successText: "The stricter rules are already live", note: "There's no newer rule set to test right now.", details: false };
          }
          return { ...out, successText: "The new rules agree on " + (b.agreementRatePercent ?? 0) + "% of payments",
            note: moves.length ? "Where they differ:" : "Both rule sets made the same decision every time.", details: moves };
        });
        if (res && res.status === 200 && Number(res.body.totalPaymentsEvaluated)) {
          document.getElementById("kpiShdAgree").textContent = (res.body.agreementRatePercent ?? 0) + "%";
          document.getElementById("kpiShdTotal").textContent = "Across " + plural(res.body.totalPaymentsEvaluated ?? 0, "test payment");
        }
      }
      async function promoteShadow(btn) {
        return runAction(btn, null, "Switching", async () => {
          const out = await api("POST", "/api/risk/shadow/promote", {});
          const b = out.body || {};
          return { ...out, successText: "The stricter rules are now live", details: [["Extra check from score", String(b.stepUpThreshold ?? "—")], ["Blocked from score", String(b.declineThreshold ?? "—")], ["Rules", String((b.rules || []).length)]] };
        });
      }

      function showDispute(d) {
        disputeId = d.id;
        document.getElementById("disputeCard").classList.remove("hidden");
        document.getElementById("dIdLabel").textContent = d.id;
        document.getElementById("dState").innerHTML = statusBadge(d.state);
      }
      async function openDispute(btn) {
        if (!validateFields([{ id: "dRrn", check: v => /^\d{12}$/.test(v) ? "" : "A UPI reference has 12 digits" }, { id: "dAmt", check: V.rupees }])) return;
        const res = await runAction(btn, null, "Opening", async () => {
          const out = await api("POST", "/api/disputes", { switchRrn: document.getElementById("dRrn").value.trim(), amountPaise: rupeesOf("dAmt") });
          return { ...out, successText: "Dispute opened", details: out.body?.id ? [["Dispute", out.body.id], ["Amount", formatInr(out.body.amount_paise)], ["Resolve by", formatWhen(out.body.sla_deadline_at)]] : undefined };
        });
        if (res && res.status === 201) showDispute(res.body);
      }
      async function fireReversal(btn) {
        const res = await runAction(btn, null, "Updating", async () => {
          const out = await api("POST", "/api/disputes/switch-reversal", { switchRrn: document.getElementById("dRrn").value.trim() });
          const n = Array.isArray(out.body?.resolved) ? out.body.resolved.length : (out.body?.resolved ? 1 : 0);
          return { ...out, successText: n ? "Dispute resolved: the customer has their money back" : "No open dispute for this reference", details: false };
        });
        if (res && res.status === 200) { const d = Array.isArray(res.body.resolved) ? res.body.resolved[0] : res.body.resolved; if (d && d.id) showDispute(d); }
      }
      async function escalateDispute(btn) {
        if (!disputeId) return;
        const res = await runAction(btn, null, "Escalating", async () => ({ ...(await api("POST", "/api/disputes/" + encodeURIComponent(disputeId) + "/escalate", { reason: "Escalated from the dispute desk" })),
          successText: "Escalated to NPCI", note: "Download the case file and attach it to the NPCI complaint.", details: false }));
        if (res && res.status === 200) showDispute(res.body);
      }
      async function downloadCaseFile(btn) {
        if (!disputeId) return;
        const res = await runAction(btn, null, "Preparing", async () => ({ ...(await api("GET", "/api/disputes/" + encodeURIComponent(disputeId) + "/case-file")), successText: "Case file downloaded", details: false }));
        if (res && res.status === 200) {
          const a = document.createElement("a");
          a.href = URL.createObjectURL(new Blob([JSON.stringify(res.body, null, 2)], { type: "application/json" }));
          a.download = "npci-case-" + disputeId + ".json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }
      }
      let activeUdirCaseId = null;
      function renderUdirState(c) {
        activeUdirCaseId = c.case_id;
        document.getElementById("udirActions").classList.remove("hidden");
        document.getElementById("udirCaseId").textContent = c.case_id + " (" + c.reason_code + ")";
        document.getElementById("udirState").innerHTML = statusBadge(c.state);
      }
      async function useLatestUdirPayment(btn) {
        const res = await runAction(btn, null, "Looking up", async () => {
          const out = await api("GET", "/api/udir/payments");
          const latest = out.body?.payments?.[0];
          return { ...out, successText: latest ? "Filled in payment " + latest.rrn : "No payments yet. Pay from the customer app first.", details: latest ? [["From", latest.payer_vpa], ["To", latest.payee_vpa || "-"], ["Amount", formatInr(latest.amount_paise)]] : undefined };
        });
        const latest = res && res.status === 200 ? res.body?.payments?.[0] : null;
        if (latest) {
          document.getElementById("udirRrn").value = latest.rrn;
          document.getElementById("udirAmt").value = (latest.amount_paise / 100).toFixed(2);
        }
      }
      async function raiseUdirCase(btn) {
        const reasonCode = document.getElementById("udirCode").value;
        const switchRrn = document.getElementById("udirRrn").value.trim();
        const amountPaise = rupeesOf("udirAmt");
        const res = await runAction(btn, null, "Raising", async () => {
          const out = await api("POST", "/api/udir/cases", { reasonCode, switchRrn, amountPaise });
          return { ...out, successText: "UDIR case " + (out.body?.case_id || "") + " raised", details: out.body?.case_id ? [["Reason", out.body.reason_code], ["Amount", formatInr(out.body.amount_paise)], ["SLA deadline", formatWhen(out.body.sla_deadline_at)]] : undefined };
        });
        if (res && res.status === 201) renderUdirState(res.body);
      }
      async function moveUdirState(btn, toState) {
        if (!activeUdirCaseId) return;
        const res = await runAction(btn, null, "Updating", async () => {
          const out = await api("POST", "/api/udir/cases/" + encodeURIComponent(activeUdirCaseId) + "/transition", { toState });
          return { ...out, successText: "Moved UDIR case to " + toState, details: false };
        });
        if (res && res.status === 200) renderUdirState(res.body);
      }
      async function approveUdirCase(btn) {
        if (!activeUdirCaseId) return;
        const res = await runAction(btn, null, "Settling", async () => {
          const out = await api("POST", "/api/udir/cases/" + encodeURIComponent(activeUdirCaseId) + "/approve", {});
          return { ...out, successText: out.body?.alreadySettled ? "Already settled (idempotent)" : "Adjustment credited to customer bank account", details: out.body?.adjustmentRef ? [["Adjustment ref", out.body.adjustmentRef], ["Status", "APPROVED_REFUND"]] : undefined };
        });
        if (res && res.status === 200 && res.body?.disputeCase) renderUdirState(res.body.disputeCase);
      }
`;
