import http from "node:http";
import path from "node:path";
import { createPortalRouterServer, ensureDataDir, resolveDatabaseUrl } from "@fintech/core";
import { CentralSwitch, SwitchAdminApp, createSeededTopology } from "@fintech/project1-switch";
import { createPersistentGatewayContext, GatewayHttpServer } from "@fintech/project2-gateway";
import {
  createPersistentConsumerContext,
  ConsumerHttpServer,
} from "@fintech/project3-consumer-app";
import { createPersistentMandatesContext, MandatesHttpServer } from "@fintech/project4-mandates";

/**
 * Single-Port Cloud Entrypoint for Render / Hugging Face Spaces (PORT=7860) / Koyeb.
 *
 * Mounts the Common MFE Portal Host + all 4 isolated microservices behind one public HTTP server:
 *   /                   -> Common MFE Portal & App Shell
 *   /health             -> aggregated health check
 *   /api/portal/status  -> live per-service health probes (no secrets)
 *   /p1/*               -> Project 1 Switch
 *   /p2/*               -> Project 2 Gateway
 *   /p3/*               -> Project 3 Consumer & Risk
 *   /p4/*               -> Project 4 Mandates & Subscriptions
 */

process.env.CLOUD_SINGLE_PORT = "true";

const PUBLIC_PORT = Number(process.env.PORT ?? 7860);
const DATA_DIR = path.resolve(process.env.FINTECH_DATA_DIR ?? path.join(process.cwd(), ".data"));

function listenLocal(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve(addr.port);
    });
  });
}

/**
 * Placeholder handler used while the services boot: hosts such as Render only check that
 * $PORT is open, and booting can take a while against a remote PostgreSQL.
 */
function startingUp(req: http.IncomingMessage, res: http.ServerResponse): void {
  const isHtml = (req.headers.accept ?? "").includes("text/html");
  res.writeHead(503, {
    "content-type": isHtml ? "text/html; charset=utf-8" : "application/json",
    "retry-after": "5",
  });
  res.end(
    isHtml
      ? '<!doctype html><meta http-equiv="refresh" content="5"><title>Starting…</title><p style="font:16px system-ui;margin:40px">The fintech stack is starting up. This page reloads by itself.</p>'
      : JSON.stringify({ status: "STARTING" })
  );
}

async function main(): Promise<void> {
  ensureDataDir(DATA_DIR);

  // Open the public port before the (synchronous, database-heavy) boot so the host's port
  // scan succeeds; requests are answered with "starting up" until the router is ready.
  let handler: http.Server | null = null;
  const publicServer = http.createServer((req, res) => {
    if (handler) handler.emit("request", req, res);
    else startingUp(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    publicServer.once("error", reject);
    publicServer.listen(PUBLIC_PORT, "0.0.0.0", resolve);
  });
  console.log(`[boot] Port ${PUBLIC_PORT} is open; starting services…`);
  const bootStarted = Date.now();

  const dbTarget = resolveDatabaseUrl().replace(/:\/\/([^:@/]+):[^@]+@/, "://$1:***@");
  console.log(`[db:postgres] Storage: ${dbTarget}`);

  // 1. Boot Project 1 Switch
  const p1Topo = createSeededTopology({ dataDir: DATA_DIR });
  const sw = new CentralSwitch({
    dbPath: path.join(DATA_DIR, "p1-switch"),
    bankTimeoutMs: 500,
    maxCreditRetries: 2,
    activeCycleId: "CYC-2026-11-26",
  });
  sw.registerBank(p1Topo.banks.BANKA);
  sw.registerBank(p1Topo.banks.BANKB);
  sw.registerBank(p1Topo.banks.BANKC);
  sw.registerPsp(p1Topo.psps.PSP1);
  sw.registerPsp(p1Topo.psps.PSP2);
  const p1Token = process.env.P1_ADMIN_TOKEN ?? "p1_dev_admin_token_2026";
  const s1 = new SwitchAdminApp({ sw, topology: p1Topo, adminToken: p1Token }).createHttpServer();

  console.log(`[boot] Switch ready (${Date.now() - bootStarted} ms)`);
  // 2. Boot Project 2 Gateway
  const p2Ctx = createPersistentGatewayContext({ dataDir: DATA_DIR });
  const s2 = new GatewayHttpServer(p2Ctx).createHttpServer();

  console.log(`[boot] Gateway ready (${Date.now() - bootStarted} ms)`);
  // 3. Boot Project 3 Consumer & Risk
  const p3Ctx = createPersistentConsumerContext({ dataDir: DATA_DIR });
  const s3 = new ConsumerHttpServer(p3Ctx).createHttpServer();

  console.log(`[boot] Consumer app ready (${Date.now() - bootStarted} ms)`);
  // 4. Boot Project 4 Mandates
  const p4Ctx = createPersistentMandatesContext({ dataDir: DATA_DIR });
  const s4 = new MandatesHttpServer(p4Ctx).createHttpServer();

  const ports = {
    p1: await listenLocal(s1, 0),
    p2: await listenLocal(s2, 0),
    p3: await listenLocal(s3, 0),
    p4: await listenLocal(s4, 0),
  };

  // 5. Hand the open public port to the Common MFE Portal & Reverse Proxy
  handler = createPortalRouterServer({
    ports,
    mode: "cloud-single-port",
    environmentLabel:
      process.env.RENDER === "true" ? "Render Cloud MFE Host" : "Single-Port MFE Host",
  });

  console.log(
    `\nFintech Stack Cloud Server listening on http://0.0.0.0:${PUBLIC_PORT}/ (booted in ${Date.now() - bootStarted} ms)`
  );
  console.log(
    `[p1:switch]   /p1/  UI Login: switch.ops / SwitchUser#2026 (user) | switch.admin / SwitchAdmin#2026 (admin) | X-Admin-Token: ${p1Token}`
  );
  console.log(
    `[p2:gateway]  /p2/  UI Login: acme.user / GateUser#2026 (user) | acme.admin / GateAdmin#2026 (admin) | X-Key-Id: ${p2Ctx.seededKeyId}`
  );
  console.log(
    `[p3:consumer] /p3/  UI Login: anita.user / ConsUser#2026 (user) | risk.admin / RiskAdmin#2026 (admin) | X-Ops-Token: ${p3Ctx.opsToken}`
  );
  console.log(
    `[p4:mandates] /p4/  UI Login: billing.user / MandUser#2026 (user) | billing.admin / MandAdmin#2026 (admin) | X-Merchant-Token: ${p4Ctx.merchantToken}\n`
  );

  const allServers = [publicServer, s1, s2, s3, s4];
  let isShuttingDown = false;
  const flushAndCloseDb = async () => undefined;
  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\nReceived ${signal}, gracefully shutting down cloud server...`);
    let pending = allServers.length;
    const forceTimer = setTimeout(() => {
      for (const srv of allServers) srv.closeAllConnections?.();
      void flushAndCloseDb().finally(() => process.exit(0));
    }, 5_000);
    forceTimer.unref();

    for (const srv of allServers) {
      srv.close(() => {
        pending -= 1;
        if (pending === 0) {
          clearTimeout(forceTimer);
          void flushAndCloseDb().finally(() => process.exit(0));
        }
      });
      srv.closeIdleConnections?.();
    }
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Failed to start cloud server:", err);
  if ((err as { name?: string })?.name === "PostgresError") {
    console.error(
      "[boot] Could not use PostgreSQL. Check DATABASE_URL: on Render with Supabase, use the Session pooler connection string (IPv4), not the direct db.<ref>.supabase.co host."
    );
  }
  process.exit(1);
});
