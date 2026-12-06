import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createDatabaseAdapter, isPostgresUrl, type FintechDbAdapter } from "./database-adapter.ts";

/**
 * DatabaseSync <-> PostgreSQL Snapshot Sync Manager
 *
 * Bridges all synchronous `node:sqlite` (`DatabaseSync`) files under `dataDir` with durable
 * PostgreSQL storage whenever `DATABASE_URL` (and optional `VAULT_DATABASE_URL`) is configured:
 *
 * 1. Startup Hydration (`hydrateAll()`): Restores `.sqlite` files from PostgreSQL (with SHA-256
 *    verification and atomic rename) before any service opens `new DatabaseSync(...)`.
 * 2. Continuous & Shutdown Sync (`syncAllNow()`): Checkpoints SQLite WAL files, deduplicates by
 *    SHA-256, and upserts changed `.sqlite` snapshots into `fintech_sqlite_snapshots`.
 * 3. PCI Vault Isolation: Routes `*vault*.sqlite` files to `VAULT_DATABASE_URL` when configured.
 */

const SNAPSHOT_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS fintech_sqlite_snapshots (
  db_name TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('primary', 'vault')),
  sha256 TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  snapshot_bytes BYTEA NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export interface SqliteSyncSummary {
  syncedFiles: string[];
  skippedFiles: string[];
}

export interface SqliteHydrateSummary {
  restoredFiles: string[];
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function isVaultFileName(fileName: string): boolean {
  return fileName.toLowerCase().includes("vault");
}

export class SqlitePostgresSyncManager {
  public readonly dataDir: string;
  public readonly primaryAdapter: FintechDbAdapter;
  public readonly vaultAdapter: FintechDbAdapter;
  private readonly separateVaultAdapter: boolean;
  private readonly lastSyncedHashes = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private syncInFlight: Promise<SqliteSyncSummary> | null = null;

  constructor(options: {
    dataDir: string;
    primaryAdapter?: FintechDbAdapter;
    vaultAdapter?: FintechDbAdapter;
    env?: NodeJS.ProcessEnv;
  }) {
    this.dataDir = path.resolve(options.dataDir);
    const env = options.env ?? process.env;

    this.primaryAdapter = options.primaryAdapter ?? createDatabaseAdapter({ role: "primary", env });

    const hasDistinctVaultUrl =
      isPostgresUrl(env.VAULT_DATABASE_URL) &&
      env.VAULT_DATABASE_URL?.trim() !== env.DATABASE_URL?.trim();

    if (options.vaultAdapter) {
      this.vaultAdapter = options.vaultAdapter;
      this.separateVaultAdapter = options.vaultAdapter !== this.primaryAdapter;
    } else if (hasDistinctVaultUrl) {
      this.vaultAdapter = createDatabaseAdapter({ role: "vault", env });
      this.separateVaultAdapter = true;
    } else {
      this.vaultAdapter = this.primaryAdapter;
      this.separateVaultAdapter = false;
    }
  }

  /**
   * Ensures the snapshot metadata/blob table exists on primary (and separate vault) PostgreSQL DBs.
   */
  public async initSchema(): Promise<void> {
    await this.primaryAdapter.execScript(SNAPSHOT_TABLE_DDL);
    if (this.separateVaultAdapter) {
      await this.vaultAdapter.execScript(SNAPSHOT_TABLE_DDL);
    }
  }

  /**
   * Hydrates persisted `.sqlite` snapshots from PostgreSQL into `dataDir` before services start.
   */
  public async hydrateAll(options?: { prefix?: string }): Promise<SqliteHydrateSummary> {
    fs.mkdirSync(this.dataDir, { recursive: true });
    await this.initSchema();

    const restoredFiles: string[] = [];
    const adapters = this.separateVaultAdapter
      ? [
          { adapter: this.primaryAdapter, role: "primary" as const },
          { adapter: this.vaultAdapter, role: "vault" as const },
        ]
      : [{ adapter: this.primaryAdapter, role: null }];

    for (const entry of adapters) {
      const sql = entry.role
        ? `SELECT db_name, sha256, snapshot_bytes FROM fintech_sqlite_snapshots WHERE role = ?`
        : `SELECT db_name, sha256, snapshot_bytes FROM fintech_sqlite_snapshots`;
      const rows = await entry.adapter.query<{
        db_name: string;
        sha256: string;
        snapshot_bytes: Buffer;
      }>(sql, entry.role ? [entry.role] : []);

      for (const row of rows) {
        const safeName = path.basename(row.db_name);
        if (!safeName.endsWith(".sqlite")) continue;
        if (options?.prefix && !safeName.startsWith(options.prefix)) continue;

        const payload = Buffer.isBuffer(row.snapshot_bytes)
          ? row.snapshot_bytes
          : Buffer.from(row.snapshot_bytes);
        const actualHash = sha256Hex(payload);
        if (actualHash !== row.sha256) {
          throw new Error(
            `Checksum mismatch hydrating "${safeName}" from PostgreSQL (expected ${row.sha256}, got ${actualHash})`
          );
        }

        const targetPath = path.join(this.dataDir, safeName);
        const tmpPath = `${targetPath}.hydrate.tmp`;
        fs.writeFileSync(tmpPath, payload);
        fs.renameSync(tmpPath, targetPath);

        // Clear stale WAL/SHM sidecars so DatabaseSync opens the hydrated snapshot cleanly
        for (const suffix of ["-wal", "-shm"]) {
          const sidecar = `${targetPath}${suffix}`;
          if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
        }

        this.lastSyncedHashes.set(safeName, actualHash);
        restoredFiles.push(safeName);
      }
    }

    return { restoredFiles };
  }

  /**
   * Checkpoints WAL and uploads any changed `.sqlite` files under `dataDir` to PostgreSQL.
   */
  public async syncAllNow(options?: { prefix?: string }): Promise<SqliteSyncSummary> {
    if (this.syncInFlight) {
      return this.syncInFlight;
    }

    const run = (async (): Promise<SqliteSyncSummary> => {
      if (!fs.existsSync(this.dataDir)) {
        return { syncedFiles: [], skippedFiles: [] };
      }
      await this.initSchema();

      const files = fs
        .readdirSync(this.dataDir)
        .filter((f) => f.endsWith(".sqlite"))
        .filter((f) => (!options?.prefix ? true : f.startsWith(options.prefix)));

      const syncedFiles: string[] = [];
      const skippedFiles: string[] = [];
      const nowIso = new Date().toISOString();

      for (const fileName of files) {
        const filePath = path.join(this.dataDir, fileName);
        this.checkpointSqliteFile(filePath);

        const bytes = fs.readFileSync(filePath);
        if (bytes.length === 0) {
          skippedFiles.push(fileName);
          continue;
        }

        const hash = sha256Hex(bytes);
        if (this.lastSyncedHashes.get(fileName) === hash) {
          skippedFiles.push(fileName);
          continue;
        }

        const role = isVaultFileName(fileName) ? "vault" : "primary";
        const targetAdapter = role === "vault" ? this.vaultAdapter : this.primaryAdapter;

        await targetAdapter.execute(
          `INSERT INTO fintech_sqlite_snapshots (db_name, role, sha256, size_bytes, snapshot_bytes, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (db_name) DO UPDATE SET
             role = EXCLUDED.role,
             sha256 = EXCLUDED.sha256,
             size_bytes = EXCLUDED.size_bytes,
             snapshot_bytes = EXCLUDED.snapshot_bytes,
             updated_at = EXCLUDED.updated_at`,
          [fileName, role, hash, bytes.length, bytes, nowIso]
        );

        this.lastSyncedHashes.set(fileName, hash);
        syncedFiles.push(fileName);
      }

      return { syncedFiles, skippedFiles };
    })();

    this.syncInFlight = run;
    try {
      return await run;
    } finally {
      this.syncInFlight = null;
    }
  }

  /**
   * Starts a background periodic sync loop (unref'd so it never blocks process shutdown).
   */
  public startPeriodicSync(intervalMs = 10_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.syncAllNow().catch((err) => {
        console.error("[db:sync] Periodic SQLite->PostgreSQL sync failed:", err);
      });
    }, intervalMs);
    this.timer.unref();
  }

  /**
   * Stops periodic sync, runs a final flush of all changed `.sqlite` files, and closes pools.
   */
  public async stopAndClose(): Promise<SqliteSyncSummary> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const summary = await this.syncAllNow();
    await this.primaryAdapter.close();
    if (this.separateVaultAdapter) {
      await this.vaultAdapter.close();
    }
    return summary;
  }

  private checkpointSqliteFile(filePath: string): void {
    let handle: DatabaseSync | null = null;
    try {
      handle = new DatabaseSync(filePath);
      handle.exec("PRAGMA busy_timeout = 5000; PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Best-effort checkpoint; file may be empty or non-WAL
    } finally {
      try {
        handle?.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}
