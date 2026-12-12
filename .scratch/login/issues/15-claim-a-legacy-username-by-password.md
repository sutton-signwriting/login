# 15: Claim a legacy username by password

**What to build:** Let a signed-in Global Account holder connect a specific historical SignPuddle 2.0 username using its password, including when several usernames share a saved email address.

**Blocked by:** [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** ready-for-agent

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 9, 10, 11](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Offer **Connect your existing SignPuddle account** as a separate authenticated flow. Check the named `sp20` account against isolated claim data under strict throttling and generic responses. Legacy MD5 proof is available only within the claim flow.
- [ ] For correct proof of an unclaimed username, atomically persist a Legacy Identity and clear that legacy MD5 hash. Enforce one owner per `(source, legacy_username)` and allow several independently proven links for one Account UUID.
- [ ] Preserve the existing owner on conflicting or concurrent claims. Make unresolved claims eligible for the review flow in ticket 16.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Generate synthetic legacy hashes from synthetic passwords. Exercise a correct password on a shared address, incorrect or unknown usernames, throttling, multiple links, and simultaneous claims for the same username. Verify exactly one owner and transactional hash clearing after success, with no link from failed proof.
