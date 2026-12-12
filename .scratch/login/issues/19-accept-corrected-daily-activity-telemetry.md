# 19: Accept corrected daily Activity Telemetry

**What to build:** Let a partner send, resend or correct one day's Activity Telemetry so the map uses the current count once.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md)

**Status:** ready-for-agent

**Recommended model tier:** default sol

**User stories:** [Spec story 24](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Accept partner aggregates through an HTTP ingest endpoint authenticated with a service token bound to the reporting site. Validate the authenticated site, reporting date, country or subdivision, metric and a nonnegative integer count.
- [ ] Interpret `YYYY-MM-DD` as a UTC reporting day, from midnight inclusive to the next midnight exclusive. Document that each event belongs to exactly one additive metric for the reporting partner.
- [ ] Upsert in Login's PostgreSQL database by date, geographic code, site and metric. Resending the same key replaces the count, including a correction to zero. Invalid or cross-site submissions leave stored aggregates intact.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Exercise HTTP ingest against isolated PostgreSQL. Verify duplicates and corrections, including zero, affect only the matching key. Check invalid date, region, metric and count, and missing, invalid or wrong-site credentials. Include dates on both sides of a UTC midnight.
