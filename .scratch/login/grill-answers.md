# Round-1 Grill Decisions for `login.signwriting.org` (Settled 2026-12-12)

## Q1 — Web & UI stack
- **Choice A:** Express + server-rendered Nunjucks HTML forms (work without JS) + lightweight progressive JS for the map and country/region picker.

## Q2 — Site-Scoped Grants delivery
- **Choice A (with tiered caching):** Return `site_grants` (universal `*` + requesting-site grants) from OIDC UserInfo.
- Client sites (like SignPuddle) use a short-lived server-side cache (30–60s) for ordinary UI/read operations so every page request does not hit `login`, and require a fresh UserInfo check before sensitive/privileged operations (plus immediate invalidation on OIDC Back-Channel Logout / revocation).

## Q3 — Token & session lifetimes (with Sysadmin Nexus implementation notes)
- **Choice B (expanded):**
  - 10-minute ID and access tokens; 8-hour issuer session.
  - Support rotating refresh tokens for explicitly approved confidential server-side clients only (stored exclusively on application servers, never in browsers).
  - Refresh-token rotation, reuse detection, revocation, and serialized renewal to prevent concurrent refresh conflicts.
  - 8-hour default application and refresh-token lifetime, with an optional 7-day remembered session for eligible users and devices; define absolute and inactivity timeouts independently.
  - Require recent authentication (`max_age`, e.g., 10–15 minutes) for sensitive administrative operations without disturbing normal writing sessions.
  - Coordinate logout and revocation across client applications using OIDC Back-Channel Logout (over `127.0.0.1` on Nexus so logout/revocation on `login` kills SignPuddle's session immediately).
  - Client apps (SignPuddle) must preserve unsaved application data through token expiration, session expiration, and reauthentication (document as a client integration requirement).
  - **Nexus implementation guardrails:**
    1. Serialize refresh-token renewal in PostgreSQL (`SELECT ... FOR UPDATE` lock on the session/token row), not only in memory, so concurrent browser tabs never race into false reuse-detection lockouts and multi-worker Node stays safe.
    2. `login` stores only a cryptographic hash of issued refresh tokens; confidential clients (SignPuddle) encrypt stored refresh tokens at rest using a mode-600 key in their `systemd` env file.
    3. Use `oidc-provider` native OIDC Back-Channel Logout and `max_age`.

## Q4 — Global Account sign-in identifier & identity model (Option C: Option A + optional unique handle + first-class SignWriting name)
- **Permanent Account UUID (`sub`):** Required, unique, immutable system identifier independent of all mutable fields. OIDC clients key accounts on `(iss, sub)`.
- **Verified email:** Required, unique, private by default; primary sign-in identifier in v1. Include a secure email-change workflow so losing an old email does not lock out a user's history. Leave room in the underlying account/auth model for future institution-managed accounts or non-email auth methods (e.g., students without individual email).
- **Optional unique `username` / community handle:** Nullable, globally unique (case-insensitive) when claimed (e.g. `@slevinski` for future public profiles, mentions, attribution, and optional future username sign-in). Not required at registration.
- **Optional profile fields (non-unique):**
  - `display_name` (optional, public optional)
  - `signwriting_name` (first-class optional SignWriting FSW/SWU name rendered via `sgnw-components`, non-unique; leave schema room for multiple written sign names per sign language community later)
  - `preferred_locale` (defaulted, private/OIDC `locale` claim)
  - `preferred_sign_languages` (optional, public optional)
  - `country` and `region` (optional ISO 3166-1 / ISO 3166-2, public optional)
- **Linked `legacy_identities`:** Separate table allowing multiple verified legacy identities per Global Account, unique per `(source, legacy_username)` (e.g., `sp20`), linked only with ownership proof.
- **Registration UX:**
  1. Simple signup: email, password, confirm password -> email verification.
  2. Post-verification optional profile screen ("Tell us about yourself": display name, username/handle, SignWriting name, country, region, preferred languages, preferred sign languages) with Save / Skip for now.
  3. Separate "Connect your existing SignPuddle account" workflow.

## Q5 — Shared recovery email across multiple legacy `sp20` usernames
- **Choice A:** Password proof (`md5(password)`) claims the specific unclaimed `sp20` username automatically (and immediately deletes the legacy MD5 hash); email-only recovery on a shared address queues for audited manual review.

## Q6 — Directory entry fields & verification
- **Choice A:** Require public name, category, country, region (where applicable), and short description of SignWriting use; optional public website + private evidence note for admin review. Covering region/country/global admin can approve, request changes with reason, or reject.

## Q7 — Public map privacy threshold & shading
- **Choice A:** Shade a country/region only once it has `>= 5` registered Global Accounts (`0` and `1–4` share the exact same neutral shade); eligible areas show only coarse low/medium/high bands combining account band + 30-day activity band (no exact counts, prevents singling out individuals or country-vs-region subtraction attacks).

## Q8 — Global Admin bootstrap & recovery
- **Choice B:** Keep **all** global-admin grants/revocations and break-glass recovery operator-only via an audited Nexus CLI command over SSH (logged to the audit table and `journald`). Web admin UI handles narrower grants (`country`/`region`) and review queues only, so a compromised web admin session can never mint a backdoor global admin.
