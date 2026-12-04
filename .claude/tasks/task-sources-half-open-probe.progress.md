# task-sources-half-open-probe — progress

current_milestone: 3/3 (done; review follow-ups applied)

blast_radius:

- `DueRow` (due-policy.ts): gained required `lastAttemptAt`, `lastErrorCode`. No production caller of
  `isDue`; callers are `due-policy.spec.ts` (fixture `dueRow` updated) and
  `due-sources.query.integration.spec.ts` (passes full `job_sources` rows, which carry both columns).
- `dueSourcesPredicate` call sites (job-run-ledger.ts): `manualDueTerm` (MANUAL, unchanged strict
  cap), the two `claimDue` scheduled paths (probe applies), the sweep predicate (probe applies), the
  detail-pass predicate (probe applies; the ON_DEMAND type set is empty today, so inert).
- `claimSource` `t_cap` (manual) untouched.
- `account()` SUCCESS write: appends `PROBE_RECOVERED` only when the pre-update counter >= cap.
- `AUTH_PAUSE_CODE` now references `PROBE_EXCLUDED_ERROR_CODE` (same value `ACCESS_POLICY`).
- Health: `atFailureCap` is `>= MAX_CONSECUTIVE_FAILURES`, so a counter of 4+ stays `CAPPED`; a
  source staying in a state writes no health event, so a failed probe does not re-alert.

review_round_1 (R1-R3): `account()` NEUTRAL/COST_STOP write and `writeRefusal` gained the capped-row
`probeSpent` cooldown (72 h) and the capped-row code keep; callers: the one `writeRefusal` site
inside `claimDue` (scheduled and sweep claims). Specs: accounting integration +4 (spent probe x2, refused
probe, ACCESS_POLICY pin). Rerun on `crm_qa_hop`: ownership/scheduling/admin/health integration 20
files 320 passed; 10 neighbour integration files 170 passed; job-sourcing unit 316 files 12955 passed.

non_regression: api unit suite 26095 passed; scratch DB `crm_qa_hop` integration specs:
ownership/admin/scheduling/health 20 files 316 passed, plus 24 other files touching claims/the
counter 422 passed.
