import type http from "node:http";
import crypto from "node:crypto";
import { validatePinOrOtp, validateVpa, writeJsonResponse } from "@fintech/core";
import type { GatewayHttpServerContext } from "./gateway-context.ts";

/**
 * Public routes a shopper uses without signing in to the merchant dashboard, the way a real
 * storefront and hosted checkout work:
 * - `POST /store/orders` stands in for the merchant's own backend: it creates the order with
 *   a server-side price from the catalogue, so the browser can't choose what it pays.
 * - `POST /checkout/:orderId/pay` is authorised by the order itself, like a hosted checkout
 *   link. The shopper still proves who they are with a UPI PIN or card OTP.
 */

export interface StoreProduct {
  sku: string;
  name: string;
  description: string;
  amountPaise: number;
}

export const STORE_CATALOGUE: readonly StoreProduct[] = [
  {
    sku: "kb",
    name: "Mechanical Keyboard",
    description: "Tactile switches, full size",
    amountPaise: 249_900,
  },
  {
    sku: "hub",
    name: "USB-C Hub Pro",
    description: "7 ports, 100 W pass-through",
    amountPaise: 150_000,
  },
  {
    sku: "beans",
    name: "Espresso Beans, 1 kg",
    description: "Medium roast, Chikmagalur",
    amountPaise: 79_900,
  },
];

const CHECKOUT_PAY = /^\/checkout\/([^/]+)\/pay$/;

/**
 * Handles a storefront or hosted-checkout request. Returns false when the path isn't one of
 * these routes so the caller can continue with authenticated API routing.
 */
export async function handleStorefrontRoute(
  ctx: GatewayHttpServerContext,
  method: string,
  pathname: string,
  json: Record<string, unknown>,
  res: http.ServerResponse,
  origin: string | undefined
): Promise<boolean> {
  if (method === "POST" && pathname === "/store/orders") {
    const product = STORE_CATALOGUE.find((p) => p.sku === String(json.sku ?? ""));
    if (!product) {
      writeJsonResponse(res, 404, { error: "That product isn't in the store." }, origin);
      return true;
    }
    const ref = crypto.randomUUID().slice(0, 8);
    const { order } = await ctx.gateway.createOrder({
      merchantId: ctx.seededMerchantId,
      mode: "LIVE",
      idempotencyKey: `store_${product.sku}_${ref}`,
      amountPaise: product.amountPaise,
      merchantOrderId: `store_${product.sku}_${ref}`,
      notes: product.name,
    });
    writeJsonResponse(res, 201, { orderId: order.id, product }, origin);
    return true;
  }

  const payMatch = pathname.match(CHECKOUT_PAY);
  if (method === "POST" && payMatch) {
    const orderId = decodeURIComponent(payMatch[1] ?? "");
    const order = ctx.gateway.getOrder(orderId);
    if (!order) {
      writeJsonResponse(res, 404, { error: "This checkout link isn't valid." }, origin);
      return true;
    }
    const payMethod = String(json.method ?? "CARD") as "CARD" | "UPI" | "NETBANKING" | "WALLET";
    if (payMethod === "UPI") {
      validateVpa(json.upiPayerVpa, "upiPayerVpa");
      validatePinOrOtp(json.upiRawPin, "upiRawPin");
    } else if (payMethod === "CARD") {
      validatePinOrOtp(json.cardOtp, "cardOtp");
    }
    const out = await ctx.gateway.payOrder({
      orderId: order.id,
      method: payMethod,
      tokenId: json.tokenId ? String(json.tokenId) : undefined,
      cardOtp: json.cardOtp !== undefined ? String(json.cardOtp) : undefined,
      upiPayerVpa: json.upiPayerVpa ? String(json.upiPayerVpa) : undefined,
      upiRawPin: json.upiRawPin ? String(json.upiRawPin) : undefined,
    });
    const lastAttempt = out.attempts.at(-1);
    writeJsonResponse(
      res,
      200,
      {
        payment: out.payment,
        declineCode: lastAttempt?.acquirer_response_code ?? null,
        outcomeUnknown: out.outcomeUnknown === true,
      },
      origin
    );
    return true;
  }
  return false;
}
