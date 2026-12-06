import { validateRiskRuleAst, type RiskRuleAstNode } from "@fintech/core";

/**
 * Slice 4 — Schema-Validated LLM Risk Rule Compiler & Dispute Case Summarizer
 * (Cross-Track Skill #7: Production LLM feature with strict output validation & fallbacks)
 *
 * - Never executes untrusted code: compiles natural-language analyst policies into
 *   allowlisted JSON ASTs validated by `validateRiskRuleAst()` (max depth 12).
 * - Always stages newly compiled rules into `SHADOW` mode (never directly to `ACTIVE`).
 * - Uses native Node 24 `fetch` against Gemini when `GEMINI_API_KEY` is configured,
 *   and falls back deterministically when offline, unconfigured, or if LLM output fails schema validation.
 */

export const ALLOWED_COPILOT_RISK_FEATURES = new Set<string>([
  "amount_paise",
  "is_new_counterparty",
  "is_new_device_24h",
  "velocity_10m_count",
  "velocity_24h_paise",
  "collect_fanout_1h",
  "hour_ist",
  "is_blacklisted",
]);

export interface CompiledShadowRiskRule {
  rule_id: string;
  description: string;
  weight: number;
  staged_state: "SHADOW";
  ast: RiskRuleAstNode;
  source: "llm" | "deterministic_fallback";
  validation_passed: true;
  fallback_reason: string | null;
}

export interface DisputeSummaryResult {
  dispute_id: string;
  headline: string;
  recommended_action: string;
  sla_status: string;
  source: "llm" | "deterministic_fallback";
}

export type LlmJsonProvider = (systemPrompt: string, userPrompt: string) => Promise<string>;

let runtimeGeminiOverride: boolean | null = null;

/**
 * Sets or clears a runtime override for the Gemini Copilot feature flag (Admin Ops toggle).
 */
export function setGeminiCopilotFlag(enabled: boolean | null): boolean {
  runtimeGeminiOverride = enabled;
  return isGeminiCopilotEnabled();
}

/**
 * Returns true only when `ENABLE_GEMINI_COPILOT=true` (or enabled via Admin runtime toggle).
 * Defaults to `false` so live LLM calls are opt-in and never fire unexpectedly.
 */
export function isGeminiCopilotEnabled(): boolean {
  if (runtimeGeminiOverride !== null) return runtimeGeminiOverride;
  return process.env.ENABLE_GEMINI_COPILOT?.trim().toLowerCase() === "true";
}

/**
 * Default Gemini REST provider over native `fetch` (returns null if feature flag is off or key unset).
 */
async function callGeminiIfConfigured(
  systemPrompt: string,
  userPrompt: string
): Promise<{ text: string | null; reason: string | null }> {
  if (!isGeminiCopilotEnabled()) {
    return { text: null, reason: "GEMINI_FEATURE_FLAG_DISABLED" };
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { text: null, reason: "LLM_API_KEY_NOT_CONFIGURED" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\nPolicy: ${userPrompt}` }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.1 },
      }),
    });
    if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}`);
    const payload = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return { text: payload.candidates?.[0]?.content?.parts?.[0]?.text ?? null, reason: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deterministic natural-language parser fallback for offline/Render-free-tier operation
 * or when an upstream LLM produces malformed or disallowed AST fields.
 */
export function deterministicCompileRuleFallback(
  prompt: string,
  ruleId: string,
  fallbackReason: string | null
): CompiledShadowRiskRule {
  const lower = prompt.toLowerCase();
  const children: RiskRuleAstNode[] = [];

  const rupeeMatch =
    lower.match(/(?:rs\.?|inr|₹)\s*([0-9,]+)/i) ?? lower.match(/(\d{3,7})\s*(?:rupees|inr)/i);
  const amountPaise = rupeeMatch ? Number(rupeeMatch[1].replace(/,/g, "")) * 100 : 200_000;
  children.push({ type: "CMP", field: "amount_paise", op: "GTE", value: amountPaise });

  if (
    lower.includes("new counterparty") ||
    lower.includes("first time") ||
    lower.includes("unknown")
  ) {
    children.push({ type: "CMP", field: "is_new_counterparty", op: "EQ", value: true });
  }
  if (lower.includes("new device") || lower.includes("24h")) {
    children.push({ type: "CMP", field: "is_new_device_24h", op: "EQ", value: true });
  }
  if (lower.includes("night") || lower.includes("late")) {
    children.push({ type: "CMP", field: "hour_ist", op: "LTE", value: 5 });
  }

  const ast: RiskRuleAstNode = children.length === 1 ? children[0]! : { type: "AND", children };
  validateRiskRuleAst(ast, ALLOWED_COPILOT_RISK_FEATURES);

  const weight = lower.includes("decline") || lower.includes("block") ? 80 : 45;
  return {
    rule_id: ruleId,
    description: prompt.trim().slice(0, 180) || "Deterministic threshold rule",
    weight,
    staged_state: "SHADOW",
    ast,
    source: "deterministic_fallback",
    validation_passed: true,
    fallback_reason: fallbackReason,
  };
}

/**
 * Compiles a natural-language fraud policy into a schema-validated JSON AST staged in SHADOW mode.
 */
export async function compileNaturalLanguageRule(params: {
  prompt: string;
  ruleId?: string;
  llmProvider?: LlmJsonProvider;
}): Promise<CompiledShadowRiskRule> {
  const prompt = params.prompt.trim();
  if (prompt.length < 6) {
    throw Object.assign(new Error("Policy prompt must be at least 6 characters"), {
      statusCode: 400,
    });
  }
  const ruleId = params.ruleId ?? `SHADOW_RULE_${Date.now()}`;
  const systemPrompt =
    "Return strict JSON: { description: string, weight: number (1..100), ast: RiskRuleAstNode } using ONLY fields: " +
    [...ALLOWED_COPILOT_RISK_FEATURES].join(", ");

  try {
    let raw: string | null;
    let skipReason: string | null = null;
    if (params.llmProvider) {
      raw = await params.llmProvider(systemPrompt, prompt);
    } else {
      const res = await callGeminiIfConfigured(systemPrompt, prompt);
      raw = res.text;
      skipReason = res.reason;
    }

    if (!raw) {
      return deterministicCompileRuleFallback(
        prompt,
        ruleId,
        skipReason ?? "LLM_API_KEY_NOT_CONFIGURED"
      );
    }

    const parsed = JSON.parse(raw) as {
      description?: unknown;
      weight?: unknown;
      ast?: RiskRuleAstNode;
    };
    if (
      typeof parsed.weight !== "number" ||
      !Number.isInteger(parsed.weight) ||
      parsed.weight < 1 ||
      parsed.weight > 100
    ) {
      throw new Error("LLM weight must be an integer between 1 and 100");
    }
    if (!parsed.ast) {
      throw new Error("LLM response missing ast");
    }
    validateRiskRuleAst(parsed.ast, ALLOWED_COPILOT_RISK_FEATURES);

    return {
      rule_id: ruleId,
      description:
        typeof parsed.description === "string" && parsed.description.trim().length > 0
          ? parsed.description.trim().slice(0, 180)
          : prompt.slice(0, 180),
      weight: parsed.weight,
      staged_state: "SHADOW",
      ast: parsed.ast,
      source: "llm",
      validation_passed: true,
      fallback_reason: null,
    };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return deterministicCompileRuleFallback(prompt, ruleId, `LLM_VALIDATION_FALLBACK: ${reason}`);
  }
}

/**
 * Generates a structured ops/regulator summary for a dispute case file with deterministic fallback.
 */
export function summarizeDisputeCaseFile(caseFile: {
  dispute_id: string;
  category: string;
  state: string;
  amount_paise: number;
  switch_rrn: string;
  sla_deadline_iso?: string;
}): DisputeSummaryResult {
  const inr = (caseFile.amount_paise / 100).toFixed(2);
  const recommended =
    caseFile.category === "DEBITED_NOT_CREDITED"
      ? "Verify Switch 0420 reversal status for RRN; auto-credit customer if reversal settled."
      : "Review risk decision trail and bank EOD reconciliation logs before SLA expiry.";

  return {
    dispute_id: caseFile.dispute_id,
    headline: `Dispute ${caseFile.dispute_id} (${caseFile.category}) for ₹${inr} on RRN ${caseFile.switch_rrn} is currently ${caseFile.state}.`,
    recommended_action: recommended,
    sla_status: caseFile.sla_deadline_iso
      ? `Due by ${caseFile.sla_deadline_iso}`
      : "Within 5-day SLA",
    source: "deterministic_fallback",
  };
}
