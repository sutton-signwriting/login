# 15: Claim a legacy username by password

**What to build:** Let a signed-in Global Account holder connect a specific historical SignPuddle 2.0 username using its password, including when several usernames share a saved email address.

**Blocked by:** [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: rate-limited legacy `sp20` MD5 proof, atomic hash clearing, anti-enumeration)

**Implementation:** `76c24c3`, `813fde1`

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 9, 10, 11](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Offer **Connect your existing SignPuddle account** as a separate authenticated flow. Check the named `sp20` account against isolated claim data under strict throttling and generic responses. Legacy MD5 proof is available only within the claim flow.
- [x] For correct proof of an unclaimed username, atomically persist a Legacy Identity and clear that legacy MD5 hash. Enforce one owner per `(source, legacy_username)` and allow several independently proven links for one Account UUID.
- [x] Preserve the existing owner on conflicting or concurrent claims. Make unresolved claims eligible for the review flow in ticket 16.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Generate synthetic legacy hashes from synthetic passwords. Exercise a correct password on a shared address, incorrect or unknown usernames, throttling, multiple links, and simultaneous claims for the same username. Verify exactly one owner and transactional hash clearing after success, with no link from failed proof.

## Verification

- A Brazilian Portuguese Chromium session with JavaScript disabled followed the account link, submitted a synthetic SignPuddle password, and found the connected username on the returned page.
- Two synthetic SignPuddle usernames sharing a recovery address linked independently to one Global Account. A matching Verified Email and an incorrect password left ownership and the hash intact.
- The claim route rejected unauthenticated submissions, invalid CSRF proof and missing fields. Unknown usernames and incorrect passwords received the same response. Tests exercised the IP, Verified Email and username limits with a controlled clock.
- Concurrent claims produced one owner and one pending review request. A forced database error during hash clearing rolled back the link. Retrying after the error completed the claim.
- Typechecking and all 74 tests passed after review.

## Review

### Standards

Documented and exercised the claim permissions for a non-owner PostgreSQL web role. Clarified that an existing owner's retry does not create a pending request. The account page routes now receive their services as named dependencies.

### Spec

Added localized server-side validation for missing usernames and passwords. Ticket 16 covers mailbox recovery and decisions on pending review requests.
