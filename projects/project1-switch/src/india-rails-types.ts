import type { DoubleEntryLedger } from "@fintech/core";

/**
 * SOLID Contracts (ISP + DIP + OCP) for India Bank-to-Bank Payment Rails (IMPS, NEFT, RTGS)
 */

export const IMPS_MAX_AMOUNT_PAISE = 50_000_000; // ₹5,00,000.00
export const RTGS_MIN_AMOUNT_PAISE = 20_000_000; // ₹2,00,000.00

/**
 * Throws an HTTP 400 error unless the amount is a positive whole number of paise.
 */
export function assertPositiveIntegerPaise(amountPaise: number): void {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw Object.assign(new Error("Transfer amount must be a positive integer in paise"), {
      statusCode: 400,
    });
  }
}

/**
 * Formats paise as Indian rupees for error messages, e.g. `₹5,00,000`.
 */
export function formatRupees(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN")}`;
}

export type IndiaRailType = "IMPS" | "NEFT" | "RTGS";

/**
 * Minimal Bank port (DIP/ISP): decouples rail handlers from concrete `BankCoreSimulator`.
 */
export interface BankSettlementPort {
  readonly config: { readonly branchPrefix: string };
  readonly ledger: Pick<
    DoubleEntryLedger,
    | "debitCustomerAccountByRrn"
    | "creditCustomerAccountByRrn"
    | "reverseDebitByRrn"
    | "hasReversalForRrn"
  >;
}

/**
 * Read-only IFSC bank resolution contract (ISP).
 */
export interface IfscBankResolver {
  resolveByIfsc(ifsc: string): BankSettlementPort;
}

export interface RailTransferRequest {
  idempotencyKey: string;
  fromIfsc: string;
  fromAccountNumber: string;
  fromPin: string;
  toIfsc: string;
  toAccountNumber: string;
  amountPaise: number;
  now?: Date;
}

export interface RailTransferResult {
  rail: IndiaRailType;
  referenceId: string;
  status: "SETTLED" | "QUEUED" | "FAILED";
  responseCode: string;
  batchId?: string;
  amountPaise: number;
}

export interface NeftBatchSummary {
  batchId: string;
  settledCount: number;
  failedCount: number;
  totalSettledPaise: number;
  alreadyProcessed: boolean;
}

/**
 * Open/Closed strategy interface for pluggable payment rails (OCP + LSP).
 */
export interface PaymentRailHandler {
  readonly rail: IndiaRailType;
  submit(req: RailTransferRequest): RailTransferResult;
}
