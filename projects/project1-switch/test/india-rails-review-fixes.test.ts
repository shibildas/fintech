import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "@fintech/core";
import { BankCoreSimulator } from "../src/bank-core.ts";
import {
  computeNeftBatchId,
  GrossSettlementExecutor,
  IndiaPaymentRailsEngine,
} from "../src/india-rails.ts";

/**
 * Builds a two-bank rails engine with a funded remitter (₹10L, PIN 1234) and a beneficiary.
 */
function setup() {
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
  bankA.seedCustomerAccount({
    accountNumber: "ACCT_A",
    holderName: "Acme Corp",
    rawPin: "1234",
    openingBalancePaise: 100_000_000,
    perTransactionLimitPaise: 60_000_000,
    dailyLimitPaise: 100_000_000,
  });
  bankB.seedCustomerAccount({
    accountNumber: "ACCT_B",
    holderName: "Supplier Ltd",
    rawPin: "5678",
    openingBalancePaise: 0,
    perTransactionLimitPaise: 60_000_000,
    dailyLimitPaise: 100_000_000,
  });
  const rails = new IndiaPaymentRailsEngine();
  rails.registerBank(bankA);
  rails.registerBank(bankB);
  const balance = (bank: BankCoreSimulator, acct: string) =>
    bank.ledger.getBalance(acct).available_balance_paise;
  return { bankA, bankB, rails, balance };
}

const transfer = {
  fromIfsc: "BNKA0001001",
  fromAccountNumber: "ACCT_A",
  fromPin: "1234",
  toIfsc: "BNKB0001002",
  toAccountNumber: "ACCT_B",
};

test("NEFT batch IDs use India time (IST) half-hour windows", () => {
  assert.equal(computeNeftBatchId(new Date("2026-12-22T17:30:00Z")), "NEFT_20261222_2300");
  assert.equal(computeNeftBatchId(new Date("2026-12-22T18:29:59Z")), "NEFT_20261222_2330");
  assert.equal(computeNeftBatchId(new Date("2026-12-22T18:30:00Z")), "NEFT_20261223_0000");
});

test("NEFT never stores the PIN: it verifies and debits when queued", () => {
  const { bankA, bankB, rails, balance } = setup();
  const now = new Date("2026-12-22T10:05:00Z");

  const wrongPin = rails.queueNeftTransfer({
    ...transfer,
    fromPin: "0000",
    idempotencyKey: "neft_bad_pin",
    amountPaise: 10_000,
    now,
  });
  assert.equal(wrongPin.status, "FAILED");

  const queued = rails.queueNeftTransfer({
    ...transfer,
    idempotencyKey: "neft_1",
    amountPaise: 10_000,
    now,
  });
  assert.equal(queued.status, "QUEUED");
  assert.equal(balance(bankA, "ACCT_A"), 100_000_000 - 10_000);
  assert.equal(balance(bankB, "ACCT_B"), 0);

  const columns = rails.db
    .prepare(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'neft_batch_queue' AND table_schema = current_schema()`
    )
    .all() as Array<{ column_name: string }>;
  assert.ok(columns.length > 0);
  assert.ok(!columns.some((c) => c.column_name.includes("pin")));

  const summary = rails.processNeftBatch(queued.batchId!, now);
  assert.equal(summary.settledCount, 1);
  assert.equal(summary.failedCount, 0);
  assert.equal(balance(bankB, "ACCT_B"), 10_000);
});

test("NEFT: an unknown batch is a 404, and a failed credit refunds the remitter", () => {
  const { bankA, rails, balance } = setup();
  const now = new Date("2026-12-22T10:05:00Z");
  assert.throws(
    () => rails.processNeftBatch("NEFT_19990101_0000", now),
    (err: unknown) => {
      return (err as { statusCode?: number }).statusCode === 404;
    }
  );

  const q = rails.queueNeftTransfer({
    ...transfer,
    toAccountNumber: "NO_SUCH_ACCOUNT",
    idempotencyKey: "neft_bad_beneficiary",
    amountPaise: 25_000,
    now,
  });
  assert.equal(balance(bankA, "ACCT_A"), 100_000_000 - 25_000);
  const summary = rails.processNeftBatch(q.batchId!, now);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.settledCount, 0);
  assert.equal(balance(bankA, "ACCT_A"), 100_000_000);
  assert.equal(rails.processNeftBatch(q.batchId!, now).alreadyProcessed, true);
});

test("IMPS retry after a reversed transfer never credits without a debit", () => {
  const { bankA, bankB, rails, balance } = setup();
  const first = rails.initiateImpsTransfer({
    ...transfer,
    toAccountNumber: "ACCT_LATE",
    idempotencyKey: "imps_retry",
    amountPaise: 50_000,
  });
  assert.equal(first.status, "FAILED");
  assert.equal(balance(bankA, "ACCT_A"), 100_000_000);

  bankB.seedCustomerAccount({
    accountNumber: "ACCT_LATE",
    holderName: "Late Opener",
    rawPin: "1111",
    openingBalancePaise: 0,
    perTransactionLimitPaise: 60_000_000,
    dailyLimitPaise: 100_000_000,
  });

  const retry = rails.initiateImpsTransfer({
    ...transfer,
    toAccountNumber: "ACCT_LATE",
    idempotencyKey: "imps_retry",
    amountPaise: 50_000,
  });
  assert.equal(retry.status, "FAILED");
  assert.equal(balance(bankB, "ACCT_LATE"), 0);
  assert.equal(balance(bankA, "ACCT_A"), 100_000_000);

  const executor = new GrossSettlementExecutor(rails.directory);
  const direct = executor.execute("IMPS", first.referenceId, {
    ...transfer,
    toAccountNumber: "ACCT_LATE",
    idempotencyKey: "imps_retry",
    amountPaise: 50_000,
  });
  assert.equal(direct.responseCode, "REVERSED");
  assert.equal(balance(bankB, "ACCT_LATE"), 0);
});

test("Reusing an idempotency key for a different amount is refused", () => {
  const { rails } = setup();
  const ok = rails.initiateImpsTransfer({
    ...transfer,
    idempotencyKey: "imps_amt",
    amountPaise: 10_000,
  });
  assert.equal(ok.status, "SETTLED");
  assert.deepEqual(
    rails.initiateImpsTransfer({ ...transfer, idempotencyKey: "imps_amt", amountPaise: 10_000 }),
    ok
  );
  assert.throws(
    () =>
      rails.initiateImpsTransfer({ ...transfer, idempotencyKey: "imps_amt", amountPaise: 99_000 }),
    /already used for a different transfer/
  );
});

test("NEFT rows queued by the old PIN-storing schema are failed, never credited", () => {
  const { bankA, bankB, balance } = setup();
  const location = path.join(os.tmpdir(), `neft-legacy-${process.pid}-${Date.now()}`);
  const legacyDb = openDatabase(location);
  legacyDb.exec(`
    CREATE TABLE neft_batch_queue (
      idempotency_key TEXT PRIMARY KEY, batch_id TEXT NOT NULL, utr TEXT NOT NULL,
      from_ifsc TEXT NOT NULL, from_account TEXT NOT NULL, from_pin TEXT NOT NULL,
      to_ifsc TEXT NOT NULL, to_account TEXT NOT NULL, amount_paise BIGINT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('QUEUED', 'SETTLED', 'FAILED')),
      response_code TEXT, created_at TEXT NOT NULL, settled_at TEXT
    );
    INSERT INTO neft_batch_queue VALUES ('old_1', 'NEFT_20261222_1000', 'NEFT-OLD1', 'BNKA0001001',
      'ACCT_A', '1234', 'BNKB0001002', 'ACCT_B', 10000, 'QUEUED', NULL, '2026-12-22T04:35:00Z', NULL);
  `);
  legacyDb.close();

  const upgraded = new IndiaPaymentRailsEngine(location);
  upgraded.registerBank(bankA);
  upgraded.registerBank(bankB);
  assert.equal(upgraded.processNeftBatch("NEFT_20261222_1000").alreadyProcessed, true);
  assert.equal(balance(bankB, "ACCT_B"), 0);
  upgraded.db.exec(`DROP TABLE neft_batch_queue; DROP TABLE rail_transfers;`);
  upgraded.db.close();
});
