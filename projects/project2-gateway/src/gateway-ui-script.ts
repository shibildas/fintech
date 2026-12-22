/**
 * Browser script for the merchant dashboard (Project 2). Uses the shared shell helpers:
 * api, runAction, showNotice, statusBadge, formatInr, rupeesOf, validateFields.
 */
export const GATEWAY_UI_SCRIPT = String.raw`
      const EVENT_WORDS = {
        "payment.captured": "Payment received", "payment.failed": "Payment failed", "payment.authorized": "Payment authorised",
        "refund.processed": "Refund sent", "refund.created": "Refund started", "settlement.processed": "Payout sent", "order.paid": "Order paid"
      };
      const PROCESSORS = { ACQ_ALPHA: "Alpha", ACQ_BETA: "Beta", ACQ_GAMMA: "Gamma", PROJECT1_UPI_SWITCH: "UPI network" };
      const METHODS = { CARD: "Card", UPI: "UPI", NETBANKING: "Net banking", WALLET: "Wallet" };
      let refundTarget = null;

      window.onAppAuthenticated = () => { checkParity(null); loadPayments(null); loadAcqHealth(null); loadWebhooks(null); };
      function syncChargeLabel() {
        const p = rupeesOf("ordAmt");
        document.getElementById("chargeBtn").textContent = p > 0 ? "Charge " + formatInr(p) : "Charge";
      }
      function syncMethod() {
        const m = document.getElementById("payMethod").value;
        document.getElementById("fieldsUPI").classList.toggle("hidden", m !== "UPI");
        document.getElementById("fieldsCARD").classList.toggle("hidden", m !== "CARD");
      }

      async function checkParity(btn) {
        const res = await runAction(btn, null, "Checking", async () => {
          const out = await api("GET", "/api/ledger/parity");
          const ok = Boolean(out.body?.parity?.matches);
          return { ...out, successText: ok ? "Your balances match the books" : "Your balances don't match the books", details: false };
        });
        if (!res || res.status !== 200) return;
        const b = res.body.balances || {};
        document.getElementById("kpiAvail").textContent = formatInr(b.available_payout_paise);
        document.getElementById("kpiPayable").textContent = formatInr(b.payable_paise);
        document.getElementById("kpiReserve").textContent = formatInr(b.reserve_paise);
        document.getElementById("kpiFees").textContent = formatInr(Number(b.gateway_revenue_paise || 0) + Number(b.gateway_tax_gst_paise || 0));
        const ok = Boolean(res.body.parity?.matches);
        document.getElementById("kpiParity").innerHTML = '<span class="badge ' + (ok ? "ok" : "err") + '">' + (ok ? "Matches" : "Doesn't match") + '</span>';
      }
      async function runGrepAudit(btn) {
        const res = await runAction(btn, null, "Checking", async () => {
          const out = await api("GET", "/api/pci-grep-audit");
          const ok = Boolean(out.body?.passed);
          return { ...out, successText: ok ? "No card numbers found outside the vault" : "Card numbers found outside the vault",
            note: ok ? "Checked " + plural(out.body?.tracked_pans_checked ?? 0, "test card") + " against every gateway table and log." : "Contact security now.", details: false };
        });
        if (res && res.status === 200) {
          const ok = Boolean(res.body.passed);
          document.getElementById("kpiPci").innerHTML = '<span class="badge ' + (ok ? "ok" : "err") + '">' + (ok ? "Safe" : "Card numbers found") + '</span>';
        }
      }

      async function takePayment(btn) {
        const method = document.getElementById("payMethod").value;
        const rules = [{ id: "ordAmt", check: V.rupees }];
        if (method === "UPI") rules.push({ id: "upiVpa", check: V.vpa }, { id: "upiPin", check: V.pin });
        else rules.push({ id: "cardPan", check: V.luhn }, { id: "cardOtp", check: V.otp });
        if (!validateFields(rules)) return;
        const amountPaise = rupeesOf("ordAmt");
        const res = await runAction(btn, null, "Charging", async () => {
          const ord = await api("POST", "/api/orders", { amountPaise, idempotencyKey: "ui_ord_" + Date.now(), merchantOrderId: "dash_" + Date.now() });
          if (ord.status !== 201) return ord;
          let body = { orderId: ord.body.order.id, method };
          let vaultMeta = null;
          if (method === "CARD") {
            const tok = await api("POST", "/api/vault/tokenize", { cardNumber: document.getElementById("cardPan").value.replace(/[\s-]/g, ""), expiry: "12/29", merchantId: ord.body.order.merchant_id });
            if (tok.status !== 201 && tok.status !== 200) return tok;
            vaultMeta = tok.body;
            const fpEl = document.getElementById("vaultFpInput");
            if (fpEl && vaultMeta?.card_fingerprint) fpEl.value = vaultMeta.card_fingerprint;
            body = { ...body, tokenId: tok.body.token, cardOtp: document.getElementById("cardOtp").value.trim() };
          } else {
            body = { ...body, upiPayerVpa: document.getElementById("upiVpa").value.trim(), upiRawPin: document.getElementById("upiPin").value.trim() };
          }
          const pay = await api("POST", "/api/payments", body);
          if (pay.body?.outcomeUnknown === true) {
            const ref = pay.body.payment?.id || pay.body.pendingPaymentId || "";
            return { ...pay, status: 202, successText: "Waiting for the bank to confirm", details: [["Payment", ref], ["Status", "Confirming with the processor"]],
              note: "The processor didn't answer in time. Don't charge this customer again; the result will appear under Payments once it does." };
          }
          const p = pay.body?.payment;
          if (pay.status === 200 && p && p.state !== "CAPTURED" && p.state !== "AUTHORIZED") {
            return { ...pay, status: 402, body: { error: "The payment was declined (" + statusText(p.state) + "). Nothing was charged." } };
          }
          return { ...pay, successText: formatInr(amountPaise) + " received",
            details: p ? [["Payment", p.id], ["Method", METHODS[p.method] || p.method], ["Processed by", PROCESSORS[p.acquirer_id] || p.acquirer_id], ["Status", statusText(p.state)], ...(vaultMeta?.card_fingerprint ? [["Vault fingerprint", vaultMeta.card_fingerprint], ["Vault key ID", vaultMeta.active_key_id || "k0"]] : [])] : undefined };
        });
        document.getElementById("upiPin").value = ""; document.getElementById("cardOtp").value = "";
        if (res && res.status === 200) { checkParity(null); loadPayments(null); loadWebhooks(null); }
      }

      async function lookupVaultFingerprint(btn) {
        const fp = document.getElementById("vaultFpInput").value.trim();
        const res = await runAction(btn, null, "Searching", async () => {
          const out = await api("GET", "/api/vault/fingerprint/" + encodeURIComponent(fp));
          return {
            ...out,
            successText: "Found " + plural(out.body?.count ?? 0, "matching token") + " (active key " + (out.body?.active_key_id || "k0") + ")",
            details: out.body?.count ? [["Fingerprint", out.body.fingerprint], ["Latest token", out.body.tokens[0].token], ["Network / Last 4", out.body.tokens[0].network + " •••• " + out.body.tokens[0].last_four]] : undefined
          };
        });
        if (res && res.status === 200) {
          const tokens = res.body.tokens || [];
          document.getElementById("vaultFpResult").innerHTML = tokens.length
            ? '<div class="table-wrap" style="margin-top:10px;"><table><thead><tr><th>Token</th><th>Card</th><th>Created</th></tr></thead><tbody>' +
              tokens.map(t => '<tr><td class="mono">' + esc(t.token) + '</td><td>' + esc(t.network) + ' •••• ' + esc(t.last_four) + '</td><td>' + esc(formatWhen(t.created_at)) + '</td></tr>').join("") +
              '</tbody></table></div>'
            : "";
        }
      }

      async function loadPayments(btn) {
        const res = await runAction(btn, null, "Refreshing", async () => ({ ...(await api("GET", "/api/payments")), successText: "Payments updated", details: false }));
        if (!res || res.status !== 200) return;
        const rows = res.body?.payments || [];
        window.__payments = rows;
        document.getElementById("payTableBody").innerHTML = rows.length
          ? rows.map((p, i) => {
              const left = Number(p.amount_paise) - Number(p.refunded_amount_paise || 0);
              const canRefund = left > 0 && (p.state === "CAPTURED" || p.state === "PARTIALLY_REFUNDED" || p.state === "SETTLED");
              return '<tr><td>' + esc(formatWhen(p.created_at)) + '</td><td class="mono">' + esc(p.id) + '</td><td>' + esc(METHODS[p.method] || p.method) + '</td><td class="num"><strong>' + formatInr(p.amount_paise) + '</strong></td><td class="num">' + (p.refunded_amount_paise ? formatInr(p.refunded_amount_paise) : "—") + '</td><td>' + statusBadge(p.state) + '</td><td>' + (canRefund ? '<button class="secondary small" onclick="openRefund(' + i + ')">Refund</button>' : '') + '</td></tr>';
            }).join("")
          : '<tr><td colspan="7" class="empty">No payments yet. Take a test payment or buy something in the demo store.</td></tr>';
      }
      function openRefund(i) {
        const p = (window.__payments || [])[i];
        if (!p) return;
        refundTarget = p;
        const left = Number(p.amount_paise) - Number(p.refunded_amount_paise || 0);
        document.getElementById("refundFor").textContent = p.id;
        document.getElementById("refAmt").value = (left / 100).toFixed(2);
        document.getElementById("refMax").textContent = "Up to " + formatInr(left) + " can be refunded";
        const card = document.getElementById("refundCard");
        card.classList.remove("hidden");
        const holder = card.querySelector(".action-result"); if (holder) holder.innerHTML = "";
        card.scrollIntoView({ behavior: "smooth", block: "center" });
        document.getElementById("refAmt").focus();
      }
      function closeRefund() { refundTarget = null; document.getElementById("refundCard").classList.add("hidden"); }
      async function issueRefund(btn) {
        if (!refundTarget) return;
        if (!validateFields([{ id: "refAmt", check: V.rupees }])) return;
        const amountPaise = rupeesOf("refAmt");
        const res = await runAction(btn, null, "Refunding", async () => ({
          ...(await api("POST", "/api/refunds", { paymentId: refundTarget.id, amountPaise, idempotencyKey: "ui_ref_" + Date.now() })),
          successText: formatInr(amountPaise) + " refunded",
          note: "The customer usually sees the money in 5 to 7 working days.",
          details: [["Payment", refundTarget.id]]
        }));
        if (res && (res.status === 201 || res.status === 200)) {
          checkParity(null);
          await loadPayments(null);
          const fresh = (window.__payments || []).find(p => p.id === refundTarget?.id);
          if (fresh) {
            refundTarget = fresh;
            const left = Number(fresh.amount_paise) - Number(fresh.refunded_amount_paise || 0);
            document.getElementById("refAmt").value = left > 0 ? (left / 100).toFixed(2) : "";
            document.getElementById("refMax").textContent = left > 0 ? "Up to " + formatInr(left) + " more can be refunded" : "This payment is fully refunded";
          }
        }
      }

      async function runPayout(btn) {
        const res = await runAction(btn, null, "Paying out", async () => {
          const out = await api("POST", "/api/payouts/run", {});
          const b = out.body || {};
          return { ...out, successText: Number(b.net_paise) > 0 ? formatInr(b.net_paise) + " is on its way to your bank" : "Nothing to pay out yet",
            note: Number(b.net_paise) > 0 ? "It normally arrives the next working day." : "Payouts include payments captured since the last payout.",
            details: [["Payments total", formatInr(b.gross_paise)], ["Gateway fees", formatInr(b.fees_paise)], ["GST on fees", formatInr(b.tax_paise)], ["You receive", formatInr(b.net_paise)]] };
        });
        const csv = res?.body?.report_csv;
        const notice = btn.closest(".card").querySelector(".action-result .notice.ok");
        if (csv && notice) notice.insertAdjacentHTML("beforeend", '<button class="secondary small" style="margin-top:12px;" onclick="downloadStatement()">Download statement (CSV)</button>');
        window.__payoutCsv = csv ? { csv, name: (res.body.period_label || "payout") + ".csv" } : null;
        if (res && res.status === 200) checkParity(null);
      }
      function downloadStatement() {
        const f = window.__payoutCsv; if (!f) return;
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([f.csv], { type: "text/csv" }));
        a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }

      async function loadAcqHealth(btn) {
        const res = await runAction(btn, null, "Refreshing", async () => ({ ...(await api("GET", "/api/acquirers/health")), successText: "Processor status updated", details: false }));
        if (!res || res.status !== 200) return;
        const list = (res.body?.snapshots || []).filter(a => a.method === "CARD" || !a.method);
        document.getElementById("acqTableBody").innerHTML = list.map(a =>
          '<tr><td><strong>' + esc(PROCESSORS[a.acquirer_id] || a.acquirer_id) + '</strong></td><td>' + (a.state === "HEALTHY" ? '<span class="badge ok">Healthy</span>' : a.state === "DEGRADED" ? '<span class="badge warn">Slow</span>' : '<span class="badge err" title="' + esc(a.state) + '">Unavailable</span>') + '</td><td class="num">' + esc(a.success_rate_percent ?? 100) + '%</td><td class="num">' + esc(a.p95_latency_ms ?? 0) + ' ms</td><td class="num">' + esc(a.timeout_count ?? 0) + '</td></tr>'
        ).join("") || '<tr><td colspan="5" class="empty">No processors connected.</td></tr>';
      }
      async function setAcqChaos(btn, forceDown) {
        const id = document.getElementById("acqId").value;
        const name = PROCESSORS[id] || id;
        const res = await runAction(btn, null, forceDown ? "Taking down" : "Restoring", async () => ({
          ...(await api("PUT", "/api/acquirers/" + encodeURIComponent(id) + "/chaos", { forceDown, technicalFailureRatePercent: forceDown ? (Number(document.getElementById("acqFailPct").value) || 0) : 0, latencyMs: forceDown ? (Number(document.getElementById("acqLatency").value) || 0) : 0 })),
          successText: forceDown ? name + " is now down" : name + " is working again",
          note: forceDown ? "Charge a test card: it will be routed to another processor." : undefined, details: false
        }));
        if (res && res.status === 200) loadAcqHealth(null);
      }

      async function setWebhook500(btn, flag) {
        return runAction(btn, null, "Updating", async () => ({ ...(await api("PUT", "/api/webhooks/demo-receiver", { simulateServer500: flag })),
          successText: flag ? "Your server will now reject webhooks" : "Your server accepts webhooks again",
          note: flag ? "New deliveries will fail and be retried. Use Resend once it works again." : undefined, details: false }));
      }
      async function loadWebhooks(btn) {
        const res = await runAction(btn, null, "Refreshing", async () => ({ ...(await api("GET", "/api/webhooks/deliveries")), successText: "Deliveries updated", details: false }));
        if (!res || res.status !== 200) return;
        const rows = res.body?.deliveries || [];
        document.getElementById("whTableBody").innerHTML = rows.length
          ? rows.slice(0, 20).map(d =>
              '<tr><td>' + esc(formatWhen(d.created_at)) + '</td><td>' + esc(EVENT_WORDS[d.event_type] || d.event_type) + ' <span class="muted mono">' + esc(d.event_type) + '</span></td><td>' + (d.status === "GAVE_UP" ? '<span class="badge err">Failed</span>' : statusBadge(d.status)) + '</td><td class="num">' + esc(d.attempt ?? 0) + '</td><td><button class="secondary small" onclick="resendWhById(this, \'' + esc(d.id) + '\')">Resend</button></td></tr>'
            ).join("")
          : '<tr><td colspan="5" class="empty">No deliveries yet. They appear after a payment, refund or payout.</td></tr>';
      }
      async function resendWhById(btn, id) {
        const res = await runAction(btn, null, "Resending", async () => ({ ...(await api("POST", "/api/webhooks/deliveries/" + encodeURIComponent(id) + "/resend", {})), successText: "Webhook sent again", details: false }));
        if (res && res.status === 200) loadWebhooks(null);
      }
      async function rotateKey(btn) {
        const res = await runAction(btn, null, "Creating", async () => ({ ...(await api("POST", "/api/keys/rotate", { overlapWindowMs: 900000 })), successText: "New secret created", details: false, silent: true }));
        if (!res || res.status !== 200) return;
        document.getElementById("newSecret").innerHTML = '<div class="notice ok"><strong>Copy your new secret now</strong><p>For your security it won\'t be shown again. The old secret stops working at ' + esc(formatWhen(res.body.previousSecretExpiresAt)) + '.</p><dl><dt>Key ID</dt><dd class="mono">' + esc(res.body.keyId) + '</dd><dt>Secret</dt><dd class="mono" id="secretVal">' + esc(res.body.newSecret) + '</dd></dl><button class="secondary small" style="margin-top:10px;" onclick="navigator.clipboard.writeText(document.getElementById(\'secretVal\').textContent).then(() => toast(\'Secret copied\', \'ok\'))">Copy secret</button></div>';
        toast("New secret created", "ok");
      }
`;
