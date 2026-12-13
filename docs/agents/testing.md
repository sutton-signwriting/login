# Ticket tests

Before editing, save the starting commit with `base=$(git rev-parse HEAD)`. Keep it through review.

Use Node 22, `npm ci`, OpenSSL and PostgreSQL server and client tools. Run as a non-root user. Set `POSTGRES_BIN` if `pg_config --bindir` misses the server binaries. Tests create disposable clusters on private sockets. Use synthetic data only.

## Pre-agreed TDD seams

For unattended tickets, name the applicable seams and proceed with the fastest one that exposes the behavior.

- Send HTTP requests and ordinary form submissions to check responses, permissions and subsequent reads. See `test/health.test.ts` and `test/accounts.test.ts`.
- Exercise discovery, token and UserInfo contracts through the issuer and synthetic partner in `test/oidc.test.ts`. Filter mixed files with `--test-name-pattern` before the file argument.
- Use real PostgreSQL via `test/support/postgres.ts` for constraints, competing writes and rollback. Exercise the Operator CLI for operator-only changes as in `test/operator-recovery.test.ts`.

For each `/tdd` cycle, write one failing assertion, confirm why it fails, implement just enough to pass and rerun. Substitute the compiled test file for your ticket.

```sh
npm run build && node --test dist/test/health.test.js
npm run build && node --test --test-name-pattern='issuer discovery' dist/test/oidc.test.js
```

## Browser checks

Once the behavior works, run Playwright Chromium for browser workflows. Install it with `npx playwright install chromium`. Check ordinary forms with JavaScript disabled and enhanced controls with it enabled, as in `test/location.test.ts`.

## Completion and review

Stage all ticket edits and run `npm run check:ticket -- "$base"`. It checks the entire ticket through the index for an added or updated test when implementation changes, then runs lint, typechecking and `npm test`. The suite rebuilds TypeScript and copies the templates before running all compiled test files.

Map each changed behavior to an independent assertion. A changed fixture or green baseline alone cannot show that a regression would fail.
