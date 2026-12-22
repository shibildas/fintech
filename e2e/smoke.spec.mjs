import { test, expect } from "@playwright/test";

test.describe("Fintech 4-Rail Stack — Browser E2E Smoke Suite", () => {
  test("Root MFE Portal & Prometheus /metrics respond cleanly", async ({ page, request }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Fintech|Payments|Portal/i);

    const health = await request.get("/health");
    expect(health.status()).toBe(200);

    for (const path of ["/metrics", "/p1/metrics", "/p2/metrics", "/p3/metrics", "/p4/metrics"]) {
      const res = await request.get(`${path}?format=prometheus`);
      expect(res.status()).toBe(200);
      const body = await res.text();
      expect(body).toContain("fintech_service_up");
    }
  });

  test("Project 2 shopper buys from the Demo Store through Hosted Checkout without signing in", async ({
    page,
  }) => {
    await page.goto("/p2/store");
    await expect(page.locator("h1")).toContainText("Acme Demo Store");
    await page.locator("button", { hasText: "Buy now" }).last().click();
    await expect(page.locator("#payBtn")).toContainText("Pay ₹");
    await page.fill("#upiPin", "1234");
    await page.click("#payBtn");
    await expect(page.locator("#doneTitle")).toHaveText("Payment successful");
    await page.click("#backLink");
    await expect(page.locator("#banner")).toContainText("your order is confirmed");
  });

  test("Card checkout: the PAN only ever leaves the browser in the vault tokenize call", async ({
    page,
  }) => {
    const pan = "4111111111111111";
    const panRe = /4111[\s-]?1111[\s-]?1111[\s-]?1111/;
    const consoleLines = [];
    const leakedRequests = [];
    page.on("console", (msg) => consoleLines.push(msg.text()));
    page.on("pageerror", (err) => consoleLines.push(String(err)));
    page.on("request", (req) => {
      const carried = `${req.url()} ${req.postData() ?? ""}`;
      if (panRe.test(carried) && !req.url().includes("/api/vault/tokenize")) {
        leakedRequests.push(req.url());
      }
    });

    await page.goto("/p2/store");
    await page.locator("button", { hasText: "Buy now" }).last().click();
    await page.click('button[data-method="CARD"]');
    await page.fill("#cardPan", "4111 1111 1111 1111");
    await page.fill("#cardExp", "12/29");
    await page.fill("#cardOtp", "123456");
    await page.click("#payBtn");
    await expect(page.locator("#doneTitle")).toHaveText("Payment successful");

    const storage = await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage, cookie: document.cookie })
    );
    expect(leakedRequests).toEqual([]);
    expect(consoleLines.filter((l) => panRe.test(l))).toEqual([]);
    expect(panRe.test(storage), `PAN ${pan} found in browser storage`).toBe(false);
  });

  test("Project 3 customer app: setup, pay a UPI ID, then see AutoPay", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/p3/mobile");
    await expect(page.locator("h1")).toContainText("UPI Pay");

    await page.click("#suSend");
    await page.fill("#suOtp", "123456");
    await page.click("#suVerify");
    await page.fill("#suPin", "1234");
    await page.fill("#suPin2", "1234");
    await page.click("#suFinish");
    await expect(page.locator("#myVpa")).toContainText("@psp1");

    await page.click('button[data-pay="VPA"]');
    await page.fill("#payTarget", "shop@psp2");
    await page.fill("#payAmt", "250");
    await page.click("#payNext");
    await page.fill("#cfPin", "1234");
    await page.click("#cfPay");
    await expect(page.locator("#rsTitle")).toHaveText("₹250.00 paid");

    await page.click('button[data-view="mandates"]');
    await expect(page.locator("#mandateList")).toContainText("Acme Cloud Pro");
  });

  test("Project 4 Mandates Dashboard loads cleanly", async ({ page }) => {
    await page.goto("/p4/");
    await expect(page.locator("body")).toContainText(/Mandate|Subscription/i);
  });

  test("New UI panels render cleanly across P1 (IMPS/NEFT/RTGS + ISO 20022), P2 (Vault Fingerprint), and P3 (NPCI UDIR)", async ({
    page,
  }) => {
    await page.goto("/p1/");
    await expect(page.locator("body")).toContainText("Bank rails & ISO 20022");
    await expect(page.locator("#view-rails")).toContainText("ISO 20022 XML inspector");

    await page.goto("/p2/");
    await expect(page.locator("#vaultFpInput")).toBeAttached();
    await expect(page.locator("body")).toContainText("Card vault fingerprint lookup");

    await page.goto("/p3/");
    await expect(page.locator("#udirCode")).toBeAttached();
    await expect(page.locator("body")).toContainText("NPCI UDIR dispute");
  });
});
