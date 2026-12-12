# ADR 0009 — UserInfo and Tiered Grant Caching

Accepted · Q2 · 2026-12-12

OIDC UserInfo returns `site_grants` for the authenticated subject, combining universal grants (`*`) with grants applicable to the requesting client's site. The issuer derives that site from the registered client/audience mapping in ADR 0003.

Clients may cache these results server-side for 30–60 seconds for ordinary UI and reads. Immediately before a sensitive or privileged operation, fetch UserInfo and require a current, applicable grant. Back-Channel Logout or revocation immediately invalidates the affected cached grants and client session.
