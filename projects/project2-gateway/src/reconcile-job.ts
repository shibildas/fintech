import type { PaymentGatewayEngine } from "./gateway-engine.ts";

/** Default sweep interval for payments left with an unknown acquirer outcome. */
export const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;

export interface ReconcileSweepResult {
  checked: number;
  settled: number;
}

/**
 * Reads `GATEWAY_RECONCILE_INTERVAL_MS`: unset or invalid -> 60s, `0` (or negative) disables.
 */
export function reconcileIntervalFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.GATEWAY_RECONCILE_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_RECONCILE_INTERVAL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_RECONCILE_INTERVAL_MS;
  return n <= 0 ? 0 : Math.floor(n);
}

/**
 * Periodically sweeps card payments left `ATTEMPTED` with an unknown outcome (acquirer timeout /
 * HTTP 500 whose status check was unreachable) through `reconcilePendingPayments`, so they settle
 * without the customer reopening the checkout. A tick is skipped while the previous sweep is still
 * running, and the timer is unref'd so it never keeps the process alive.
 */
export class PendingPaymentReconcileJob {
  private readonly gateway: PaymentGatewayEngine;
  public readonly intervalMs: number;
  private readonly log: (event: Record<string, unknown>) => void;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<ReconcileSweepResult | null> | null = null;

  constructor(params: {
    gateway: PaymentGatewayEngine;
    intervalMs?: number;
    log?: (event: Record<string, unknown>) => void;
  }) {
    this.gateway = params.gateway;
    this.intervalMs = params.intervalMs ?? reconcileIntervalFromEnv();
    this.log =
      params.log ??
      ((event) => {
        this.gateway.structuredLogs.push(event);
        console.log(JSON.stringify(event));
      });
  }

  public get isRunning(): boolean {
    return this.timer !== null;
  }

  public get isSweeping(): boolean {
    return this.inFlight !== null;
  }

  /** Starts the interval; a no-op when disabled (interval 0) or already started. */
  public start(): void {
    if (this.timer || this.intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.runOnce();
    }, this.intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs a sweep now, or joins the one already in flight (for the ops endpoint). */
  public sweepNow(now = new Date()): Promise<ReconcileSweepResult | null> {
    return this.inFlight ?? this.runOnce(now);
  }

  /**
   * Runs one sweep. Returns `null` without sweeping if a previous sweep is still in flight.
   * Errors are logged, never thrown, so a bad tick can't crash the server.
   */
  public runOnce(now = new Date()): Promise<ReconcileSweepResult | null> {
    if (this.inFlight) return Promise.resolve(null);
    const run = (async (): Promise<ReconcileSweepResult | null> => {
      try {
        const result = await this.gateway.reconcilePendingPayments(now);
        if (result.checked > 0) {
          this.log({
            timestamp: new Date().toISOString(),
            event: "PENDING_PAYMENTS_RECONCILE_SWEEP",
            data: { checked: result.checked, settled: result.settled },
          });
        }
        return result;
      } catch (err) {
        this.log({
          timestamp: new Date().toISOString(),
          event: "PENDING_PAYMENTS_RECONCILE_ERROR",
          data: { error: err instanceof Error ? err.message : String(err) },
        });
        return null;
      } finally {
        this.inFlight = null;
      }
    })();
    this.inFlight = run;
    return run;
  }
}
