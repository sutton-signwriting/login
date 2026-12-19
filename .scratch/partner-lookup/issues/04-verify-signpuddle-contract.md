# 04: Verify the SignPuddle lookup contract

**What to build:** Give partner developers and operators a repeatable synthetic demonstration of finding one person and inspecting their Site Grants, with the evidence needed to evaluate SignPuddle ticket 42.

**Blocked by:** [02: Disambiguate shared display names](02-disambiguate-display-names.md), [03: Inspect applicable Site Grants](03-inspect-site-grants.md)

**Status:** ready-for-agent

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 3–12, 16–21, 24](../spec.md#user-stories)

**Execution profile:** `-p astra` was used for cross-service selection, session binding and authorization during delayed responses.

## Acceptance criteria

- [ ] Extend the synthetic confidential partner to demonstrate the [selection and inspection contract](../spec.md#select-and-inspect) from a real sign-in. Select a person new to the partner from several matching identities. Also inspect a verified known account without a search. Keep live integration disabled.
- [ ] Demonstrate five-minute server-side selection bound to the acting session and Collection. Reject substitution, expiry and wrong issuer. Model the local reference only after explicit selection and a separate review before any permission change. Search and selection alone convey no access.
- [ ] Demonstrate the partner's pre-call and post-call checks for recent authentication, Collection Admin, required Site Admin and unchanged policy and geography. Withhold delayed results after authority loss. No regional role opens a private Collection.
- [ ] Distinguish no match, no applicable grants, expired authorization, forbidden, missing target, invalid input, throttled and unavailable outcomes. Show that known-account fallback remains possible and invalid responses cannot be treated as verified results.
- [ ] Document opt-in registration, exact issuer and site pairing, credential handling, request and response examples, limits, audit, errors, retry and synthetic verification in the README. Describe the paired localized Site privileges link and independent local mode. Record reproducible provider evidence without claiming live support.
- [ ] Leave the SignPuddle repository, ticket 42, real Collection permissions, UI, deployment and live configuration untouched.

## Test requirements

Run the [agreed HTTP/OIDC tests](../spec.md#testing-decisions) with synthetic identities and isolated PostgreSQL. Exercise the documented steps with fresh registrations. Use controlled time for the five-minute boundary, switch actors and Collections, change policy or revoke Admin during a delayed response and simulate an outage. Verify that the browser receives only authorized display data. Check captured output for credential, request body and personal data leaks. Keep actual SignPuddle adapter, review and localized browser verification in ticket 42.

Use synthetic data only. Record the ticket check against the starting commit and the repeatable provider contract results.
