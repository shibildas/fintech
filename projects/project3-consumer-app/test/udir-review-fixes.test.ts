import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSeededTopology } from "@fintech/project1-switch";
import { createPersistentConsumerContext, ConsumerHttpServer } from "../src/index.ts";
import { UdirDisputeEngine } from "../src/udir-engine.ts";

const statusOf = (err: unknown) => (err as { statusCode?: number }).statusCode;

describe("UDIR review fixes", () => {
  it("validates the original payment, refuses B1 adjustments, and keeps a case open when the bank posting fails", () => {
    let bankUp = false;
    const credited: Array<{ customerId: string; amountPaise: number }> = [];
    const udir = new UdirDisputeEngine({
      lookupOriginalPayment: (rrn) =>
        rrn === "RRN-1" ? { amountPaise: 50_000, payerVpa: "anita@psp1" } : undefined,
      executeAdjustment: (req) => {
        if (!bankUp) throw Object.assign(new Error("bank down"), { statusCode: 502 });
        credited.push({ customerId: req.customerId, amountPaise: req.amountPaise });
        return { adjustmentRef: "JRN-1" };
      },
    });

    assert.throws(
      () => udir.raiseCase({ switchRrn: "RRN-UNKNOWN", reasonCode: "U005", amountPaise: 100 }),
      (err) => statusOf(err) === 404
    );
    assert.throws(
      () => udir.raiseCase({ switchRrn: "RRN-1", reasonCode: "U005", amountPaise: 50_001 }),
      (err) => statusOf(err) === 400
    );

    const c = udir.raiseCase({
      customerId: "someone_else",
      switchRrn: "RRN-1",
      reasonCode: "U005",
      amountPaise: 50_000,
    });
    assert.equal(c.customer_id, "anita@psp1");

    assert.throws(
      () =>
        udir.transitionCase({
          caseId: c.case_id,
          toState: "APPROVED_REFUND" as never,
          actorId: "ops",
        }),
      /approveAndSettleAdjustment/
    );

    assert.throws(
      () => udir.approveAndSettleAdjustment({ caseId: c.case_id, actorId: "ops" }),
      /bank down/
    );
    assert.equal(udir.getCase(c.case_id)?.state, "OPEN");

    bankUp = true;
    const settled = udir.approveAndSettleAdjustment({ caseId: c.case_id, actorId: "ops" });
    assert.equal(settled.disputeCase.state, "APPROVED_REFUND");
    assert.deepEqual(credited, [{ customerId: "anita@psp1", amountPaise: 50_000 }]);

    const b1 = udir.raiseCase({ switchRrn: "RRN-1", reasonCode: "B1", amountPaise: 10_000 });
    udir.transitionCase({ caseId: b1.case_id, toState: "UNDER_REVIEW", actorId: "ops" });
    assert.throws(
      () => udir.approveAndSettleAdjustment({ caseId: b1.case_id, actorId: "ops" }),
      (err) => statusOf(err) === 409
    );
    assert.equal(credited.length, 1);
  });

  it("serves /api/udir over HTTP and refunds the payer's own account", async () => {
    const opsToken = "test_udir_ops_token";
    const ctx = createPersistentConsumerContext({ opsToken });
    const server = new ConsumerHttpServer(ctx).createHttpServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { "content-type": "application/json", "x-ops-token": opsToken };
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

    try {
      const now = new Date();
      const envelope = createSeededTopology().psps.PSP1.createSignedRequestEnvelope({
        mti: "0200",
        processingCode: "PAY",
        transactionId: "TXN-UDIR-HTTP-1",
        payerVpa: "rahul@psp1",
        payeeVpa: "shop@psp2",
        amountPaise: 30_000,
        now,
      });
      const pay = await ctx.p3Switch.handlePay({ envelope, rawPin: "5678", now });
      assert.equal(pay.transaction.state, "SUCCESS");
      const rrn = pay.transaction.rrn;

      const list = await fetch(`${base}/api/udir/payments`, { headers });
      assert.equal(list.status, 200);
      assert.equal(
        ((await list.json()) as { payments: Array<{ rrn: string }> }).payments[0].rrn,
        rrn
      );

      assert.equal(
        (await post("/api/udir/cases", { switchRrn: "000000000000", amountPaise: 100 })).status,
        404
      );

      const raised = await post("/api/udir/cases", {
        switchRrn: rrn,
        reasonCode: "U005",
        amountPaise: 30_000,
      });
      assert.equal(raised.status, 201);
      const udirCase = (await raised.json()) as { case_id: string; customer_id: string };
      assert.equal(udirCase.customer_id, "rahul@psp1");

      const bank = createSeededTopology().psps.PSP1.resolveBankAccountInternal("rahul@psp1")!;
      const payerBank = ctx.p3Banks[bank.bank_id as "BANKB"];
      const before = payerBank.ledger.getBalance(bank.account_number).available_balance_paise;
      const anitaBefore =
        ctx.p3Banks.BANKA.ledger.getBalance("987654324521").available_balance_paise;

      const approved = await post(`/api/udir/cases/${udirCase.case_id}/approve`, {});
      assert.equal(approved.status, 200);
      assert.equal(
        payerBank.ledger.getBalance(bank.account_number).available_balance_paise,
        before + 30_000
      );
      assert.equal(
        ctx.p3Banks.BANKA.ledger.getBalance("987654324521").available_balance_paise,
        anitaBefore
      );

      const again = await post(`/api/udir/cases/${udirCase.case_id}/approve`, {});
      assert.equal(((await again.json()) as { alreadySettled: boolean }).alreadySettled, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
