import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { openDatabase } from "../src/pg-sync/database.ts";
import {
  UiAuthStore,
  createPortalRouterServer,
  filterServiceCookieHeader,
  getAllowedCorsOrigin,
  hasPathTraversal,
  isValidPortalAppId,
  renderFintechShellHtml,
  renderPortalShellHtml,
} from "../src/index.ts";

function listenEphemeral(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("Common MFE Portal UI & Security Hardening", () => {
  it("Renders all 4 microfrontends and strictly allowlists ?app= initialApp", () => {
    const cleanHtml = renderPortalShellHtml({ initialApp: "p2" });
    assert.ok(cleanHtml.includes("UPI Switch"));
    assert.ok(cleanHtml.includes("Payment Gateway"));
    assert.ok(cleanHtml.includes("UPI App &amp; Risk"));
    assert.ok(cleanHtml.includes("AutoPay &amp; Billing"));
    assert.ok(!cleanHtml.includes("SQLite"));
    assert.ok(!cleanHtml.includes("HttpOnly"));
    assert.ok(!cleanHtml.includes("Render-ready"));
    assert.ok(
      cleanHtml.includes('sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"')
    );
    assert.ok(cleanHtml.includes('const INITIAL_APP = "p2";'));

    const xssHtml = renderPortalShellHtml({ initialApp: "javascript:alert(1)" });
    assert.ok(xssHtml.includes('const INITIAL_APP = "";'));
    assert.ok(!xssHtml.includes("javascript:alert(1)"));

    assert.equal(isValidPortalAppId("p1"), true);
    assert.equal(isValidPortalAppId("p4"), true);
    assert.equal(isValidPortalAppId("p5"), false);
    assert.equal(isValidPortalAppId("https://evil.example"), false);
  });

  it("Includes ?embed=1 hiding logic and portal back-link in shared fintech shell", () => {
    const prev = process.env.CLOUD_SINGLE_PORT;
    process.env.CLOUD_SINGLE_PORT = "true";
    try {
      const html = renderFintechShellHtml({
        title: "Test Switch",
        subtitle: "Sub",
        activePort: 3001,
        bodyHtml: "<div />",
        scriptJs: "",
      });
      assert.ok(html.includes('id="sideMicroservices"'));
      assert.ok(html.includes('get("embed") === "1"'));
      assert.ok(html.includes("← All Workspaces"));
      assert.ok(!html.includes("Fintech Infrastructure Stack"));
      assert.ok(!html.includes(">Microservices<"));
    } finally {
      if (prev === undefined) delete process.env.CLOUD_SINGLE_PORT;
      else process.env.CLOUD_SINGLE_PORT = prev;
    }
  });

  it("Rejects wildcard *.onrender.com / *.hf.space origins and allows exact RENDER_EXTERNAL_URL", () => {
    const prevRender = process.env.RENDER_EXTERNAL_URL;
    const prevPublic = process.env.PUBLIC_ORIGIN;
    process.env.RENDER_EXTERNAL_URL = "https://my-fintech-app.onrender.com";
    delete process.env.PUBLIC_ORIGIN;
    try {
      assert.equal(
        getAllowedCorsOrigin("https://evil-attacker.onrender.com"),
        "https://my-fintech-app.onrender.com"
      );
      assert.equal(
        getAllowedCorsOrigin("https://evil.hf.space"),
        "https://my-fintech-app.onrender.com"
      );
      assert.equal(
        getAllowedCorsOrigin("https://my-fintech-app.onrender.com"),
        "https://my-fintech-app.onrender.com"
      );
      assert.equal(getAllowedCorsOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
    } finally {
      if (prevRender === undefined) delete process.env.RENDER_EXTERNAL_URL;
      else process.env.RENDER_EXTERNAL_URL = prevRender;
      if (prevPublic === undefined) delete process.env.PUBLIC_ORIGIN;
      else process.env.PUBLIC_ORIGIN = prevPublic;
    }
  });

  it("Scopes session cookie Path=/p1/ and adds Secure flag in Render cloud mode", () => {
    const prevCloud = process.env.CLOUD_SINGLE_PORT;
    const prevRender = process.env.RENDER;
    process.env.CLOUD_SINGLE_PORT = "true";
    process.env.RENDER = "true";
    try {
      const db = openDatabase(":memory:");
      const store = new UiAuthStore({
        db,
        cookieName: "fintech_sess_p1",
        seedUsers: [
          {
            username: "switch.ops",
            password: "SwitchUser#2026",
            role: "user",
            displayName: "Switch Ops",
          },
        ],
      });
      const login = store.login("switch.ops", "SwitchUser#2026");
      assert.ok(login);
      assert.ok(login.setCookieHeader.includes("Path=/p1/"));
      assert.ok(login.setCookieHeader.includes("; Secure"));
      assert.ok(login.setCookieHeader.includes("HttpOnly"));

      const logoutCookie = store.logoutFromHeaders({
        cookie: `fintech_sess_p1=${encodeURIComponent(login.rawToken)}`,
      });
      assert.ok(logoutCookie.includes("Path=/p1/"));
      assert.ok(logoutCookie.includes("Max-Age=0"));
      assert.ok(logoutCookie.includes("; Secure"));
    } finally {
      if (prevCloud === undefined) delete process.env.CLOUD_SINGLE_PORT;
      else process.env.CLOUD_SINGLE_PORT = prevCloud;
      if (prevRender === undefined) delete process.env.RENDER;
      else process.env.RENDER = prevRender;
    }
  });

  it("Filters sibling session cookies and blocks path traversal", () => {
    const filtered = filterServiceCookieHeader(
      "fintech_sess_p1=secret1; fintech_sess_p2=secret2; theme=dark; fintech_sess_p3=secret3",
      "p2"
    );
    assert.equal(filtered, "fintech_sess_p2=secret2; theme=dark");

    assert.equal(hasPathTraversal("/api/health"), false);
    assert.equal(hasPathTraversal("/../etc/passwd"), true);
    assert.equal(hasPathTraversal("/%2e%2e/secret"), true);
    assert.equal(hasPathTraversal("/foo\\bar"), true);
  });

  it("Serves Common Portal, security headers, live status API, and isolated reverse proxy", async () => {
    const makeStub = (id: string) =>
      http.createServer((req, res) => {
        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "UP", service: id }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ service: id, path: req.url, cookie: req.headers.cookie ?? "" }));
      });

    const stubs = [makeStub("p1"), makeStub("p2"), makeStub("p3"), makeStub("p4")];
    const [p1, p2, p3, p4] = await Promise.all(stubs.map((s) => listenEphemeral(s)));
    const portal = createPortalRouterServer({
      ports: { p1, p2, p3, p4 },
      mode: "cloud-single-port",
    });
    const portalPort = await listenEphemeral(portal);
    const base = `http://127.0.0.1:${portalPort}`;

    try {
      // 1. Common Portal HTML + Security Headers
      const rootRes = await fetch(`${base}/?app=javascript:alert(1)`);
      assert.equal(rootRes.status, 200);
      assert.equal(rootRes.headers.get("x-frame-options"), "SAMEORIGIN");
      assert.equal(rootRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(rootRes.headers.get("referrer-policy"), "same-origin");
      assert.ok(rootRes.headers.get("content-security-policy")?.includes("frame-ancestors 'self'"));
      const rootBody = await rootRes.text();
      assert.ok(rootBody.includes("Choose a workspace"));
      assert.ok(!rootBody.includes("javascript:alert(1)"));

      // 2. Aggregated Health & Status API (no secrets)
      const statusRes = await fetch(`${base}/api/portal/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        status: string;
        services: Array<{ id: string; status: string; latencyMs: number }>;
      };
      assert.equal(statusJson.status, "UP");
      assert.equal(statusJson.services.length, 4);
      for (const s of statusJson.services) {
        assert.equal(s.status, "UP");
        assert.deepEqual(Object.keys(s).sort(), ["id", "latencyMs", "status"]);
      }

      // 3. Proxy strips sibling session cookies
      const proxyRes = await fetch(`${base}/p2/echo?embed=1`, {
        headers: { cookie: "fintech_sess_p1=leak_me; fintech_sess_p2=keep_me" },
      });
      assert.equal(proxyRes.status, 200);
      const proxyJson = (await proxyRes.json()) as {
        service: string;
        path: string;
        cookie: string;
      };
      assert.equal(proxyJson.service, "p2");
      assert.equal(proxyJson.path, "/echo?embed=1");
      assert.equal(proxyJson.cookie, "fintech_sess_p2=keep_me");

      // 4. Path traversal blocked (raw HTTP path bypassing WHATWG fetch URL normalization)
      const travStatus = await new Promise<number>((resolve, reject) => {
        const req = http.get(
          { hostname: "127.0.0.1", port: portalPort, path: "/p1/%2e%2e/secret" },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on("error", reject);
      });
      assert.equal(travStatus, 400);

      // 5. Trailing-slash redirect preserves query string
      const redirRes = await fetch(`${base}/p1?embed=1`, { redirect: "manual" });
      assert.equal(redirRes.status, 302);
      assert.equal(redirRes.headers.get("location"), "/p1/?embed=1");
    } finally {
      await closeServer(portal);
      await Promise.all(stubs.map((s) => closeServer(s)));
    }
  });
});
