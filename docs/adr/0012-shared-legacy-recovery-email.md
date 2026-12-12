# ADR 0012 — Shared legacy recovery email

Accepted · Q5 · 2026-12-12

Several historical SignPuddle usernames may share a recovery address. Rate-limited password proof against the named, unclaimed account's MD5 hash claims that username automatically, even on a shared address. Complete the link and clear the hash immediately in one transaction.

Email-only recovery for a shared address goes to audited manual review because mailbox control alone cannot distinguish owners. ADR 0004 continues to govern unambiguous email recovery, conflicting claims and missing proof.
