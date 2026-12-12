# ADR 0015 — Operator-only global administration

Accepted · Q8 · 2026-12-12

All global-admin grants and revocations, including bootstrap, and all break-glass recovery require the Operator CLI on Nexus over SSH. Record each operation in both the audit table and journald so an operator action can be traced.

The web admin interface handles country/region grants and review queues only. Enforce this boundary on the server for every grant mutation so possession of a web admin session cannot confer global admin authority.
