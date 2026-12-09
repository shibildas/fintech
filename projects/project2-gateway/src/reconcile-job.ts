import type { PaymentGatewayEngine } from "./gateway-engine.ts";

/** Default sweep interval for payments left with an unknown acquirer outcome. */
export const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;

/** Longest wait between status checks of one still-unreachable payment. */
export const MAX_RECONCILE_BACKOFF_MS = 15 * 60_000;

/**
 * Wait before re-checking a payment whose acquirer was still unreachable `failures` times in a
 * row: exponential from `baseMs` (doubling), capped at `capMs`, with equal jitter (50-100% of
 * the delay) so payments pending on the same outage don't all retry in lockstep.
 */
export function reconcileBackoffMs(
  failures: number,
  baseMs: number,
  capMs = MAX_RECONCILE_BACKOFF_MS,
  random: () => number = Math.random
): number {
  const exp = Math.min(Math.max(capMs, baseMs), baseMs * 2 ** Math.max(0, failures));
  return Math.floor(exp * (0.5 + random() * 0.5));
}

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
  private readonly random: () => number;
  /** Payments whose acquirer stayed unreachable: consecutive misses and when to look again. */
  private readonly backoff = new Map<string, { failures: number; nextAtMs: number }>();
  private inFlight: Promise<ReconcileSweepResult | null> | null = null;

  constructor(params: {
    gateway: PaymentGatewayEngine;
    intervalMs?: number;
    log?: (event: Record<string, unknown>) => void;
    random?: () => number;
  }) {
    this.gateway = params.gateway;
    this.intervalMs = params.intervalMs ?? reconcileIntervalFromEnv();
    this.random = params.random ?? Math.random;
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

  /**
   * Runs a sweep now, or joins the one already in flight (for the ops endpoint). Ignores
   * backoff so an operator always gets a fresh check of every pending payment.
   */
  public sweepNow(now = new Date()): Promise<ReconcileSweepResult | null> {
    return this.inFlight ?? this.runOnce(now, { force: true });
  }

  /**
   * Runs one sweep. Returns `null` without sweeping if a previous sweep is still in flight.
   * Payments still unreachable are re-checked with exponential backoff and jitter. Errors are logged, never thrown, so a bad tick can't crash the server.
   */
  public runOnce(
    now = new Date(),
    opts?: { force?: boolean }
  ): Promise<ReconcileSweepResult | null> {
    if (this.inFlight) return Promise.resolve(null);
    const run = (async (): Promise<ReconcileSweepResult | null> => {
      try {
        const result = await this.gateway.reconcilePendingPayments(now, {
          skip: (id) => !opts?.force && (this.backoff.get(id)?.nextAtMs ?? 0) > now.getTime(),
          onChecked: (id, settled) => {
            if (settled) {
              this.backoff.delete(id);
              return;
            }
            const failures = (this.backoff.get(id)?.failures ?? 0) + 1;
            const delay = reconcileBackoffMs(
              failures,
              Math.max(this.intervalMs, 1),
              MAX_RECONCILE_BACKOFF_MS,
              this.random
            );
            this.backoff.set(id, { failures, nextAtMs: now.getTime() + delay });
          },
        });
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
