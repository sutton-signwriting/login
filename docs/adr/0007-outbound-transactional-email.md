# ADR 0007: Outbound Transactional Email and Anti-Enumeration Guardrails

- **Status:** Accepted (carried from Sysadmin Nexus approval, `09e55f5`)

## Decision

- Use an outbound HTTPS transactional email adapter (e.g. Resend Free sending from `noreply@login.signwriting.org` with dedicated SPF/DKIM/DMARC in Cloudflare) rather than running local Postfix on `nexus`.
- Use single-use hashed tokens with 15-30 minute expiry for email verification, password reset, and legacy email recovery.
- Return generic responses on login, reset, verify, and claim routes to prevent account enumeration, protected by per-IP and per-email rate limiting.
