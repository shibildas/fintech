import test from "node:test";
import assert from "node:assert/strict";
import { BankCoreSimulator } from "../src/bank-core.ts";
import {
  IMPS_MAX_AMOUNT_PAISE,
  IndiaPaymentRailsEngine,
  RTGS_MIN_AMOUNT_PAISE,
} from "../src/india-rails.ts";

test("IndiaPaymentRailsEngine enforces IMPS ceiling, RTGS ₹2L floor, and idempotent NEFT half-hourly batches", () => {
  const bankA = new BankCoreSimulator({
    bankId: "BANKA",
    bankName: "Apex Bank",
    branchPrefix: "BNKA0001",
    sharedSecret: "sec_a",
  });
  const bankB = new BankCoreSimulator({
    bankId: "BANKB",
    bankName: "Bharat Bank",
    branchPrefix: "BNKB0001",
    sharedSecret: "sec_b",
  });

  // High-balance corporate accounts for testing IMPS, NEFT, and RTGS (>= ₹2,00,000)
  bankA.seedCustomerAccount({
    accountNumber: "ACCT_CORP_A",
    holderName: "Acme Corp",
    rawPin: "1234",
    openingBalancePaise: 100_000_000, // ₹10,00,000
    perTransactionLimitPaise: 60_000_000,
    dailyLimitPaise: 100_000_000,
  });
  bankB.seedCustomerAccount({
    accountNumber: "ACCT_SUPPLIER_B",
    holderName: "Supplier Ltd",
    rawPin: "5678",
    openingBalancePaise: 1_000_000, // ₹10,000
    perTransactionLimitPaise: 60_000_000,
    dailyLimitPaise: 100_000_000,
  });

  const rails = new IndiaPaymentRailsEngine();
  rails.registerBank(bankA);
  rails.registerBank(bankB);

  // 1. IMPS: Rejects > ₹5,00,000 and settles <= ₹5,00,000 immediately
  assert.throws(
    () =>
      rails.initiateImpsTransfer({
        idempotencyKey: "imps_over",
        fromIfsc: "BNKA0001001",
        fromAccountNumber: "ACCT_CORP_A",
        fromPin: "1234",
        toIfsc: "BNKB0001002",
        toAccountNumber: "ACCT_SUPPLIER_B",
        amountPaise: IMPS_MAX_AMOUNT_PAISE + 100,
      }),
    /IMPS_ABOVE_MAX_AMOUNT/
  );

  const impsRes = rails.initiateImpsTransfer({
    idempotencyKey: "imps_001",
    fromIfsc: "BNKA0001001",
    fromAccountNumber: "ACCT_CORP_A",
    fromPin: "1234",
    toIfsc: "BNKB0001002",
    toAccountNumber: "ACCT_SUPPLIER_B",
    amountPaise: 500_000, // ₹5,000
  });
  assert.equal(impsRes.status, "SETTLED");
  assert.equal(bankB.ledger.getBalance("ACCT_SUPPLIER_B").available_balance_paise, 1_500_000);

  // 2. RTGS: Rejects < ₹2,00,000 and settles >= ₹2,00,000 gross immediately
  assert.throws(
    () =>
      rails.initiateRtgsTransfer({
        idempotencyKey: "rtgs_under",
        fromIfsc: "BNKA0001001",
        fromAccountNumber: "ACCT_CORP_A",
        fromPin: "1234",
        toIfsc: "BNKB0001002",
        toAccountNumber: "ACCT_SUPPLIER_B",
        amountPaise: RTGS_MIN_AMOUNT_PAISE - 100,
      }),
    /RTGS_BELOW_MIN_AMOUNT/
  );

  const rtgsRes = rails.initiateRtgsTransfer({
    idempotencyKey: "rtgs_001",
    fromIfsc: "BNKA0001001",
    fromAccountNumber: "ACCT_CORP_A",
    fromPin: "1234",
    toIfsc: "BNKB0001002",
    toAccountNumber: "ACCT_SUPPLIER_B",
    amountPaise: 25_000_000, // ₹2,50,000
  });
  assert.equal(rtgsRes.status, "SETTLED");
  assert.equal(bankB.ledger.getBalance("ACCT_SUPPLIER_B").available_balance_paise, 26_500_000);

  // 3. NEFT: Queues into the 30-min IST batch (10:15 UTC = 15:45 IST), settles, and re-running batch is a no-op
  const batchTime = new Date("2026-12-22T10:15:00.000Z");
  const q1 = rails.queueNeftTransfer({
    idempotencyKey: "neft_001",
    fromIfsc: "BNKA0001001",
    fromAccountNumber: "ACCT_CORP_A",
    fromPin: "1234",
    toIfsc: "BNKB0001002",
    toAccountNumber: "ACCT_SUPPLIER_B",
    amountPaise: 100_000, // ₹1,000
    now: batchTime,
  });
  const q2 = rails.queueNeftTransfer({
    idempotencyKey: "neft_002",
    fromIfsc: "BNKA0001001",
    fromAccountNumber: "ACCT_CORP_A",
    fromPin: "1234",
    toIfsc: "BNKB0001002",
    toAccountNumber: "ACCT_SUPPLIER_B",
    amountPaise: 200_000, // ₹2,000
    now: batchTime,
  });
  assert.equal(q1.status, "QUEUED");
  assert.equal(q1.batchId, "NEFT_20261222_1530");
  assert.equal(q2.batchId, "NEFT_20261222_1530");

  // Balance unchanged before NEFT batch runs
  assert.equal(bankB.ledger.getBalance("ACCT_SUPPLIER_B").available_balance_paise, 26_500_000);

  const summary1 = rails.processNeftBatch("NEFT_20261222_1530", batchTime);
  assert.equal(summary1.alreadyProcessed, false);
  assert.equal(summary1.settledCount, 2);
  assert.equal(summary1.totalSettledPaise, 300_000);
  assert.equal(bankB.ledger.getBalance("ACCT_SUPPLIER_B").available_balance_paise, 26_800_000);

  // Re-running settled batch is strictly idempotent
  const summary2 = rails.processNeftBatch("NEFT_20261222_1530", batchTime);
  assert.equal(summary2.alreadyProcessed, true);
  assert.equal(summary2.settledCount, 0);
  assert.equal(bankB.ledger.getBalance("ACCT_SUPPLIER_B").available_balance_paise, 26_800_000);
});
