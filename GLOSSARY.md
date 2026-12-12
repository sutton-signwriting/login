# Glossary

- **Global Account:** A user identity owned by `login.signwriting.org`, identified externally by a stable, immutable OIDC `sub` claim (UUID).
- **Legacy Account (`sp20`):** A historical SignPuddle 2.0 user record keyed by `user.name` (legacy username) with an unsalted `md5` password hash and optional email.
- **Account Claim:** A one-time verification flow that links a legacy `sp20` username to one authenticated Global Account (via rate-limited MD5 password proof, email verification, or admin conflict review) and immediately deletes the legacy MD5 hash.
- **Site-Scoped Grant:** An authorization record owned by `login` assigning a role (`view`, `add`, `edit`, `manage`, `admin`) at a geographic scope (`global`, `country` ISO 3166-1 alpha-2, or `region` ISO 3166-2) either universally (`*`) or for specific site(s) (e.g. `www.signwriting.org`, `www.signpuddle.org`).
- **Collection Grant:** A SignPuddle-owned permission on a specific collection (keyed by OIDC `sub`), enforced by SignPuddle rather than `login`.
- **Directory Entry:** A publicly visible listing of a school, university, business, or place of interest using SignWriting, submitted by a logged-in user and held unpublished until verified by an admin covering its region, country, or global scope.
- **Activity Telemetry:** Idempotent daily aggregate usage counts (`date`, `country`/`region` code, `site`, `metric`) pushed by partner sites (like SignPuddle) to `login` via a service token and merged with registered-user counts on the live world map.
- **Locale Prefix:** A BCP 47 language tag prefix in URLs (`/en/`, `/es/`, `/pt-BR/`), using bare language codes by default and region subtags only where needed, with graceful fallback (`pt-BR` -> `pt` -> `en`).
