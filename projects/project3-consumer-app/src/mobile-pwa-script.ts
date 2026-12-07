/**
 * Browser script for the customer UPI app (Project 3, `GET /mobile`). Depends on the
 * device-signing helpers (kvGet, signedFetch, pinProof, completeSetup, postJson).
 */
export const MOBILE_APP_SCRIPT = String.raw`
    const HISTORY_KEY = "fintech_p3_pending_txns";
    const REQUESTS_KEY = "fintech_p3_requests";
    const TAB_VIEWS = ["home", "history", "requests", "mandates"];
    const PAY_KINDS = {
      VPA: { title: "Pay to UPI ID", label: "UPI ID", placeholder: "name@bank", help: "Try shop@psp2 or coffee@psp2." },
      MOBILE: { title: "Pay to phone number", label: "Phone number", placeholder: "10-digit mobile number", help: "Works for phone numbers registered on a UPI app." },
      QR: { title: "Scan QR code", label: "QR code", placeholder: "upi://pay?pa=…", help: "The camera isn't available in test mode, so we've filled in a shop's QR code for you.", value: "upi://pay?pa=shop@psp2&pn=Acme%20Store" },
      BANK_IFSC: { title: "Pay to bank account", label: "Account number", placeholder: "Account number", help: "Try account 765432103344 with IFSC BNKC0001234." }
    };
    let device = null, signup = null, draft = null, lastTxnId = null;
    const $ = id => document.getElementById(id);
    const inr = p => "₹" + (Number(p || 0) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const when = iso => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const load = k => { try { return JSON.parse(localStorage.getItem(k) || "[]"); } catch { return []; } };
    const save = (k, v) => localStorage.setItem(k, JSON.stringify(v.slice(0, 30)));
    const STATUS = { SUCCESS: ["Paid", "ok"], PENDING: ["Pending", "warn"], FAILED: ["Failed", "err"], REVERSED: ["Refunded", "neutral"], APPROVED: ["Paid", "ok"], DECLINED: ["Declined", "neutral"], EXPIRED: ["Expired", "neutral"], BLOCKED: ["Blocked", "err"] };
    const badge = s => { const w = STATUS[s] || [s, "neutral"]; return '<span class="badge ' + w[1] + '">' + esc(w[0]) + '</span>'; };

    function go(view) {
      document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + view));
      document.querySelectorAll("#tabs button").forEach(b => { const on = b.dataset.view === view; b.classList.toggle("active", on); b.setAttribute("aria-current", on ? "page" : "false"); });
      $("tabs").classList.toggle("hidden", !device || !TAB_VIEWS.includes(view) && view !== "result");
      if (view === "home") renderRecent();
      if (view === "history") renderHistory();
      if (view === "requests") renderRequests();
      if (view === "mandates") loadMandates();
      document.querySelector("main").scrollTop = 0;
    }
    function flash(msg) {
      const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
      clearTimeout(flash.timer); flash.timer = setTimeout(() => t.classList.add("hidden"), 3500);
    }
    function err(id, msg) { const el = $(id); if (!msg) { el.classList.add("hidden"); return; } el.textContent = msg; el.classList.remove("hidden"); }
    async function busy(btn, label, fn) {
      const orig = btn.textContent; btn.disabled = true; btn.textContent = label;
      try { return await fn(); } finally { btn.disabled = false; btn.textContent = orig; }
    }
    function enterApp() {
      $("hello").textContent = "Hi, " + (device.name || "there").split(" ")[0];
      $("myVpa").textContent = device.vpa;
      $("myVpa").classList.remove("hidden");
      go("home");
    }

    /* One-time setup */
    $("suSend").addEventListener("click", () => busy($("suSend"), "Sending…", async () => {
      err("suErr1");
      const mobile = $("suMobile").value.replace(/\D/g, ""), name = $("suName").value.trim();
      if (name.length < 2) return err("suErr1", "Enter your name as it appears on your bank account.");
      if (!/^[6-9]\d{9}$/.test(mobile)) return err("suErr1", "Enter a 10-digit Indian mobile number.");
      const r = await postJson("/api/signup", { mobileNumber: mobile, fullName: name }).catch(() => null);
      if (!r || !r.ok) return err("suErr1", r?.body?.error || "We couldn't send the code. Check your connection and try again.");
      signup = { mobile, name };
      $("suSentTo").textContent = "We sent it to +91 " + mobile.slice(0, 5) + " " + mobile.slice(5) + ".";
      go("setup2"); $("suOtp").focus();
    }));
    $("suBack").addEventListener("click", () => go("setup1"));
    $("suVerify").addEventListener("click", () => busy($("suVerify"), "Checking…", async () => {
      err("suErr2");
      const otp = $("suOtp").value.trim();
      if (!/^\d{6}$/.test(otp)) return err("suErr2", "Enter the 6-digit code.");
      const r = await postJson("/api/otp/verify", { mobileNumber: signup.mobile, otp }).catch(() => null);
      if (!r || !r.ok) return err("suErr2", r?.status === 401 || r?.status === 400 ? "That code isn't right. Check the SMS and try again." : (r?.body?.error || "We couldn't check the code. Try again."));
      signup.customer = r.body.customer; signup.onboardingToken = r.body.onboardingToken;
      go("setup3"); $("suPin").focus();
    }));
    $("suFinish").addEventListener("click", () => busy($("suFinish"), "Setting up…", async () => {
      err("suErr3");
      const pin = $("suPin").value.trim();
      if (!/^\d{4,6}$/.test(pin)) return err("suErr3", "Your UPI PIN must be 4 to 6 digits.");
      if (pin !== $("suPin2").value.trim()) return err("suErr3", "The two PINs don't match. Enter them again.");
      try {
        device = await completeSetup({ customer: signup.customer, onboardingToken: signup.onboardingToken, fullName: signup.name, rawPin: pin });
        enterApp();
      } catch (e) { err("suErr3", e.message); }
    }));

    /* Pay */
    document.querySelectorAll("[data-pay]").forEach(b => b.addEventListener("click", () => {
      const kind = b.dataset.pay, cfg = PAY_KINDS[kind];
      draft = { payPath: kind };
      $("payTitle").textContent = cfg.title; $("payTargetLabel").textContent = cfg.label;
      $("payTarget").placeholder = cfg.placeholder; $("payTarget").value = cfg.value || "";
      $("payTarget").inputMode = kind === "MOBILE" || kind === "BANK_IFSC" ? "numeric" : "text";
      $("payHelp").textContent = cfg.help; $("ifscWrap").classList.toggle("hidden", kind !== "BANK_IFSC");
      $("payAmt").value = ""; $("payNote").value = ""; err("payErr");
      go("pay"); (cfg.value ? $("payAmt") : $("payTarget")).focus();
    }));
    document.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => go(b.dataset.go)));
    $("payNext").addEventListener("click", () => {
      err("payErr");
      const target = $("payTarget").value.trim(), amt = $("payAmt").value.replace(/[₹,\s]/g, "");
      const k = draft.payPath;
      if (k === "VPA" && !/^[a-z0-9._-]{2,64}@[a-z0-9]{2,32}$/i.test(target)) return err("payErr", "Enter a UPI ID like name@bank.");
      if (k === "MOBILE" && !/^[6-9]\d{9}$/.test(target)) return err("payErr", "Enter a 10-digit mobile number.");
      if (k === "QR" && !/^upi:\/\/pay\?/i.test(target)) return err("payErr", "That isn't a UPI QR code.");
      if (k === "BANK_IFSC" && (!/^\d{9,18}$/.test(target) || !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test($("payIfsc").value.trim()))) return err("payErr", "Enter the account number and an 11-character IFSC code.");
      if (!/^\d+(\.\d{1,2})?$/.test(amt) || Number(amt) <= 0) return err("payErr", "Enter an amount, like 250.");
      if (Number(amt) > 100000) return err("payErr", "UPI payments can be up to ₹1,00,000 at a time.");
      const qrName = k === "QR" ? new URLSearchParams(target.split("?")[1] || "").get("pn") : null;
      Object.assign(draft, { target, ifsc: $("payIfsc").value.trim().toUpperCase(), amountPaise: Math.round(Number(amt) * 100), note: $("payNote").value.trim(),
        label: k === "QR" ? (qrName || "QR merchant") : k === "BANK_IFSC" ? "A/c ••" + target.slice(-4) + " · " + $("payIfsc").value.trim().toUpperCase() : target });
      $("cfAmt").textContent = inr(draft.amountPaise);
      $("cfTo").textContent = "to " + draft.label;
      $("cfFrom").textContent = "From " + device.bank + " ••" + device.accountMasked.slice(-4) + " · " + device.vpa;
      $("cfPay").textContent = "Pay " + inr(draft.amountPaise);
      $("cfPin").value = ""; err("cfErr");
      go("confirm"); $("cfPin").focus();
    });
    function upsertHistory(entry) {
      const list = load(HISTORY_KEY).filter(x => x.clientTxnId !== entry.clientTxnId);
      list.unshift(entry); save(HISTORY_KEY, list);
    }
    $("cfPay").addEventListener("click", () => busy($("cfPay"), "Paying…", async () => {
      err("cfErr");
      const pin = $("cfPin").value.trim();
      if (!/^\d{4,6}$/.test(pin)) return err("cfErr", "Enter your 4 to 6 digit UPI PIN.");
      const clientTxnId = "UPI" + Date.now();
      const entry = { clientTxnId, label: draft.label, amountPaise: draft.amountPaise, status: "PENDING", at: new Date().toISOString() };
      let r;
      try {
        const proof = await pinProof(device, pin);
        const p = { customerId: device.customerId, clientTxnId, payPath: draft.payPath, payerVpa: device.vpa, amountPaise: draft.amountPaise, rawPin: pin, note: draft.note || undefined, ...proof };
        if (draft.payPath === "VPA") p.payeeVpa = draft.target;
        else if (draft.payPath === "QR") p.qrUri = draft.target;
        else if (draft.payPath === "MOBILE") p.payeeMobile = draft.target;
        else { p.payeeAccountNumber = draft.target; p.payeeIfsc = draft.ifsc; }
        upsertHistory(entry);
        r = await signedFetch(device, "POST", "/api/pay", p);
      } catch (e) {
        if (e instanceof TypeError) { showResult(entry); return; }
        return err("cfErr", e.message);
      }
      if (r.status === 503) { showResult(entry); return; }
      if (!r.ok) {
        save(HISTORY_KEY, load(HISTORY_KEY).filter(x => x.clientTxnId !== clientTxnId));
        const m = String(r.body.error || "");
        return err("cfErr", /locked/i.test(m) ? "Too many wrong PINs. Your UPI PIN is locked for a while. Try again later or reset it with your bank." : /pin/i.test(m) ? "Incorrect UPI PIN. Try again." : /limit/i.test(m) ? "This payment is over your daily UPI limit." : /not found/i.test(m) ? "We couldn't find that person. Check the details and try again." : (m || "The payment didn't go through. You haven't been charged."));
      }
      const tx = r.body;
      Object.assign(entry, { status: tx.status, label: tx.payee_display_name ? tx.payee_display_name + " (" + (draft.payPath === "BANK_IFSC" ? entry.label : tx.payee_vpa) + ")" : entry.label, rrn: tx.switch_rrn, message: tx.honest_status_message });
      upsertHistory(entry); showResult(entry);
    }));
    function showResult(e) {
      lastTxnId = e.clientTxnId;
      const s = e.status;
      const look = s === "SUCCESS" ? ["var(--ok)", "✓", inr(e.amountPaise) + " paid", "to " + e.label]
        : s === "PENDING" ? ["var(--warn)", "…", "Payment pending", "Your bank hasn't confirmed yet. Don't pay again. We'll update this payment's status; you can also check it below."]
        : s === "REVERSED" ? ["var(--err)", "!", "Payment failed", "Any money taken from your account has been returned."]
        : ["var(--err)", "!", "Payment failed", "No money was taken from your account."];
      $("rsIcon").style.background = look[0]; $("rsIcon").textContent = look[1];
      $("rsTitle").textContent = look[2]; $("rsText").textContent = look[3];
      const rows = [["Amount", inr(e.amountPaise)], ["To", e.label], ["From", device.vpa], ["UPI reference", e.rrn || "Not yet assigned"], ["Transaction ID", e.clientTxnId], ["When", when(e.at)]];
      $("rsList").innerHTML = rows.map(r => "<dt>" + esc(r[0]) + "</dt><dd>" + esc(r[1]) + "</dd>").join("");
      $("rsCheck").classList.toggle("hidden", s !== "PENDING");
      go("result");
    }
    async function checkStatus(id) {
      const r = await signedFetch(device, "GET", "/api/transactions/" + encodeURIComponent(id)).catch(() => null);
      const list = load(HISTORY_KEY), e = list.find(x => x.clientTxnId === id);
      if (!e) return null;
      if (r && r.ok) { Object.assign(e, { status: r.body.status, rrn: r.body.switch_rrn || e.rrn }); save(HISTORY_KEY, list); }
      return { entry: e, reached: Boolean(r && r.ok) };
    }
    $("rsCheck").addEventListener("click", () => busy($("rsCheck"), "Checking…", async () => {
      const out = await checkStatus(lastTxnId);
      if (out && !out.reached) { $("rsText").textContent = "Still no answer from your bank. Check again in a minute. Don't pay again."; return; }
      if (out) showResult(out.entry);
    }));

    function itemHtml(e, extra) {
      return '<div class="item"><div class="top"><strong>' + esc(e.label) + '</strong><strong>' + inr(e.amountPaise) + '</strong></div><div class="top sub"><span>' + esc(when(e.at)) + '</span>' + badge(e.status) + '</div>' + (extra || "") + '</div>';
    }
    function renderRecent() {
      const list = load(HISTORY_KEY).slice(0, 3);
      $("homeRecent").innerHTML = list.length ? list.map(e => itemHtml(e)).join("") : '<div class="empty">Your payments will show up here.</div>';
    }
    function renderHistory() {
      const list = load(HISTORY_KEY);
      $("historyList").innerHTML = (list.length ? list.map(e => itemHtml(e, e.status === "PENDING" ? '<div class="btns"><button class="mbtn alt" onclick="refreshOne(this, \'' + esc(e.clientTxnId) + '\')">Check status</button></div>' : '')).join("") : '<div class="empty">No payments yet.</div>') +
        '<button class="cta ghost" style="margin-top:24px;" onclick="resetPhone()">Remove UPI from this phone</button>';
    }
    window.refreshOne = (btn, id) => busy(btn, "Checking…", async () => { await checkStatus(id); renderHistory(); });
    window.resetPhone = async () => {
      if (!confirm("Remove your UPI account from this phone? You'll need to set it up again.")) return;
      await kvClear(); localStorage.removeItem(HISTORY_KEY); localStorage.removeItem(REQUESTS_KEY); location.reload();
    };

    /* Money requests (collect) */
    function renderRequests() {
      const list = load(REQUESTS_KEY);
      $("requestList").innerHTML = list.length ? list.map(c =>
        '<div class="item"><div class="top"><strong>' + esc(c.requester_vpa) + '</strong><strong>' + inr(c.amount_paise) + '</strong></div><div class="top sub"><span>' + esc(c.note || "Payment request") + '</span>' + badge(c.status) + '</div>' +
        (c.status === "PENDING" ? '<label for="rqPin_' + esc(c.id) + '">UPI PIN to pay</label><input id="rqPin_' + esc(c.id) + '" type="password" inputmode="numeric" maxlength="6" /><div class="btns"><button class="mbtn" onclick="payRequest(this, \'' + esc(c.id) + '\')">Pay</button><button class="mbtn alt" onclick="declineRequest(this, \'' + esc(c.id) + '\')">Decline</button><button class="mbtn alt" onclick="blockRequest(this, \'' + esc(c.id) + '\')">Block</button></div>' : '') +
        '</div>').join("") : '<div class="empty">No requests right now.</div>';
    }
    function setRequest(id, patch) { const list = load(REQUESTS_KEY); const c = list.find(x => x.id === id); if (c) Object.assign(c, patch); save(REQUESTS_KEY, list); renderRequests(); }
    $("rqSimulate").addEventListener("click", () => busy($("rqSimulate"), "Requesting…", async () => {
      const r = await signedFetch(device, "POST", "/api/collects", { requesterVpa: "shop@psp2", payerVpa: device.vpa, amountPaise: 15000, note: "Order #" + Math.floor(1000 + Math.random() * 9000) });
      if (!r.ok) { flash(r.body.error || "Couldn't create a test request."); return; }
      const c = r.body.collect || r.body; const list = load(REQUESTS_KEY); list.unshift(c); save(REQUESTS_KEY, list); renderRequests();
    }));
    window.payRequest = (btn, id) => busy(btn, "Paying…", async () => {
      const pin = $("rqPin_" + id).value.trim();
      if (!/^\d{4,6}$/.test(pin)) { $("rqPin_" + id).focus(); return; }
      const proof = await pinProof(device, pin).catch(() => null);
      const r = await signedFetch(device, "POST", "/api/collects/" + encodeURIComponent(id) + "/approve", { rawPin: pin, ...(proof || {}) });
      if (!r.ok) { flash(/pin/i.test(r.body.error || "") ? "Incorrect UPI PIN. Try again." : (r.body.error || "The payment didn't go through.")); return; }
      setRequest(id, { status: "APPROVED" });
      flash("Paid " + inr(load(REQUESTS_KEY).find(x => x.id === id)?.amount_paise) + " to " + (load(REQUESTS_KEY).find(x => x.id === id)?.requester_vpa || "the requester"));
    });
    window.declineRequest = (btn, id) => busy(btn, "…", async () => { const r = await signedFetch(device, "POST", "/api/collects/" + encodeURIComponent(id) + "/decline", {}); if (r.ok) setRequest(id, { status: "DECLINED" }); });
    window.blockRequest = (btn, id) => busy(btn, "…", async () => {
      const c = load(REQUESTS_KEY).find(x => x.id === id); if (!c) return;
      const r = await signedFetch(device, "POST", "/api/collects/block", { payerVpa: device.vpa, requesterVpa: c.requester_vpa });
      if (r.ok) { await signedFetch(device, "POST", "/api/collects/" + encodeURIComponent(id) + "/decline", {}); setRequest(id, { status: "BLOCKED" }); }
    });

    /* AutoPay */
    async function loadMandates() {
      const el = $("mandateList");
      try {
        const res = await fetch(base + "/api/mandates");
        const items = (await res.json()).mandates || [];
        const freq = { MONTHLY: "every month", WEEKLY: "every week", YEARLY: "every year", AS_PRESENTED: "when billed" };
        const st = { ACTIVE: ["Active", "ok"], PENDING_APPROVAL: ["Needs your approval", "warn"], PAUSED: ["Paused", "neutral"], REVOKED: ["Cancelled", "err"] };
        el.innerHTML = items.length ? items.map(m => {
          const s = st[m.state] || [m.state, "neutral"];
          return '<div class="item"><div class="top"><strong>' + esc(m.merchantName) + '</strong><span class="badge ' + s[1] + '">' + esc(s[0]) + '</span></div>' +
            '<div class="sub">Up to ' + inr(m.maxAmountPaise) + ' ' + esc(freq[m.frequency] || String(m.frequency).toLowerCase()) + ' · Mandate ' + esc(m.umrn) + '</div>' +
            (m.state === "PENDING_APPROVAL" ? '<label for="mPin_' + esc(m.id) + '">UPI PIN to approve</label><input id="mPin_' + esc(m.id) + '" type="password" inputmode="numeric" maxlength="6" /><div class="btns"><button class="mbtn" onclick="approveMandate(this, \'' + esc(m.id) + '\')">Approve AutoPay</button></div>' : '') + '</div>';
        }).join("") : '<div class="empty">No AutoPay set up.</div>';
      } catch { el.innerHTML = '<div class="empty">We couldn\'t load your AutoPay list. Check your connection.</div>'; }
    }
    window.approveMandate = (btn, id) => busy(btn, "Approving…", async () => {
      const pin = $("mPin_" + id).value.trim();
      if (!/^\d{4,6}$/.test(pin)) { $("mPin_" + id).focus(); return; }
      const res = await fetch(base + "/api/mandates/" + encodeURIComponent(id) + "/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pin }) });
      if (res.ok) { flash("AutoPay approved"); loadMandates(); } else flash("Couldn't approve. Check your PIN and try again.");
    });

    document.querySelectorAll("#tabs button").forEach(b => b.addEventListener("click", () => go(b.dataset.view)));
    (async function boot() {
      try { device = await kvGet("device"); } catch { device = null; }
      if (device && device.privateKey) enterApp(); else { device = null; go("setup1"); }
    })();
`;
