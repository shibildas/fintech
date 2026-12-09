import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPersistentGatewayContext } from "../src/gateway-context.ts";
import { GatewayHttpServer, pendingPaymentFields } from "../src/gateway-server.ts";
import { renderHostedCheckoutHtml } from "../src/checkout-and-store-ui.ts";

describe("Hosted checkout — unknown-outcome (pending) payments over HTTP", () => {
  it("pendingPaymentFields only surfaces well-formed pending errors", () => {
    const pending = Object.assign(new Error("x"), {
      outcomeUnknown: true,
      pendingPaymentId: "pay_1",
    });
    assert.deepEqual(pendingPaymentFields(pending), {
      outcomeUnknown: true,
      pendingPaymentId: "pay_1",
    });
    assert.deepEqual(pendingPaymentFields(new Error("plain")), {});
    assert.deepEqual(pendingPaymentFields(null), {});
  });

  it("renders the page straight into the pending state when a payment is being confirmed", () => {
    const html = renderHostedCheckoutHtml({
      orderId: "ord_1",
      merchantName: "Acme",
      amountPaise: 1000,
      currency: "INR",
      state: "CREATED",
      expiresAt: "2026-12-31T00:00:00.000Z",
      pendingPaymentId: "pay_abc</script>",
    });
    assert.match(html, /const PENDING_PAYMENT_ID = "pay_abc\\u003c\/script>"/);
    assert.match(html, /Confirming with your bank — don't pay again/);
    assert.match(html, /out\.data\.outcomeUnknown === true/);
  });

  it("pay returns outcomeUnknown, a second pay gets 409 with the pending id, and the page reloads pending", async () => {
    const ctx = createPersistentGatewayContext();
    const server = new GatewayHttpServer(ctx).createHttpServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      for (const acq of [ctx.acqAlpha, ctx.acqBeta, ctx.acqGamma]) {
        acq.setChaos({ authorizeThenTimeout: true, statusCheckDown: true });
      }
      const { order } = await ctx.gateway.createOrder({
        merchantId: ctx.seededMerchantId,
        mode: "LIVE",
        idempotencyKey: `pending_http_${Date.now()}`,
        amountPaise: 79_900,
        merchantOrderId: `pending_http_${Date.now()}`,
      });
      const tok = ctx.gateway.vault.tokenize({
        cardNumber: "4111111111111111",
        expiry: "12/29",
        merchantId: ctx.seededMerchantId,
      });
      const pay = () =>
        fetch(`${base}/checkout/${order.id}/pay`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method: "CARD", tokenId: tok.token, cardOtp: "123456" }),
        });

      const first = await pay();
      const firstBody = (await first.json()) as {
        outcomeUnknown: boolean;
        payment: { id: string; state: string };
      };
      assert.equal(first.status, 200);
      assert.equal(firstBody.outcomeUnknown, true);
      assert.equal(firstBody.payment.state, "ATTEMPTED");

      const second = await pay();
      const secondBody = (await second.json()) as {
        outcomeUnknown?: boolean;
        pendingPaymentId?: string;
      };
      assert.equal(second.status, 409);
      assert.equal(secondBody.outcomeUnknown, true);
      assert.equal(secondBody.pendingPaymentId, firstBody.payment.id);

      const page = await (await fetch(`${base}/checkout/${order.id}`)).text();
      assert.match(page, new RegExp(`const PENDING_PAYMENT_ID = "${firstBody.payment.id}"`));

      ctx.acqAlpha.setChaos({ statusCheckDown: false });
      ctx.acqBeta.setChaos({ statusCheckDown: false });
      ctx.acqGamma.setChaos({ statusCheckDown: false });
      const settledPage = await (await fetch(`${base}/checkout/${order.id}`)).text();
      assert.match(settledPage, /This order is already paid/);
      assert.match(settledPage, /const PENDING_PAYMENT_ID = null/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
