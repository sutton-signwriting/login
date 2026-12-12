# 16: Recover a legacy username by email or review

**What to build:** Let an authenticated claimant recover a legacy username through a saved unshared mailbox or request evidence-based review when automatic proof is unavailable.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md), [15: Claim a legacy username by password](15-claim-a-legacy-username-by-password.md)

**Status:** ready-for-agent

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 9, 10, 11, 14](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] For an unshared saved address, send a purpose-bound recovery link through the outbound HTTPS adapter. Require an authenticated claimant and redeem the hashed, single-use token atomically within 15–30 minutes. Apply generic responses and IP and email throttling. A matching Global Account email alone confers no ownership.
- [ ] Queue email-only recovery for shared addresses, conflicting claims, and cases without a working password or valid saved email. Require a reviewer with current global admin authority covering Login and recent authentication. Claimant-supplied location cannot confer reviewer jurisdiction.
- [ ] Audit the review evidence assessment and outcome. An unresolved or denied case creates no link. On successful proof or approval, commit the link and clear the legacy hash in one transaction. Preserve unique ownership during concurrent submissions.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use synthetic legacy records and passwords, a capturing email adapter and a controllable clock. Cover unshared mailbox recovery, shared mailbox review, missing proof, conflicts, wrong-purpose or expired links, double redemption and generic responses.
- Verify that a local or stale reviewer cannot decide a case, unreviewed cases leave ownership unchanged, and concurrent successful paths produce one owner with the hash cleared.
