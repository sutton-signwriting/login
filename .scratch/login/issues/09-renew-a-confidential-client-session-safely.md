# 09: Renew a confidential client session safely

**What to build:** Let an approved confidential partner renew an eligible session across simultaneous browser requests without unexpectedly signing the user out.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: rotating refresh tokens, reuse detection, Postgres `SELECT ... FOR UPDATE` serialized renewal, at-rest encryption)

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 16, 17](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Issue rotating refresh tokens only to explicitly approved confidential server-side clients. Store only cryptographic hashes at Login. Store recoverable copies exclusively on the application server, encrypted at rest using a key from a mode-600 systemd environment file. Keep tokens out of browser traffic and logs.
- [x] Serialize renewal across tabs and Node workers with a PostgreSQL `SELECT ... FOR UPDATE` lock on the session/token row. After taking the lock, read the current state and reuse a completed renewal.
- [x] Have the issuer atomically consume the presented token and record the successor. Revoke the affected renewal chain on detected reuse of a spent token. Respect the absolute and inactivity limits from ticket 08.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- At access-token expiry, send simultaneous requests through separate client processes against the same PostgreSQL session. Verify one renewal and both requests continuing. Verify that an already spent synthetic token is rejected and the affected chain becomes unusable.
- Check restart-safe hash-only issuer storage and encrypted client storage, token absence from logs and browser traffic, expiration of both session modes, and refusal to issue refresh tokens to unapproved clients.

## Verification

- Two browser tabs reached separate Node workers at access-token expiry. Both workers waited on the same PostgreSQL row and returned fresh UserInfo after one token rotation.
- A restarted issuer renewed from a SHA-256 hash. Fresh partner processes recovered the encrypted token with the key supplied through a mode-600 environment file. The browser traffic and process logs contained neither refresh token.
- A failed successor insert rolled back consumption. Reusing the spent token revoked its chain while a separate sign-in remained renewable.
- Controlled-clock checks covered absolute and idle expiry for both session modes, background renewal, and refusal to issue refresh tokens to an unapproved client.
- Typechecking and all 47 tests passed, with zero skips.

## Review

- Standards review found that an issuer outage during logout discarded the credential needed to retry revocation. Logout now disables local access first and retains the ciphertext until the issuer acknowledges revocation. The review also led to explicit transaction handling for replay and a shared worker startup fixture.
- Spec review identified the same logout issue and a false sign-out when user activity crossed the issuer's previous idle deadline after a background renewal. The partner now reports the first and latest unreported activity so Login can verify continuity in both session modes.
