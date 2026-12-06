import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  renderHostedCheckoutHtml,
  renderDemoMerchantStoreHtml,
} from "../src/checkout-and-store-ui.ts";
import { createPersistentGatewayContext } from "../src/gateway-context.ts";

describe("Slice 2 — P2 Hosted Checkout, Demo Store & Manual Capture / Void", () => {
  it("renders mobile-first Hosted Checkout and Demo Merchant Store HTML", () => {
    const checkoutHtml = renderHostedCheckoutHtml({
      orderId: "ord_test_001",
      merchantName: "Acme Store",
      amountPaise: 249900,
      currency: "INR",
      state: "CREATED",
      expiresAt: "2026-12-06T13:00:00.000Z",
    });
    assert.match(checkoutHtml, /ord_test_001/);
    assert.match(checkoutHtml, /Acme Store/);
    assert.match(checkoutHtml, /\/api\/vault\/tokenize/);
    assert.match(checkoutHtml, /data-method="UPI"/);

    const storeHtml = renderDemoMerchantStoreHtml();
    assert.match(storeHtml, /Acme Demo Store/);
    assert.match(storeHtml, /\/checkout\//);
  });

  it("supports manual capture mode: AUTHORIZED -> CAPTURED and AUTHORIZED -> VOIDED", async () => {
    const ctx = createPersistentGatewayContext();
    ctx.gateway.gatewayDb
      .prepare(`UPDATE merchants SET capture_mode = 'MANUAL' WHERE id = ?`)
      .run(ctx.seededMerchantId);

    const tok = ctx.gateway.vault.tokenize({
      cardNumber: "4111111111111111",
      expiry: "12/29",
      merchantId: ctx.seededMerchantId,
      customerReference: "cust_manual_01",
    });

    // Flow 1: Authorize -> Capture
    const ord1 = await ctx.gateway.createOrder({
      merchantId: ctx.seededMerchantId,
      mode: "LIVE",
      idempotencyKey: "manual_cap_ord_1",
      amountPaise: 50_000,
      merchantOrderId: "rcpt_cap_1",
    });
    const pay1 = await ctx.gateway.payOrder({
      orderId: ord1.order.id,
      method: "CARD",
      tokenId: tok.token,
      cardOtp: "123456",
    });
    assert.equal(pay1.payment.state, "AUTHORIZED");

    const captured = await ctx.gateway.capturePayment({ paymentId: pay1.payment.id });
    assert.equal(captured.state, "CAPTURED");

    // Flow 2: Authorize -> Void
    const ord2 = await ctx.gateway.createOrder({
      merchantId: ctx.seededMerchantId,
      mode: "LIVE",
      idempotencyKey: "manual_void_ord_2",
      amountPaise: 25_000,
      merchantOrderId: "rcpt_void_2",
    });
    const pay2 = await ctx.gateway.payOrder({
      orderId: ord2.order.id,
      method: "CARD",
      tokenId: tok.token,
      cardOtp: "123456",
    });
    assert.equal(pay2.payment.state, "AUTHORIZED");

    const voided = ctx.gateway.voidPayment(pay2.payment.id);
    assert.equal(voided.state, "VOIDED");
  });
});
