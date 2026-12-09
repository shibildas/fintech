import crypto from "node:crypto";

/**
 * AES-256-GCM keyring for the PCI token vault.
 *
 * Every ciphertext is stored next to the id of the key that produced it, so the active key
 * can be rotated without a migration that has to guess which key wrote which row. Old keys
 * stay in the ring for decryption until every row has been re-wrapped onto the active key.
 *
 * Random 96-bit IVs are only safe for about 2^32 encryptions under one key
 * (NIST SP 800-38D §8.3), so the vault reports per-key usage and rotation is routine.
 *
 * Configuration (keys live in runtime config or a KMS, never in a database table):
 * - `VAULT_KEYS`           comma-separated `id:hex64` pairs, e.g. `k1:ab12…,k2:cd34…`
 * - `VAULT_ACTIVE_KEY_ID`  the id new encryptions use (defaults to the last key listed)
 */

export const LEGACY_KEY_ID = "k0";
export const NIST_RANDOM_IV_LIMIT = 2 ** 32;
const DEV_KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export interface SealedPan {
  keyId: string;
  ivHex: string;
  ciphertextHex: string;
  authTagHex: string;
}

export class VaultKeyring {
  public readonly activeKeyId: string;
  private readonly keys: ReadonlyMap<string, Buffer>;

  /**
   * Builds a keyring from `id → hex key` entries. Throws if any key is not 32 bytes, an id
   * is malformed, or the active id is not in the ring.
   */
  constructor(entries: Record<string, string>, activeKeyId?: string) {
    const keys = new Map<string, Buffer>();
    for (const [id, hex] of Object.entries(entries)) {
      if (!KEY_ID_PATTERN.test(id)) {
        throw new Error(`Vault key id "${id}" must be 1-32 chars of [A-Za-z0-9_-]`);
      }
      const key = Buffer.from(hex.trim(), "hex");
      if (key.length !== 32) {
        throw new Error(`Vault AES-256-GCM key "${id}" must be 32 bytes (64 hex chars)`);
      }
      keys.set(id, key);
    }
    if (keys.size === 0) throw new Error("Vault keyring needs at least one key");
    const active = activeKeyId ?? [...keys.keys()].at(-1)!;
    if (!keys.has(active)) {
      throw new Error(`Active vault key "${active}" is not in the keyring`);
    }
    this.keys = keys;
    this.activeKeyId = active;
  }

  /**
   * Single-key ring under the legacy id `k0`, matching rows written before key ids existed.
   * With no key given, uses the well-known development key.
   */
  static single(hexKey: string = DEV_KEY_HEX): VaultKeyring {
    return new VaultKeyring({ [LEGACY_KEY_ID]: hexKey });
  }

  /**
   * Reads `VAULT_KEYS` / `VAULT_ACTIVE_KEY_ID`. Without `VAULT_KEYS`, falls back to the
   * development key as `k0` so local runs and existing demo data keep working.
   */
  static fromEnv(env: Record<string, string | undefined> = process.env): VaultKeyring {
    const raw = env.VAULT_KEYS?.trim();
    if (!raw) return VaultKeyring.single();
    const entries: Record<string, string> = {};
    for (const pair of raw.split(",")) {
      const sep = pair.indexOf(":");
      if (sep <= 0) throw new Error("VAULT_KEYS entries must look like id:hexkey");
      entries[pair.slice(0, sep).trim()] = pair.slice(sep + 1);
    }
    return new VaultKeyring(entries, env.VAULT_ACTIVE_KEY_ID?.trim() || undefined);
  }

  public has(keyId: string): boolean {
    return this.keys.has(keyId);
  }

  public keyIds(): string[] {
    return [...this.keys.keys()];
  }

  /**
   * Encrypts a PAN under the active key with a fresh random 96-bit IV.
   */
  public seal(pan: string): SealedPan {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.keyFor(this.activeKeyId), iv);
    const ciphertext = Buffer.concat([cipher.update(pan, "utf8"), cipher.final()]);
    return {
      keyId: this.activeKeyId,
      ivHex: iv.toString("hex"),
      ciphertextHex: ciphertext.toString("hex"),
      authTagHex: cipher.getAuthTag().toString("hex"),
    };
  }

  /**
   * Decrypts a sealed PAN with the key named by its `keyId`; GCM tag failures throw.
   */
  public open(sealed: SealedPan): string {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      this.keyFor(sealed.keyId),
      Buffer.from(sealed.ivHex, "hex")
    );
    decipher.setAuthTag(Buffer.from(sealed.authTagHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertextHex, "hex")),
      decipher.final(),
    ]).toString("utf8");
  }

  private keyFor(keyId: string): Buffer {
    const key = this.keys.get(keyId);
    if (!key) {
      throw Object.assign(
        new Error(`Vault key "${keyId}" is not loaded; cannot decrypt this token`),
        { statusCode: 500 }
      );
    }
    return key;
  }
}
