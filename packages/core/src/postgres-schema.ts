import type { FintechDbAdapter } from "./database-adapter.ts";

/**
 * Shared Core Fintech Schema Initializer (SQLite & PostgreSQL Parity)
 *
 * Provisions append-only double-entry ledger tables, idempotency store, and immutable
 * audit log tables using the active `FintechDbAdapter` dialect. Enforces `BEFORE UPDATE`
 * and `BEFORE DELETE` immutability triggers on both PostgreSQL and SQLite.
 */

const CORE_TABLES_DDL = `
CREATE TABLE IF NOT EXISTS fintech_ledger_accounts (
  account_id TEXT PRIMARY KEY,
  account_type TEXT NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
  currency TEXT NOT NULL DEFAULT 'INR',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fintech_ledger_postings (
  posting_id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES fintech_ledger_accounts(account_id),
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fintech_idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fintech_audit_logs (
  audit_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

const POSTGRES_IMMUTABILITY_TRIGGER_DDL = `
CREATE OR REPLACE FUNCTION prevent_fintech_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Append-only ledger postings cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_fintech_ledger_immutable ON fintech_ledger_postings;

CREATE TRIGGER trg_fintech_ledger_immutable
BEFORE UPDATE OR DELETE ON fintech_ledger_postings
FOR EACH ROW
EXECUTE FUNCTION prevent_fintech_ledger_mutation();
`;

const SQLITE_IMMUTABILITY_TRIGGER_DDL = `
CREATE TRIGGER IF NOT EXISTS trg_fintech_ledger_no_update
BEFORE UPDATE ON fintech_ledger_postings
BEGIN
  SELECT RAISE(ABORT, 'Append-only ledger postings cannot be updated or deleted');
END;

CREATE TRIGGER IF NOT EXISTS trg_fintech_ledger_no_delete
BEFORE DELETE ON fintech_ledger_postings
BEGIN
  SELECT RAISE(ABORT, 'Append-only ledger postings cannot be updated or deleted');
END;
`;

/**
 * Initializes core fintech tables and append-only immutability triggers on either SQLite or PostgreSQL.
 */
export async function initCoreStorageSchema(adapter: FintechDbAdapter): Promise<void> {
  await adapter.execScript(CORE_TABLES_DDL);
  if (adapter.dialect === "postgres") {
    await adapter.execScript(POSTGRES_IMMUTABILITY_TRIGGER_DDL);
  } else {
    await adapter.execScript(SQLITE_IMMUTABILITY_TRIGGER_DDL);
  }
}
