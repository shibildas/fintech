import { STORE_CATALOGUE } from "./storefront-routes.ts";

/**
 * Project 2 — Demo merchant store (`GET /store`).
 *
 * Behaves like a small online shop that uses the gateway: the shopper clicks Buy now, the
 * store's backend creates the order, and the shopper is sent to Hosted Checkout. No dashboard
 * sign-in is needed. After paying, the shopper comes back to an order confirmation.
 */
export function renderDemoMerchantStoreHtml(): string {
  const productsHtml = STORE_CATALOGUE.map((p) => {
    const inr = (p.amountPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
    return `<article class="card">
        <div class="art" aria-hidden="true">${p.name.charAt(0)}</div>
        <h3>${p.name}</h3>
        <p class="desc">${p.description}</p>
        <div class="price">₹${inr}</div>
        <button onclick="buy(this, '${p.sku}')">Buy now</button>
      </article>`;
  }).join("");

  return `<!doctype html>
<html lang="en-IN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Acme Demo Store</title>
  <style>
    body { margin:0; font-family:-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#f6f7f9; color:#121826; }
    header { background:#fff; border-bottom:1px solid #e3e6eb; }
    .bar { max-width:960px; margin:0 auto; padding:14px 20px; display:flex; justify-content:space-between; align-items:center; gap:12px; }
    .logo { font-weight:800; font-size:18px; }
    .test { font-size:12px; font-weight:600; color:#8a5300; background:#fff3d6; border:1px solid #f1d58f; padding:4px 10px; border-radius:999px; }
    .wrap { max-width:960px; margin:0 auto; padding:24px 20px 48px; }
    h1 { font-size:26px; margin:0 0 4px; }
    .lead { color:#5f6b7a; margin:0 0 20px; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:16px; }
    .card { background:#fff; border:1px solid #e3e6eb; border-radius:14px; padding:18px; display:flex; flex-direction:column; }
    .art { height:120px; border-radius:10px; background:#eef1f5; display:flex; align-items:center; justify-content:center; font-size:44px; font-weight:800; color:#9aa5b5; margin-bottom:12px; }
    .card h3 { margin:0; font-size:16px; }
    .desc { color:#5f6b7a; font-size:13.5px; margin:4px 0 10px; }
    .price { font-size:20px; font-weight:700; margin:auto 0 12px; font-variant-numeric:tabular-nums; }
    button { background:#1f5fd6; color:#fff; border:0; border-radius:10px; padding:11px 14px; font-weight:600; font-size:14px; cursor:pointer; font-family:inherit; }
    button:disabled { opacity:.6; cursor:wait; }
    button:focus-visible { outline:2px solid #1f5fd6; outline-offset:2px; }
    .banner { border-radius:12px; padding:14px 16px; margin-bottom:20px; font-size:14px; }
    .banner.ok { background:#f3fbf6; border:1px solid #b9e3c9; color:#11683f; }
    .banner.err { background:#fff6f5; border:1px solid #f3c0bb; color:#a5221c; }
    .banner strong { display:block; font-size:15px; margin-bottom:2px; }
    .foot { margin-top:28px; font-size:13px; color:#5f6b7a; }
    .foot a { color:#1f5fd6; }
    .hidden { display:none; }
  </style>
</head>
<body>
  <header><div class="bar"><span class="logo">Acme Store</span><span class="test">Test mode · no real money moves</span></div></header>
  <div class="wrap">
    <div id="banner" class="banner hidden" role="status"></div>
    <h1>Acme Demo Store</h1>
    <p class="lead">A sample shop that takes payments through the gateway. Pick something and pay with the test details shown at checkout.</p>
    <div class="grid">${productsHtml}</div>
    <p class="foot">Run this store? Payments, refunds and webhook deliveries are in the <a href="./">Payment Gateway dashboard</a>.</p>
  </div>
  <script>
    const base = window.location.pathname.startsWith("/p2/") ? "/p2" : "";
    const qs = new URLSearchParams(location.search);
    if (qs.get("order")) {
      const b = document.getElementById("banner");
      const paid = qs.get("paid") === "1";
      b.className = "banner " + (paid ? "ok" : "err");
      b.innerHTML = paid
        ? "<strong>Thank you, your order is confirmed</strong>Payment reference " + String(qs.get("payment") || "").replace(/[^\\w-]/g, "")
        : "<strong>Your order isn't paid yet</strong>Nothing was charged. You can try again.";
    }
    async function buy(btn, sku) {
      btn.disabled = true; btn.textContent = "Opening checkout…";
      try {
        const res = await fetch(base + "/store/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sku }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "We couldn't start checkout.");
        window.location.href = base + "/checkout/" + encodeURIComponent(data.orderId);
      } catch (err) {
        const b = document.getElementById("banner");
        b.className = "banner err";
        b.innerHTML = "<strong>We couldn't start checkout</strong>" + String(err.message || err).replace(/</g, "&lt;");
        btn.disabled = false; btn.textContent = "Buy now";
      }
    }
  </script>
</body>
</html>`;
}
