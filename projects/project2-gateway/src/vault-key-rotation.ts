import type { PostgresDatabaseSync } from "@fintech/core";
import { NIST_RANDOM_IV_LIMIT, type VaultKeyring } from "./vault-keyring.ts";

/**
 * Key-rotation helpers for the token vault: per-key usage reporting and batched re-wrap of
 * tokens onto the active key, so retired keys can be removed from the ring.
 */

export interface VaultKeyUsage {
  keyId: string;
  tokens: number;
  active: boolean;
  loaded: boolean;
  fractionOfNistLimit: number;
}

/**
 * Tokens sealed under each key id, and how close each key is to the NIST SP 800-38D
 * random-IV limit. Row count is a lower bound on encryptions (deleted and re-wrapped rows
 * also consumed IVs), so rotate well before `fractionOfNistLimit` approaches 1.
 */
export function vaultKeyUsage(
  vaultDb: PostgresDatabaseSync,
  keyring: VaultKeyring
): VaultKeyUsage[] {
  const rows = vaultDb
    .prepare(`SELECT key_id, COUNT(*) AS n FROM vault_tokens GROUP BY key_id`)
    .all() as Array<{ key_id: string; n: number | string }>;
  const counts = new Map(rows.map((r) => [r.key_id, Number(r.n)]));
  for (const id of keyring.keyIds()) if (!counts.has(id)) counts.set(id, 0);
  return [...counts].map(([keyId, tokens]) => ({
    keyId,
    tokens,
    active: keyId === keyring.activeKeyId,
    loaded: keyring.has(keyId),
    fractionOfNistLimit: tokens / NIST_RANDOM_IV_LIMIT,
  }));
}

/**
 * Re-encrypts up to `batchSize` tokens that are not on the active key, so a retired key
 * can be dropped from the ring once this returns 0 remaining. Safe to run repeatedly.
 */
export function rewrapToActiveKey(
  vaultDb: PostgresDatabaseSync,
  keyring: VaultKeyring,
  batchSize = 500
): { rewrapped: number; remaining: number } {
  const active = keyring.activeKeyId;
  const rows = vaultDb
    .prepare(
      `SELECT token, encrypted_card_hex, iv_hex, auth_tag_hex, key_id
         FROM vault_tokens WHERE key_id <> ? ORDER BY token LIMIT ?`
    )
    .all(active, batchSize) as Array<{
    token: string;
    encrypted_card_hex: string;
    iv_hex: string;
    auth_tag_hex: string;
    key_id: string;
  }>;
  const update = vaultDb.prepare(
    `UPDATE vault_tokens SET encrypted_card_hex = ?, iv_hex = ?, auth_tag_hex = ?, key_id = ?
       WHERE token = ? AND key_id = ?`
  );
  let rewrapped = 0;
  for (const row of rows) {
    const pan = keyring.open({
      keyId: row.key_id,
      ivHex: row.iv_hex,
      ciphertextHex: row.encrypted_card_hex,
      authTagHex: row.auth_tag_hex,
    });
    const sealed = keyring.seal(pan);
    rewrapped += update.run(
      sealed.ciphertextHex,
      sealed.ivHex,
      sealed.authTagHex,
      sealed.keyId,
      row.token,
      row.key_id
    ).changes;
  }
  const left = vaultDb
    .prepare(`SELECT COUNT(*) AS n FROM vault_tokens WHERE key_id <> ?`)
    .get(active) as { n: number | string };
  return { rewrapped, remaining: Number(left.n) };
}
