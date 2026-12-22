import crypto from "node:crypto";
import { openDatabase, RoutingPrefixTrie, type PostgresDatabaseSync } from "@fintech/core";
import {
  IMPS_MAX_AMOUNT_PAISE,
  RTGS_MIN_AMOUNT_PAISE,
  type BankSettlementPort,
  type IfscBankResolver,
  type IndiaRailType,
  type NeftBatchSummary,
  type PaymentRailHandler,
  type RailTransferRequest,
  type RailTransferResult,
} from "./india-rails-types.ts";

export * from "./india-rails-types.ts";

/**
 * Computes the deterministic 30-minute NEFT clearing batch ID (`NEFT_YYYYMMDD_HHMM` UTC).
 */
export function computeNeftBatchId(now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const slotMin = now.getUTCMinutes() < 30 ? "00" : "30";
  return `NEFT_${yyyy}${mm}${dd}_${hh}${slotMin}`;
}

function assertPositiveIntegerPaise(amountPaise: number): void {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw Object.assign(new Error("Transfer amount must be a positive integer in paise"), {
      statusCode: 400,
    });
  }
}

/**
 * SRP: Resolves banks in O(L) by IFSC prefix using `RoutingPrefixTrie`.
 */
export class IfscBankDirectory implements IfscBankResolver {
  private readonly trie = new RoutingPrefixTrie<BankSettlementPort>();

  public register(bank: BankSettlementPort): void {
    this.trie.insert(bank.config.branchPrefix.toUpperCase(), bank);
  }

  public resolveByIfsc(ifsc: string): BankSettlementPort {
    const match = this.trie.longestPrefixMatch(ifsc.trim().toUpperCase());
    if (!match) {
      throw Object.assign(new Error(`No registered bank matches IFSC "${ifsc}"`), {
        statusCode: 400,
      });
    }
    return match.value;
  }
}

/**
 * SRP: Executes an atomic debit -> credit (+ auto-reversal on credit failure) across two banks.
 */
export class GrossSettlementExecutor {
  private readonly resolver: IfscBankResolver;

  constructor(resolver: IfscBankResolver) {
    this.resolver = resolver;
  }

  public execute(rail: IndiaRailType, rrn: string, req: RailTransferRequest): RailTransferResult {
    const remitterBank = this.resolver.resolveByIfsc(req.fromIfsc);
    const beneficiaryBank = this.resolver.resolveByIfsc(req.toIfsc);
    const now = req.now ?? new Date();
    const nowIso = now.toISOString();

    const debitRes = remitterBank.ledger.debitCustomerAccountByRrn({
      rrn,
      transactionId: rrn,
      accountNumber: req.fromAccountNumber,
      amountPaise: req.amountPaise,
      rawPin: req.fromPin,
      now,
    });
    if (debitRes.response_code !== "00") {
      return {
        rail,
        referenceId: rrn,
        status: "FAILED",
        responseCode: debitRes.response_code,
        amountPaise: req.amountPaise,
      };
    }

    const creditRes = beneficiaryBank.ledger.creditCustomerAccountByRrn({
      rrn,
      transactionId: rrn,
      accountNumber: req.toAccountNumber,
      amountPaise: req.amountPaise,
      nowIso,
    });
    if (creditRes.response_code !== "00") {
      remitterBank.ledger.reverseDebitByRrn({ rrn, transactionId: `REV-${rrn}`, nowIso });
      return {
        rail,
        referenceId: rrn,
        status: "FAILED",
        responseCode: creditRes.response_code,
        amountPaise: req.amountPaise,
      };
    }

    return {
      rail,
      referenceId: rrn,
      status: "SETTLED",
      responseCode: "00",
      amountPaise: req.amountPaise,
    };
  }
}

/**
 * SRP + OCP: IMPS 24x7 P2A handler (RBI ceiling <= ₹5,00,000).
 */
export class ImpsRailHandler implements PaymentRailHandler {
  public readonly rail = "IMPS" as const;
  private readonly executor: GrossSettlementExecutor;

  constructor(executor: GrossSettlementExecutor) {
    this.executor = executor;
  }

  public submit(req: RailTransferRequest): RailTransferResult {
    assertPositiveIntegerPaise(req.amountPaise);
    if (req.amountPaise > IMPS_MAX_AMOUNT_PAISE) {
      throw Object.assign(
        new Error(`IMPS_ABOVE_MAX_AMOUNT: max ₹${IMPS_MAX_AMOUNT_PAISE / 100} allowed`),
        { statusCode: 400 }
      );
    }
    return this.executor.execute("IMPS", `IMPS-${req.idempotencyKey}`, req);
  }
}

/**
 * SRP + OCP: RTGS high-value gross settlement handler (RBI floor >= ₹2,00,000).
 */
export class RtgsRailHandler implements PaymentRailHandler {
  public readonly rail = "RTGS" as const;
  private readonly executor: GrossSettlementExecutor;

  constructor(executor: GrossSettlementExecutor) {
    this.executor = executor;
  }

  public submit(req: RailTransferRequest): RailTransferResult {
    assertPositiveIntegerPaise(req.amountPaise);
    if (req.amountPaise < RTGS_MIN_AMOUNT_PAISE) {
      throw Object.assign(
        new Error(`RTGS_BELOW_MIN_AMOUNT: minimum ₹${RTGS_MIN_AMOUNT_PAISE / 100} required`),
        { statusCode: 400 }
      );
    }
    return this.executor.execute("RTGS", `RTGS-${req.idempotencyKey}`, req);
  }
}

/**
 * SRP + OCP: NEFT half-hourly batch clearing handler with idempotent batch settlement.
 */
export class NeftBatchRailHandler implements PaymentRailHandler {
  public readonly rail = "NEFT" as const;
  private readonly db: PostgresDatabaseSync;
  private readonly resolver: IfscBankResolver;
  private readonly executor: GrossSettlementExecutor;

  constructor(
    db: PostgresDatabaseSync,
    resolver: IfscBankResolver,
    executor: GrossSettlementExecutor
  ) {
    this.db = db;
    this.resolver = resolver;
    this.executor = executor;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS neft_batch_queue (
        idempotency_key TEXT PRIMARY KEY,
        batch_id TEXT NOT NULL,
        utr TEXT NOT NULL,
        from_ifsc TEXT NOT NULL,
        from_account TEXT NOT NULL,
        from_pin TEXT NOT NULL,
        to_ifsc TEXT NOT NULL,
        to_account TEXT NOT NULL,
        amount_paise BIGINT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('QUEUED', 'SETTLED', 'FAILED')),
        response_code TEXT,
        created_at TEXT NOT NULL,
        settled_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_neft_batch_status ON neft_batch_queue(batch_id, status);
    `);
  }

  public submit(req: RailTransferRequest): RailTransferResult {
    assertPositiveIntegerPaise(req.amountPaise);
    this.resolver.resolveByIfsc(req.fromIfsc);
    this.resolver.resolveByIfsc(req.toIfsc);

    const existing = this.db
      .prepare(
        `SELECT batch_id, utr, status, response_code, amount_paise FROM neft_batch_queue WHERE idempotency_key = ?`
      )
      .get(req.idempotencyKey) as
      | {
          batch_id: string;
          utr: string;
          status: "QUEUED" | "SETTLED" | "FAILED";
          response_code: string | null;
          amount_paise: number;
        }
      | undefined;

    if (existing) {
      return {
        rail: "NEFT",
        referenceId: existing.utr,
        status: existing.status,
        responseCode: existing.response_code ?? "00",
        batchId: existing.batch_id,
        amountPaise: Number(existing.amount_paise),
      };
    }

    const now = req.now ?? new Date();
    const batchId = computeNeftBatchId(now);
    const utr = `NEFT-${crypto.randomUUID().slice(0, 10).toUpperCase()}`;

    this.db
      .prepare(
        `INSERT INTO neft_batch_queue (
          idempotency_key, batch_id, utr, from_ifsc, from_account, from_pin,
          to_ifsc, to_account, amount_paise, status, response_code, created_at, settled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', NULL, ?, NULL)`
      )
      .run(
        req.idempotencyKey,
        batchId,
        utr,
        req.fromIfsc,
        req.fromAccountNumber,
        req.fromPin,
        req.toIfsc,
        req.toAccountNumber,
        req.amountPaise,
        now.toISOString()
      );

    return {
      rail: "NEFT",
      referenceId: utr,
      status: "QUEUED",
      responseCode: "00",
      batchId,
      amountPaise: req.amountPaise,
    };
  }

  public processBatch(batchId: string, now = new Date()): NeftBatchSummary {
    const queued = this.db
      .prepare(`SELECT * FROM neft_batch_queue WHERE batch_id = ? AND status = 'QUEUED'`)
      .all(batchId) as Array<{
      idempotency_key: string;
      utr: string;
      from_ifsc: string;
      from_account: string;
      from_pin: string;
      to_ifsc: string;
      to_account: string;
      amount_paise: number;
    }>;

    if (queued.length === 0) {
      return {
        batchId,
        settledCount: 0,
        failedCount: 0,
        totalSettledPaise: 0,
        alreadyProcessed: true,
      };
    }

    let settledCount = 0;
    let failedCount = 0;
    let totalSettledPaise = 0;
    const nowIso = now.toISOString();

    for (const row of queued) {
      const result = this.executor.execute("NEFT", row.utr, {
        idempotencyKey: row.idempotency_key,
        fromIfsc: row.from_ifsc,
        fromAccountNumber: row.from_account,
        fromPin: row.from_pin,
        toIfsc: row.to_ifsc,
        toAccountNumber: row.to_account,
        amountPaise: Number(row.amount_paise),
        now,
      });

      const finalStatus = result.status === "SETTLED" ? "SETTLED" : "FAILED";
      this.db
        .prepare(
          `UPDATE neft_batch_queue SET status = ?, response_code = ?, settled_at = ? WHERE idempotency_key = ?`
        )
        .run(finalStatus, result.responseCode, nowIso, row.idempotency_key);

      if (finalStatus === "SETTLED") {
        settledCount += 1;
        totalSettledPaise += result.amountPaise;
      } else {
        failedCount += 1;
      }
    }

    return { batchId, settledCount, failedCount, totalSettledPaise, alreadyProcessed: false };
  }
}

/**
 * Facade composing IFSC directory + pluggable rail strategies (OCP/DIP).
 */
export class IndiaPaymentRailsEngine {
  public readonly db: PostgresDatabaseSync;
  public readonly directory = new IfscBankDirectory();
  private readonly handlers = new Map<IndiaRailType, PaymentRailHandler>();
  private readonly neftHandler: NeftBatchRailHandler;

  constructor(dbPath = ":memory:") {
    this.db = openDatabase(dbPath);
    const executor = new GrossSettlementExecutor(this.directory);
    this.neftHandler = new NeftBatchRailHandler(this.db, this.directory, executor);
    this.registerRailHandler(new ImpsRailHandler(executor));
    this.registerRailHandler(new RtgsRailHandler(executor));
    this.registerRailHandler(this.neftHandler);
  }

  public registerBank(bank: BankSettlementPort): void {
    this.directory.register(bank);
  }

  public registerRailHandler(handler: PaymentRailHandler): void {
    this.handlers.set(handler.rail, handler);
  }

  public submitTransfer(rail: IndiaRailType, req: RailTransferRequest): RailTransferResult {
    const handler = this.handlers.get(rail);
    if (!handler) throw new Error(`No handler registered for rail "${rail}"`);
    return handler.submit(req);
  }

  public initiateImpsTransfer(req: RailTransferRequest): RailTransferResult {
    return this.submitTransfer("IMPS", req);
  }

  public initiateRtgsTransfer(req: RailTransferRequest): RailTransferResult {
    return this.submitTransfer("RTGS", req);
  }

  public queueNeftTransfer(req: RailTransferRequest): RailTransferResult {
    return this.submitTransfer("NEFT", req);
  }

  public processNeftBatch(batchId: string, now = new Date()): NeftBatchSummary {
    return this.neftHandler.processBatch(batchId, now);
  }
}
