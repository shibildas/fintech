import { openDatabase, RoutingPrefixTrie, type PostgresDatabaseSync } from "@fintech/core";
import {
  assertPositiveIntegerPaise,
  formatRupees,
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
import { NeftBatchRailHandler } from "./india-rails-neft.ts";

export * from "./india-rails-types.ts";
export { computeNeftBatchId, NeftBatchRailHandler } from "./india-rails-neft.ts";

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
 * SRP: Moves money between two banks in two idempotent legs (debit, then credit), reversing
 * the debit when the credit fails. Each leg is keyed by the transfer's RRN.
 */
export class GrossSettlementExecutor {
  private readonly resolver: IfscBankResolver;

  constructor(resolver: IfscBankResolver) {
    this.resolver = resolver;
  }

  /**
   * Debits the remitter (verifying the PIN). `replayed` is true when this RRN was debited before.
   */
  public debit(
    rrn: string,
    req: RailTransferRequest
  ): { responseCode: string; replayed: boolean; reversed: boolean } {
    const remitterBank = this.resolver.resolveByIfsc(req.fromIfsc);
    const res = remitterBank.ledger.debitCustomerAccountByRrn({
      rrn,
      transactionId: rrn,
      accountNumber: req.fromAccountNumber,
      amountPaise: req.amountPaise,
      rawPin: req.fromPin,
      now: req.now ?? new Date(),
    });
    const replayed = res.replayed === true;
    return {
      responseCode: res.response_code,
      replayed,
      reversed: replayed && remitterBank.ledger.hasReversalForRrn(rrn),
    };
  }

  /**
   * Credits the beneficiary for an already-debited RRN; reverses the debit if the credit fails.
   * Never credits an RRN whose debit was already reversed.
   */
  public creditOrReverse(
    rrn: string,
    req: Omit<RailTransferRequest, "fromPin">
  ): { responseCode: string; settled: boolean } {
    const remitterBank = this.resolver.resolveByIfsc(req.fromIfsc);
    if (remitterBank.ledger.hasReversalForRrn(rrn)) {
      return { responseCode: "REVERSED", settled: false };
    }
    const beneficiaryBank = this.resolver.resolveByIfsc(req.toIfsc);
    const nowIso = (req.now ?? new Date()).toISOString();
    const creditRes = beneficiaryBank.ledger.creditCustomerAccountByRrn({
      rrn,
      transactionId: rrn,
      accountNumber: req.toAccountNumber,
      amountPaise: req.amountPaise,
      nowIso,
    });
    if (creditRes.response_code !== "00") {
      remitterBank.ledger.reverseDebitByRrn({ rrn, transactionId: `REV-${rrn}`, nowIso });
      return { responseCode: creditRes.response_code, settled: false };
    }
    return { responseCode: "00", settled: true };
  }

  /**
   * Runs both legs immediately (IMPS/RTGS gross settlement).
   */
  public execute(rail: IndiaRailType, rrn: string, req: RailTransferRequest): RailTransferResult {
    const base = { rail, referenceId: rrn, amountPaise: req.amountPaise };
    const debit = this.debit(rrn, req);
    if (debit.responseCode !== "00") {
      return { ...base, status: "FAILED", responseCode: debit.responseCode };
    }
    if (debit.reversed) {
      return { ...base, status: "FAILED", responseCode: "REVERSED" };
    }
    const credit = this.creditOrReverse(rrn, req);
    return {
      ...base,
      status: credit.settled ? "SETTLED" : "FAILED",
      responseCode: credit.responseCode,
    };
  }
}

/**
 * SRP: Remembers the result of every IMPS/RTGS transfer by idempotency key, so a retry returns
 * the first outcome instead of touching the bank ledgers again.
 */
export class RailTransferLog {
  private readonly db: PostgresDatabaseSync;

  constructor(db: PostgresDatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rail_transfers (
        idempotency_key TEXT PRIMARY KEY,
        rail TEXT NOT NULL,
        reference_id TEXT NOT NULL,
        amount_paise BIGINT NOT NULL,
        status TEXT NOT NULL,
        response_code TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  public get(idempotencyKey: string): RailTransferResult | undefined {
    const row = this.db
      .prepare(
        `SELECT rail, reference_id, amount_paise, status, response_code
         FROM rail_transfers WHERE idempotency_key = ?`
      )
      .get(idempotencyKey) as
      | {
          rail: IndiaRailType;
          reference_id: string;
          amount_paise: number;
          status: RailTransferResult["status"];
          response_code: string;
        }
      | undefined;
    return row
      ? {
          rail: row.rail,
          referenceId: row.reference_id,
          amountPaise: Number(row.amount_paise),
          status: row.status,
          responseCode: row.response_code,
        }
      : undefined;
  }

  public put(idempotencyKey: string, result: RailTransferResult, nowIso: string): void {
    this.db
      .prepare(
        `INSERT INTO rail_transfers
           (idempotency_key, rail, reference_id, amount_paise, status, response_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (idempotency_key) DO NOTHING`
      )
      .run(
        idempotencyKey,
        result.rail,
        result.referenceId,
        result.amountPaise,
        result.status,
        result.responseCode,
        nowIso
      );
  }
}

/**
 * Template for immediate gross-settlement rails: validate, replay by idempotency key, settle.
 */
abstract class GrossRailHandler implements PaymentRailHandler {
  public abstract readonly rail: "IMPS" | "RTGS";
  private readonly executor: GrossSettlementExecutor;
  private readonly log: RailTransferLog;

  constructor(executor: GrossSettlementExecutor, log: RailTransferLog) {
    this.executor = executor;
    this.log = log;
  }

  protected abstract assertWithinRailLimits(amountPaise: number): void;

  public submit(req: RailTransferRequest): RailTransferResult {
    assertPositiveIntegerPaise(req.amountPaise);
    this.assertWithinRailLimits(req.amountPaise);
    const prior = this.log.get(req.idempotencyKey);
    if (prior) {
      if (prior.rail !== this.rail || prior.amountPaise !== req.amountPaise) {
        throw Object.assign(
          new Error("This idempotency key was already used for a different transfer"),
          { statusCode: 409 }
        );
      }
      return prior;
    }
    const result = this.executor.execute(this.rail, `${this.rail}-${req.idempotencyKey}`, req);
    this.log.put(req.idempotencyKey, result, (req.now ?? new Date()).toISOString());
    return result;
  }
}

/**
 * SRP + OCP: IMPS 24x7 P2A handler (RBI ceiling <= ₹5,00,000).
 */
export class ImpsRailHandler extends GrossRailHandler {
  public readonly rail = "IMPS" as const;

  protected assertWithinRailLimits(amountPaise: number): void {
    if (amountPaise > IMPS_MAX_AMOUNT_PAISE) {
      throw Object.assign(
        new Error(
          `IMPS allows up to ${formatRupees(IMPS_MAX_AMOUNT_PAISE)} per transfer. Use RTGS or NEFT for more (IMPS_ABOVE_MAX_AMOUNT)`
        ),
        { statusCode: 400 }
      );
    }
  }
}

/**
 * SRP + OCP: RTGS high-value gross settlement handler (RBI floor >= ₹2,00,000).
 */
export class RtgsRailHandler extends GrossRailHandler {
  public readonly rail = "RTGS" as const;

  protected assertWithinRailLimits(amountPaise: number): void {
    if (amountPaise < RTGS_MIN_AMOUNT_PAISE) {
      throw Object.assign(
        new Error(
          `RTGS is for ${formatRupees(RTGS_MIN_AMOUNT_PAISE)} or more. Use IMPS or NEFT for smaller amounts (RTGS_BELOW_MIN_AMOUNT)`
        ),
        { statusCode: 400 }
      );
    }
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
    const log = new RailTransferLog(this.db);
    this.neftHandler = new NeftBatchRailHandler(this.db, this.directory, executor);
    this.registerRailHandler(new ImpsRailHandler(executor, log));
    this.registerRailHandler(new RtgsRailHandler(executor, log));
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
