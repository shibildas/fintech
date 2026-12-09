import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPersistentGatewayContext } from "../src/gateway-context.ts";

describe("Gateway Timeout Failover — Zero Double-Hold Guarantee", () => {
  it("voids Acquirer A's hold after authorize-then-timeout before failing over to Acquirer B (strictly 1 active hold)", async () => {
    const ctx = createPersistentGatewayContext();
    const acqA = ctx.acqAlpha;
    const acqB = ctx.acqBeta;

    // Force ACQ_ALPHA to place a hold and then drop the response (68_TIMEOUT)
    acqA.setChaos({ authorizeThenTimeout: true });

    const tok = ctx.gateway.vault.tokenize({
      cardNumber: "4111111111111111",
      expiry: "12/29",
      merchantId: ctx.seededMerchantId,
      customerReference: "cust_timeout_01",
    });

    const ord = await ctx.gateway.createOrder({
      merchantId: ctx.seededMerchantId,
      mode: "LIVE",
      idempotencyKey: `timeout_failover_${Date.now()}`,
      amountPaise: 120_000,
      merchantOrderId: `rcpt_to_${Date.now()}`,
    });

    const res = await ctx.gateway.payOrder({
      orderId: ord.order.id,
      method: "CARD",
      tokenId: tok.token,
      cardOtp: "123456",
    });

    assert.equal(res.payment.state, "CAPTURED");
    assert.equal(res.payment.acquirer_id, "ACQ_BETA");
    assert.equal(res.attempts.length, 2);
    assert.equal(res.attempts[0]?.acquirer_response_code, "68_TIMEOUT");
    assert.equal(res.attempts[1]?.acquirer_response_code, "00_APPROVED");

    // Critical invariant: ACQ_ALPHA's timed-out hold was voided -> strictly 1 active hold across both acquirers!
    assert.equal(acqA.listActiveHolds().length, 0);
    assert.equal(acqB.listActiveHolds().length, 1);
  });

  it("refuses to fail over to Acquirer B when Acquirer A timed out and cannot be reached to verify/void", async () => {
    const ctx = createPersistentGatewayContext();
    const acqA = ctx.acqAlpha;
    const acqB = ctx.acqBeta;

    // Simulate ACQ_ALPHA placing a hold, returning 68_TIMEOUT, and then becoming unreachable for status/void
    const origAuthorize = acqA.authorize.bind(acqA);
    acqA.setChaos({ authorizeThenTimeout: true });
    acqA.authorize = async (p) => {
      const r = await origAuthorize(p);
      acqA.setChaos({ forceDown: true });
      return r;
    };

    const tok = ctx.gateway.vault.tokenize({
      cardNumber: "4111111111111111",
      expiry: "12/29",
      merchantId: ctx.seededMerchantId,
      customerReference: "cust_timeout_02",
    });

    const ord = await ctx.gateway.createOrder({
      merchantId: ctx.seededMerchantId,
      mode: "LIVE",
      idempotencyKey: `timeout_abort_${Date.now()}`,
      amountPaise: 85_000,
      merchantOrderId: `rcpt_to_abort_${Date.now()}`,
    });

    const res = await ctx.gateway.payOrder({
      orderId: ord.order.id,
      method: "CARD",
      tokenId: tok.token,
      cardOtp: "123456",
    });

    // Must NOT fail over to ACQ_BETA while ACQ_ALPHA's hold status is unconfirmed!
    assert.equal(res.payment.state, "FAILED");
    assert.equal(res.attempts.length, 1);
    assert.equal(acqA.listActiveHolds().length, 1);
    assert.equal(acqB.listActiveHolds().length, 0);
  });

  it("fails over cleanly when Acquirer A timed out before placing any hold", async () => {
    const ctx = createPersistentGatewayContext();
    const acqA = ctx.acqAlpha;
    const acqB = ctx.acqBeta;

    acqA.setChaos({ forceTimeoutWithoutAuth: true });

    const tok = ctx.gateway.vault.tokenize({
      cardNumber: "4111111111111111",
      expiry: "12/29",
      merchantId: ctx.seededMerchantId,
      customerReference: "cust_timeout_03",
    });

    const ord = await ctx.gateway.createOrder({
      merchantId: ctx.seededMerchantId,
      mode: "LIVE",
      idempotencyKey: `timeout_clean_${Date.now()}`,
      amountPaise: 45_000,
      merchantOrderId: `rcpt_to_clean_${Date.now()}`,
    });

    const res = await ctx.gateway.payOrder({
      orderId: ord.order.id,
      method: "CARD",
      tokenId: tok.token,
      cardOtp: "123456",
    });

    assert.equal(res.payment.state, "CAPTURED");
    assert.equal(res.payment.acquirer_id, "ACQ_BETA");
    assert.equal(acqA.listActiveHolds().length, 0);
    assert.equal(acqB.listActiveHolds().length, 1);
  });
});
