/**
 * Project 2 — Hosted Checkout Page (`GET /checkout/:orderId`) &
 * Reference Demo Merchant Store (`GET /store`)
 *
 * Mobile-first (<2s paint, zero external CSS/JS CDN dependencies) checkout
 * supporting Card (browser-to-vault tokenization + 3DS OTP), UPI (via Project 1 Switch),
 * Net-Banking, and Wallet—plus a standalone Demo Store with signed webhook verification.
 */

export interface HostedCheckoutViewData {
  orderId: string;
  merchantName: string;
  amountPaise: number;
  currency: string;
  state: string;
  expiresAt: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Renders the mobile-first Hosted Checkout page for an order (`GET /checkout/:orderId`).
 */
export function renderHostedCheckoutHtml(data: HostedCheckoutViewData): string {
  const inr = (data.amountPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
  const safeOrderId = escapeHtml(data.orderId);
  const safeMerchant = escapeHtml(data.merchantName);
  const safeState = escapeHtml(data.state);
  const safeExpiry = escapeHtml(data.expiresAt);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Checkout · ₹${inr}</title>
  <style>
    :root { --bg:#f8fafc; --card:#ffffff; --ink:#0f172a; --muted:#475569; --accent:#2563eb; --ok:#059669; --err:#dc2626; --border:#e2e8f0; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--ink); display:flex; justify-content:center; padding:16px; }
    .shell { width:100%; max-width:440px; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:20px; box-shadow:0 8px 30px rgba(15,23,42,.06); }
    .top { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:1px solid var(--border); padding-bottom:14px; margin-bottom:16px; }
    .amt { font-size:28px; font-weight:700; letter-spacing:-0.02em; }
    .meta { font-size:12px; color:var(--muted); margin-top:4px; }
    .tabs { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin-bottom:14px; }
    .tab { border:1px solid var(--border); background:#fff; border-radius:10px; padding:10px 6px; font-size:12px; font-weight:600; cursor:pointer; }
    .tab.active { background:var(--accent); color:#fff; border-color:var(--accent); }
    label { display:block; font-size:12px; font-weight:600; color:var(--muted); margin:10px 0 4px; }
    input, select { width:100%; padding:11px 12px; border:1px solid var(--border); border-radius:10px; font-size:14px; }
    .btn { width:100%; margin-top:16px; padding:13px; border:0; border-radius:10px; background:var(--accent); color:#fff; font-size:15px; font-weight:700; cursor:pointer; }
    .status { margin-top:14px; padding:12px; border-radius:10px; font-size:13px; display:none; }
    .status.ok { display:block; background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; }
    .status.err { display:block; background:#fef2f2; color:#991b1b; border:1px solid #fecaca; }
    .panel { display:none; }
    .panel.active { display:block; }
  </style>
</head>
<body>
  <main class="shell" aria-label="Hosted Checkout">
    <header class="top">
      <div>
        <div style="font-weight:700;font-size:15px;">${safeMerchant}</div>
        <div class="meta">Order ${safeOrderId} · Status: <strong>${safeState}</strong></div>
        <div class="meta">Expires: ${safeExpiry}</div>
      </div>
      <div class="amt" aria-label="Amount rupees ${inr}">₹${inr}</div>
    </header>

    <div class="tabs" role="tablist">
      <button class="tab active" data-method="CARD" role="tab" aria-selected="true">Card</button>
      <button class="tab" data-method="UPI" role="tab">UPI</button>
      <button class="tab" data-method="NETBANKING" role="tab">NetBank</button>
      <button class="tab" data-method="WALLET" role="tab">Wallet</button>
    </div>

    <section id="panel-CARD" class="panel active">
      <label for="cardPan">Card Number (tokenized directly at Vault)</label>
      <input id="cardPan" inputmode="numeric" value="4111111111111111" autocomplete="cc-number" />
      <label for="cardExp">Expiry (MM/YY)</label>
      <input id="cardExp" value="12/29" autocomplete="cc-exp" />
      <label for="cardOtp">3DS OTP</label>
      <input id="cardOtp" inputmode="numeric" value="123456" />
    </section>

    <section id="panel-UPI" class="panel">
      <label for="upiVpa">UPI VPA Address</label>
      <input id="upiVpa" value="anita@psp1" />
      <label for="upiPin">UPI PIN</label>
      <input id="upiPin" type="password" inputmode="numeric" value="1234" />
    </section>

    <section id="panel-NETBANKING" class="panel">
      <label for="nbBank">Select Bank</label>
      <select id="nbBank"><option value="BANKA">Demo Bank A</option><option value="BANKB">Demo Bank B</option></select>
    </section>

    <section id="panel-WALLET" class="panel">
      <p class="meta">One-click mock wallet authorization for ₹${inr}.</p>
    </section>

    <button id="payBtn" class="btn">Pay ₹${inr}</button>
    <div id="statusBox" class="status" role="status" aria-live="polite"></div>
  </main>

  <script>
    const base = window.location.pathname.startsWith("/p2/") ? "/p2" : "";
    let activeMethod = "CARD";
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeMethod = btn.dataset.method;
        document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + activeMethod));
      });
    });

    document.getElementById("payBtn").addEventListener("click", async () => {
      const box = document.getElementById("statusBox");
      box.className = "status";
      try {
        let tokenId;
        if (activeMethod === "CARD") {
          const tokRes = await fetch(base + "/api/vault/tokenize", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              cardNumber: document.getElementById("cardPan").value.trim(),
              expiry: document.getElementById("cardExp").value.trim(),
            }),
          });
          const tok = await tokRes.json();
          if (!tokRes.ok) throw new Error(tok.error || "Tokenization failed");
          tokenId = tok.token;
        }
        const payRes = await fetch(base + "/api/payments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            orderId: "${safeOrderId}",
            method: activeMethod,
            tokenId,
            cardOtp: activeMethod === "CARD" ? document.getElementById("cardOtp").value.trim() : undefined,
            upiPayerVpa: activeMethod === "UPI" ? document.getElementById("upiVpa").value.trim() : undefined,
            upiRawPin: activeMethod === "UPI" ? document.getElementById("upiPin").value.trim() : undefined,
          }),
        });
        const out = await payRes.json();
        if (!payRes.ok) throw new Error(out.error || "Payment failed");
        box.className = "status ok";
        box.textContent = "Payment " + out.payment.state + " · Ref: " + out.payment.id + " · Acquirer: " + (out.payment.acquirer_id || "UPI_SWITCH");
      } catch (err) {
        box.className = "status err";
        box.textContent = err.message || String(err);
      }
    });
  </script>
</body>
</html>`;
}

/**
 * Renders the Reference Demo Merchant Store (`GET /store`) showing how a merchant
 * creates orders, opens Hosted Checkout, and verifies incoming signed webhooks.
 */
export function renderDemoMerchantStoreHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Acme Demo Merchant Store</title>
  <style>
    body { margin:0; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#f8fafc; color:#0f172a; padding:24px; }
    .wrap { max-width:900px; margin:0 auto; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:16px; margin-top:16px; }
    .card { background:#fff; border:1px solid #e2e8f0; border-radius:14px; padding:18px; }
    .price { font-size:22px; font-weight:700; margin:8px 0; }
    button { background:#2563eb; color:#fff; border:0; border-radius:10px; padding:10px 14px; font-weight:600; cursor:pointer; }
    pre { background:#0f172a; color:#e2e8f0; padding:14px; border-radius:12px; overflow:auto; font-size:12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Acme Demo Store · Reference Gateway Integration</h1>
    <p>Sign in to the Gateway Dashboard first, then click Buy to create an order via <code>POST /api/orders</code> and launch Hosted Checkout.</p>
    <div class="grid">
      <div class="card"><h3>Mechanical Keyboard</h3><div class="price">₹2,499.00</div><button onclick="buy('kb', 249900)">Buy with Hosted Checkout</button></div>
      <div class="card"><h3>USB-C Hub Pro</h3><div class="price">₹1,500.00</div><button onclick="buy('hub', 150000)">Buy with Hosted Checkout</button></div>
      <div class="card"><h3>Espresso Beans (1kg)</h3><div class="price">₹799.00</div><button onclick="buy('beans', 79900)">Buy with Hosted Checkout</button></div>
    </div>
    <h2 style="margin-top:28px;">Verified Signed Webhook Receiver Log</h2>
    <button onclick="loadWebhooks()">Refresh Webhook Deliveries</button>
    <pre id="whLog">Click "Refresh Webhook Deliveries" to inspect HMAC-verified events.</pre>
  </div>
  <script>
    const base = window.location.pathname.startsWith("/p2/") ? "/p2" : "";
    async function buy(sku, amountPaise) {
      const res = await fetch(base + "/api/orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amountPaise, merchantOrderId: "store_" + sku + "_" + Date.now(), idempotencyKey: "idem_" + sku + "_" + Date.now() }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || "Please sign in at Gateway Dashboard first"); return; }
      window.location.href = base + "/checkout/" + encodeURIComponent(data.order.id);
    }
    async function loadWebhooks() {
      const res = await fetch(base + "/api/webhooks/deliveries");
      const data = await res.json();
      document.getElementById("whLog").textContent = JSON.stringify(data, null, 2);
    }
  </script>
</body>
</html>`;
}
