# 28: Change or revoke a Site Grant safely

**What to build:** Let an administrator see exactly what changes and what access survives before editing or revoking a Site Grant.

**Blocked by:** [27: Add a Site Grant through Guided review](27-add-site-grant.md)

**Status:** ready-for-agent

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 33, 34, 35](../spec.md#user-stories)

**Execution profile:** `-p astra` — High reasoning effort was used for security-sensitive authorization work. Scope boundaries, self-targeting and last-admin safeguards, reauthentication and atomic auditing all need to hold under concurrent changes.

**Wayfinder:** 16 · Guided B · c838a39

## Acceptance criteria

- [ ] For an edit use the Guided site, place and role steps. For revocation go directly to review. Display roles before and after, affected sites and places, unchanged assignments and preserved access from overlapping grants.
- [ ] Reject unchanged edits, duplicates and unauthorized original or proposed scopes. Leave self-targeted and global administration changes unavailable. Cancel without writing.
- [ ] Recheck the reviewed version, current authority and session inside the write transaction after lock waits. Deny stale confirmations. On required reauthentication return to review and require explicit confirmation again.
- [ ] Show refreshed assignments and preserve unrelated grants and Collection permissions. Privileged partner writes must check fresh authority even with a warm read cache.

## Test requirements

Revoke Add across all sites in Canada and verify separate SignPuddle Add in Quebec survives. Race edits and administrator revocation in PostgreSQL. Check both the response and subsequent site-filtered UserInfo.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
