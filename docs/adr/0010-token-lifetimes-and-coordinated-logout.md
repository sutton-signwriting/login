# ADR 0010 — Token lifetimes and coordinated logout

Accepted · Q3 · 2026-12-12

ID and access tokens last 10 minutes. The issuer session lasts 8 hours. Application sessions and refresh tokens default to 8 hours, with an optional 7-day remembered session for eligible users and devices. Define absolute and inactivity limits independently. Require recent authentication for sensitive administrative operations using native `oidc-provider` `max_age` (for example, 10–15 minutes). Ordinary writing can continue without this step-up.

Only explicitly approved confidential server-side clients may receive rotating refresh tokens. Keep them exclusively on application servers. Rotate on renewal, detect reuse and support revocation. On Nexus, apply these controls together.

- Serialize renewal across workers in PostgreSQL with `SELECT ... FOR UPDATE` on the session/token row. Concurrent tabs must use the current renewal result without replaying a spent token or triggering a false reuse lockout.
- The issuer persists only a cryptographic hash of each issued refresh token. Confidential clients, including SignPuddle, encrypt recoverable refresh tokens at rest using a key in their mode-600 systemd environment file.
- Use native `oidc-provider` Back-Channel Logout as well as its native `max_age` handling. Deliver logout and revocation notifications over `127.0.0.1` between services on Nexus. SignPuddle ends the affected session and invalidates its grants immediately.
- Client integrations must preserve unsaved application data across token expiration, session expiration and reauthentication.
