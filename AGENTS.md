# login (`login.signwriting.org`)

## Agent skills

### Issue tracker

Read the initial platform spec in `docs/spec.md`. For Orbit, historical claims and SignPuddle integration, consult the [redesign spec](.scratch/redesign/spec.md) and [ticket reviews](.scratch/redesign/issues/). Track future specs and tickets under `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

When triaging tickets, use the five default labels. See `docs/agents/triage-labels.md`.

### Domain docs

Before exploring, consult `GLOSSARY.md`, `docs/adr/`, and `docs/agents/domain.md`.

### Testing

See [testing guidance](docs/agents/testing.md) for pre-agreed test seams, focused runs and ticket verification. If `pg_config` is missing, see [local PostgreSQL setup](README.md#tests).

### Code review

Use [coding standards](CODING_STANDARDS.md) for the Standards axis of `/code-review`.

## Rules

- Keep grilling questions short, concrete, and one decision at a time with a recommended default. Do not re-grill platform decisions already settled in `docs/adr/0001` through `0015`.
- Treat legacy backups as read-only. Never copy real user emails, records, or password hashes from `security.db` into git, `.scratch/`, or test fixtures. Use synthetic test data only.
- Commit on `main`. Never push without explicit approval.
- Keep Markdown limited to `AGENTS.md`, `CODING_STANDARDS.md`, `GLOSSARY.md`, `README.md`, `docs/spec.md`, `docs/adr/`, `docs/agents/`, and `.scratch/` tickets and specs.
