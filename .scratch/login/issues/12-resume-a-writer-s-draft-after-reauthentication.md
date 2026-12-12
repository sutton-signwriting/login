# 12: Resume a writer's draft after reauthentication

**What to build:** Demonstrate the SignPuddle client contract with a writer who can resume unsaved work after signing in again.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Recommended model tier:** default sol

**User stories:** [Spec stories 15, 17, 18](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Preserve the draft in partner-owned storage across token expiry, application or issuer session expiry, and reauthentication. Bind it to the writer's `(iss, sub)` and keep access restricted to that writer.
- [x] Resume the draft for the same writer, including when their email or profile changes. A different account or issuer cannot read or save the original draft.
- [x] Recheck the writer's current authority for the target resource before saving, including any required Collection Grant. Keep draft and collection writes on the partner side.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use a synthetic SignPuddle-like client and a controllable clock to demonstrate token expiry, application and issuer session expiry, and reauthentication. Verify that the same account recovers the draft, another account cannot see it, and an authority change prevents saving.

## Verification

- The synthetic partner kept drafts in its own PostgreSQL database. A writer edited a draft after access token expiry and recovered it after both sessions expired and their Verified Email and profile changed.
- In the same browser, another account and another issuer with the same subject could each edit their own draft. Neither could access or save the original writer's draft, even with both grants.
- A save required current Site-Scoped authority and an explicit local Collection Grant. Denied saves left the draft and collection intact, even when the read cache still showed the withdrawn Site-Scoped Grant.

## Review

- The standards review found that a delayed save could outlast the application session. The partner now checks the deadline under the session lock and rolls back the entire save if the deadline passes while the write waits.
- The spec review identified missing same-browser account-switch coverage. The test now signs the writer out through the issuer, verifies the partner session ends, switches accounts and issuers, and returns to the original writer.
