# ADR 0005: Public Directory Verification and Live Regional Activity Map

- **Status:** Accepted (carried from `~/Office/platform-plan/.scratch/platform/map.md`, `09e55f5`)

## Decision

- **Directory:** Logged-in global users can submit schools, universities, businesses, and places of interest using SignWriting. Submissions remain unpublished until verified by any admin holding a grant covering that location's region, country, or global scope.
- **Geo reference & map:** Reuse the verified standards from the `~/Projects/office` (`:7041`) prototype: Debian `iso-codes` (`ISO 3166-1` alpha-2 countries + `ISO 3166-2` subdivisions `/^[A-Z]{2}-[A-Z0-9]{1,3}$/`) and Natural Earth 110m admin-0 equirectangular SVG map geometry (`viewBox="0 0 720 360"`), keeping full upstream attribution (`iso-codes` LGPL-2.1-or-later, CLDR Unicode License v3, Natural Earth Public Domain).
- **Cross-site map telemetry:** Partner sites (starting with `signpuddle.org`) push idempotent daily aggregate counts (`date`, `country`/`region` code, `site`, `metric`) to a `login` ingest API using a service token. Repeated reports for the same key upsert cleanly; `login` merges activity counts with registered-user counts for hot/cold map shading.
