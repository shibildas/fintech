/**
 * Browser-side wording helpers for every dashboard: friendly names for service states,
 * readable labels and values for API fields, and error messages that say what to do next.
 * Loaded before SHELL_CLIENT_JS, which uses them.
 */
export const SHELL_WORDS_JS = String.raw`
    /* Plain-language names for the states the services return. */
    const STATUS_WORDS = {
      SUCCESS: ["Successful", "ok"], CAPTURED: ["Paid", "ok"], AUTHORIZED: ["Authorised", "ok"], ACTIVE: ["Active", "ok"],
      DELIVERED: ["Delivered", "ok"], PAID: ["Paid", "ok"], MATCHED: ["Matched", "ok"], ALLOW: ["Allowed", "ok"],
      SETTLED: ["Settled", "ok"], APPROVED: ["Approved", "ok"], CLOSED: ["Healthy", "ok"], RESOLVED: ["Resolved", "ok"],
      COMPLETED: ["Completed", "ok"], REFUNDED: ["Refunded", "neutral"], PARTIALLY_REFUNDED: ["Partly refunded", "neutral"],
      PENDING: ["Pending", "warn"], CREATED: ["Created", "neutral"], PROCESSING: ["Processing", "warn"], DEEMED: ["Awaiting bank", "warn"],
      PENDING_REAUTH: ["Needs approval", "warn"], PENDING_APPROVAL: ["Needs approval", "warn"], PENDING_AUTH: ["Needs approval", "warn"],
      RETRY_SCHEDULED: ["Will retry", "warn"], HALF_OPEN: ["Recovering", "warn"], STEP_UP: ["Extra check needed", "warn"],
      PAST_DUE: ["Payment overdue", "warn"], PAUSED: ["Paused", "warn"], OPEN: ["Open", "warn"], ESCALATED: ["Escalated", "warn"],
      REVERSED: ["Reversed (refunded)", "warn"], TRIALING: ["Trial", "neutral"], ATTEMPTED: ["In progress", "warn"],
      PROCESSED: ["Processed", "ok"], GENERATED: ["Ready", "ok"], HEALTHY: ["Healthy", "ok"], DEGRADED: ["Slow", "warn"],
      VOIDED: ["Cancelled", "neutral"], GAVE_UP: ["Failed", "err"], SENT: ["Sent", "ok"], SCHEDULED: ["Scheduled", "neutral"],
      FAILED: ["Failed", "err"], DECLINED: ["Declined", "err"], BLOCK: ["Blocked", "err"], BLOCKED: ["Blocked", "err"],
      REVOKED: ["Cancelled", "err"], CANCELLED: ["Cancelled", "err"], EXPIRED: ["Expired", "err"], REJECTED: ["Rejected", "err"],
      DEAD_LETTER: ["Gave up", "err"], DROPPED: ["Missing from bank file", "err"], TIMEOUT: ["Timed out", "err"]
    };
    function titleCase(s) { const t = String(s).toLowerCase().replaceAll("_", " "); return t.charAt(0).toUpperCase() + t.slice(1); }
    function statusText(state) { const w = STATUS_WORDS[String(state ?? "").toUpperCase()]; return w ? w[0] : titleCase(state ?? "—"); }
    function statusClass(state) {
      const w = STATUS_WORDS[String(state ?? "").toUpperCase()];
      if (w) return w[1];
      return /FAIL|DECLIN|ERROR|DENY|DOWN/i.test(String(state)) ? "err" : "neutral";
    }
    /** Badge for a state with a friendly label; the raw code stays in the tooltip for support staff. */
    function statusBadge(state) {
      return '<span class="badge ' + statusClass(state) + '" title="' + esc(state) + '">' + esc(statusText(state)) + '</span>';
    }

    /* Turns an API response into words a person can act on. */
    const KEY_WORDS = {
      rrn: "Bank reference (RRN)", umrn: "Mandate number (UMRN)", vpa: "UPI ID", payer_vpa: "From", payee_vpa: "To",
      payerVpa: "From", payeeVpa: "To", id: "Reference", state: "Status", status: "Status", response_code: "Bank response code",
      acquirer_id: "Processed by", attempt_count: "Attempts", event_type: "Event", createdAt: "Created", created_at: "Created"
    };
    const HIDDEN_KEYS = /hash|secret|signature|pem|nonce|proof|salt|cookie|password|^token$|rawPin|pin$/i;
    function humanKey(k) {
      if (KEY_WORDS[k]) return KEY_WORDS[k];
      const words = String(k).replace(/_?paise$/i, "").replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").trim().toLowerCase();
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
    function humanValue(k, v) {
      if (v === null || v === undefined || v === "") return "—";
      if (/paise$/i.test(k) && typeof v === "number") return formatInr(v);
      if (typeof v === "boolean") return v ? "Yes" : "No";
      if (/(^|_)(at|At)$|At$|time/i.test(k) && typeof v === "string" && !isNaN(Date.parse(v))) return formatWhen(v);
      if (/^(state|status|decision)$/i.test(k)) return statusText(v);
      return String(v);
    }
    function autoDetails(body) {
      if (!body || typeof body !== "object" || Array.isArray(body)) return [];
      let src = body;
      const objKeys = Object.keys(body).filter(k => body[k] && typeof body[k] === "object" && !Array.isArray(body[k]));
      if (objKeys.length === 1 && Object.keys(body).length <= 2) src = body[objKeys[0]];
      return Object.keys(src)
        .filter(k => !HIDDEN_KEYS.test(k) && (src[k] === null || typeof src[k] !== "object"))
        .sort((a, b) => (/^(state|status|decision)$/i.test(b) ? 1 : 0) - (/^(state|status|decision)$/i.test(a) ? 1 : 0))
        .slice(0, 7)
        .map(k => [humanKey(k), humanValue(k, src[k])]);
    }
    function friendlyError(status, body) {
      const rawFull = String((body && (body.error || body.message)) ?? "");
      const raw = rawFull.replace(/^(Forbidden|Unauthorized|Conflict|Bad Request|Not Found|Unprocessable Entity)?\s*(\(HTTP \d+\))?\s*:\s*/i, "").trim();
      if (status === 0) return "Can't reach the server. Check that the app is running and try again.";
      if (status === 401 && /session|missing|sign/i.test(rawFull)) return "Your session has ended. Sign in again.";
      if (status === 403 && /admin role|invalid role/i.test(rawFull)) return "Only admins can do this. Sign in with an admin account.";
      if (status >= 500 && !raw) return "Something went wrong on our side. Try again in a moment.";
      if (!raw) return "That didn't work (error " + status + "). Try again.";
      return raw.charAt(0).toUpperCase() + raw.slice(1);
    }
`;
