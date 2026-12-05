# task-sources-half-open-probe

## Agent: coder
## Status: ready
## Blockers: none
## Priority: medium
## Model: routed T3 (jev floor) — claude-opus-5-5 high; security-reviewer mandatory per routing
## Depends on: nothing (independent of task-sources-health-false-positives)
## Branch: feat/sources-half-open-probe

## Context

Owner decision 2026-12-04: add self-recovery as a safety net. Today
`isDue` (`apps/api/src/job-sourcing/scheduling/due-policy.ts`) refuses a source with
`FAILURE_CAP` once `consecutive_failures >= MAX_CONSECUTIVE_FAILURES` (3), and it stays parked
until an ADMIN uses "reset failures" (`POST /job-sourcing/admin/sources/:id/reset-failures`).
A site that comes back is never asked again. Prod has no capped source today, so this is
prevention, not a fix.

## Concrete changes

1. A half-open probe (circuit-breaker pattern): a source at the cap becomes due for exactly one
   automatic run after a probe delay counted from its last attempt — **24 h** after reaching the
   cap, then **72 h** between later probes (cap the delay at 72 h).
2. A probe that succeeds clears the failure state exactly as an ADMIN reset does (counter, cooldown)
   but is recorded as a system action, not an ADMIN one; a probe that fails keeps the source capped
   and schedules the next probe.
3. Never probe a source whose last error is `ACCESS_POLICY` or that is `BLOCKED` (401/403/451, bot
   challenge). NO_EVASION stays binding: a probe is one ordinary request under the same host
   policy, robots check, budgets and jitter as any run; no extra retries inside a probe.
4. Disabled, non-ACTIVE, cost-blocked or host-paused sources are not probed (the existing `isDue`
   order of refusals holds).
5. Health state: a capped source stays `CAPPED` until a probe succeeds; no new alert kind. Update
   `docs/runbooks/vacancy-sourcing.md` (the recovery paragraph that says the ADMIN reset is the only
   recovery) in the same PR.
6. Coder chooses where the probe time lives (a derived check from `last_attempt_at` is preferred
   over a new column; if a column is needed, the migration follows the project's staged-DDL path
   and the PR says so).

## Acceptance criteria

1. `isDue` unit specs: capped + last attempt < 24 h → `FAILURE_CAP`; capped + ≥ 24 h → due (probe);
   capped with `ACCESS_POLICY` → never due; after a failed probe the next is due only ≥ 72 h later.
2. A successful probe zeroes `consecutive_failures` and clears the cooldown; a failed one does not
   reset the counter (integration spec on a scratch DB, never `crm_db`).
3. Disabled / not ACTIVE / host-paused / cost-blocked sources are never probed (specs).
4. The ADMIN reset endpoint behaves as before (existing specs pass).
5. Runbook updated; `pnpm --filter @crm/api typecheck` and the api unit suite pass with a non-zero
   case count.

## Out of scope

Detector false positives (task-sources-health-false-positives). Fallback parsers / LLM field
mapping: deferred (owner 2026-12-04).

## Assumptions

- A1: the probe time is derived, no column: `last_attempt_at` is the clock and the counter picks the
  delay (`== cap` → 24 h first probe; `> cap` → a probe already failed → 72 h). No migration.
- A1: a probe is automatic only — SCHEDULED (and the sweep variant). A MANUAL claim keeps the strict
  `FAILURE_CAP`, so an HR/ADMIN "run now" cannot bypass the cap; ADMIN reset stays the manual exit.
- A1: a capped source with a NULL `last_attempt_at` is never probed (fails closed).
- A1: "BLOCKED (401/403/451, bot challenge)" is the `ACCESS_POLICY` error code (every refusal ends
  there); the BLOCKED health state (admin state / readiness) is already refused earlier in `isDue`.
- A1: the system record is a `PROBE_RECOVERED` entry, actor `system`, in `admin_state_history`,
  appended in the same locked-row SQL update as the success accounting (no new check-then-write).
- A1: cooldown still applies to a probe. The failure backoff max is 24 h, so after a FAILED probe it
  never delays the next one with default options; after a spent probe (R1, R2 below) the cooldown is
  the 72 h hold.
- A1 (R1): a probe that ends without a verdict (NEUTRAL: cancel, page-cap PARTIAL; COST_STOP) leaves
  the counter at the cap and sets `cooldown_until = GREATEST(cooldown_until, last_attempt_at + 72 h)`
  in the same accounting UPDATE. No column, no counter bump (NEUTRAL never counts, and the
  `PROBE_RECOVERED.failures` value stays honest). The cooldown, not `next_attempt_at`, because the
  08:00 sweep drops the cadence term but keeps the cooldown term.
- A1 (R2): a claim refusal of a capped row keeps `last_error_code` (any capped code, so an
  `ACCESS_POLICY` one too), and a RECHECK-kind refusal sets `cooldown_until = GREATEST(cooldown_until,
  now + 72 h)`. A host-timed (`UNTIL`) refusal is transient and only keeps the code; `NOT_SCHEDULED`
  already writes `next_attempt_at = NULL`. Rows below the cap are written exactly as before.
- A1 (R3): the first probe fires at the later of 24 h after the attempt that reached the cap,
  `next_attempt_at` (not on the 08:00 sweep, which drops the cadence term) and the cooldown end.

## Review round 1 (second-opinion 2026-12-04) — fix on branch feat/sources-half-open-probe (PR #1584)

R1. A probe that ends NEUTRAL or COST_STOP (cancel, page-cap PARTIAL, cost stop) leaves
    `consecutive_failures == cap`, so `probeDue` applies the 24 h first-probe delay again instead of
    72 h. Make "a probe already ran" not depend on the counter alone (e.g. derive from the
    PROBE history / last attempt while capped), or document and spec the chosen behaviour if a fix
    needs a column. Prefer no new column.
R2. A probe-due capped source that the claim gate refuses (READINESS_BLOCKED,
    MANIFEST_ENTRY_MISSING) gets `last_error_code` overwritten by the refusal reason and is re-picked
    every REFUSAL_RECHECK. Before this PR the cap kept such a row silent. Fix: a refused capped row
    must not lose its real error code (in particular `ACCESS_POLICY` must never be overwritten into
    a probe-eligible code), and it must not churn; spec it.
R3. Docs only: the cadence term still gates a capped row, so the first probe fires at
    `max(24 h after last attempt, next_attempt_at)`. Keep that (it bounds R2 churn); state it in the
    runbook and the PR body instead of "24 h".
Deferred to backlog (not this PR): the ADMIN sources page shows "capped" with no hint that a probe
is scheduled; the stale ADR `docs/architecture/2026-10-24-job-source-run-ownership.md` (architect).
