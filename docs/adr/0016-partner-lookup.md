# ADR 0016 — Partner Lookup for Collection administrators

Accepted · 2026-12-19

## Context

SignPuddle knows who administers a Collection. Login knows who holds a Global Account and which Site Grants apply. UserInfo describes the signed-in person under ADR 0009. Login's Site privileges page shows what a delegated administrator may manage. Neither answers which Site Grants apply to a prospective member of a particular Collection.

## Decision

Approve Partner Lookup explicitly for each confidential client in each environment. Login authenticates the client and the acting person's live access token together. It derives the site from that registration. SignPuddle is the first partner. Ordinary OIDC registration confers no lookup access.

Under ADR 0003, SignPuddle enforces current Collection Admin, recent authentication and any Site Grant required by Collection policy. It supplies the stored Collection geography and rechecks authorization and policy after the call. Login validates the geography. It trusts the approved partner to establish that the person administers that Collection. A separate Login administrator role is unnecessary.

Limit exact searches to active Community Handles and shared, non-email display names. Return at most ten distinct identities with only their eligible names. Keep the issuer and immutable subject from ADR 0011 as the account key. A partner can also inspect a verified account it already knows, even when neither name is discoverable.

For one selected person, disclose only universal or registered-site grants whose geography covers the Collection. Return read-only results. Keep UserInfo, Collection authorization, Login's delegated administration and operator-only powers unchanged. Neither a match nor a Site Grant confers private Collection access.

## Consequences

Login cannot independently verify a partner's Collection membership, policy or selection. Limit this trust through separate approval, shared lookup quotas, uncached responses and a 90-day audit of successful grant inspections. Keep only aggregate search metrics. The partner binds a prospective member's selection to the acting session and Collection for five minutes. Collection Grant changes still require separate review and confirmation.
