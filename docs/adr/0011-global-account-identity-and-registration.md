# ADR 0011 — Global Account identity and registration

Accepted · Q4 · 2026-12-12

A required, unique, immutable Account UUID supplies the OIDC `sub`. Clients key users by `(iss, sub)`. Changing any sign-in identifier or profile field preserves the person's history, linked identities and grants.

| Field or relation | Decision |
| --- | --- |
| Verified Email | Required, unique, private by default and the primary v1 sign-in identifier. Support a secure change of address, including when the old mailbox is unavailable. Keep the account identifier independent of credentials to accommodate future institution-managed accounts and non-email authentication. |
| Community Handle (`username`) | Nullable and globally unique without regard to case. Reserve it for possible public profiles, mentions, attribution and future handle sign-in. |
| `display_name` | Optional, non-unique text, optionally public. |
| SignWriting Name (`signwriting_name`) | First-class, optional, non-unique FSW/SWU rendered with `sgnw-components`. Leave room for multiple written sign names per sign language community later. |
| `preferred_locale` | Defaulted, non-unique and private on the profile. Convey it to the client as the OIDC `locale` claim. |
| `preferred_sign_languages` | Optional, non-unique and optionally public. |
| `country`, `region` | Optional, non-unique and optionally public. Use ISO 3166-1 alpha-2 and ISO 3166-2 respectively. |
| `legacy_identities` | Separate table of ownership-proven links. One Global Account can have many. Each `(source, legacy_username)` pair (for example, source `sp20`) is unique. |

Signup asks for email, password and confirmation, then verifies the email. After verification, offer an optional profile form for display name, Community Handle, SignWriting Name, country, region, preferred UI language and preferred sign languages, with **Save** and **Skip for now**. Offer **Connect your existing SignPuddle account** as a separate workflow.
