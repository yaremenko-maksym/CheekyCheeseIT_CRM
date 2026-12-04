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
- A1: cooldown still applies to a probe (the backoff max is 24 h, so it never delays a probe in
  practice with default options).
