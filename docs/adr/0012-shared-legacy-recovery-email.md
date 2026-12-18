# ADR 0012 — Shared legacy recovery email

Accepted · Q5 · 2026-12-12

Several historical SignPuddle usernames may share a recovery address. Rate-limited password proof against the named, unclaimed account's MD5 hash claims that username automatically, even on a shared address. Complete the link and clear the hash immediately in one transaction.

Wayfinder 05 supersedes the original shared-address review rule. Verified control of the saved mailbox alone suffices for any or all associated unclaimed SignPuddle 2 usernames, even when different people shared it. Use the current Verified Email or a single-use recovery link bound to the requesting Global Account and saved mailbox. Sharing alone neither blocks issuance or redemption nor opens a review.

Require a signed-in holder and explicit choices. Recheck the proof, exact mailbox association and ownership under lock. A decline applies only to that holder and can be reconsidered. Keep one owner per exact username. ADR 0004 continues to govern conflicts and missing proof.
