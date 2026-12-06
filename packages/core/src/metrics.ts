/**
 * Shared Service Observability & Prometheus Metrics Collector (Common Rule 12)
 *
 * Tracks per-route request counts, 4xx/5xx error counts, success rates, and
 * latency percentiles (`p50`, `p95`, `p99`), and renders both JSON snapshots
 * and Prometheus 0.0.4 text exposition format with zero external dependencies.
 */

export interface RouteMetricsSummary {
  count: number;
  errors: number;
  success_rate_percent: number;
  p50_latency_ms: number;
  p95_latency_ms: number;
  p99_latency_ms: number;
}

export interface ServiceMetricsSnapshot {
  service: string;
  uptime_seconds: number;
  total_requests: number;
  total_errors: number;
  routes: Record<string, RouteMetricsSummary>;
}

interface RouteBucket {
  count: number;
  errors: number;
  latenciesMs: number[];
}

const MAX_LATENCY_SAMPLES = 2_000;
const PROM_HISTOGRAM_BUCKETS_MS = [1, 5, 10, 25, 50, 100, 250, 500, 1000];

/**
 * Computes a percentile (0..100) from an array of numeric latency samples.
 */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round((sorted[idx] ?? 0) * 100) / 100;
}

/**
 * Escapes Prometheus label values per the OpenMetrics / Prometheus text format spec.
 */
function escapePromLabel(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export class ServiceMetricsCollector {
  public readonly serviceName: string;
  private readonly startedAtMs: number;
  private readonly routes = new Map<string, RouteBucket>();

  constructor(serviceName: string) {
    this.serviceName = serviceName;
    this.startedAtMs = Date.now();
  }

  /**
   * Normalizes dynamic path segments (UUIDs, RRNs, IDs) into stable route labels
   * so Prometheus cardinality stays strictly bounded.
   */
  public static normalizeRoute(method: string, pathname: string): string {
    const cleanPath = pathname
      .replace(/\/[0-9a-f]{8,}\b/gi, "/:id")
      .replace(/\/[A-Z]{2,5}[-_][A-Za-z0-9_-]+/g, "/:id")
      .replace(/\/\d{6,}/g, "/:num");
    return `${method.toUpperCase()} ${cleanPath}`;
  }

  /**
   * Records a single HTTP request outcome and duration in milliseconds.
   */
  public record(method: string, pathname: string, statusCode: number, durationMs: number): void {
    const routeKey = ServiceMetricsCollector.normalizeRoute(method, pathname);
    let bucket = this.routes.get(routeKey);
    if (!bucket) {
      bucket = { count: 0, errors: 0, latenciesMs: [] };
      this.routes.set(routeKey, bucket);
    }
    bucket.count += 1;
    if (statusCode >= 400) {
      bucket.errors += 1;
    }
    bucket.latenciesMs.push(Math.max(0, durationMs));
    if (bucket.latenciesMs.length > MAX_LATENCY_SAMPLES) {
      bucket.latenciesMs.shift();
    }
  }

  /**
   * Returns a structured JSON snapshot of all collected service metrics.
   */
  public getSnapshot(): ServiceMetricsSnapshot {
    let totalRequests = 0;
    let totalErrors = 0;
    const routesOut: Record<string, RouteMetricsSummary> = {};

    for (const [route, bucket] of this.routes.entries()) {
      totalRequests += bucket.count;
      totalErrors += bucket.errors;
      const sorted = [...bucket.latenciesMs].sort((a, b) => a - b);
      const successRate =
        bucket.count === 0
          ? 100
          : Math.round(((bucket.count - bucket.errors) / bucket.count) * 10_000) / 100;

      routesOut[route] = {
        count: bucket.count,
        errors: bucket.errors,
        success_rate_percent: successRate,
        p50_latency_ms: percentile(sorted, 50),
        p95_latency_ms: percentile(sorted, 95),
        p99_latency_ms: percentile(sorted, 99),
      };
    }

    return {
      service: this.serviceName,
      uptime_seconds: Math.floor((Date.now() - this.startedAtMs) / 1000),
      total_requests: totalRequests,
      total_errors: totalErrors,
      routes: routesOut,
    };
  }

  /**
   * Renders Prometheus 0.0.4 text exposition format for `/metrics` scraping.
   */
  public toPrometheusText(): string {
    const svc = escapePromLabel(this.serviceName);
    const uptimeSec = Math.floor((Date.now() - this.startedAtMs) / 1000);
    const lines: string[] = [
      "# HELP fintech_service_up Whether the fintech service is healthy (1 = UP).",
      "# TYPE fintech_service_up gauge",
      `fintech_service_up{service="${svc}"} 1`,
      "# HELP fintech_service_uptime_seconds Process uptime in seconds.",
      "# TYPE fintech_service_uptime_seconds gauge",
      `fintech_service_uptime_seconds{service="${svc}"} ${uptimeSec}`,
      "# HELP fintech_http_requests_total Total HTTP requests handled per route.",
      "# TYPE fintech_http_requests_total counter",
      "# HELP fintech_http_errors_total Total HTTP 4xx/5xx error responses per route.",
      "# TYPE fintech_http_errors_total counter",
      "# HELP fintech_http_request_duration_ms HTTP request latency histogram in ms.",
      "# TYPE fintech_http_request_duration_ms histogram",
    ];

    for (const [route, bucket] of this.routes.entries()) {
      const rLabel = escapePromLabel(route);
      lines.push(`fintech_http_requests_total{service="${svc}",route="${rLabel}"} ${bucket.count}`);
      lines.push(`fintech_http_errors_total{service="${svc}",route="${rLabel}"} ${bucket.errors}`);

      let sumMs = 0;
      for (const v of bucket.latenciesMs) sumMs += v;
      for (const le of PROM_HISTOGRAM_BUCKETS_MS) {
        const c = bucket.latenciesMs.filter((v) => v <= le).length;
        lines.push(
          `fintech_http_request_duration_ms_bucket{service="${svc}",route="${rLabel}",le="${le}"} ${c}`
        );
      }
      lines.push(
        `fintech_http_request_duration_ms_bucket{service="${svc}",route="${rLabel}",le="+Inf"} ${bucket.latenciesMs.length}`
      );
      lines.push(
        `fintech_http_request_duration_ms_sum{service="${svc}",route="${rLabel}"} ${sumMs.toFixed(2)}`
      );
      lines.push(
        `fintech_http_request_duration_ms_count{service="${svc}",route="${rLabel}"} ${bucket.latenciesMs.length}`
      );
    }

    return `${lines.join("\n")}\n`;
  }
}

/**
 * Returns true if the caller requested Prometheus exposition text format via
 * `Accept: text/plain` or `?format=prometheus`.
 */
export function wantsPrometheusFormat(
  urlSearchParams: URLSearchParams,
  acceptHeader: string | undefined
): boolean {
  if (urlSearchParams.get("format") === "prometheus") return true;
  if (!acceptHeader) return false;
  return acceptHeader.includes("text/plain") || acceptHeader.includes("openmetrics");
}
