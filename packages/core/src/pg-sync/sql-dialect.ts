/**
 * SQL dialect normalisation for the PostgreSQL storage layer.
 *
 * The services were written against SQLite. This module rewrites the handful of
 * SQLite idioms they use into PostgreSQL so the SQL in each service stays readable:
 *
 * - `?` positional placeholders            -> `$1..$N` (skipping quoted literals)
 * - `INTEGER` / `REAL` column types        -> `BIGINT` / `DOUBLE PRECISION` (paise exceed int32)
 * - `INTEGER PRIMARY KEY`                  -> `BIGSERIAL PRIMARY KEY`
 * - `INSERT OR IGNORE`                     -> `INSERT ... ON CONFLICT DO NOTHING`
 * - `LIKE`                                 -> `ILIKE` (SQLite LIKE is case-insensitive)
 * - `CREATE VIEW IF NOT EXISTS`            -> `CREATE OR REPLACE VIEW`
 * - `CREATE TRIGGER ... RAISE(ABORT, msg)` -> PL/pgSQL trigger function + `CREATE OR REPLACE TRIGGER`
 * - `BEGIN IMMEDIATE` / `PRAGMA ...`       -> handled by the driver / dropped
 */

const TRIGGER_RE =
  /CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(BEFORE|AFTER)\s+(UPDATE|DELETE|INSERT)\s+ON\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:FOR\s+EACH\s+ROW\s*)?BEGIN\s+SELECT\s+RAISE\s*\(\s*ABORT\s*,\s*'((?:[^']|'')*)'\s*\)\s*;\s*END\s*;?/gi;

/** Applies `fn` only to the parts of `sql` that are outside single-quoted literals. */
function mapOutsideQuotes(sql: string, fn: (chunk: string) => string): string {
  let out = "";
  let buf = "";
  let inQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (!inQuote) {
        out += fn(buf);
        buf = "";
        inQuote = true;
        out += ch;
        continue;
      }
      if (sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inQuote = false;
      out += ch;
      continue;
    }
    if (inQuote) out += ch;
    else buf += ch;
  }
  return out + fn(buf);
}

function rewriteTriggers(sql: string): string {
  return sql.replace(
    TRIGGER_RE,
    (_m, name: string, timing: string, event: string, table: string, msg: string) => {
      const fn = `${name}_fn`;
      return (
        `CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $fn$ ` +
        `BEGIN RAISE EXCEPTION '%', '${msg}'; END $fn$;\n` +
        `CREATE OR REPLACE TRIGGER ${name} ${timing.toUpperCase()} ${event.toUpperCase()} ON ${table} ` +
        `FOR EACH ROW EXECUTE FUNCTION ${fn}();`
      );
    }
  );
}

function rewriteKeywords(chunk: string): string {
  let s = chunk;
  s = s.replace(/\bPRAGMA\s+[^;]*;?/gi, "");
  s = s.replace(/\bINTEGER\s+PRIMARY\s+KEY(\s+AUTOINCREMENT)?\b/gi, "BIGSERIAL PRIMARY KEY");
  s = s.replace(/\bINTEGER\b/gi, "BIGINT");
  s = s.replace(/\bREAL\b/gi, "DOUBLE PRECISION");
  s = s.replace(/\bCREATE\s+VIEW\s+IF\s+NOT\s+EXISTS\b/gi, "CREATE OR REPLACE VIEW");
  s = s.replace(/\bNOT\s+LIKE\b/gi, "NOT ILIKE");
  s = s.replace(/(?<!NOT\s)(?<!I)\bLIKE\b/gi, "ILIKE");
  return s;
}

function rewriteInsertOrIgnore(sql: string): string {
  if (!/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql)) return sql;
  // Only used for single statements in prepare(); append ON CONFLICT DO NOTHING per statement.
  return sql
    .split(/;(?=(?:[^']*'[^']*')*[^']*$)/)
    .map((stmt) => {
      if (!/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(stmt)) return stmt;
      const replaced = stmt.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/i, "INSERT INTO");
      return /\bON\s+CONFLICT\b/i.test(replaced)
        ? replaced
        : `${replaced.replace(/\s+$/, "")} ON CONFLICT DO NOTHING`;
    })
    .join(";");
}

function numberPlaceholders(sql: string): string {
  let n = 0;
  return mapOutsideQuotes(sql, (chunk) => chunk.replace(/\?/g, () => `$${++n}`));
}

/** Translates one parameterised statement (used by `prepare`). */
export function translateStatement(sql: string): string {
  const s = rewriteInsertOrIgnore(mapOutsideQuotes(sql, rewriteKeywords));
  return numberPlaceholders(s).trim();
}

/** Translates a multi-statement script (used by `exec`; no parameters). */
export function translateScript(sql: string): string {
  const withTriggers = rewriteTriggers(sql);
  // Trigger bodies are dollar-quoted; keep them away from the keyword rewriter.
  const parts = withTriggers.split(/(\$fn\$[\s\S]*?\$fn\$)/);
  const rewritten = parts
    .map((part) =>
      part.startsWith("$fn$")
        ? part
        : rewriteInsertOrIgnore(mapOutsideQuotes(part, rewriteKeywords))
    )
    .join("");
  return rewritten.trim();
}

/** Classifies transaction-control statements issued through `exec`. */
export function transactionVerb(sql: string): "BEGIN" | "COMMIT" | "ROLLBACK" | null {
  const s = sql.trim().replace(/;\s*$/, "").toUpperCase();
  if (/^BEGIN(\s+(IMMEDIATE|EXCLUSIVE|DEFERRED))?(\s+TRANSACTION)?$/.test(s)) return "BEGIN";
  if (/^(COMMIT|END)(\s+TRANSACTION)?$/.test(s)) return "COMMIT";
  if (/^ROLLBACK(\s+TRANSACTION)?$/.test(s)) return "ROLLBACK";
  return null;
}
