# Drop-share pending-parity — DDL apply runbook (task-infra-drop-share-pending-parity-ddl, PR #443)

> **Scope:** deploy wiring for DDL files from security-review PR #443
> (`fix/drop-share-pending-parity`). Two files stay hardwired into
> `.github/workflows/deploy.yml` FOREVER:
> `apps/api/drizzle/manual/2026-07-27_drop_cascade_origin_marker.sql` (applied
> twice per run — Step 2k + Step 3.5) and
> `2026-07-27_drop_share_pending_parity_precount.sql` (Step 2l, read-only). A
> third file, `2026-07-27_drop_share_pending_parity_backfill.sql` (one-time
> transfer of historical records), **was removed from `deploy.yml` on 2026-08-01** —
> see §3/§5, application was not needed. This PR is DevOps zone-of-write
> (`apps/api/**` not touched); the `.sql` files themselves and their full
> doc-comments — Coder's zone, see PR #443. The `.sql` files themselves are not
> deleted from the repository — historical artifact, see §5.

## 1. Merge order (important, historical record)

This infra-PR (`infra/drop-share-pending-parity-ddl-wiring`) had to land in
`main` BEFORE or TOGETHER WITH PR #443 (`fix/drop-share-pending-parity`) — not after.
Reason: as soon as #443 lands in `main` without this wiring, the deploy goes down
paths for which only the code fix is applied now (`bookCompanyObligations`
and the HIGH-1 gate in `settleByCompany`), but not the schema (`drop_cascade_origin`
column) — the new api image fails on the first cascade-drop-path access because the
column does not exist yet. Every step below is therefore **guarded** (see §6) —
before the #443 merge it notice-skips (file not yet in the checkout), deploy stays
green throughout that interval, and no separate action was needed when merging #443 —
the guards move from "skip" to "works" automatically on the next run (same pattern
as telemetry/CSP-reports, see §6). This already happened — PR #443 is in `main`,
steps active.

**Round 4 review (important addition to semantics).** The marker column
`drop_cascade_origin` — nullable, no default; the server gate in
`settleByCompany` blocks COMPANY_ACCOUNT-settle on ANY value except
explicit `false` (i.e. both `true` and `NULL` — fail-CLOSED). The marker file itself
(`2026-07-27_drop_cascade_origin_marker.sql`) therefore already carries its OWN
backfill — not a separate file, it's built-in **STEP 3** inside
the same .sql (STEP 1 — singleton state table `drop_cascade_origin_marker_state`,
STEP 2 — schema/column, STEP 3 — the `UPDATE` itself). This file must be applied
**twice** in a single rollout — see §4.

**Round 6 review (self-referential boundary, not a calendar date).** The STEP 3
predicate is `WHERE drop_cascade_origin IS NULL AND type = 'DROP_PENDING_PAYOUT' AND
created_at < first_applied_at + INTERVAL '24 hours'`, where `first_applied_at` is
the moment of first-ever application of this file to THIS DB (written once, in STEP 1,
`ON CONFLICT DO NOTHING`). The cutoff is NOT calendar and deliberately catches rows
created AFTER the column was added — that's not a bug, that's exactly what the second
pass exists for (Step 3.5, see §4): a row created by the old api image in the narrow
window between the two marker passes within ONE rollout is physically created after
the column was added, and without this property the second pass would be logically
meaningless.

## 2. Why it was DESIGNED as two rollouts (security-review MED-2) — and why the second never happened

Round 2 review of PR #443 noted: the order "marker → transfer" is enforced
machine-wise (transfer references column `drop_cascade_origin` — without the marker it
fails and rolls back), while the order "count → transfer" is machine-wise NOT
protected — it rests only on the discipline of whoever writes the deploy steps. Plus
the original backfill file header prescribed applying the transfer BEFORE the new api
image — that opened a window where converted records already exist, while the server
ban (`settleByCompany` HIGH-1 gate) and UI block — not yet (the old api container still
serves traffic while the new image is pulled/starts).

**Designed scheme — two rollouts:**

- **Rollout N** (normal push/`workflow_dispatch`/weekly rebuild after merging
  #443): applied, in this order — marker, **first pass** (Step 2k, with its own
  built-in `UPDATE`) → **count** (Step 2l, read-only) → bring up containers + all
  FATAL health/smoke checks (Step 3) → marker, **second pass** (Step 3.5, same file
  reapplied — see §4). The new api image carries the HIGH-1 gate and UI block. The
  transfer (Step 4, which then still existed) is NOT executed — gate
  `APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL` defaults to OFF.

- The **owner reads the number** from this rollout's job summary (§7) and decides.

- **Rollout N+1** (a separate, later run, gate explicitly enabled by
  the owner) — envisioned as the moment the transfer itself is applied.

**Actual result (2026-08-01, run 30691783655).** Rollout N happened in prod — it was
the **first prod precount run after merging #443**. It printed:

Zero. There was not a single record in prod created by the bypass path that PR #443
closes — there was nothing to transfer. Gate `APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL`
never flipped (stayed at default OFF the whole time), Rollout N+1 was not needed.
Task task-infra-drop-share-backfill-dewire (2026-08-01) removed Step 4 and the gate
from `deploy.yml` entirely — see §3/§5.

## 3. Transfer (Step 4) — not needed, step removed (2026-08-01, run 30691783655)

**Result.** The first prod precount run after merging PR #443 (run 30691783655,
2026-08-01) printed **0 Path-B rows** — prod has no historical record that needed
transferring:

```
drop-share-pending-parity PRE-COUNT (read-only, no writes yet): 0 Path-B rows
```

Since the code with protection (`settleByCompany` HIGH-1 gate) was
already deployed in THIS SAME run (Step 4 always stood AFTER bringing up the new
guarded api image — §2 above), new records of this class cannot appear. Zero — final,
not "zero for now."

Task **task-infra-drop-share-backfill-dewire** (2026-08-01) therefore:

- removed Step 4 (gated apply block) from `deploy.yml` entirely;
- removed variable `APPLY_DROP_SHARE_BACKFILL`
  (`vars.APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL == 'true'`) from `env:`/`envs:` of
  the same ssh-action step;
- removed `2026-07-27_drop_share_pending_parity_backfill.sql` from the scp list
  of `copy-compose`'a (marker and precount keep being copied — they are permanent);
- added `2026-07-27_drop_share_pending_parity_backfill.sql` to
  `KNOWN_NOT_WIRED` in `scripts/devops/check-prod-ddl-wiring.py` with the reason
  "application not needed — prod precount gave 0 rows, run 30691783655; new records
  of this class are impossible after rollout #443".

**Gate `APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL` (repository variable) at
GitHub Settings → Secrets and variables → Actions → Variables** can safely be left
unset/deleted — the code that read it no longer exists in `deploy.yml`, the variable
value affects nothing.

**Enabling procedure is intentionally NOT described here** (it was in a previous
revision of this runbook, §3.1/§3.2) — there's no transfer without updated code and
file anymore, the instruction "enable the gate and run the transfer" was deleted so
nobody executes it out of inertia from an old snapshot of this file. If a new class
of historical records needing transfer ever appears — that's a NEW task with a new
SQL file and a new explicit wire-in in `deploy.yml` (see pattern PR #382 → #383, the
same one used here), not resuscitation of this gate.

## 4. Marker — second pass (Step 3.5, security-review HIGH-1 round 4; permanent, round 5/6)

**Problem this step closes.** Step 2k applies the marker file BEFORE bringing up new
containers (Step 3) — while pull/restart/health-check is in progress, the OLD api
image (previous rollout, nothing knowing about this column) still serves traffic and
keeps creating `DROP_PENDING_PAYOUT` rows (usual declarations via
`declareUsdtProjectIncome`) with `drop_cascade_origin = NULL` — that very gap Step 2k's
`UPDATE` could not catch, because these rows appeared a MOMENT later. Left like that,
they're permanently and wrongly blocked from legitimate COMPANY_ACCOUNT closing by
the gate `<> false` — the company really holds this money, but the debt on its account
cannot be closed, and the UI at the same time pre-selects "Company account" and its
own error text indicates paying from the admin's personal account, which distorts the
register (exactly the harm HIGH-1 was written for).

**Round 6 — api image rollback closed ONLY partially, not completely.** The same gap
reopens on rollback of the api image back to a version without this column (the old
image again serves traffic, nothing knowing about the column) — but if the rollback
happens MORE than 24 hours after the marker's first application on this DB
(`first_applied_at`), it falls OUTSIDE the Step 3 window
(`first_applied_at + INTERVAL '24 hours'`): rows booked by the rolled-back image stay
`NULL` and require manual setting (see
`UPDATE transactions SET drop_cascade_origin = false WHERE ...` manually by specific
id). The second marker pass closes the cutover race window OF THIS ROLLOUT
specifically, not an arbitrarily late rollback.

Rows left uncaught until the next rollout — not trivial: days can pass between
rollouts (normal merge rhythm, plus weekly rebuild as the upper bound), and all that
time the company's debt to a specific person cannot be closed from its account.

**Fix.** The same marker file (`2026-07-27_drop_cascade_origin_marker.sql`) is
applied ONE MORE TIME — **Step 3.5** in `deploy.yml`, physically AFTER Step 3
(`docker compose up -d` api/nginx) and after ALL FATAL health/smoke checks above in
the script. By this moment the new image is confirmed live and answers `/api/health`,
the old one is confirmed stopped, no new unmarked rows from THIS cutover will appear.
STEP 1 of the file (singleton state table) and STEP 2 (schema) — both no-op (state
and column already aligned on Step 2k); STEP 3
(`UPDATE ... WHERE ... IS NULL AND ... AND created_at < first_applied_at +
INTERVAL '24 hours'`) — idempotent, catches only rows appearing in the window between
Step 2k and Step 3.5 (and falling under the same 24-hour boundary).

### 4.1 Why this is NOT the same gate as the transfer — and why removal is not needed

The second marker pass is **not** gated through
`APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL` (the variable and the code reading it were
removed — §3) and does not require separate owner enablement — it runs
**unconditionally** on every rollout (same file-presence guard as Step 2k — soft-skip
before the #443 merge), unlike the former transfer:

- **Transfer (former Step 4, removed §3)** — one-time data mutation requiring the
  owner's judgment on risk/volume (how many rows, what amount) — hence explicit
  opt-in, and after application — mandatory removal (example of the procedure this
  runbook described §5 before 2026-08-01), because it's a one-time mutation unsafe to
  re-run on future data. On prod it was never applied (0 rows) — removed entirely.
- **Second marker pass (Step 3.5)** — mechanical closing of a narrow, well-understood
  deploy race window. The owner has nothing to decide here — delay via an optional
  gate would simply leave the window open by default on every regular rollout, which
  is the bug itself.

**Removal NOT required (round 5 review — reconsideration of round 4 decision;
boundary clarified round 6).** In the previous revision of this runbook the second
pass was considered one-time and subject to removal — by analogy with the transfer.
That was reconsidered: the `UPDATE` inside the marker file itself (STEP 3) is limited
not by a calendar date but by a **self-referential** boundary —
`created_at < first_applied_at + INTERVAL '24 hours'`, where `first_applied_at` is
written ONCE in STEP 1 (singleton state table
`drop_cascade_origin_marker_state`, `ON CONFLICT DO NOTHING` — every subsequent run
reads the same value, never shifts it). This cutoff **deliberately** catches rows
created AFTER the column was added (otherwise the second pass, which it exists for,
would be logically meaningless) — "before the column was added" has nothing to do
with it. This changes the file's property:

- Neither the first (Step 2k) nor the second (Step 3.5) pass can EVER touch a row
  inserted by FUTURE, correctly marking code — because `first_applied_at` is frozen
  forever after the first application on this DB, and any row created days/weeks AFTER
  it physically does not fall under `< first_applied_at + 24h`, no matter how many
  times the file is applied.
- Therefore the normal risk "an unconditionally repeating `UPDATE` silently patches a
  regression that forgot to set the column" — does not apply here: such a regression
  (if it arises weeks/months after first application) creates a row OUTSIDE the
  window, the file won't touch it, and the gate `<> false` in `settleByCompany`
  honestly blocks it, as designed (fail-CLOSED preserved for future regressions — the
  whole point of round 4). Exactly the same

predicate — the reason an image rollback more than 24h after `first_applied_at` is
NOT closed automatically (see Round 6 in §4 above) — the property is symmetric for
"code regression" and "image rollback": both outside the window after the first day
stay `NULL`/blocked deliberately, not by mistake.
- Both passes of the same file become symmetric in safety: first and second — both
  idempotent, deterministic, time-limited to the past. Neither needs removal, a gate,
  or a readiness criterion — leaving them hardwired forever is as safe as the schema
  part of the file (`ADD COLUMN IF NOT EXISTS`).

### 4.2 WARNING: anchor — one row in a service table — DO NOT DELETE

**Security-review PR #443 (MED-1, round 6).** The entire §4/§4.1 boundary holds
EXCLUSIVELY on the survival of one row: `first_applied_at` in
`drop_cascade_origin_marker_state`. This is a service table, which is **not** in
the schema description (`schema.ts`/Drizzle doesn't know it — it's not created
through the ORM and not managed through `db:push`). Nothing distinguishes "the first
honest stamp" from "state lost and reset".

**How the anchor can be silently lost** (any of these scenarios reopens the window):

- restoring prod DB from a backup taken BEFORE the file's first application;
- syncing the schema in development (`drizzle-kit push` in dev doesn't know about
  tables outside the schema — by carelessness it can be accidentally not transferred
  or dropped when recreating the dev DB from scratch);
- manual `TRUNCATE`/`DROP TABLE drop_cascade_origin_marker_state` during some
  cleanup (e.g. by analogy with the de-wiring precedent §5 — DO NOT do the same
  with this table).

**Consequence of loss — silent, not failure.** The next file application re-stamps
`first_applied_at = now()`, and the window **silently reopens for 24 hours**: ALL
`NULL`-row `DROP_PENDING_PAYOUT` rows existing in the DB at that moment (including
historical ones long past through the normal fail-CLOSED mode) get `false`.
`RAISE NOTICE 'backfilled=N'` on a routine rollout is not read as an alarm — it's
just another line in `$GITHUB_STEP_SUMMARY` (see §7).

**Rule: table `drop_cascade_origin_marker_state` (and especially its single row) is
NEVER deleted or manually recreated.** It is part of the normal DB backup scope
alongside `transactions` — restoring the DB from a backup taken AFTER the file's
first application is safe (carries `first_applied_at`); restoring from a backup taken
BEFORE — unsafe (see above) and requires a manual check after restore (compare
`first_applied_at` in the table with the real date of the first prod deploy #443/#447,
before trusting the boundary).

## 5. Transfer de-wiring (Step 4) — DONE 2026-08-01

Of three files, removal after use was required for **only the transfer**. The marker
(both passes — Step 2k and Step 3.5, see §1/§4) and the count (Step 2l) remain
hardwired forever — they have no gate and no removal procedure.

The one-time money-status mutation was NOT idempotent forever: the selection predicate
(`type='PAYOUT_DROP' AND status='PAID' AND payout_request_id IS NOT NULL`) was safe
only because PR #443 DELETES the only code path that could produce such a row, and
`settleByCompany` always clears `payout_request_id` on closing — but nothing would
guarantee that NO future code ever creates PAID+PAYOUT_DROP+live `payout_request_id`
if the step stayed hardwired forever. Precedent of the same pattern — PR #382
(auto-wire) → PR #383 (de-wire after one successful run), settle-phantom-cleanup
data-fix.

**What actually happened (task-infra-drop-share-backfill-dewire, 2026-08-01):**

The first prod precount run after merging #443 (run 30691783655) printed
`0 Path-B rows` — there was nothing to apply, and gate
`APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL` never flipped to `true` (stayed at
default OFF). So instead of the "apply → remove" cycle, the cycle closed on the
"nothing to apply → remove immediately" branch:

1. From `deploy.yml` removed the entire Step 4 block (from the banner `# Step 4:
   drop-share pending-parity BACKFILL...` to the corresponding `fi` before
   `echo "==> Cleaning dangling images"`), including the file check and apply/tee
   block.
2. From `env:` of the same ssh-action step removed the line
   `APPLY_DROP_SHARE_BACKFILL: ${{ vars.APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL == 'true' }}`
   (marker/precount didn't use it).
3. From `envs:` of the same step removed `,APPLY_DROP_SHARE_BACKFILL`.
4. `2026-07-27_drop_share_pending_parity_backfill.sql` removed from
   `copy-compose`'s scp list (`FILES=...` in the guard step and comment in the copy
   step) — marker+precount keep being copied, they remain active.
5. `check-prod-ddl-wiring.py` — file added to `KNOWN_NOT_WIRED` with the reason
   "application not needed — prod precount gave 0 rows, run 30691783655; new records
   of this class are impossible after rollout #443" (same pattern as
   `2026-07-15_settle_phantom_cleanup_auto.sql` in the same file).
6. Repository variable `APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL` can be left as is
   (unset/`false`) — the code that read it was removed, the value affects nothing.
7. The SQL file itself `2026-07-27_drop_share_pending_parity_backfill.sql` is NOT
   deleted from the repository — remains a historical artifact in
   `apps/api/drizzle/manual/` (Coder's zone, not DevOps).
8. Backup table `_drop_share_pending_parity_backup_20260727` on prod — it does not
   exist (transfer not applied, backup table had nothing to be created from) — unlike
   the settle-phantom-cleanup precedent, where the backup remains after real
   application.

Marker (both passes) and count do not require removal — see §4.1 why; count remains
permanent as insurance: if it ever prints non-zero, that's a signal that an unknown
path appeared (see §3).

## 6. Guard behavior (current list, after de-wiring §3/§5)

| Guard                                                                                      | Where                                                | Result                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One of 2 DDL files (marker/precount) missing from checkout (before #443 merge, historical) | `copy-compose` (one check + one conditional scp) | `::notice` per-file + skip copying exactly that file. NOT fail.                                                                                                                                                                                                                                              |
| Marker file missing on VPS, first pass (Step 2k)                                           | `deploy` job                                       | `::notice` + skip ONLY Step 2k. NOT fail. (Step 2l checks its own presence independently — in practice both files always arrive together with #443.)                                                                                                                                                              |
| Precount file missing on VPS (Step 2l)                                                     | `deploy` job                                       | `::notice` + skip Step 2l, independently of Step 2k. NOT fail.                                                                                                                                                                                                                                                      |
| Marker file missing on VPS, second pass (Step 3.5)                                         | `deploy` job                                       | `::notice` + skip ONLY Step 3.5. NOT fail. Uses the SAME path/variable `$DROP_CASCADE_MARKER_FILE` as Step 2k — if the file appeared between Step 2k and Step 3.5 within one run, that's impossible (files don't appear mid-SSH-session), so both passes always skip or apply together. |
| Marker/precount SQL actually failed (not missing, but execution error)                     | `deploy` job                                       | `set -euo pipefail` + `ON_ERROR_STOP=1` — the whole script (and deploy) fails immediately, like any other DDL step in this file.                                                                                                                                                                               |

The gate `APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL` and the three associated guard-table
lines (skip-if-off / skip-if-file-missing-but-gated-on / apply-if-both) were removed
together with Step 4, §3/§5. `check-prod-ddl-wiring.py` covers the third file via
`KNOWN_NOT_WIRED`, not via wiring in `deploy.yml` — see §3.

## 7. Where to look at the number (job summary, not the log)

Every `deploy` job run adds a section **'Drop-share pending-parity — DDL output
(money-affecting, PR #443)'** to GitHub Actions **Job Summary** (not just the live log)
— mechanics:

1. The main SSH step ("Pull, up, migrate, health-check via SSH") writes RAISE NOTICE
   output of both marker passes + precount to `/opt/crm/.last-ddl-summary.txt` on the
   VPS (`tee -a`, file truncated at the start of each run).
2. A separate small step "Fetch drop-share-pending-parity DDL summary via SSH"
   (`capture_stdout: true`, `if: always()`) reads this file over SSH and returns it as
   `steps.dspp_ddl_summary.outputs.stdout`.
3. Step "Publish drop-share-pending-parity DDL summary to job summary"
   (`if: always()`) appends it to `$GITHUB_STEP_SUMMARY` as a code block.

Since 2026-08-01 (after de-wiring §3/§5) this output can no longer contain a BACKFILL
block — only marker (×2) and precount, always.

See: `gh run view <run-id>` → Summary tab in GitHub UI, or
`gh run view <run-id> --log | grep -A50 "Drop-share pending-parity"` for the CLI
variant. Split into two separate small steps (not `capture_stdout` over the whole
giant deploy step) so as not to buffer/hide live output of the main step's health-check
retry cycles — a regression unrelated to this task.

## 8. Related files

- SQL files (Coder's zone, PR #443): `apps/api/drizzle/manual/
  2026-07-27_drop_cascade_origin_marker.sql` (applied TWICE, see §4, active),
  `2026-07-27_drop_share_pending_parity_precount.sql` (active, permanent tripwire —
  see §3), `2026-07-27_drop_share_pending_parity_backfill.sql` (historical, NOT
  applied, removed from deploy — see §3/§5; file stays in the repository). Each carries
  a full context header (selection predicate, self-loop exclusion, idempotency, "How
  to apply").
- Workflow: `.github/workflows/deploy.yml` — `copy-compose` job (OPTIONAL list, 2
  files), `deploy` job (Steps 2k/2l, Step 3.5 — Step 4 removed).
- Guard: `scripts/devops/check-prod-ddl-wiring.py` — third file in `KNOWN_NOT_WIRED`.
- Wire-in/de-wire precedent (for the transfer, §5): PR #382 / PR #383
  (settle-phantom-cleanup data-fix) — unconditional wire-in → de-wire after ONE
  confirmed run. In this case a run with real application did not happen (0 rows),
  de-wiring was still done by the same discipline — TODO(DE-WIRE-AFTER-USE) does not
  require application, only confirmation that there's nothing left to apply.
- ADR context: `docs/architecture/2026-07-14-settle-transition-in-place.md`
  (`settleByCompany`'s in-place flip + `payout_request_id` reset on closing).
- Task: `task-infra-drop-share-backfill-dewire` (2026-08-01) — this de-wiring.
