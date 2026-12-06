import http from "node:http";
import path from "node:path";
import {
  createPortalRouterServer,
  ensureDataDir,
  initCoreStorageSchema,
  isPostgresUrl,
  SqlitePostgresSyncManager,
} from "@fintech/core";
import { CentralSwitch, SwitchAdminApp, createSeededTopology } from "@fintech/project1-switch";
import { createPersistentGatewayContext, GatewayHttpServer } from "@fintech/project2-gateway";
import {
  createPersistentConsumerContext,
  ConsumerHttpServer,
} from "@fintech/project3-consumer-app";
import { createPersistentMandatesContext, MandatesHttpServer } from "@fintech/project4-mandates";

type ServiceTarget = "p1" | "p2" | "p3" | "p4";

const DATA_DIR = path.resolve(process.cwd(), ".data");

function parseTargets(argv: string[]): Set<ServiceTarget> {
  const onlyArg = argv.find((arg) => arg.startsWith("--only="));
  if (!onlyArg) {
    return new Set<ServiceTarget>(["p1", "p2", "p3", "p4"]);
  }

  const raw = onlyArg
    .slice("--only=".length)
    .split(",")
    .map((s) => s.trim());
  const targets = new Set<ServiceTarget>();
  for (const item of raw) {
    if (item === "p1" || item === "p2" || item === "p3" || item === "p4") {
      targets.add(item);
    } else {
      throw new Error(`Unknown service target "${item}". Expected p1, p2, p3, or p4.`);
    }
  }
  return targets;
}

function startSwitchServer(port: number): Promise<http.Server> {
  const topology = createSeededTopology({ dataDir: DATA_DIR });
  const sw = new CentralSwitch({
    dbPath: path.join(DATA_DIR, "p1-switch.sqlite"),
    bankTimeoutMs: 500,
    maxCreditRetries: 2,
    activeCycleId: "CYC-2026-11-26",
  });
  sw.registerBank(topology.banks.BANKA);
  sw.registerBank(topology.banks.BANKB);
  sw.registerBank(topology.banks.BANKC);
  sw.registerPsp(topology.psps.PSP1);
  sw.registerPsp(topology.psps.PSP2);

  sw.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  topology.banks.BANKA.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  topology.banks.BANKB.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  topology.banks.BANKC.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");

  const adminToken = process.env.P1_ADMIN_TOKEN ?? "p1_dev_admin_token_2026";
  const app = new SwitchAdminApp({ sw, topology, adminToken });
  const server = app.createHttpServer();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(
        `[p1:switch]   http://127.0.0.1:${port}/  (X-Admin-Token: ${adminToken} | Seeded PINs: anita=1234, rahul=5678)`
      );
      resolve(server);
    });
  });
}

function startGatewayServer(port: number): Promise<http.Server> {
  const ctx = createPersistentGatewayContext({ dataDir: DATA_DIR });
  const server = new GatewayHttpServer(ctx).createHttpServer();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(
        `[p2:gateway]  http://127.0.0.1:${port}/  (X-Key-Id: ${ctx.seededKeyId} | API Secret: ${ctx.seededApiSecret})`
      );
      resolve(server);
    });
  });
}

function startConsumerAppServer(port: number): Promise<http.Server> {
  const ctx = createPersistentConsumerContext({ dataDir: DATA_DIR });
  const server = new ConsumerHttpServer(ctx).createHttpServer();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(
        `[p3:consumer] http://127.0.0.1:${port}/  (X-Ops-Token: ${ctx.opsToken} | Mock SMS OTP: 123456)`
      );
      resolve(server);
    });
  });
}

function startMandatesServer(port: number): Promise<http.Server> {
  const ctx = createPersistentMandatesContext({ dataDir: DATA_DIR });
  const server = new MandatesHttpServer(ctx).createHttpServer();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(
        `[p4:mandates] http://127.0.0.1:${port}/  (X-Merchant-Token: ${ctx.merchantToken} | AutoPay PIN: 1234 | e-NACH OTP: 654321)`
      );
      resolve(server);
    });
  });
}

async function main(): Promise<void> {
  // On cloud PaaS hosts (Render / HF Spaces / Koyeb) where a single public $PORT is injected,
  // automatically delegate to the single-port 0.0.0.0:$PORT cloud router.
  if (
    (process.env.RENDER === "true" || process.env.CLOUD_SINGLE_PORT === "true") &&
    !process.argv.some((a) => a.startsWith("--only="))
  ) {
    await import("./cloud-server.ts");
    return;
  }

  ensureDataDir(DATA_DIR);
  let dbSyncManager: SqlitePostgresSyncManager | null = null;
  if (isPostgresUrl(process.env.DATABASE_URL)) {
    dbSyncManager = new SqlitePostgresSyncManager({ dataDir: DATA_DIR });
    const health = await dbSyncManager.primaryAdapter.ping();
    await initCoreStorageSchema(dbSyncManager.primaryAdapter);
    const hydrated = await dbSyncManager.hydrateAll();
    console.log(
      `[db:postgres] Connected to ${health.target} (${health.serverVersion}, ${health.latencyMs}ms | hydrated ${hydrated.restoredFiles.length} SQLite DBs)`
    );
  }

  const targets = parseTargets(process.argv.slice(2));
  const portalPort = Number(process.env.PORTAL_PORT ?? 3000);
  const switchPort = Number(process.env.SWITCH_PORT ?? 3001);
  const gatewayPort = Number(process.env.GATEWAY_PORT ?? 3002);
  const consumerPort = Number(process.env.CONSUMER_PORT ?? 3003);
  const mandatesPort = Number(process.env.MANDATES_PORT ?? 3004);

  const servers: http.Server[] = [];

  if (targets.has("p1")) servers.push(await startSwitchServer(switchPort));
  if (targets.has("p2")) servers.push(await startGatewayServer(gatewayPort));
  if (targets.has("p3")) servers.push(await startConsumerAppServer(consumerPort));
  if (targets.has("p4")) servers.push(await startMandatesServer(mandatesPort));

  if (targets.size === 4) {
    const portalServer = createPortalRouterServer({
      ports: { p1: switchPort, p2: gatewayPort, p3: consumerPort, p4: mandatesPort },
      mode: "local-portal",
      environmentLabel: "Local MFE Portal",
    });
    await new Promise<void>((resolve, reject) => {
      portalServer.once("error", reject);
      portalServer.listen(portalPort, "127.0.0.1", () => {
        console.log(
          `[portal]      http://127.0.0.1:${portalPort}/  (Common MFE Host -> /p1/ .. /p4/)`
        );
        resolve();
      });
    });
    servers.push(portalServer);
  }

  if (dbSyncManager) {
    const initialSync = await dbSyncManager.syncAllNow();
    dbSyncManager.startPeriodicSync(10_000);
    console.log(
      `[db:sync]     Synced ${initialSync.syncedFiles.length} DatabaseSync file(s) to PostgreSQL (periodic sync every 10s)`
    );
  }

  console.log(
    dbSyncManager
      ? `\nFintech stack orchestrator ready (PostgreSQL sync active: ${dbSyncManager.primaryAdapter.redactedTarget}). Press Ctrl+C to stop.`
      : `\nFintech stack orchestrator ready (SQLite persisted under ${DATA_DIR}). Press Ctrl+C to stop.`
  );

  let isShuttingDown = false;
  const closeExternalDb = async () => {
    if (dbSyncManager) {
      await dbSyncManager.stopAndClose().catch(() => undefined);
    }
  };

  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\nReceived ${signal}, gracefully shutting down ${servers.length} server(s)...`);
    let pending = servers.length;
    if (pending === 0) {
      void closeExternalDb().finally(() => process.exit(0));
      return;
    }

    const forceTimer = setTimeout(() => {
      for (const server of servers) {
        server.closeAllConnections?.();
      }
      void closeExternalDb().finally(() => process.exit(0));
    }, 5_000);
    forceTimer.unref();

    for (const server of servers) {
      server.close(() => {
        pending -= 1;
        if (pending === 0) {
          clearTimeout(forceTimer);
          void closeExternalDb().finally(() => process.exit(0));
        }
      });
      server.closeIdleConnections?.();
    }
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Failed to start fintech stack:", err);
  process.exit(1);
});
