# 19: Accept corrected daily Activity Telemetry

**What to build:** Let a partner send, resend or correct one day's Activity Telemetry so the map uses the current count once.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Implementation:** `f067a59`, `788b320`

**Recommended model tier:** default sol

**User stories:** [Spec story 24](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Accept partner aggregates through an HTTP ingest endpoint authenticated with a service token bound to the reporting site. Validate the authenticated site, reporting date, country or subdivision, metric and a nonnegative integer count.
- [x] Interpret `YYYY-MM-DD` as a UTC reporting day, from midnight inclusive to the next midnight exclusive. Document that each event belongs to exactly one additive metric for the reporting partner.
- [x] Upsert in Login's PostgreSQL database by date, geographic code, site and metric. Resending the same key replaces the count, including a correction to zero. Invalid or cross-site submissions leave stored aggregates intact.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Exercise HTTP ingest against isolated PostgreSQL. Verify duplicates and corrections, including zero, affect only the matching key. Check invalid date, region, metric and count, and missing, invalid or wrong-site credentials. Include dates on both sides of a UTC midnight.

## Verification

- HTTP tests used a restricted web role in isolated PostgreSQL. They covered duplicate submissions, corrections including zero, preservation of adjacent UTC days and other keys, invalid reports, and missing, invalid or wrong-site credentials.
- Integral JSON numbers were stored exactly, including exponent notation and integers beyond JavaScript’s safe range. Fractional values that JavaScript rounds to an integer were rejected.
- Typechecking and all 89 tests passed after the review fixes.

## Review

### Standards

Activity Telemetry and OIDC share the private JSON file reader for the regular-file and mode-600 checks. The ingest route keeps its single atomic database write alongside request handling.

### Spec

PostgreSQL validates the original JSON number and stores the exact count. The README records the HTTPS endpoint, partner registration and UTC reporting contract.
