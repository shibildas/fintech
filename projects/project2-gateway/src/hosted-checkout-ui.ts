/**
 * Project 2 — Hosted Checkout page (`GET /checkout/:orderId`).
 *
 * Mobile-first, zero external CSS/JS. Works like a real payment page: the shopper picks a
 * method, sees which test details to use, pays, and lands on a clear success or failure
 * screen with a way back to the store. Card numbers go straight to the vault for a token.
 */

export interface HostedCheckoutViewData {
  orderId: string;
  merchantName: string;
  amountPaise: number;
  currency: string;
  state: string;
  expiresAt: string;
  pendingPaymentId?: string | null; // a payment still being confirmed with the bank
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Renders the Hosted Checkout page for one order.
 */
export function renderHostedCheckoutHtml(data: HostedCheckoutViewData): string {
  const inr = (data.amountPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  const safeOrderId = escapeHtml(data.orderId);
  const safeMerchant = escapeHtml(data.merchantName);
  const orderIdJson = JSON.stringify(data.orderId);
  const expiresJson = JSON.stringify(data.expiresAt);
  const closed = data.state !== "CREATED" && data.state !== "ATTEMPTED";
  const closedTitle =
    data.state === "EXPIRED" ? "This payment link has expired" : "This order is already paid";
  const closedText =
    data.state === "EXPIRED"
      ? "Go back to the store and place the order again."
      : "There's nothing left to pay on this order.";

  return `<!doctype html>
<html lang="en-IN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pay ₹${inr} to ${safeMerchant}</title>
  <style>
    :root { --bg:#eef1f5; --card:#ffffff; --ink:#121826; --muted:#5f6b7a; --accent:#1f5fd6; --ok:#11683f; --err:#a5221c; --warn:#8a5a00; --border:#dfe3e9; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); display:flex; justify-content:center; padding:16px; min-height:100vh; }
    .shell { width:100%; max-width:420px; background:var(--card); border:1px solid var(--border); border-radius:16px; overflow:hidden; box-shadow:0 10px 30px rgba(18,24,38,.08); align-self:flex-start; }
    .top { background:#131a2a; color:#fff; padding:18px 20px; }
    .merchant { font-weight:700; font-size:15px; }
    .amt { font-size:30px; font-weight:700; margin-top:6px; font-variant-numeric: tabular-nums; }
    .meta { font-size:12.5px; color:#b7c0cd; margin-top:2px; }
    .body { padding:18px 20px 20px; }
    h2 { font-size:14px; margin:0 0 10px; }
    .methods { display:grid; gap:8px; margin-bottom:14px; }
    .method { display:flex; align-items:center; gap:10px; border:1px solid var(--border); border-radius:10px; padding:11px 12px; font-size:14px; font-weight:600; cursor:pointer; background:#fff; text-align:left; width:100%; }
    .method small { display:block; font-weight:400; color:var(--muted); font-size:12px; }
    .method[aria-checked="true"] { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent); background:#f4f8ff; }
    .radio { width:16px; height:16px; border-radius:50%; border:2px solid #9aa5b5; flex-shrink:0; }
    .method[aria-checked="true"] .radio { border:5px solid var(--accent); }
    label { display:block; font-size:13px; font-weight:600; color:var(--ink); margin:12px 0 5px; }
    input, select { width:100%; padding:11px 12px; border:1px solid #c9ced6; border-radius:10px; font-size:15px; font-family:inherit; }
    input:focus, select:focus, button:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }
    .pair { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
    .help { font-size:12px; color:var(--muted); margin-top:4px; }
    .test { background:#fff7e0; border:1px solid #f1d58f; color:#6d4700; border-radius:10px; padding:10px 12px; font-size:12.5px; margin-top:12px; }
    .btn { width:100%; margin-top:16px; padding:14px; border:0; border-radius:10px; background:var(--accent); color:#fff; font-size:16px; font-weight:700; cursor:pointer; font-family:inherit; }
    .btn:disabled { opacity:.6; cursor:wait; }
    .link { display:block; text-align:center; margin-top:12px; font-size:14px; color:var(--accent); font-weight:600; text-decoration:none; }
    .panel { display:none; } .panel.active { display:block; }
    .err { background:#fff6f5; border:1px solid #f3c0bb; color:var(--err); border-radius:10px; padding:10px 12px; font-size:13.5px; margin-top:12px; }
    .done { text-align:center; padding:28px 20px 24px; }
    .tick { width:56px; height:56px; border-radius:50%; margin:0 auto 12px; display:flex; align-items:center; justify-content:center; font-size:28px; color:#fff; }
    .done h1 { font-size:20px; margin:0 0 6px; }
    .done p { color:var(--muted); font-size:14px; margin:0; }
    dl { display:grid; grid-template-columns:auto 1fr; gap:6px 14px; text-align:left; font-size:13.5px; margin:18px 0 0; padding:14px; background:#f6f7f9; border-radius:10px; }
    dt { color:var(--muted); } dd { margin:0; word-break:break-all; }
    .secure { font-size:12px; color:var(--muted); text-align:center; margin-top:14px; }
    .hidden { display:none !important; }
  </style>
</head>
<body>
  <main class="shell" aria-label="Checkout">
    <header class="top">
      <div class="merchant">${safeMerchant}</div>
      <div class="amt" aria-label="Amount to pay: ${inr} rupees">₹${inr}</div>
      <div class="meta">Order ${safeOrderId} · <span id="expiry"></span></div>
    </header>

    <div id="payForm" class="body${closed ? " hidden" : ""}">
      <h2 id="methodsLabel">Choose how to pay</h2>
      <div class="methods" role="radiogroup" aria-labelledby="methodsLabel">
        <button class="method" role="radio" aria-checked="true" data-method="UPI"><span class="radio"></span><span>UPI<small>Pay from any UPI app with your UPI ID</small></span></button>
        <button class="method" role="radio" aria-checked="false" data-method="CARD"><span class="radio"></span><span>Debit or credit card<small>Visa, Mastercard, RuPay</small></span></button>
        <button class="method" role="radio" aria-checked="false" data-method="NETBANKING"><span class="radio"></span><span>Net banking<small>Log in to your bank</small></span></button>
        <button class="method" role="radio" aria-checked="false" data-method="WALLET"><span class="radio"></span><span>Wallet<small>Pay from your wallet balance</small></span></button>
      </div>

      <section id="panel-UPI" class="panel active">
        <label for="upiVpa">Your UPI ID</label>
        <input id="upiVpa" value="anita@psp1" autocomplete="off" />
        <label for="upiPin">UPI PIN</label>
        <input id="upiPin" type="password" inputmode="numeric" maxlength="6" autocomplete="off" />
        <div class="test">Test details: UPI ID <strong>anita@psp1</strong>, PIN <strong>1234</strong></div>
      </section>
      <section id="panel-CARD" class="panel">
        <label for="cardPan">Card number</label>
        <input id="cardPan" inputmode="numeric" autocomplete="cc-number" placeholder="1234 5678 9012 3456" />
        <div class="pair">
          <div><label for="cardExp">Expiry</label><input id="cardExp" placeholder="MM/YY" autocomplete="cc-exp" /></div>
          <div><label for="cardOtp">OTP from your bank</label><input id="cardOtp" inputmode="numeric" maxlength="6" autocomplete="one-time-code" /></div>
        </div>
        <div class="test">Test details: card <strong>4111 1111 1111 1111</strong>, expiry <strong>12/29</strong>, OTP <strong>123456</strong></div>
      </section>
      <section id="panel-NETBANKING" class="panel">
        <label for="nbBank">Your bank</label>
        <select id="nbBank"><option value="BANKA">Demo Bank A</option><option value="BANKB">Demo Bank B</option></select>
        <p class="help">In a live payment you'd be sent to your bank's login page. Here the bank approves straight away.</p>
      </section>
      <section id="panel-WALLET" class="panel">
        <p class="help">Your test wallet has enough balance. The payment is approved straight away.</p>
      </section>

      <button id="payBtn" class="btn">Pay ₹${inr}</button>
      <div id="errBox" class="err hidden" role="alert"></div>
      <a class="link" href="./../store">Cancel and go back to the store</a>
      <p class="secure">Card numbers are sent straight to a secure vault and never stored by the store. Test mode: no real money moves.</p>
    </div>

    <div id="doneBox" class="done${closed ? "" : " hidden"}" role="status" aria-live="polite">
      <div id="doneIcon" class="tick" style="background:var(${data.state === "EXPIRED" ? "--err" : "--ok"})">${data.state === "EXPIRED" ? "!" : "✓"}</div>
      <h1 id="doneTitle">${closed ? closedTitle : ""}</h1>
      <p id="doneText">${closed ? closedText : ""}</p>
      <dl id="doneList"></dl>
      <a id="backLink" class="btn" style="display:block;text-decoration:none;text-align:center;" href="./../store">Back to the store</a>
    </div>
  </main>

  <script>
    const base = window.location.pathname.startsWith("/p2/") ? "/p2" : "";
    const ORDER_ID = ${orderIdJson};
    const EXPIRES = new Date(${expiresJson});
    let method = "UPI";
    function esc(s) { return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }
    function tickExpiry() {
      const ms = EXPIRES.getTime() - Date.now();
      const el = document.getElementById("expiry");
      if (isNaN(ms)) { el.textContent = ""; return; }
      if (ms <= 0) { el.textContent = "this link has expired"; return; }
      const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
      el.textContent = "link expires in " + m + ":" + String(s).padStart(2, "0");
    }
    tickExpiry(); setInterval(tickExpiry, 1000);
    const PENDING_PAYMENT_ID = ${JSON.stringify(data.pendingPaymentId ?? null).replace(/</g, "\\u003c")};
    if (PENDING_PAYMENT_ID) showPending(PENDING_PAYMENT_ID);

    document.querySelectorAll(".method").forEach((btn) => {
      btn.addEventListener("click", () => {
        method = btn.dataset.method;
        document.querySelectorAll(".method").forEach((b) => b.setAttribute("aria-checked", String(b === btn)));
        document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + method));
        document.getElementById("errBox").classList.add("hidden");
      });
    });

    function fail(msg) {
      const box = document.getElementById("errBox");
      box.textContent = msg;
      box.classList.remove("hidden");
    }
    async function postJson(path, body) {
      const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      let data = {}; try { data = await r.json(); } catch {}
      return { ok: r.ok, data };
    }
    const DECLINES = { "51": "There isn't enough money in the account.", "55": "The PIN or OTP was wrong.", "05": "The bank declined the payment.", "61": "This is over the daily UPI limit for the account.", "65": "The account has reached its payment limit for today.", "91": "The bank isn't responding right now.", "96": "The bank isn't responding right now." };
    let paymentPending = false;
    function showPending(paymentId) {
      paymentPending = true;
      const btn = document.getElementById("payBtn");
      btn.disabled = true;
      document.getElementById("payForm").classList.add("hidden");
      document.getElementById("doneBox").classList.remove("hidden");
      document.getElementById("doneIcon").style.background = "var(--warn)";
      document.getElementById("doneIcon").textContent = "…";
      document.getElementById("doneTitle").textContent = "Confirming with your bank — don't pay again";
      document.getElementById("doneText").textContent = "Your bank didn't reply in time, so we're checking whether this payment went through. If it didn't, any hold on your card is released.";
      document.getElementById("doneList").innerHTML = paymentId ? "<dt>Payment reference</dt><dd>" + esc(paymentId) + "</dd>" : "";
      document.getElementById("backLink").textContent = "Check again";
      document.getElementById("backLink").href = location.href;
    }
    function showDone(p, declineCode) {
      const paid = p.state === "CAPTURED" || p.state === "AUTHORIZED" || p.state === "SUCCESS";
      document.getElementById("payForm").classList.add("hidden");
      document.getElementById("doneBox").classList.remove("hidden");
      document.getElementById("doneIcon").style.background = paid ? "var(--ok)" : "var(--err)";
      document.getElementById("doneIcon").textContent = paid ? "✓" : "!";
      document.getElementById("doneTitle").textContent = paid ? "Payment successful" : "Payment didn't go through";
      document.getElementById("doneText").textContent = paid ? "You'll get a confirmation from ${safeMerchant} shortly." : (DECLINES[declineCode] ? DECLINES[declineCode] + " " : "") + "You haven't been charged. Try again or use another method.";
      const rows = [["Amount", "₹${inr}"], ["Paid to", "${safeMerchant}"], ["Payment reference", p.id], ["Method", ({ CARD: "Card", UPI: "UPI", NETBANKING: "Net banking", WALLET: "Wallet" })[p.method] || p.method]];
      document.getElementById("doneList").innerHTML = rows.map(r => "<dt>" + esc(r[0]) + "</dt><dd>" + esc(r[1]) + "</dd>").join("");
      document.getElementById("backLink").href = "./../store?order=" + encodeURIComponent(ORDER_ID) + "&payment=" + encodeURIComponent(p.id) + (paid ? "&paid=1" : "");
      if (!paid) { document.getElementById("backLink").textContent = "Try again"; document.getElementById("backLink").href = location.href; }
    }

    document.getElementById("payBtn").addEventListener("click", async () => {
      const btn = document.getElementById("payBtn");
      document.getElementById("errBox").classList.add("hidden");
      const body = { method };
      if (method === "UPI") {
        body.upiPayerVpa = document.getElementById("upiVpa").value.trim();
        body.upiRawPin = document.getElementById("upiPin").value.trim();
        if (!/^[a-z0-9._-]{2,64}@[a-z0-9]{2,32}$/i.test(body.upiPayerVpa)) return fail("Enter a UPI ID like anita@psp1.");
        if (!/^\\d{4,6}$/.test(body.upiRawPin)) return fail("Enter your 4 to 6 digit UPI PIN.");
      }
      if (method === "CARD") {
        const pan = document.getElementById("cardPan").value.replace(/\\s|-/g, "");
        const exp = document.getElementById("cardExp").value.trim();
        body.cardOtp = document.getElementById("cardOtp").value.trim();
        if (!/^\\d{13,19}$/.test(pan)) return fail("Enter the full card number.");
        if (!/^(0[1-9]|1[0-2])\\/\\d{2}$/.test(exp)) return fail("Enter the expiry as MM/YY, like 12/29.");
        if (!/^\\d{6}$/.test(body.cardOtp)) return fail("Enter the 6-digit OTP from your bank.");
        btn.disabled = true; btn.textContent = "Securing your card…";
        const tok = await postJson("/api/vault/tokenize", { cardNumber: pan, expiry: exp });
        if (!tok.ok) { btn.disabled = false; btn.textContent = "Pay ₹${inr}"; return fail(tok.data.error || "We couldn't read that card. Check the number."); }
        body.tokenId = tok.data.token;
      }
      btn.disabled = true; btn.textContent = "Processing payment…";
      try {
        const out = await postJson("/checkout/" + encodeURIComponent(ORDER_ID) + "/pay", body);
        if (out.data.outcomeUnknown === true) return showPending(out.data.payment?.id || out.data.pendingPaymentId);
        if (!out.ok) throw new Error(out.data.error || "The payment didn't go through.");
        showDone(out.data.payment, out.data.declineCode);
      } catch (err) {
        fail((err && err.message) || "Something went wrong. You haven't been charged.");
      } finally {
        if (!paymentPending) { btn.disabled = false; btn.textContent = "Pay ₹${inr}"; }
      }
    });
  </script>
</body>
</html>`;
}
