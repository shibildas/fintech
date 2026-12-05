import test from "node:test";
import assert from "node:assert/strict";
import {
  decapsulateHybridSecret,
  encapsulateHybridSecret,
  generateDeviceEd25519KeyPair,
  generateHybridDeviceKeyPair,
  generateHybridKemKeyPair,
  isValidMlDsa65PublicKeyPem,
  signHybridDevicePayload,
  verifyHybridDeviceSignature,
} from "../src/index.ts";

test("Hybrid Ed25519 + ML-DSA-65 signing verifies valid envelopes and rejects single-leg tampering", () => {
  const keys = generateHybridDeviceKeyPair();
  assert.equal(keys.algorithm, "ed25519+ml-dsa-65");
  assert.equal(isValidMlDsa65PublicKeyPem(keys.pqPublicKeyPem), true);
  assert.equal(isValidMlDsa65PublicKeyPem(keys.classicalPublicKeyPem), false);
  assert.equal(isValidMlDsa65PublicKeyPem("not-a-pem"), false);

  const req = {
    deviceId: "dev_pqc_01",
    timestampMs: 1_765_000_000_000,
    nonce: "nonce-pqc-123456",
    payload: JSON.stringify({ toVpa: "merchant@okaxis", amountPaise: 25_000 }),
  };

  const envelope = signHybridDevicePayload({
    ...req,
    classicalPrivateKeyPem: keys.classicalPrivateKeyPem,
    pqPrivateKeyPem: keys.pqPrivateKeyPem,
  });

  // Real NIST FIPS 204 ML-DSA-65 signature is 3309 bytes
  assert.equal(Buffer.from(envelope.pqSignatureBase64, "base64").length, 3309);

  assert.equal(
    verifyHybridDeviceSignature({
      ...req,
      signatureBase64: envelope.signatureBase64,
      pqSignatureBase64: envelope.pqSignatureBase64,
      classicalPublicKeyPem: keys.classicalPublicKeyPem,
      pqPublicKeyPem: keys.pqPublicKeyPem,
    }),
    true
  );

  // Tamper classical Ed25519 signature -> must fail AND-composition
  const badEd25519 = Buffer.from(envelope.signatureBase64, "base64");
  badEd25519[0] ^= 0xff;
  assert.equal(
    verifyHybridDeviceSignature({
      ...req,
      signatureBase64: badEd25519.toString("base64"),
      pqSignatureBase64: envelope.pqSignatureBase64,
      classicalPublicKeyPem: keys.classicalPublicKeyPem,
      pqPublicKeyPem: keys.pqPublicKeyPem,
    }),
    false
  );

  // Tamper post-quantum ML-DSA-65 signature -> must fail AND-composition
  const badPq = Buffer.from(envelope.pqSignatureBase64, "base64");
  badPq[0] ^= 0xff;
  assert.equal(
    verifyHybridDeviceSignature({
      ...req,
      signatureBase64: envelope.signatureBase64,
      pqSignatureBase64: badPq.toString("base64"),
      classicalPublicKeyPem: keys.classicalPublicKeyPem,
      pqPublicKeyPem: keys.pqPublicKeyPem,
    }),
    false
  );

  // Tamper payload -> must fail
  assert.equal(
    verifyHybridDeviceSignature({
      ...req,
      payload: JSON.stringify({ toVpa: "attacker@okaxis", amountPaise: 25_000 }),
      signatureBase64: envelope.signatureBase64,
      pqSignatureBase64: envelope.pqSignatureBase64,
      classicalPublicKeyPem: keys.classicalPublicKeyPem,
      pqPublicKeyPem: keys.pqPublicKeyPem,
    }),
    false
  );

  // Classical-only Ed25519 key cannot masquerade as ML-DSA-65
  const edOnly = generateDeviceEd25519KeyPair();
  assert.equal(isValidMlDsa65PublicKeyPem(edOnly.publicKeyPem), false);
});

test("Hybrid X25519 + ML-KEM-768 encapsulation derives matching 32-byte shared secrets", () => {
  const recipient = generateHybridKemKeyPair();
  assert.equal(recipient.algorithm, "x25519+ml-kem-768");

  const encap = encapsulateHybridSecret({
    x25519PublicKeyPem: recipient.x25519PublicKeyPem,
    mlKemPublicKeyPem: recipient.mlKemPublicKeyPem,
  });

  // Real NIST FIPS 203 ML-KEM-768 ciphertext is 1088 bytes
  assert.equal(Buffer.from(encap.mlKemCiphertextBase64, "base64").length, 1088);
  assert.equal(encap.sharedSecret.length, 32);

  const decapSecret = decapsulateHybridSecret({
    x25519PrivateKeyPem: recipient.x25519PrivateKeyPem,
    mlKemPrivateKeyPem: recipient.mlKemPrivateKeyPem,
    ephemeralX25519PublicKeyPem: encap.ephemeralX25519PublicKeyPem,
    mlKemCiphertextBase64: encap.mlKemCiphertextBase64,
  });

  assert.equal(encap.sharedSecret.equals(decapSecret), true);

  // Tampering with ML-KEM ciphertext must yield a different secret (IND-CCA2 implicit rejection)
  const tamperedCt = Buffer.from(encap.mlKemCiphertextBase64, "base64");
  tamperedCt[10] ^= 0x01;
  const tamperedSecret = decapsulateHybridSecret({
    x25519PrivateKeyPem: recipient.x25519PrivateKeyPem,
    mlKemPrivateKeyPem: recipient.mlKemPrivateKeyPem,
    ephemeralX25519PublicKeyPem: encap.ephemeralX25519PublicKeyPem,
    mlKemCiphertextBase64: tamperedCt.toString("base64"),
  });

  assert.equal(encap.sharedSecret.equals(tamperedSecret), false);
});
