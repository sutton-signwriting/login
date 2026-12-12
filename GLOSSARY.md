# Glossary

## Accounts and names

- **Global Account** — A person's account at `login.signwriting.org`. Its permanent Account UUID is the OIDC subject (`sub`), and clients identify the account by issuer and subject together (`iss`, `sub`).
- **Verified Email** — The unique email address whose ownership a **Global Account** holder has verified. It is the primary sign-in identifier in v1 and is private by default.
- **Community Handle** — An optional username such as `@slevinski`, unique across **Global Accounts** regardless of case. It is distinct from a display name and a legacy username.
- **SignWriting Name** — An optional, non-unique name written in SignWriting (FSW or SWU) on a person's profile. Different people may use the same written name.
- **Legacy Account** — A historical SignPuddle 2.0 (`sp20`) record keyed by its original username (`user.name`), with a legacy password hash and an optional recovery email.
- **Legacy Identity** — A verified association between one **Global Account** and a source-qualified legacy username. One person can link several usernames, but each source and username pair has one owner.
- **Account Claim** — The one-time process by which an authenticated person proves ownership of a **Legacy Account** and links it to their **Global Account**. An ambiguous recovery goes to audited review.

## Grants and sessions

- **Site-Scoped Grant** — A login-owned assignment of a role (`view`, `add`, `edit`, `manage`, `admin`) for a geography (global, country or region) that applies to all sites (`*`) or named sites.
- **Collection Grant** — A SignPuddle-owned permission for a specific collection associated with the account's OIDC subject. SignPuddle enforces access to that collection.
- **Tiered Grant Caching** — A client policy that permits briefly cached **Site-Scoped Grants** for ordinary reads and requires current grants for privileged actions.
- **Back-Channel Logout** — An OIDC server-to-server notification through which the issuer ends affected client sessions and the clients discard their cached grants.
- **Operator CLI** — The audited command-line interface used by a Nexus operator over SSH to grant or revoke global admin authority and perform break-glass recovery.

## Directory, map and languages

- **Directory Entry** — A listing for a school, university, business or place of interest using SignWriting. A signed-in user submits it and an admin covering its location verifies it for publication.
- **Activity Telemetry** — Daily usage counts supplied by a partner site for a date, place and metric. The public map combines activity over 30 days with bands of registered **Global Accounts** in eligible areas.
- **Locale Prefix** — A BCP 47 language tag at the start of a UI URL, such as `/en/` or `/pt-BR/`. A regional locale can fall back to its language and then to English.
