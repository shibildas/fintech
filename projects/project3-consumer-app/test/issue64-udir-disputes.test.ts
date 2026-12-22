import test from "node:test";
import assert from "node:assert/strict";
import { createSeededTopology } from "@fintech/project1-switch";
import { UdirDisputeEngine, UDIR_REASON_SPECS } from "../src/udir-engine.ts";

test("NPCI UDIR engine enforces reason codes, representment lifecycle, and idempotent BankCore adjustment", () => {
  const topology = createSeededTopology();
  const bankA = topology.banks.BANKA;
  const anitaAcct = "987654324521";
  const initialBalance = bankA.ledger.getBalance(anitaAcct).available_balance_paise;

  let adjustmentCalls = 0;
  const udir = new UdirDisputeEngine({
    executeAdjustment: (req) => {
      adjustmentCalls += 1;
      const result = bankA.ledger.creditCustomerAccountByRrn({
        rrn: req.idempotencyKey,
        transactionId: req.idempotencyKey,
        accountNumber: anitaAcct,
        amountPaise: req.amountPaise,
      });
      assert.equal(result.response_code, "00");
      return { adjustmentRef: result.journal_id ?? req.idempotencyKey };
    },
  });

  // 1. Raise U005 (Debit successful, Credit not received) -> 24h SLA
  const t0 = new Date("2026-12-22T10:00:00.000Z");
  const c1 = udir.raiseCase({
    customerId: "cust_anita",
    switchRrn: "RRN-UDIR-9001",
    reasonCode: "U005",
    amountPaise: 50_000,
    evidenceNote: "Debited ₹500 but merchant never received credit",
    now: t0,
  });
  assert.equal(c1.state, "OPEN");
  assert.equal(UDIR_REASON_SPECS.U005.slaHours, 24);
  assert.equal(c1.sla_deadline_at, "2026-12-23T10:00:00.000Z");

  // 2. Walk through UNDER_REVIEW -> REPRESENTMENT -> APPROVED_REFUND
  udir.transitionCase({ caseId: c1.case_id, toState: "UNDER_REVIEW", actorId: "ops_1" });
  const repr = udir.transitionCase({
    caseId: c1.case_id,
    toState: "REPRESENTMENT",
    actorId: "ops_1",
    evidenceNote: "Beneficiary bank failed to provide credit proof",
  });
  assert.equal(repr.state, "REPRESENTMENT");

  const settled1 = udir.approveAndSettleAdjustment({
    caseId: c1.case_id,
    actorId: "ops_lead",
    resolutionNote: "NPCI UDIR U005 credit adjustment approved",
  });
  assert.equal(settled1.alreadySettled, false);
  assert.equal(settled1.disputeCase.state, "APPROVED_REFUND");
  assert.equal(adjustmentCalls, 1);

  // Verify customer BankCore ledger actually received ₹500.00 credit
  const afterBalance = bankA.ledger.getBalance(anitaAcct).available_balance_paise;
  assert.equal(afterBalance, initialBalance + 50_000);

  // 3. Re-approving same case is strictly idempotent (zero double-refund!)
  const settled2 = udir.approveAndSettleAdjustment({
    caseId: c1.case_id,
    actorId: "ops_lead",
  });
  assert.equal(settled2.alreadySettled, true);
  assert.equal(settled2.adjustmentRef, settled1.adjustmentRef);
  assert.equal(adjustmentCalls, 1);
  assert.equal(bankA.ledger.getBalance(anitaAcct).available_balance_paise, initialBalance + 50_000);

  // 4. B1 goods/services dispute -> 120h SLA -> REJECTED terminal state blocks further transitions
  const c2 = udir.raiseCase({
    customerId: "cust_anita",
    switchRrn: "RRN-UDIR-9002",
    reasonCode: "B1",
    amountPaise: 12_000,
    now: t0,
  });
  assert.equal(c2.sla_deadline_at, "2026-12-27T10:00:00.000Z");
  udir.transitionCase({ caseId: c2.case_id, toState: "UNDER_REVIEW", actorId: "ops_1" });
  udir.transitionCase({
    caseId: c2.case_id,
    toState: "REJECTED",
    actorId: "ops_1",
    evidenceNote: "Merchant delivery POD verified",
  });
  assert.throws(
    () => udir.approveAndSettleAdjustment({ caseId: c2.case_id, actorId: "ops_lead" }),
    /Invalid UdirCase state transition/
  );
});
