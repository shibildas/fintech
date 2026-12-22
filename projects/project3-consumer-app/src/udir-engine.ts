import crypto from "node:crypto";
import {
  AuditLogger,
  assertValidTransition,
  openDatabase,
  type PostgresDatabaseSync,
} from "@fintech/core";

/**
 * NPCI UDIR (Unified Dispute & Issue Resolution) Engine — Issue #64
 *
 * Implements standardized NPCI UPI dispute reason codes, representment & pre-arbitration
 * state transitions, and idempotent automated adjustment postings back to BankCore/Switch.
 */

export type UdirReasonCode = "U005" | "U010" | "T1" | "T2" | "B1";

export type UdirCaseState =
  "OPEN" | "UNDER_REVIEW" | "REPRESENTMENT" | "PRE_ARBITRATION" | "APPROVED_REFUND" | "REJECTED";

export interface UdirReasonSpec {
  code: UdirReasonCode;
  description: string;
  slaHours: number;
  autoAdjustmentEligible: boolean;
}

export const UDIR_REASON_SPECS: Record<UdirReasonCode, UdirReasonSpec> = {
  U005: {
    code: "U005",
    description: "Account debited but beneficiary not credited",
    slaHours: 24,
    autoAdjustmentEligible: true,
  },
  U010: {
    code: "U010",
    description: "Duplicate debit for the same transaction",
    slaHours: 24,
    autoAdjustmentEligible: true,
  },
  T1: {
    code: "T1",
    description: "Remitter bank debit response timeout",
    slaHours: 24,
    autoAdjustmentEligible: true,
  },
  T2: {
    code: "T2",
    description: "Beneficiary bank credit response timeout",
    slaHours: 24,
    autoAdjustmentEligible: true,
  },
  B1: {
    code: "B1",
    description: "Goods or services not delivered by merchant",
    slaHours: 120,
    autoAdjustmentEligible: false,
  },
};

export const UDIR_TRANSITIONS: Record<UdirCaseState, ReadonlyArray<UdirCaseState>> = {
  OPEN: ["UNDER_REVIEW", "APPROVED_REFUND"],
  UNDER_REVIEW: ["REPRESENTMENT", "APPROVED_REFUND", "REJECTED"],
  REPRESENTMENT: ["PRE_ARBITRATION", "APPROVED_REFUND", "REJECTED"],
  PRE_ARBITRATION: ["APPROVED_REFUND", "REJECTED"],
  APPROVED_REFUND: [],
  REJECTED: [],
};

export interface UdirCaseRecord {
  case_id: string;
  customer_id: string;
  switch_rrn: string;
  reason_code: UdirReasonCode;
  amount_paise: number;
  state: UdirCaseState;
  evidence_note: string | null;
  adjustment_ref: string | null;
  sla_deadline_at: string;
  created_at: string;
  updated_at: string;
}

export interface UdirAdjustmentRequest {
  caseId: string;
  switchRrn: string;
  customerId: string;
  reasonCode: UdirReasonCode;
  amountPaise: number;
  idempotencyKey: string;
}

/**
 * Posts the refund at the customer's bank. Must throw if the bank does not confirm the credit,
 * so a failed posting never marks the case as refunded.
 */
export type UdirAdjustmentExecutor = (req: UdirAdjustmentRequest) => { adjustmentRef: string };

/**
 * Looks up the original UPI payment a dispute refers to; `undefined` when no such payment exists.
 */
export type UdirOriginalPaymentLookup = (
  switchRrn: string
) => { amountPaise: number; payerVpa: string } | undefined;

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

export class UdirDisputeEngine {
  public readonly db: PostgresDatabaseSync;
  public readonly audit: AuditLogger;
  private readonly executeAdjustment?: UdirAdjustmentExecutor;
  private readonly lookupOriginalPayment?: UdirOriginalPaymentLookup;

  constructor(options?: {
    dbPath?: string;
    executeAdjustment?: UdirAdjustmentExecutor;
    lookupOriginalPayment?: UdirOriginalPaymentLookup;
  }) {
    this.db = openDatabase(options?.dbPath ?? ":memory:");
    this.audit = new AuditLogger(this.db);
    this.executeAdjustment = options?.executeAdjustment;
    this.lookupOriginalPayment = options?.lookupOriginalPayment;
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS udir_cases (
        case_id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        switch_rrn TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
        state TEXT NOT NULL,
        evidence_note TEXT,
        adjustment_ref TEXT,
        sla_deadline_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS udir_adjustments (
        case_id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE NOT NULL,
        adjustment_ref TEXT NOT NULL,
        amount_paise INTEGER NOT NULL,
        settled_at TEXT NOT NULL
      );
    `);
  }

  /**
   * Opens a new NPCI UDIR dispute case with reason-code-specific RBI TAT SLA.
   * When a payment lookup is configured, the RRN must exist and the disputed amount
   * cannot exceed the original payment; the payer becomes the case's customer.
   */
  public raiseCase(params: {
    customerId?: string;
    switchRrn: string;
    reasonCode: UdirReasonCode;
    amountPaise: number;
    evidenceNote?: string;
    now?: Date;
  }): UdirCaseRecord {
    const spec = UDIR_REASON_SPECS[params.reasonCode];
    if (!spec) {
      throw httpError(400, `Unsupported NPCI UDIR reason code "${String(params.reasonCode)}"`);
    }
    if (!Number.isInteger(params.amountPaise) || params.amountPaise <= 0) {
      throw httpError(400, "UDIR dispute amount must be a positive integer in paise");
    }
    let customerId = params.customerId;
    if (this.lookupOriginalPayment) {
      const original = this.lookupOriginalPayment(params.switchRrn);
      if (!original) {
        throw httpError(404, `No UPI payment found with reference ${params.switchRrn}`);
      }
      if (params.amountPaise > original.amountPaise) {
        throw httpError(
          400,
          `Disputed amount is more than the original payment of ₹${(original.amountPaise / 100).toFixed(2)}`
        );
      }
      customerId = original.payerVpa;
    }
    if (!customerId) {
      throw httpError(400, "customerId is required");
    }

    const now = params.now ?? new Date();
    const nowIso = now.toISOString();
    const deadlineIso = new Date(now.getTime() + spec.slaHours * 60 * 60 * 1000).toISOString();
    const caseId = `udir_${crypto.randomUUID().slice(0, 10)}`;

    this.db
      .prepare(
        `INSERT INTO udir_cases (
          case_id, customer_id, switch_rrn, reason_code, amount_paise,
          state, evidence_note, adjustment_ref, sla_deadline_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, NULL, ?, ?, ?)`
      )
      .run(
        caseId,
        customerId,
        params.switchRrn,
        params.reasonCode,
        params.amountPaise,
        params.evidenceNote ?? null,
        deadlineIso,
        nowIso,
        nowIso
      );

    this.audit.record({
      actorId: customerId,
      actorRole: "customer",
      action: "UDIR_CASE_RAISED",
      entityType: "UdirCase",
      entityId: caseId,
      newValue: {
        reason_code: params.reasonCode,
        switch_rrn: params.switchRrn,
        amount_paise: params.amountPaise,
      },
      requestId: `REQ-UDIR-${caseId}`,
      nowIso,
    });

    return this.getCase(caseId)!;
  }

  /**
   * Advances a UDIR case through representment / pre-arbitration / rejection states.
   */
  public transitionCase(params: {
    caseId: string;
    toState: Exclude<UdirCaseState, "APPROVED_REFUND">;
    actorId: string;
    evidenceNote?: string;
    now?: Date;
  }): UdirCaseRecord {
    const current = this.getCase(params.caseId);
    if (!current) {
      throw httpError(404, `UDIR case "${params.caseId}" not found`);
    }
    if ((params.toState as UdirCaseState) === "APPROVED_REFUND") {
      throw httpError(400, "Use approveAndSettleAdjustment to approve a refund");
    }
    assertValidTransition("UdirCase", UDIR_TRANSITIONS, current.state, params.toState);

    const nowIso = (params.now ?? new Date()).toISOString();
    this.db
      .prepare(
        `UPDATE udir_cases
         SET state = ?, evidence_note = COALESCE(?, evidence_note), updated_at = ?
         WHERE case_id = ?`
      )
      .run(params.toState, params.evidenceNote ?? null, nowIso, params.caseId);

    this.audit.record({
      actorId: params.actorId,
      actorRole: "operator",
      action: "UDIR_STATE_TRANSITION",
      entityType: "UdirCase",
      entityId: params.caseId,
      oldValue: { state: current.state },
      newValue: { state: params.toState, evidence_note: params.evidenceNote ?? null },
      requestId: `REQ-UDIR-${params.caseId}`,
      nowIso,
    });

    return this.getCase(params.caseId)!;
  }

  /**
   * Resolves a UDIR case as `APPROVED_REFUND` and executes a strictly idempotent
   * adjustment settlement posting (guaranteeing at-most-once customer credit).
   * Reason codes that are not eligible for a bank adjustment (B1) are refused, and a
   * failed bank posting leaves the case unchanged.
   */
  public approveAndSettleAdjustment(params: {
    caseId: string;
    actorId: string;
    resolutionNote?: string;
    now?: Date;
  }): { disputeCase: UdirCaseRecord; adjustmentRef: string; alreadySettled: boolean } {
    const current = this.getCase(params.caseId);
    if (!current) {
      throw httpError(404, `UDIR case "${params.caseId}" not found`);
    }

    const existingAdj = this.db
      .prepare(`SELECT adjustment_ref FROM udir_adjustments WHERE case_id = ?`)
      .get(params.caseId) as { adjustment_ref: string } | undefined;

    if (existingAdj && current.state === "APPROVED_REFUND") {
      return {
        disputeCase: current,
        adjustmentRef: existingAdj.adjustment_ref,
        alreadySettled: true,
      };
    }

    assertValidTransition("UdirCase", UDIR_TRANSITIONS, current.state, "APPROVED_REFUND");
    if (!UDIR_REASON_SPECS[current.reason_code].autoAdjustmentEligible) {
      throw httpError(
        409,
        `${current.reason_code} disputes are refunded by the merchant, not by a bank adjustment`
      );
    }

    const nowIso = (params.now ?? new Date()).toISOString();
    const idempotencyKey = `UDIR-ADJ-${current.case_id}`;
    const adjResult = this.executeAdjustment
      ? this.executeAdjustment({
          caseId: current.case_id,
          switchRrn: current.switch_rrn,
          customerId: current.customer_id,
          reasonCode: current.reason_code,
          amountPaise: current.amount_paise,
          idempotencyKey,
        })
      : { adjustmentRef: `ADJ-${crypto.randomUUID().slice(0, 8).toUpperCase()}` };

    this.db
      .prepare(
        `INSERT INTO udir_adjustments (case_id, idempotency_key, adjustment_ref, amount_paise, settled_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(current.case_id, idempotencyKey, adjResult.adjustmentRef, current.amount_paise, nowIso);

    this.db
      .prepare(
        `UPDATE udir_cases
         SET state = 'APPROVED_REFUND',
             adjustment_ref = ?,
             evidence_note = COALESCE(?, evidence_note),
             updated_at = ?
         WHERE case_id = ?`
      )
      .run(adjResult.adjustmentRef, params.resolutionNote ?? null, nowIso, current.case_id);

    this.audit.record({
      actorId: params.actorId,
      actorRole: "operator",
      action: "UDIR_ADJUSTMENT_SETTLED",
      entityType: "UdirCase",
      entityId: current.case_id,
      oldValue: { state: current.state },
      newValue: {
        state: "APPROVED_REFUND",
        adjustment_ref: adjResult.adjustmentRef,
        amount_paise: current.amount_paise,
      },
      requestId: idempotencyKey,
      nowIso,
    });

    return {
      disputeCase: this.getCase(current.case_id)!,
      adjustmentRef: adjResult.adjustmentRef,
      alreadySettled: false,
    };
  }

  public getCase(caseId: string): UdirCaseRecord | undefined {
    return this.db.prepare(`SELECT * FROM udir_cases WHERE case_id = ?`).get(caseId) as
      UdirCaseRecord | undefined;
  }
}
