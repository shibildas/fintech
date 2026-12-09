import type { AcquirerSimulator } from "./acquirer-simulator.ts";

/**
 * Unknown-outcome handling for card / net-banking / wallet authorizations.
 *
 * A timeout or HTTP 500 from an acquirer does not mean "nothing happened": the issuer may have
 * approved and only the response was lost. Before the gateway fails over to another acquirer
 * (which has never seen this attempt's idempotency key), it asks the original acquirer what
 * actually happened:
 * - APPROVED     → use that authorization; the payment succeeded, no failover, no second hold.
 * - NOT_CHARGED  → safe to fail over.
 * - UNREACHABLE  → outcome still unknown; the payment stays pending (ATTEMPTED) and is settled
 *                  later by reconciliation. It is never reported to the customer as failed.
 */

export const AMBIGUOUS_TECHNICAL_CODES: ReadonlySet<string> = new Set([
  "68_TIMEOUT",
  "96_TECHNICAL_500",
]);

export type ResolvedOutcome =
  | { kind: "APPROVED"; acquirerReference: string }
  | { kind: "NOT_CHARGED" }
  | { kind: "UNREACHABLE" };

/**
 * Deterministic per-attempt idempotency key sent to the acquirer, so a status check or a
 * retry at the same acquirer refers to exactly this attempt.
 */
export function attemptIdempotencyKey(paymentId: string, attemptNumber: number): string {
  return `${paymentId}:att:${attemptNumber}`;
}

/**
 * True when a response leaves the authorization outcome unknown and must be checked.
 */
export function isAmbiguousOutcome(category: string, responseCode: string): boolean {
  return category === "TECHNICAL_FAILURE" && AMBIGUOUS_TECHNICAL_CODES.has(responseCode);
}

/**
 * Asks the acquirer whether the attempt with `idempotencyKey` placed a hold.
 */
export function resolveUnknownOutcome(
  acquirer: AcquirerSimulator,
  idempotencyKey: string
): ResolvedOutcome {
  const status = acquirer.getAuthorizationStatus(idempotencyKey);
  if (!status.reachable) return { kind: "UNREACHABLE" };
  const record = status.record;
  if (status.found && record && record.state !== "VOIDED") {
    return { kind: "APPROVED", acquirerReference: record.acquirer_reference };
  }
  return { kind: "NOT_CHARGED" };
}
