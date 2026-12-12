# 13: Appoint global admins and recover accounts by CLI

**What to build:** Let a Nexus operator bootstrap, appoint and remove global admins and perform evidence-based Global Account recovery from the Operator CLI over SSH.

**Blocked by:** [06: Reset a password or change Verified Email](06-reset-a-password-or-change-verified-email.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: operator-only Nexus CLI for global-admin grants/revocations, break-glass recovery, Postgres + journald audit)

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 2, 14, 27](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Support bootstrap and every global-admin grant or revocation through the Operator CLI. Enforce the operator-only boundary on all web grant mutations, including attempts to create, broaden to, or revoke single-site global-admin grants.
- [x] Let the operator record evidence assessment and resolve a manual recovery case. Require established ownership and verification of any replacement mailbox before switching account access. Preserve the Account UUID and leave access unchanged for unresolved or denied cases.
- [x] Audit operator, action, target, time and outcome in both Login's audit table and journald. Keep passwords and token material out of both. Verify resulting authority through the same lookup the web application uses.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Invoke the CLI against isolated PostgreSQL with synthetic operators and accounts. Verify bootstrap, appointment, revocation, audit records in both destinations, and authority changes visible through the service.
- Exercise supported and denied recovery outcomes and verification of a replacement mailbox. Attempt equivalent global mutations and recovery through web forms and verify refusal, including for a global-admin grant restricted to one site.

## Verification

- A partner's live UserInfo response reflected CLI bootstrap, named-site appointment and revocation. Authenticated requests to admin grant URLs were refused, and submitting grant fields on a valid profile form left authority unchanged. Ticket 14 covers the country and region grant forms when they are added. The web grant writer could change geographic grants and could not create, broaden to or remove universal or named-site global grants.
- Synthetic cases exercised denial, unresolved ownership, a purpose-bound replacement mailbox link and CLI-only resolution. The recovered Account UUID survived the password reset.
- A local journald smoke test matched the committed PostgreSQL audit event by UUID, including redelivery after a simulated journal outage. The isolated CLI tests captured audit delivery for grants and recovery and checked for credential and token disclosure.
