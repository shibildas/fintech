import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type http from "node:http";
import { signServiceMessage } from "@fintech/core";
import { createPersistentGatewayContext } from "../src/gateway-context.ts";
import { GatewayHttpServer } from "../src/gateway-server.ts";
import {
  DEFAULT_RECONCILE_INTERVAL_MS,
  MAX_RECONCILE_BACKOFF_MS,
  PendingPaymentReconcileJob,
  reconcileBackoffMs,
  reconcileIntervalFromEnv,
} from "../src/reconcile-job.ts";
import type { PaymentGatewayEngine } from "../src/gateway-engine.ts";

/** Fresh gateway with one card payment left ATTEMPTED / outcome unknown at Acquirer Alpha. */
async function pendingPayment(tag: string) {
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
    amountPaise: 50_000,
    merchantOrderId: `rcpt_${tag}_${Date.now()}`,
  });
  ctx.acqAlpha.setChaos({ authorizeThenTimeout: true, statusCheckDown: true });
  const first = await ctx.gateway.payOrder({
    orderId: order.id,
    method: "CARD",
    tokenId: tok.token,
    cardOtp: "123456",
  });
  assert.equal(first.payment.state, "ATTEMPTED");
  assert.equal(first.outcomeUnknown, true);
  return { ctx, order, paymentId: first.payment.id };
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

const close = (server: http.Server) =>
  new Promise<void>((resolve) => server.close(() => resolve()));

async function waitFor(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("Gateway reconcile job — unknown-outcome payments settle on a schedule", () => {
  it("settles a pending payment once the acquirer's status check comes back", async () => {
    const { ctx, order, paymentId } = await pendingPayment("job");
    const gw = new GatewayHttpServer(ctx, { reconcileIntervalMs: 20 });
    const server = gw.createHttpServer();
    await listen(server);
    try {
      assert.equal(gw.reconcileJob.isRunning, true);
      // While the status API is still down, ticks leave the payment pending.
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(ctx.gateway.getPayment(paymentId)?.state, "ATTEMPTED");

      ctx.acqAlpha.setChaos({ statusCheckDown: false, authorizeThenTimeout: false });
      await waitFor(() => ctx.gateway.getPayment(paymentId)?.state !== "ATTEMPTED");

      assert.equal(ctx.gateway.getPayment(paymentId)?.state, "CAPTURED");
      assert.equal(ctx.gateway.getOrder(order.id)?.state, "PAID");
      assert.equal(ctx.acqAlpha.listActiveHolds().length, 1);
      assert.equal(ctx.acqBeta.listActiveHolds().length, 0);
      const sweeps = ctx.gateway.structuredLogs.filter(
        (l) => l.event === "PENDING_PAYMENTS_RECONCILE_SWEEP"
      );
      assert.ok(sweeps.length >= 2);
      assert.deepEqual(sweeps.at(-1)?.data, { checked: 1, settled: 1 });
    } finally {
      await close(server);
    }
  });

  it("skips a tick while the previous sweep is still running", async () => {
    let calls = 0;
    let release!: () => void;
    const gateway = {
      structuredLogs: [] as Array<Record<string, unknown>>,
      reconcilePendingPayments: () => {
        calls++;
        return new Promise<{ checked: number; settled: number }>((resolve) => {
          release = () => resolve({ checked: 2, settled: 1 });
        });
      },
    } as unknown as PaymentGatewayEngine;
    const logs: Array<Record<string, unknown>> = [];
    const job = new PendingPaymentReconcileJob({
      gateway,
      intervalMs: 10,
      log: (e) => logs.push(e),
    });

    const first = job.runOnce();
    assert.equal(await job.runOnce(), null);
    assert.equal(job.isSweeping, true);

    // Timer ticks during the slow sweep don't start another one either.
    job.start();
    await new Promise((r) => setTimeout(r, 60));
    job.stop();
    assert.equal(calls, 1);

    release();
    assert.deepEqual(await first, { checked: 2, settled: 1 });
    assert.equal(job.isSweeping, false);
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0]?.data, { checked: 2, settled: 1 });

    const second = job.runOnce();
    release();
    assert.deepEqual(await second, { checked: 2, settled: 1 });
    assert.equal(calls, 2);
  });

  it("logs nothing when there was nothing to check, and swallows sweep errors", async () => {
    const logs: Array<Record<string, unknown>> = [];
    let fail = false;
    const gateway = {
      structuredLogs: [],
      reconcilePendingPayments: async () => {
        if (fail) throw new Error("db gone");
        return { checked: 0, settled: 0 };
      },
    } as unknown as PaymentGatewayEngine;
    const job = new PendingPaymentReconcileJob({
      gateway,
      intervalMs: 0,
      log: (e) => logs.push(e),
    });

    assert.deepEqual(await job.runOnce(), { checked: 0, settled: 0 });
    assert.equal(logs.length, 0);
    fail = true;
    assert.equal(await job.runOnce(), null);
    assert.equal(logs[0]?.event, "PENDING_PAYMENTS_RECONCILE_ERROR");
  });

  it("closing the server stops the timer; interval 0 disables it", async () => {
    const ctx = createPersistentGatewayContext();
    const gw = new GatewayHttpServer(ctx, { reconcileIntervalMs: 50 });
    const server = gw.createHttpServer();
    assert.equal(gw.reconcileJob.isRunning, false);
    await listen(server);
    assert.equal(gw.reconcileJob.isRunning, true);
    await close(server);
    assert.equal(gw.reconcileJob.isRunning, false);

    const disabled = new GatewayHttpServer(ctx, { reconcileIntervalMs: 0 });
    const s2 = disabled.createHttpServer();
    await listen(s2);
    assert.equal(disabled.reconcileJob.isRunning, false);
    await close(s2);
  });

  it("reads GATEWAY_RECONCILE_INTERVAL_MS (default 60s, 0 disables)", () => {
    assert.equal(reconcileIntervalFromEnv({}), DEFAULT_RECONCILE_INTERVAL_MS);
    assert.equal(reconcileIntervalFromEnv({ GATEWAY_RECONCILE_INTERVAL_MS: "5000" }), 5000);
    assert.equal(reconcileIntervalFromEnv({ GATEWAY_RECONCILE_INTERVAL_MS: "0" }), 0);
    assert.equal(
      reconcileIntervalFromEnv({ GATEWAY_RECONCILE_INTERVAL_MS: "soon" }),
      DEFAULT_RECONCILE_INTERVAL_MS
    );
  });

  it("POST /api/payments/reconcile lets an admin run a sweep and returns the counts", async () => {
    const { ctx, paymentId } = await pendingPayment("ops");
    const gw = new GatewayHttpServer(ctx, { reconcileIntervalMs: 0 });
    const server = gw.createHttpServer();
    const port = await listen(server);
    const post = async () => {
      const ts = new Date().toISOString();
      const res = await fetch(`http://127.0.0.1:${port}/api/payments/reconcile`, {
        method: "POST",
        headers: {
          "x-key-id": ctx.seededKeyId,
          "x-timestamp": ts,
          "x-signature": signServiceMessage("", ts, ctx.seededApiSecret),
        },
      });
      return { status: res.status, body: (await res.json()) as unknown };
    };
    try {
      assert.deepEqual(await post(), { status: 200, body: { checked: 1, settled: 0 } });
      ctx.acqAlpha.setChaos({ statusCheckDown: false, authorizeThenTimeout: false });
      assert.deepEqual(await post(), { status: 200, body: { checked: 1, settled: 1 } });
      assert.equal(ctx.gateway.getPayment(paymentId)?.state, "CAPTURED");

      const anon = await fetch(`http://127.0.0.1:${port}/api/payments/reconcile`, {
        method: "POST",
      });
      assert.equal(anon.status, 401);
    } finally {
      await close(server);
    }
  });

  it("backs off exponentially with jitter, capped", () => {
    const lo = () => 0;
    const hi = () => 0.999999;
    // failures=1,2,3 -> base*2^n, jittered to 50-100%
    assert.equal(reconcileBackoffMs(1, 1000, 60_000, hi), 1999);
    assert.equal(reconcileBackoffMs(1, 1000, 60_000, lo), 1000);
    assert.equal(reconcileBackoffMs(3, 1000, 60_000, lo), 4000);
    assert.equal(reconcileBackoffMs(30, 1000, 60_000, hi), 59999);
    assert.equal(reconcileBackoffMs(30, 1000, 60_000, lo), 30_000);
    assert.ok(MAX_RECONCILE_BACKOFF_MS >= 60_000);
  });

  it("re-checks an unreachable payment less and less often; a manual sweep ignores backoff", async () => {
    const { ctx, paymentId } = await pendingPayment("backoff");
    const job = new PendingPaymentReconcileJob({
      gateway: ctx.gateway,
      intervalMs: 1000,
      log: () => undefined,
      random: () => 0, // delay = 50% of exponential: 2s, 4s, 8s...
    });
    const t0 = Date.now();
    const at = (ms: number) => new Date(t0 + ms);

    assert.equal((await job.runOnce(at(0)))?.checked, 1); // fail 1 -> next at +1000*2^1*0.5=1000
    assert.equal((await job.runOnce(at(500)))?.checked, 0); // backing off
    assert.equal((await job.runOnce(at(1000)))?.checked, 1); // fail 2 -> next at +2000
    assert.equal((await job.runOnce(at(2500)))?.checked, 0);
    assert.equal((await job.runOnce(at(3000)))?.checked, 1); // fail 3 -> next at +4000
    assert.equal((await job.runOnce(at(5000)))?.checked, 0);
    assert.equal((await job.sweepNow(at(5000)))?.checked, 1); // operator override

    ctx.acqAlpha.setChaos({ statusCheckDown: false, authorizeThenTimeout: false });
    assert.deepEqual(await job.sweepNow(at(5001)), { checked: 1, settled: 1 });
    assert.equal(ctx.gateway.getPayment(paymentId)?.state, "CAPTURED");
  });
});
