# 04: Register with a six-digit email code

**What to build:** Let a visitor create and enter a new Global Account by typing the six-digit code sent to their email.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 4, 7](../spec.md#user-stories)

**Execution profile:** `-p astra` — Code guessing, competing verifications and session creation must never admit an existing account.

**Wayfinder:** 09 · Registration · 3b7ef5f

## Acceptance criteria

- [ ] Collect email, password and confirmation only. Require matching passwords of at least 12 characters and use Argon2id. Existing credentials remain usable.
- [ ] Trim and lowercase email consistently. Keep duplicate-address responses neutral. Deliver a six-digit code through transactional mail and store only a protected digest bound to the registration, address and purpose.
- [ ] Limit attempts and throttle by canonical address and IP. Accept a code once within 20 minutes. Wrong, expired or replayed proofs cannot activate a session.
- [ ] Activate one new account and sign in its holder atomically without a second password prompt. Never sign into an existing account via registration. Offer optional profile Save or Skip for now.

## Test requirements

Use captured mail, a controlled clock and PostgreSQL to race equivalent addresses and double redemption. Check the winning credential, session and Account UUID, denied pre-verification access and absence of historical matches before proof.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
