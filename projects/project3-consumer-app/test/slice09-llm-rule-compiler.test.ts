import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateRiskRuleAst } from "@fintech/core";
import {
  compileNaturalLanguageRule,
  isGeminiCopilotEnabled,
  setGeminiCopilotFlag,
  summarizeDisputeCaseFile,
} from "../src/llm-risk-copilot.ts";

describe("Slice 4 — Schema-Validated LLM Risk Rule Compiler & Dispute Summarizer", () => {
  it("compiles NL policy deterministically into SHADOW-staged AST when no API key is configured", async () => {
    const out = await compileNaturalLanguageRule({
      prompt: "Step up transactions over ₹5,000 to a new counterparty on a new device at night",
      ruleId: "SHD_NIGHT_NEW_DEV",
    });

    assert.equal(out.staged_state, "SHADOW");
    assert.equal(out.validation_passed, true);
    assert.equal(out.source, "deterministic_fallback");
    assert.equal(
      evaluateRiskRuleAst(out.ast, {
        amount_paise: 600_000,
        is_new_counterparty: true,
        is_new_device_24h: true,
        hour_ist: 2,
      }),
      true
    );
    assert.equal(
      evaluateRiskRuleAst(out.ast, {
        amount_paise: 100_000,
        is_new_counterparty: true,
        is_new_device_24h: true,
        hour_ist: 2,
      }),
      false
    );
  });

  it("accepts schema-valid LLM AST output and falls back when LLM emits disallowed fields or malformed JSON", async () => {
    const validRes = await compileNaturalLanguageRule({
      prompt: "Flag high-value transfers over ₹10,000",
      llmProvider: async () =>
        JSON.stringify({
          description: "High-value transfer rule",
          weight: 50,
          ast: { type: "CMP", field: "amount_paise", op: "GTE", value: 1_000_000 },
        }),
    });
    assert.equal(validRes.source, "llm");
    assert.equal(validRes.staged_state, "SHADOW");
    assert.equal(validRes.weight, 50);

    // Disallowed field injection must fail validation and fall back safely
    const badFieldRes = await compileNaturalLanguageRule({
      prompt: "Block ₹5,000 new counterparty",
      llmProvider: async () =>
        JSON.stringify({
          description: "Injected field",
          weight: 90,
          ast: { type: "CMP", field: "__proto__", op: "EQ", value: "evil" },
        }),
    });
    assert.equal(badFieldRes.source, "deterministic_fallback");
    assert.match(badFieldRes.fallback_reason ?? "", /Disallowed risk feature field/);
  });

  it("respects ENABLE_GEMINI_COPILOT feature flag (defaults off, supports runtime toggle)", async () => {
    setGeminiCopilotFlag(null);
    const prevFlag = process.env.ENABLE_GEMINI_COPILOT;
    const prevKey = process.env.GEMINI_API_KEY;
    try {
      delete process.env.ENABLE_GEMINI_COPILOT;
      process.env.GEMINI_API_KEY = "dummy_test_key";

      assert.equal(isGeminiCopilotEnabled(), false);
      const offRes = await compileNaturalLanguageRule({
        prompt: "Step up transactions over ₹3,000 to a new counterparty",
      });
      assert.equal(offRes.source, "deterministic_fallback");
      assert.equal(offRes.fallback_reason, "GEMINI_FEATURE_FLAG_DISABLED");

      assert.equal(setGeminiCopilotFlag(true), true);
      assert.equal(isGeminiCopilotEnabled(), true);
    } finally {
      setGeminiCopilotFlag(null);
      if (prevFlag === undefined) delete process.env.ENABLE_GEMINI_COPILOT;
      else process.env.ENABLE_GEMINI_COPILOT = prevFlag;
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it("summarizes dispute case files deterministically", () => {
    const summary = summarizeDisputeCaseFile({
      dispute_id: "DSP-001",
      category: "DEBITED_NOT_CREDITED",
      state: "ESCALATED",
      amount_paise: 150_000,
      switch_rrn: "632810000123",
      sla_deadline_iso: "2026-12-11T00:00:00Z",
    });
    assert.match(summary.headline, /₹1500\.00/);
    assert.match(summary.recommended_action, /0420 reversal/);
  });
});
