import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/pg-sync/database.ts";
import {
  ServiceMetricsCollector,
  wantsPrometheusFormat,
  issueAccessToken,
  verifyAccessToken,
  extractBearerToken,
  UiAuthStore,
} from "../src/index.ts";

describe("Slice 1 — Prometheus Observability & Native HS256 JWT Bearer Auth", () => {
  it("records per-route latencies, normalizes dynamic IDs, and renders valid Prometheus 0.0.4 exposition text", () => {
    const collector = new ServiceMetricsCollector("project2-gateway");
    collector.record("POST", "/api/orders/ORD-123456", 201, 4.2);
    collector.record("POST", "/api/orders/ORD-999999", 201, 12.8);
    collector.record("POST", "/api/orders/ORD-111111", 409, 2.1);

    const snap = collector.getSnapshot();
    assert.equal(snap.service, "project2-gateway");
    assert.equal(snap.total_requests, 3);
    assert.equal(snap.total_errors, 1);
    const route = snap.routes["POST /api/orders/:id"];
    assert.ok(route);
    assert.equal(route.count, 3);
    assert.equal(route.errors, 1);
    assert.equal(route.p95_latency_ms, 12.8);

    const prom = collector.toPrometheusText();
    assert.match(prom, /fintech_service_up\{service="project2-gateway"\} 1/);
    assert.match(
      prom,
      /fintech_http_requests_total\{service="project2-gateway",route="POST \/api\/orders\/:id"\} 3/
    );
    assert.match(prom, /fintech_http_request_duration_ms_bucket\{.*le="25"\} 3/);
    assert.equal(wantsPrometheusFormat(new URLSearchParams("format=prometheus"), undefined), true);
    assert.equal(wantsPrometheusFormat(new URLSearchParams(), "text/plain; version=0.0.4"), true);
    assert.equal(wantsPrometheusFormat(new URLSearchParams(), "application/json"), false);
  });

  it("issues scoped HS256 JWTs, rejects tampered/expired/cross-service tokens, and integrates with UiAuthStore", () => {
    const nowMs = Date.parse("2026-12-06T12:00:00Z");
    const issued = issueAccessToken({
      username: "acme.admin",
      role: "admin",
      displayName: "Acme Admin",
      serviceId: "p2",
      ttlSeconds: 300,
      nowMs,
    });
    assert.equal(issued.token_type, "Bearer");
    assert.equal(issued.scope, "p2:admin");

    const ok = verifyAccessToken({
      token: issued.access_token,
      expectedServiceId: "p2",
      nowMs: nowMs + 10_000,
    });
    assert.ok(ok);
    assert.equal(ok.sub, "acme.admin");
    assert.equal(ok.role, "admin");

    // Cross-service scope must be rejected
    assert.equal(
      verifyAccessToken({
        token: issued.access_token,
        expectedServiceId: "p3",
        nowMs: nowMs + 10_000,
      }),
      null
    );

    // Expired token must be rejected
    assert.equal(
      verifyAccessToken({
        token: issued.access_token,
        expectedServiceId: "p2",
        nowMs: nowMs + 301_000,
      }),
      null
    );

    // Tampered signature must be rejected
    const tampered = `${issued.access_token.slice(0, -4)}AAAA`;
    assert.equal(verifyAccessToken({ token: tampered, expectedServiceId: "p2", nowMs }), null);

    // End-to-end UiAuthStore Bearer auth integration
    const db = openDatabase(":memory:");
    const store = new UiAuthStore({
      db,
      cookieName: "fintech_sess_p2",
      seedUsers: [
        {
          username: "acme.admin",
          password: "GateAdmin#2026",
          role: "admin",
          displayName: "Acme Admin",
        },
      ],
    });
    const login = store.issueJwtLogin("acme.admin", "GateAdmin#2026");
    assert.ok(login);
    assert.equal(
      extractBearerToken({ authorization: `Bearer ${login.token.access_token}` }),
      login.token.access_token
    );
    const session = store.getSessionFromHeaders({
      authorization: `Bearer ${login.token.access_token}`,
    });
    assert.deepEqual(session, {
      username: "acme.admin",
      role: "admin",
      displayName: "Acme Admin",
    });
  });
});
