import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createDatabaseAdapter,
  initCoreStorageSchema,
  isPostgresUrl,
  redactDatabaseUrl,
  resolveDatabaseConfig,
  translateSqliteToPostgresSql,
} from "../src/index.ts";

test("resolveDatabaseConfig selects SQLite by default and PostgreSQL when DATABASE_URL is set", () => {
  const fallback = resolveDatabaseConfig({ env: {}, sqlitePath: ":memory:" });
  assert.equal(fallback.dialect, "sqlite");
  assert.equal(fallback.redactedTarget, "sqlite://:memory:");

  const pgConfig = resolveDatabaseConfig({
    env: {
      DATABASE_URL: "postgresql://postgres:supersecret@db.example.supabase.co:5432/postgres",
    },
  });
  assert.equal(pgConfig.dialect, "postgres");
  assert.equal(
    pgConfig.redactedTarget,
    "postgresql://postgres:***@db.example.supabase.co:5432/postgres"
  );
  assert.equal(pgConfig.redactedTarget.includes("supersecret"), false);
  assert.deepEqual(pgConfig.ssl, { rejectUnauthorized: false });

  const vaultConfig = resolveDatabaseConfig({
    role: "vault",
    env: {
      DATABASE_URL: "postgresql://main:pw1@main.db:5432/app",
      VAULT_DATABASE_URL: "postgresql://vault:pw2@vault.db:5432/pci_vault",
    },
  });
  assert.equal(vaultConfig.dialect, "postgres");
  assert.equal(vaultConfig.redactedTarget, "postgresql://vault:***@vault.db:5432/pci_vault");
  assert.equal(
    redactDatabaseUrl("postgres://u:secret@host:5432/db"),
    "postgres://u:***@host:5432/db"
  );
});

test("translateSqliteToPostgresSql converts placeholders, DDL, and preserves quoted question marks", () => {
  assert.equal(translateSqliteToPostgresSql("PRAGMA journal_mode = WAL;"), "");

  const translatedSelect = translateSqliteToPostgresSql(
    "SELECT * FROM txns WHERE status = ? AND note = 'why?' AND amount_paise > ?"
  );
  assert.equal(
    translatedSelect,
    "SELECT * FROM txns WHERE status = $1 AND note = 'why?' AND amount_paise > $2"
  );

  const translatedInsert = translateSqliteToPostgresSql(
    "INSERT OR IGNORE INTO keys (id, val) VALUES (?, ?);"
  );
  assert.equal(
    translatedInsert,
    "INSERT INTO keys (id, val) VALUES ($1, $2) ON CONFLICT DO NOTHING"
  );

  const translatedDdl = translateSqliteToPostgresSql(
    "CREATE TABLE demo (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)"
  );
  assert.equal(translatedDdl, "CREATE TABLE demo (id BIGSERIAL PRIMARY KEY, name TEXT)");
});

test("SqliteDbAdapter enforces append-only ledger triggers and atomic transaction rollback", async () => {
  const db = createDatabaseAdapter({ env: {}, sqlitePath: ":memory:" });
  assert.equal(db.dialect, "sqlite");

  const health = await db.ping();
  assert.equal(health.ok, true);
  assert.equal(health.dialect, "sqlite");

  await initCoreStorageSchema(db);
  const nowIso = new Date().toISOString();

  await db.transaction(async (tx) => {
    await tx.execute(
      `INSERT INTO fintech_ledger_accounts (account_id, account_type, currency, created_at)
       VALUES (?, 'ASSET', 'INR', ?)`,
      ["acct_payer", nowIso]
    );
    await tx.execute(
      `INSERT INTO fintech_ledger_accounts (account_id, account_type, currency, created_at)
       VALUES (?, 'LIABILITY', 'INR', ?)`,
      ["acct_payee", nowIso]
    );
    await tx.execute(
      `INSERT INTO fintech_ledger_postings (posting_id, transaction_id, account_id, direction, amount_paise, created_at)
       VALUES (?, ?, ?, 'DEBIT', ?, ?)`,
      ["post_1", "txn_1", "acct_payer", 150_000, nowIso]
    );
    await tx.execute(
      `INSERT INTO fintech_ledger_postings (posting_id, transaction_id, account_id, direction, amount_paise, created_at)
       VALUES (?, ?, ?, 'CREDIT', ?, ?)`,
      ["post_2", "txn_1", "acct_payee", 150_000, nowIso]
    );
  });

  // Append-only trigger blocks UPDATE and DELETE
  await assert.rejects(
    () =>
      db.execute(`UPDATE fintech_ledger_postings SET amount_paise = ? WHERE posting_id = ?`, [
        1,
        "post_1",
      ]),
    /Append-only ledger postings cannot be updated or deleted/
  );
  await assert.rejects(
    () => db.execute(`DELETE FROM fintech_ledger_postings WHERE posting_id = ?`, ["post_1"]),
    /Append-only ledger postings cannot be updated or deleted/
  );

  // Atomic rollback leaves zero partial rows
  await assert.rejects(() =>
    db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO fintech_ledger_accounts (account_id, account_type, currency, created_at)
         VALUES (?, 'ASSET', 'INR', ?)`,
        ["acct_rolled_back", nowIso]
      );
      throw new Error("Simulated crash mid-transaction");
    })
  );

  const rolledBack = await db.get(
    `SELECT account_id FROM fintech_ledger_accounts WHERE account_id = ?`,
    ["acct_rolled_back"]
  );
  assert.equal(rolledBack, undefined);

  await db.close();
});

test(
  "Live PostgreSQL adapter via DATABASE_URL executes schema, transactions, and immutability triggers",
  { skip: !isPostgresUrl(process.env.DATABASE_URL) },
  async () => {
    const db = createDatabaseAdapter();
    assert.equal(db.dialect, "postgres");

    try {
      const health = await db.ping();
      assert.equal(health.ok, true);
      assert.equal(health.dialect, "postgres");
      assert.match(health.serverVersion, /PostgreSQL/i);

      await initCoreStorageSchema(db);

      const runId = crypto.randomBytes(4).toString("hex");
      const payerId = `pg_payer_${runId}`;
      const payeeId = `pg_payee_${runId}`;
      const txnId = `pg_txn_${runId}`;
      const debitPostId = `pg_post_d_${runId}`;
      const creditPostId = `pg_post_c_${runId}`;
      const nowIso = new Date().toISOString();

      await db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO fintech_ledger_accounts (account_id, account_type, currency, created_at)
           VALUES (?, 'ASSET', 'INR', ?)`,
          [payerId, nowIso]
        );
        await tx.execute(
          `INSERT INTO fintech_ledger_accounts (account_id, account_type, currency, created_at)
           VALUES (?, 'LIABILITY', 'INR', ?)`,
          [payeeId, nowIso]
        );
        await tx.execute(
          `INSERT INTO fintech_ledger_postings (posting_id, transaction_id, account_id, direction, amount_paise, created_at)
           VALUES (?, ?, ?, 'DEBIT', ?, ?)`,
          [debitPostId, txnId, payerId, 250_000, nowIso]
        );
        await tx.execute(
          `INSERT INTO fintech_ledger_postings (posting_id, transaction_id, account_id, direction, amount_paise, created_at)
           VALUES (?, ?, ?, 'CREDIT', ?, ?)`,
          [creditPostId, txnId, payeeId, 250_000, nowIso]
        );
      });

      const rows = await db.query<{ posting_id: string; direction: string; amount_paise: string }>(
        `SELECT posting_id, direction, amount_paise FROM fintech_ledger_postings WHERE transaction_id = ? ORDER BY direction ASC`,
        [txnId]
      );
      assert.equal(rows.length, 2);
      assert.equal(Number(rows[0].amount_paise), 250_000);
      assert.equal(Number(rows[1].amount_paise), 250_000);

      // Verify PostgreSQL BEFORE UPDATE OR DELETE trigger blocks tampering
      await assert.rejects(
        () =>
          db.execute(`UPDATE fintech_ledger_postings SET amount_paise = ? WHERE posting_id = ?`, [
            1,
            debitPostId,
          ]),
        /Append-only ledger postings cannot be updated or deleted/
      );
      await assert.rejects(
        () => db.execute(`DELETE FROM fintech_ledger_postings WHERE posting_id = ?`, [debitPostId]),
        /Append-only ledger postings cannot be updated or deleted/
      );

      // Verify PostgreSQL ROLLBACK on mid-transaction failure
      const rolledBackId = `pg_rb_${runId}`;
      await assert.rejects(() =>
        db.transaction(async (tx) => {
          await tx.execute(
            `INSERT INTO fintech_ledger_accounts (account_id, account_type, currency, created_at)
             VALUES (?, 'ASSET', 'INR', ?)`,
            [rolledBackId, nowIso]
          );
          throw new Error("Simulated Postgres transaction abort");
        })
      );

      const shouldNotExist = await db.get(
        `SELECT account_id FROM fintech_ledger_accounts WHERE account_id = ?`,
        [rolledBackId]
      );
      assert.equal(shouldNotExist, undefined);
    } finally {
      await db.close();
    }
  }
);
