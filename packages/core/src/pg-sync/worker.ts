/**
 * Worker thread that owns the PostgreSQL connections for {@link PostgresDatabaseSync}.
 *
 * The main thread blocks on an `Atomics.wait` while this worker runs each query with `pg`,
 * then posts the result back and wakes it. Connections:
 * - one shared autocommit connection per database URL, with `search_path` switched per call
 * - a dedicated connection for every open transaction, so two databases can hold
 *   transactions at the same time without sharing session state
 */
import { parentPort, workerData } from "node:worker_threads";
import pg from "pg";

const { Client, types } = pg;

// Return numbers the way SQLite did: BIGINT and NUMERIC (SUM/AVG) as JS numbers.
types.setTypeParser(20, (v: string) => Number(v));
types.setTypeParser(1700, (v: string) => Number(v));
// SQLite has no boolean type; comparisons come back as 0/1.
types.setTypeParser(16, (v: string) => (v === "t" ? 1 : 0));

interface Req {
  op: "open" | "exec" | "query" | "begin" | "commit" | "rollback" | "close" | "drop";
  id: number;
  url?: string;
  schema?: string;
  sql?: string;
  params?: unknown[];
  mode?: "run" | "get" | "all";
  drop?: boolean;
  lockKey?: string;
  lockTimeoutMs?: number;
}

type PgClient = InstanceType<typeof Client>;

const signal = new Int32Array(workerData.signal as SharedArrayBuffer);
const port = workerData.port as import("node:worker_threads").MessagePort;

const shared = new Map<string, Promise<PgClient>>();
const idle = new Map<string, PgClient[]>();
const schemaOf = new WeakMap<PgClient, string>();
const dbs = new Map<
  number,
  { url: string; schema: string; tx: PgClient | null; savepointHeld: boolean }
>();

function sslFor(url: string): false | { rejectUnauthorized: boolean } {
  const lower = url.toLowerCase();
  if (process.env.PGSSLMODE === "disable" || lower.includes("sslmode=disable")) return false;
  if (lower.includes("localhost") || lower.includes("127.0.0.1") || lower.includes("@/"))
    return false;
  return { rejectUnauthorized: false };
}

async function connect(url: string): Promise<PgClient> {
  // Fail fast (instead of hanging until the OS TCP timeout) when the host can't be reached,
  // e.g. an IPv6-only database address from a host without IPv6.
  const client = new Client({
    connectionString: url,
    ssl: sslFor(url),
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS ?? 15_000),
  });
  client.on("error", () => undefined);
  await client.connect();
  await client.query("SET lock_timeout = '5s'; SET client_min_messages = warning;");
  return client;
}

function sharedClient(url: string): Promise<PgClient> {
  let c = shared.get(url);
  if (!c) {
    c = connect(url);
    shared.set(url, c);
  }
  return c;
}

async function useSchema(client: PgClient, schema: string): Promise<void> {
  if (schemaOf.get(client) === schema) return;
  await client.query(`SET search_path TO "${schema}"`);
  schemaOf.set(client, schema);
}

async function clientFor(id: number): Promise<PgClient> {
  const db = dbs.get(id);
  if (!db) throw new Error("database is not open");
  const client = db.tx ?? (await sharedClient(db.url));
  await useSchema(client, db.schema);
  return client;
}

async function acquireTxClient(url: string): Promise<PgClient> {
  const pool = idle.get(url) ?? [];
  idle.set(url, pool);
  return pool.pop() ?? connect(url);
}

function releaseTxClient(url: string, client: PgClient): void {
  const pool = idle.get(url) ?? [];
  if (pool.length < 8) pool.push(client);
  else void client.end().catch(() => undefined);
  idle.set(url, pool);
}

const names = new Map<string, string>();
function statementName(text: string): string {
  let n = names.get(text);
  if (!n) {
    n = `s${names.size + 1}`;
    names.set(text, n);
  }
  return n;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function handle(req: Req): Promise<unknown> {
  switch (req.op) {
    case "open": {
      const c = await sharedClient(req.url!);
      await c.query(`CREATE SCHEMA IF NOT EXISTS "${req.schema}"`);
      dbs.set(req.id, { url: req.url!, schema: req.schema!, tx: null, savepointHeld: false });
      return null;
    }
    case "exec": {
      const c = await clientFor(req.id);
      await c.query(req.sql!);
      return null;
    }
    case "query": {
      const db = dbs.get(req.id);
      const c = await clientFor(req.id);
      // Inside a transaction a failed statement must not poison the rest of it
      // (SQLite keeps the transaction usable), so each statement gets a savepoint.
      // The previous statement's savepoint is released in the same round trip that
      // sets the next one (COMMIT releases the last), so this costs one extra round
      // trip per statement instead of two.
      if (db?.tx) {
        await c.query(
          db.savepointHeld ? "RELEASE SAVEPOINT stmt; SAVEPOINT stmt" : "SAVEPOINT stmt"
        );
        db.savepointHeld = true;
      }
      try {
        // Named statements are parsed and planned once per connection, then reused.
        const res = await c.query({
          name: statementName(req.sql!),
          text: req.sql!,
          values: req.params ?? [],
        });
        if (req.mode === "run") return { changes: res.rowCount ?? 0, lastInsertRowid: 0 };
        if (req.mode === "get") return res.rows[0];
        return res.rows;
      } catch (err) {
        if (db?.tx) await c.query("ROLLBACK TO SAVEPOINT stmt").catch(() => undefined);
        throw err;
      }
    }
    case "begin": {
      const db = dbs.get(req.id);
      if (!db) throw new Error("database is not open");
      if (db.tx) throw new Error("cannot start a transaction within a transaction");
      const client = await acquireTxClient(db.url);
      await useSchema(client, db.schema);
      await client.query("BEGIN");
      // Writers to one database are serialised, as with SQLite's BEGIN IMMEDIATE.
      const deadline = Date.now() + (req.lockTimeoutMs ?? 5000);
      for (;;) {
        const r = await client.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok", [
          req.lockKey,
        ]);
        if (r.rows[0].ok) break;
        if (Date.now() > deadline) {
          await client.query("ROLLBACK").catch(() => undefined);
          releaseTxClient(db.url, client);
          throw new Error("database is locked");
        }
        await sleep(2);
      }
      db.tx = client;
      db.savepointHeld = false;
      return null;
    }
    case "commit":
    case "rollback": {
      const db = dbs.get(req.id);
      if (!db?.tx) throw new Error("cannot commit - no transaction is active");
      const client = db.tx;
      db.tx = null;
      db.savepointHeld = false;
      try {
        await client.query(req.op === "commit" ? "COMMIT" : "ROLLBACK");
      } finally {
        releaseTxClient(db.url, client);
      }
      return null;
    }
    case "drop": {
      const c = await sharedClient(req.url!);
      await c.query(`DROP SCHEMA IF EXISTS "${req.schema}" CASCADE`);
      return null;
    }
    case "close": {
      const db = dbs.get(req.id);
      if (!db) return null;
      if (db.tx) {
        await db.tx.query("ROLLBACK").catch(() => undefined);
        releaseTxClient(db.url, db.tx);
      }
      dbs.delete(req.id);
      if (req.drop) {
        const c = await sharedClient(db.url);
        await c.query(`DROP SCHEMA IF EXISTS "${db.schema}" CASCADE`);
      }
      return null;
    }
  }
}

function serializeError(err: unknown) {
  const e = err as { message?: string; code?: string; detail?: string };
  return { message: e?.message ?? String(err), code: e?.code, detail: e?.detail };
}

parentPort!.on("message", () => undefined);
port.on("message", async (req: Req) => {
  let reply: { ok: true; value: unknown } | { ok: false; error: ReturnType<typeof serializeError> };
  try {
    reply = { ok: true, value: await handle(req) };
  } catch (err) {
    reply = { ok: false, error: serializeError(err) };
  }
  port.postMessage(reply);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
