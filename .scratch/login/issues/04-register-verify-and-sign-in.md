# 04: Register, verify and sign in

**What to build:** Let a new contributor create a Global Account with email and a confirmed password, verify mailbox control, and sign in using a localized browser flow.

**Blocked by:** [02: Navigate localized pages without JavaScript](02-navigate-localized-pages-without-javascript.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: Argon2id, email verification tokens, anti-enumeration, rate limiting)

**Implementation:** `7e9de84`

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 1, 2, 3, 8, 12](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Collect only email, password and confirmation. Provide a usable path after verification that requires no profile fields. Keep legacy Account Claims a separate authenticated flow.
- [x] Trim surrounding whitespace and lowercase the whole address consistently for storage, comparison, lookup and throttling. Enforce one unique canonical Verified Email per active account at write time. Assign a permanent Account UUID and store the new password with Argon2id.
- [x] Send verification through the outbound HTTPS transactional adapter. Persist only the token hash, bind it to its purpose, expire it after 15–30 minutes, and consume it atomically. Require verification before sign-in.
- [x] Use generic signup, verification and sign-in responses where account existence could be exposed. Throttle by IP and canonical email. Protect state-changing forms on the server.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use isolated PostgreSQL, a capturing email adapter, a controllable clock, and a browser with JavaScript disabled. Verify the signup-to-sign-in path and a password mismatch, as well as refusal before mailbox proof.
- Cover address case and whitespace, competing signups or verifications, expired and wrong-purpose tokens, double redemption, generic responses, and both throttling dimensions.

## Verification

- Chromium with JavaScript disabled completed signup, mailbox verification, sign-in, a return visit and sign-out in Brazilian Portuguese. Password mismatch and sign-in before verification were rejected.
- Tests used isolated PostgreSQL, a capturing email adapter and a controlled clock. They covered competing credentials, concurrent redemption, replay, expiry, wrong-purpose tokens, canonical email uniqueness, generic responses, both throttle dimensions and server-side form protection.
- Typechecking and all 13 tests passed after review. Deployment setup for the database, HTTPS mail and nginx is in the README.
