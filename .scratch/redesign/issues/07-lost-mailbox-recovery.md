# 07: Present lost-mailbox recovery in Orbit

**What to build:** Carry the current recovery process into Orbit for people who have lost both password and mailbox access.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (low reasoning effort)

**Implementation:** `ad59397`, `05fc111`

**User stories:** [Spec stories 9](../spec.md#user-stories)

**Execution profile:** `-p quick` — Only the presentation of the existing operator recovery flow changes.

**Wayfinder:** 02 · Existing recovery behavior, 10 · Orbit styling only · c9e82d2

## Acceptance criteria

- [x] Keep the existing lost-access route available from password recovery with localized, labeled previous-address and contact-address fields.
- [x] Preserve neutral acknowledgement and existing replacement-mailbox confirmation. Opening a case or confirming a mailbox alone never grants access.
- [x] Retain audited Operator CLI recovery and all existing authority checks. Leave historical Account Claim assistance separate.

## Test requirements

Exercise intake and mailbox confirmation using the existing recovery forms and operator tests. Verify sign-in stays unchanged until an authorized operator completes recovery.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 0243ba0007b2d1429dde7f7f4ffece60b5618b37` exited 0 after a clean `npm ci`. Lint, typechecking and all 129 tests passed with no skips or cancellations.

Chromium exercised Portuguese intake, localized validation and retry, and Arabic mailbox confirmation with JavaScript disabled. With JavaScript enabled, it checked the language selector and the password visibility control on return to sign-in. The synthetic recovery tests confirmed that intake and mailbox confirmation leave sign-in unchanged until authorized Operator CLI recovery.

## Review

### Standards

Added coverage for retained input and retry after localized validation. Consolidated proof-token handling in the shared language selector. Re-review found no outstanding findings.

### Spec

Extended Chromium coverage to submit mailbox confirmation with JavaScript disabled and exercise password visibility with JavaScript enabled. Re-review found no outstanding findings.
