import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { TokenVaultService } from "../src/token-vault.ts";
import { VaultKeyring } from "../src/vault-keyring.ts";

test("TokenVaultService computes deterministic vault-keyed HMAC-SHA256 PAN fingerprints across key rotations", () => {
  const k1 = "1111111111111111111111111111111111111111111111111111111111111111";
  const k2 = "2222222222222222222222222222222222222222222222222222222222222222";
  const hmacSecretA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const hmacSecretB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  const keyring = new VaultKeyring({ k1, k2 }, "k1");
  const vaultA = new TokenVaultService({ keyring, hmacFingerprintKeyHex: hmacSecretA });
  const vaultB = new TokenVaultService({ keyring, hmacFingerprintKeyHex: hmacSecretB });

  const pan = "4111111111114242";
  const rawSha256 = crypto.createHash("sha256").update(pan).digest("hex");

  const tok1 = vaultA.tokenize({
    cardNumber: pan,
    expiry: "12/29",
    merchantId: "m_acme",
    customerReference: "cust_1",
  });
  const tok2 = vaultA.tokenize({
    cardNumber: pan,
    expiry: "12/29",
    merchantId: "m_acme",
    customerReference: "cust_2",
  });

  // 1. Same PAN produces identical HMAC fingerprint across distinct tokens
  assert.equal(tok1.card_fingerprint, tok2.card_fingerprint);
  assert.match(tok1.card_fingerprint, /^fp_[a-f0-9]{32}$/);
  assert.notEqual(tok1.token, tok2.token);

  // 2. Fingerprint is NOT a raw SHA-256(PAN) and changes when the vault HMAC key changes
  assert.equal(tok1.card_fingerprint.includes(rawSha256.slice(0, 16)), false);
  const tokOtherKey = vaultB.tokenize({
    cardNumber: pan,
    expiry: "12/29",
    merchantId: "m_acme",
  });
  assert.notEqual(tok1.card_fingerprint, tokOtherKey.card_fingerprint);

  // 3. Merchant-scoped fingerprint lookup supports duplicate/velocity checks with tenant isolation
  vaultA.tokenize({ cardNumber: pan, expiry: "12/29", merchantId: "m_other" });
  const acmeMatches = vaultA.findTokensByFingerprint("m_acme", tok1.card_fingerprint);
  assert.equal(acmeMatches.length, 2);
  assert.equal(
    acmeMatches.every((m) => m.merchant_id === "m_acme"),
    true
  );

  // 4. Fingerprint survives AES-256-GCM key rotation cleanly
  const rotatedKeyring = new VaultKeyring({ k1, k2 }, "k2");
  const vaultRotated = new TokenVaultService({
    keyring: rotatedKeyring,
    hmacFingerprintKeyHex: hmacSecretA,
  });
  const tok3 = vaultRotated.tokenize({
    cardNumber: pan,
    expiry: "12/29",
    merchantId: "m_acme",
  });
  assert.equal(tok3.card_fingerprint, tok1.card_fingerprint);
});
