# 04: Verify the SignPuddle lookup contract

**What to build:** Give partner developers and operators a repeatable synthetic demonstration of finding one person and inspecting their Site Grants, with the evidence needed to evaluate SignPuddle ticket 42.

**Blocked by:** [02: Disambiguate shared display names](02-disambiguate-display-names.md), [03: Inspect applicable Site Grants](03-inspect-site-grants.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 3–12, 16–21, 24](../spec.md#user-stories)

**Execution profile:** `-p astra` was used for cross-service selection, session binding and authorization during delayed responses.

## Acceptance criteria

- [x] Extend the synthetic confidential partner to demonstrate the [selection and inspection contract](../spec.md#select-and-inspect) from a real sign-in. Select a person new to the partner from several matching identities. Also inspect a verified known account without a search. Keep live integration disabled.
- [x] Demonstrate five-minute server-side selection bound to the acting session and Collection. Reject substitution, expiry and wrong issuer. Model the local reference only after explicit selection and a separate review before any permission change. Search and selection alone convey no access.
- [x] Demonstrate the partner's pre-call and post-call checks for recent authentication, Collection Admin, required Site Admin and unchanged policy and geography. Withhold delayed results after authority loss. No regional role opens a private Collection.
- [x] Distinguish no match, no applicable grants, expired authorization, forbidden, missing target, invalid input, throttled and unavailable outcomes. Show that known-account fallback remains possible and invalid responses cannot be treated as verified results.
- [x] Document opt-in registration, exact issuer and site pairing, credential handling, request and response examples, limits, audit, errors, retry and synthetic verification in the README. Describe the paired localized Site privileges link and independent local mode. Record reproducible provider evidence without claiming live support.
- [x] Leave the SignPuddle repository, ticket 42, real Collection permissions, UI, deployment and live configuration untouched.

## Test requirements

Run the [agreed HTTP/OIDC tests](../spec.md#testing-decisions) with synthetic identities and isolated PostgreSQL. Exercise the documented steps with fresh registrations. Use controlled time for the five-minute boundary, switch actors and Collections, change policy or revoke Admin during a delayed response and simulate an outage. Verify that the browser receives only authorized display data. Check captured output for credential, request body and personal data leaks. Keep actual SignPuddle adapter, review and localized browser verification in ticket 42.

Use synthetic data only. Record the ticket check against the starting commit and the repeatable provider contract results.

## Verification

`npm run check:ticket -- d99c02dc041cbe934ccec622e619d69e2b6a1ddf` exited 0 on `401d24e`. Lint and typechecking passed. All 304 tests passed with no failures, skips or cancellations.

On `401d24e`, the [README contract check](../../../README.md#repeat-the-synthetic-contract-check) passed all 9 handoff tests. The broader `node --test --test-name-pattern='Partner Lookup' dist/test/oidc.test.js` run passed all 41 tests, including those 9 with fresh registrations. Both exited 0 without failures, skips or cancellations.

Chromium signed in through the real loopback issuer and confidential partner with isolated PostgreSQL databases. The partner selected the second of two shared names, inspected a Quebec Site Grant and kept the private Collection closed. A known unshared account needed no search. Review remained available with lookup disabled and during a quota storage outage. The browser-facing responses contained only the allowed fields. The issuer output, partner console and captured test output showed no credential, provider request body or personal data leaks.

A choice worked at 299,999 ms. An untouched choice failed at 300,000 ms. A second session for the same person, a different administrator, another Collection and substituted identities could not use the original choice. Tests held real HTTPS responses while changing policy or geography, removing Admin, crossing the 900-second authentication limit or signing out.

This verifies Login's provider contract for SignPuddle ticket 42. Live lookup stays disabled. SignPuddle's adapter, actual Collection Grant review and localized browser checks remain with that ticket.

## Review

### Standards

Shared the existing display-name eligibility rule and the partner's account key. Isolated expiry from rejected selections, checked insufficient roles and unrelated geography, captured partner console output and clarified the controlled clock and selection setup. Re-review through `401d24e` found zero outstanding findings.

### Spec

The partner now rechecks authorization even on delayed errors, including a missing target. It verifies matches against the query and rejects conflicting Community Handles across subjects while preserving shared names and valid handle mentions. Re-review through `401d24e` found zero outstanding findings.
