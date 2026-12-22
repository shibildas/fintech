import http from "node:http";
import {
  buildCorsHeaders,
  mapErrorToHttpStatus,
  readRawAndJsonBody,
  writeJsonResponse,
  writeHtmlResponse,
  ServiceMetricsCollector,
  wantsPrometheusFormat,
  validateCardPanLuhn,
  validatePositivePaise,
  validateVpa,
  validatePinOrOtp,
} from "@fintech/core";
import type { AcquirerSimulator } from "./acquirer-simulator.ts";
import { runPciGrepTest } from "./pci-grep.ts";
import { renderGatewayUiHtml } from "./gateway-ui.ts";
import { renderHostedCheckoutHtml, renderDemoMerchantStoreHtml } from "./checkout-and-store-ui.ts";
import type { GatewayHttpServerContext } from "./gateway-context.ts";
import { handleStorefrontRoute } from "./storefront-routes.ts";
import { PendingPaymentReconcileJob } from "./reconcile-job.ts";

export {
  createPersistentGatewayContext,
  type GatewayHttpServerContext,
} from "./gateway-context.ts";

/**
 * Surfaces `outcomeUnknown` / `pendingPaymentId` from a "still being confirmed" error so a
 * checkout can show the pending state instead of inviting another payment.
 */
export function pendingPaymentFields(err: unknown): {
  outcomeUnknown?: true;
  pendingPaymentId?: string;
} {
  const e = err as { outcomeUnknown?: unknown; pendingPaymentId?: unknown } | null;
  if (!e || e.outcomeUnknown !== true || typeof e.pendingPaymentId !== "string") return {};
  return { outcomeUnknown: true, pendingPaymentId: e.pendingPaymentId };
}

/**
 * Slices 02 & 03 — Project 2 Live HTTP Server (:3002)
 */
export class GatewayHttpServer {
  public readonly ctx: GatewayHttpServerContext;
  public readonly metrics = new ServiceMetricsCollector("project2-gateway");
  /** Sweeps unknown-outcome card payments; runs while a server from this instance listens. */
  public readonly reconcileJob: PendingPaymentReconcileJob;

  constructor(ctx: GatewayHttpServerContext, options?: { reconcileIntervalMs?: number }) {
    this.ctx = ctx;
    this.reconcileJob = new PendingPaymentReconcileJob({
      gateway: ctx.gateway,
      intervalMs: options?.reconcileIntervalMs,
    });
  }

  private authenticate(req: http.IncomingMessage, rawBody: string) {
    const session = this.ctx.uiAuth.getSessionFromHeaders(req.headers);
    if (session) {
      return {
        merchant: { id: this.ctx.seededMerchantId },
        mode: "LIVE" as const,
        uiRole: session.role,
      };
    }
    const keyId = String(req.headers["x-key-id"] ?? "").trim();
    const timestampIso = String(req.headers["x-timestamp"] ?? "").trim();
    const signature = String(req.headers["x-signature"] ?? "").trim();
    if (!keyId || !timestampIso || !signature) {
      throw Object.assign(
        new Error(
          "Unauthorized (HTTP 401): Missing session cookie or HMAC X-Key-Id/X-Timestamp/X-Signature"
        ),
        { statusCode: 401 }
      );
    }
    const res = this.ctx.gateway.authenticateMerchantRequest({
      keyId,
      rawBody,
      timestampIso,
      signature,
    });
    return { ...res, uiRole: "admin" as const };
  }

  private assertOwnership(table: "orders" | "payments", id: string, merchantId: string): void {
    const row = this.ctx.gateway.gatewayDb
      .prepare(`SELECT merchant_id FROM ${table} WHERE id = ?`)
      .get(id) as { merchant_id: string } | undefined;
    if (!row) {
      throw Object.assign(new Error(`${table.slice(0, -1)} "${id}" not found`), {
        statusCode: 404,
      });
    }
    if (row.merchant_id !== merchantId) {
      throw Object.assign(new Error("Forbidden (HTTP 403): Resource belongs to another merchant"), {
        statusCode: 403,
      });
    }
  }

  private assertDeliveryOwnership(deliveryId: string, merchantId: string): void {
    const row = this.ctx.gateway.gatewayDb
      .prepare(
        `SELECT e.merchant_id FROM webhook_deliveries d
         JOIN webhook_endpoints e ON d.endpoint_id = e.id WHERE d.id = ?`
      )
      .get(deliveryId) as { merchant_id: string } | undefined;
    if (!row) {
      throw Object.assign(new Error(`Webhook delivery "${deliveryId}" not found`), {
        statusCode: 404,
      });
    }
    if (row.merchant_id !== merchantId) {
      throw Object.assign(
        new Error("Forbidden (HTTP 403): Webhook delivery belongs to another merchant"),
        { statusCode: 403 }
      );
    }
  }

  public createHttpServer(): http.Server {
    const server = this.buildHttpServer();
    server.on("listening", () => this.reconcileJob.start());
    server.on("close", () => this.reconcileJob.stop());
    return server;
  }

  private buildHttpServer(): http.Server {
    return http.createServer(async (req, res) => {
      const startMs = performance.now();
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const origin = req.headers.origin;
      res.once("finish", () => {
        this.metrics.record(method, pathname, res.statusCode, performance.now() - startMs);
      });

      if (method === "OPTIONS") {
        res.writeHead(204, buildCorsHeaders(origin));
        res.end();
        return;
      }

      try {
        if (method === "GET" && pathname === "/") {
          writeHtmlResponse(res, 200, renderGatewayUiHtml(), origin);
          return;
        }
        if (method === "GET" && pathname === "/store") {
          writeHtmlResponse(res, 200, renderDemoMerchantStoreHtml(), origin);
          return;
        }
        const checkoutMatch = pathname.match(/^\/checkout\/([^/]+)$/);
        if (method === "GET" && checkoutMatch) {
          const orderId = decodeURIComponent(checkoutMatch[1] ?? "");
          const order = this.ctx.gateway.getOrder(orderId);
          if (!order) {
            writeJsonResponse(res, 404, { error: `Order "${orderId}" not found` }, origin);
            return;
          }
          const merchant = this.ctx.gateway.getMerchant(order.merchant_id);
          // Re-check any payment with an unknown outcome so the page never invites a second charge.
          const pending = await this.ctx.gateway.settlePendingPaymentForOrder(order.id);
          const fresh = this.ctx.gateway.getOrder(order.id) ?? order;
          writeHtmlResponse(
            res,
            200,
            renderHostedCheckoutHtml({
              orderId: fresh.id,
              merchantName: merchant?.business_name ?? "Demo Merchant",
              amountPaise: fresh.amount_paise,
              currency: fresh.currency,
              state: fresh.state,
              expiresAt: fresh.expires_at,
              pendingPaymentId: pending?.state === "ATTEMPTED" ? pending.id : null,
            }),
            origin
          );
          return;
        }
        if (method === "GET" && pathname === "/metrics") {
          if (wantsPrometheusFormat(url.searchParams, req.headers.accept)) {
            res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
            res.end(this.metrics.toPrometheusText());
          } else {
            writeJsonResponse(res, 200, this.metrics.getSnapshot(), origin);
          }
          return;
        }
        if (method === "GET" && pathname === "/health") {
          writeJsonResponse(
            res,
            200,
            {
              service: "project2-gateway",
              status: "UP",
              acquirers: this.ctx.gateway.routing.listAllHealthSnapshots(),
            },
            origin
          );
          return;
        }

        const { rawBody, json } = await readRawAndJsonBody(req);
        if (await handleStorefrontRoute(this.ctx, method, pathname, json, res, origin)) return;

        // UI Session Auth (scrypt hashed passwords in SQLite + HttpOnly cookie)
        if (method === "GET" && pathname === "/api/auth/me") {
          const user = this.ctx.uiAuth.getSessionFromHeaders(req.headers);
          writeJsonResponse(res, 200, { authenticated: Boolean(user), user }, origin);
          return;
        }
        if (method === "POST" && pathname === "/api/auth/login") {
          const out = this.ctx.uiAuth.login(
            String(json.username ?? ""),
            String(json.password ?? "")
          );
          if (!out) {
            writeJsonResponse(res, 401, { error: "Invalid username or password" }, origin);
            return;
          }
          writeJsonResponse(res, 200, { user: out.user }, origin, {
            "set-cookie": out.setCookieHeader,
          });
          return;
        }
        if (method === "POST" && pathname === "/api/auth/token") {
          const out = this.ctx.uiAuth.issueJwtLogin(
            String(json.username ?? ""),
            String(json.password ?? "")
          );
          if (!out) {
            writeJsonResponse(res, 401, { error: "Invalid username or password" }, origin);
            return;
          }
          writeJsonResponse(res, 200, { ...out.token, user: out.user }, origin);
          return;
        }
        if (method === "POST" && pathname === "/api/auth/logout") {
          const clearCookie = this.ctx.uiAuth.logoutFromHeaders(req.headers);
          writeJsonResponse(res, 200, { loggedOut: true }, origin, { "set-cookie": clearCookie });
          return;
        }

        if (method === "POST" && pathname === "/api/vault/tokenize") {
          const cardNumber = validateCardPanLuhn(json.cardNumber, "cardNumber");
          const meta = this.ctx.gateway.vault.tokenize({
            cardNumber,
            expiry: String(json.expiry ?? "12/29"),
            merchantId: String(json.merchantId ?? this.ctx.seededMerchantId),
            customerReference: json.customerReference ? String(json.customerReference) : null,
          });
          writeJsonResponse(
            res,
            201,
            { ...meta, active_key_id: this.ctx.gateway.vault.keyring.activeKeyId },
            origin
          );
          return;
        }

        const auth = this.authenticate(req, rawBody);

        if (method === "GET" && pathname.startsWith("/api/vault/fingerprint/")) {
          const fp = decodeURIComponent(pathname.slice("/api/vault/fingerprint/".length)).trim();
          if (!/^fp_[a-f0-9]{32}$/.test(fp)) {
            writeJsonResponse(res, 400, { error: "Invalid vault card fingerprint format" }, origin);
            return;
          }
          const tokens = this.ctx.gateway.vault.findTokensByFingerprint(auth.merchant.id, fp);
          writeJsonResponse(
            res,
            200,
            {
              fingerprint: fp,
              active_key_id: this.ctx.gateway.vault.keyring.activeKeyId,
              count: tokens.length,
              tokens,
            },
            origin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/orders") {
          const amountPaise = validatePositivePaise(json.amountPaise ?? 100_000, "amountPaise");
          const result = await this.ctx.gateway.createOrder({
            merchantId: auth.merchant.id,
            mode: auth.mode,
            idempotencyKey: String(json.idempotencyKey ?? `ord_${Date.now()}`),
            amountPaise,
            merchantOrderId: String(json.merchantOrderId ?? `rcpt_${Date.now()}`),
            customerReference: json.customerReference ? String(json.customerReference) : undefined,
          });
          writeJsonResponse(res, 201, result, origin);
          return;
        }

        if (method === "POST" && pathname === "/api/payments") {
          const orderId = String(json.orderId ?? "");
          this.assertOwnership("orders", orderId, auth.merchant.id);
          const payMethod = (json.method as "CARD" | "UPI" | "NETBANKING" | "WALLET") ?? "CARD";
          if (payMethod === "UPI") {
            validateVpa(json.upiPayerVpa, "upiPayerVpa");
            validatePinOrOtp(json.upiRawPin, "upiRawPin");
          } else if (payMethod === "CARD" && json.cardOtp !== undefined) {
            validatePinOrOtp(json.cardOtp, "cardOtp");
          }
          const resPay = await this.ctx.gateway.payOrder({
            orderId,
            method: payMethod,
            tokenId: json.tokenId ? String(json.tokenId) : undefined,
            cardOtp: json.cardOtp !== undefined ? String(json.cardOtp) : undefined,
            upiPayerVpa: json.upiPayerVpa ? String(json.upiPayerVpa) : undefined,
            upiRawPin: json.upiRawPin ? String(json.upiRawPin) : undefined,
          });
          writeJsonResponse(res, 200, resPay, origin);
          return;
        }

        const capMatch = pathname.match(/^\/api\/payments\/([^/]+)\/capture$/);
        if (method === "POST" && capMatch) {
          const paymentId = decodeURIComponent(capMatch[1] ?? "");
          this.assertOwnership("payments", paymentId, auth.merchant.id);
          const captured = await this.ctx.gateway.capturePayment({ paymentId });
          writeJsonResponse(res, 200, { payment: captured }, origin);
          return;
        }

        const voidMatch = pathname.match(/^\/api\/payments\/([^/]+)\/void$/);
        if (method === "POST" && voidMatch) {
          const paymentId = decodeURIComponent(voidMatch[1] ?? "");
          this.assertOwnership("payments", paymentId, auth.merchant.id);
          const voided = this.ctx.gateway.voidPayment(paymentId);
          writeJsonResponse(res, 200, { payment: voided }, origin);
          return;
        }

        if (method === "GET" && pathname === "/api/payments") {
          const payments = this.ctx.gateway.gatewayDb
            .prepare(
              `SELECT id, order_id, method, amount_paise, refunded_amount_paise, state, acquirer_id, created_at
                 FROM payments WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 50`
            )
            .all(auth.merchant.id);
          writeJsonResponse(res, 200, { payments }, origin);
          return;
        }

        if (method === "GET" && pathname === "/api/acquirers/health") {
          writeJsonResponse(
            res,
            200,
            { snapshots: this.ctx.gateway.routing.listAllHealthSnapshots() },
            origin
          );
          return;
        }

        const acqMatch = pathname.match(/^\/api\/acquirers\/([^/]+)\/chaos$/);
        if (method === "PUT" && acqMatch) {
          if (auth.mode !== "LIVE" || auth.uiRole !== "admin") {
            throw Object.assign(
              new Error("Forbidden (HTTP 403): Admin role required for acquirer chaos"),
              {
                statusCode: 403,
              }
            );
          }
          const id = decodeURIComponent(acqMatch[1]).toUpperCase();
          const map: Record<string, AcquirerSimulator> = {
            ACQ_ALPHA: this.ctx.acqAlpha,
            ACQ_BETA: this.ctx.acqBeta,
            ACQ_GAMMA: this.ctx.acqGamma,
          };
          const sim = map[id];
          if (!sim) {
            writeJsonResponse(res, 404, { error: `Unknown acquirer "${id}"` }, origin);
            return;
          }
          const patch: Parameters<AcquirerSimulator["setChaos"]>[0] = {};
          if (json.forceDown !== undefined) patch.forceDown = Boolean(json.forceDown);
          if (json.forceRefundFail !== undefined)
            patch.forceRefundFail = Boolean(json.forceRefundFail);
          for (const flag of [
            "authorizeThenTimeout",
            "forceTimeoutWithoutAuth",
            "statusCheckDown",
          ] as const) {
            if (json[flag] !== undefined) patch[flag] = Boolean(json[flag]);
          }
          if (json.technicalFailureRatePercent !== undefined) {
            const pct = Number(json.technicalFailureRatePercent);
            if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
              throw Object.assign(
                new Error("technicalFailureRatePercent must be between 0 and 100"),
                { statusCode: 400 }
              );
            }
            patch.technicalFailureRatePercent = pct;
          }
          if (json.latencyMs !== undefined) {
            const lat = Number(json.latencyMs);
            if (!Number.isFinite(lat) || lat < 0) {
              throw Object.assign(new Error("latencyMs must be a non-negative number"), {
                statusCode: 400,
              });
            }
            patch.latencyMs = lat;
          }
          writeJsonResponse(res, 200, { acquirerId: id, chaos: sim.setChaos(patch) }, origin);
          return;
        }

        if (method === "GET" && pathname === "/api/pci-grep-audit") {
          const customPans = (url.searchParams.get("pans") ?? "")
            .split(",")
            .map((s) => s.replace(/[\s-]/g, ""))
            .filter((s) => s.length >= 13);
          const rawPansUsed =
            customPans.length > 0 ? customPans : ["4242424242424242", "5555555555554444"];
          const audit = runPciGrepTest({
            gatewayDb: this.ctx.gateway.gatewayDb,
            vaultDb: this.ctx.gateway.vault.vaultDb,
            structuredLogs: this.ctx.gateway.structuredLogs,
            rawPansUsed,
          });
          writeJsonResponse(
            res,
            200,
            { tracked_pans_checked: rawPansUsed.length, ...audit },
            origin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/refunds") {
          const paymentId = String(json.paymentId ?? "");
          this.assertOwnership("payments", paymentId, auth.merchant.id);
          const refRes = await this.ctx.gateway.createRefund({
            paymentId,
            amountPaise: Number(json.amountPaise ?? 0),
            idempotencyKey: String(json.idempotencyKey ?? `ref_${Date.now()}`),
          });
          writeJsonResponse(res, 201, refRes, origin);
          return;
        }

        if (method === "GET" && pathname === "/api/ledger/parity") {
          writeJsonResponse(
            res,
            200,
            {
              balances: this.ctx.gateway.getMerchantLedgerBalances(auth.merchant.id),
              parity: this.ctx.gateway.verifyDashboardMatchesLedger(auth.merchant.id),
            },
            origin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/payouts/run") {
          const payout = await this.ctx.gateway.runMerchantPayout({
            merchantId: auth.merchant.id,
            periodLabel: json.periodLabel ? String(json.periodLabel) : undefined,
          });
          writeJsonResponse(res, 200, payout, origin);
          return;
        }

        if (method === "GET" && pathname === "/api/webhooks/deliveries") {
          const eps = this.ctx.gateway.webhooks.listMerchantEndpoints(auth.merchant.id);
          const deliveries = eps.flatMap((e) =>
            this.ctx.gateway.webhooks.listDeliveriesForEndpoint(e.id)
          );
          writeJsonResponse(
            res,
            200,
            {
              demoReceiverSimulating500: this.ctx.demoStore.simulateServer500,
              endpoints: eps.map((e) => ({ id: e.id, url: e.url, state: e.state })),
              deliveries,
            },
            origin
          );
          return;
        }

        if (method === "PUT" && pathname === "/api/webhooks/demo-receiver") {
          if (auth.mode !== "LIVE" || auth.uiRole !== "admin") {
            throw Object.assign(new Error("Forbidden (HTTP 403): Admin role required"), {
              statusCode: 403,
            });
          }
          this.ctx.demoStore.simulateServer500 = Boolean(json.simulateServer500);
          writeJsonResponse(
            res,
            200,
            { simulateServer500: this.ctx.demoStore.simulateServer500 },
            origin
          );
          return;
        }

        const resendMatch = pathname.match(/^\/api\/webhooks\/deliveries\/([^/]+)\/resend$/);
        if (method === "POST" && resendMatch) {
          const delId = decodeURIComponent(resendMatch[1]);
          this.assertDeliveryOwnership(delId, auth.merchant.id);
          writeJsonResponse(
            res,
            200,
            await this.ctx.gateway.webhooks.resendDelivery(delId),
            origin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/payments/reconcile") {
          if (auth.mode !== "LIVE" || auth.uiRole !== "admin") {
            throw Object.assign(
              new Error("Forbidden (HTTP 403): Admin role required to reconcile payments"),
              { statusCode: 403 }
            );
          }
          const result = await this.reconcileJob.sweepNow();
          if (!result) {
            writeJsonResponse(res, 500, { error: "Reconcile sweep failed; see logs" }, origin);
            return;
          }
          writeJsonResponse(res, 200, result, origin);
          return;
        }

        if (method === "POST" && pathname === "/api/keys/rotate") {
          if (auth.uiRole !== "admin") {
            throw Object.assign(
              new Error("Forbidden (HTTP 403): Admin role required to rotate API keys"),
              {
                statusCode: 403,
              }
            );
          }
          const rotated = this.ctx.gateway.rotateApiKey({
            merchantId: auth.merchant.id,
            mode: auth.mode,
            overlapWindowMs: Number(json.overlapWindowMs ?? 15 * 60 * 1000),
          });
          writeJsonResponse(res, 200, rotated, origin);
          return;
        }

        writeJsonResponse(res, 404, { error: "Not Found" }, origin);
      } catch (err: unknown) {
        writeJsonResponse(
          res,
          mapErrorToHttpStatus(err),
          {
            error: err instanceof Error ? err.message : String(err),
            ...pendingPaymentFields(err),
          },
          origin
        );
      }
    });
  }
}
