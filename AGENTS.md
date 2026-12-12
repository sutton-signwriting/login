# login (`login.signwriting.org`)

## Agent skills

### Issue tracker

When reading or publishing specs and tickets, use the local Markdown tracker under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

When triaging tickets, use the five default labels. See `docs/agents/triage-labels.md`.

### Domain docs

Before exploring, consult `GLOSSARY.md`, `docs/adr/`, and `docs/agents/domain.md`.

## Rules

- Keep grilling questions short, concrete, and one decision at a time with a recommended default. Do not re-grill platform decisions already settled in `docs/adr/0001` through `0007`.
- `~/Projects` is read-only. Never edit, move, or delete anything there.
- Legacy server backups on `imac-linux` (`/mnt/backup/old-server/legacy/...`) are read-only. Never copy real user emails, records, or password hashes from `security.db` into git, `.scratch/`, or test fixtures. Use synthetic test data only.
- Never edit `~/.codex` or `~/.grok` config. Reading the plugin cache is fine.
- Commit on `main`; never push without explicit approval.
- Keep documentation focused: no stray markdown outside `GLOSSARY.md`, `docs/adr/`, `docs/agents/`, `README.md`, and `.scratch/` tickets/specs.
