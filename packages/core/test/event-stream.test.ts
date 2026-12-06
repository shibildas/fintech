import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/pg-sync/database.ts";
import { SqliteOutboxEventStream, encodeResp2Command } from "../src/index.ts";

describe("Slice 5 — Pluggable Payment Event Stream & Redis RESP2 Encoder", () => {
  it("publishes durable events, supports independent consumer groups, and acknowledges idempotently", async () => {
    const db = openDatabase(":memory:");
    const stream = new SqliteOutboxEventStream(db);

    const ev1 = await stream.publish("payments.events", "payment.captured", {
      paymentId: "pay_001",
      amountPaise: 150_000,
    });
    const ev2 = await stream.publish("payments.events", "reversal.settled", {
      rrn: "632810000123",
      amountPaise: 50_000,
    });

    const webhooksPending = await stream.readPending("payments.events", "webhook-workers");
    const disputesPending = await stream.readPending("payments.events", "dispute-desk");
    assert.equal(webhooksPending.length, 2);
    assert.equal(disputesPending.length, 2);
    assert.equal(webhooksPending[0]?.id, ev1.id);

    await stream.ack(ev1.id, "webhook-workers");
    await stream.ack(ev1.id, "webhook-workers"); // idempotent ack

    const afterAck = await stream.readPending("payments.events", "webhook-workers");
    assert.equal(afterAck.length, 1);
    assert.equal(afterAck[0]?.id, ev2.id);

    // Independent consumer group still sees both events
    const disputesStill = await stream.readPending("payments.events", "dispute-desk");
    assert.equal(disputesStill.length, 2);
  });

  it("encodes valid RESP2 XADD frames for Redis Streams", () => {
    const resp = encodeResp2Command(["XADD", "payments.events", "*", "type", "payment.captured"]);
    assert.equal(
      resp,
      "*5\r\n$4\r\nXADD\r\n$15\r\npayments.events\r\n$1\r\n*\r\n$4\r\ntype\r\n$16\r\npayment.captured\r\n"
    );
  });
});
