# 12: Resume a writer's draft after reauthentication

**What to build:** Demonstrate the SignPuddle client contract with a writer who can resume unsaved work after signing in again.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** ready-for-agent

**Recommended model tier:** default sol

**User stories:** [Spec stories 15, 17, 18](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Preserve the draft in partner-owned storage across token expiry, application or issuer session expiry, and reauthentication. Bind it to the writer's `(iss, sub)` and keep access restricted to that writer.
- [ ] Resume the draft for the same writer, including when their email or profile changes. A different account or issuer cannot read or save the original draft.
- [ ] Recheck the writer's current authority for the target resource before saving, including any required Collection Grant. Keep draft and collection writes on the partner side.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use a synthetic SignPuddle-like client and a controllable clock to demonstrate token expiry, application and issuer session expiry, and reauthentication. Verify that the same account recovers the draft, another account cannot see it, and an authority change prevents saving.
