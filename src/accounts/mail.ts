export type SendMail = (message: { to: string; subject: string; text: string }) => Promise<void>;

export class MailDeliveryError extends Error {
  readonly quotaExceeded: boolean;

  constructor(readonly status?: number, readonly errorName?: string, readonly retryAfterSeconds?: number) {
    super("Transactional email delivery failed.");
    this.name = "MailDeliveryError";
    this.quotaExceeded = errorName === "daily_quota_exceeded" || errorName === "monthly_quota_exceeded";
  }
}

function retryAfter(value: string | null) {
  if (!value) return;
  if (/^\d+$/.test(value)) return Number(value);
  // Date.parse also accepts signed numbers and decimals as calendar dates.
  if (!/^[A-Za-z]{3}/.test(value)) return;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

// Only known provider identifiers may reach logs, even if a response echoes input in name.
const loggedErrors = new Set([
  "daily_quota_exceeded", "monthly_quota_exceeded", "rate_limit_exceeded", "application_error",
  "internal_server_error", "validation_error", "invalid_api_key", "missing_api_key", "restricted_api_key",
  "service_unavailable", "suspended_api_key", "email_above_quota", "invalid_permission", "method_not_allowed",
  "invalid_idempotency_key", "concurrent_idempotent_requests", "invalid_idempotent_request", "invalid_attachment",
  "resource_in_use", "resource_locked", "missing_required_parameter", "return_path_unavailable", "dns_lookup_failed",
  "daily_search_quota_exceeded", "run_quota_exceeded", "forge_not_enabled", "forge_unavailable",
  "invalid_from_address", "invalid_parameter", "missing_required_field", "invalid_access", "not_found",
]);

export const sendTransactionalMail: SendMail = async (message) => {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.LOGIN_MAIL_FROM;
  if (!key || !from) throw new Error("Transactional email is not configured.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, from }),
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const name = typeof body?.name === "string" ? body.name : undefined;
    console.error("Resend", response.status, loggedErrors.has(name) ? name : "unknown");
    throw new MailDeliveryError(response.status, name, retryAfter(response.headers.get("Retry-After")));
  }
};
