# 04: Register with a six-digit email code

**What to build:** Let a visitor create and enter a new Global Account by typing the six-digit code sent to their email.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: high, via `-p astra`). The session used `-p astra` because registration, verification codes, throttling and atomic activation are security-sensitive.

**Implementation:** `90a4712`, `c2467ae`

**User stories:** [Spec stories 4, 7](../spec.md#user-stories)

**Execution profile:** `-p astra` — Code guessing, competing verifications and session creation must never admit an existing account.

**Wayfinder:** 09 · Registration · 3b7ef5f

## Acceptance criteria

- [x] Collect email, password and confirmation only. Require matching passwords of at least 12 characters and use Argon2id. Existing credentials remain usable.
- [x] Trim and lowercase email consistently. Keep duplicate-address responses neutral. Deliver a six-digit code through transactional mail and store only a protected digest bound to the registration, address and purpose.
- [x] Limit attempts and throttle by canonical address and IP. Accept a code once within 20 minutes. Wrong, expired or replayed proofs cannot activate a session.
- [x] Activate one new account and sign in its holder atomically without a second password prompt. Never sign into an existing account via registration. Offer optional profile Save or Skip for now.

## Test requirements

Use captured mail, a controlled clock and PostgreSQL to race equivalent addresses and double redemption. Check the winning credential, session and Account UUID, denied pre-verification access and absence of historical matches before proof.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- fd5928460e2e3f7ba84d87a176b32e9a0e28dcc0` exited 0. Lint, typechecking and all 116 tests passed with no skips or cancellations. PostgreSQL races confirmed that only the winning credential created a session for the new Account UUID. A forced session failure rolled back activation and proof consumption. Captured mail and a controlled clock covered the five-guess cap, throttling, expiry and replay. Chromium covered Portuguese signup and optional profile setup without JavaScript, plus password controls and an Arabic verification form with JavaScript enabled.

## Review

### Standards

Shared the password minimum and code length between the server and forms. Added checks for swapped code digests and foreign origins with valid form tokens. Verified that a live password reset token cannot claim a Legacy Account and renamed the test helper that registers a holder. The reviewer confirmed all five findings were resolved.

### Spec

The reviewer confirmed the ticket requirements and found no scope or behavior issues in either implementation commit.
