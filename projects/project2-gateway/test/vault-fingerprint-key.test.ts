import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { TokenVaultService } from "../src/token-vault.ts";
import { VaultKeyring } from "../src/vault-keyring.ts";
import { parseFingerprintKey, resolveFingerprintKey } from "../src/vault-fingerprint.ts";

const hexKey = () => crypto.randomBytes(32).toString("hex");
const vaultLocation = (tag: string) =>
  path.join(os.tmpdir(), `vault-fp-${tag}-${crypto.randomBytes(4).toString("hex")}`);
const PAN = "4242424242424242";

describe("Vault fingerprint key", () => {
  it("reads VAULT_FINGERPRINT_KEY as hex or base64 and rejects other lengths", () => {
    const key = crypto.randomBytes(32);
    assert.deepEqual(
      resolveFingerprintKey(undefined, { VAULT_FINGERPRINT_KEY: key.toString("hex") }),
      key
    );
    assert.deepEqual(
      resolveFingerprintKey(undefined, { VAULT_FINGERPRINT_KEY: key.toString("base64") }),
      key
    );
    assert.throws(() => parseFingerprintKey("abcd"), /32 bytes/);
  });

  it("uses the env key, so fingerprints differ from the public development key", () => {
    const keyring = new VaultKeyring({ k1: hexKey() });
    const devVault = new TokenVaultService({ keyring });
    const previous = process.env.VAULT_FINGERPRINT_KEY;
    process.env.VAULT_FINGERPRINT_KEY = hexKey();
    try {
      const envVault = new TokenVaultService({ keyring });
      assert.notEqual(envVault.computeCardFingerprint(PAN), devVault.computeCardFingerprint(PAN));
    } finally {
      if (previous === undefined) delete process.env.VAULT_FINGERPRINT_KEY;
      else process.env.VAULT_FINGERPRINT_KEY = previous;
    }
  });

  it("backfills blank fingerprints and recomputes them when the key changes", () => {
    const location = vaultLocation("backfill");
    const keyring = new VaultKeyring({ k1: hexKey() });
    const [keyA, keyB] = [hexKey(), hexKey()];

    const first = new TokenVaultService({ dbPath: location, keyring, hmacFingerprintKeyHex: keyA });
    const { token } = first.tokenize({ cardNumber: PAN, expiry: "12/29", merchantId: "m1" });
    first.vaultDb
      .prepare(`UPDATE vault_tokens SET card_fingerprint = '', fingerprint_kcv = ''`)
      .run();
    first.vaultDb.close();

    const reopened = new TokenVaultService({
      dbPath: location,
      keyring,
      hmacFingerprintKeyHex: keyA,
    });
    const fpA = reopened.computeCardFingerprint(PAN);
    assert.deepEqual(
      reopened.findTokensByFingerprint("m1", fpA).map((t) => t.token),
      [token]
    );
    reopened.vaultDb.close();

    const rotated = new TokenVaultService({
      dbPath: location,
      keyring,
      hmacFingerprintKeyHex: keyB,
    });
    const fpB = rotated.computeCardFingerprint(PAN);
    assert.notEqual(fpA, fpB);
    assert.equal(rotated.findTokensByFingerprint("m1", fpA).length, 0);
    assert.equal(rotated.findTokensByFingerprint("m1", fpB).length, 1);
    rotated.vaultDb.close();
  });

  it("skips a token that cannot be decrypted instead of failing startup", () => {
    const location = vaultLocation("corrupt");
    const keyring = new VaultKeyring({ k1: hexKey() });
    const first = new TokenVaultService({
      dbPath: location,
      keyring,
      hmacFingerprintKeyHex: hexKey(),
    });
    const good = first.tokenize({ cardNumber: PAN, expiry: "12/29", merchantId: "m1" }).token;
    const bad = first.tokenize({
      cardNumber: "5555555555554444",
      expiry: "12/29",
      merchantId: "m1",
    }).token;
    first.vaultDb
      .prepare(`UPDATE vault_tokens SET auth_tag_hex = ? WHERE token = ?`)
      .run("00".repeat(16), bad);
    first.vaultDb.close();

    const reopened = new TokenVaultService({
      dbPath: location,
      keyring,
      hmacFingerprintKeyHex: hexKey(),
    });
    const fp = reopened.computeCardFingerprint(PAN);
    assert.deepEqual(
      reopened.findTokensByFingerprint("m1", fp).map((t) => t.token),
      [good]
    );
    reopened.vaultDb.close();
  });
});
