/**
 * PostgreSQL storage for every service, behind the synchronous `DatabaseSync`-style API
 * (`exec`, `prepare().run/get/all`, `close`) the services were written against.
 *
 * Each logical database (a service's `dbPath`, or `:memory:` in tests) maps to its own
 * PostgreSQL schema, so services stay isolated exactly as separate database files were.
 * Queries run on a worker thread that owns the `pg` connections; the calling thread waits
 * on `Atomics.wait` for the result, which keeps each service's transaction code unchanged.
 *
 * - `DATABASE_URL`        PostgreSQL for all services (Supabase, Neon, RDS, local)
 * - `VAULT_DATABASE_URL`  optional separate PostgreSQL for the PCI card vault
 */
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  MessageChannel,
  Worker,
  receiveMessageOnPort,
  type MessagePort,
} from "node:worker_threads";
import { transactionVerb, translateScript, translateStatement } from "./sql-dialect.ts";

export const DEFAULT_LOCAL_DATABASE_URL = "postgres://postgres@127.0.0.1:5432/fintech";
const CALL_TIMEOUT_MS = 60_000;
/** How long to keep polling for a reply that arrives just after the worker signals. */
const REPLY_GRACE_MS = 2_000;

export type SqlValue =
  | string
  | number
  | bigint
  | null
  | Uint8Array
  | boolean
  | undefined
  | ReadonlyArray<string | number>;

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export class PostgresError extends Error {
  public readonly code?: string;
  public readonly detail?: string;
  constructor(message: string, code?: string, detail?: string) {
    super(message);
    this.name = "PostgresError";
    this.code = code;
    this.detail = detail;
  }
}

class Bridge {
  private readonly worker: Worker;
  private readonly port: MessagePort;
  private readonly signal: Int32Array;

  constructor() {
    const sab = new SharedArrayBuffer(4);
    this.signal = new Int32Array(sab);
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), {
      workerData: { signal: sab, port: port2 },
      transferList: [port2],
    });
    this.worker.unref();
    this.port.unref();
  }

  call<T>(req: Record<string, unknown>): T {
    Atomics.store(this.signal, 0, 0);
    this.port.postMessage(req);
    // Most local queries finish in well under a millisecond: spin briefly before
    // parking the thread, which avoids the futex wake-up cost on every call.
    const spinUntil = performance.now() + 0.5;
    while (Atomics.load(this.signal, 0) === 0 && performance.now() < spinUntil) {
      // busy-wait
    }
    const waited = Atomics.wait(this.signal, 0, 0, CALL_TIMEOUT_MS);
    if (waited === "timed-out") {
      throw new PostgresError(`PostgreSQL call timed out after ${CALL_TIMEOUT_MS}ms`);
    }
    // The worker posts its reply before signalling, but a cross-thread message can land a
    // moment after the signal. Keep polling briefly so a late reply is never left queued for
    // (and mistaken as the answer to) the next call.
    type Reply =
      | { ok: true; value: T }
      | { ok: false; error: { message: string; code?: string; detail?: string } };
    let msg = receiveMessageOnPort(this.port)?.message as Reply | undefined;
    const replyDeadline = performance.now() + REPLY_GRACE_MS;
    while (!msg && performance.now() < replyDeadline) {
      msg = receiveMessageOnPort(this.port)?.message as Reply | undefined;
    }
    if (!msg) throw new PostgresError("PostgreSQL worker returned no result");
    if (!msg.ok) throw new PostgresError(msg.error.message, msg.error.code, msg.error.detail);
    return msg.value;
  }
}

let bridge: Bridge | null = null;
const getBridge = () => (bridge ??= new Bridge());

let nextId = 1;
const openInMemory = new Set<PostgresDatabaseSync>();
// Schemas for databases under the OS temp dir (test fixtures) are dropped when the process exits.
const ephemeralSchemas = new Map<string, { url: string; schema: string }>();
const tmpRoot = path.resolve(os.tmpdir());

process.once("exit", () => {
  for (const db of openInMemory) {
    try {
      db.close();
    } catch {
      // best effort cleanup of test schemas
    }
  }
  for (const { url, schema } of ephemeralSchemas.values()) {
    try {
      getBridge().call({ op: "drop", url, schema });
    } catch {
      // best effort cleanup of test schemas
    }
  }
});

export function resolveDatabaseUrl(
  role: "primary" | "vault" = "primary",
  env = process.env
): string {
  const url = role === "vault" ? (env.VAULT_DATABASE_URL ?? env.DATABASE_URL) : env.DATABASE_URL;
  return (url && url.trim()) || DEFAULT_LOCAL_DATABASE_URL;
}

/** Schema name for a database location: stable for a path, unique for `:memory:`. */
export function schemaForLocation(location: string): string {
  if (location === ":memory:" || location === "") {
    return `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  }
  const abs = path.resolve(location);
  const base = path
    .basename(abs)
    .replace(/\.(sqlite3?|db)$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .slice(0, 36);
  const hash = crypto.createHash("sha256").update(abs).digest("hex").slice(0, 10);
  return `db_${base}_${hash}`;
}

function toParam(v: SqlValue): unknown {
  if (v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v);
  return v;
}

export class StatementSync {
  private readonly db: PostgresDatabaseSync;
  private readonly text: string;
  public readonly sourceSQL: string;

  constructor(db: PostgresDatabaseSync, sql: string) {
    this.db = db;
    this.sourceSQL = sql;
    this.text = translateStatement(sql);
  }

  run(...params: SqlValue[]): RunResult {
    return this.db.query<RunResult>(this.text, params, "run");
  }

  get(...params: SqlValue[]): Record<string, unknown> | undefined {
    return (
      this.db.query<Record<string, unknown> | undefined>(this.text, params, "get") ?? undefined
    );
  }

  all(...params: SqlValue[]): Record<string, unknown>[] {
    return this.db.query<Record<string, unknown>[]>(this.text, params, "all");
  }
}

export interface OpenDatabaseOptions {
  role?: "primary" | "vault";
  url?: string;
}

export class PostgresDatabaseSync {
  public readonly location: string;
  public readonly schema: string;
  public readonly url: string;
  private readonly id = nextId++;
  private readonly inMemory: boolean;
  private open = true;
  private inTx = false;

  constructor(location = ":memory:", options?: OpenDatabaseOptions) {
    this.location = location;
    this.inMemory = location === ":memory:" || location === "";
    this.schema = schemaForLocation(location);
    this.url = options?.url ?? resolveDatabaseUrl(options?.role);
    getBridge().call({ op: "open", id: this.id, url: this.url, schema: this.schema });
    if (this.inMemory) openInMemory.add(this);
    else if (path.resolve(location).startsWith(tmpRoot + path.sep)) {
      ephemeralSchemas.set(`${this.url}#${this.schema}`, { url: this.url, schema: this.schema });
    }
  }

  get isOpen(): boolean {
    return this.open;
  }

  get isTransaction(): boolean {
    return this.inTx;
  }

  exec(sql: string): void {
    this.assertOpen();
    const verb = transactionVerb(sql);
    if (verb === "BEGIN") {
      getBridge().call({ op: "begin", id: this.id, lockKey: `${this.url}#${this.schema}` });
      this.inTx = true;
      return;
    }
    if (verb === "COMMIT" || verb === "ROLLBACK") {
      this.inTx = false;
      getBridge().call({ op: verb.toLowerCase(), id: this.id });
      return;
    }
    const translated = translateScript(sql);
    if (!translated.replace(/;/g, "").trim()) return;
    getBridge().call({ op: "exec", id: this.id, sql: translated });
  }

  prepare(sql: string): StatementSync {
    this.assertOpen();
    return new StatementSync(this, sql);
  }

  /** @internal used by StatementSync */
  query<T>(text: string, params: SqlValue[], mode: "run" | "get" | "all"): T {
    this.assertOpen();
    return getBridge().call<T>({
      op: "query",
      id: this.id,
      sql: text,
      params: params.map(toParam),
      mode,
    });
  }

  /** Every text value stored in this database, for PCI-style "no raw PAN anywhere" scans. */
  dumpAllText(): string {
    const tables = this.prepare(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`
    ).all() as { table_name: string }[];
    return tables
      .map(({ table_name }) => JSON.stringify(this.prepare(`SELECT * FROM "${table_name}"`).all()))
      .join("\n");
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.inTx = false;
    openInMemory.delete(this);
    getBridge().call({ op: "close", id: this.id, drop: this.inMemory });
  }

  private assertOpen(): void {
    if (!this.open) throw new PostgresError("database is not open");
  }
}

/** Opens (or reconnects to) a service database on PostgreSQL. */
export function openDatabase(
  location = ":memory:",
  options?: OpenDatabaseOptions
): PostgresDatabaseSync {
  return new PostgresDatabaseSync(location, options);
}
