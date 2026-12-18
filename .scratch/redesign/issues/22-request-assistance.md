# 22: Request assistance for unclaimed usernames

**What to build:** Let a person with neither historical proof ask for help with one or several unclaimed usernames and track each request.

**Blocked by:** [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `38e4d45`, `ada23da`, `3728576`

**User stories:** [Spec stories 24, 25, 26](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 14 · Request assistance · 9badd25

## Acceptance criteria

- [x] Offer Request manual assistance from Linked identities. Select or enter names and collect a checkable source plus an explanation of at least 20 characters for each. Warn against passwords and verification codes.
- [x] Support back, edit, selection changes, review and cancel. Show what will be submitted, then confirm submitted names separately from names left out.
- [x] Show Pending review for each submitted username and reflect pending work in Shortcuts. Prevent duplicate open requests for the same holder and name, including simultaneous submissions.
- [x] Leave ownership and reservations unchanged. Keep automatic proof available and exclude already-owned names from assistance. Keep private evidence out of unrelated accounts.

## Test requirements

Use form submissions to edit a multi-name request and cancel another. Race duplicate submissions, check the receipt against subsequent reads and verify that no Legacy Identity was created.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 7bbbb58124aed5c94e567e8c92cdef3c0477e956` exited 0. Lint and typechecking passed. All 213 tests passed with no failures, skips or cancellations.

Synthetic HTTP and PostgreSQL tests covered multi-name edits, cancellation, two simultaneous submissions from separate sessions, exact spellings, omissions, throttling, private evidence, and pending counts. They checked that assistance creates no Legacy Identity and that automatic proof remains available. Chromium exercised Brazilian Portuguese forms without JavaScript and live counts with JavaScript. Arabic checks covered editing and cancellation with a long username at phone, tablet and desktop widths.

## Review

### Standards

Validation retains long lists for correction and normalizes multiline evidence before measuring it. The browser and server share exact-name selection. Tests cover another holder’s mailbox proof and throttled submissions. Typed names receive the same evidence form regardless of eligibility. Re-review found no outstanding findings.

### Spec

The upgrade treats earlier open requests for unclaimed names as assistance because the old queue did not record the intake path. Cases for already-owned names stay separate. The form accepts up to ten names per submission. The server checks eligibility under lock at submission and lists omissions without revealing why. Re-review found no outstanding findings.
