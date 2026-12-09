import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPersistentGatewayContext } from "../src/gateway-context.ts";
import type { AcquirerSimulator } from "../src/acquirer-simulator.ts";

/**
 * Builds a fresh gateway with one tokenized card and one open order.
 */
async function setup(tag: string, amountPaise = 50_000) {
  const ctx = createPersistentGatewayContext();
  const tok = ctx.gateway.vault.tokenize({
    cardNumber: "4111111111111111",
    expiry: "12/29",
    merchantId: ctx.seededMerchantId,
  });
  const { order } = await ctx.gateway.createOrder({
    merchantId: ctx.seededMerchantId,
    mode: "LIVE",
    idempotencyKey: `${tag}_${Date.now()}`,
    amountPaise,
    merchantOrderId: `rcpt_${tag}_${Date.now()}`,
  });
  const pay = () =>
    ctx.gateway.payOrder({
      orderId: order.id,
      method: "CARD",
      tokenId: tok.token,
      cardOtp: "123456",
    });
  return { ctx, order, pay, acqA: ctx.acqAlpha, acqB: ctx.acqBeta };
}

/**
 * Makes the acquirer approve and lose the response, with its status/void API unreachable.
 */
function approveThenGoDark(acq: AcquirerSimulator): void {
  acq.setChaos({ authorizeThenTimeout: true, statusCheckDown: true });
}

const holds = (a: AcquirerSimulator, b: AcquirerSimulator) => [
  a.listActiveHolds().length,
  b.listActiveHolds().length,
];

describe("Gateway timeout failover — unknown outcomes never double-charge", () => {
  it("approved-then-timeout: uses Acquirer A's approval instead of charging again at B", async () => {
    const { pay, acqA, acqB } = await setup("adopt");
    acqA.setChaos({ authorizeThenTimeout: true });

    const res = await pay();

    assert.equal(res.payment.state, "CAPTURED");
    assert.equal(res.payment.acquirer_id, "ACQ_ALPHA");
    assert.equal(res.attempts.length, 1);
    assert.equal(res.attempts[0]?.acquirer_response_code, "00_APPROVED");
    assert.deepEqual(holds(acqA, acqB), [1, 0]);
  });

  it("an HTTP 500 after approval is treated as unknown too, and the approval is used", async () => {
    const { pay, acqA, acqB } = await setup("http500");
    const real = acqA.authorize.bind(acqA);
    acqA.authorize = async (p) => {
      const r = await real(p);
      return { ...r, category: "TECHNICAL_FAILURE", response_code: "96_TECHNICAL_500" };
    };

    const res = await pay();

    assert.equal(res.payment.state, "CAPTURED");
    assert.equal(res.payment.acquirer_id, "ACQ_ALPHA");
    assert.deepEqual(holds(acqA, acqB), [1, 0]);
  });

  it("fails over cleanly when Acquirer A confirms the timed-out attempt never charged", async () => {
    const { pay, acqA, acqB } = await setup("clean");
    acqA.setChaos({ forceTimeoutWithoutAuth: true });

    const res = await pay();

    assert.equal(res.payment.state, "CAPTURED");
    assert.equal(res.payment.acquirer_id, "ACQ_BETA");
    assert.deepEqual(holds(acqA, acqB), [0, 1]);
  });

  it("A unreachable after timeout: payment stays pending, a second Pay is refused, no failover", async () => {
    const { ctx, order, pay, acqA, acqB } = await setup("pending");
    approveThenGoDark(acqA);

    const first = await pay();
    assert.equal(first.payment.state, "ATTEMPTED");
    assert.equal(first.outcomeUnknown, true);
    assert.match(first.signedReturnUrl, /status=PENDING/);
    assert.equal(first.attempts.length, 1);

    await assert.rejects(pay(), (err: Error & { statusCode?: number }) => {
      assert.equal(err.statusCode, 409);
      assert.match(err.message, /still being confirmed/);
      return true;
    });
    assert.deepEqual(holds(acqA, acqB), [1, 0]);
    assert.equal(ctx.gateway.getOrder(order.id)?.state, "CREATED");
  });

  it("customer pays again once A is back: the original approval is used, not a second charge", async () => {
    const { ctx, order, pay, acqA, acqB } = await setup("retry");
    approveThenGoDark(acqA);
    const first = await pay();
    assert.equal(first.payment.state, "ATTEMPTED");

    acqA.setChaos({ statusCheckDown: false, authorizeThenTimeout: false });
    const second = await pay();

    assert.equal(second.payment.id, first.payment.id);
    assert.equal(second.payment.state, "CAPTURED");
    assert.equal(second.payment.acquirer_id, "ACQ_ALPHA");
    assert.equal(ctx.gateway.getOrder(order.id)?.state, "PAID");
    assert.deepEqual(holds(acqA, acqB), [1, 0]);
  });

  it("reconcile sweep: a pending payment A never charged becomes FAILED, then a new payment works", async () => {
    const { ctx, pay, acqA, acqB } = await setup("sweep");
    acqA.setChaos({ forceTimeoutWithoutAuth: true, statusCheckDown: true });
    const first = await pay();
    assert.equal(first.payment.state, "ATTEMPTED");

    assert.deepEqual(await ctx.gateway.reconcilePendingPayments(), { checked: 1, settled: 0 });
    acqA.setChaos({ statusCheckDown: false, forceTimeoutWithoutAuth: false });
    assert.deepEqual(await ctx.gateway.reconcilePendingPayments(), { checked: 1, settled: 1 });
    assert.equal(ctx.gateway.getPayment(first.payment.id)?.state, "FAILED");

    const second = await pay();
    assert.equal(second.payment.state, "CAPTURED");
    assert.notEqual(second.payment.id, first.payment.id);
    assert.equal(
      holds(acqA, acqB).reduce((x, y) => x + y),
      1
    );
  });
});
