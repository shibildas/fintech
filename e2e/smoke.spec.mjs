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

  test("Project 2 Demo Store & Hosted Checkout render cleanly", async ({ page }) => {
    await page.goto("/p2/store");
    await expect(page.locator("h1")).toContainText("Acme Demo Store");
    await expect(
      page.locator("button", { hasText: "Buy with Hosted Checkout" }).first()
    ).toBeVisible();
  });

  test("Project 3 Mobile-First PWA Pay Flow & Mandate Approval tab work", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/p3/mobile");
    await expect(page.locator("h1")).toContainText("UPI Mobile");

    await page.click('button[data-view="mandates"]');
    await expect(page.locator("#mandateList")).toContainText("Acme Cloud Pro");
  });

  test("Project 4 Mandates Dashboard loads cleanly", async ({ page }) => {
    await page.goto("/p4/");
    await expect(page.locator("body")).toContainText(/Mandate|Subscription/i);
  });
});
