import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Pool, type PoolClient, type PoolConfig } from "pg";

/**
 * Dual-Backend Fintech Database Adapter (SQLite Default + PostgreSQL via `DATABASE_URL`)
 *
 * - Default (no `DATABASE_URL`): zero-config embedded `node:sqlite` (`DatabaseSync` + WAL).
 * - Env-driven (`DATABASE_URL=postgres://...` or `postgresql://...`): pooled PostgreSQL via `pg`
 *   with automatic TLS for cloud providers (Supabase, Render, Neon, RDS), `?` -> `$1` parameter
 *   translation, atomic transactions, and credential-redacted logging.
 * - PCI Vault Isolation: pass `role: "vault"` to honor `VAULT_DATABASE_URL` separately.
 */

export type DatabaseDialect = "sqlite" | "postgres";

export interface ResolvedDatabaseConfig {
  dialect: DatabaseDialect;
  sqlitePath?: string;
  connectionString?: string;
  redactedTarget: string;
  ssl?: boolean | { rejectUnauthorized: boolean };
}

export interface DatabasePingResult {
  ok: boolean;
  dialect: DatabaseDialect;
  latencyMs: number;
  serverVersion: string;
  target: string;
}

export interface FintechDbAdapter {
  readonly dialect: DatabaseDialect;
  readonly redactedTarget: string;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  execScript(sql: string): Promise<void>;
  transaction<T>(fn: (tx: FintechDbAdapter) => Promise<T>): Promise<T>;
  ping(): Promise<DatabasePingResult>;
  close(): Promise<void>;
}

/**
 * Returns true when a URL string targets PostgreSQL (`postgres://` or `postgresql://`).
 */
export function isPostgresUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim().toLowerCase();
  return trimmed.startsWith("postgres://") || trimmed.startsWith("postgresql://");
}

/**
 * Redacts the password component of a database URL so secrets never appear in logs.
 */
export function redactDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      parsed.password = "***";
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/:\/\/([^:@]+):([^@]+)@/, "://$1:***@");
  }
}

/**
 * Resolves whether to use PostgreSQL (when `DATABASE_URL` / `VAULT_DATABASE_URL` is set)
 * or fall back to embedded SQLite.
 */
export function resolveDatabaseConfig(options?: {
  connectionUrl?: string;
  sqlitePath?: string;
  role?: "primary" | "vault";
  env?: NodeJS.ProcessEnv;
}): ResolvedDatabaseConfig {
  const env = options?.env ?? process.env;
  const envUrl =
    options?.role === "vault" ? (env.VAULT_DATABASE_URL ?? env.DATABASE_URL) : env.DATABASE_URL;
  const candidateUrl = options?.connectionUrl ?? envUrl;

  if (isPostgresUrl(candidateUrl)) {
    const connectionString = candidateUrl!.trim();
    const lower = connectionString.toLowerCase();
    const disableSsl =
      env.PGSSLMODE === "disable" ||
      lower.includes("sslmode=disable") ||
      lower.includes("localhost") ||
      lower.includes("127.0.0.1");
    const ssl = disableSsl ? false : { rejectUnauthorized: false };
    return {
      dialect: "postgres",
      connectionString,
      redactedTarget: redactDatabaseUrl(connectionString),
      ssl,
    };
  }

  const sqlitePath = options?.sqlitePath ?? ":memory:";
  return {
    dialect: "sqlite",
    sqlitePath,
    redactedTarget: `sqlite://${sqlitePath}`,
  };
}

/**
 * Translates common SQLite SQL idioms and `?` positional placeholders into PostgreSQL `$1..$N`.
 * Preserves `?` characters inside single-quoted string literals.
 */
export function translateSqliteToPostgresSql(sqliteSql: string): string {
  let sql = sqliteSql.trim();
  if (!sql) return "";

  if (/^PRAGMA\s+/i.test(sql)) {
    return "";
  }

  sql = sql.replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, "BIGSERIAL PRIMARY KEY");
  sql = sql.replace(/\bBEGIN\s+IMMEDIATE\b/gi, "BEGIN");

  const hadInsertOrIgnore = /\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql);
  if (hadInsertOrIgnore) {
    sql = sql.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, "INSERT INTO");
    if (!/\bON\s+CONFLICT\b/i.test(sql)) {
      sql = sql.replace(/;\s*$/, "") + " ON CONFLICT DO NOTHING";
    }
  }

  let paramIndex = 0;
  let inSingleQuote = false;
  let result = "";

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      result += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        result += "'";
        i++;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (ch === "?" && !inSingleQuote) {
      paramIndex++;
      result += `$${paramIndex}`;
      continue;
    }
    result += ch;
  }

  return result;
}

/**
 * Embedded SQLite adapter wrapping `node:sqlite` `DatabaseSync` with WAL mode.
 */
export class SqliteDbAdapter implements FintechDbAdapter {
  public readonly dialect: DatabaseDialect = "sqlite";
  public readonly redactedTarget: string;
  public readonly rawDb: DatabaseSync;
  private readonly ownsDb: boolean;

  constructor(dbOrPath: DatabaseSync | string = ":memory:") {
    if (typeof dbOrPath === "string") {
      this.rawDb = new DatabaseSync(dbOrPath);
      this.redactedTarget = `sqlite://${dbOrPath}`;
      this.ownsDb = true;
      if (dbOrPath !== ":memory:") {
        this.rawDb.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
      }
    } else {
      this.rawDb = dbOrPath;
      this.redactedTarget = "sqlite://existing-handle";
      this.ownsDb = false;
    }
  }

  public async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const stmt = this.rawDb.prepare(sql);
    return stmt.all(...(params as SQLInputValue[])) as T[];
  }

  public async get<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | undefined> {
    const stmt = this.rawDb.prepare(sql);
    return stmt.get(...(params as SQLInputValue[])) as T | undefined;
  }

  public async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const stmt = this.rawDb.prepare(sql);
    const res = stmt.run(...(params as SQLInputValue[]));
    return { changes: Number(res.changes ?? 0) };
  }

  public async execScript(sql: string): Promise<void> {
    this.rawDb.exec(sql);
  }

  public async transaction<T>(fn: (tx: FintechDbAdapter) => Promise<T>): Promise<T> {
    this.rawDb.exec("BEGIN IMMEDIATE");
    try {
      const value = await fn(this);
      this.rawDb.exec("COMMIT");
      return value;
    } catch (err) {
      this.rawDb.exec("ROLLBACK");
      throw err;
    }
  }

  public async ping(): Promise<DatabasePingResult> {
    const start = performance.now();
    const row = this.rawDb.prepare("SELECT sqlite_version() AS version").get() as {
      version: string;
    };
    return {
      ok: true,
      dialect: "sqlite",
      latencyMs: Number((performance.now() - start).toFixed(2)),
      serverVersion: `SQLite ${row.version}`,
      target: this.redactedTarget,
    };
  }

  public async close(): Promise<void> {
    if (this.ownsDb) {
      this.rawDb.close();
    }
  }
}

/**
 * Pooled PostgreSQL adapter wrapping `pg.Pool` with automatic `?` -> `$N` translation.
 */
export class PostgresDbAdapter implements FintechDbAdapter {
  public readonly dialect: DatabaseDialect = "postgres";
  public readonly redactedTarget: string;
  private readonly pool: Pool;
  private readonly txClient?: PoolClient;

  constructor(config: ResolvedDatabaseConfig, existingPool?: Pool, txClient?: PoolClient) {
    this.redactedTarget = config.redactedTarget;
    this.txClient = txClient;
    if (existingPool) {
      this.pool = existingPool;
    } else {
      const poolConfig: PoolConfig = {
        connectionString: config.connectionString,
        ssl: config.ssl,
        max: 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
      };
      this.pool = new Pool(poolConfig);
    }
  }

  private get runner(): Pool | PoolClient {
    return this.txClient ?? this.pool;
  }

  public async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const pgSql = translateSqliteToPostgresSql(sql);
    if (!pgSql) return [];
    const res = await this.runner.query(pgSql, params);
    return res.rows as T[];
  }

  public async get<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T | undefined> {
    const rows = await this.query<T>(sql, params);
    return rows[0];
  }

  public async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const pgSql = translateSqliteToPostgresSql(sql);
    if (!pgSql) return { changes: 0 };
    const res = await this.runner.query(pgSql, params);
    return { changes: res.rowCount ?? 0 };
  }

  public async execScript(sql: string): Promise<void> {
    const pgSql = translateSqliteToPostgresSql(sql);
    if (!pgSql) return;
    await this.runner.query(pgSql);
  }

  public async transaction<T>(fn: (tx: FintechDbAdapter) => Promise<T>): Promise<T> {
    if (this.txClient) {
      return fn(this);
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const scoped = new PostgresDbAdapter(
        { dialect: "postgres", redactedTarget: this.redactedTarget },
        this.pool,
        client
      );
      const result = await fn(scoped);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  public async ping(): Promise<DatabasePingResult> {
    const start = performance.now();
    const res = await this.runner.query("SELECT version() AS version");
    const rawVersion = String(res.rows[0]?.version ?? "PostgreSQL");
    const shortVersion = rawVersion.split(" ").slice(0, 2).join(" ");
    return {
      ok: true,
      dialect: "postgres",
      latencyMs: Number((performance.now() - start).toFixed(2)),
      serverVersion: shortVersion,
      target: this.redactedTarget,
    };
  }

  public async close(): Promise<void> {
    if (!this.txClient) {
      await this.pool.end();
    }
  }
}

/**
 * Factory that creates a `PostgresDbAdapter` when `DATABASE_URL` (or explicit `connectionUrl`)
 * points to PostgreSQL, and falls back to `SqliteDbAdapter` otherwise.
 */
export function createDatabaseAdapter(options?: {
  connectionUrl?: string;
  sqlitePath?: string;
  role?: "primary" | "vault";
  env?: NodeJS.ProcessEnv;
}): FintechDbAdapter {
  const resolved = resolveDatabaseConfig(options);
  if (resolved.dialect === "postgres") {
    return new PostgresDbAdapter(resolved);
  }
  return new SqliteDbAdapter(resolved.sqlitePath);
}
