# Glossary

## Accounts and names

**Global Account** — A person's account at `login.signwriting.org`. Its permanent identity preserves history and grants across changes to sign-in details.

_Avoid_: Email identity

**Verified Email** — A unique address the holder has proved they control. It is the primary sign-in identifier and private by default.

_Avoid_: Public email

**Display name** — An optional text name that a Global Account holder can choose to share. Several people may use the same display name.

_Avoid_: Community Handle

**Community Handle** — An optional name such as `@slevinski`, unique across Global Accounts regardless of case.

_Avoid_: Display name, legacy username

**SignWriting Name** — An optional profile name written in SignWriting. Several people may use the same name.

_Avoid_: Unique name

**Legacy Account** — A historical SignPuddle 2.0 account identified by its original username. Several accounts may share a recovery address.

_Avoid_: Legacy Identity

**Legacy Identity** — A proven link between a Global Account and a username from a particular source. A person may link several names. Each name has one owner within its source.

_Avoid_: Legacy Account

**Account Claim** — The one-time process of proving ownership of a Legacy Account and linking it to a signed-in person's Global Account. A shared mailbox alone does not require review under [ADR 0012](docs/adr/0012-shared-legacy-recovery-email.md). Login records the link before SignPuddle restores access.

_Avoid_: Account merge

**Protected Community Handle** — A handle reserved for a Global Account after a qualifying Account Claim. Protection survives changing or clearing the active handle. Historical usernames keep their exact spelling even when they compete for the same case-insensitive handle.

**Assistance review** — An audited decision on a request to link an unclaimed Legacy Account when the requester cannot prove ownership through the usual password or mailbox checks.

**Ownership dispute** — A challenge to an existing Legacy Identity. Referral leaves the current owner in place.

## Grants and sessions

**Site Grant** — A role assigned by Login for a region, a country or the world, covering named sites or all sites. It conveys no automatic access to private collections.

_Avoid_: Site-Scoped Grant

**Collection Grant** — Permission that SignPuddle assigns and enforces for a Global Account in a particular collection.

_Avoid_: Site Grant

**Partner Lookup** — A service that lets Collection administrators find a Global Account through an approved partner and see which Site Grants apply to that person at the Collection's site and location.

**Tiered Grant Caching** — Clients may briefly reuse Site Grants for ordinary reads. Privileged actions require fresh confirmation.

_Avoid_: Session-long permissions

**Back-Channel Logout** — Login directly notifies participating sites to end affected sessions and discard cached grants, even after the browser closes.

_Avoid_: Browser logout

**Operator CLI** — The audited command-line tool reserved for Nexus operators to grant or revoke global admin authority and perform emergency recovery.

_Avoid_: Web admin panel

## Directory, map and languages

**Directory Entry** — A listing for a school, university, business or place of interest using SignWriting. A signed-in person submits it and an admin covering its location approves publication.

_Avoid_: User profile

**Activity Telemetry** — Daily usage totals reported by partner sites by place and metric. The public map combines 30 days of activity with coarse account counts in eligible areas.

_Avoid_: Individual tracking

**Locale Prefix** — The language tag at the start of a page address, such as `/en/` or `/pt-BR/`. A regional locale can fall back to its language and then to English.

_Avoid_: Country code
