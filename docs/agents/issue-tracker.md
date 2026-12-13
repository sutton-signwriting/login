# Issue tracker: Local Markdown

The initial platform specification lives at [docs/spec.md](../spec.md). Track tickets and future features in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- Write each future feature spec at `.scratch/<feature-slug>/spec.md`. Describe behavior and acceptance criteria without implementation file paths.
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Record one `Status:` near the top of each ticket, for example `**Status:** open`. Use `open` for outstanding work, `done` for completed implementation, `resolved` for answered questions or a [triage label](triage-labels.md) (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`).
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`). Use the same status vocabulary as implementation tickets.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every listed ticket is `done` or `resolved`.
- **Frontier**: scan `.scratch/<effort>/issues/` for files that are open, unblocked, and unclaimed; first by number wins.
- **Claim**: add `Claimed by: <agent>` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, remove the claim, set `Status: resolved`, then add a context pointer (gist + link) under the `## Decisions so far` heading in `map.md`.
