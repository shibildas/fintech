import http from "node:http";
import { writeHtmlResponse, writeJsonResponse } from "./http-ui-helpers.ts";
import { ServiceMetricsCollector, wantsPrometheusFormat } from "./metrics.ts";
import { PORTAL_MICRO_APPS, renderPortalShellHtml, type PortalAppId } from "./portal-ui.ts";

/**
 * Shared Single-Origin Microfrontend Portal Router & Reverse Proxy.
 *
 * Used by both `scripts/cloud-server.ts` (Render / HF Spaces) and
 * `scripts/orchestrate.ts` (local :3000 parity host) so framing headers,
 * cookie isolation, and health probing behave identically everywhere.
 */

export type PortalUpstreamPorts = Record<PortalAppId, number>;

export interface ServiceHealthEntry {
  id: PortalAppId;
  status: "UP" | "DOWN";
  latencyMs: number;
}

/**
 * Filters a raw Cookie header so an upstream service only receives its own
 * `fintech_sess_p{n}` session cookie, stripping sibling microfrontend cookies.
 */
export function filterServiceCookieHeader(
  cookieHeader: string | string[] | undefined,
  serviceId: PortalAppId
): string | undefined {
  if (!cookieHeader) return undefined;
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join("; ") : cookieHeader;
  const ownCookie = `fintech_sess_${serviceId}`;
  const kept: string[] = [];

  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const name = trimmed.slice(0, eq).trim();
    if (/^fintech_sess_p[1-4]$/.test(name) && name !== ownCookie) {
      continue;
    }
    kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join("; ") : undefined;
}

/**
 * Detects raw or percent-encoded path traversal segments (`..`) or backslashes.
 */
export function hasPathTraversal(targetPath: string): boolean {
  const pathOnly = targetPath.split("?")[0] ?? targetPath;
  if (pathOnly.includes("\\")) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return true;
  }
  const segments = decoded.split("/");
  return segments.some((seg) => seg === "..");
}

/**
 * Probes an upstream microservice's local `/health` endpoint with a strict timeout.
 */
export function probeServiceHealth(
  id: PortalAppId,
  port: number,
  timeoutMs = 1_500
): Promise<ServiceHealthEntry> {
  const started = Date.now();
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/health",
        method: "GET",
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        const ok = (res.statusCode ?? 500) >= 200 && (res.statusCode ?? 500) < 300;
        resolve({
          id,
          status: ok ? "UP" : "DOWN",
          latencyMs: Date.now() - started,
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ id, status: "DOWN", latencyMs: Date.now() - started });
    });
    req.on("error", () => {
      resolve({ id, status: "DOWN", latencyMs: Date.now() - started });
    });
    req.end();
  });
}

function proxyToUpstream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  serviceId: PortalAppId,
  targetPort: number,
  targetPath: string
): void {
  const headers: http.OutgoingHttpHeaders = {
    ...req.headers,
    host: `127.0.0.1:${targetPort}`,
  };
  const filteredCookie = filterServiceCookieHeader(req.headers.cookie, serviceId);
  if (filteredCookie) {
    headers.cookie = filteredCookie;
  } else {
    delete headers.cookie;
  }

  const upstream = http.request(
    {
      hostname: "127.0.0.1",
      port: targetPort,
      method: req.method,
      path: targetPath,
      headers,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    }
  );
  upstream.on("error", () => {
    if (!res.headersSent) {
      writeJsonResponse(res, 502, { error: "Upstream service unavailable" }, req.headers.origin);
    }
  });
  req.pipe(upstream);
}

/**
 * Creates the single-origin HTTP server hosting the Common MFE Portal at `/`,
 * health/status APIs, and isolated reverse-proxy mounts for `/p1/*`..`/p4/*`.
 */
export function createPortalRouterServer(params: {
  ports: PortalUpstreamPorts;
  mode: "cloud-single-port" | "local-portal";
  environmentLabel?: string;
}): http.Server {
  const metrics = new ServiceMetricsCollector("portal-router");
  return http.createServer((req, res) => {
    const startMs = performance.now();
    const rawUrl = req.url ?? "/";
    const origin = req.headers.origin;
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    const pathname = parsed.pathname;
    res.once("finish", () => {
      metrics.record(req.method ?? "GET", pathname, res.statusCode, performance.now() - startMs);
    });

    if (pathname === "/metrics") {
      if (wantsPrometheusFormat(parsed.searchParams, req.headers.accept)) {
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
        res.end(metrics.toPrometheusText());
      } else {
        writeJsonResponse(res, 200, metrics.getSnapshot(), origin);
      }
      return;
    }

    if (pathname === "/" || pathname === "") {
      const html = renderPortalShellHtml({
        initialApp: parsed.searchParams.get("app"),
        environmentLabel:
          params.environmentLabel ??
          (params.mode === "cloud-single-port" ? "Render Cloud MFE Host" : "Local Portal Host"),
      });
      writeHtmlResponse(res, 200, html, origin);
      return;
    }

    if (pathname === "/health") {
      writeJsonResponse(
        res,
        200,
        {
          status: "UP",
          mode: params.mode,
          routes: ["/", "/p1/", "/p2/", "/p3/", "/p4/"],
        },
        origin
      );
      return;
    }

    if (pathname === "/api/portal/status") {
      void Promise.all(
        PORTAL_MICRO_APPS.map((app) => probeServiceHealth(app.id, params.ports[app.id]))
      ).then((services) => {
        const allUp = services.every((s) => s.status === "UP");
        writeJsonResponse(
          res,
          200,
          {
            status: allUp ? "UP" : "DEGRADED",
            services,
          },
          origin
        );
      });
      return;
    }

    const match = rawUrl.match(/^\/(p[1-4])(\/.*|\?.*)?$/);
    if (!match) {
      writeJsonResponse(
        res,
        404,
        { error: "Not Found. Visit /, /p1/, /p2/, /p3/, or /p4/." },
        origin
      );
      return;
    }

    const service = match[1] as PortalAppId;
    const rest = match[2] ?? "";
    if (rest === "" || rest.startsWith("?")) {
      res.writeHead(302, { location: `/${service}/${rest}` });
      res.end();
      return;
    }

    if (hasPathTraversal(rest)) {
      writeJsonResponse(res, 400, { error: "Invalid request path" }, origin);
      return;
    }

    proxyToUpstream(req, res, service, params.ports[service], rest);
  });
}
