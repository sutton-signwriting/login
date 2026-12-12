# `login.signwriting.org`

Global identity, OIDC provider, legacy SignPuddle 2.0 account claiming, site-scoped geographic grants, verified SignWriting community directory, and live country/region activity map for the Sutton SignWriting platform.

## Settled Platform Decisions

Cross-cutting decisions were resolved in `~/Office/platform-plan/.scratch/platform/map.md` (`09e55f5`) and recorded here in `docs/adr/0001` through `0007`:

1. **Stack & deploy (`ADR 0001`):** Node.js (TypeScript) LTS, native Debian PostgreSQL, isolated `systemd` services (`svc-login`, `svc-login-test`), `/healthz`.
2. **OIDC & staging (`ADR 0002`):** Embedded Postgres-backed Node/TS OIDC provider (`oidc-provider`), Argon2id passwords, `trust proxy` restricted to `127.0.0.1`, isolated staging at `login-test.signwriting.org`.
3. **Grants & ownership (`ADR 0003`):** Universal (`*`) or site-scoped `global`/`country`/`region` grants; explicit grants by default; strict sole-writer DB boundary.
4. **Legacy `sp20` claim (`ADR 0004`):** One-time rate-limited MD5 proof OR email recovery, immediate MD5 deletion upon claim, admin conflict queue.
5. **Directory & map (`ADR 0005`):** Logged-in directory submissions with regional/country/global verification; idempotent daily activity ingest API from SignPuddle.
6. **Multilingual (`ADR 0006`):** User locale in profile + OIDC claim, JSON i18n catalogs, BCP 47 URL prefixes (`/en/`, `/pt-BR/`).
7. **Email (`ADR 0007`):** Outbound HTTPS transactional email adapter, 15-30 min single-use hashed tokens, anti-enumeration + rate limits.

## Reference Findings from Port `7041` Prototype (`~/Projects/office`, read-only)

Surveyed `~/Projects/office` (`office-designer-web-1` on `http://192.168.0.87:7041/`):

- **Country & subdivision model (`scripts/place-data.mjs`):**
  - Countries from Debian `iso-codes` (`ISO 3166-1` alpha-2 codes) and subdivisions from `iso_3166-2.json` (`^[A-Z]{2}-[A-Z0-9]{1,3}$`), SHA-256 verified via `vendor/place-sources.json`.
  - World map built from Natural Earth `ne_110m_admin_0_countries.geojson` into an equirectangular SVG (`viewBox="0 0 720 360"`, paths keyed by `ISO_A2_EH`/`ISO_A2`).
- **Locale & i18n structure (`site/data/locales.json` + `site/i18n/*.json`):**
  - `schemaVersion: 2`, `defaultLocale: "en"`, includes `en`, `es`, `pt-BR` (`aliases: ["pt"]`, `suggestedCountries: ["BR"]`), `pt-PT`, `ar` (`dir: "rtl"`), `ja`, `bn`, with `reviewStatus` metadata.
- **UI controls worth keeping:** Compact header locale selector, country/region picker dialog ("Your Local Starting Point") with flag + subdivision selection, and clean `dir="ltr"|"rtl"` support.

## Implementation specification

The [service specification](docs/spec.md) combines the platform decisions above with [ADRs 0008–0015](docs/adr/) on the web UI, grant delivery, sessions, account identity, legacy recovery, directory review, map privacy and operator access. Its testing decisions and open policy questions are the starting point for ticket splitting.

## Run the service and health check

On Nexus, connect to native Debian PostgreSQL over `127.0.0.1` or a Unix socket. With Node.js LTS and PostgreSQL available, run `npm ci`, `npm run build` and `npm start`. Set `DATABASE_URL` in the service environment or supply the standard PostgreSQL connection variables such as `PGHOST`, `PGDATABASE` and `PGUSER`.

Point nginx at `127.0.0.1:3000` or set `PORT` to the configured upstream port. The service always binds to IPv4 loopback and trusts forwarded headers only from `127.0.0.1`.

`GET /healthz` returns HTTP 200 with `{"status":"ok"}` after a successful PostgreSQL ping, or HTTP 503 with `{"status":"unavailable"}` if the ping fails. Each request checks PostgreSQL again.

## Enable registration, sign-in, recovery and profiles

Apply the account schema to the Login database before serving account traffic. Reapply the script to upgrade an existing account database and import the geographic references below to enable location selection. With the service's PostgreSQL connection variables set, run `psql -v ON_ERROR_STOP=1 -f db/accounts.sql` (pass `--dbname="$DATABASE_URL"` when using a connection URL).

Set `LOGIN_ORIGIN` to this instance's public HTTPS origin, `LOGIN_MAIL_FROM` to its verified sender address, and `RESEND_API_KEY` to its mail credential in the mode-600 service environment file. Registration, password reset and email change links use that origin and expire after 20 minutes.

In the HTTPS nginx location that proxies to Login, overwrite the forwarding headers so Express sees the client address and the original scheme.

```nginx
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
```

If another trusted proxy fronts nginx, configure nginx's real-IP module for that proxy so `$remote_addr` contains the client address. Configure the reverse proxy to omit query strings from access logs on all pages that receive email tokens.

Open `/en/signup` to register or `/en/login` to sign in. Account and recovery forms throttle each action to five attempts per canonical email and twenty per IP in a ten-minute window.

Use **Request a password reset** on the sign-in page for a reset link or to open a manual recovery case. On the account page, **Change sign-in email** requires the current password and verification of the proposed address. After a switch, Login sends a notice to the previous address and retries pending notices after a mail outage.

The first sign-in after verification opens the optional profile. Use **Save** or **Skip for now** to continue to the account page, and **Edit profile** to return later. Sign language preferences accept comma-separated names. The sharing preview reflects the fields the account holder has chosen to share. The preferred UI language is saved for the OIDC `locale` claim.

## Import geographic references

After building, run `npm run import:places` with the Login database connection variables set. Use a database role that can create and update the reference tables in the Login database. The command verifies both SHA-256 digests against the bundled manifest before connecting to the database, then replaces the reference data in one transaction. You can rerun it with the same source files.

The picker is available at `/en/location` and under the other locale prefixes. The bundled reference tables come from [Debian iso-codes 4.18.0](vendor/iso-codes/place-sources.json), with its [upstream copyright notice](vendor/iso-codes/copyright) and [LGPL-2.1-or-later license](vendor/iso-codes/COPYING). Localized country names use Unicode CLDR, copyright Unicode, Inc., through Node.js ICU. [Unicode License v3](https://www.unicode.org/license.txt)

## Tests

Run `npx playwright install chromium` after `npm ci`. Run `npm test` as a non-root user with PostgreSQL server binaries installed. Tests create disposable database clusters over private Unix sockets and remove them afterward. Set `POSTGRES_BIN` to the directory containing `initdb` and `pg_ctl` if `pg_config --bindir` does not locate them.
