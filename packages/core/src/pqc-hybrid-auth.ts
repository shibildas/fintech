import crypto from "node:crypto";
import {
  generateDeviceEd25519KeyPair,
  signDevicePayload,
  verifyDeviceSignature,
} from "./dsa-device-auth.ts";

/**
 * Post-Quantum Hybrid Crypto-Agility Primitives (Node 24 Native OpenSSL 3.5)
 *
 * Implements NIST-standardized hybrid cryptography with zero external dependencies:
 * 1. Hybrid Device Signatures: Ed25519 + ML-DSA-65 (NIST FIPS 204)
 *    - Enforces AND-composition: both classical and post-quantum signatures must verify.
 *    - Prevents downgrade attacks when paired with server-stored `key_algorithm`.
 * 2. Hybrid Key Encapsulation: X25519 + ML-KEM-768 (NIST FIPS 203) -> HKDF-SHA256
 *    - Protects vaulted keys and sensitive envelopes against "Harvest Now, Decrypt Later".
 */

export type DeviceKeyAlgorithm = "ed25519" | "ed25519+ml-dsa-65";

export const SUPPORTED_DEVICE_KEY_ALGORITHMS: ReadonlyArray<DeviceKeyAlgorithm> = [
  "ed25519",
  "ed25519+ml-dsa-65",
];

export interface HybridDeviceKeyPairPem {
  algorithm: "ed25519+ml-dsa-65";
  classicalPublicKeyPem: string;
  classicalPrivateKeyPem: string;
  pqPublicKeyPem: string;
  pqPrivateKeyPem: string;
}

export interface HybridSignatureEnvelope {
  algorithm: "ed25519+ml-dsa-65";
  signatureBase64: string;
  pqSignatureBase64: string;
}

export interface HybridKemKeyPairPem {
  algorithm: "x25519+ml-kem-768";
  x25519PublicKeyPem: string;
  x25519PrivateKeyPem: string;
  mlKemPublicKeyPem: string;
  mlKemPrivateKeyPem: string;
}

export interface HybridKemEncapsulation {
  algorithm: "x25519+ml-kem-768";
  ephemeralX25519PublicKeyPem: string;
  mlKemCiphertextBase64: string;
  sharedSecret: Buffer;
}

const PQ_SIGNATURE_DOMAIN_PREFIX = "pqc-ml-dsa-65:";
const HYBRID_KEM_INFO = Buffer.from("fintech-hybrid-x25519-ml-kem-768-v1", "utf8");

/**
 * Generates a paired classical Ed25519 + NIST FIPS 204 ML-DSA-65 device key pair.
 */
export function generateHybridDeviceKeyPair(): HybridDeviceKeyPairPem {
  const ed25519 = generateDeviceEd25519KeyPair();
  const mlDsa = crypto.generateKeyPairSync("ml-dsa-65");
  return {
    algorithm: "ed25519+ml-dsa-65",
    classicalPublicKeyPem: ed25519.publicKeyPem,
    classicalPrivateKeyPem: ed25519.privateKeyPem,
    pqPublicKeyPem: mlDsa.publicKey.export({ type: "spki", format: "pem" }).toString(),
    pqPrivateKeyPem: mlDsa.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/**
 * Signs a canonical device request with both Ed25519 and ML-DSA-65.
 */
export function signHybridDevicePayload(params: {
  deviceId: string;
  timestampMs: number;
  nonce: string;
  payload: string;
  classicalPrivateKeyPem: string;
  pqPrivateKeyPem: string;
}): HybridSignatureEnvelope {
  const signatureBase64 = signDevicePayload({
    deviceId: params.deviceId,
    timestampMs: params.timestampMs,
    nonce: params.nonce,
    payload: params.payload,
    privateKeyPem: params.classicalPrivateKeyPem,
  });

  const pqMessage = `${PQ_SIGNATURE_DOMAIN_PREFIX}${params.deviceId}:${params.timestampMs}:${params.nonce}:${params.payload}`;
  const pqSig = crypto.sign(null, Buffer.from(pqMessage, "utf8"), params.pqPrivateKeyPem);

  return {
    algorithm: "ed25519+ml-dsa-65",
    signatureBase64,
    pqSignatureBase64: pqSig.toString("base64"),
  };
}

/**
 * Verifies a hybrid Ed25519 + ML-DSA-65 signature envelope using strict AND-composition.
 * Returns true only if BOTH the classical Ed25519 signature and the ML-DSA-65 signature pass.
 */
export function verifyHybridDeviceSignature(params: {
  deviceId: string;
  timestampMs: number;
  nonce: string;
  payload: string;
  signatureBase64: string;
  pqSignatureBase64: string;
  classicalPublicKeyPem: string;
  pqPublicKeyPem: string;
}): boolean {
  if (!params.signatureBase64 || !params.pqSignatureBase64 || !params.pqPublicKeyPem) {
    return false;
  }

  const classicalValid = verifyDeviceSignature({
    deviceId: params.deviceId,
    timestampMs: params.timestampMs,
    nonce: params.nonce,
    payload: params.payload,
    signatureBase64: params.signatureBase64,
    publicKeyPem: params.classicalPublicKeyPem,
  });
  if (!classicalValid) {
    return false;
  }

  try {
    const pqMessage = `${PQ_SIGNATURE_DOMAIN_PREFIX}${params.deviceId}:${params.timestampMs}:${params.nonce}:${params.payload}`;
    return crypto.verify(
      null,
      Buffer.from(pqMessage, "utf8"),
      params.pqPublicKeyPem,
      Buffer.from(params.pqSignatureBase64, "base64")
    );
  } catch {
    return false;
  }
}

/**
 * Validates that a PEM string is a parseable ML-DSA-65 public key before binding.
 */
export function isValidMlDsa65PublicKeyPem(pem: string): boolean {
  try {
    const keyObj = crypto.createPublicKey(pem);
    return keyObj.asymmetricKeyType === "ml-dsa-65";
  } catch {
    return false;
  }
}

/**
 * Generates a paired X25519 + NIST FIPS 203 ML-KEM-768 key pair for hybrid key exchange.
 */
export function generateHybridKemKeyPair(): HybridKemKeyPairPem {
  const x25519 = crypto.generateKeyPairSync("x25519");
  const mlKem = crypto.generateKeyPairSync("ml-kem-768");
  return {
    algorithm: "x25519+ml-kem-768",
    x25519PublicKeyPem: x25519.publicKey.export({ type: "spki", format: "pem" }).toString(),
    x25519PrivateKeyPem: x25519.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    mlKemPublicKeyPem: mlKem.publicKey.export({ type: "spki", format: "pem" }).toString(),
    mlKemPrivateKeyPem: mlKem.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/**
 * Encapsulates a 32-byte hybrid shared secret using X25519 ECDH + ML-KEM-768 + HKDF-SHA256.
 */
export function encapsulateHybridSecret(recipient: {
  x25519PublicKeyPem: string;
  mlKemPublicKeyPem: string;
}): HybridKemEncapsulation {
  const ephemeralX25519 = crypto.generateKeyPairSync("x25519");
  const ecdhSecret = crypto.diffieHellman({
    privateKey: ephemeralX25519.privateKey,
    publicKey: crypto.createPublicKey(recipient.x25519PublicKeyPem),
  });

  const { sharedKey: kemSecret, ciphertext } = crypto.encapsulate(
    crypto.createPublicKey(recipient.mlKemPublicKeyPem)
  );

  const ikm = Buffer.concat([ecdhSecret, kemSecret]);
  const sharedSecret = Buffer.from(
    crypto.hkdfSync("sha256", ikm, Buffer.alloc(0), HYBRID_KEM_INFO, 32)
  );

  return {
    algorithm: "x25519+ml-kem-768",
    ephemeralX25519PublicKeyPem: ephemeralX25519.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    mlKemCiphertextBase64: ciphertext.toString("base64"),
    sharedSecret,
  };
}

/**
 * Decapsulates the 32-byte hybrid shared secret on the recipient side.
 */
export function decapsulateHybridSecret(params: {
  x25519PrivateKeyPem: string;
  mlKemPrivateKeyPem: string;
  ephemeralX25519PublicKeyPem: string;
  mlKemCiphertextBase64: string;
}): Buffer {
  const ecdhSecret = crypto.diffieHellman({
    privateKey: crypto.createPrivateKey(params.x25519PrivateKeyPem),
    publicKey: crypto.createPublicKey(params.ephemeralX25519PublicKeyPem),
  });

  const kemSecret = crypto.decapsulate(
    crypto.createPrivateKey(params.mlKemPrivateKeyPem),
    Buffer.from(params.mlKemCiphertextBase64, "base64")
  );

  const ikm = Buffer.concat([ecdhSecret, kemSecret]);
  return Buffer.from(crypto.hkdfSync("sha256", ikm, Buffer.alloc(0), HYBRID_KEM_INFO, 32));
}
