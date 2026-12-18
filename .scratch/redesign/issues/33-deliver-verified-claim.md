# 33: Deliver a verified Account Claim to SignPuddle

**What to build:** Give the paired SignPuddle service trustworthy proof of a completed Account Claim through the existing successful claim transition.

**Blocked by:** None (can start immediately)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 41, 42](../spec.md#user-stories)

**Execution profile:** `-p astra` — High reasoning effort was used for the signed Login–SignPuddle contract, acknowledgement authentication, idempotency, replay protection and transactional delivery state. A forged or misdirected proof could grant ownership and administrative access in another service.

**Wayfinder:** 08 · Restored rights, 22 · Linking stays in Login

## Acceptance criteria

- [x] Record delivery work atomically with each successful link. A rolled-back, canceled or failed claim produces no deliverable proof. Use the existing claim paths to demonstrate this independently of later UI work.
- [x] Specify and exercise an authenticated delivery and acknowledgement contract with the synthetic receiver. Bind issuer, stable subject, source, exact username, audience, freshness and a stable claim reference. Exclude credentials, email and assistance evidence.
- [x] Require the intended environment and recipient. Reject altered, stale or misdirected assertions. Accept a repeat of a completed delivery without repeating the effect. Keep Login and SignPuddle databases separate.
- [x] Preserve distinct names for one subject. Login creates no Site Grant. The receiving contract supports transfer of still-owned Entries, retention of reassigned Entries, owner editing subject to site privileges and the highest historical Collection Grant per Collection.

## Test requirements

Use isolated issuers and a synthetic receiver to check successful proof, wrong audience, wrong issuer, tampering, replay and rollback. Leave actual ownership, permission enforcement and ordinary Entry controls to SignPuddle.

Use synthetic data only.
