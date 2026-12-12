# 09: Renew a confidential client session safely

**What to build:** Let an approved confidential partner renew an eligible session across simultaneous browser requests without unexpectedly signing the user out.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md)

**Status:** ready-for-agent

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 16, 17](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Issue rotating refresh tokens only to explicitly approved confidential server-side clients. Store only cryptographic hashes at Login. Store recoverable copies exclusively on the application server, encrypted at rest using a key from a mode-600 systemd environment file. Keep tokens out of browser traffic and logs.
- [ ] Serialize renewal across tabs and Node workers with a PostgreSQL `SELECT ... FOR UPDATE` lock on the session/token row. After taking the lock, read the current state and reuse a completed renewal.
- [ ] Have the issuer atomically consume the presented token and record the successor. Revoke the affected renewal chain on detected reuse of a spent token. Respect the absolute and inactivity limits from ticket 08.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- At access-token expiry, send simultaneous requests through separate client processes against the same PostgreSQL session. Verify one renewal and both requests continuing. Verify that an already spent synthetic token is rejected and the affected chain becomes unusable.
- Check restart-safe hash-only issuer storage and encrypted client storage, token absence from logs and browser traffic, expiration of both session modes, and refusal to issue refresh tokens to unapproved clients.
