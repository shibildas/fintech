import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildConsumerPwaManifest, renderConsumerMobilePwaHtml } from "../src/mobile-pwa-ui.ts";

describe("Slice 3 — Project 3 Mobile-First PWA Pay Flow & In-App Mandate Approval", () => {
  it("builds a valid standalone Web App Manifest and accessible mobile HTML shell", () => {
    const manifest = buildConsumerPwaManifest();
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "./mobile");

    const html = renderConsumerMobilePwaHtml();
    assert.match(html, /rel="manifest"/);
    assert.match(html, /min-height:48px/);
    assert.match(html, /aria-live="assertive"/);
    assert.match(html, /fintech_p3_pending_txns/);
    assert.match(html, /\/api\/mandates/);
  });
});
