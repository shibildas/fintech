import crypto from "node:crypto";
import type { PostgresDatabaseSync } from "@fintech/core";
import {
  assertPositiveIntegerPaise,
  type IfscBankResolver,
  type NeftBatchSummary,
  type PaymentRailHandler,
  type RailTransferRequest,
  type RailTransferResult,
} from "./india-rails-types.ts";
import type { GrossSettlementExecutor } from "./india-rails.ts";

const IST_OFFSET_MS = 330 * 60 * 1000;
const STALE_CLAIM_MS = 5 * 60 * 1000;
const QUEUE_COLUMNS = `idempotency_key, batch_id, utr, from_ifsc, from_account, to_ifsc,
  to_account, amount_paise, status, response_code`;

/**
 * Computes the deterministic 30-minute NEFT clearing batch ID in India time
 * (`NEFT_YYYYMMDD_HHMM`, IST), matching the half-hourly RBI NEFT windows.
 */
export function computeNeftBatchId(now: Date): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(ist.getUTCDate()).padStart(2, "0");
  const hh = String(ist.getUTCHours()).padStart(2, "0");
  const slotMin = ist.getUTCMinutes() < 30 ? "00" : "30";
  return `NEFT_${yyyy}${mm}${dd}_${hh}${slotMin}`;
}

interface NeftQueueRow {
  idempotency_key: string;
  batch_id: string;
  utr: string;
  from_ifsc: string;
  from_account: string;
  to_ifsc: string;
  to_account: string;
  amount_paise: number;
  status: "QUEUED" | "PROCESSING" | "SETTLED" | "FAILED";
  response_code: string | null;
}

/**
 * SRP + OCP: NEFT half-hourly batch clearing.
 *
 * The remitter is debited (and the PIN verified) when the transfer is queued, so no PIN is ever
 * stored. Clearing a batch credits each beneficiary, reversing the debit if a credit fails.
 * Rows are claimed before settlement, so overlapping batch runs never process the same transfer.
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
        to_ifsc TEXT NOT NULL,
        to_account TEXT NOT NULL,
        amount_paise BIGINT NOT NULL,
        status TEXT NOT NULL,
        response_code TEXT,
        created_at TEXT NOT NULL,
        claimed_at TEXT,
        settled_at TEXT
      );
    `);
    this.retireLegacyQueuedRows();
    this.db.exec(`
      ALTER TABLE neft_batch_queue DROP COLUMN IF EXISTS from_pin;
      ALTER TABLE neft_batch_queue ADD COLUMN IF NOT EXISTS claimed_at TEXT;
      ALTER TABLE neft_batch_queue DROP CONSTRAINT IF EXISTS neft_batch_queue_status_check;
      ALTER TABLE neft_batch_queue ADD CONSTRAINT neft_batch_queue_status_check
        CHECK (status IN ('QUEUED', 'PROCESSING', 'SETTLED', 'FAILED'));
      CREATE INDEX IF NOT EXISTS idx_neft_batch_status ON neft_batch_queue(batch_id, status);
    `);
  }

  /**
   * Rows queued by the old schema (which stored the PIN) were never debited, so the new
   * credit-only batch run must not settle them: mark them FAILED before dropping `from_pin`.
   */
  private retireLegacyQueuedRows(): void {
    const legacy = this.db
      .prepare(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'neft_batch_queue'
           AND column_name = 'from_pin'`
      )
      .get();
    if (legacy) {
      this.db
        .prepare(
          `UPDATE neft_batch_queue SET status = 'FAILED', response_code = 'REQUEUE_REQUIRED'
           WHERE status = 'QUEUED'`
        )
        .run();
    }
  }

  private toResult(row: NeftQueueRow): RailTransferResult {
    return {
      rail: "NEFT",
      referenceId: row.utr,
      status: row.status === "PROCESSING" ? "QUEUED" : row.status,
      responseCode: row.response_code ?? "00",
      batchId: row.batch_id,
      amountPaise: Number(row.amount_paise),
    };
  }

  /**
   * Debits the remitter now and queues the credit for the current half-hour batch.
   */
  public submit(req: RailTransferRequest): RailTransferResult {
    assertPositiveIntegerPaise(req.amountPaise);
    this.resolver.resolveByIfsc(req.fromIfsc);
    this.resolver.resolveByIfsc(req.toIfsc);

    const existing = this.db
      .prepare(`SELECT ${QUEUE_COLUMNS} FROM neft_batch_queue WHERE idempotency_key = ?`)
      .get(req.idempotencyKey) as NeftQueueRow | undefined;
    if (existing) {
      if (Number(existing.amount_paise) !== req.amountPaise) {
        throw Object.assign(
          new Error("This idempotency key was already used for a different transfer"),
          { statusCode: 409 }
        );
      }
      return this.toResult(existing);
    }

    const now = req.now ?? new Date();
    const batchId = computeNeftBatchId(now);
    const utr = `NEFT-${crypto.createHash("sha256").update(req.idempotencyKey).digest("hex").slice(0, 12).toUpperCase()}`;

    const debit = this.executor.debit(utr, req);
    const failedCode =
      debit.responseCode !== "00" ? debit.responseCode : debit.reversed ? "REVERSED" : null;

    this.db
      .prepare(
        `INSERT INTO neft_batch_queue (
          idempotency_key, batch_id, utr, from_ifsc, from_account,
          to_ifsc, to_account, amount_paise, status, response_code, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (idempotency_key) DO NOTHING`
      )
      .run(
        req.idempotencyKey,
        batchId,
        utr,
        req.fromIfsc,
        req.fromAccountNumber,
        req.toIfsc,
        req.toAccountNumber,
        req.amountPaise,
        failedCode ? "FAILED" : "QUEUED",
        failedCode,
        now.toISOString()
      );

    return {
      rail: "NEFT",
      referenceId: utr,
      status: failedCode ? "FAILED" : "QUEUED",
      responseCode: failedCode ?? "00",
      batchId,
      amountPaise: req.amountPaise,
    };
  }

  /**
   * Clears one batch. Re-running a cleared batch is a no-op; an unknown batch is a 404.
   */
  public processBatch(batchId: string, now = new Date()): NeftBatchSummary {
    const nowIso = now.toISOString();
    const staleBeforeIso = new Date(now.getTime() - STALE_CLAIM_MS).toISOString();
    const claimed = this.db
      .prepare(
        `UPDATE neft_batch_queue SET status = 'PROCESSING', claimed_at = ?
         WHERE batch_id = ?
           AND (status = 'QUEUED' OR (status = 'PROCESSING' AND claimed_at < ?))
         RETURNING ${QUEUE_COLUMNS}`
      )
      .all(nowIso, batchId, staleBeforeIso) as unknown as NeftQueueRow[];

    if (claimed.length === 0) {
      const known = this.db
        .prepare(`SELECT 1 FROM neft_batch_queue WHERE batch_id = ? LIMIT 1`)
        .get(batchId);
      if (!known) {
        throw Object.assign(new Error(`No NEFT batch ${batchId}`), { statusCode: 404 });
      }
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
    for (const row of claimed) {
      const amountPaise = Number(row.amount_paise);
      const credit = this.executor.creditOrReverse(row.utr, {
        idempotencyKey: row.idempotency_key,
        fromIfsc: row.from_ifsc,
        fromAccountNumber: row.from_account,
        toIfsc: row.to_ifsc,
        toAccountNumber: row.to_account,
        amountPaise,
        now,
      });
      this.db
        .prepare(
          `UPDATE neft_batch_queue SET status = ?, response_code = ?, settled_at = ?
           WHERE idempotency_key = ?`
        )
        .run(
          credit.settled ? "SETTLED" : "FAILED",
          credit.responseCode,
          nowIso,
          row.idempotency_key
        );
      if (credit.settled) {
        settledCount += 1;
        totalSettledPaise += amountPaise;
      } else {
        failedCount += 1;
      }
    }
    return { batchId, settledCount, failedCount, totalSettledPaise, alreadyProcessed: false };
  }
}
