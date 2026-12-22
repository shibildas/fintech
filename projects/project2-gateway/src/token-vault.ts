import crypto from "node:crypto";
import { openDatabase, type PostgresDatabaseSync } from "@fintech/core";
import { RoutingPrefixTrie } from "../../../packages/core/src/index.ts";
import { LEGACY_KEY_ID, VaultKeyring } from "./vault-keyring.ts";
import {
  backfillFingerprints,
  computeFingerprint,
  ensureFingerprintKeyCheckColumn,
  fingerprintKeyCheck,
  resolveFingerprintKey,
} from "./vault-fingerprint.ts";
import { rewrapToActiveKey, vaultKeyUsage, type VaultKeyUsage } from "./vault-key-rotation.ts";

export { runPciGrepTest } from "./pci-grep.ts";
export type { VaultKeyUsage } from "./vault-key-rotation.ts";

/**
 * Project 2 — Isolated PCI Token Vault Service (Requirements 15, 16, 17, 18 & NFR 4, Pages 14 & 17)
 *
 * Strict PCI-DSS Isolation Boundary:
 * - Runs on its own dedicated database (`vaultDb`), completely separate from the Gateway database.
 * - Encrypts card numbers (PANs) at rest using AES-256-GCM via a `VaultKeyring` kept in runtime
 *   configuration, never stored in any database table. Each row records the `key_id` that sealed it.
 * - Exposes ONLY `tokenize`, `detokenize` (callable ONLY with the internal Acquirer Adapter credential
 *   AND matching `merchantId`), and `deleteToken`, plus key-rotation helpers.
 * - The "Grep Test" verifier (Req 18 & Acceptance Test 6) lives in `pci-grep.ts`.
 */

export type CardNetwork = "VISA" | "MASTERCARD" | "RUPAY" | "AMEX" | "UNKNOWN";

export interface PublicTokenMetadata {
  token: string;
  card_fingerprint: string; // Vault-keyed HMAC-SHA256(PAN); safe for dedupe/velocity without raw SHA-256 brute-force risk
  network: CardNetwork;
  issuer_bank: string;
  bin6: string; // First 6 digits for routing (Req 10); never the full PAN
  last_four: string;
  expiry: string; // MM/YY
  merchant_id: string;
  customer_reference: string | null;
  created_at: string;
}

export interface VaultConfig {
  keyring?: VaultKeyring; // Preferred: multi-key ring with an active key id
  encryptionKeyHex?: string; // Single 32-byte hex key, treated as key id `k0`
  hmacFingerprintKeyHex?: string; // Separate 32-byte HMAC key; defaults to VAULT_FINGERPRINT_KEY
  adapterCredential?: string; // Internal credential required to call detokenize()
  dbPath?: string;
}

export class TokenVaultService {
  public readonly vaultDb: PostgresDatabaseSync;
  public readonly keyring: VaultKeyring;
  private readonly hmacFingerprintKey: Buffer;
  private readonly fingerprintKcv: string;
  private readonly adapterCredential: string;
  private readonly binTrie = new RoutingPrefixTrie<{
    network: CardNetwork;
    issuerBank: string;
  }>();

  constructor(config?: VaultConfig) {
    // PCI isolation: the vault can live on its own PostgreSQL (VAULT_DATABASE_URL).
    this.vaultDb = openDatabase(config?.dbPath ?? ":memory:", { role: "vault" });
    this.keyring = config?.keyring ?? VaultKeyring.single(config?.encryptionKeyHex);
    this.hmacFingerprintKey = resolveFingerprintKey(config?.hmacFingerprintKeyHex);
    this.fingerprintKcv = fingerprintKeyCheck(this.hmacFingerprintKey);
    this.adapterCredential = config?.adapterCredential ?? "INTERNAL_ACQUIRER_ADAPTER_SECRET_KEY";
    this.initSchema();
    backfillFingerprints(this.vaultDb, this.keyring, this.hmacFingerprintKey);
    this.seedBinTable();
  }

  private initSchema(): void {
    this.vaultDb.exec(`
      CREATE TABLE IF NOT EXISTS vault_tokens (
        token TEXT PRIMARY KEY,
        encrypted_card_hex TEXT NOT NULL,
        iv_hex TEXT NOT NULL,
        auth_tag_hex TEXT NOT NULL,
        key_id TEXT NOT NULL DEFAULT '${LEGACY_KEY_ID}',
        card_fingerprint TEXT NOT NULL DEFAULT '',
        network TEXT NOT NULL,
        issuer_bank TEXT NOT NULL,
        bin6 TEXT NOT NULL,
        last_four TEXT NOT NULL,
        expiry TEXT NOT NULL,
        merchant_id TEXT NOT NULL,
        customer_reference TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_vault_merchant_customer
        ON vault_tokens(merchant_id, customer_reference);
    `);
    // Rows written before key ids existed were all sealed with the single config key (`k0`).
    const hasKeyId = this.vaultDb
      .prepare(
        `SELECT column_name AS name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'vault_tokens' AND column_name = 'key_id'`
      )
      .get();
    if (!hasKeyId) {
      this.vaultDb.exec(
        `ALTER TABLE vault_tokens ADD COLUMN key_id TEXT NOT NULL DEFAULT '${LEGACY_KEY_ID}'`
      );
    }
    const hasFingerprint = this.vaultDb
      .prepare(
        `SELECT column_name AS name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'vault_tokens' AND column_name = 'card_fingerprint'`
      )
      .get();
    if (!hasFingerprint) {
      this.vaultDb.exec(
        `ALTER TABLE vault_tokens ADD COLUMN card_fingerprint TEXT NOT NULL DEFAULT ''`
      );
    }
    ensureFingerprintKeyCheckColumn(this.vaultDb);
    this.vaultDb.exec(`CREATE INDEX IF NOT EXISTS idx_vault_key_id ON vault_tokens(key_id)`);
    this.vaultDb.exec(
      `CREATE INDEX IF NOT EXISTS idx_vault_merchant_fingerprint ON vault_tokens(merchant_id, card_fingerprint)`
    );
  }

  /**
   * Computes a deterministic, non-reversible vault-keyed HMAC-SHA256 fingerprint for a PAN.
   */
  public computeCardFingerprint(cleanPan: string): string {
    return computeFingerprint(this.hmacFingerprintKey, cleanPan);
  }

  private seedBinTable(): void {
    this.binTrie.insert("4", { network: "VISA", issuerBank: "GENERIC_VISA" });
    this.binTrie.insert("411111", { network: "VISA", issuerBank: "HDFC" });
    this.binTrie.insert("424242", { network: "VISA", issuerBank: "ICICI" });
    this.binTrie.insert("5", { network: "MASTERCARD", issuerBank: "GENERIC_MC" });
    this.binTrie.insert("555555", { network: "MASTERCARD", issuerBank: "SBI" });
    this.binTrie.insert("510510", { network: "MASTERCARD", issuerBank: "AXIS" });
    this.binTrie.insert("60", { network: "RUPAY", issuerBank: "NPCI_RUPAY" });
    this.binTrie.insert("6521", { network: "RUPAY", issuerBank: "SBI_RUPAY" });
    this.binTrie.insert("37", { network: "AMEX", issuerBank: "AMEX_INDIA" });
  }

  /**
   * Requirement 15 & Interface `POST /tokens`:
   * Browser checkout page sends card number directly to the Vault;
   * Vault encrypts PAN at rest and returns ONLY the token, network, BIN6, last4, and expiry.
   */
  public tokenize(params: {
    cardNumber: string;
    expiry: string;
    merchantId: string;
    customerReference?: string | null;
    now?: Date;
  }): PublicTokenMetadata {
    const cleanPan = params.cardNumber.replace(/[\s-]/g, "");
    if (!/^\d{13,19}$/.test(cleanPan)) {
      throw new Error("Invalid card number format (must be 13-19 digits)");
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(params.expiry.trim())) {
      throw new Error(`Invalid expiry format "${params.expiry}" (expected MM/YY)`);
    }

    const binMatch = this.binTrie.longestPrefixMatch(cleanPan);
    const network: CardNetwork = binMatch?.value.network ?? "UNKNOWN";
    const issuerBank = binMatch?.value.issuerBank ?? "OTHER_BANK";
    const bin6 = cleanPan.slice(0, 6);
    const lastFour = cleanPan.slice(-4);

    const sealed = this.keyring.seal(cleanPan);
    const cardFingerprint = this.computeCardFingerprint(cleanPan);
    const token = `tok_${crypto.randomBytes(12).toString("hex")}`;
    const nowIso = (params.now ?? new Date()).toISOString();

    this.vaultDb
      .prepare(
        `INSERT INTO vault_tokens (
          token, encrypted_card_hex, iv_hex, auth_tag_hex, key_id, card_fingerprint,
          fingerprint_kcv, network, issuer_bank, bin6, last_four, expiry,
          merchant_id, customer_reference, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        token,
        sealed.ciphertextHex,
        sealed.ivHex,
        sealed.authTagHex,
        sealed.keyId,
        cardFingerprint,
        this.fingerprintKcv,
        network,
        issuerBank,
        bin6,
        lastFour,
        params.expiry.trim(),
        params.merchantId,
        params.customerReference ?? null,
        nowIso
      );

    return {
      token,
      card_fingerprint: cardFingerprint,
      network,
      issuer_bank: issuerBank,
      bin6,
      last_four: lastFour,
      expiry: params.expiry.trim(),
      merchant_id: params.merchantId,
      customer_reference: params.customerReference ?? null,
      created_at: nowIso,
    };
  }

  /**
   * Requirements 16 & 17 & Interface `POST /tokens/{token}/detokenize` (Internal only):
   * - Verifies that the caller holds the internal `adapterCredential`.
   * - Enforces that `merchantId` matches the merchant that created the token (Req 17:
   *   "a merchant can only use tokens it created").
   */
  public detokenize(params: { token: string; merchantId: string; adapterCredential: string }): {
    cardNumber: string;
    expiry: string;
    network: CardNetwork;
    issuer_bank: string;
    bin6: string;
    last_four: string;
  } {
    if (params.adapterCredential !== this.adapterCredential) {
      throw Object.assign(
        new Error(
          "Req 16 Violation (HTTP 403): Unauthorized detokenize call — only the Gateway Acquirer Adapter may detokenize"
        ),
        { statusCode: 403 }
      );
    }

    const row = this.vaultDb
      .prepare(
        `SELECT token, encrypted_card_hex, iv_hex, auth_tag_hex, key_id, network, issuer_bank,
                bin6, last_four, expiry, merchant_id
         FROM vault_tokens WHERE token = ?`
      )
      .get(params.token) as
      | {
          token: string;
          encrypted_card_hex: string;
          iv_hex: string;
          auth_tag_hex: string;
          key_id: string;
          network: CardNetwork;
          issuer_bank: string;
          bin6: string;
          last_four: string;
          expiry: string;
          merchant_id: string;
        }
      | undefined;

    if (!row) {
      throw Object.assign(new Error(`Token "${params.token}" not found`), {
        statusCode: 404,
      });
    }

    // Requirement 17: A merchant can only use tokens it created!
    if (row.merchant_id !== params.merchantId) {
      throw Object.assign(
        new Error(
          `Req 17 Violation (HTTP 403): Merchant "${params.merchantId}" cannot use token created by "${row.merchant_id}"`
        ),
        { statusCode: 403 }
      );
    }

    const decryptedPan = this.keyring.open({
      keyId: row.key_id,
      ivHex: row.iv_hex,
      ciphertextHex: row.encrypted_card_hex,
      authTagHex: row.auth_tag_hex,
    });

    return {
      cardNumber: decryptedPan,
      expiry: row.expiry,
      network: row.network,
      issuer_bank: row.issuer_bank,
      bin6: row.bin6,
      last_four: row.last_four,
    };
  }

  public getPublicTokenMetadata(token: string, merchantId: string): PublicTokenMetadata {
    const row = this.vaultDb
      .prepare(
        `SELECT token, card_fingerprint, network, issuer_bank, bin6, last_four, expiry, merchant_id, customer_reference, created_at
         FROM vault_tokens WHERE token = ?`
      )
      .get(token) as unknown as PublicTokenMetadata | undefined;

    if (!row) {
      throw Object.assign(new Error(`Token "${token}" not found`), {
        statusCode: 404,
      });
    }
    if (row.merchant_id !== merchantId) {
      throw Object.assign(
        new Error(
          `Req 17 Violation (HTTP 403): Merchant "${merchantId}" does not own token "${token}"`
        ),
        { statusCode: 403 }
      );
    }
    return row;
  }

  /**
   * Requirement 17: Lists saved card tokens for `(merchantId, customerReference)`.
   */
  public listCustomerSavedTokens(
    merchantId: string,
    customerReference: string
  ): PublicTokenMetadata[] {
    return this.vaultDb
      .prepare(
        `SELECT token, card_fingerprint, network, issuer_bank, bin6, last_four, expiry, merchant_id, customer_reference, created_at
         FROM vault_tokens
         WHERE merchant_id = ? AND customer_reference = ?
         ORDER BY created_at DESC`
      )
      .all(merchantId, customerReference) as unknown as PublicTokenMetadata[];
  }

  /**
   * Lists tokens for a merchant matching a vault-keyed `card_fingerprint` (duplicate/velocity checks).
   */
  public findTokensByFingerprint(
    merchantId: string,
    cardFingerprint: string
  ): PublicTokenMetadata[] {
    return this.vaultDb
      .prepare(
        `SELECT token, card_fingerprint, network, issuer_bank, bin6, last_four, expiry, merchant_id, customer_reference, created_at
         FROM vault_tokens
         WHERE merchant_id = ? AND card_fingerprint = ?
         ORDER BY created_at DESC`
      )
      .all(merchantId, cardFingerprint) as unknown as PublicTokenMetadata[];
  }

  public deleteToken(token: string, merchantId: string): boolean {
    const res = this.vaultDb
      .prepare(`DELETE FROM vault_tokens WHERE token = ? AND merchant_id = ?`)
      .run(token, merchantId);
    return res.changes > 0;
  }

  /**
   * Tokens per key id and each key's share of the NIST random-IV limit; see `vault-key-rotation.ts`.
   */
  public keyUsage(): VaultKeyUsage[] {
    return vaultKeyUsage(this.vaultDb, this.keyring);
  }

  /**
   * Re-seals up to `batchSize` tokens onto the active key; see `vault-key-rotation.ts`.
   */
  public rewrapToActiveKey(batchSize = 500): { rewrapped: number; remaining: number } {
    return rewrapToActiveKey(this.vaultDb, this.keyring, batchSize);
  }
}
