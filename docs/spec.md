# login.signwriting.org

Status: ready-for-agent

## Problem Statement

A SignPuddle contributor needs to keep their work and attribution when an email address changes, when they reconnect an old username, or when a writing session expires. Participating sites need to recognize that person and check what they may do without sharing credentials or user databases. Visitors need to find verified places using SignWriting and see where communities are active without learning who lives in a sparsely represented area.

## Solution

Provide one Global Account with verified-email sign-in at `login.signwriting.org`. After verification, people may describe themselves in a spoken or signed language and connect historical SignPuddle usernames. Participating sites use OpenID Connect (OIDC) for sign-in and current Site-Scoped Grants. Local admins verify Directory Entries in their geography. Visitors can browse these entries and a privacy-preserving map. A Nexus operator controls global administration.

## User Stories

1. As a new contributor, I want to register with just my email and a confirmed password, so that choosing a name or disclosing a location never delays signup.
2. As an account holder, I want to verify, reset or change my sign-in credentials securely, so that I can keep the same history if I lose access to my old mailbox.
3. As a contributor, I want to skip the profile form and edit it later, so that I can start writing immediately.
4. As a community member, I want an optional unique Community Handle and a separate display name, so that I can claim a handle even if someone shares my name.
5. As a signer, I want to enter and see my SignWriting Name and record my preferred sign languages, so that my profile can represent how I identify.
6. As an account holder, I want to choose whether to share my profile details, so that signing in does not publish my contact details or location.
7. As a multilingual user, I want localized URLs, readable fallback text and the right text direction, so that I can navigate and use forms in my language.
8. As a person using a browser without JavaScript, I want working forms, location selection and map information, so that I can complete the same tasks.
9. As a returning SignPuddle user, I want to prove ownership of a particular old username, so that it is associated with my Global Account.
10. As a person with several old usernames, I want to connect each one separately, so that my history can stay with one account.
11. As a user whose legacy email was shared, I want a reviewer to distinguish the owners, so that mailbox access alone cannot transfer my username.
12. As a partner developer, I want a stable issuer and subject and a preferred locale, so that email or profile edits preserve my site's account references and language selection.
13. As a partner developer, I want a site-filtered set of grants that I can briefly cache for reads, so that normal page loads do not require an issuer call each time.
14. As a regional admin, I want sensitive actions checked against current grants and recent authentication, so that loss of authority takes effect before an action is committed.
15. As a writer, I want to resume my unsaved work after reauthentication, so that session expiry does not cost me an edit.
16. As an eligible returning user, I want to choose a remembered session on an eligible device, so that I can resume work across visits.
17. As an account holder, I want logout and session revocation to reach the applications I used, so that an old session cannot continue acting for me.
18. As a collection owner, I want SignPuddle to enforce my collection's access rules, so that geographic verification authority does not open a private collection.
19. As an independent SignPuddle operator, I want to use my own identity provider or local authentication, so that I can operate without synchronizing accounts to this service.
20. As a signed-in community member, I want to submit a place and private supporting evidence, so that an admin can verify how it uses SignWriting.
21. As a directory reviewer, I want to approve, request changes with a reason, or reject entries in my jurisdiction, so that I can keep public listings accurate.
22. As a submitter, I want to see a requested correction and resubmit, so that a reviewer can reconsider my entry.
23. As a visitor, I want to browse verified entries without signing in, so that I can find places using SignWriting.
24. As a partner operator, I want to resend a day's aggregate after a correction or interrupted delivery, so that the map reflects the corrected count once.
25. As a person in a small community, I want the map to protect small groups, so that someone cannot infer my presence from a location's shade or data.
26. As a Nexus operator, I want isolated staging and an observable service, so that I can test sign-in and detect outages without involving production identities.
27. As a Nexus operator, I want exclusive, auditable control over global admin appointment, removal and recovery, so that a web session cannot establish persistent authority.

## Implementation Decisions

### Runtime, deployment and data ownership · ADRs 0001–0003

- Run one Express/TypeScript service on Node.js LTS with an embedded, maintained `oidc-provider` and a persistent PostgreSQL provider adapter. Use native Debian PostgreSQL locally. Serve behind nginx on loopback or a Unix socket and trust only the `127.0.0.1` proxy. Nexus monitoring uses `/healthz` to check app and database availability. Return a failure status when the database is unavailable and keep secrets out of the response.
- Deploy `svc-login` and `svc-login-test` under separate non-login service users. Apply systemd `ProtectSystem=strict`, `PrivateTmp=true`, `NoNewPrivileges=true` and a memory cap. Keep systemd environment files, JWKS signing material and cookie secrets outside git with mode 600. Provide a rotation path that accommodates tokens still valid under the outgoing signing key.
- Give `login-test.signwriting.org` its own issuer, `login_test` database, cookies, signing keys and OAuth secrets. Gate staging with Cloudflare Access or Basic Auth, mark it noindex, and use synthetic accounts. Keep real legacy records, emails, hashes and secrets out of the public repository, tracker, staging and fixtures.
- Login owns accounts, credentials, provider state, geographic references, Legacy Identities, Site-Scoped Grants, directory submissions and reviews, activity aggregates and its audit records. An Operator CLI change is a login-owned write. Partner services use HTTP/OIDC and stable identifiers. SignPuddle owns its collections, Collection Grants, application sessions and drafts. Independent installations can select another issuer or a local auth adapter.

### Browser experience and locales · ADRs 0005, 0006, 0008

- Serve Nunjucks pages with ordinary links and HTML forms for signup, verification, login, reset, profile, Account Claims, submissions and reviews. Perform validation and authorization on the server, protect state-changing forms against cross-site requests and return actionable field errors where they do not reveal account existence. JavaScript progressively enhances the map and country/region picker. Provide a server-rendered place selection and a text equivalent of the public map bands.
- Put user-facing pages under BCP 47 Locale Prefixes. Prefer bare languages unless a regional variant is meaningful. Use the prototype's compact locale selector and JSON message catalogs with English as the default. Resolve missing regional messages through language and then English (for example, `pt-BR` → `pt` → `en`). Set document language and direction, including RTL for Arabic. Keep OIDC discovery and protocol endpoints stable across UI locales.
- Use the surveyed version-2 locale metadata (`code`, `bcp47`, `english`, `native`, `dir`, `aliases`, `suggestedCountries`, `reviewStatus`). A country suggestion leaves the user's location optional. Persist the preferred UI locale and return it as OIDC `locale`. Users choose their preferred sign languages independently.

### Account identity, signup and recovery · ADRs 0002, 0007, 0011

- Assign a permanent, unique UUID as `sub`. Every client identifies an account by `(iss, sub)`, including when two issuers use the same UUID. Separate credentials and mutable profile fields from this identity. Require one unique Verified Email for active v1 accounts. Enforce uniqueness at write time for competing signups and email changes. Hash new passwords with Argon2id.
- Signup takes email, password and confirmation. Require proof of mailbox control before activating sign-in. Next show the optional profile with **Save** and **Skip for now**. Make **Connect your existing SignPuddle account** a separate authenticated flow. A user who skips all optional fields can still use their account.
- Support nullable `username` with a global, case-insensitive uniqueness constraint for claimed handles. `display_name` and `signwriting_name` are optional and non-unique. Accept FSW and SWU and render the SignWriting Name through `sgnw-components`. Store it separately from the text display name and allow for future community-specific variants. Keep the account model open to future institution-managed credentials and non-email authentication.
- Default `preferred_locale`. Allow optional `preferred_sign_languages`, `country` and `region`. Check submitted codes against the geographic references and ensure a subdivision belongs to the selected country. Support optional public disclosure of display name, preferred sign languages and location. Keep Verified Email private by default and preferred locale private on the profile. Public directory and map responses must not disclose account records.
- Send verification, reset and legacy recovery mail through an outbound HTTPS transactional adapter. The approved deployment example uses `noreply@login.signwriting.org` with dedicated SPF/DKIM/DMARC. Store only hashes of single-use, purpose-bound email tokens, expire them after 15–30 minutes and consume them atomically. A reset changes the credential on the existing account. Give generic responses on login, reset, verify and claim routes and rate-limit by IP and email. Signup responses should also preserve email privacy.
- For an email change, reauthenticate the holder of the Global Account and send a single-use verification link to the proposed address before switching sign-in. A pending change leaves the current identifier usable. Apply the uniqueness check and switch atomically, keep the same UUID, and notify the old address without making access to it a prerequisite. The recovery proof for someone who has lost both their credential and old mailbox needs Steve's decision before enabling that path.

### OIDC, grants and session lifecycle · ADRs 0002, 0003, 0009, 0010

- Offer issuer discovery, public verification keys, authorization and token endpoints, UserInfo and provider-supported logout/revocation. Register each participating client with its redirect URI, applicable site/audience and logout destination. Use the authorization-code flow for the server-side client. Clients validate issuer, audience, signature, expiry and request binding before creating their own sessions.
- UserInfo returns `sub`, the user's `locale` and `site_grants` to the authorized client. Each grant conveys role, site applicability, geographic scope and the applicable ISO country or region code. Return universal grants and grants for the client site mapped from its token. An empty grant set conveys no geographic authority. A browser-supplied site or geographic code cannot expand the result.
- Login assigns `view`, `add`, `edit`, `manage` or `admin` for global, country or region scope across all sites (`*`) or specified sites. Evaluate grants for the requested action, resource, site and geography. A directory admin may verify locations covered by that grant. Private SignPuddle collection access requires an explicit Collection Grant at the resource's scope by default.
- Use Tiered Grant Caching keyed to the client site and account/session on the application server. A 30–60 second cache is permitted for ordinary reads. Require successful fresh UserInfo before committing a privileged action, even when a cached grant is young. If the issuer cannot confirm authority, defer the action. Discard affected grants immediately on logout or revocation.
- Issue 10-minute ID and access tokens. Use an 8-hour issuer session and default application and refresh-token lifetimes of 8 hours. Permit an optional 7-day remembered session for eligible users and devices. Enforce absolute expiry and inactivity expiry independently, including across renewals. Use native `oidc-provider` `max_age` for sensitive administrative actions (e.g. 10–15 minutes) and verify recent authentication before execution. Ordinary writing does not require that step-up.
- Issue rotating refresh tokens only to explicitly approved confidential server-side clients. Login stores only a cryptographic hash. A client keeps the recoverable token exclusively on its application server, encrypted at rest with a key from its mode-600 systemd environment file. Keep refresh tokens out of browsers and logs.
- Serialize client renewal in PostgreSQL with `SELECT ... FOR UPDATE` on the session/token row across all tabs and Node workers. After acquiring the lock, re-read current state and reuse a renewal already completed by another worker. The issuer atomically consumes the presented token and records its successor. Detect reuse of a spent token and revoke the affected renewal chain. A concurrent normal request must not cause a false reuse lockout.
- Use native provider Back-Channel Logout. On logout or revocation, notify the affected client servers over `127.0.0.1` on Nexus. The client validates the logout token, ends the matching application session(s) and invalidates cached grants immediately. Repeat notifications must be harmless. This works after the browser closes.
- SignPuddle must preserve unsaved application data across token expiry, application or issuer session expiry, and reauthentication. Retain a draft that can be resumed by its owner after sign-in and recheck authority before saving it. Switching to a different account must not expose the original writer's draft.

### Legacy Account Claims · ADRs 0004, 0011, 0012

- Isolate the imported claim data and strictly throttle password proof for the named `sp20` username. Never use a legacy MD5 hash as a Global Account credential. Link only after proof by an authenticated Global Account. Store links in a separate `legacy_identities` relation, unique by `(source, legacy_username)`, with multiple links allowed per Account UUID.
- Correct legacy password proof for a specific unclaimed username completes that claim, including when the legacy email is shared. For an unshared saved legacy address, redeeming its single-use recovery token can prove ownership. Route email-only recovery for an address shared by multiple legacy usernames to audited manual review. Never use a matching Global Account email alone as proof.
- Queue conflicting claims and cases without a working password or valid recovery email for review. Reviewers record the evidence-based outcome. On any successful claim, commit the link and clear the corresponding legacy MD5 hash in the same transaction. Concurrent submissions cannot link the same username twice or silently transfer an existing link. Use only synthetic examples for development and testing.

### Directory and delegated administration · ADRs 0003, 0005, 0013, 0015

- Require an authenticated submitter, public name, category (school, university, business or place of interest), country, region where applicable, and a short description of SignWriting use. Permit a public website and an optional private evidence note visible to authorized reviewers. Validate the location and persist a new entry as pending.
- Only a directory admin whose site and regional, country or global jurisdiction covers the entry can decide it. Approval publishes the public fields. A request for changes records a reason, keeps the entry unpublished and lets the submitter revise and resubmit. Rejection keeps it unpublished. Recheck the current state and the entry's current location when recording the decision. Public listings exclude private evidence and review records.
- Web administrators may manage country/region grants within their own authority and process authorized review queues. Enforce the scope restriction on creation, update and removal. A web request cannot create, broaden to, or revoke a global-admin grant, including one restricted to a single site.
- Bootstrap, every global-admin grant or revocation, and break-glass recovery use the Operator CLI over SSH on Nexus. Record the operator, action, target, time and outcome in both the audit table and journald. Keep credentials and token material out of both. Check the resulting authority through the same grant lookup used by the web application.

### Geographic data, activity ingest and public map · ADRs 0003, 0005, 0014

- Import verified Debian iso-codes reference data. Countries use ISO 3166-1 alpha-2 and regions use ISO 3166-2 codes matching `^[A-Z]{2}-[A-Z0-9]{1,3}$` with a valid parent. Verify source checksums as in the prototype. Render Natural Earth 110m admin-0 country geometry as an equirectangular SVG with viewBox `0 0 720 360`, using `ISO_A2_EH` / `ISO_A2` for country identity. Expose region selection and bands under the country. Preserve attribution for iso-codes (LGPL-2.1-or-later), CLDR (Unicode License v3) and Natural Earth (public domain).
- Authenticate each partner's daily aggregate with a service token bound to the reporting site. Validate date, site, country or region, metric and a nonnegative count. Upsert by (date, geographic code, site, metric). Resending the same key replaces its value, including a correction to zero. Reject invalid or cross-site reports without changing totals. Partners send aggregates only.
- Count distinct registered Global Accounts for each applicable geography. An account with a country and a region counts once in that country and once in the region. Count an account with only a country at country level. Omit accounts with no location from geographic totals. Apply the five-account floor independently to countries and regions, before considering activity.
- At 0–4 accounts publish the same neutral state for all activity levels. Starting at five, combine the area's registered-account band and trailing 30-day activity band into one low, medium or high state. Expose only the final state in HTML, SVG, accessible text, tooltips and public data responses. Do not return exact counts, component bands, residual totals or hidden data that would allow country-versus-region subtraction.

## Testing Decisions

Exercise browser forms and protocol exchanges through the public HTTP/OIDC interface. Use a real isolated PostgreSQL database, a synthetic confidential client with its own session store, a capturing email adapter and a controllable clock. Invoke the Operator CLI as a second entry point for operator-only behavior. This repository is a documentation scaffold. Use the port-7041 survey as prior art for geographic data and locale behavior. The application test suite will be new.

| Exercise | Observable acceptance |
| --- | --- |
| Account lifecycle | Verify a synthetic address, skip or save a profile, sign in, reset and change email. The client sees the same issuer/subject pair and the new locale. A conflicting email or case-equivalent handle has one winner, including concurrent writes. Shared display names and FSW/SWU names render successfully. |
| Email and privacy | Unknown and known identifiers receive generic route responses. Check IP and email throttling, wrong-purpose tokens, expiry and double redemption. A pending or failed email change preserves the old sign-in. Public responses omit private fields. |
| Browser and locales | Complete signup, location selection, submission and review with JavaScript off. Open a regional locale with a missing translation and an Arabic page. Check fallback, direction and public map information in both enhanced and basic views. |
| Site and collection boundaries | Give one subject universal, site-A-only and site-B-only grants. Each client sees its own applicable set. A country admin can approve an in-country entry but cannot approve another country's entry or open a private collection by virtue of the geographic grant. |
| Grant freshness | Warm the read cache, remove a grant and attempt a privileged write before cache expiry. Fresh UserInfo denies it. After expiry ordinary reads reflect the change. An issuer outage cannot authorize a privileged write. |
| Renewal and reuse | Advance to token expiry. Submit simultaneous client requests through separate processes sharing PostgreSQL. Both continue the same session after one renewal. A subsequent actual replay revokes the chain. Verify restart-safe storage contains hashes at the issuer, ciphertext at the client and no refresh token in browser traffic. |
| Expiry and drafts | Exercise default and eligible remembered sessions, idle expiry during inactivity, absolute expiry during continuous use and a privileged action requiring recent auth. Token expiry, full session expiry and reauth preserve a synthetic writer's draft for that same account. |
| Logout | Warm a client session and grant cache, close the browser and initiate logout or revocation at the issuer. A valid loopback logout ends the matching session and discards its cache immediately. A repeat is harmless and another user's session stays active. |
| Legacy claims | Test password proof on a shared email, unshared mailbox recovery, shared mailbox review, conflicting claimants, missing proof and multiple links to one subject. After any successful claim one owner remains and the legacy hash is cleared. An unresolved review creates no link. |
| Directory review | Submit each required field and omit optional ones. Try a mismatched region and out-of-scope reviewer. From pending, exercise approval, rejection, and request-changes → correction → resubmission. Approval publishes the listing. Verify that public output omits private evidence in every state. |
| Map and ingest | Send a duplicate, correction, zero, unauthorized site and invalid region. Include activity inside and outside the 30-day window. Compare 0, 1, 4 and 5 accounts at both levels, including a shaded country with a suppressed region. All subthreshold outputs are neutral and no public representation supplies counts for subtraction. |
| Operator and deployment | Bootstrap then revoke through the CLI and verify both audit destinations. Exercise break-glass with synthetic accounts. Attempt equivalent global mutations through the web as an admin and verify rejection. Smoke-test staging separation, service restart, key rotation and healthy/unavailable database responses. |

## Out of Scope

V1 does not include handle sign-in, mentions, public profile pages, multiple SignWriting Names per language community, institution-managed accounts or non-email sign-in. SignPuddle implements collection authorization, draft preservation and the client side of OIDC integration in its own service. This spec defines the observable client contract. Local mail hosting, cross-service database writes and production-data fixtures are excluded.

## Further Notes

The accepted decisions are recorded in ADRs 0001–0015. The following details are open for Steve before splitting the affected work. They do not change the eight settled choices.

- **Session policy.** Specify remembered-device eligibility, separate idle and absolute limits for each session class, the exact administrative freshness interval and which actions require it. Agree on logout delivery retry and recovery when a client is offline.
- **Identity recovery and names.** Define sufficient proof when both password and old mailbox are lost, with audited handling for exceptional cases. Set email comparison and Community Handle normalization rules (including allowed characters, leading `@` and reserved names).
- **Partner contract.** Agree with SignPuddle on grant claim field names and multi-site encoding, permitted scopes, and the privilege matrix for fresh reads, writes, delegated grants and legacy reviewers.
- **Map calibration.** Fix the account and activity band cutoffs and their combination table. Specify metric units, the reporting-day boundary, and whether a country report already includes region activity, so rollups never count the same activity twice. Keep the five-account threshold and public output fixed.
- **Directory geography.** Define where a region is required, how to handle locations with no applicable subdivision and what review is required for edits to an already published entry.

See the [glossary](../GLOSSARY.md), [accepted ADRs](adr/) and [repository overview and prototype survey](../README.md).
