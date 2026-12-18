# 07: Present lost-mailbox recovery in Orbit

**What to build:** Carry the current recovery process into Orbit for people who have lost both password and mailbox access.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 9](../spec.md#user-stories)

**Execution profile:** `-p quick` — Only the presentation of the existing operator recovery flow changes.

**Wayfinder:** 02 · Existing recovery behavior, 10 · Orbit styling only · c9e82d2

## Acceptance criteria

- [ ] Keep the existing lost-access route available from password recovery with localized, labeled previous-address and contact-address fields.
- [ ] Preserve neutral acknowledgement and existing replacement-mailbox confirmation. Opening a case or confirming a mailbox alone never grants access.
- [ ] Retain audited Operator CLI recovery and all existing authority checks. Leave historical Account Claim assistance separate.

## Test requirements

Exercise intake and mailbox confirmation using the existing recovery forms and operator tests. Verify sign-in stays unchanged until an authorized operator completes recovery.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
