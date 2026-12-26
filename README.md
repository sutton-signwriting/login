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

## Deploy and smoke-test on Nexus

The [systemd units](ops/systemd/) use separate releases under `/opt/signwriting-login/{production,staging}` and dedicated service users. Create each user with `useradd --system --user-group --no-create-home --shell /usr/sbin/nologin <unit-name>`. Build each release from its checkout with `npm ci` and `npm run build`. Install an operator-owned copy at the matching working directory, with the release files readable by the service user and Node LTS at `/usr/bin/node`.

Use native PostgreSQL with separate database roles. Put staging's `login_test` database on its own Debian PostgreSQL cluster, for example `login-test` on port 5433. Use a socket or an IPv4 loopback listener. Apply `db/accounts.sql` and `db/oidc.sql`, import places, then apply `db/site-grants.sql`, `db/operator.sql`, `db/directory.sql` and `db/activity-telemetry.sql`. Run migrations as the schema owner, then apply the runtime grants with `psql -v ON_ERROR_STOP=1 -v web_role="$runtime_role" -f db/web-role.sql` against the same database, with `runtime_role` set to the pre-created web role. Use a distinct non-owner runtime role in each environment. The isolated cluster lets the smoke exercise a PostgreSQL outage while the production cluster keeps running.

Create the two private config directories under `/etc/signwriting-login`. Each should be owned by root and traversable by its own service group only (0750). In each directory, install `service.env` as root:root (0600) and `oidc.json` as the corresponding service user (0600). The environment file sets `PORT` (3000 production, 3001 staging), `LOGIN_ORIGIN` (the corresponding public HTTPS origin), `LOGIN_OIDC_FILE` (absolute path to that directory's `oidc.json`), and that instance's PostgreSQL connection settings. Generate independent signing keys, cookie keys and partner client secrets. Keep staging mail credentials separate if enabling mail. Deploy staging from empty schemas and synthetic fixtures.

Install the two units into `/etc/systemd/system`, run `sudo systemctl daemon-reload`, then enable and start the units. Include [login-location.conf](ops/nginx/login-location.conf) in the production HTTPS vhost and install [login-test.conf](ops/nginx/login-test.conf) in nginx's HTTP configuration. Run `sudo nginx -t` before reloading. Route the staging public hostname to its loopback-only nginx origin through Cloudflare Tunnel. Create a self-hosted Access application for the whole hostname with a Service Auth policy for a staging-only [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/). Enable [connector-side Access validation](https://developers.cloudflare.com/tunnel/reference/origin-parameters/#access) on its ingress rule and bypass edge caching for this hostname.

```yaml
- hostname: login-test.signwriting.org
  service: http://127.0.0.1:3081
  originRequest:
    httpHostHeader: login-test.signwriting.org
    access:
      required: true
      teamName: <Access team name>
      audTag: [<staging Access application audience>]
```

Before running the browser smoke, check the deployed configuration over SSH on Nexus.

```sh
systemctl show svc-login svc-login-test -p Id -p User -p Group -p MainPID \
  -p ProtectSystem -p PrivateTmp -p NoNewPrivileges -p MemoryMax -p EnvironmentFiles
getent passwd svc-login svc-login-test
sudo ss -ltnp '( sport = :3000 or sport = :3001 or sport = :3081 )'
sudo stat -c '%a %U:%G %n' /etc/signwriting-login/{production,staging}/{service.env,oidc.json}
pg_lsclusters
```

Check the effective users and non-login shells, all three hardening properties, 512 MiB cap, mode-600 files and distinct loopback ports. Match the Node listener PIDs to the unit PIDs. Check that nginx overwrites the forwarded headers and that the deployed app trusts only `127.0.0.1`. Check that staging connects to `login_test` on the isolated cluster using its own role. Compare the two private issuer configurations locally and confirm that no RSA moduli, cookie signing keys or OAuth secrets are shared. Record the result without logging file contents, credentials or tokens.

Register a staging-only confidential partner with ID `nexus-smoke`, site `smoke.example.test` and callback `https://login-test.signwriting.org/__smoke/callback`. Use the registration shape in [Enable OpenID Connect](#enable-openid-connect) with a dedicated loopback logout URI and a staging HTTPS post-logout URI. The smoke browser handles the callback in memory. Seed a synthetic Global Account for the smoke test with the staging operator connection after building and applying the schemas above. Set `STAGING_ADMIN_PASSWORD` privately to a random staging password.

```sh
SIGNWRITING_ALLOW_STAGING_SEED=1 npm run --silent seed:staging -- --manifest - <<'JSON'
{"accounts":[{"email":"admin@example.test","passwordEnv":"STAGING_ADMIN_PASSWORD","displayName":"Staging Admin","username":"staging-admin","preferredLocale":"en","globalAdmin":true,"siteAdmins":["signpuddle.org"]}]}
JSON
```

Use `--manifest /private/accounts.json` for a file. Supply exactly one of `passwordEnv`, `passwordFile` (trimmed) or `password` with at least eight characters. Omit both admin fields for a contributor. Each run replaces passwords, marks profiles complete by default and adds grants without removing existing ones. JSON output reports account IDs and resulting admin grants. The CLI refuses the production hostname in `PUBLIC_ORIGIN`, `OIDC_ISSUER` or `LOGIN_ORIGIN` and the database name `login`.

On the operator workstation, install Chromium with `npx playwright install chromium` after `npm ci`, then run `npm run build`. Create a JSON credential file outside the checkout with mode 600 and the following fields, using staging values.

```json
{
  "email": "nexus-smoke@example.test",
  "password": "<synthetic account password>",
  "subject": "<synthetic Account UUID>",
  "clientId": "nexus-smoke",
  "clientSecret": "<staging OAuth client secret>",
  "site": "smoke.example.test",
  "redirectUri": "https://login-test.signwriting.org/__smoke/callback",
  "accessId": "<Cloudflare Access service token ID>",
  "accessSecret": "<Cloudflare Access service token secret>"
}
```

Run `npm run smoke:staging -- /absolute/path/to/smoke.json`. Keep a separate SSH session open for its prompts. After each staging restart, wait for `curl --fail http://127.0.0.1:3001/healthz` to return healthy on Nexus before continuing.

1. The smoke checks that public discovery requires Access, authorized discovery identifies the staging issuer, nginx sets noindex, and health returns 200. It signs in to the synthetic partner and verifies the ID token and UserInfo subject.
2. At the restart prompt, run `sudo systemctl restart svc-login-test`. The smoke checks the previous access token and signs in again using a fresh browser context.
3. At prepublication, append a freshly generated private RS256 JWK with a unique `kid` to staging's `jwks.keys`. Use the same JWK shape as the existing key. Replace `oidc.json` atomically with a complete mode-600 file in the same directory, preserving the service owner, and restart staging. Let partner JWKS caches refresh before continuing. The smoke confirms the incoming key is published and obtains an ID token under the outgoing key.
4. At promotion, move the incoming key to the beginning of the array, preserving the outgoing key, and restart staging again. Continue within the outgoing ID token's ten-minute lifetime. The smoke verifies the outgoing token against the current JWKS and checks that the fresh token uses the incoming key. Keep the outgoing key published until tokens issued under it have expired, plus partner clock tolerance.
5. When prompted, run `sudo pg_ctlcluster <version> login-test stop` against the dedicated staging cluster. The smoke expects 503 from the running staging app. Run `sudo pg_ctlcluster <version> login-test start` at the restore prompt and confirm 200. If the smoke is interrupted during the outage, start the staging cluster from the SSH session and rerun the health check.

Record the observed statuses, restart and rotation results in the ticket. The test suite exercises the same smoke workflow against a synthetic proxy, issuer and PostgreSQL cluster.

## Enable registration, sign-in, recovery and profiles

Apply the account schema to the Login database before serving account traffic. Reapply the script to upgrade an existing account database and import the geographic references below to enable location selection. With the service's PostgreSQL connection variables set, run `psql -v ON_ERROR_STOP=1 -f db/accounts.sql` (pass `--dbname="$DATABASE_URL"` when using a connection URL).

Set `LOGIN_ORIGIN` to this instance's public HTTPS origin, `LOGIN_MAIL_FROM` to its verified sender address, and `RESEND_API_KEY` to its mail credential in the mode-600 service environment file. Password reset and email change links use that origin. These links and registration codes expire after 20 minutes.

In the HTTPS nginx location that proxies to Login, overwrite the forwarding headers so Express sees the client address and the original scheme.

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
```

If another trusted proxy fronts nginx, configure nginx's real-IP module for that proxy so `$remote_addr` contains the client address. Configure the reverse proxy to omit query strings from access logs on all pages that receive email tokens.

Open `/en/signup` to register with a password of at least 12 characters or `/en/login` to sign in. Enter the six-digit email code in the browser where you started registration. Each code allows five guesses. Account and recovery forms throttle each action to five attempts per canonical email and twenty per IP in a ten-minute window.

Use **Forgot password?** on the sign-in page for a reset link or to open a manual recovery case. On the account page, **Change sign-in email** requires the current password and verification of the proposed address. After a switch, Login sends a notice to the previous address and retries pending notices after a mail outage.

Verifying the code signs you in and opens the optional profile. Use **Save** or **Skip for now** to continue to the account page, and **Edit profile** to return later. Choose your preferred UI language by name. Select a sign language and use **Add sign language** for each additional preference, or leave **No preference** selected. The sharing preview reflects the fields the account holder has chosen to share. The preferred UI language is saved for the OIDC `locale` claim.

Registration and other profile edits remain available while Community Handle selection is closed. To open selection, the schema owner calls `SELECT reconcile_handles($1::text[])` with the complete, independently supplied list of exact SignPuddle 2 usernames. Include incompatible names and case variants. An empty or mismatched list returns false and leaves selection closed. Changes to historical names require reconciliation again. Administrators with schema owner access can query `historical_handle_collisions` for existing Account UUIDs, handles and conflicting spellings. Resolve these privately without automatically transferring handles.

In **Linked identities**, review unclaimed SignPuddle 2 accounts matching your Verified Email. Even if several people shared the mailbox, its verified holder can link any of the names. Choose which to link or decline and confirm the summary. Leave a name undecided or revisit a previous decline at any time while it remains eligible.

You can also prove an exact SignPuddle 2.0 username with its original password. Each ten-minute window allows five submissions per claimant’s Verified Email, five per historical username and twenty per IP. The private list on the form shows the holder’s connected usernames.

The account schema keeps imported `sp20` records in `legacy_claim_accounts`. A successful claim records the exact Legacy Identity, clears its `password_md5` and settles pending proofs and requests in one transaction. The first claim for an eligible Community Handle stores its lowercase spelling in `legacy_identities.protected_handle`. Other capitalization variants keep their exact Legacy Identities. A claim leaves the active handle unchanged. After reconciliation the owner can select a protected handle in the profile. Switching or clearing it preserves the protection.

On upgrade, earlier links with one known owner receive protection. Earlier links have no claim timestamp, so different owners of case variants require private reconciliation. Their handle stays reserved even if another variant is claimed. The schema owner can find groups to check with the following query. Exclude site reservations and incompatible names from review.

```sql
SELECT lower(legacy_username) AS folded, array_agg(legacy_username ORDER BY legacy_username) AS spellings
FROM legacy_identities WHERE source = 'sp20'
GROUP BY lower(legacy_username)
HAVING count(DISTINCT account_id) > 1 AND count(protected_handle) = 0;
```

Choose **Recover a SignPuddle username** to request a 20-minute link at the saved address or submit evidence for manual review. Shared addresses, missing proof and conflicting claims go to the review queue. The link must be confirmed while signed in to the requesting Global Account.

On the account page, **Review SignPuddle claims** opens pending requests for a global admin covering the configured Login hostname or all sites. Decisions require sign-in within the past 15 minutes. The reviewer records an evidence assessment and can approve, deny or leave a case unresolved. An existing link keeps its owner. The audit retains the evidence assessed, the reviewer, the time and the outcome.

When installing or upgrading, reapply [the runtime grants](db/web-role.sql) as the schema owner after the migrations described above. The profile form needs read access to `historical_handle_collisions` to identify names that need administrative help.

### Rehearse historical loading on staging

Use only invented accounts and proofs. Never open a backup for this rehearsal. Production needs a separate private load. Never promote staging data, claims, grants or credentials.

Build Login and apply the staging schemas and `db/web-role.sql` as above. Create a separate staging operator login with no role memberships. As schema owner on `login_test`, run `psql -v ON_ERROR_STOP=1 -v loader_role="$loader_role" -f db/historical-loader.sql`. Keep the web role outside that role and the schema owner role. Disable database parameter logging for the rehearsal. Start the gated staging issuer so it publishes its sites. Register `test.signpuddle.org` with callbacks and post-logout URLs on its own HTTPS origin. The synthetic smoke client uses `smoke.example.test` with staging Login destinations. Review and add future test partners explicitly in `src/oidc/staging.ts`.

Prepare a private UTF-8 JSON file outside the checkout. Supply an independent complete inventory in `expectedNames`. Keep spelling, spaces and case exactly as supplied. Each name must occur once in each list. Optional fields are `recoveryEmail` (a synthetic address ending in `.test`) and `passwordMd5` (32 lowercase hex digits from an invented old password). Omit absent values or use null.

```json
{
  "source": "sp20",
  "synthetic": true,
  "expectedNames": ["River", "RIVER", " Old "],
  "accounts": [
    {"username": "River", "recoveryEmail": "group@example.test"},
    {"username": "RIVER", "recoveryEmail": "group@example.test"},
    {"username": " Old "}
  ]
}
```

Connect as the staging loader through the normal PostgreSQL settings. Set any optional `PUBLIC_ORIGIN` and `OIDC_ISSUER` to the same origin as `LOGIN_ORIGIN`. Run independently of the Global Account seed.

```sh
LOGIN_ORIGIN=https://login-test.signwriting.org SIGNWRITING_ALLOW_HISTORICAL_REHEARSAL=1 \
  npm run --silent rehearse:historical < /private/synthetic-sp20.json
```

A successful commit opens handle selection and reports total, inserted and claimed names, shared mailbox groups, unclaimed names without proof, extra eligible spellings per folded handle and distinct active handle collisions. Refer collisions to administrators privately. Failure before commit rolls back the batch and preserves the previous gate. If interrupted, rerun the complete inventory to confirm the result. Reruns can add missing names. They reject omitted names and conflicting stored proof, preserve claimed names with cleared verifiers and never undo ownership. For a fresh rehearsal use a fresh isolated staging database.


## Enable the Directory

After applying `db/accounts.sql` and importing the geographic references, run `psql -v ON_ERROR_STOP=1 -f db/directory.sql`. Reapply the file when upgrading to preserve existing approved entries. As the schema owner, grant these permissions when using a separate web database role. Set the psql variable `web_role` to the runtime role name.

```sql
GRANT SELECT ON place_countries, place_subdivisions, directory_entries, public_directory_entries TO :"web_role";
GRANT INSERT (entry_id, submitter_id, name, category, country, region, description, website, evidence),
      UPDATE (name, category, country, region, description, website, evidence, status, revision)
  ON directory_entries TO :"web_role";
GRANT SELECT, INSERT ON directory_reviews TO :"web_role";
GRANT SELECT, INSERT, UPDATE (name, category, country, region, description, website)
  ON directory_publications TO :"web_role";
```

Choose **Submit a place for review** on the account page. Use **Update subdivisions** after selecting a country. Open **My Directory Entries** to check a submission’s status, see requested changes or resubmit an edit.

With OIDC and Site-Scoped Grants configured, **Review Directory Entries** opens the queue for administrators covering the configured Login hostname or all sites. Reviewers confirm their sign-in and can decide only entries in the geography covered by their grant. Visitors can open `/en/directory` without signing in. While a proposed edit is in review or returned to the submitter, the last approved listing stays public.

## Operator CLI

On Nexus, connect over SSH as an individually identified Unix operator. Build Login, apply `db/accounts.sql`, `db/oidc.sql`, import places, then apply `db/site-grants.sql` and `db/operator.sql` to the intended Login database. Use the same sequence for an upgrade. The CLI reads the normal PostgreSQL connection settings. Mail uses the same HTTPS origin, sender and transactional mail settings as Login. The audit identity comes from the effective Unix account, so run the CLI under the operator's own identity.

Use a separate non-owner PostgreSQL role for the web service. Give it read access on `site_grants` and perform web grant writes through `web_site_grants`. For example, with `web_role` set to the runtime role name in psql, apply the following as the schema owner. The runtime role must also lack inherited base-table mutation privileges and membership in the operator role.

```sql
REVOKE ALL ON site_grants, web_site_grants, site_grant_audit, operator_audit FROM :"web_role";
GRANT SELECT ON site_grants TO :"web_role";
GRANT SELECT, INSERT, UPDATE ON oidc_registered_sites TO :"web_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON web_site_grants TO :"web_role";
GRANT INSERT ON site_grant_audit TO :"web_role";
REVOKE ALL ON account_recovery_cases FROM :"web_role";
GRANT SELECT ON account_recovery_cases TO :"web_role";
GRANT INSERT (account_id, claimed_email, contact_email),
      UPDATE (mailbox_verified, mailbox_proof_hash, proof_expires_at) ON account_recovery_cases TO :"web_role";
```

Bootstrap the first global admin with its Account UUID. Appoint or revoke the exact assignment using the Login hostname, a registered partner site, or the quoted universal scope. On startup the issuer publishes its configured site IDs to `oidc_registered_sites` before reporting healthy or serving sign-in requests. A named-site revocation can also remove a retired site’s assignment. The CLI checks the assignment through the same site-filtered lookup that supplies OIDC UserInfo.

```sh
npm run operator -- bootstrap "$ACCOUNT_ID"
npm run operator -- appoint "$OTHER_ACCOUNT_ID" www.signpuddle.org
npm run operator -- revoke "$OTHER_ACCOUNT_ID" www.signpuddle.org
npm run operator -- revoke "$ACCOUNT_ID" '*'
```

For a manual recovery request, inspect the case locally with an operator database connection.

```sql
SELECT case_id, account_id, claimed_email, contact_email, status
FROM account_recovery_cases WHERE status IN ('open', 'unresolved', 'awaiting-mailbox');
```

Assess the claimant's ownership independently of their access to the contact mailbox. Use `defer` for an unresolved case or `deny` to close it, with assessment `insufficient-evidence` or `conflicting-evidence`. If corroborating records or independent attestation establish ownership, supply the exact Account UUID and the corresponding assessment. An ambiguous case requires the operator to identify that account from the evidence.

```sh
npm run operator -- defer "$CASE_ID" insufficient-evidence
npm run operator -- establish "$CASE_ID" "$ACCOUNT_ID" corroborated-records
npm run operator -- resolve "$CASE_ID"
```

The other affirmative assessment is `independent-attestation`. The claimant follows the link sent to the case's contact address and confirms the mailbox. The link expires after 20 minutes. A completed confirmation remains valid for the assessed account credentials. Repeat `establish` after reassessment if the link expired or the credentials changed. Resolving switches the Verified Email, retires the previous password and sessions, and queues a notice to the former address. The holder can now use **Request a password reset** at the new address.

The CLI commits the outcome and audit event together. Read `operator_audit` and `journalctl -t signwriting-login-operator` and correlate their event UUIDs. A journal outage leaves committed events pending and produces a nonzero exit. Use `npm run operator -- sync-audit` to redeliver them. Repeated deliveries carry the same event UUID.

## Enable OpenID Connect

Apply `db/accounts.sql` and `db/oidc.sql` to the Login database. Import the geographic references as described below, then apply `db/site-grants.sql` to that database. Use the same sequence when upgrading an existing installation. Existing OIDC browser sessions created before session binding require a new sign-in. Set `LOGIN_ORIGIN` to the public HTTPS origin and `LOGIN_OIDC_FILE` to the absolute path of a mode-600 JSON file outside the checkout, readable by the service user. Preserve this file and the database across restarts. For example, the following shape registers one confidential partner. Replace all placeholders locally.

```json
{
  "jwks": { "keys": [{
    "kty": "RSA", "alg": "RS256", "kid": "<unique key ID>",
    "n": "<modulus>", "e": "AQAB", "d": "<private exponent>",
    "p": "<p>", "q": "<q>", "dp": "<dp>", "dq": "<dq>", "qi": "<qi>"
  }] },
  "cookieKeys": ["<random cookie signing key>"],
  "clients": [{
    "id": "signpuddle",
    "secret": "<random partner-specific client secret>",
    "site": "www.signpuddle.org",
    "name": "SignPuddle",
    "homeUrl": "https://www.signpuddle.org/",
    "redirectUri": "https://www.signpuddle.org/auth/callback",
    "postLogoutUri": "https://www.signpuddle.org/signed-out",
    "backchannelLogoutUri": "http://127.0.0.1:3100/oidc/backchannel-logout"
  }]
}
```

Set the optional `name` to a display name without leading or trailing spaces. Login falls back to `site` when it is omitted. Set `homeUrl` to include the partner under **Your apps** on My account. Use an HTTPS URL on the registered site's origin in production or the approved staging origin (for example, `https://test.signpuddle.org/`).

Generate an RSA key of at least 2048 bits and export its private JWK. Generate each cookie key and client secret independently from at least 32 random bytes, encoded as base64url. Each client ID identifies the ID token audience and maps to one operator-registered site. Register exact HTTPS callback and post-logout URIs. Set each client's required `backchannelLogoutUri` to its private HTTP or HTTPS listener on `127.0.0.1`. Reload configuration by restarting the service.

For signing-key rotation, append the incoming JWK, restart to publish both public keys, and allow time for partners to refresh their JWKS caches. Move the incoming key to the front and restart to sign with it. Retain the outgoing key through the lifetime of outstanding tokens plus clock tolerance. For cookie-key rotation, prepend the new key and retain the previous one until existing sessions expire. Remove retired keys and restart.

Run staging at `https://login-test.signwriting.org` as `svc-login-test` with its own `login_test` database, signing keys, cookie keys, partner credentials and synthetic accounts. Cookies are Secure and host-only. Apply the staging access gate and noindex header at the proxy. Keep the public Host and HTTPS scheme intact as shown above. Exclude OIDC codes, tokens and credentials from request logs. Periodically remove expired provider records with `DELETE FROM oidc_objects WHERE expires_at <= now()`.

### Back-Channel Logout

Apply `db/oidc.sql` at Login and `db/partner-sessions.sql` at each partner when upgrading. Stop the old issuer and partner workers before applying these schemas. The upgrade retires renewal grants and closes local sessions created before the partner stored the verified ID token’s `sid`. Those users sign in again.

Keep `sid` with the issuer, subject and client ID in each partner session. When opening a session, cap `accessExpiresAt` at the verified ID token's `exp`. On a continued authorization, pass the verified issuer, client ID, subject, `sid` and capped deadline to `PartnerSessions.use` as the fourth argument. This binds a remembered session to logout from each issuer session it used. Mount a form-encoded POST handler on the registered loopback URI. Create `partnerLogout(config, pool)` from `src/partner/logout.ts` once per trusted registration and pass its returned function the form’s `logout_token`. Return its HTTP status and use 503 for a temporary storage or verification-key outage. The handler verifies the issuer signature and logout claims, then deletes matching sessions along with their cached Site-Scoped Grants and credentials.

Login commits notification targets in PostgreSQL with revocation and delivers to each partner independently. A timeout, connection failure or transient server error gets two retries after one and five seconds. Terminal failures appear in `oidc_logout_audit` under the event reference and client ID. Keep logout request bodies out of HTTP logs.

### Partner sign-in contract

1. Configure the trusted issuer's HTTPS origin, client ID, client secret and registered redirect URI on the partner server. Fetch `/.well-known/openid-configuration` from that origin and require the exact configured issuer in discovery. Discover the authorization, token, UserInfo, JWKS, revocation and end-session URLs there.
2. Start an authorization-code request with `scope=openid profile`, a random state, a nonce and an S256 PKCE challenge. Bind the state, nonce, verifier, issuer and callback to a single-use transaction in the browser's server-side session. Supply `ui_locales` to select the sign-in language.
3. On callback, consume that browser's transaction, check the state and authorization response issuer, then exchange the code at the configured issuer using the original redirect URI, verifier and `client_secret_basic`. Verify the ID token's RS256 signature against the issuer's public JWKS, issuer, client audience, expiry, nonce and applicable OIDC claims before opening an application session. With `openid-client`, explicitly enable `enableNonRepudiationChecks` for signature verification.
4. Use the exact pair `(iss, sub)` as the partner account key. `sub` is the permanent Global Account UUID. Fetch UserInfo with the server-held access token and match its subject to the validated ID token. The `profile` scope supplies the current preferred UI `locale`, defaulting to English. Store tokens on the server and give the browser an opaque partner session cookie.
5. To sign out, end the partner's local session and use the discovered end-session endpoint with the registered post-logout URI and client identifier or ID token hint. A confidential client may revoke its access token at the discovered revocation endpoint.

### Partner Lookup for SignPuddle

**Live lookup stays disabled.** The synthetic partner below verifies Login's v1 contract for SignPuddle ticket 42. SignPuddle still owns its adapter, Collection permissions, confirmation flow and localized UI. Independent installations can continue with local authentication or another issuer and local administration. Preserve review of known accounts if lookup is disabled or unavailable. Defer any action whose required authority cannot be confirmed.

#### Registration and authorization

Partner Lookup defaults off. After separate approval for a confidential client in one environment, the opt-in field on that client in `LOGIN_OIDC_FILE` is `"allowPartnerLookup": true`. Reload by restarting Login. Renewal and Account Claim delivery have separate approvals. Use the [OIDC setup](#enable-openid-connect) above, including the geographic import and runtime grants from `db/web-role.sql`. Keep each environment's registrations, secrets, signing keys, databases and sessions separate.

| Environment | Exact issuer | Registered site |
| --- | --- | --- |
| Staging | `https://login-test.signwriting.org` | `test.signpuddle.org` |
| Production | `https://login.signwriting.org` | `www.signpuddle.org` |

Register callback and post-logout URLs on the paired HTTPS site. The apex and `www` hostnames are distinct. Follow the [partner sign-in contract](#partner-sign-in-contract). Check the live actor session, native OIDC `max_age=900` and verified `auth_time`, and Collection Admin before calling Login. If Collection policy requires Site Admin, fetch fresh actor UserInfo and require an Admin grant covering the registered site and stored Collection geography. Repeat checks before displaying results or accepting a choice. Discard delayed data if the session, actor, authority, policy or geography changed.

POST only from the partner server to the paired issuer. Send `Content-Type: application/json` and `Authorization: Basic <credentials>` using OIDC `client_secret_basic` (form-encode ID and secret separately, join with `:`, then Base64 encode). Use that client's live actor access token in the JSON body. Login derives the actor and site. Never send a Collection ID or trust browser-supplied authority. Keep credentials in private server configuration or session storage. Exclude authorization headers, tokens and provider request bodies from URLs, browser traffic, traces and logs. Reject redirects. Expect JSON and `Cache-Control: no-store` on success and failure.

#### Search, select and inspect

These synthetic examples use a placeholder issuer. POST to `/api/v1/partner/accounts/search` with a complete name or active Community Handle, trimmed to 1–80 characters. Matching ignores case. A leading `@` restricts the query to handles. Email searches are invalid. Only shared, non-email display names and active handles can appear.

```json
{"actor_access_token":"<server-held access token>","query":"New Writer"}
```

A successful search returns at most ten distinct matches, exact handle first and then Account UUID order. When `refine` is true, ask for a handle to narrow the result. There is no pagination.

```json
{
  "matches": [
    {"iss":"https://login.example.test","sub":"11111111-1111-4111-8111-111111111111","display_name":"New Writer","username":null},
    {"iss":"https://login.example.test","sub":"302c98cb-d61f-45dd-9e8e-3b071acba39a","display_name":"New Writer","username":"new_writer"}
  ],
  "refine": false
}
```

Verify the response shape, exact issuer and UUIDs before offering choices. Show the eligible names and UUIDs. Store each choice server-side for up to five minutes, bound to the acting session and Collection. Reject expired or substituted choices. Only explicit selection may create a local reference keyed by `(iss, sub)`. Keep one-person Collection Grant review and confirmation separate. Search, selection and geographic roles grant no private Collection access.

For the second match, or a verified same-issuer account already known locally even without a shared name, POST to `/api/v1/partner/accounts/site-grants`. Supply the Collection's stored ISO country and optional matching subdivision. A browser-supplied UUID alone cannot establish a new target.

```json
{"actor_access_token":"<server-held access token>","iss":"https://login.example.test","sub":"302c98cb-d61f-45dd-9e8e-3b071acba39a","country":"CA","region":"CA-QC"}
```

Verify both echoed identity fields and every grant. This example uses the synthetic registered site `partner.example.test`.

```json
{
  "iss": "https://login.example.test",
  "sub": "302c98cb-d61f-45dd-9e8e-3b071acba39a",
  "site_grants": [
    {"site":"partner.example.test","scope":"region","country":"CA","region":"CA-QC","role":"admin"}
  ]
}
```

Accept only the registered site or `*` and the roles `view`, `add`, `edit`, `manage` or `admin`. Global grants omit geography. Country grants carry the matching country. Regional grants also require the exact subdivision and drop out for country-only Collections. Show Site Grants read-only, separately from Collection Grants. Link **Site privileges** to `/{locale}/admin/grants` on the paired issuer, for example `/pt-BR/admin/grants`. Login checks its own authority there. Global administration remains with the Operator CLI.

#### Outcomes, limits and audit

| HTTP result | Partner action |
| --- | --- |
| 200 with empty `matches` | Offer another search. |
| 200 with empty `site_grants` | Show no applicable Site Grants for the verified person. |
| 401 `invalid_credentials` | Reestablish valid client and actor authorization before retrying. |
| 403 `forbidden` | Withhold results and stop. |
| 404 `account_not_found` | Report a missing target for either an unknown UUID or foreign issuer. |
| 422 `invalid_request` | Correct the query, identity or Collection geography. |
| 429 `rate_limited` | Wait the number of seconds in `Retry-After`. |
| 503 `unavailable` | Offer a later retry with fresh authority checks. |

Errors contain only an error code, for example `{"error":"unavailable"}`. Treat timeouts, malformed replies and identity mismatches as unavailable. Never present a failed inspection as an empty grant set.

Login shares limits across operations and workers, with 30 requests per actor and 300 per partner per minute. Authenticated misses and invalid queries count. Renewal does not reset the counters. Search metrics retain only aggregate counts. Login audits successful third-party inspections, including empty results, for 90 days with client ID, actor and target subjects, requested geography, time and outcome. Exclude names, email, search text, credentials, bodies and returned grants. Login withholds results if quota enforcement or audit recording fails.

#### Repeat the synthetic contract check

Use Node 22 and the [test prerequisites](#tests) including Chromium. Run from the checkout after `npm ci` with no live credentials.

```sh
npm run build && node --test --test-name-pattern='Partner Lookup handoff' dist/test/oidc.test.js
```

Each run creates fresh loopback HTTPS registrations, synthetic accounts and isolated PostgreSQL clusters. Expect nine passing handoff tests covering real OIDC sign-in, the two writers above, direct inspection, choice expiry, delayed authorization changes, errors, outages and malformed replies. Use `--test-name-pattern='Partner Lookup'` for the broader provider checks including shared quotas and audit retention. This evidence covers the provider contract only.

### Verified Account Claim delivery

Apply `db/accounts.sql`, `db/oidc.sql` and `db/web-role.sql` before upgrading Login. Each successful link records a stable UUID in `legacy_claim_deliveries` in the ownership transaction. Login never sends uncommitted work. The worker only reads pending rows for its exact `LOGIN_ORIGIN`. Claims made without a configured issuer stay local.

Once the receiver is ready, set `"receiveClaims": true` on exactly one confidential client in `LOGIN_OIDC_FILE` and restart Login. Leave it unset to queue claims without sending. Both registered browser destinations must use the paired HTTPS origin. Production pairs `login.signwriting.org` with `www.signpuddle.org`. Staging pairs `login-test.signwriting.org` with `test.signpuddle.org`. Allow the service request through the staging gate without exposing browser routes. Use independent signing keys and client secrets in each environment.

After restarting the paired issuer and checking that `/healthz` returns HTTP 200, run `npm run operator -- reconcile-claims "$LOGIN_ORIGIN"` against its database. The operator role needs SELECT on legacy_identities, legacy_claim_deliveries and oidc_registered_sites, UPDATE on the singleton column for the registration lock and INSERT on the issuer, source and legacy_username delivery columns. The command refuses an issuer that differs from the active pairing published at startup. It reports only the number of missing deliveries queued for existing SignPuddle 2 links. Repeating it preserves all references, leases and receipts, including local-only and other-issuer rows. The running worker retries pending deliveries automatically after lease expiry, including after restart. Linked identities shows each restoration as pending until Login records the paired receipt. Completion describes the historical restoration and does not guarantee continued access after a revocation.

1. Login POSTs the compact JWT as `application/jwt` to `/account-claims` on that origin. No redirects are followed. Keep request bodies, receipts and secrets out of logs.
2. Verify the RS256 signature against the configured issuer’s discovered JWKS and require type `account-claim+jwt`. Require the exact issuer `iss`, single absolute endpoint URL `aud` and registered `client_id`. Require integer seconds with `iat <= now < exp` and `exp = iat + 60`. Reject invalid assertions before looking up a prior receipt.
3. Read the permanent Global Account UUID `sub`, source `sp20` in `source`, exact `legacy_username` and UUID `claim_id`. Preserve case, spaces and Unicode. These fields and those in step 2 are the whole payload. No email, credentials, assistance evidence or grants cross the boundary.
4. SignPuddle commits its changes and the binding of `(iss, claim_id)` to the subject, source and exact name together in its own database. Serialize competing deliveries. A matching repeat receives the same success response with no further changes, even after a revocation. Reject conflicting references or attempts to claim the same source and name again under another reference.
5. After commit, return HTTP 204 with `SignPuddle-Claim-Receipt` equal to the unpadded base64url HMAC-SHA256 of the ASCII prefix `account-claim-accepted:` followed by the exact compact JWT, keyed by the UTF-8 client secret. Only this response completes delivery. On a missing or invalid receipt, Login keeps the link and can send a fresh assertion with the same claim ID after the one-minute lease.

For each new claim SignPuddle uses `(iss, sub)` to collect distinct names. Transfer only Entries still owned by those names, once per Entry. Preserve attribution and intervening reassignments. Owners with Collection View may edit their own Entries subject to site privileges. This grants no edit access to others’ work. Restore the highest historical Collection Grant across the claimed names per Collection, including Manage and Admin, in either order. A distinct qualifying claim can restore revoked access. Login creates no Site Grant. The synthetic receiver in `test/support/partner-claims.ts` records accepted claims in place of these SignPuddle operations.

### SignPuddle Entry sign-in

For a registered `test.signpuddle.org`, `www.signpuddle.org` or `signpuddle.org` client, submit the code request above through the discovered pushed authorization request endpoint using `client_secret_basic` (`openid-client` offers `buildAuthorizationUrlWithPAR`). Include `signpuddle=save:42` or `signpuddle=read:42`, replacing 42 with a positive decimal Entry number of up to 16 digits. Login localizes the action and displays the registered site. Keep the Entry text, reading position, draft, intended operation and local return path on the partner server or in the reader. Send no return URL. Request renewal or a private-device choice only when eligible as described below.

Use the returned authorization URL once. The synthetic partner demonstrates an ordinary redirect and a separate, opener-free Login window above the reader. Keep credential entry on Login. If the window cannot open, follow the original link in the current tab. On either path validate the callback against the initiating transaction and session, including state and issuer on `access_denied`. Return to the selected Entry on success or cancellation. In the window flow the partner callback sends only a completion notification on a per-attempt, same-origin channel. The reader checks its own session again. Require a separate **Save to account** action after success.

### Site Grants

Open **Site privileges** from **My account**, confirm sign-in and find the recipient by display name, Community Handle or Account UUID. To add or edit a grant, choose a site, a country or region, and a role. **Remove grant** goes straight to review. Check the affected sites, unchanged assignments and access preserved by other grants before confirming. If Login requests another sign-in, review the current details and confirm again.

On upgrade, reapply `db/site-grants.sql` and `db/web-role.sql` as described above. Each confirmed web change records the administrator, recipient, time, action and grant versions in `site_grant_audit` in the same transaction. The web role can only insert audit records.

UserInfo includes a `site_grants` array for the authenticated subject. Login resolves the access token's client ID to its registered site. It returns assignments for that site and universal assignments (`*`). An empty array conveys no authority. Each assignment has one role (`view`, `add`, `edit`, `manage` or `admin`) and one geographic scope.

```json
[
  { "scope": "global", "site": "*", "role": "view" },
  { "scope": "country", "site": "www.signpuddle.org", "role": "add", "country": "US" },
  { "scope": "region", "site": "www.signpuddle.org", "role": "edit", "country": "US", "region": "US-CA" }
]
```

On the partner server, set the trusted `site` in the client metadata passed to `openid-client` discovery. For ordinary UI and reads, use `PartnerSessions.readSiteGrants(handle)`. It caches grants for up to 45 seconds on the server-side session, bounded by the token and session deadlines. Closing the session also disables its cache.

Before a privileged write, call `PartnerSessions.authorizeSiteWrite(handle, requiredRole, resourceGeography, recentAuthRequired)`. The handler supplies the role for its action and loads the target's geography from partner-owned data. The check matches the exact required role. A country grant covers its subdivisions and a region grant covers only that subdivision. Require recent authentication for administrative actions. Complete step-up when requested and repeat the check before committing. Apply the mutation immediately on an explicit `allow`. For a resource whose geography can change concurrently, commit against the same resource version that was checked. Partners that serialize mutations with local logout should lock and check the live session in their own write transaction. If UserInfo rejects the access token as invalid, the grant methods raise `PartnerAuthorizationRequired`. Start a new authorization-code flow bound to the live session, validate the returned identity and retry the grant check. Other issuer or validation errors defer the write.

SignPuddle checks private collection access against its own Collection Grants for the signed-in account and target collection. A Site-Scoped Grant conveys geographic authority only.

### Session limits and recent authentication

ID and access tokens last 10 minutes. Login ends its issuer session after 8 hours from password authentication or 2 hours from the last user activity, whichever comes first. Token exchanges, UserInfo and silent authorization leave these deadlines unchanged.

A registered partner can request the optional `remember_session` scope at sign-in for eligible users. Login offers the choice to verified Global Accounts when the partner requests that scope. Login asks for fresh consent for each such request. After the user confirms a non-shared device, they can check **Remember me on this device**. The partner reads the granted scope from the authenticated token response. An absent scope selects the default session.

| Application session | Absolute limit from verified ID token `auth_time` | Idle limit from last user activity |
| --- | --- | --- |
| Default | 8 hours | 2 hours |
| Granted `remember_session` | 7 days | 24 hours |

Keep the original sign-in time, session mode and last user activity on the application server. Check the earlier deadline before each use, including background renewal when enabled. Update last activity only for user activity on a live session. Bind silent authorization callbacks to the existing session and retain its timestamps and device choice. Use a browser-session cookie by default. For an opted-in session, cap cookie persistence at the remaining absolute lifetime.

Before grant changes, review decisions and administrative deletes, request `max_age=900` through the authorization endpoint. Bind the transaction to the existing application session. Validate the ID token with the same issuer, subject and request bindings, including `maxAge: 900` with `openid-client`. At mutation time require the verified `auth_time` to be at most 900 seconds old and no later than the current time. Step-up preserves the application's original absolute deadline. Ordinary writes need a live session. The synthetic partner exercises these flows using the shared checks in `src/oidc/session-policy.ts`.

An independent SignPuddle installation chooses its own issuer and registration or a local authentication adapter. It owns its accounts, sessions and collection permissions. Neither integration requires account synchronization with SignWriting Login.

### Confidential partner renewal

To approve renewal, set `"allowRenewal": true` on that confidential client's registration in `LOGIN_OIDC_FILE` and restart Login. Existing registrations default to authorization-code sign-in. At initial sign-in an approved partner requests `offline_access` and `prompt=consent`. It can also request `remember_session` for the device choice above.

On the partner server, apply `db/partner-sessions.sql` to its own PostgreSQL database. Generate a dedicated random 32-byte key encoded as unpadded base64url. Put `PARTNER_TOKEN_KEY=<key>` in a mode-600 file outside the checkout and configure the partner's systemd unit to load it with `EnvironmentFile=`. Every worker for that partner needs the same key across restarts. Keep staging and production keys separate.

The reference client in `src/partner/sessions.ts` accepts a PostgreSQL pool and a resolver for trusted issuer/client configurations. After validating the sign-in response, call `open` with the session state and issued refresh token. Put the returned opaque handle in the secure HTTP-only cookie. Call `use(handle, "user")` on user activity or `use(handle, "background")` for background work. It locks the session row before reading credentials, rotates an expired access token once, and stores the successor using AES-256-GCM. An absent session requires sign-in. Call `close(handle)` on partner logout. It immediately disables local access and deletes the credential after issuer revocation. If revocation fails, retry with the same handle.

Each server-side refresh request authenticates with `client_secret_basic`. Partners report the first and latest locally recorded activity since the previous exchange in `first_activity` and `last_activity` (Unix seconds) and send `user_active=1` only for an interactive request. Login accepts prior activity only within the live session interval. Background exchanges preserve both deadlines. Login stores SHA-256 token hashes, commits consumption and issuance together, and revokes the affected grant on reuse. A lost response after an issuer commit can require a new sign-in. Exclude token request and response bodies, authorization headers and database bind parameters from logs.

## Import geographic references

After building, run `npm run import:places` with the Login database connection variables set. Use a database role that can create and update the reference tables in the Login database. The command verifies both SHA-256 digests against the bundled manifest before connecting to the database, then replaces the reference data in one transaction. You can rerun it with the same source files.

The picker is available at `/en/location` and under the other locale prefixes. The bundled reference tables come from [Debian iso-codes 4.18.0](vendor/iso-codes/place-sources.json), with its [upstream copyright notice](vendor/iso-codes/copyright) and [LGPL-2.1-or-later license](vendor/iso-codes/COPYING). Localized country names use Unicode CLDR, copyright Unicode, Inc., through Node.js ICU. [Unicode License v3](https://www.unicode.org/license.txt)

## Enable Activity Telemetry ingest

Import the geographic references, then run `psql -v ON_ERROR_STOP=1 -f db/activity-telemetry.sql` in the Login database. If Login runs with a separate web database role, set the psql variable `web_role` to that role and apply these grants as the schema owner.

```sql
GRANT SELECT ON place_countries, place_subdivisions TO :"web_role";
GRANT SELECT, INSERT, UPDATE (count) ON activity_telemetry TO :"web_role";
```

Set `LOGIN_TELEMETRY_FILE` to the path of a mode-600 JSON file outside the checkout, readable by the Login service user. Register each reporting site with a dedicated service token and its allowed metric names. Generate a unique token per site with `openssl rand -hex 32`. Give the token to that partner over a secure channel and put only the lowercase SHA-256 digest of the token text in Login’s file. To compute the digest locally, use `printf '%s' "$telemetry_token" | sha256sum` with the token in a shell variable. Restart Login after changing registrations.

```json
[
  {
    "site": "partner.example.test",
    "tokenHash": "<64 lowercase hex digits>",
    "metrics": ["views", "edits"]
  }
]
```

Over HTTPS, send `POST /api/activity-telemetry` with `Authorization: Bearer <service-token>` and `Content-Type: application/json`. Keep authorization headers out of logs.

```json
{"date":"2024-03-01","geographicCode":"BR-SP","site":"partner.example.test","metric":"edits","count":42}
```

The date is a UTC calendar day from 00:00 UTC inclusive to the next midnight exclusive. A country report includes activity across the country. Each event belongs to exactly one additive metric for its reporting partner. Metric names start with a lowercase ASCII letter and can contain up to 64 lowercase letters, digits, underscores or hyphens. Send the count as a JSON number with a nonnegative integer value. Login stores it exactly within PostgreSQL’s numeric range.

HTTP 204 confirms that Login stored the count. Resend the same date, geographic code, site and metric to replace that count, including with zero. Missing or invalid credentials return 401, a site mismatch returns 403, and invalid report fields return 422.

## Browse the activity map

The public map is available at `/en/map` and under the other locale prefixes. Import the geographic references and apply both `db/accounts.sql` and `db/activity-telemetry.sql` before serving the map. The Login database role needs read access to those geographic references, Global Account locations and Activity Telemetry. The map works without partner registrations, with missing activity treated as zero.

Country geometry comes from [Natural Earth 110m Admin 0 Countries](https://www.naturalearthdata.com/downloads/110m-cultural-vectors/110m-admin-0-countries/), which is in the [public domain](https://www.naturalearthdata.com/about/terms-of-use/). The [source manifest](vendor/natural-earth/map-source.json) pins the upstream revision and SHA-256 digest. Countries without a matching boundary at this scale remain selectable from the country list.

## Tests

Run `npx playwright install chromium` after `npm ci`. Run `npm test` as a non-root user with PostgreSQL server binaries and OpenSSL installed. Tests create disposable database clusters over private Unix sockets and remove them afterward. If `pg_config` is missing or points to a client-only installation, set `POSTGRES_BIN` to the directory containing `initdb`, `pg_ctl`, `postgres` and `psql`.

For a workspace with PostgreSQL 16 unpacked under `work/postgres`, run this from the repository root before focused tests or ticket verification.

```sh
export POSTGRES_BIN="$PWD/work/postgres/usr/lib/postgresql/16/bin"
npm run build && node --test dist/test/health.test.js
```
