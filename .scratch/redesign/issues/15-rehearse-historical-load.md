# 15: Rehearse a safe historical account load

**What to build:** Give operators a restricted, repeatable way to validate and rehearse direct Legacy Account loading independently of the Global Account seed.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 17, 44](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 04 · Historical loading research

## Acceptance criteria

- [ ] Accept exact SignPuddle 2 source names, optional recovery addresses and optional verifiers. Preserve shared mailbox groups and names with neither proof. Keep historical proof separate from Global Account credentials.
- [ ] Validate source completeness, duplicates and environment before publication. Report reconciliation totals and conflicts without disclosing records. Keep import authority away from the web role.
- [ ] Open handle selection only after complete reconciliation. Support rollback and safe reruns without overwriting ownership, restoring cleared verifiers or releasing protected names.
- [ ] Keep staging synthetic and isolated. Pair the test issuer only with test sites. Production requires a separate private load. Do not run a live import, access backups or promote staging data.

## Test requirements

Exercise the operator command against disposable PostgreSQL with invented inputs. Check wrong-environment refusal, incomplete and invalid batches, an interrupted run, reconciliation and a repeat load after a claim.

Use synthetic data only.
