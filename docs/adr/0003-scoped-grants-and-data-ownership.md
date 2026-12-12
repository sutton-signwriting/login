# ADR 0003: Site-Scoped Geographic Grants and Strict Database Ownership

- **Status:** Accepted (carried from `~/Office/platform-plan/.scratch/platform/map.md`, `09e55f5`)

## Decision

- **Authority split:** `login` owns `global`, `country` (ISO 3166-1 alpha-2), and `region` (ISO 3166-2) grants. Each grant carries an explicit `site` scope: either universal (`*`) or specific site(s) (e.g. `www.signwriting.org`, `www.signpuddle.org`), mapped cleanly to OIDC client/audience claims. SignPuddle owns collection-level grants (`view`, `add`, `edit`, `manage`, `admin`) and enforces public/private collection access.
- **No automatic private-collection inheritance:** Access requires an explicit grant at the resource's scope by default. A country/region admin can verify directory entries in their geography, but does not automatically gain access to private SignPuddle collections.
- **Sole writer per DB:** `login`'s PostgreSQL database is the sole writer for global users, Argon2id credentials, preferred locales, country/region reference tables, linked legacy `sp20` identities, global/country/region grants, directory entries & verification queue, and regional activity map aggregates. Services exchange stable identifiers (`sub`, country/region codes, site IDs) over HTTP/OIDC rather than sharing databases.
