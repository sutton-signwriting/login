#!/usr/bin/env bash
set -euo pipefail

if (( $# != 1 )); then
  echo 'Usage: npm run check:ticket -- <commit-before-ticket>' >&2
  exit 2
fi
base=$(git rev-parse --verify --end-of-options "$1^{commit}")
git merge-base --is-ancestor "$base" HEAD || {
  echo 'Choose the commit on this branch from before the ticket started.' >&2
  exit 1
}

# The suite reads the working tree, while the coverage check reads the index.
implementation=(src db ops vendor)
unstaged=$(git ls-files --modified --others --exclude-standard -- "${implementation[@]}" test scripts package*.json tsconfig.json)
if [[ -n "$unstaged" ]]; then
  echo 'Stage ticket edits and isolate unrelated changes before checking the ticket.' >&2
  echo "$unstaged" >&2
  exit 1
fi
if git diff --cached --quiet "$base" --; then
  echo 'Empty ticket diff. Check the starting commit and staged files.' >&2
  exit 1
fi

# Compare the entire ticket, including earlier commits and staged review fixes.
changed=$(git diff --cached --name-only "$base" -- "${implementation[@]}")
if [[ -n "$changed" ]]; then
  tests=$(git diff --cached --name-only --diff-filter=AM "$base" -- ':(glob)test/*.test.ts')
  if [[ -z "$tests" ]]; then
    echo 'Implementation changed without an added or updated test/*.test.ts since the ticket started.' >&2
    echo 'Stage the regression tests and rerun with the same starting commit.' >&2
    exit 1
  fi
fi

npm run lint
npm run typecheck
npm test
