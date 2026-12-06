import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {
  openDatabase,
  resolveDatabaseUrl,
  schemaForLocation,
  translateScript,
  translateStatement,
  DoubleEntryLedger,
} from "../src/index.ts";

test("translates SQLite idioms to PostgreSQL: placeholders, types, INSERT OR IGNORE, LIKE, quoted '?'", () => {
  assert.equal(
    translateStatement("SELECT * FROM t WHERE a = ? AND note = 'why?' AND b LIKE ?"),
    "SELECT * FROM t WHERE a = $1 AND note = 'why?' AND b ILIKE $2"
  );
  assert.equal(
    translateStatement("INSERT OR IGNORE INTO t (a) VALUES (?)"),
    "INSERT INTO t (a) VALUES ($1) ON CONFLICT DO NOTHING"
  );
  const ddl = translateScript(
    "CREATE TABLE x (id INTEGER PRIMARY KEY, amount_paise INTEGER NOT NULL, rate REAL); PRAGMA journal_mode = WAL;"
  );
  assert.match(ddl, /id BIGSERIAL PRIMARY KEY/);
  assert.match(ddl, /amount_paise BIGINT NOT NULL/);
  assert.match(ddl, /rate DOUBLE PRECISION/);
  assert.doesNotMatch(ddl, /PRAGMA/);
});

test("resolves DATABASE_URL / VAULT_DATABASE_URL and maps each database path to a stable schema", () => {
  const env = {
    DATABASE_URL: "postgres://a@db/main",
    VAULT_DATABASE_URL: "postgres://b@vault/pci",
  };
  assert.equal(resolveDatabaseUrl("primary", env), "postgres://a@db/main");
  assert.equal(resolveDatabaseUrl("vault", env), "postgres://b@vault/pci");
  assert.equal(
    resolveDatabaseUrl("vault", { DATABASE_URL: "postgres://a@db/main" }),
    "postgres://a@db/main"
  );

  const p = path.join(os.tmpdir(), "fintech", "p1-switch");
  assert.equal(schemaForLocation(p), schemaForLocation(p));
  assert.match(schemaForLocation(p), /^db_p1_switch_[0-9a-f]{10}$/);
  assert.notEqual(schemaForLocation(":memory:"), schemaForLocation(":memory:"));
});

test("append-only ledger triggers are enforced by PostgreSQL and amounts round-trip as exact integer paise", () => {
  const db = openDatabase();
  const ledger = new DoubleEntryLedger(db);
  ledger.createAccount({
    accountNumber: "ACC-PG-1",
    branchCode: "PGBANK0001",
    holderName: "Postgres Test",
    initialOpeningBalancePaise: 999_999_999_999,
  });
  assert.equal(ledger.getBalance("ACC-PG-1").available_balance_paise, 999_999_999_999);
  assert.throws(() => db.prepare("UPDATE postings SET amount_paise = 1").run(), /append-only/);
  assert.throws(() => db.prepare("DELETE FROM postings").run(), /append-only/);
  db.close();
});

test("a failed statement inside a transaction does not poison it, and ROLLBACK leaves zero partial rows", () => {
  const db = openDatabase();
  db.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
  db.exec("BEGIN IMMEDIATE");
  db.prepare("INSERT INTO kv (k, v) VALUES (?, ?)").run("a", 1);
  assert.throws(
    () => db.prepare("INSERT INTO kv (k, v) VALUES (?, ?)").run("a", 2),
    /duplicate key/
  );
  db.prepare("INSERT INTO kv (k, v) VALUES (?, ?)").run("b", 2);
  db.exec("COMMIT");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM kv").get() as { n: number }).n, 2);

  db.exec("BEGIN");
  db.prepare("INSERT INTO kv (k, v) VALUES (?, ?)").run("c", 3);
  db.exec("ROLLBACK");
  assert.equal(db.prepare("SELECT * FROM kv WHERE k = ?").get("c"), undefined);
  db.close();
});

test("writers to the same database are serialised across connections (BEGIN IMMEDIATE semantics)", () => {
  const location = path.join(os.tmpdir(), `pg-lock-${process.pid}-${Date.now()}`);
  const a = openDatabase(location);
  const b = openDatabase(location);
  a.exec("CREATE TABLE IF NOT EXISTS t (id TEXT PRIMARY KEY)");
  a.exec("BEGIN IMMEDIATE");
  const started = Date.now();
  assert.throws(() => b.exec("BEGIN IMMEDIATE"), /database is locked/);
  assert.ok(Date.now() - started >= 4_000, "second writer waits for the lock timeout");
  a.exec("COMMIT");
  b.exec("BEGIN IMMEDIATE");
  b.exec("COMMIT");
  a.exec("DROP TABLE t");
  a.close();
  b.close();
});

test("data persists across reconnects to the same database path (service restart)", () => {
  const location = path.join(os.tmpdir(), `pg-restart-${process.pid}-${Date.now()}`);
  const first = openDatabase(location);
  first.exec("CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  first.prepare("INSERT INTO notes (id, body) VALUES (?, ?)").run("n1", "survives restart");
  first.close();

  const second = openDatabase(location);
  assert.deepEqual(second.prepare("SELECT body FROM notes WHERE id = ?").get("n1"), {
    body: "survives restart",
  });
  second.exec(`DROP SCHEMA "${second.schema}" CASCADE`);
  second.close();
});
