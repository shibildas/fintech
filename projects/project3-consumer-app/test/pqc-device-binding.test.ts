import test from "node:test";
import assert from "node:assert/strict";
import {
  generateDeviceEd25519KeyPair,
  generateHybridDeviceKeyPair,
  signDevicePayload,
  signHybridDevicePayload,
} from "@fintech/core";
import { ConsumerPspBackend } from "../src/psp-backend.ts";

test("Project 3 Crypto-Agile Device Binding: classical Ed25519 -> hybrid Ed25519+ML-DSA-65 with downgrade defense", () => {
  const psp = new ConsumerPspBackend(":memory:");
  const now = new Date("2026-12-05T10:00:00.000Z");

  const { customer, mockSmsOtp } = psp.signup({
    mobileNumber: "9876543210",
    fullName: "Aarav Sharma",
    now,
  });
  psp.verifySmsOtp("9876543210", mockSmsOtp);

  // 1. Classical Ed25519 device binding remains 100% backward compatible
  const legacyKeys = generateDeviceEd25519KeyPair();
  const legacyBind = psp.bindDevice({
    customerId: customer.id,
    deviceId: "dev_legacy_ed25519",
    publicKeyPem: legacyKeys.publicKeyPem,
    deviceModel: "Pixel 7",
    now,
  });
  assert.equal(legacyBind.device.key_algorithm, "ed25519");
  assert.equal(legacyBind.device.pq_public_key_pem, null);

  const legacyPayload = JSON.stringify({ action: "PAY", amountPaise: 10_000 });
  const legacySig = signDevicePayload({
    deviceId: "dev_legacy_ed25519",
    timestampMs: now.getTime(),
    nonce: "legacy-nonce-0001",
    payload: legacyPayload,
    privateKeyPem: legacyKeys.privateKeyPem,
  });
  const legacyVerified = psp.verifyDeviceSignedRequest({
    deviceId: "dev_legacy_ed25519",
    timestampMs: now.getTime(),
    nonce: "legacy-nonce-0001",
    payload: legacyPayload,
    signatureBase64: legacySig,
    now,
  });
  assert.equal(legacyVerified.device.device_id, "dev_legacy_ed25519");

  // 2. Reject invalid ML-DSA-65 public key when binding hybrid algorithm
  assert.throws(
    () =>
      psp.bindDevice({
        customerId: customer.id,
        deviceId: "dev_bad_pqc",
        publicKeyPem: legacyKeys.publicKeyPem,
        keyAlgorithm: "ed25519+ml-dsa-65",
        pqPublicKeyPem: legacyKeys.publicKeyPem, // Wrong key type!
        deviceModel: "Pixel 10 Pro",
        now,
      }),
    /Valid ML-DSA-65 public key PEM is required/
  );

  // 3. Upgrade to hybrid Ed25519 + ML-DSA-65 device (triggers takeover retirement + 24h cooling cap)
  const hybridKeys = generateHybridDeviceKeyPair();
  const t2 = new Date(now.getTime() + 10_000);
  const hybridBind = psp.bindDevice({
    customerId: customer.id,
    deviceId: "dev_hybrid_pqc_01",
    publicKeyPem: hybridKeys.classicalPublicKeyPem,
    keyAlgorithm: "ed25519+ml-dsa-65",
    pqPublicKeyPem: hybridKeys.pqPublicKeyPem,
    deviceModel: "Pixel 10 Pro",
    now: t2,
  });

  assert.equal(hybridBind.retiredPreviousDeviceId, "dev_legacy_ed25519");
  assert.ok(hybridBind.newDeviceCoolingUntil);
  assert.equal(hybridBind.device.key_algorithm, "ed25519+ml-dsa-65");

  // 4. Valid hybrid Ed25519 + ML-DSA-65 signed request succeeds
  const payPayload = JSON.stringify({ action: "PAY", amountPaise: 50_000 });
  const hybridSig = signHybridDevicePayload({
    deviceId: "dev_hybrid_pqc_01",
    timestampMs: t2.getTime(),
    nonce: "hybrid-nonce-0001",
    payload: payPayload,
    classicalPrivateKeyPem: hybridKeys.classicalPrivateKeyPem,
    pqPrivateKeyPem: hybridKeys.pqPrivateKeyPem,
  });

  const verified = psp.verifyDeviceSignedRequest({
    deviceId: "dev_hybrid_pqc_01",
    timestampMs: t2.getTime(),
    nonce: "hybrid-nonce-0001",
    payload: payPayload,
    signatureBase64: hybridSig.signatureBase64,
    pqSignatureBase64: hybridSig.pqSignatureBase64,
    now: t2,
  });
  assert.equal(verified.device.key_algorithm, "ed25519+ml-dsa-65");

  // 5. Downgrade attack (sending only classical Ed25519 signature) is rejected with 401
  const t3 = new Date(t2.getTime() + 1_000);
  const classicalOnlySig = signDevicePayload({
    deviceId: "dev_hybrid_pqc_01",
    timestampMs: t3.getTime(),
    nonce: "hybrid-nonce-0002",
    payload: payPayload,
    privateKeyPem: hybridKeys.classicalPrivateKeyPem,
  });

  assert.throws(
    () =>
      psp.verifyDeviceSignedRequest({
        deviceId: "dev_hybrid_pqc_01",
        timestampMs: t3.getTime(),
        nonce: "hybrid-nonce-0002",
        payload: payPayload,
        signatureBase64: classicalOnlySig,
        now: t3,
      }),
    /downgrade rejected/i
  );

  // 6. Tampered ML-DSA-65 signature with valid Ed25519 signature is rejected with 401
  const t4 = new Date(t3.getTime() + 1_000);
  const hybridSig2 = signHybridDevicePayload({
    deviceId: "dev_hybrid_pqc_01",
    timestampMs: t4.getTime(),
    nonce: "hybrid-nonce-0003",
    payload: payPayload,
    classicalPrivateKeyPem: hybridKeys.classicalPrivateKeyPem,
    pqPrivateKeyPem: hybridKeys.pqPrivateKeyPem,
  });
  const tamperedPq = Buffer.from(hybridSig2.pqSignatureBase64, "base64");
  tamperedPq[5] ^= 0xff;

  assert.throws(
    () =>
      psp.verifyDeviceSignedRequest({
        deviceId: "dev_hybrid_pqc_01",
        timestampMs: t4.getTime(),
        nonce: "hybrid-nonce-0003",
        payload: payPayload,
        signatureBase64: hybridSig2.signatureBase64,
        pqSignatureBase64: tamperedPq.toString("base64"),
        now: t4,
      }),
    /Invalid hybrid Ed25519\+ML-DSA-65 device signature/
  );
});
