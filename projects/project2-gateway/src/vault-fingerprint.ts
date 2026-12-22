import crypto from "node:crypto";
import type { PostgresDatabaseSync } from "@fintech/core";
import type { VaultKeyring } from "./vault-keyring.ts";

const DEV_FINGERPRINT_KEY_HEX = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const KEY_CHECK_LABEL = "fintech-card-fingerprint-key-check";

/**
 * Parses a 32-byte fingerprint key given as 64 hex characters or as base64
 * (Render's `generateValue` produces base64).
 */
export function parseFingerprintKey(raw: string): Buffer {
  const value = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(value)
    ? Buffer.from(value, "hex")
    : Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error("Vault fingerprint key must be 32 bytes (64 hex chars or base64)");
  }
  return key;
}

/**
 * Picks the HMAC key for card fingerprints: the configured key, else `VAULT_FINGERPRINT_KEY`,
 * else the public development key (with a warning in production, where it gives no protection).
 */
export function resolveFingerprintKey(
  configuredHex?: string,
  env: Record<string, string | undefined> = process.env
): Buffer {
  if (configuredHex) return parseFingerprintKey(configuredHex);
  const fromEnv = env.VAULT_FINGERPRINT_KEY?.trim();
  if (fromEnv) return parseFingerprintKey(fromEnv);
  if (env.NODE_ENV === "production") {
    console.warn(
      "[vault] VAULT_FINGERPRINT_KEY is not set: card fingerprints use the public development key"
    );
  }
  return Buffer.from(DEV_FINGERPRINT_KEY_HEX, "hex");
}

/**
 * Deterministic, non-reversible HMAC-SHA256 fingerprint of a PAN (`fp_` + 32 hex chars).
 */
export function computeFingerprint(key: Buffer, cleanPan: string): string {
  const digest = crypto.createHmac("sha256", key).update(cleanPan, "utf8").digest("hex");
  return `fp_${digest.slice(0, 32)}`;
}

/**
 * Short public check value identifying which key produced a fingerprint (never the key itself).
 */
export function fingerprintKeyCheck(key: Buffer): string {
  return crypto.createHmac("sha256", key).update(KEY_CHECK_LABEL).digest("hex").slice(0, 16);
}

/**
 * Adds the key-check column used to find fingerprints made with another key (or none).
 */
export function ensureFingerprintKeyCheckColumn(vaultDb: PostgresDatabaseSync): void {
  vaultDb.exec(
    `ALTER TABLE vault_tokens ADD COLUMN IF NOT EXISTS fingerprint_kcv TEXT NOT NULL DEFAULT ''`
  );
}

/**
 * Recomputes fingerprints for tokens that have none or were fingerprinted with a different key
 * (after setting or rotating `VAULT_FINGERPRINT_KEY`). Tokens whose encryption key is no longer
 * in the keyring, or that fail to decrypt, are skipped so startup never fails on one bad row.
 * Returns how many tokens were updated.
 */
export function backfillFingerprints(
  vaultDb: PostgresDatabaseSync,
  keyring: VaultKeyring,
  key: Buffer,
  batchSize = 500
): number {
  const kcv = fingerprintKeyCheck(key);
  const select = vaultDb.prepare(
    `SELECT token, encrypted_card_hex, iv_hex, auth_tag_hex, key_id
     FROM vault_tokens WHERE fingerprint_kcv <> ? AND token > ? ORDER BY token LIMIT ?`
  );
  const update = vaultDb.prepare(
    `UPDATE vault_tokens SET card_fingerprint = ?, fingerprint_kcv = ? WHERE token = ?`
  );
  let updated = 0;
  let after = "";
  for (;;) {
    const rows = select.all(kcv, after, batchSize) as Array<{
      token: string;
      encrypted_card_hex: string;
      iv_hex: string;
      auth_tag_hex: string;
      key_id: string;
    }>;
    if (rows.length === 0) return updated;
    for (const row of rows) {
      after = row.token;
      if (!keyring.has(row.key_id)) continue;
      let pan: string;
      try {
        pan = keyring.open({
          keyId: row.key_id,
          ivHex: row.iv_hex,
          ciphertextHex: row.encrypted_card_hex,
          authTagHex: row.auth_tag_hex,
        });
      } catch {
        console.warn(`[vault] Skipping fingerprint backfill for unreadable token ${row.token}`);
        continue;
      }
      update.run(computeFingerprint(key, pan), kcv, row.token);
      updated += 1;
    }
  }
}
