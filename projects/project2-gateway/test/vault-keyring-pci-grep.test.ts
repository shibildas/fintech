import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "@fintech/core";
import {
  TokenVaultService,
  VaultKeyring,
  LEGACY_KEY_ID,
  runPciGrepTest,
  panPattern,
  captureProcessOutput,
} from "../src/index.ts";

const ADAPTER = "INTERNAL_ACQUIRER_ADAPTER_SECRET_KEY";
const hexKey = () => crypto.randomBytes(32).toString("hex");
const vaultLocation = (tag: string) =>
  path.join(os.tmpdir(), `vault-${tag}-${process.pid}-${Date.now()}`);

describe("Vault keyring — key ids, rotation and NIST IV budget", () => {
  it("seals under the active key id and opens by the stored key id", () => {
    const ring = new VaultKeyring({ k1: hexKey(), k2: hexKey() }, "k1");
    const sealed = ring.seal("4111111111111111");
    assert.equal(sealed.keyId, "k1");
    assert.equal(sealed.ivHex.length, 24);
    assert.equal(ring.open(sealed), "4111111111111111");
    assert.throws(() => ring.open({ ...sealed, keyId: "k2" }), /unable to authenticate|auth/i);
    assert.throws(() => ring.open({ ...sealed, keyId: "k9" }), /"k9" is not loaded/);
  });

  it("parses VAULT_KEYS / VAULT_ACTIVE_KEY_ID and rejects bad config", () => {
    const [a, b] = [hexKey(), hexKey()];
    const ring = VaultKeyring.fromEnv({ VAULT_KEYS: `k1:${a}, k2:${b}` });
    assert.deepEqual(ring.keyIds(), ["k1", "k2"]);
    assert.equal(ring.activeKeyId, "k2", "defaults to the last key listed");
    assert.equal(
      VaultKeyring.fromEnv({ VAULT_KEYS: `k1:${a},k2:${b}`, VAULT_ACTIVE_KEY_ID: "k1" })
        .activeKeyId,
      "k1"
    );
    assert.equal(VaultKeyring.fromEnv({}).activeKeyId, LEGACY_KEY_ID);
    assert.throws(() => VaultKeyring.fromEnv({ VAULT_KEYS: "k1:abcd" }), /32 bytes/);
    assert.throws(() => VaultKeyring.fromEnv({ VAULT_KEYS: a }), /id:hexkey/);
    assert.throws(() => new VaultKeyring({ k1: a }, "k2"), /not in the keyring/);
  });

  it("rotates keys: old tokens still detokenize, re-wrap drains the old key, then it can be dropped", () => {
    const location = vaultLocation("rotate");
    const [k1, k2] = [hexKey(), hexKey()];
    const before = new TokenVaultService({
      dbPath: location,
      keyring: new VaultKeyring({ k1 }),
    });
    const tokens = ["4111111111110001", "5555555555550002", "4242424242420003"].map(
      (cardNumber) => before.tokenize({ cardNumber, expiry: "12/29", merchantId: "m1" }).token
    );
    before.vaultDb.close();

    const rotated = new TokenVaultService({
      dbPath: location,
      keyring: new VaultKeyring({ k1, k2 }, "k2"),
    });
    rotated.tokenize({ cardNumber: "4111111111110004", expiry: "12/29", merchantId: "m1" });
    const usage = Object.fromEntries(rotated.keyUsage().map((u) => [u.keyId, u]));
    assert.equal(usage.k1.tokens, 3);
    assert.equal(usage.k2.tokens, 1);
    assert.equal(usage.k2.active, true);
    assert.ok(usage.k1.fractionOfNistLimit < 1e-6);

    assert.deepEqual(rotated.rewrapToActiveKey(2), { rewrapped: 2, remaining: 1 });
    assert.deepEqual(rotated.rewrapToActiveKey(), { rewrapped: 1, remaining: 0 });
    rotated.vaultDb.close();

    const k2Only = new TokenVaultService({ dbPath: location, keyring: new VaultKeyring({ k2 }) });
    const pans = tokens.map(
      (token) =>
        k2Only.detokenize({ token, merchantId: "m1", adapterCredential: ADAPTER }).cardNumber
    );
    assert.deepEqual(pans, ["4111111111110001", "5555555555550002", "4242424242420003"]);
    k2Only.vaultDb.exec(`DROP SCHEMA "${k2Only.vaultDb.schema}" CASCADE`);
    k2Only.vaultDb.close();
  });

  it("migrates a pre-key-id vault table: existing rows are tagged k0 and still decrypt", () => {
    const location = vaultLocation("legacy");
    const legacyKey = hexKey();
    const db = openDatabase(location, { role: "vault" });
    db.exec(`CREATE TABLE vault_tokens (
      token TEXT PRIMARY KEY, encrypted_card_hex TEXT NOT NULL, iv_hex TEXT NOT NULL,
      auth_tag_hex TEXT NOT NULL, network TEXT NOT NULL, issuer_bank TEXT NOT NULL,
      bin6 TEXT NOT NULL, last_four TEXT NOT NULL, expiry TEXT NOT NULL,
      merchant_id TEXT NOT NULL, customer_reference TEXT, created_at TEXT NOT NULL)`);
    const sealed = VaultKeyring.single(legacyKey).seal("4111111111119999");
    db.prepare(
      `INSERT INTO vault_tokens VALUES (?, ?, ?, ?, 'VISA', 'HDFC', '411111', '9999', '12/29', 'm1', NULL, ?)`
    ).run("tok_legacy", sealed.ciphertextHex, sealed.ivHex, sealed.authTagHex, "2026-01-01");
    db.close();

    const vault = new TokenVaultService({ dbPath: location, encryptionKeyHex: legacyKey });
    const out = vault.detokenize({
      token: "tok_legacy",
      merchantId: "m1",
      adapterCredential: ADAPTER,
    });
    assert.equal(out.cardNumber, "4111111111119999");
    assert.deepEqual(
      vault.keyUsage().map((u) => [u.keyId, u.tokens]),
      [[LEGACY_KEY_ID, 1]]
    );
    vault.vaultDb.exec(`DROP SCHEMA "${vault.vaultDb.schema}" CASCADE`);
    vault.vaultDb.close();
  });
});

describe("PCI grep test — separators and process output", () => {
  it("matches PANs written with spaces or dashes, but not inside longer digit runs", () => {
    const re = panPattern("4111111111111111");
    assert.ok(re.test("card=4111 1111 1111 1111"));
    assert.ok(re.test("card=4111-1111-1111-1111"));
    assert.ok(re.test('{"pan":"4111111111111111"}'));
    assert.ok(!re.test("ref 94111111111111111"));
    assert.ok(!re.test("411111******1111"));
  });

  it("flags a PAN that reached stdout via console.log", () => {
    const vault = new TokenVaultService();
    const gatewayDb = openDatabase(":memory:");
    const pan = "4111111111112222";
    vault.tokenize({ cardNumber: pan, expiry: "12/29", merchantId: "m1" });

    const output = captureProcessOutput();
    console.log(`debug body: {"cardNumber":"4111 1111 1111 2222"}`);
    const processOutput = output.stop();

    const clean = runPciGrepTest({
      gatewayDb,
      vaultDb: vault.vaultDb,
      structuredLogs: [{ last_four: "2222" }],
      rawPansUsed: [pan],
    });
    assert.equal(clean.passed, true, "without stdout the leak is invisible");

    const audit = runPciGrepTest({
      gatewayDb,
      vaultDb: vault.vaultDb,
      structuredLogs: [],
      rawPansUsed: [pan],
      processOutput,
    });
    assert.equal(audit.passed, false);
    assert.deepEqual(audit.leaksFound, [`Process stdout/stderr leaked raw PAN ${pan}`]);
    gatewayDb.close();
    vault.vaultDb.close();
  });
});
