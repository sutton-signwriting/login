# SignWriting Login · Orbit redesign

Status: ready-for-agent

## Problem Statement

When I visit Login directly, I want to manage my account. When SignPuddle sends me there, I want to get back to the Entry I was reading. Today I can lose that context during registration or recovery. I can also verify the address I used in SignPuddle 2 without learning that I can reclaim several usernames. Someone else could choose one as a Community Handle before I return.

Even after I prove ownership, I cannot tell which names I control, what happened to my request for help or when I can edit my imported work. An administrator needs to distinguish unclaimed accounts from ownership disputes and see exactly whose access will change before committing a decision.

## Solution

Use Orbit across direct sign-in, account management and sign-in from another site. Open **My account** with personal shortcuts for a direct visit. For SignPuddle, keep the selected Entry in context and return there to finish the original action.

Offer optional SignPuddle 2 linking after email verification and later in **Linked identities**. Give each username its own choice, proof, result and assistance status. Protect eligible handles before selection opens. Send confirmed ownership to SignPuddle so it can restore the appropriate rights. Give authorized administrators separate assistance and dispute queues and a guided review for Site Grants.

## User Stories

1. As a visitor, I want to sign in, create an account or recover access from a recognizable Login screen, so that I know where to start.
2. As a multilingual visitor, I want to change language without losing my task, so that I can understand each decision.
3. As a person using a phone, keyboard or browser without JavaScript, I want a complete path through the forms, so that I can finish on my device.
4. As a new member, I want to register with an email and confirmed password, so that personal details can wait.
5. As a registrant, I want to correct my address, resend a code and retry verification, so that a typo or expired email does not strand me.
6. As a returning contributor, I want to learn about eligible historical matches only after verification, so that strangers cannot discover my accounts.
7. As a new member, I want to skip linking and profile setup independently, so that I can start using my account.
8. As a member who forgot my password, I want a reset link and a way to replace an expired one, so that I can sign in again.
9. As a member who lost both my password and my mailbox, I want a private recovery route, so that an operator can assess my case.
10. As a signed-in member, I want my identity and personal shortcuts together, so that I can find profile, security and linking settings directly.
11. As a member, I want to change my password or verify a replacement email, so that I keep my history, names and grants.
12. As a member, I want to see my active sessions, end another session or stay signed in here, so that I control access on each device.
13. As a signer, I want to review and edit my display name, Community Handle and SignWriting Name independently, so that each represents me accurately.
14. As a member, I want to choose a spoken language and add or remove sign languages by translated name, so that I need not know their codes.
15. As a member, I want to choose a country and matching region or leave either blank, so that location stays optional.
16. As a member, I want to preview sharing choices and save or discard edits, so that I can verify what I am sharing.
17. As a former SignPuddle 2 user, I want my eligible username protected before handle selection opens, so that registration order cannot cost me my name.
18. As a person with several Legacy Accounts, I want to link any subset, decline others or decide later, so that I control each Account Claim.
19. As a person who verified a shared historical mailbox, I want to claim any unclaimed name associated with it, so that I can recover my work without old passwords.
20. As a person who lost that mailbox, I want to prove one exact username with its old password, so that I can link it without review.
21. As a claimant, I want a receipt for each choice and a way to revisit declined matches, so that I know what remains unclaimed.
22. As a member with several protected handles, I want to switch or clear my active handle, so that I can change how I appear without giving up my names.
23. As an author whose username conflicts by case or cannot become a handle, I want to keep its exact spelling and credit, so that my work remains recognizable.
24. As a person with neither historical proof, I want to submit checkable evidence separately for each username, so that an administrator can assess each claim fairly.
25. As a requester, I want to check the list before sending and see what I left out, so that I can correct mistakes and avoid duplicate requests.
26. As a requester, I want to follow each decision and answer requests for more evidence, so that I can continue the same case.
27. As an existing owner, I want my claim to stand throughout a dispute, so that ordinary assistance cannot transfer my account.
28. As a challenger, I want to know where a competing claim belongs, so that I can seek a separate review.
29. As a Login reviewer, I want the evidence, record checks and allowed actions together, so that I can make an informed decision.
30. As a reviewer, I want to confirm convincing ownership, ask for more evidence, leave a case pending or close it without approval, so that the outcome matches the evidence.
31. As a reviewer, I want to see when evidence or ownership changed, so that I never act on an obsolete decision.
32. As a delegated administrator, I want to find the right person by name, Community Handle or Account UUID, so that I can check their applicable Site Grants.
33. As an administrator, I want to select a site, place and role in order, so that I can grant or change only the intended privilege.
34. As an administrator, I want to see overlaps and unaffected access before revocation, so that I can explain what the person will retain.
35. As an administrator, I want to cancel or return to review after signing in again, so that only my explicit confirmation changes access.
36. As an administrator, I want my own grants to be read-only, so that I cannot lock myself out.
37. As a SignPuddle visitor, I want to see the Entry and action during sign-in, so that I can resume in place and confirm the save myself.
38. As a visitor who cancels, I want my reading position and local bookmarks preserved, so that I can keep reading as a visitor.
39. As a newly registered writer, I want to link or skip and return directly to my work, so that account setup does not interrupt the task.
40. As a writer whose return expired, I want to know what was saved and start again in context, so that I can finish safely.
41. As a returning author, I want to edit Entries my historical accounts still owned, so that I can maintain my work even with only View in the Collection.
42. As a contributor, I want the highest historical permission restored in each Collection, so that claim order does not change my access.
43. As a partner operator, I want to reconcile missed claims after an outage, so that a contributor receives the rights they proved without duplicate changes.
44. As a Nexus operator, I want to rehearse a historical load safely, so that I can reconcile missing names without overwriting claims or crossing environments.

## Implementation Decisions

### Orbit and direct access · Wayfinder 01, 02, 11

- Carry variant C through the existing server-rendered Express and Nunjucks pages. Center the SignWriting Login mark and rounded white sign-in card on the violet geometric background. Use Manrope, inset field labels, a password visibility control, a prominent violet primary action, quieter alternatives and a compact language selector. Widen the card for account and review tasks. Preserve grouping, focus order and clear status text as columns stack on smaller screens. Omit prototype switches, demo shortcuts and simulated outcomes.
- For a direct visit, lead signed-out visitors to sign-in with registration and password recovery available. Return a signed-in visitor to **My account**. Retain safe destinations across expired sessions. Use the Shortcuts layout with identity and sign-out alongside grouped tasks, above them on phones. Keep the Account UUID available in account details.
- Group **Profile and languages** and **Sharing preview** under Account settings. Put **Change password**, **Email address** and **Sessions** under Security. Show SignPuddle 2 accounts and pending requests in **Linked identities**. Show only authorized Administration shortcuts and their applicable queue counts. Recheck access at each destination.
- Omit the example forms, activity map, directory, submission links and directory queue from Orbit navigation. Preserve the geographic reference data and current services, including registered review returns, pending a separate relocation decision.
- Keep Locale Prefixes, translated messages, regional fallback through language to English and right-to-left layout. Ordinary links and HTML forms must work without JavaScript. Enhance the same actions with JavaScript. Provide labeled controls, keyboard access, visible focus and announced errors and confirmations.
- Retain server validation, browser-bound protection against cross-site submissions and private, uncached account pages. Preserve the chosen task, safe input and locale on validation errors. Handle invalid, oversized, throttled and temporarily unavailable requests without exposing secrets or claiming success. Keep sign-in failures neutral and never echo passwords or verification codes.

### Registration, credentials and sessions · Wayfinder 09–11

- Replace the registration email link, password re-entry and extra sign-in with a six-digit email code. Ask for email, password and confirmation. Apply Orbit’s 12-character minimum to newly chosen passwords, including reset and change. Keep existing credentials usable and use Argon2id for Global Account passwords. Trim and lowercase email consistently. Enforce one Global Account per canonical Verified Email even under concurrent verification or address change.
- Bind the code to the pending registration, address and purpose. Keep only a protected digest, cap attempts and throttle issuance and verification by address and IP. Accept the latest code once within the existing 20-minute verification window. Offer **Resend code** and **Change email**. Invalidate superseded codes. Allow correction of incomplete, wrong and expired codes. Keep responses neutral for already registered addresses despite the demo’s explicit duplicate warning. Registration cannot grant access to an existing account.
- On successful verification, activate and sign in the new holder once. Only then show a match count and **Continue to linking** or **Skip for now** when eligible names exist. With no matches go directly to optional profile setup. For direct signup offer **Save** or **Skip for now** after linking or skipping, then My account. A partner return takes precedence over profile setup.
- Keep current-account password recovery separate from historical proof. Show the same acknowledgement for known and unknown addresses, with resend, address correction and return to sign-in. A working single-use link accepts a new confirmed password and returns to sign-in. Expired or unusable links offer a fresh request without disclosing the recipient. Use the prototype’s 30 minutes for reset links only, replacing today’s 20 minutes. Keep other proof lifetimes independent. Changing a password while signed in requires the current password.
- Show the active Verified Email and any pending replacement. Require reauthentication and proof of the new mailbox. Allow cancellation, keep the old address active until the atomic switch and notify it afterward. Losing both password and mailbox leads to neutral recovery intake, verified replacement mailbox and audited Operator CLI recovery only. All changes preserve the immutable issuer and subject, Legacy Identities and grants.
- Extend current logout controls to list this and other active Login sessions and end a selected session belonging to the holder. Confirm **Sign out** or **Stay signed in**. Direct logout offers sign-in again. Provider logout respects its registered return or local signed-out screen. Preserve session limits, revocation and Back-Channel Logout for affected sessions and cached grants.

### Profile and protected names · Wayfinder 07, 12, 13

- Open the saved profile before editing. Use one form for the optional display name, Community Handle, SignWriting Name, preferences, location and sharing. Validate and render complete FSW or SWU names. Display names and SignWriting Names can repeat. Refresh regions for the selected country, reject mismatches and preserve the saved location when reference data is unavailable.
- Replace free-text sign languages with repeatable dropdowns. Store valid, distinct language codes, allow adding and removing selections and use the existing preferred UI locale for the spoken-language dropdown. Translate language names in choices, saved values and previews. Keep the OIDC locale independent of optional sharing.
- Preview display name, sign languages and location only when selected, including an empty preview. Keep email private. Previewing does not expand partner claims. Confirm discard or keep editing, and show the updated summary with confirmation after saving.
- Registration can open before handle selection. Until the complete historical reservation set is reconciled, block handle selection on the server and allow other profile changes. Reserve each compatible unclaimed name indefinitely, folding ASCII case. Retain site reservations and current syntax of 3–32 ASCII letters, digits, underscores or hyphens starting with a letter or digit. Show the leading @ only in presentation.
- Distinguish invalid, site-reserved, held and historically reserved handles. Offer linking for a historical reservation. Preserve each exact historical spelling, including incompatible names. Never manufacture a modified reservation. Refer a pre-existing active-handle collision to administrators without automatic reassignment.
- A successful claim protects the matching eligible handle without changing the active one. One Global Account may protect many and use zero or one. Switching to another valid handle or clearing it leaves all protections intact. For distinct historical names differing only by case, the first successful claim wins the folded handle regardless of registration order. Both owners retain their respective Legacy Identities and contributions.

### Account Claims and Linked identities · Wayfinder 03, 05–08, 13

- Keep linking in Login during registration or under **My account → Linked identities**. Require a signed-in Global Account. Match the current Verified Email or send a single-use recovery link to the historical mailbox saved for an exact username. Bind proof to the claimant, mailbox and purpose. Resume safely after sign-in. Verifying a historical mailbox leaves the sign-in address unchanged.
- **Wayfinder 05 supersedes the shared-mailbox review rule in ADR 0012.** A verified historical mailbox suffices for any or all associated unclaimed usernames, including when different people shared it. Remove the shared-address veto from both issuance and redemption. Sharing alone never creates a review. Keep one owner per source and exact username and allow multiple Legacy Identities per Global Account.
- For one match offer to link the named account or choose **Not mine**. For several, start with no selections. Offer **Mine**, **Not mine** or leave undecided per row. Summarize the chosen actions before submission. Skipping or canceling creates no links. Remember declines for this holder and allow reconsideration. Show actual linked, declined, outstanding and conflicting names, protected handles and any reason a handle is unavailable.
- Alternatively, throttle verification of the exact username and old password by IP, claimant and username. Successful proof alone qualifies that username even with a missing, different or shared mailbox. Show the destination Global Account and require confirmation to link or cancel. Bind the short-lived proof to that holder and name. A failed attempt offers retry or help without creating an assistance request. Keep unverified lookups generic and rate limited. Never expose a historical mailbox, another holder’s details or a list of unrelated names to a claimant.
- Use the same ownership transition for every proof and reviewer approval. Recheck the claimant, proof or decision, current mailbox association where relevant and ownership under lock. In one PostgreSQL transaction on one connection, record the exact Legacy Identity, clear the legacy MD5 verifier immediately, settle related requests and proofs, secure any eligible handle and record the handoff for delivery. Serialize competing claims and profile writes for the same folded handle. On failure roll back together. No retry may transfer a name, recreate proof or award a second handle. Report each committed result accurately if a selection became stale.

### Assistance and disputes · Wayfinder 06, 14, 15

- When neither proof is available, offer **Request manual assistance**. Let a signed-in person select or enter one or more unclaimed usernames. Collect a checkable source and an explanation of at least 20 characters for each. Warn against including passwords or codes. Allow back, edit, change selection and cancel. Review all evidence by username before submitting. Confirm which requests were sent and which names were left out.
- Show **Pending review** per submitted name. Prevent a second open request for the same claimant and username, including concurrent submissions. Pending cases confer no ownership and leave reservations in place. Allow a requester to see a question and supply additional evidence on the same case. Show the resulting decision in Linked identities. A valid automatic proof can still settle an unclaimed name.
- Extend the existing audited queue into **Assistance reviews** and **Ownership disputes**. Require current global admin authority covering Login and recent authentication. A requester cannot decide their own case. Show cases needing review, waiting for evidence and reviewed or referred cases, including empty states. Use the approved side-by-side layout with requester, ownership, evidence, replies, prior assessment and record checks beside allowed actions. Stack actions after evidence on phones.
- With convincing evidence, confirm **Approve and link** for an unclaimed account. Explain name protection and SignPuddle effects. Otherwise leave pending, request specific additional evidence or close as **Not approved**. Each preserves the unclaimed name and reservation. Show the proposed effect before committing, allow cancellation and show a receipt and requester update afterward. Keep private assessments separate from requester messages.
- If already owned, retain the existing claim and direct a challenger to the separate dispute process. Reviewers may leave a dispute open, request evidence or confirm referral with the evidence. Ordinary assistance cannot transfer ownership. If evidence, case revision or ownership changes before confirmation, stop and require a fresh review. If authority lapses, deny access without revealing the case. Audit actor, case, assessment, outcome and time alongside each committed decision. Keep evidence restricted to its authorized audience.

### Guided Site privileges · Wayfinder 16

- From **Administration → Site privileges**, extend UUID lookup to display name and Community Handle. Disambiguate matches with the Account UUID. Provide no-match and no-grants states. Limit results, current grants, selectable scopes and previews to the administrator’s authority. Keep personal contact details private. Make self-targeted grants read-only and enforce that restriction on every write.
- Use Guided B. Choose an existing grant or add one. Select one registered site or **All sites** when authorized, then a whole country or one of its regions. All sites includes future sites in this environment. Choose View, Add, Edit, Manage or Admin. Revocation goes straight from the existing grant to review.
- Review the person, affected sites and places, roles before and after, unaffected grants and access preserved by overlaps. For example, revoking Add for all sites in Canada leaves a separate SignPuddle Add grant for Quebec intact. Reject invalid combinations, unchanged edits and exact duplicates. Cancel without writing or confirm and show the refreshed assignments.
- Require current coverage of both original and proposed grants. Recheck the registered sites, geography, target, reviewed version, authority and live session immediately before the transaction writes, including after lock waits. A stale or forbidden confirmation saves nothing. For privileged reviews and grants use the provider’s 15-minute recent-authentication check. Return the same administrator to a fresh review after reauthentication and require confirmation again.
- Global administration and emergency recovery stay with the Operator CLI. Keep site-filtered UserInfo and Tiered Grant Caching. Ordinary reads may reuse grants for 30–60 seconds. Partners must recheck fresh authority before privileged writes and defer if unavailable. Site Grants neither change Collection Grants nor open private Collections.

### SignPuddle return and ownership delivery · Wayfinder 03, 08, 19, 22

- Use variant C **In place**. Show Login over the selected Entry with the site and intended action visible. Preserve the same journey through an ordinary browser redirect when the overlay cannot be used. Keep credentials on the Login origin. Retain registered OIDC authorization-code exchanges with PKCE, request binding, existing-session handling, consent, explicit cancellation and recent authentication. Show what identity, locale and renewal access the partner requests. Keep remembered sessions opt-in on eligible private devices.
- Bind the return to the initiating partner interaction. SignPuddle holds the Entry, search, filters, layout, reading position, local bookmarks and unsaved work. Login carries only the context needed to present and safely resume the task. Preserve the return through recovery and first registration, including code verification and optional linking. Skip profile setup on this path. Reject mismatched sessions and untrusted destinations. A different account must never receive another writer’s draft.
- Success returns to the same Entry. **Sign in to save** requires a separate **Save to account** there. Cancel returns as a visitor with local bookmarks intact. Neither outcome saves automatically. If authentication succeeded but the pending action expired, stay signed in on that Entry, explain nothing was saved and offer **Start again**. An invalid or expired authorization interaction cannot itself establish a session.
- Login currently records links locally and sends no live ownership proof. Provide the paired SignPuddle service with an authenticated, replay-safe assertion for each committed claim, including issuer, stable subject, source, exact username, intended audience, freshness and a stable claim reference. Exclude email, credentials and assistance evidence. Support retry after outages, reconciliation of existing links and acknowledgement without repeating the effect. Distinguish a saved link from pending restoration. No claim creates a Site Grant.
- SignPuddle owns the receiving behavior. Transfer only Entries still owned by the claimed names, once per Entry. Preserve historical attribution and any intervening reassignment. Owners may edit their own Entries with only View in the Collection, subject to required site privileges. This gives no general edit right over others’ work.
- On each distinct new claim SignPuddle restores the highest historical Collection Grant across claimed names per Collection, including Manage and Admin, in either order. A later qualifying claim restores access even after revocation. A duplicate delivery of an old claim cannot undo a subsequent revocation. SignPuddle managers and administrators handle individual or bulk Entry reassignment independently. Use ordinary Entry controls with no linking action, prompt or banner. Wayfinder 22 rejected the imported-Entry variants.

### Loading and isolation · Wayfinder 04, 07

- The existing staging seed creates synthetic Global Accounts. Provide a separate operator-controlled direct load for Legacy Accounts with restricted access, validation before publication, reconciliation totals, rollback and safe reruns. Keep import privileges away from the web role. For source `sp20`, preserve exact usernames, optional recovery addresses and optional legacy verifiers, including shared mailboxes and names with neither proof. Isolate these inputs from Global Account credentials. Never overwrite ownership, reinstate cleared verifiers or release protected handles on a rerun.
- Rehearse first with synthetic inputs on login-test.signwriting.org paired with test.signpuddle.org and future test sites. Keep staging gated and isolated by issuer, database, roles, cookies, keys, mail and client registrations. Production at login.signwriting.org requires a separate private load. Never promote staging accounts, claims or grants. Leave backups read-only. Keep real records, addresses, passwords and verifiers out of repositories, planning material, logs, fixtures, prototypes and staging.

## Testing Decisions

Use the fastest existing public interface that exposes each outcome. Start with HTTP requests, ordinary form submissions and subsequent reads against disposable real PostgreSQL. Reuse captured mail, a controllable clock and invented identities. Assert what the person, partner or operator can observe. After denial or failure, check what stayed private and unchanged. Avoid assertions about template structure, helper calls or prototype internals.

| Seam and prior art | Evidence of success |
| --- | --- |
| Account, recovery and localized form tests | Exercise code entry, correction, resend, stale and replayed codes, address changes, competing registrations, neutral responses and throttles. Check reset expiry separately, pending email cancellation, password change, session ownership and unchanged identity. Follow both direct onboarding branches. |
| Profile and location form tests | Save, skip, discard and preview. Check translated language choices and stored preferences after switching locale, FSW and SWU rendering, unavailable regions and privacy. Block handle selection before reservation readiness. Race ordinary edits against claims and verify protection survives switching and clearing. |
| Legacy claim and recovery tests | Replace the shared-email review expectation with single, partial and full claims after verification. Exercise declines and later return, a different verified mailbox, name-specific password proof, canceled confirmation, failed proof and already-owned names. Race two owners and case variants. Check one exact owner, one folded handle winner, verifier erasure and rollback with no delivery on failure. |
| Existing issuer and administrator workflows | Submit several requests, verify omissions and duplicate prevention, follow evidence replies, approval, denial, pending and referral. Test stale evidence, a claim during review, self-review and revoked authority. Check requester status, audit and absence of unauthorized changes. Exercise scoped search, add, change, revoke, overlap, duplicates, self-lockout, tampering, reauthentication and fresh UserInfo. |
| OIDC issuer and synthetic confidential partner | Resume, cancel and expire the selected task, including first signup, optional linking, existing sessions, recovery and account switching. Check explicit save, private drafts, logout and cache invalidation. Extend the synthetic partner to receive claim assertions. Check correct recipient and exact names, wrong issuer or audience, stale or altered proof, retries and duplicate delivery. Verify actual Entry and Collection effects in SignPuddle’s own suite. |
| Operator command and staging seed checks | Rehearse synthetic loads with incomplete, invalid, shared, missing-proof and case-conflicting inputs. Verify refusal of the wrong environment, reconciliation, rollback and repeat loads after a claim. Retain operator-only recovery and global administration tests. |
| Playwright Chromium following the location and OIDC browser tests | Exercise ordinary forms with JavaScript off and enhancements with it on. Compare Orbit with the approved phone, tablet and desktop views at 390 × 844, 768 × 1024 and 1440 × 900. Check focus, errors, long names, regional fallback, Arabic direction, stacked review actions and preserved return context. |

The proposed additions are a claim receiver on the existing synthetic partner and a command-level rehearsal for the historical loader. Keep real data and live partner accounts out of every test. A simulated receiver verifies Login’s contract only.

## Out of Scope

- SignPuddle implementation of Entry ownership, Collection permissions, reassignment, editing, bookmarks and draft storage. The cross-site outcomes above define the integration contract.
- Final dispute adjudication, transfer of an existing Legacy Identity through assistance, account merging, handle sign-in and public profiles.
- Redesigning or relocating the directory or activity map, deleting existing services, building other sites, running imports and deploying the redesign.

## Further Notes

### Review references

Login baseline `fc2f637` and Wayfinder map `77355df`. The resolved Wayfinder answers govern policy and the approved Orbit revisions govern presentation. The later decisions on shared mailboxes, proof and Entry linking take precedence over earlier exploration.

| Wayfinder | Prototype revision and selection |
| --- | --- |
| 01, 09, 10 | Sign-in C · Orbit `13509bc`, registration `3b7ef5f`, recovery `c9e82d2` |
| 11, 12, 13 | Shortcuts `b5f76e8`, profile with language dropdowns `4929efa`, linking `3007c25` |
| 14, 15, 16 | Assistance request `9badd25`, side-by-side review `90c3b33`, Guided B `c838a39` |
| 19, 22 | In place C `7397214`. Exclude the Entry linking experiment `8779aba`. |

### Decisions for Steve

- **Staging.** The map requests a direct historical load on test first. The proposed rehearsal uses invented records under ADR 0002. Any use of real historical data there would require a separate policy change addressing isolation, outbound mail and removal.
- **Coverage.** Use existing behavior in Orbit for the direct landing and expiry path, email replacement, lost-mailbox recovery and logout. Wayfinder 02 identified gaps in end-to-end prototype review. Shortcuts previews parts of these flows. Confirm whether any need a separate visual review. Treat the directory as an extra omitted from navigation while its destination remains undecided.
- **Disputes.** The approved flow ends at referral. Identify who receives referrals and how challengers start a dispute. Until then, preserve the current owner and record a pending referral without promising an external transfer.
- **Production interpretation.** Adopt the prototype’s new-password minimum and reset lifetime while keeping registration and failed proof responses neutral under ADR 0007. Preserve the current verified-email and Operator CLI safeguards. Record the shared-mailbox change to ADR 0012 when implementing the already settled Wayfinder 05 decision.

The two services still need to agree on transport and acknowledgement for ownership delivery and how to present the in-place interaction across origins. The synthetic partner should exercise these contracts without granting SignPuddle access to Login credentials or either service access to the other’s database.
