# 27: Add a Site Grant through Guided review

**What to build:** Guide an authorized administrator from a selected person to a confirmed new country or region Site Grant.

**Blocked by:** [26: Find a person and inspect authorized Site Grants](26-inspect-site-grants.md)

**Status:** ready-for-agent

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 33, 35](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 16 · Guided B · c838a39

## Acceptance criteria

- [ ] Follow Guided B. Choose a registered site or authorized All sites, then a whole country or a valid region. Explain that All sites includes future sites in this environment.
- [ ] Choose View, Add, Edit, Manage or Admin. Reject invalid combinations and exact duplicates. Review the person, affected sites and places, proposed role and assignments left unchanged.
- [ ] Allow cancellation without writing. Recheck authority, site registration, geography, target and live session before confirmation. After the 15-minute recent-authentication window return the same administrator to review and require confirmation again.
- [ ] Show the refreshed grant list after success. Keep global administration operator-only and leave Collection Grants and private Collection access unchanged.

## Test requirements

Exercise site-specific and universal additions through issuer forms. Check mismatched regions, forged scopes, duplicates, canceled changes and reauthentication. Verify applicable and unrelated client UserInfo results.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
