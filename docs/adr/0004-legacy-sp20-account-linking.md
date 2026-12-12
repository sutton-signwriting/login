# ADR 0004: Legacy SignPuddle 2.0 Account Claiming

- **Status:** Accepted (carried from `~/Office/platform-plan/.scratch/platform/map.md`, `09e55f5`)

## Decision

- Link a legacy `sp20` account (keyed by legacy `user.name`) to one authenticated Global Account via either:
  1. One-time proof of legacy username + `md5(password)` against an isolated, strictly rate-limited claim table, OR
  2. Email-verification recovery for legacy accounts that have a saved email address.
- Immediately delete/clear the legacy MD5 hash once an account is claimed and upgraded to the Argon2id global account.
- Route conflicting claims or accounts with neither a working password nor a valid email to an admin review queue.
- Never commit real `security.db` user records, emails, or hashes into git or test fixtures; use synthetic data only.
