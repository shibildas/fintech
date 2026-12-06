import crypto from "node:crypto";
import type http from "node:http";
import type { UiUserRole } from "./ui-auth.ts";

/**
 * Native Node 24 OAuth2 / JWT Bearer Token Engine (HS256, Zero External Deps)
 *
 * Issues and verifies RFC 7519 compact JWT access tokens (`header.payload.sig`)
 * scoped per service (`svc`) with constant-time HMAC-SHA256 verification and
 * strict issuer, audience, and expiry checks.
 */

export interface JwtClaims {
  iss: string;
  sub: string;
  role: UiUserRole;
  displayName: string;
  svc: string;
  iat: number;
  exp: number;
  jti: string;
}

export interface IssuedJwtToken {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  scope: string;
  claims: JwtClaims;
}

const DEFAULT_JWT_ISSUER = "fintech-infrastructure-stack";
const DEFAULT_JWT_TTL_SEC = 3_600;

/**
 * Resolves the HMAC signing secret from environment or a deterministic dev fallback.
 */
export function getJwtSigningSecret(): string {
  return process.env.FINTECH_JWT_SECRET ?? "fintech_dev_jwt_hs256_secret_2026_change_in_prod";
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Buffer {
  const padLen = (4 - (input.length % 4)) % 4;
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  return Buffer.from(normalized, "base64");
}

/**
 * Issues a signed HS256 JWT access token bound to a specific service and role.
 */
export function issueAccessToken(params: {
  username: string;
  role: UiUserRole;
  displayName: string;
  serviceId: string;
  ttlSeconds?: number;
  secret?: string;
  nowMs?: number;
}): IssuedJwtToken {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttlSec = params.ttlSeconds ?? DEFAULT_JWT_TTL_SEC;
  const claims: JwtClaims = {
    iss: DEFAULT_JWT_ISSUER,
    sub: params.username,
    role: params.role,
    displayName: params.displayName,
    svc: params.serviceId,
    iat: nowSec,
    exp: nowSec + ttlSec,
    jti: crypto.randomUUID(),
  };

  const headerEncoded = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadEncoded = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${headerEncoded}.${payloadEncoded}`;
  const sigBuf = crypto
    .createHmac("sha256", params.secret ?? getJwtSigningSecret())
    .update(signingInput)
    .digest();

  return {
    access_token: `${signingInput}.${base64UrlEncode(sigBuf)}`,
    token_type: "Bearer",
    expires_in: ttlSec,
    scope: `${params.serviceId}:${params.role}`,
    claims,
  };
}

/**
 * Verifies a compact HS256 JWT string and enforces service scope and expiry.
 */
export function verifyAccessToken(params: {
  token: string;
  expectedServiceId?: string;
  secret?: string;
  nowMs?: number;
}): JwtClaims | null {
  const parts = params.token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  try {
    const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const expectedSig = crypto
      .createHmac("sha256", params.secret ?? getJwtSigningSecret())
      .update(`${headerB64}.${payloadB64}`)
      .digest();
    const providedSig = base64UrlDecode(sigB64);
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const claims = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as JwtClaims;
    const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
    if (claims.iss !== DEFAULT_JWT_ISSUER) return null;
    if (typeof claims.exp !== "number" || nowSec >= claims.exp) return null;
    if (params.expectedServiceId && claims.svc !== params.expectedServiceId) return null;
    if (claims.role !== "user" && claims.role !== "admin") return null;
    return claims;
  } catch {
    return null;
  }
}

/**
 * Extracts a raw `Bearer <token>` string from HTTP Authorization headers.
 */
export function extractBearerToken(
  headers: http.IncomingHttpHeaders | Record<string, string | undefined>
): string | null {
  const raw =
    headers.authorization ?? (headers as Record<string, string | undefined>)["Authorization"];
  const headerStr = Array.isArray(raw) ? raw[0] : raw;
  if (!headerStr) return null;
  const match = headerStr.match(/^Bearer\s+([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/i);
  return match ? (match[1] ?? null) : null;
}
