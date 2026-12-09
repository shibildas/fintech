import crypto from "node:crypto";

/**
 * Project 2 — Acquirer Simulators (3 instances, same code, different behaviour, Pages 12, 14, 15, 17)
 *
 * Responsibilities:
 * - Simulates card, net-banking, and wallet authorization, capture, and refund (`POST /authorize`,
 *   `POST /capture`, `POST /refund`, `GET /otp/{id}`).
 * - Distinguishes clearly between:
 *   1. Technical Failures (`ACQUIRER_DOWN`, `TIMEOUT`, `HTTP_500`) -> Gateway retries ONCE on next acquirer (Req 12)
 *   2. Business Declines (`INSUFFICIENT_FUNDS`, `WRONG_OTP`, `DO_NOT_HONOUR`) -> Gateway NEVER retries (Req 12)
 * - Supports failing refunds on command so the `FAILED` refund path is demonstrable (Req 23).
 */

export type PaymentMethod = "CARD" | "UPI" | "NETBANKING" | "WALLET";

export type AcquirerResponseCategory = "SUCCESS" | "TECHNICAL_FAILURE" | "BUSINESS_DECLINE";

export type AcquirerResponseCode =
  | "00_APPROVED"
  | "51_INSUFFICIENT_FUNDS"
  | "55_WRONG_OTP"
  | "05_DO_NOT_HONOUR"
  | "91_ACQUIRER_DOWN"
  | "68_TIMEOUT"
  | "96_TECHNICAL_500";

export interface AcquirerChaosConfig {
  latencyMs: number;
  technicalFailureRatePercent: number;
  forceDown: boolean;
  forceRefundFail: boolean;
  authorizeThenTimeout?: boolean;
  forceTimeoutWithoutAuth?: boolean;
  statusCheckDown?: boolean; // status / void calls fail while authorize still runs
}

export interface AcquirerAuthRecord {
  idempotency_key: string;
  acquirer_reference: string;
  amount_paise: number;
  state: "AUTHORIZED" | "CAPTURED" | "VOIDED";
}

export interface AcquirerConfig {
  acquirerId: string; // e.g., "ACQ_ALPHA", "ACQ_BETA", "ACQ_GAMMA"
  name: string;
  supportedMethods: PaymentMethod[];
  baseLatencyMs: number;
  expectedOtp?: string; // Default "123456" for simulated 3DS OTP page
}

export interface AcquirerAuthorizeResult {
  acquirer_id: string;
  acquirer_reference: string;
  category: AcquirerResponseCategory;
  response_code: AcquirerResponseCode;
  latency_ms: number;
}

export class AcquirerSimulator {
  public readonly config: AcquirerConfig;
  private chaos: AcquirerChaosConfig;
  private readonly expectedOtp: string;
  private readonly authorizations = new Map<string, AcquirerAuthRecord>();

  constructor(config: AcquirerConfig) {
    this.config = config;
    this.expectedOtp = config.expectedOtp ?? "123456";
    this.chaos = {
      latencyMs: config.baseLatencyMs,
      technicalFailureRatePercent: 0,
      forceDown: false,
      forceRefundFail: false,
      authorizeThenTimeout: false,
      forceTimeoutWithoutAuth: false,
      statusCheckDown: false,
    };
  }

  /**
   * Returns all currently active (non-voided) holds on this acquirer (for double-hold verification).
   */
  public listActiveHolds(): AcquirerAuthRecord[] {
    return [...this.authorizations.values()].filter((r) => r.state !== "VOIDED");
  }

  /**
   * Status-check endpoint (`GET /authorize/status/{idempotencyKey}`):
   * Lets the gateway verify whether a timed-out authorization actually placed a hold.
   */
  public getAuthorizationStatus(idempotencyKey: string): {
    reachable: boolean;
    found: boolean;
    record?: AcquirerAuthRecord;
  } {
    if (this.chaos.forceDown || this.chaos.statusCheckDown) {
      return { reachable: false, found: false };
    }
    const rec = this.authorizations.get(idempotencyKey);
    return { reachable: true, found: Boolean(rec), record: rec };
  }

  /**
   * Void / cancel endpoint (`POST /authorize/void/{idempotencyKey}`):
   * Releases an authorized hold idempotently before the gateway fails over to another acquirer.
   */
  public voidAuthorization(idempotencyKey: string): {
    voided: boolean;
    acquirer_reference?: string;
    reason?: string;
  } {
    if (this.chaos.forceDown || this.chaos.statusCheckDown) {
      return { voided: false, reason: "ACQUIRER_UNREACHABLE_FOR_VOID" };
    }
    const rec = this.authorizations.get(idempotencyKey);
    if (!rec) {
      return { voided: true, reason: "NO_HOLD_PRESENT" };
    }
    rec.state = "VOIDED";
    return { voided: true, acquirer_reference: rec.acquirer_reference };
  }

  public setChaos(update: Partial<AcquirerChaosConfig>): AcquirerChaosConfig {
    this.chaos = { ...this.chaos, ...update };
    return { ...this.chaos };
  }

  public getChaos(): AcquirerChaosConfig {
    return { ...this.chaos };
  }

  /**
   * Interface: `GET /otp/{id}` (Simulated 3-D Secure OTP Challenge Page)
   */
  public renderOtpChallengePage(paymentAttemptId: string, amountPaise: number): string {
    return `<!DOCTYPE html>
<html>
<head><title>3-D Secure OTP Challenge (${this.config.name})</title></head>
<body>
  <h2>${this.config.name} — 3D Secure Verification</h2>
  <p>Attempt: <code>${paymentAttemptId}</code> | Amount: <strong>${amountPaise} paise</strong></p>
  <p>Enter Demo OTP (<code>${this.expectedOtp}</code> to approve, <code>000000</code> for wrong OTP):</p>
</body>
</html>`;
  }

  /**
   * Interface: `POST /authorize`
   * Evaluates technical availability first, then business rules (OTP, insufficient funds trigger).
   */
  public async authorize(params: {
    method: PaymentMethod;
    amountPaise: number;
    otp?: string;
    idempotencyKey?: string;
    simulateBusinessDecline?: "INSUFFICIENT_FUNDS" | "DO_NOT_HONOUR";
  }): Promise<AcquirerAuthorizeResult> {
    const startMs = performance.now();
    if (this.chaos.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.chaos.latencyMs));
    }
    const measuredLatency = Math.max(this.chaos.latencyMs, Math.round(performance.now() - startMs));

    const idemKey = params.idempotencyKey ?? `auto_${crypto.randomUUID().slice(0, 12)}`;
    const existing = this.authorizations.get(idemKey);
    if (existing && existing.state === "AUTHORIZED") {
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: existing.acquirer_reference,
        category: "SUCCESS",
        response_code: "00_APPROVED",
        latency_ms: measuredLatency,
      };
    }

    const acqRef = `${this.config.acquirerId}-${crypto.randomUUID().slice(0, 8)}`;

    // 1. Check Technical Failures first (eligible for failover retry on next acquirer)
    if (this.chaos.forceDown) {
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: acqRef,
        category: "TECHNICAL_FAILURE",
        response_code: "91_ACQUIRER_DOWN",
        latency_ms: measuredLatency,
      };
    }

    if (this.chaos.forceTimeoutWithoutAuth) {
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: acqRef,
        category: "TECHNICAL_FAILURE",
        response_code: "68_TIMEOUT",
        latency_ms: measuredLatency,
      };
    }

    if (this.chaos.authorizeThenTimeout) {
      // Simulates the worst-case timeout: acquirer places the hold, then socket drops before response.
      this.authorizations.set(idemKey, {
        idempotency_key: idemKey,
        acquirer_reference: acqRef,
        amount_paise: params.amountPaise,
        state: "AUTHORIZED",
      });
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: acqRef,
        category: "TECHNICAL_FAILURE",
        response_code: "68_TIMEOUT",
        latency_ms: measuredLatency,
      };
    }

    if (this.chaos.technicalFailureRatePercent > 0) {
      if (Math.random() * 100 < this.chaos.technicalFailureRatePercent) {
        return {
          acquirer_id: this.config.acquirerId,
          acquirer_reference: acqRef,
          category: "TECHNICAL_FAILURE",
          response_code: "96_TECHNICAL_500",
          latency_ms: measuredLatency,
        };
      }
    }

    // 2. Check Business Declines (NEVER retried on another acquirer — Req 12 & Acceptance Test 4)
    if (params.method === "CARD" && params.otp !== undefined && params.otp !== this.expectedOtp) {
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: acqRef,
        category: "BUSINESS_DECLINE",
        response_code: "55_WRONG_OTP",
        latency_ms: measuredLatency,
      };
    }

    if (params.simulateBusinessDecline === "INSUFFICIENT_FUNDS") {
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: acqRef,
        category: "BUSINESS_DECLINE",
        response_code: "51_INSUFFICIENT_FUNDS",
        latency_ms: measuredLatency,
      };
    }

    if (params.simulateBusinessDecline === "DO_NOT_HONOUR") {
      return {
        acquirer_id: this.config.acquirerId,
        acquirer_reference: acqRef,
        category: "BUSINESS_DECLINE",
        response_code: "05_DO_NOT_HONOUR",
        latency_ms: measuredLatency,
      };
    }

    this.authorizations.set(idemKey, {
      idempotency_key: idemKey,
      acquirer_reference: acqRef,
      amount_paise: params.amountPaise,
      state: "AUTHORIZED",
    });

    return {
      acquirer_id: this.config.acquirerId,
      acquirer_reference: acqRef,
      category: "SUCCESS",
      response_code: "00_APPROVED",
      latency_ms: measuredLatency,
    };
  }

  /**
   * Interface: `POST /capture`
   */
  public async capture(acquirerReference: string): Promise<{
    acquirer_reference: string;
    status: "CAPTURED" | "FAILED";
  }> {
    if (this.chaos.forceDown) {
      return { acquirer_reference: acquirerReference, status: "FAILED" };
    }
    for (const rec of this.authorizations.values()) {
      if (rec.acquirer_reference === acquirerReference && rec.state === "AUTHORIZED") {
        rec.state = "CAPTURED";
      }
    }
    return { acquirer_reference: acquirerReference, status: "CAPTURED" };
  }

  /**
   * Interface: `POST /refund`
   * Requirement 23: "The acquirer simulator must be able to fail a refund so the failed path is demonstrable."
   */
  public async refund(_params: { paymentAcquirerReference: string; amountPaise: number }): Promise<{
    refund_acquirer_reference: string;
    status: "PROCESSED" | "FAILED";
    reason?: string;
  }> {
    const refId = `RFD-${this.config.acquirerId}-${crypto.randomUUID().slice(0, 8)}`;
    if (this.chaos.forceRefundFail || this.chaos.forceDown) {
      return {
        refund_acquirer_reference: refId,
        status: "FAILED",
        reason: "Acquirer rejected refund (simulated failure)",
      };
    }
    return {
      refund_acquirer_reference: refId,
      status: "PROCESSED",
    };
  }
}
