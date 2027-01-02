#!/usr/bin/env bash
# deploy-stack-on-vps.sh — the body of deploy.yml's "Pull, up, migrate,
# health-check via SSH" step (job `deploy`, "Deploy Stack on VPS").
#
# ── WHY THIS IS A FILE AND NOT AN INLINE `script:` BLOCK ─────────────────────
#
# It used to be inline. On 2026-10-19 the deploy of b2054f8a1 failed before the
# step ever started, with a runner error and no SQL in sight:
#
#   An error occurred trying to start process '/usr/bin/bash' with working
#   directory '...'. Argument list too long
#
# appleboy/ssh-action is a composite action: it hands the `script:` input to its
# own `entrypoint.sh` step as the single environment string `INPUT_SCRIPT=<the
# whole script>` (see the action's action.yml — `INPUT_SCRIPT: ${{ inputs.script
# }}`). On Linux, execve refuses with E2BIG when ANY single argv OR envp string
# exceeds MAX_ARG_STRLEN = 32 * PAGE_SIZE = 32 * 4096 = 131072 bytes — that limit
# is per-string, and environment strings are counted exactly like arguments. The
# inlined script had grown to 133905 bytes across 2358 lines, so the runner could
# no longer spawn bash at all. PR #1027's three DDL apply blocks are what pushed
# it over; nothing was wrong with the script itself.
#
# THE FIX IS NOT TO SHRINK THE SCRIPT. Deleting comments to buy a few hundred
# bytes would work for one merge and fail on the next, and the comments in here
# are the reason the next person does not re-break an invariant that cost a prod
# incident to learn.
#
# ── THE FIRST FIX WAS WRONG, AND HOW ─────────────────────────────────────────
#
# PR #1035 moved the body here and passed it with `script_path:`. That was wired
# correctly — the next run's log shows `INPUT_SCRIPT:` empty and
# `INPUT_SCRIPT_FILE:` set — and it still failed, on the very next deploy
# (3928ba00e), one layer further out:
#
#   /bin/bash: Argument list too long
#
# Because drone-ssh `os.ReadFile`s the `script.file` into the SAME `scripts`
# slice that `INPUT_SCRIPT` feeds, and then ships
# `strings.Join(p.Config.Script, "\n")` to `ssh.Stream` as ONE command string
# (plugin.go). The SSH exec request carries that as a single argument, so the
# remote `/bin/bash` refused it exactly as the runner's bash had. #1035's own
# research established that execution would be "unchanged" — and being unchanged
# is precisely why it still failed. The mechanism was verified; the outcome was
# not. Nothing in CI exercises a real deploy, so for a change of this shape the
# only test is a deploy.
#
# ── WHAT ACTUALLY REMOVES THE CEILING ────────────────────────────────────────
#
# The content must travel as a FILE and the command must be short. deploy.yml's
# `deploy` job scp's this file to /opt/crm/scripts/devops/ and the SSH step runs
# `bash /opt/crm/scripts/devops/deploy-stack-on-vps.sh` — tens of bytes on the
# wire as a command, 137 KB on the wire as a file, where no argument limit
# applies. That is the same pattern the backup-freshness step at the end of that
# job had been using all along.
#
# The general rule, since this file cost two production-blocking deploys to
# learn: ANY route that hands this body to ssh-action as `script:` or
# `script_path:` ships it as a command string and WILL hit MAX_ARG_STRLEN —
# on the runner or on the VPS. Only scp-then-run does not.
#
# ── CONSEQUENCES YOU MUST KNOW BEFORE EDITING ────────────────────────────────
#
#   * This file runs ON THE VPS, over SSH, as `secrets.VPS_USER`. It is not a
#     runner script. `bash -n` and shellcheck apply to it; the runner's ambient
#     environment does not.
#   * drone-ssh prepends `export` lines for the variables named in the step's
#     `envs:` list (IMAGE_TAG, GH_ACTOR, GHCR_TOKEN, CRM_CSP_MODE,
#     DEPLOY_IS_ROLLBACK, DEPLOY_RUN). A variable
#     newly used here must be added to BOTH that step's `env:` block and its
#     `envs:` list in deploy.yml, or it arrives unset and `set -u` kills the
#     deploy. That coupling is the one thing this split made easier to overlook.
#   * deploy.yml's `deploy` job now checks the repository out before this step,
#     because `script_path` is read from the runner's workspace. That checkout
#     uses the default ref — the same commit the workflow file itself came from,
#     which is exactly the coupling the inline script had for free.
#   * Size is now guarded rather than remembered:
#     scripts/devops/check-ssh-action-script-size.py fails CI if any ssh-action
#     step's INLINE script approaches MAX_ARG_STRLEN again. A file referenced by
#     `script_path` is outside that guard's scope by construction — it is never
#     an environment string — which is the entire point of this file.
#
# Secrets: GHCR_TOKEN arrives via the environment and is never echoed. Do not
# add `set -x` to this file.
set -euo pipefail
cd /opt/crm

# One deploy script at a time (backlog 580). Cancelling the workflow run, or its SSH
# timeout, stops the runner but not a script that already runs here. The kernel drops the
# lock when the script ends, however it ends. Taken before the first write.
exec 9>/opt/crm/.deploy.lock
flock -w 600 9 || {
  echo "ERROR: another deploy or a salary month shift is still running on this server (/opt/crm/.deploy.lock is held). This deploy script changed nothing. Wait for the other one to end, then re-run this deploy."
  exit 1
}

# security-review PR #443 (this infra-PR's task): fresh per-run scratch file that
# accumulates the RAISE NOTICE output of the drop-share-pending-parity marker +
# precount DDL steps below, so the "Fetch
# drop-share-pending-parity DDL summary" step further down in this job (a
# SEPARATE, small ssh-action step with capture_stdout: true) can surface it in the
# job's $GITHUB_STEP_SUMMARY instead of it being buried in this step's (very long)
# live log — these are real money numbers, see
# scripts/devops/drop-share-pending-parity-backfill-runbook.md. Truncated as early
# as possible in this script (before ANY step that could fail) so a partial/failed
# run still leaves a fresh, not-stale, file for the summary step (which runs with
# `if: always()`) to read — never a leftover from a PREVIOUS run's numbers
# misattributed to this one.
# The first line names the run: that step prints the file only for its own run.
echo "run ${DEPLOY_RUN:-unknown}" > /opt/crm/.last-ddl-summary.txt

# DEPLOY_IS_ROLLBACK: "true" on a workflow_dispatch with image_tag set (a rollback that
# redeploys an existing image), "false" otherwise. A one-time step that must run only
# under a forward deploy (the retained IOU close, PR #1596) reads it. Checked here, before
# any change, so a missing or malformed value refuses the deploy instead of dying under
# `set -u` after the container swap.
case "${DEPLOY_IS_ROLLBACK:-}" in
  true | false) ;;
  *)
    echo "ERROR: DEPLOY_IS_ROLLBACK must be 'true' or 'false', got '${DEPLOY_IS_ROLLBACK:-<unset>}' — add it to the SSH step's env: block and envs: list in deploy.yml."
    exit 1
    ;;
esac

# Disk space, before the pull. A full disk stops Postgres, not only this deploy (2026-12-25: 291
# images, a week of deploys, filled it, and the database was down for about two hours). The prune
# used to be the last step of this script, so a deploy that failed on a full disk never reached it.
#
# `-a --filter until=48h` removes the images that no container uses and that were built more than
# two days ago. If that leaves too little room, all but the last hour go too. Volumes and the
# images of existing containers are never touched. A rollback to a removed image downloads it from
# GHCR again.
# A failed prune only warns: what counts is the free space below.
MIN_FREE_MB=5120 # three pulls of api + nginx
for AGE in 48h 1h; do
  echo "==> Removing unused images older than ${AGE}"
  docker image prune -af --filter "until=${AGE}" || echo "::warning::This image prune failed."
  FREE_MB="$(df -Pm / | awk 'NR == 2 { print $4 }')" || FREE_MB=""
  echo "==> Free disk space: ${FREE_MB:-unknown} MB"
  # Unreadable is not "too little": the images of the last two days stay.
  if ! [ "${FREE_MB:-$MIN_FREE_MB}" -lt "$MIN_FREE_MB" ]; then break; fi
done
if ! [ "${FREE_MB:-0}" -ge "$MIN_FREE_MB" ]; then
  echo "::error::A deploy needs ${MIN_FREE_MB} MB free on the server, found: ${FREE_MB:-unknown}. Nothing was pulled and the running stack was not changed. Check the image prune output above, free space (docs/runbooks/vps-disk-hygiene.md), then re-run this deploy."
  exit 1
fi

echo "==> Logging in to GHCR"
echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GH_ACTOR" --password-stdin

echo "==> Pulling new images (IMAGE_TAG=${IMAGE_TAG})"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  pull api nginx

# task-infra-prod-backup-safety-net (2026-08-03): re-assert the execute bit on
# every deploy — belt-and-braces to scp-action's own mode-preservation (git
# already tracks this file as 100755, and scp-action's copy in the copy-compose
# job above should carry that through, but this makes it explicit and self-
# healing rather than relying on that assumption silently holding forever). Only
# a ::warning (not fatal): the owner's cron install (docs/runbooks/deployment.md
# §8) is what actually matters, and a missing file here is caught loudly anyway
# by the "Check backup freshness" step near the end of this job.
echo "==> Ensuring pg-backup.sh is executable"
if [ -f /opt/crm/scripts/devops/pg-backup.sh ]; then
  chmod +x /opt/crm/scripts/devops/pg-backup.sh
else
  echo "::warning::pg-backup.sh not found at /opt/crm/scripts/devops/pg-backup.sh — copy-compose job's scp step should have placed it there."
fi

# Start of the deploy window for the 42501 log scan at the end of Step 3 (below).
DEPLOY_STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# ── Step 1: ensure postgres is up (persistent — usually already running) ──
# api and nginx are started AFTER DDL is applied (see Step 3).
#
# Incident 2026-07-31: this step took production down. When compose decides to
# RECREATE postgres (the compose files or .env.production changed, and every
# deploy rewrites them), it stops postgres and recreates the `crm_backend`
# network. This command does not manage `api` (it starts later, in Step 3), so
# `api` stays attached to the network -> `network crm_backend has active
# endpoints (crm-api-1)` -> the step fails and LEAVES postgres down. Meanwhile
# `/api/health` answers 200 (it does not read the database) and everything else
# answers 500. The next run failed in another way (`container ... is not
# connected to the network`), because the stack was in an inconsistent state.
#
# So: try as before (incremental, no downtime), and on a failure take the whole
# stack down and start it again.
#
# !!! `down` WITHOUT `-v` / `--volumes`. This is not a matter of style: the
# `postgres_data` volume is a named one in `docker-compose.prod.yml`, so `down`
# removes only containers and networks and the data survives. Adding `-v` here
# WOULD DESTROY THE PRODUCTION DATABASE. Never add it.
echo "==> Ensuring postgres is up"
if ! docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  up -d postgres; then
  echo "::warning::compose up failed — the crm_backend network is probably in an inconsistent state (see the incident of 2026-07-31). Resetting the stack: containers and networks are recreated, named volumes are NOT touched."
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    down --remove-orphans
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    up -d postgres
fi

echo "==> Waiting for postgres to be healthy"
for i in $(seq 1 30); do
  if docker compose \
       -f docker-compose.prod.yml \
       -f docker-compose.ghcr.yml \
       --env-file .env.production \
       exec -T postgres \
       pg_isready -U crm_user -d crm_db 2>/dev/null; then
    echo "Postgres healthy after ${i}x checks"
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "ERROR: postgres did not become healthy in 60s"
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      logs --tail=30 postgres
    exit 1
  fi
  sleep 2
done

# ── database roles (r5 Task 1.3c, ADR 2026-10-17-db-least-privilege-roles §4) ──
# MUST be the FIRST manual DDL applied: the grants file (applied after the schema
# DDL below) raises a named exception when these roles do not exist, and the append-only
# trigger file (r5 Task 1.3b) needs crm_retention_owner.
#
# NO PASSWORD IS PASSED HERE, deliberately. The file takes SCRAM verifiers from the
# GUCs crm_roles.{app,collector}_verifier and treats an unset one as a no-op, so
# with none set the roles are created without any credential (crm_app cannot log in)
# and nothing in this deploy uses them. Neither secret nor transport exists yet; do
# not invent one in this step.
#
# THE HANDOFF rollout step 5 (PR B) adds, end to end (runbook §5.1 is the long form):
#   1. RUNNER, in this job, before this ssh step: `actions/checkout@v7` with
#      `sparse-checkout: apps/api/src/database/privileges/scram-verifier.cli.mjs` and
#      `persist-credentials: false`; the secret CRM_APP_DB_PASSWORD (owner adds it,
#      ADR §4 step 1) enters ONLY that one step's `env:`; the step runs
#        V="$(printf %s "$CRM_APP_DB_PASSWORD" | node <cli>.mjs)"
#        echo "::add-mask::$V"; echo "CRM_APP_DB_VERIFIER=$V" >> "$GITHUB_ENV"
#      (stdin, never argv; the .mjs needs only node:crypto, and the runner's preinstalled
#      node suffices). Mask BEFORE writing to GITHUB_ENV.
#   2. RUNNER -> VPS: this step's `envs:` list gains the NAME CRM_APP_DB_VERIFIER, the
#      same passthrough GHCR_TOKEN uses. Only the verifier crosses; the password never
#      reaches the VPS and is never written to .env.production by this path.
#   3. VPS, here, replacing the bare apply below (fail loud if the variable is empty
#      once the rollout makes it mandatory):
#        PGOPTIONS="-c crm_roles.app_verifier=${CRM_APP_DB_VERIFIER}" \
#          docker compose -f docker-compose.prod.yml -f docker-compose.ghcr.yml \
#            --env-file .env.production exec -T -e PGOPTIONS postgres \
#            psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 < "$DB_ROLES_FILE"
#      `-e PGOPTIONS` is the NAME only (compose copies the value from this shell's
#      environment); `-e NAME=value` and `psql -v name=value` both put the value in
#      argv. The variables are the ones this script defines: PGUSER and PGDB (NOT
#      PGDATABASE). A prefix assignment scopes PGOPTIONS to that one command.
#   4. Server: PGOPTIONS reaches the backend as a startup `options` parameter, not as a
#      statement, so it is not in log_statement output nor in a failing statement's
#      logged text; the roles file also raises log_min_error_statement around the
#      ALTER ROLE.
# To verify at rollout, not assume: compose `exec -e NAME` pass-through on the VPS's
# compose version, and that `ps -ef` during the apply shows no `SCRAM-SHA-256`
# (ADR verification row for the SCRAM / \getenv path).
PGUSER=$(grep '^POSTGRES_USER=' /opt/crm/.env.production | cut -d= -f2)
PGDB=$(grep '^POSTGRES_DB='   /opt/crm/.env.production | cut -d= -f2)

# Source: apps/api/drizzle/manual/2026-10-18_db_roles.sql
DB_ROLES_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-18_db_roles.sql"

if [ ! -f "$DB_ROLES_FILE" ]; then
  echo "ERROR: DDL file not found at $DB_ROLES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying database roles (idempotent, no passwords) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$DB_ROLES_FILE"
echo "==> database roles applied successfully"

# ── Step 2: apply audit-hardening DDL (idempotent) ───────────────────────────────
# The SQL file was copied by the copy-compose job to:
#   /opt/crm/apps/api/drizzle/manual/2026-07-04_audit_hardening_constraints.sql
# [prod-verify] path matches scp-action tree layout (source dir preserved under target).
#
# Credentials come from .env.production (POSTGRES_USER / POSTGRES_DB written by
# write-env job). psql reads them as plain env vars via --env-file equivalent
# (passed through `docker compose exec -T` which inherits the compose env-file).
# We parse POSTGRES_USER and POSTGRES_DB directly from .env.production to be
# explicit and avoid relying on exec env inheritance.
#
# ON_ERROR_STOP=1 — any SQL error exits psql with non-zero status, which
# propagates through `exec -T`, causing the whole script to fail (set -e).
# The DDL is idempotent AND transition-gated — safe on repeated deploys.
# Most statements are plain IF NOT EXISTS. The exception is the legacy
# uq_transactions_salary_receiver_month index: it sits inside a guarded
# DO block that creates it ONLY while to_regclass('public.salary_month_initializations')
# is NULL, i.e. before the multipart-salary PREPARE has created that marker
# table. Once the marker exists the gate skips the CREATE, so this replay (it
# runs on every deploy) never resurrects the index that the multipart-salary
# ACTIVATE step (after the container swap, below) retires on purpose. Without
# the gate every deploy would recreate the index and ACTIVATE would drop it
# again, and a database holding several SALARY parts for one month would fail
# the CREATE UNIQUE INDEX outright. Rollback below multipart:
# docs/runbooks/deployment.md §9.
DDL_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-04_audit_hardening_constraints.sql"
PGUSER=$(grep '^POSTGRES_USER=' /opt/crm/.env.production | cut -d= -f2)
PGDB=$(grep '^POSTGRES_DB='   /opt/crm/.env.production | cut -d= -f2)

# Guard: explicit error if scp-action flattened the tree instead of preserving it.
if [ ! -f "$DDL_FILE" ]; then
  echo "ERROR: DDL file not found at $DDL_FILE — scp-action may have flattened the tree."
  echo "Check copy-compose scp layout; expected /opt/crm/apps/api/drizzle/manual/<file>."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying audit-hardening DDL (idempotent) — user=${PGUSER} db=${PGDB}"
# -f inside the container would require the file to be mounted there.
# Pipe the host-side file to psql stdin via `exec -T` (no TTY → stdin passthrough).
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$DDL_FILE"
echo "==> DDL applied successfully"

# ── Step 2b: drop unused users.usr_record column (idempotent) ────────────────────
# PR #345 removed the usrRecord field from all code; this drops the now-unused
# physical column. DROP COLUMN IF EXISTS → safe no-op once the column is gone.
# Source: apps/api/drizzle/manual/2026-07-11_drop_usr_record.sql
DROP_USR_RECORD_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-11_drop_usr_record.sql"
if [ ! -f "$DROP_USR_RECORD_FILE" ]; then
  echo "ERROR: DDL file not found at $DROP_USR_RECORD_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Dropping unused users.usr_record column (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$DROP_USR_RECORD_FILE"
echo "==> usr_record column drop applied successfully"

# ── Step 2c: payment_type enum + drop-share override + USDT-income idempotency ───
# PR #367 (task-drop-share-override-and-receiver, ADR
# docs/architecture/2026-07-13-payment-type-income-routing.md):
#   1. apps/api/drizzle/manual/2026-07-13_payment_type_and_drop_pending_payout.sql
#      — transaction_type += DROP_PENDING_PAYOUT, projects.payment_type
#      varchar → project_payment_type enum, drop-share override + snapshot
#      columns. Contains a FAIL-LOUD C13 guard: it RAISEs and aborts the
#      deploy if a non-GamingTec project carries a payment_type value that
#      looks like USDT/GIG_CONTRACT rather than the blanket FOP default —
#      that is expected, intentional behavior (a human must classify the
#      value explicitly), NOT a flake to retry or suppress.
#   2. apps/api/drizzle/manual/2026-07-14_usdt_income_idempotency_index.sql
#      — security-review MED-1 backstop: partial unique index on
#      transactions(idempotency_key) scoped to type = 'ADMIN_INCOME'.
# Both scripts are idempotent (IF NOT EXISTS / guarded DO blocks) — safe to
# re-run on repeated deploys. Source files were copied by copy-compose to
# /opt/crm/apps/api/drizzle/manual/<file>.
PAYMENT_TYPE_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-13_payment_type_and_drop_pending_payout.sql"
USDT_IDEMPOTENCY_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-14_usdt_income_idempotency_index.sql"

if [ ! -f "$PAYMENT_TYPE_FILE" ]; then
  echo "ERROR: DDL file not found at $PAYMENT_TYPE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi
if [ ! -f "$USDT_IDEMPOTENCY_FILE" ]; then
  echo "ERROR: DDL file not found at $USDT_IDEMPOTENCY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying payment_type enum + drop-share override DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$PAYMENT_TYPE_FILE"
echo "==> payment_type enum + drop-share override DDL applied successfully"

echo "==> Applying USDT-income idempotency index DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$USDT_IDEMPOTENCY_FILE"
echo "==> USDT-income idempotency index DDL applied successfully"

echo "==> Verifying payment_type distribution and idempotency index"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  <<< "SELECT payment_type, COUNT(*) FROM projects GROUP BY payment_type;"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  <<< "SELECT indexname FROM pg_indexes WHERE tablename='transactions' AND indexname='uq_transactions_admin_income_idempotency_key';"

# ── Step 2d: transaction_audit_log table (idempotent) ────────────────────────────
# task-receipts-backend (PR #374): the generic PATCH /api/transactions/:id/receipt
# attach/replace endpoint records every receipt mutation (ATTACH | REPLACE) into a
# new audit table. Mirrors the existing *_audit_log tables (user/team/project) but
# target_id has NO FK (audit must outlive the transaction it describes) and carries
# a jsonb metadata column instead of changes.
# Source: apps/api/drizzle/manual/2026-07-14_transaction_audit_log.sql
# Idempotent: CREATE TABLE / INDEX IF NOT EXISTS — safe to re-run on repeated deploys.
TRANSACTION_AUDIT_LOG_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-14_transaction_audit_log.sql"

if [ ! -f "$TRANSACTION_AUDIT_LOG_FILE" ]; then
  echo "ERROR: DDL file not found at $TRANSACTION_AUDIT_LOG_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying transaction_audit_log DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$TRANSACTION_AUDIT_LOG_FILE"
echo "==> transaction_audit_log DDL applied successfully"

# ── Step 2e: vacancies module tables + enums (idempotent) ────────────────────────
# task-vacancies-api (PR #390): public vacancies (landing) + admin CRUD (CRM).
# Two brand-new tables (vacancies, vacancy_applications) + 5 new enums — fully
# additive, no existing table/column touched. Ships in this infra-PR (merged
# BEFORE or alongside #390) so the SQL is guaranteed to run before any api image
# that references the new tables — and is idempotent, so it is also safe to
# re-run on every subsequent deploy once #390 is live.
# Source: apps/api/drizzle/manual/2026-07-22_vacancies.sql
VACANCIES_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-22_vacancies.sql"

if [ ! -f "$VACANCIES_FILE" ]; then
  echo "ERROR: DDL file not found at $VACANCIES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying vacancies module DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$VACANCIES_FILE"
echo "==> vacancies module DDL applied successfully"

# ── Step 2f: telemetry module tables + enums (idempotent, GUARDED) ───────────────
# Prod-error tracking + UX-event analytics
# (docs/superpowers/specs/2026-07-24-crm-telemetry-design.md).
# UNLIKE Step 2e above, a missing file SOFT-SKIPS via ::notice instead of the
# fail-loud "scp-action flattened the tree" check: it means that the deployed
# commit is older than the file (a rollback), not an error. The copy-compose
# job's OPTIONAL list mirrors this guard on the scp side. Idempotent: guarded
# CREATE TYPE + CREATE TABLE/INDEX IF NOT EXISTS.
# Source: apps/api/drizzle/manual/2026-07-24_telemetry.sql
TELEMETRY_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-24_telemetry.sql"

if [ ! -f "$TELEMETRY_FILE" ]; then
  echo "::notice::Telemetry DDL file not found at $TELEMETRY_FILE — the deployed commit is older than this file (a rollback). Skipping this step. See scripts/devops/telemetry-digest-runbook.md."
else
  echo "==> Applying telemetry module DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$TELEMETRY_FILE"
  echo "==> telemetry module DDL applied successfully"
fi

# ── Step 2g: vacancy i18n + JobPosting SEO enrichment columns (idempotent) ────────
# INCIDENT FIX (task-infra-vacancy-i18n-ddl, 2026-07-25): PR #422
# (task-vacancy-i18n-jobposting) shipped this file BEFORE this apply step (and the
# copy-compose source: entry) existed — the already-deployed API code queries these
# columns, so GET /api/public/vacancies started 500ing on prod the moment #422's
# image went live. See the copy-compose job's comment above and
# scripts/devops/check-prod-ddl-wiring.py (new CI guard preventing a repeat of this
# exact gap class: DDL file merged but never wired into this workflow).
# Idempotent: `ADD COLUMN IF NOT EXISTS` on all 7 columns — safe to re-run.
# Source: apps/api/drizzle/manual/2026-07-25_vacancy_i18n_seo.sql
VACANCY_I18N_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-25_vacancy_i18n_seo.sql"

if [ ! -f "$VACANCY_I18N_FILE" ]; then
  echo "ERROR: DDL file not found at $VACANCY_I18N_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying vacancy i18n + JobPosting SEO DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$VACANCY_I18N_FILE"
echo "==> vacancy i18n + JobPosting SEO DDL applied successfully"

# ── Step 2h: company_account.requisites_markdown column (idempotent) ─────────────
# Found unwired in the SAME audit that uncovered the Step 2g incident above. This
# file predates this workflow's DDL-wiring convention entirely (its own header
# comment describes a pre-automation "owner applies manually on prod" workflow, from
# before auto-deploy existed — see docs/runbooks/deployment.md). Wiring it in now,
# defense-in-depth: `ADD COLUMN IF NOT EXISTS` is a safe no-op if the owner already
# applied it by hand at the time, and closes the gap either way if not.
# Source: apps/api/drizzle/manual/2026-06-29_company_account_requisites_markdown.sql
REQUISITES_MARKDOWN_FILE="/opt/crm/apps/api/drizzle/manual/2026-06-29_company_account_requisites_markdown.sql"

if [ ! -f "$REQUISITES_MARKDOWN_FILE" ]; then
  echo "ERROR: DDL file not found at $REQUISITES_MARKDOWN_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying company_account.requisites_markdown DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$REQUISITES_MARKDOWN_FILE"
echo "==> company_account.requisites_markdown DDL applied successfully"

# ── Step 2i: csp_reports aggregate table (idempotent, GUARDED) ───────────────────
# task-csp-reports-and-flip: same GUARDED pattern as telemetry's Step 2f above, for
# the same reason — this infra-PR (Part B, DevOps zone-of-write, apps/api/**
# excluded) is dispatched in parallel with Part A (Coder, feature/csp-report-
# endpoint), which is the branch that actually creates this DDL file and the
# `csp_reports` table apps/api/src/csp-reports/ writes to. Order-independent by
# design (see the task file's contract section) — a missing file here means that
# the deployed commit is older than the file (a rollback), not an error, so this soft-skips via
# ::notice like Step 2f rather than the fail-loud "scp-action flattened the tree"
# check every OTHER DDL step above uses.
# Source: apps/api/drizzle/manual/2026-07-26_csp_reports.sql (in the
# copy-compose job's OPTIONAL list).
CSP_REPORTS_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-26_csp_reports.sql"

if [ ! -f "$CSP_REPORTS_FILE" ]; then
  echo "::notice::CSP reports DDL file not found at $CSP_REPORTS_FILE — the deployed commit is older than this file (a rollback). Skipping this step. See scripts/devops/csp-report-only-rollout-runbook.md."
else
  echo "==> Applying csp_reports DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$CSP_REPORTS_FILE"
  echo "==> csp_reports DDL applied successfully"
fi

# ── Step 2j: consumed_tx_hashes registry + tx_from_address (idempotent, GUARDED) ──
# task-onchain-payment-integrity (PR #438): closes HOLE-2 (a single on-chain USDT
# transfer could credit the company account TWICE — once via the payout-confirmation
# path, once via the deposit path — because each guarded hash re-use in its OWN
# table, blind to the other). Same GUARDED pattern as telemetry/CSP reports above —
# this DDL-wiring PR is dispatched separately from, and MUST merge to `main` BEFORE
# OR TOGETHER WITH, #438 (its DDL file's own header says so: without this wiring the
# new image starts writing to `consumed_tx_hashes`, which does not exist in prod →
# 500 on every payout/deposit — same incident class as the 2026-07-25 vacancy-i18n
# gap check-prod-ddl-wiring.py now guards against). A missing file here means that
# the deployed commit is older than the file (a rollback), not an error.
# Idempotent: CREATE TABLE/INDEX IF NOT EXISTS, ADD COLUMN IF NOT EXISTS, backfill
# INSERT ... ON CONFLICT DO NOTHING — safe to re-run every deploy.
#
# MONEY-CRITICAL OUTPUT — do not let this go quiet: the DDL's own backfill step
# RAISEs a WARNING (not an ERROR — it never fails the deploy) if it finds on-chain
# hashes ALREADY consumed by BOTH money paths before this fix — i.e. a REAL transfer
# that already double-credited the company balance, owner money, not a code bug this
# step can fix by itself. psql sends WARNING/NOTICE to stderr, which a bare `< file`
# invocation still surfaces in this step's own log (stdout+stderr are the same
# terminal stream over this SSH session) — but "present somewhere in a very long
# deploy log" is not the same as "seen". Captured explicitly below and, if that
# WARNING fired, re-emitted as a GitHub Actions `::warning::` annotation — those
# surface in the Checks tab summary and the PR conversation, not just buried in step
# output, which is the whole point: this is the owner's money, not a normal deploy
# log line.
# Source: apps/api/drizzle/manual/2026-07-27_consumed_tx_hashes.sql
CONSUMED_TX_HASHES_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-27_consumed_tx_hashes.sql"

if [ ! -f "$CONSUMED_TX_HASHES_FILE" ]; then
  echo "::notice::consumed_tx_hashes DDL file not found at $CONSUMED_TX_HASHES_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying consumed_tx_hashes + tx_from_address DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  if ! CONSUMED_TX_HASHES_OUTPUT=$(docker compose \
         -f docker-compose.prod.yml \
         -f docker-compose.ghcr.yml \
         --env-file .env.production \
         exec -T postgres \
         psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
         < "$CONSUMED_TX_HASHES_FILE" 2>&1); then
    echo "$CONSUMED_TX_HASHES_OUTPUT"
    echo "ERROR: consumed_tx_hashes DDL failed to apply — see psql output above."
    exit 1
  fi
  echo "$CONSUMED_TX_HASHES_OUTPUT"

  # money-critical: re-surface the backfill's WARNING (pre-existing cross-path
  # double credit) as a GHA annotation so it cannot be missed in a long log.
  DUP_WARNING_LINE=$(printf '%s\n' "$CONSUMED_TX_HASHES_OUTPUT" | grep 'WARNING:.*consumed_tx_hashes backfill' || true)
  if [ -n "$DUP_WARNING_LINE" ]; then
    echo "::warning::${DUP_WARNING_LINE} — see apps/api/drizzle/manual/2026-07-27_consumed_tx_hashes.sql's AUDIT query to identify the affected payout(s)/deposit(s); this is a real, pre-existing double credit to the company balance, not caused by this deploy."
  fi
  echo "==> consumed_tx_hashes + tx_from_address DDL applied successfully"
fi

# ── Step 2k: drop_cascade_origin marker column, FIRST PASS (idempotent, GUARDED) ──
# security-review PR #443 (MED-B, round 2; semantics revised HIGH-1, round 4):
# the DDL file came with PR #443. As in telemetry's Step 2f / csp_reports's
# Step 2i above, a missing file here means that the deployed commit is older than
# the file (a rollback), not an error — soft-skip via ::notice, not the fail-loud check every
# ALREADY-present DDL file above uses. (Numbered 2k, not 2j — #438's
# consumed_tx_hashes wiring above already claims 2j.)
#
# security-review PR #443/#447 (round 6) — self-referential cutover boundary, not
# a hardcoded calendar date. The marker file's STEP 1 records this database's own
# first-ever application timestamp in a singleton state table
# (`drop_cascade_origin_marker_state`, `ON CONFLICT DO NOTHING` — every later pass
# reads the same value back unchanged). STEP 2 adds the column and converges its
# nullability/default. STEP 3's backfill is bounded by
# `created_at < first_applied_at + INTERVAL '24 hours'` — anchored to THIS
# environment's own rollout, not to a calendar date, so it is correct no matter how
# long the rollout is delayed. The window is wide enough to cover BOTH deploy-time
# passes (this Step 2k before the cutover, Step 3.5 after the health checks) plus
# same-day retries, and narrow enough that a row created by a future insert path
# that forgets to stamp the column — days or weeks after this environment's
# rollout — is never touched and correctly stays NULL/blocked. Every PRE-EXISTING
# `DROP_PENDING_PAYOUT` row is, by construction, admin-declaration-originated (the
# drop-payout cascade only started producing DROP_PENDING_PAYOUT rows in THIS PR;
# before it, the cascade inserted PAYOUT_DROP directly), so `false` is the only
# correct backfill value for it. Without this, the `<> false` guard in
# `settleByAdmin` (pending-settlement.service.ts) would wrongly BLOCK a
# legitimate COMPANY_ACCOUNT settle on money the company is genuinely holding — see
# the file's own header for the full walk-through.
#
# This FIRST pass — safe to leave wired PERMANENTLY once present, per the file's
# own header and the round-4/round-6 review discussion. Runs as an ORDINARY,
# unconditional step — see scripts/devops/drop-share-pending-parity-backfill-runbook.md
# for why (the one-time historical BACKFILL that used to need an explicit opt-in
# gate was de-wired 2026-08-01 — see that runbook's history section — leaving only
# this permanent marker + the read-only precount below).
#
# Deploy-window gap this FIRST pass alone does NOT close: it only catches rows
# that exist AT THE MOMENT it runs — before Step 3 restarts api/nginx, the OLD
# (previous-deploy) image is still serving and can still insert fresh unmarked
# rows. Step 3.5, further down this script (after Step 3's health checks), is the
# required SECOND application that sweeps those stragglers — see that step's own
# comment for the full reasoning and why it, like this FIRST pass, is safe and
# intended to stay wired PERMANENTLY (security-review PR #443, round 5/6): the
# marker file's STEP 1 anchor (`first_applied_at`, stamped once, ever, per
# database) never moves, so the `first_applied_at + 24 hours` cutoff in STEP 3
# stays fixed forever — it can never expand to catch a row a future, correctly-
# stamping code path inserts days or weeks after this environment's own rollout,
# no matter how many times either pass re-runs.
# Source: apps/api/drizzle/manual/2026-07-27_drop_cascade_origin_marker.sql
DROP_CASCADE_MARKER_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-27_drop_cascade_origin_marker.sql"

if [ ! -f "$DROP_CASCADE_MARKER_FILE" ]; then
  echo "::notice::drop_cascade_origin marker DDL not found at $DROP_CASCADE_MARKER_FILE — the deployed commit is older than this file (a rollback). Skipping this and the precount step below. See scripts/devops/drop-share-pending-parity-backfill-runbook.md."
  echo "=== drop_cascade_origin marker — SKIPPED (the deployed commit does not have the file) ===" >> /opt/crm/.last-ddl-summary.txt
else
  echo "==> Applying drop_cascade_origin marker DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== drop_cascade_origin marker (2026-07-27_drop_cascade_origin_marker.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
      < "$DROP_CASCADE_MARKER_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> drop_cascade_origin marker DDL applied successfully"
fi

# ── Step 2l: drop-share pending-parity PRE-COUNT (read-only, GUARDED, PERMANENT) ──
# security-review PR #443 (MED-A, second review round): 100% read-only (no
# CREATE/INSERT/UPDATE of any kind), safe and intended to run on EVERY deploy once
# #443 is in main. This is how the owner sees the number: the first prod run of
# this precount after #443 merged (run 30691783655, 2026-08-01) printed 0 Path-B
# rows — nothing on prod was ever created via the pre-#443 bypass, so the one-time
# historical BACKFILL that used to sit further down this script (gated behind
# APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL) had nothing to migrate and was de-wired
# the same day (task-infra-drop-share-backfill-dewire). This step stays wired
# PERMANENTLY, unconditionally, as a standing tripwire: if a future run ever prints
# a non-zero count here, that is the signal a path we don't know about produced a
# Path-B row again — see scripts/devops/drop-share-pending-parity-backfill-runbook.md.
# The RAISE NOTICE output is captured into /opt/crm/.last-ddl-summary.txt (reset at
# the top of this script) and surfaced in the job summary by a separate step later
# in this job — not buried in this (very long) live log.
# Source: apps/api/drizzle/manual/2026-07-27_drop_share_pending_parity_precount.sql
PRECOUNT_FILE="/opt/crm/apps/api/drizzle/manual/2026-07-27_drop_share_pending_parity_precount.sql"

if [ ! -f "$PRECOUNT_FILE" ]; then
  echo "::notice::drop-share pending-parity precount DDL not found at $PRECOUNT_FILE — the deployed commit is older than this file (a rollback). Skipping this step. See scripts/devops/drop-share-pending-parity-backfill-runbook.md."
  echo "=== drop-share pending-parity PRE-COUNT — SKIPPED (the deployed commit does not have the file) ===" >> /opt/crm/.last-ddl-summary.txt
else
  echo "==> Applying drop-share pending-parity PRE-COUNT (read-only) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== drop-share pending-parity PRE-COUNT (2026-07-27_drop_share_pending_parity_precount.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
      < "$PRECOUNT_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> drop-share pending-parity PRE-COUNT complete"
fi

# ── Step 2m: vacancy salary range columns (idempotent, GUARDED) ──────────────────
# task-vacancy-salary-range (PR #459), owner decision 2026-08-01: the public salary
# range became mandatory for vacancies after Google Search Console flagged the
# missing baseSalary in JobPosting structured data.
# GUARDED for the same reason as Steps 2f/2i/2j above — this wiring is DevOps zone
# and lands separately from the Coder branch that creates the file, so a missing
# file means that the deployed commit is older than the file (a rollback), not an error.
# Idempotent: ADD COLUMN IF NOT EXISTS, additive only. Columns are NULLABLE by
# design — the three vacancies already published on prod predate this feature, and
# mandatory-ness is enforced at create/publish time, never retroactively. The read
# path tolerates the columns being absent entirely (schema is `.nullish()`), so an
# image landing before this DDL degrades to "no baseSalary in the markup" rather
# than erroring.
# Source: apps/api/drizzle/manual/2026-08-01_vacancy_salary_range.sql
VACANCY_SALARY_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-01_vacancy_salary_range.sql"

if [ ! -f "$VACANCY_SALARY_FILE" ]; then
  echo "::notice::Vacancy salary range DDL file not found at $VACANCY_SALARY_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying vacancy salary range DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$VACANCY_SALARY_FILE"
  echo "==> vacancy salary range DDL applied successfully"
fi

# ── Step 2n: transaction soft-delete columns + CONCURRENTLY index (idempotent, GUARDED) ──
# task-soft-delete-and-money-audit (PR #456): adds deleted_at / deleted_by /
# deletion_reason to `transactions` — adminDeleteTransaction now stamps instead of
# running DELETE FROM transactions, restoreTransaction (ADMIN-only) clears them —
# plus a partial index supporting the new `WHERE deleted_at IS NULL` predicate
# every hot read (findAll's default list, every balance/summary aggregate) now
# carries.
# GUARDED for the same reason as Steps 2f/2i/2j/2m above — DevOps zone-of-write
# excludes apps/api/**, this wiring lands separately from the Coder branch, and a
# missing file here means that the deployed commit is older than the file (a
# rollback), not an error.
# copy-compose job's OPTIONAL list mirrors this guard on the scp side.
#
# CONCURRENTLY note — verified EMPIRICALLY, not by reading the file (this is
# exactly the incident class scripts/devops/check-prod-ddl-wiring.py already
# guards a different failure mode of): `CREATE INDEX CONCURRENTLY` cannot run
# inside a transaction block. Every `psql` invocation in this workflow (this one
# included) is a bare `psql -v ON_ERROR_STOP=1 < file` — no `-1` /
# `--single-transaction` flag anywhere — which does NOT wrap the piped script in
# one transaction; each statement autocommits individually, so the file's own
# `CREATE INDEX CONCURRENTLY IF NOT EXISTS` is safe as-is. Confirmed by running
# this exact file through this exact invocation shape against a scratch Postgres
# 16 container: succeeds cleanly without `-1` (twice — re-applied to also confirm
# idempotency), and fails with `ERROR: CREATE INDEX CONCURRENTLY cannot run inside
# a transaction block` when `-1` is added as a negative control — proving this
# invocation shape is the reason it works, not incidental.
# Idempotent: ADD COLUMN IF NOT EXISTS + CREATE INDEX CONCURRENTLY IF NOT EXISTS —
# safe to re-run on repeated deploys.
# Source: apps/api/drizzle/manual/2026-08-01_transaction_soft_delete.sql
TRANSACTION_SOFT_DELETE_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-01_transaction_soft_delete.sql"

if [ ! -f "$TRANSACTION_SOFT_DELETE_FILE" ]; then
  echo "::notice::Transaction soft-delete DDL file not found at $TRANSACTION_SOFT_DELETE_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying transaction soft-delete DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$TRANSACTION_SOFT_DELETE_FILE"
  echo "==> transaction soft-delete DDL applied successfully"
fi

# ── Step 2o: document_access_log table + resume retention nullability (idempotent, GUARDED) ──
# task-file-storage-hardening (PR #462): new document_access_log audit table —
# mirrors transaction_audit_log's shape (target_id has NO FK reference, the audit
# trail must outlive a hard-deleted/retention-purged document or resume it
# describes) — records who fetched a presigned download/preview link for a
# sensitive document. Also widens vacancy_applications.resume_s3_key /
# resume_size_bytes to nullable: the 180-day resume-only retention purge clears
# both columns to NULL while keeping the application row itself (hiring-history
# value survives; only the file is scrubbed).
# GUARDED for the same reason as the blocks above — missing file means that the
# deployed commit is older than the file (a rollback), not an error. Order-independent vs Step 2n
# above and vs main — this file's DDL does not reference `transactions` or
# anything #456 adds, and #456's does not reference `vacancy_applications` or
# `document_access_log`, so either PR can merge/deploy before, after, or without
# the other with no gap.
# Idempotent: CREATE TABLE/INDEX IF NOT EXISTS + ALTER COLUMN DROP NOT NULL
# (a no-op if already nullable) — safe to re-run on repeated deploys.
# Source: apps/api/drizzle/manual/2026-08-01_file_storage_hardening.sql
FILE_STORAGE_HARDENING_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-01_file_storage_hardening.sql"

if [ ! -f "$FILE_STORAGE_HARDENING_FILE" ]; then
  echo "::notice::File storage hardening DDL file not found at $FILE_STORAGE_HARDENING_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying file storage hardening DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$FILE_STORAGE_HARDENING_FILE"
  echo "==> file storage hardening DDL applied successfully"
fi

# ── Step 2p: non_deleted_transactions VIEW (idempotent, GUARDED, ORDER-DEPENDENT) ──
# task-soft-delete-and-money-audit (PR #456), security-review round 2 (verdict
# BLOCK on 4834458611/4840207923): the round-1 guard-function + regression-spec
# defense was defeated 7/7 by round 2. This view is the "eliminate, don't detect"
# fix — `SELECT * FROM non_deleted_transactions` structurally cannot return a
# soft-deleted row (the filter IS the view's FROM target, not a WHERE a caller
# could omit), and list/aggregate/join reads across three modules now go through
# it instead of the raw `transactions` table.
# GUARDED for the same reason as every block above — missing file means that the
# deployed commit is older than the file (a rollback), not an error. copy-compose job's OPTIONAL
# list mirrors this guard on the scp side.
#
# ORDER MATTERS — UNLIKE Step 2o vs Step 2n above (those two are mutually
# independent). This view's `SELECT *` includes `deleted_at`, which only exists
# once Step 2n (transaction soft-delete columns) has already run against this
# database — that is why this step is placed AFTER Step 2n (and, for the same
# "no cross-file coupling to worry about", after Step 2o too — 2o does not touch
# `transactions` at all). Verified EMPIRICALLY, not by reading the file (same
# discipline as Step 2n's CONCURRENTLY note above): ran both files against a
# scratch Postgres 16 container using this workflow's exact apply invocation
# (bare `psql -v ON_ERROR_STOP=1 < file`, no `-1`/`--single-transaction`) —
# soft-delete-columns-then-view succeeds cleanly and idempotently on a second
# full re-run of both files; view-then-soft-delete-columns fails loudly with
# `ERROR: column "deleted_at" does not exist` (negative control), confirming the
# ordering requirement is real and this placement satisfies it, not a coincidence.
# Idempotent: `CREATE OR REPLACE VIEW` — safe to re-run any number of times, on
# every deploy, forever. `CREATE OR REPLACE VIEW` cannot change an existing view's
# output column list (Postgres restriction) — the file's own header comment notes
# this is intentional: a future `transactions` column addition auto-flows through
# (SELECT *, re-applied on next deploy); a removed/renamed column instead fails
# loudly here (ON_ERROR_STOP=1) rather than silently drifting.
# Source: apps/api/drizzle/manual/2026-08-03_non_deleted_transactions_view.sql
NON_DELETED_TX_VIEW_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-03_non_deleted_transactions_view.sql"

if [ ! -f "$NON_DELETED_TX_VIEW_FILE" ]; then
  echo "::notice::non_deleted_transactions view DDL file not found at $NON_DELETED_TX_VIEW_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying non_deleted_transactions view DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$NON_DELETED_TX_VIEW_FILE"
  echo "==> non_deleted_transactions view DDL applied successfully"
fi

# ── Step 2q: salary paid-amount columns on transactions (idempotent, GUARDED) ─────
# task-salary-pay-amount (PR #485): original_amount / original_currency /
# exchange_rate preserve the pay-time obligation snapshot when a PENDING salary is
# paid in a different amount/currency than it was created in — `amount`/`currency`
# become the payment FACT, these three columns keep the obligation they settled
# (USD reporting / balances / the "projects unpaid this month" metric all depend on
# it). See the DDL file's own header for the full reasoning (no backfill by design:
# NULL on every pre-existing row means "never paid through the amount-aware flow").
# GUARDED for the same reason as the blocks above — DevOps zone-of-write excludes
# apps/api/**, this wiring lands separately from the Coder branch, and a missing
# file here means that the deployed commit is older than the file (a rollback), not an error.
# copy-compose job's OPTIONAL list mirrors this guard on the scp side.
# ORDER REQUIRED, unlike e.g. Step 2n vs Step 2o above (mutually independent): the
# api reads these three columns on EVERY transaction read (part of the row SELECT
# and the DTO) — a new image against an un-migrated DB errors on every transactions
# query. This step, like every DDL apply step above, runs BEFORE Step 3 starts /
# updates the api and nginx containers, so the columns are always present before
# the new image can serve a single request. The reverse order is safe: applying
# this file while the OLD image still runs is a no-op for it (it never references
# the new columns).
# Idempotent: ADD COLUMN IF NOT EXISTS ×3 — safe to re-run on every deploy, forever.
# Source: apps/api/drizzle/manual/2026-08-05_salary_paid_amount.sql
SALARY_PAID_AMOUNT_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-05_salary_paid_amount.sql"

if [ ! -f "$SALARY_PAID_AMOUNT_FILE" ]; then
  echo "::notice::Salary paid-amount DDL file not found at $SALARY_PAID_AMOUNT_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying salary paid-amount DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$SALARY_PAID_AMOUNT_FILE"
  echo "==> salary paid-amount DDL applied successfully"
fi

# ── Step 2r: vacancy_domain enum expansion (idempotent, GUARDED, ORDER-CRITICAL) ──
# feature/domains-expansion: widens the `vacancy_domain` enum
# from its first 4 values (AI/EDTECH/ECOMMERCE/OTHER) with roughly fifteen new
# domain values via `ALTER TYPE vacancy_domain ADD VALUE IF NOT EXISTS '...'`.
# GUARDED for the same reason as the blocks above — DevOps zone-of-write excludes
# apps/api/**, this wiring lands separately from the Coder branch, and a missing
# file here means that the deployed commit is older than the file (a rollback), not an error.
# copy-compose job's OPTIONAL list mirrors this guard on the scp side.
#
# ORDER CRITICAL, stricter than the usual "new columns" case above (e.g. Step 2q):
# the new api image starts WRITING domain values the current enum type does not
# know about the moment it serves traffic — if this DDL applies AFTER the new
# image is live, every vacancy create/update using a new domain value fails
# outright (`invalid input value for enum vacancy_domain`), not a degraded read.
# This step therefore runs BEFORE Step 3 starts/updates the api and nginx
# containers, same placement as every DDL step above. The reverse order is safe:
# applying this file while the OLD image still runs is a no-op for it (it never
# writes the new values).
#
# `ALTER TYPE ... ADD VALUE` cannot run inside a multi-statement transaction block
# together with other statements in the same transaction on older Postgres, and
# cannot be used in the same transaction it was added in either way — this
# workflow's plain `psql -v ON_ERROR_STOP=1 < file` invocation (no `-1` /
# `--single-transaction`, same as every apply step above) gives each statement its
# own implicit transaction, which is exactly the mode this needs. Verified
# EMPIRICALLY (same discipline as Step 2n's CONCURRENTLY note above), not by
# reading Postgres docs alone: ran a same-shaped 15-statement `ADD VALUE IF NOT
# EXISTS` file against a scratch Postgres 16 container with this exact invocation
# — first run applied all 15 values cleanly (exit 0); a second full re-run printed
# `NOTICE: enum label "..." already exists, skipping` for every statement and
# still exited 0 — confirming the file is safe to re-run on every deploy, forever.
# Source: apps/api/drizzle/manual/2026-08-05_vacancy_domain_expansion.sql
VACANCY_DOMAIN_EXPANSION_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-05_vacancy_domain_expansion.sql"

if [ ! -f "$VACANCY_DOMAIN_EXPANSION_FILE" ]; then
  echo "::notice::vacancy_domain expansion DDL file not found at $VACANCY_DOMAIN_EXPANSION_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying vacancy_domain expansion DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$VACANCY_DOMAIN_EXPANSION_FILE"
  echo "==> vacancy_domain expansion DDL applied successfully"
fi

# ── Step 2s: job sourcing module tables + enums (idempotent, GUARDED) ─────────────
# task-job-sourcing-slice1 (PR #493): four brand-new tables (job_sources,
# job_postings, job_suggestions, job_exclusion_filters) + 3 new enums — fully
# additive, no existing table/column touched, same shape as the telemetry/
# vacancies module DDL above (Step 2e/2f), not order-critical the way an enum-
# VALUE addition to an already-live enum is (Step 2r immediately above). GUARDED
# for the same reason as the blocks above — DevOps zone-of-write excludes
# apps/api/**, this wiring lands separately from the Coder branch, and a missing
# file here means that the deployed commit is older than the file (a rollback), not an error.
# copy-compose job's OPTIONAL list mirrors this guard on the scp side.
# Still placed BEFORE Step 3 (like every DDL step above): the new api image reads/
# writes these tables on every job-sourcing request the moment it serves traffic —
# a new image against an un-migrated DB would 500 on that surface. The reverse
# order is safe: applying this file while the OLD image still runs is a no-op for
# it (the tables are simply unused until #493's image ships).
# Idempotent: guarded CREATE TYPE (duplicate_object swallowed) + CREATE TABLE/INDEX
# IF NOT EXISTS + a seed INSERT ... ON CONFLICT DO NOTHING — safe to re-run on
# every deploy, forever.
# Source: apps/api/drizzle/manual/2026-08-07_job_sourcing.sql
JOB_SOURCING_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-07_job_sourcing.sql"

if [ ! -f "$JOB_SOURCING_FILE" ]; then
  echo "::notice::Job sourcing DDL file not found at $JOB_SOURCING_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying job sourcing module DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$JOB_SOURCING_FILE"
  echo "==> job sourcing module DDL applied successfully"
fi

# ── Step 2u: senior resume TEMPLATE module (idempotent, GUARDED) ──────────────────
# task-resume-template (PR #504): a resume is a Typst LAYOUT plus structured DATA,
# joined by a child-process render. This migration creates `senior_resumes` from
# scratch (two new enums — resume_extraction_status, resume_render_status — plus the
# table, its indexes, and the layout/template/pdf columns). PR #497 (an earlier,
# differently-shaped attempt at the same module) closed without merging and never
# wired anything into this file — there is nothing prior for this step to conflict
# or overlap with.
# Fully additive, no existing table/column touched, same shape as the telemetry/
# vacancies/job-sourcing module DDL above, not order-critical the way an enum-VALUE
# addition to an already-live enum is. GUARDED for the same reason as the blocks
# above — DevOps zone-of-write excludes apps/api/**, this wiring lands separately
# from the Coder branch, and a missing file here means that the deployed commit is
# older than the file (a rollback), not an error. copy-compose job's OPTIONAL
# list mirrors this guard on the scp side.
# Still placed BEFORE Step 3 (like every DDL step above): the new api image reads/
# writes senior_resumes on every resume request the moment it serves traffic — a new
# image against an un-migrated DB would 500 on that surface. The reverse order is
# safe: applying this file while the OLD image still runs is a no-op for it (the
# table/columns are simply unused until #504's image ships).
# Idempotent: guarded CREATE TYPE (duplicate_object swallowed) x2 + CREATE TABLE IF
# NOT EXISTS + ADD COLUMN IF NOT EXISTS x9 + CREATE INDEX IF NOT EXISTS x3 — safe to
# re-run on every deploy, forever (verified against the migration file itself, see
# this PR's description).
# Source: apps/api/drizzle/manual/2026-08-10_senior_resume_template.sql
SENIOR_RESUME_TEMPLATE_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-10_senior_resume_template.sql"

if [ ! -f "$SENIOR_RESUME_TEMPLATE_FILE" ]; then
  echo "::notice::Senior resume template DDL file not found at $SENIOR_RESUME_TEMPLATE_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying senior resume template module DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$SENIOR_RESUME_TEMPLATE_FILE"
  echo "==> senior resume template module DDL applied successfully"
fi

# ── Step 2v: job source budgets columns + enums (idempotent, GUARDED) ─────────────
# task-vacancy-matching (PR #515, feature/vacancy-matching, draft): two new enums
# (job_source_budget_window, job_source_trigger_mode) + five columns on the existing
# job_sources table (budget_limit, budget_window, budget_used,
# budget_window_started_at, trigger_mode) plus a non-negative CHECK constraint on
# budget_used. Fully additive, no existing column altered — same shape as the
# job-sourcing/senior-resume module DDL above (Step 2s/2t/2u), not order-critical
# the way an enum-VALUE addition to an already-live enum is (Step 2r). GUARDED for
# the same reason as the blocks above — DevOps zone-of-write excludes apps/api/**,
# this wiring lands separately from the Coder branch, and a missing file here means
# that the deployed commit is older than the file (a rollback), not an error. copy-compose job's OPTIONAL
# list mirrors this guard on the scp side.
# Still placed BEFORE Step 3 (like every DDL step above): the new api image's job
# collector reads these columns BEFORE it goes to the network on every collection
# run the moment it serves traffic — a new image against an un-migrated DB would 500
# on that surface. The reverse order is safe: applying this file while the OLD image
# still runs is a no-op for it (the columns are simply unused until #515's image
# ships; every existing job_sources row keeps behaving exactly as it does today —
# budget_limit NULL = no published limit, trigger_mode 'SCHEDULED' = the daily cron).
# Idempotent: guarded CREATE TYPE (duplicate_object swallowed) x2 + ADD COLUMN IF NOT
# EXISTS x5 + guarded ADD CONSTRAINT (duplicate_object swallowed) — safe to re-run on
# every deploy, forever.
# Source: apps/api/drizzle/manual/2026-08-12_job_source_budgets.sql
JOB_SOURCE_BUDGETS_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-12_job_source_budgets.sql"

if [ ! -f "$JOB_SOURCE_BUDGETS_FILE" ]; then
  echo "::notice::Job source budgets DDL file not found at $JOB_SOURCE_BUDGETS_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying job source budgets DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$JOB_SOURCE_BUDGETS_FILE"
  echo "==> job source budgets DDL applied successfully"
fi

# ── Step 2w: admin-income drop-backfill COLUMN (idempotent, GUARDED) ──────────────
# task-admin-income-drop-backfill (PR #517): adds `source_income_transaction_id` (a
# nullable self-FK on `transactions`) — see the DDL file's own header for the full
# reasoning. Fully additive, no existing column touched — same shape as the
# job-sourcing/senior-resume/job-source-budgets module DDL above (Step 2s/2t/2u/2v),
# not order-critical the way an enum-VALUE addition to an already-live enum is
# (Step 2r). GUARDED for the same reason as the blocks above — DevOps zone-of-write
# excludes apps/api/**, this wiring lands separately from the Coder branch, and a
# missing file here means that the deployed commit is older than the file (a
# rollback), not an error.
# copy-compose job's OPTIONAL list mirrors this guard on the scp side.
#
# Placed BEFORE Step 3 (like every DDL step above): once the companion
# task-admin-income-payment-type-guard PR's code ships, the api reads this column on
# every transactions query — a new image against an un-migrated DB would error on
# that surface. The reverse order is safe: applying this file while the OLD image
# still runs is a no-op for it (the column is simply unused until that image ships).
#
# ORDER REQUIRED vs Step 2x immediately below (not merely "placement before Step
# 3"): the report file's `linked` CTE selects `source_income_transaction_id` from
# `transactions` — it errors with `column ... does not exist` if this step has not
# already created it. Step 2x is therefore placed directly after this one, never
# reordered ahead of it.
#
# Only 2 of PR #517's 3 files are wired (this one + Step 2x below) — the backfill
# itself (`2026-08-12_admin_income_drop_backfill_apply.sql`) is deliberately NOT
# wired; see scripts/devops/check-prod-ddl-wiring.py's KNOWN_NOT_WIRED entry for that
# file.
#
# Idempotent: ADD COLUMN IF NOT EXISTS — safe to re-run on every deploy, forever.
# Source: apps/api/drizzle/manual/2026-08-12_admin_income_drop_backfill_column.sql
ADMIN_INCOME_DROP_BACKFILL_COLUMN_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-12_admin_income_drop_backfill_column.sql"

if [ ! -f "$ADMIN_INCOME_DROP_BACKFILL_COLUMN_FILE" ]; then
  echo "::notice::Admin-income drop-backfill column DDL file not found at $ADMIN_INCOME_DROP_BACKFILL_COLUMN_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying admin-income drop-backfill column DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$ADMIN_INCOME_DROP_BACKFILL_COLUMN_FILE"
  echo "==> admin-income drop-backfill column DDL applied successfully"
fi

# ── Step 2x: admin-income drop-backfill REPORT (read-only, GUARDED, order-dependent on Step 2w) ──
# Step 2 of the 3-file sequence (see Step 2w above) — 100% read-only, no writes of
# any kind (proven by
# apps/api/src/finance/admin-income-drop-backfill.integration.spec.ts AC3: table row
# counts are identical before/after running it). Prints one RAISE NOTICE line per
# CANDIDATE/AMBIGUOUS income row plus a summary count — this step's own `psql`
# output streams straight into THIS SSH step's live log (this workflow's main
# deploy step does not set `capture_stdout`, unlike the dedicated drop-share-
# pending-parity summary step further down this job — no separate job-summary
# plumbing is needed for the owner to read it here).
#
# Runs on EVERY deploy, same as the column step above — it
# makes zero writes, so there is no reason to ever de-wire it; it is the owner's
# standing, always-current view of what the (still-unwired) backfill would do if
# applied.
#
# ORDER-DEPENDENT on Step 2w immediately above — see that step's own note: this
# file's `linked` CTE reads `source_income_transaction_id`, which Step 2w creates.
# Never reorder this step ahead of Step 2w.
#
# Idempotent (read-only, so trivially safe to re-run): makes no writes at all.
# Source: apps/api/drizzle/manual/2026-08-12_admin_income_drop_backfill_report.sql
ADMIN_INCOME_DROP_BACKFILL_REPORT_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-12_admin_income_drop_backfill_report.sql"

if [ ! -f "$ADMIN_INCOME_DROP_BACKFILL_REPORT_FILE" ]; then
  echo "::notice::Admin-income drop-backfill report DDL file not found at $ADMIN_INCOME_DROP_BACKFILL_REPORT_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying admin-income drop-backfill report DDL (read-only) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$ADMIN_INCOME_DROP_BACKFILL_REPORT_FILE"
  echo "==> admin-income drop-backfill report DDL applied successfully"
fi

# ── Step 2y: drop-obligation company-name snapshot COLUMN (idempotent, GUARDED) ───
# task-drop-sees-own-obligations (PR #523): adds `company_name_snapshot` (a
# nullable varchar on `transactions`) — freezes `projects.companyName` onto a
# DROP_PENDING_PAYOUT/PAYOUT_DROP obligation row at booking time so a later
# project rename cannot retroactively rewrite what a drop already read as the
# history of money booked under the OLD name. See the DDL file's own header for
# the full reasoning. Fully additive, no existing column touched — same shape as
# the job-sourcing/senior-resume/job-source-budgets/admin-income-backfill module
# DDL above (Step 2s-2w), not order-critical the way an enum-VALUE addition to an
# already-live enum is (Step 2r). GUARDED for the same reason as the blocks above
# — DevOps zone-of-write excludes apps/api/**, this wiring lands separately from
# the Coder branch, and a missing file here means that the deployed commit is older
# than the file (a rollback), not an error. copy-compose job's OPTIONAL
# list mirrors this guard on the scp side.
#
# Placed BEFORE Step 3 (like every DDL step above): once #523's code ships, every
# `bookAdminObligations` call writes this column on the DROP/senior obligation
# rows it books — a new api image against an un-migrated DB would error on that
# write. The reverse order is safe: applying this file while the OLD image still
# runs is a no-op for it (the column is simply unused until that image ships).
#
# ORDER REQUIRED vs Step 2z immediately below (not merely "placement before Step
# 3"): `non_deleted_transactions` (Step 2p, above) is `CREATE OR REPLACE VIEW ...
# SELECT *` — Postgres does NOT retroactively add a newly-created base-table
# column to an EXISTING view, even a `SELECT *` one, until the view is explicitly
# re-applied. Step 2p already ran earlier in this script, before this column
# existed, so on the first deploy with #523 its rebuild of the view was
# against the OLD column list. Step 2z immediately below re-applies that same view
# file a second time, now that the column exists, so every finance read that goes
# through the view (getAdminBalance / getSeniorBalance / getTotalEarned /
# getOwnSalaryStatus, and now getDropSelfIncomes) sees `company_name_snapshot`
# starting with THIS deploy, not the next one — this is exactly the
# `error: column "company_name_snapshot" does not exist` failure the migration's
# own author hit and documented while verifying this file on crm_qa (see the DDL
# file's header). Never reorder this step after Step 2z.
#
# Idempotent: ADD COLUMN IF NOT EXISTS — safe to re-run on every deploy, forever.
# Source: apps/api/drizzle/manual/2026-08-12_drop_obligation_company_name_snapshot.sql
DROP_OBLIGATION_COMPANY_NAME_SNAPSHOT_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-12_drop_obligation_company_name_snapshot.sql"

if [ ! -f "$DROP_OBLIGATION_COMPANY_NAME_SNAPSHOT_FILE" ]; then
  echo "::notice::Drop-obligation company-name snapshot DDL file not found at $DROP_OBLIGATION_COMPANY_NAME_SNAPSHOT_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying drop-obligation company-name snapshot DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$DROP_OBLIGATION_COMPANY_NAME_SNAPSHOT_FILE"
  echo "==> drop-obligation company-name snapshot DDL applied successfully"
fi

# ── Step 2z: non_deleted_transactions VIEW re-apply #2 (idempotent, GUARDED, order-dependent on Step 2y) ──
# Companion step required by Step 2y's own DDL file header (see
# apps/api/drizzle/manual/2026-08-12_drop_obligation_company_name_snapshot.sql).
# This is the SAME view file Step 2p already applies earlier in this script — that
# first application ran BEFORE Step 2y existed as a step, so on the first deploy
# with #523 Step 2p's rebuild was against `transactions` WITHOUT
# `company_name_snapshot` yet (see Step 2y's own comment above for the failure this
# avoids). Re-applying the identical file here, immediately after Step 2y adds the
# column, is what actually closes that gap on THIS deploy rather than the next one
# — `CREATE OR REPLACE VIEW` is a full rebuild against the table's CURRENT column
# list, not an incremental diff, so running it twice in one deploy is redundant
# work, not a correctness risk.
#
# GUARDED on the SAME file-presence check as Step 2y (not the view file's own
# presence, which is unconditionally true already, per Step 2p above) — this
# second application only has a reason to exist once #523's column file is also
# present; skip it whenever Step 2y skips, for the same reason.
#
# ORDER-DEPENDENT on Step 2y immediately above — never reorder this step ahead of
# it. Idempotent otherwise: `CREATE OR REPLACE VIEW`, same as Step 2p.
# Source: apps/api/drizzle/manual/2026-08-03_non_deleted_transactions_view.sql
NON_DELETED_TX_VIEW_REAPPLY_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-03_non_deleted_transactions_view.sql"

if [ ! -f "$DROP_OBLIGATION_COMPANY_NAME_SNAPSHOT_FILE" ]; then
  echo "::notice::Skipping non_deleted_transactions view re-apply — the deployed commit is older than the company_name_snapshot column (a rollback), so there is no new column for it to pick up early. Step 2p above already keeps the view current for every other column."
elif [ ! -f "$NON_DELETED_TX_VIEW_REAPPLY_FILE" ]; then
  echo "::notice::non_deleted_transactions view DDL file not found at $NON_DELETED_TX_VIEW_REAPPLY_FILE — unexpected, since Step 2p above already found it. Skipping this step."
else
  echo "==> Re-applying non_deleted_transactions view DDL to pick up company_name_snapshot (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$NON_DELETED_TX_VIEW_REAPPLY_FILE"
  echo "==> non_deleted_transactions view DDL re-applied successfully"
fi

# ── Step 2aa: sender/receiver invariant CHECK constraint on transactions (idempotent, GUARDED) ──
# backlog A-2 (PR #568, fix/sender-receiver-invariant): adds
# `ck_transactions_sender_ne_receiver CHECK (sender_id <> receiver_id)` — no
# invariant anywhere previously forbade a `transactions` row that pays a user
# to themselves. Owner confirmed zero existing `sender_id = receiver_id` rows
# on prod (checked twice, 2026-08-17) before this migration was written. See
# the DDL file's own header for the full reasoning, including why `<>` (not
# `IS DISTINCT FROM`, which would wrongly reject the common both-NULL row).
# Fully additive — one new CHECK constraint, no existing column touched — same
# shape as the job-sourcing/senior-resume/job-source-budgets/admin-income-
# backfill/drop-obligation-snapshot module DDL above (Step 2s-2y), not order-
# critical the way an enum-VALUE addition to an already-live enum is (Step 2r):
# the app-layer guard (`selfPayError`, added in the same PR) already rejects a
# self-pay write before it reaches the DB, so this constraint is defense-in-
# depth regardless of whether the old or new api image is running when it
# lands. GUARDED for the same reason as the blocks above — DevOps zone-of-write
# excludes apps/api/**, this wiring lands separately from the Coder branch, and
# a missing file here means that the deployed commit is older than the file (a
# rollback), not an
# error. copy-compose job's OPTIONAL
# list mirrors this guard on the scp side.
#
# The DDL file's own DO block already runs with the equivalent of
# ON_ERROR_STOP semantics baked into its validation query (it RAISE EXCEPTIONs
# loudly before attempting the ADD CONSTRAINT if any bad row exists) — but that
# only matters if psql ITSELF is told to stop on error. `-v ON_ERROR_STOP=1` is
# passed explicitly below, same as every apply step in this job: verified by
# hand on a scratch DB that without it, psql keeps going after the RAISE
# EXCEPTION, the second statement (ADD CONSTRAINT) then also fails with its own
# "violated by some row" error, and the whole script still exits 0 — a silent
# no-op that would report deploy success on prod while adding no constraint at
# all. WITH the flag, the same broken input stops at the first error (exit 3),
# never reaching the second statement. This file's idempotency (safe to re-run
# forever once the constraint exists) was verified the same way, by hand, on a
# clean scratch DB: run twice, second run is a no-op, constraint definition
# matches `CHECK ((sender_id <> receiver_id))` via `pg_get_constraintdef`.
# Source: apps/api/drizzle/manual/2026-08-18_sender_receiver_invariant.sql
SENDER_RECEIVER_INVARIANT_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-18_sender_receiver_invariant.sql"

if [ ! -f "$SENDER_RECEIVER_INVARIANT_FILE" ]; then
  echo "::notice::Sender/receiver invariant DDL file not found at $SENDER_RECEIVER_INVARIANT_FILE — the deployed commit is older than this file (a rollback). Skipping this step."
else
  echo "==> Applying sender/receiver invariant DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$SENDER_RECEIVER_INVARIANT_FILE"
  echo "==> sender/receiver invariant DDL applied successfully"
fi

# ── Step 2ab: SENIOR_INCOME / DROP_INCOME idempotency-key partial unique indexes (idempotent) ──
# backlog 73/A-3 (fix/senior-drop-income-idempotency, security review PR #587):
# `createSeniorIncome`/`createDropIncome` had no idempotency key — a double-click
# / network retry could create a second SENIOR_INCOME/DROP_INCOME row, which an
# ACCOUNTANT could independently validate and bundle into one payout request,
# doubling incomeAmount/payableAmount and the company obligation booked off it.
# Mirrors the ADMIN_INCOME contract (Step 2c above, PR #367, security-review MED-1)
# 1:1: `uq_transactions_senior_income_idempotency_key` /
# `uq_transactions_drop_income_idempotency_key`, two partial unique indexes on
# transactions(idempotency_key) scoped to their own `type`.
#
# UNCONDITIONAL (like Step 2c, not the guarded blocks above): the migration file
# lands in the SAME PR as this wiring, so it is unconditionally present in the
# checkout by construction — no cross-PR merge-order race to guard against.
# Idempotent: ADD COLUMN IF NOT EXISTS (no-op — the shared idempotency_key column
# already exists) + CREATE UNIQUE INDEX IF NOT EXISTS, safe to re-run on repeated
# deploys, same shape as every other index-only DDL file in this job.
# Source: apps/api/drizzle/manual/2026-08-19_senior_drop_income_idempotency_index.sql
SENIOR_DROP_INCOME_IDEMPOTENCY_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-19_senior_drop_income_idempotency_index.sql"

if [ ! -f "$SENIOR_DROP_INCOME_IDEMPOTENCY_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_DROP_INCOME_IDEMPOTENCY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior/drop income idempotency index DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$SENIOR_DROP_INCOME_IDEMPOTENCY_FILE"
echo "==> senior/drop income idempotency index DDL applied successfully"

# ── Step 2ac: pending_obligations.payout_request_id durable payout link (idempotent) ──
# backlog 74/B-1 (fix/settle-payout-link): `settleByAdmin` flips a cascade-
# booked obligation's source IOU row in place and deliberately resets ITS
# `transactions.payout_request_id` to NULL on the flip (task-settle-in-place ADR
# — avoids bleeding a settled row into `autoCreateForPayout`'s aggregation / the
# `findOne` SENIOR_INCOME-by-payoutRequestId enrichment). `pending_obligations`
# never stored `payout_request_id` at all, so the only surviving link after
# settle was the self-referential `closing_transaction_id` — a payout's detail
# read (`findPayoutRequest`) silently dropped a settled obligation from its
# transactions list. This migration adds a SEPARATE, never-reset
# `payout_request_id` column on `pending_obligations`, stamped once at booking
# time (`bookAdminObligations`), plus a backfill for still-PENDING rows.
# Informational only — nothing branches on this column's value the way
# `drop_cascade_origin` does, so no fail-safe-default concern.
#
# UNCONDITIONAL (like Step 2ab/2c above): the migration file lands in the SAME
# PR as this wiring, so it is unconditionally present in the checkout by
# construction — no cross-PR merge-order race to guard against. Idempotent:
# ADD COLUMN IF NOT EXISTS + CREATE INDEX IF NOT EXISTS + a backfill UPDATE that
# only ever touches rows still matching `payout_request_id IS NULL`, safe to
# re-run on every deploy. `-v ON_ERROR_STOP=1` passed explicitly, same as every
# apply step in this job (backlog 141, PR #581's guard verifies this repo-wide).
# Source: apps/api/drizzle/manual/2026-08-21_pending_obligations_payout_request_id.sql
PENDING_OBLIGATIONS_PAYOUT_LINK_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-21_pending_obligations_payout_request_id.sql"

if [ ! -f "$PENDING_OBLIGATIONS_PAYOUT_LINK_FILE" ]; then
  echo "ERROR: DDL file not found at $PENDING_OBLIGATIONS_PAYOUT_LINK_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying pending_obligations payout-link DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$PENDING_OBLIGATIONS_PAYOUT_LINK_FILE"
echo "==> pending_obligations payout-link DDL applied successfully"

# ── Step 2ad: settled-amount snapshot columns on transactions (idempotent) ──
# task-settled-amount-snapshot (Task 1 of the paid-transaction-edit-cascade
# decomposition — docs/architecture/2026-08-22-paid-transaction-edit-cascade.md,
# AC3): adds `transactions.settled_amount` (numeric 18,6, MONOTONIC
# accumulator of every actual payout this row has settled) /
# `settled_currency` (the currency of that accumulator — a DROP
# obligation can settle in a currency other than its own USDT) /
# `settled_share_percent` (a snapshot of whichever share-percent
# column was nulled at THIS flip). Written by `settleByAdmin`
# (pending-settlement.service.ts) at the SAME flip that already
# nulls senior_share_percent/drop_share_percent. Fully additive —
# three new nullable columns, no existing column touched, no
# backfill — same shape as every module-DDL block above (Step
# 2s-2ac). No reader of these columns exists yet (the cascade that
# needs them is a LATER task in the same decomposition) — this
# step alone is safe to ship ahead of that code.
#
# UNCONDITIONAL (like Step 2ab/2ac above): the migration file lands
# in the SAME PR as this wiring, so it is unconditionally present
# in the checkout by construction — no cross-PR merge-order race to
# guard against. Idempotent: ADD COLUMN IF NOT EXISTS × 3, safe to
# re-run on every deploy, forever. `-v ON_ERROR_STOP=1` passed
# explicitly, same as every apply step in this job.
# Source: apps/api/drizzle/manual/2026-08-22_settled_amount_snapshot.sql
SETTLED_AMOUNT_SNAPSHOT_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-22_settled_amount_snapshot.sql"

if [ ! -f "$SETTLED_AMOUNT_SNAPSHOT_FILE" ]; then
  echo "ERROR: DDL file not found at $SETTLED_AMOUNT_SNAPSHOT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying settled-amount snapshot DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$SETTLED_AMOUNT_SNAPSHOT_FILE"
echo "==> settled-amount snapshot DDL applied successfully"

# ── Step 2ae: non_deleted_transactions VIEW re-apply #3 (idempotent, order-dependent on Step 2ad) ──
# Companion step required by Step 2ad's own DDL file header (see
# apps/api/drizzle/manual/2026-08-22_settled_amount_snapshot.sql) —
# same gotcha, same fix, as Step 2z's re-apply after Step 2y
# (2026-08-12_drop_obligation_company_name_snapshot.sql): this is
# the SAME view file Step 2p already applies earlier in this
# script, but that first application ran BEFORE Step 2ad's three
# new columns existed on `transactions`, so `CREATE OR REPLACE
# VIEW ... SELECT *` picked up the OLD column list. Re-applying the
# identical file here, immediately after Step 2ad adds the
# columns, is what closes that gap on THIS deploy rather than the
# next one.
#
# UNCONDITIONAL — Step 2ad above is itself unconditional (this
# migration lands in the same PR), so there is no "skip if the
# column file is absent" branch needed here, unlike Step 2z's
# cross-PR guard.
#
# ORDER-DEPENDENT on Step 2ad immediately above — never reorder
# this step ahead of it. Idempotent otherwise: `CREATE OR REPLACE
# VIEW`, same as Step 2p/2z.
# Source: apps/api/drizzle/manual/2026-08-03_non_deleted_transactions_view.sql
NON_DELETED_TX_VIEW_REAPPLY_3_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-03_non_deleted_transactions_view.sql"

if [ ! -f "$NON_DELETED_TX_VIEW_REAPPLY_3_FILE" ]; then
  echo "::notice::non_deleted_transactions view DDL file not found at $NON_DELETED_TX_VIEW_REAPPLY_3_FILE — unexpected, since Step 2p above already found it. Skipping this step."
else
  echo "==> Re-applying non_deleted_transactions view DDL to pick up settled_amount/settled_currency/settled_share_percent (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$NON_DELETED_TX_VIEW_REAPPLY_3_FILE"
  echo "==> non_deleted_transactions view DDL re-applied successfully"
fi

# ── Step 2af: invoice_signatures voided_at/amount_snapshot/currency_snapshot (idempotent) ──
# task-invoice-signature-integrity (backlog 183, PR #600): a PAID
# transaction's invoice PDF is a legal artifact bound to specific
# bytes and cannot be silently re-rendered when its amount is
# edited. Editing the amount now VOIDS the existing invoice
# (document soft-deleted, invoice_signatures rows stamped
# voided_at — never deleted, an audit trail) instead of
# re-rendering it; a fresh invoice is generated the next time the
# transaction reaches PAID. `voided_at` replaces the blanket
# UNIQUE(transaction_id, signer_role) constraint with a partial
# index scoped to voided_at IS NULL (one ACTIVE signature per
# role, unlimited history). `amount_snapshot`/`currency_snapshot`
# freeze what the counterparty actually signed, so the public
# /verify endpoint never surfaces a live, unconfirmed amount.
#
# UNCONDITIONAL (like Step 2ac/2ab/2c above): the migration file
# lands in the SAME PR as this wiring, so it is unconditionally
# present in the checkout by construction — no cross-PR
# merge-order race to guard against. Idempotent: ADD COLUMN IF
# NOT EXISTS + DROP CONSTRAINT IF EXISTS + CREATE UNIQUE INDEX IF
# NOT EXISTS, safe to re-run on every deploy. `-v ON_ERROR_STOP=1`
# passed explicitly, same as every apply step in this job.
# Source: apps/api/drizzle/manual/2026-08-22_invoice_signature_void_and_snapshot.sql
INVOICE_SIGNATURE_VOID_SNAPSHOT_FILE="/opt/crm/apps/api/drizzle/manual/2026-08-22_invoice_signature_void_and_snapshot.sql"

if [ ! -f "$INVOICE_SIGNATURE_VOID_SNAPSHOT_FILE" ]; then
  echo "ERROR: DDL file not found at $INVOICE_SIGNATURE_VOID_SNAPSHOT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying invoice-signature void/snapshot DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$INVOICE_SIGNATURE_VOID_SNAPSHOT_FILE"
echo "==> invoice-signature void/snapshot DDL applied successfully"

# ── Step 2ag: approvals table + approval_status enum (idempotent) ──
# task-approvals-foundation: the foundation registry for
# "actions touching an employee's money or responsibility do not
# take effect until they agree in the CRM" (see
# docs/superpowers/specs/2026-09-01-notifications-and-confirmations-
# design.md position 3). One brand-new table + one new enum —
# fully additive, no existing table/column touched. Ships empty
# (no caller wires a real subject yet — a later position in the
# same plan), so this apply carries zero data risk on prod.
#
# UNCONDITIONAL (like Step 2af/2ac/2ab above): the migration file
# lands in the SAME branch as this wiring, so it is
# unconditionally present in the checkout by construction — no
# cross-PR merge-order race to guard against. Idempotent: guarded
# `CREATE TYPE` (duplicate_object swallowed) + `CREATE TABLE IF
# NOT EXISTS` + `CREATE INDEX/UNIQUE INDEX IF NOT EXISTS` + guarded
# `ADD CONSTRAINT` DO blocks (duplicate_object swallowed) — safe
# to re-run on every deploy, forever. `-v ON_ERROR_STOP=1` passed
# explicitly, same as every apply step in this job.
# Source: apps/api/drizzle/manual/2026-09-01_approvals.sql
APPROVALS_FOUNDATION_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-01_approvals.sql"

if [ ! -f "$APPROVALS_FOUNDATION_FILE" ]; then
  echo "ERROR: DDL file not found at $APPROVALS_FOUNDATION_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying approvals foundation DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$APPROVALS_FOUNDATION_FILE"
echo "==> approvals foundation DDL applied successfully"

# ── Step 2ah: projects.status column + visible_projects view (idempotent) ──
# task-project-draft-status: position 4 of
# docs/superpowers/specs/2026-09-01-notifications-and-confirmations-
# design.md §4.2/§6 — a project starts DRAFT and only becomes ACTIVE
# once every invited approver confirms. Additive NOT NULL column
# with DEFAULT 'ACTIVE' — every pre-existing project backfills
# atomically as part of the ADD COLUMN statement (no separate
# per-row UPDATE, so there is no partial-success state to guard
# against), plus a CREATE OR REPLACE VIEW. Zero data risk.
#
# UNCONDITIONAL (like Step 2ag/2af/2ac above): the migration file
# lands in the SAME branch as this wiring, so it is
# unconditionally present in the checkout by construction — no
# cross-PR merge-order race to guard against. Idempotent: guarded
# `CREATE TYPE` (duplicate_object swallowed) + `ADD COLUMN IF NOT
# EXISTS` (native Postgres syntax) + `CREATE OR REPLACE VIEW` —
# safe to re-run on every deploy, forever. `-v ON_ERROR_STOP=1`
# passed explicitly, same as every apply step in this job — this
# migration's own VERIFY block (see the .sql file) additionally
# checks the post-migration row counts by hand; that check is not
# automated here because the same "no per-row failure mode"
# property that makes automation unnecessary is what this comment
# is documenting.
# Source: apps/api/drizzle/manual/2026-09-02_project_status.sql
PROJECT_STATUS_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-02_project_status.sql"

if [ ! -f "$PROJECT_STATUS_FILE" ]; then
  echo "ERROR: DDL file not found at $PROJECT_STATUS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/ /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying project status DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$PROJECT_STATUS_FILE"
echo "==> project status DDL applied successfully"

# Source: apps/api/drizzle/manual/2026-09-01_user_emails.sql
USER_EMAILS_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-01_user_emails.sql"

if [ ! -f "$USER_EMAILS_FILE" ]; then
  echo "ERROR: DDL file not found at $USER_EMAILS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying user_emails DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$USER_EMAILS_FILE"
echo "==> user_emails DDL applied successfully"

# ── task-user-emails-invite: user_email_invites table + user_emails.google_id column ──
# PR #623 position 2 continued (spec-reviewer SPEC-H-1): PERSONAL
# rows could never actually become a login method — this table +
# column are what let the invite-accept branch of
# GET /api/auth/google/callback set `can_login = true`. Pure
# additive (nullable column, brand-new table) — no backfill, no
# fail-loud verify block needed (see the file's own header).
# Source: apps/api/drizzle/manual/2026-09-02_user_email_invites.sql
USER_EMAIL_INVITES_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-02_user_email_invites.sql"

if [ ! -f "$USER_EMAIL_INVITES_FILE" ]; then
  echo "ERROR: DDL file not found at $USER_EMAIL_INVITES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying user_email_invites DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$USER_EMAIL_INVITES_FILE"
echo "==> user_email_invites DDL applied successfully"

# ── task-pending-share: pending senior share columns (idempotent) ──
# task-pending-share (position 5, design spec §4.3): two additive
# nullable columns — a proposed new SENIOR share % (project
# override OR the person's own base default) sits next to the
# active column while the affected senior has not yet confirmed
# it. Zero data risk: nothing currently running reads either
# column yet. Idempotent: `ADD COLUMN IF NOT EXISTS` (native
# Postgres syntax) — safe to re-run on every deploy, forever.
# `-v ON_ERROR_STOP=1` passed explicitly, same as every apply
# step in this job.
# Source: apps/api/drizzle/manual/2026-09-03_pending_senior_share.sql
PENDING_SENIOR_SHARE_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-03_pending_senior_share.sql"

if [ ! -f "$PENDING_SENIOR_SHARE_FILE" ]; then
  echo "ERROR: DDL file not found at $PENDING_SENIOR_SHARE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying pending senior share DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$PENDING_SENIOR_SHARE_FILE"
echo "==> pending senior share DDL applied successfully"

# ── task-648-fix-round-1 (SR-H-1): approval_status + CANCELLED ──
# One new enum value on the existing `approval_status` type — no
# column/table touched, nothing reads it until this same PR's
# code ships. Idempotent: `ALTER TYPE … ADD VALUE IF NOT EXISTS`
# — safe to re-run on every deploy, forever.
# Source: apps/api/drizzle/manual/2026-09-04_approval_status_cancelled.sql
APPROVAL_STATUS_CANCELLED_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-04_approval_status_cancelled.sql"

if [ ! -f "$APPROVAL_STATUS_CANCELLED_FILE" ]; then
  echo "ERROR: DDL file not found at $APPROVAL_STATUS_CANCELLED_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying approval_status CANCELLED DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$APPROVAL_STATUS_CANCELLED_FILE"
echo "==> approval_status CANCELLED DDL applied successfully"

# ── task-notification-types-producers: notification subjects ──
# Five additive nullable columns + one PARTIAL unique index on
# `notifications`. No backfill, no rewrite: the three pre-existing
# notification types keep NULL in every new column, which is the
# correct historical fact. Idempotent: `ADD COLUMN IF NOT EXISTS`
# + `CREATE UNIQUE INDEX IF NOT EXISTS` — safe to re-run forever.
# Source: apps/api/drizzle/manual/2026-09-07_notification_subjects.sql
NOTIFICATION_SUBJECTS_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-07_notification_subjects.sql"

if [ ! -f "$NOTIFICATION_SUBJECTS_FILE" ]; then
  echo "ERROR: DDL file not found at $NOTIFICATION_SUBJECTS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying notification subject columns DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$NOTIFICATION_SUBJECTS_FILE"
echo "==> notification subject columns DDL applied successfully"

# ── task-notification-email-delivery: email outbox ──
# A NEW table plus its enum type and two indexes. Nothing is
# backfilled and no deployed code touches it until this PR's image
# ships. Idempotent: `CREATE TABLE IF NOT EXISTS` +
# `CREATE INDEX IF NOT EXISTS` + a DO-block guard on the enum
# (Postgres has no `CREATE TYPE IF NOT EXISTS`) — safe to re-run
# forever.
# Source: apps/api/drizzle/manual/2026-09-12_notification_emails.sql
NOTIFICATION_EMAILS_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-12_notification_emails.sql"

if [ ! -f "$NOTIFICATION_EMAILS_FILE" ]; then
  echo "ERROR: DDL file not found at $NOTIFICATION_EMAILS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying notification email outbox DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$NOTIFICATION_EMAILS_FILE"
echo "==> notification email outbox DDL applied successfully"

# ── task-notification-email-delivery: channel preferences ──
# A NEW table holding only the DEVIATION from the default (absence
# of a row means "email on"). Nothing backfilled. Idempotent:
# `CREATE TABLE IF NOT EXISTS` + `CREATE UNIQUE INDEX IF NOT
# EXISTS`.
# Source: apps/api/drizzle/manual/2026-09-12_notification_preferences.sql
NOTIFICATION_PREFERENCES_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-12_notification_preferences.sql"

if [ ! -f "$NOTIFICATION_PREFERENCES_FILE" ]; then
  echo "ERROR: DDL file not found at $NOTIFICATION_PREFERENCES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying notification preferences DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$NOTIFICATION_PREFERENCES_FILE"
echo "==> notification preferences DDL applied successfully"

# ── task-notifications-followups-api: STALE skip reason ──
# One new enum label on `notification_email_skip_reason`. No new
# column, no new table. Idempotent: `ALTER TYPE … ADD VALUE IF NOT
# EXISTS` — safe to re-run forever.
# Source: apps/api/drizzle/manual/2026-09-19_notification_email_skip_stale.sql
NOTIFICATION_EMAIL_SKIP_STALE_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-19_notification_email_skip_stale.sql"

if [ ! -f "$NOTIFICATION_EMAIL_SKIP_STALE_FILE" ]; then
  echo "ERROR: DDL file not found at $NOTIFICATION_EMAIL_SKIP_STALE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying notification email STALE skip reason DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$NOTIFICATION_EMAIL_SKIP_STALE_FILE"
echo "==> notification email STALE skip reason DDL applied successfully"

# ── task-i18n-stage2 (Task 3, §4.1): interface language per user ──
# ONE new column (`locale`) backed by a NEW two-value enum
# (`user_locale`) on `users`. Idempotent: the enum guard checks
# `pg_type` first, the column uses `ADD COLUMN IF NOT EXISTS`.
# Source: apps/api/drizzle/manual/2026-09-20_user_locale.sql
USER_LOCALE_FILE="/opt/crm/apps/api/drizzle/manual/2026-09-20_user_locale.sql"

if [ ! -f "$USER_LOCALE_FILE" ]; then
  echo "ERROR: DDL file not found at $USER_LOCALE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying user locale DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$USER_LOCALE_FILE"
echo "==> user locale DDL applied successfully"

# ── server-text PR3: company-account counterparty label → COMPANY code ──
# Idempotent data migration; fails loud (RAISE EXCEPTION under
# ON_ERROR_STOP=1) if any row still carries the old prose marker.
# Source: apps/api/drizzle/manual/2026-10-03_company_account_label_code.sql
COMPANY_LABEL_CODE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-03_company_account_label_code.sql"

if [ ! -f "$COMPANY_LABEL_CODE_FILE" ]; then
  echo "ERROR: migration file not found at $COMPANY_LABEL_CODE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying company-account label code migration (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$COMPANY_LABEL_CODE_FILE"
echo "==> company-account label code migration applied successfully"

# ── vacancy sourcing v1: schema DDL ──
# Source: apps/api/drizzle/manual/2026-10-05_vacancy_sourcing_schema.sql
VACANCY_SCHEMA_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-05_vacancy_sourcing_schema.sql"

if [ ! -f "$VACANCY_SCHEMA_FILE" ]; then
  echo "ERROR: DDL file not found at $VACANCY_SCHEMA_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying vacancy sourcing schema DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$VACANCY_SCHEMA_FILE"
echo "==> vacancy sourcing schema DDL applied successfully"

# ── vacancy sourcing v1: sources seed ──
# Source: apps/api/drizzle/manual/2026-10-05_vacancy_sources_seed.sql
VACANCY_SEED_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-05_vacancy_sources_seed.sql"

if [ ! -f "$VACANCY_SEED_FILE" ]; then
  echo "ERROR: DDL file not found at $VACANCY_SEED_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying vacancy sourcing sources seed (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$VACANCY_SEED_FILE"
echo "==> vacancy sourcing sources seed applied successfully"

# ── meeting recorder integration DDL ──
# Source: apps/api/drizzle/manual/2026-10-07_meeting_recorder_integration.sql
MEETING_RECORDER_INTEGRATION_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-07_meeting_recorder_integration.sql"

if [ ! -f "$MEETING_RECORDER_INTEGRATION_FILE" ]; then
  echo "ERROR: DDL file not found at $MEETING_RECORDER_INTEGRATION_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying meeting recorder integration DDL — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$MEETING_RECORDER_INTEGRATION_FILE"
echo "==> meeting recorder integration DDL applied successfully"

# ── interviews: meeting-recorder auto-match key (retro review of PR #865) ──
# MUST run after the meeting recorder integration DDL above (it widens the audit-log
# CHECK and adds a column to the table that file creates) and BEFORE the API swap:
# the new API reads interviews.call_meet_code / scheduled_at / match_key_changed_at.
# Backward-compatible with the running API (new columns are generated or defaulted;
# the CHECK only widens). Idempotent: columns/index are IF NOT EXISTS, the CHECK is
# dropped and re-added every run so it converges on the file's definition.
# Source: apps/api/drizzle/manual/2026-10-22_interviews_call_meet_code.sql
INTERVIEWS_CALL_MEET_CODE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-22_interviews_call_meet_code.sql"

if [ ! -f "$INTERVIEWS_CALL_MEET_CODE_FILE" ]; then
  echo "ERROR: DDL file not found at $INTERVIEWS_CALL_MEET_CODE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying interviews auto-match key DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$INTERVIEWS_CALL_MEET_CODE_FILE"
echo "==> interviews auto-match key DDL applied successfully"

# ── salary creation intent DDL (PR #868) ──
# Backward-compatible: adds nullable replay metadata and its immutability
# trigger before the updated API starts using it. Idempotent (IF NOT EXISTS,
# CREATE OR REPLACE, DROP TRIGGER IF EXISTS). Applied BEFORE the privilege
# grants below, like every other file that alters a relation.
# Source: apps/api/drizzle/manual/2026-10-10_salary_creation_intent.sql
SALARY_CREATION_INTENT_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-10_salary_creation_intent.sql"

if [ ! -f "$SALARY_CREATION_INTENT_FILE" ]; then
  echo "ERROR: DDL file not found at $SALARY_CREATION_INTENT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying salary creation intent DDL — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$SALARY_CREATION_INTENT_FILE"
echo "==> salary creation intent DDL applied successfully"

# ── meeting recorder media DDL: additive; depends on Phase 1 above ──
# Source: apps/api/drizzle/manual/2026-10-08_meeting_recorder_media.sql
MEETING_RECORDER_MEDIA_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-08_meeting_recorder_media.sql"

if [ ! -f "$MEETING_RECORDER_MEDIA_FILE" ]; then
  echo "ERROR: DDL file not found at $MEETING_RECORDER_MEDIA_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying meeting recorder media DDL — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$MEETING_RECORDER_MEDIA_FILE"
echo "==> meeting recorder media DDL applied successfully"

# ── meeting recorder media purge state (PR #869; idempotent, rollback-safe) ──
# Source: apps/api/drizzle/manual/2026-10-24_meeting_recorder_media_purge.sql
# copy-compose checks for this file in the rollback-target checkout before SCP.
# A rollback target predating PR #869 therefore legitimately leaves it absent;
# notice-skip that case instead of turning an older target into a deep deploy
# failure. On current deploys the file is present, copied, and applied here
# immediately after the base 2026-10-08 meeting-recorder media migration.
MEETING_RECORDER_MEDIA_PURGE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-24_meeting_recorder_media_purge.sql"

if [ ! -f "$MEETING_RECORDER_MEDIA_PURGE_FILE" ]; then
  echo "::notice::Meeting recorder media purge DDL file not found at $MEETING_RECORDER_MEDIA_PURGE_FILE — rollback target predates PR #869 purge state. Skipping this step."
else
  echo "==> Applying meeting recorder media purge DDL (idempotent) — user=${PGUSER} db=${PGDB}"
  docker compose \
    -f docker-compose.prod.yml \
    -f docker-compose.ghcr.yml \
    --env-file .env.production \
    exec -T postgres \
    psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
    < "$MEETING_RECORDER_MEDIA_PURGE_FILE"
  echo "==> meeting recorder media purge DDL applied successfully"
fi

# ── multipart salary: PREPARE while the previous API may still serve ──
# Applied here, BEFORE the privilege grants below, so the relation it creates
# (salary_month_initializations) is covered by them on a fresh database.
# Adds salary_origin + the durable cron marker and backfills existing
# salary months, but DELIBERATELY keeps uq_transactions_salary_receiver_month.
# The previous API still uses that unique index as its ON CONFLICT
# arbiter. The breaking index replacement happens only after Step 3
# has swapped in the new API image.
MULTIPART_SALARY_PREPARE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-04_multiple_salary_transactions_prepare.sql"

if [ ! -f "$MULTIPART_SALARY_PREPARE_FILE" ]; then
  echo "ERROR: migration file not found at $MULTIPART_SALARY_PREPARE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Preparing multipart salary schema (backward-compatible) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$MULTIPART_SALARY_PREPARE_FILE"
echo "==> multipart salary prepare migration applied successfully"

# ── job opportunities store: part 1 (enum types, tables, job_sources extension, FKs) ──
# MUST run strictly before part 2 (the indexes reference these tables).
# Bare `psql -v ON_ERROR_STOP=1 < file` (no `-1`): statement-level autocommit.

# Source: apps/api/drizzle/manual/2026-10-17_job_opportunities_store.sql
JOB_OPPORTUNITIES_STORE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-17_job_opportunities_store.sql"

if [ ! -f "$JOB_OPPORTUNITIES_STORE_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITIES_STORE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunities store DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_OPPORTUNITIES_STORE_FILE"
echo "==> job opportunities store DDL applied successfully"

# ── job_queue_actions: REASON_REDACTED evidence rows (r5 Task 1.4b-ii) ──
# MUST run after store part 1, which creates the type, the table and the two CHECKs
# this file alters, and BEFORE the grants block below, so that no grant naming the
# new column can precede the column. Idempotent: the enum value and the column are
# `IF NOT EXISTS`; the two CHECKs are dropped and re-added every deploy, which is
# what makes them CONVERGE on the definition in the file — part 1's name-keyed
# `duplicate_object` guard cannot, and `drizzle-kit push` does not detect a changed
# CHECK under an unchanged name either.
# Bare `psql -v ON_ERROR_STOP=1 < file` (NO `-1`): a new enum value cannot be USED in
# the transaction that added it, and the CHECK predicates name it as a literal.

# Source: apps/api/drizzle/manual/2026-10-21_job_queue_reason_redacted.sql
JOB_QUEUE_REASON_REDACTED_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-21_job_queue_reason_redacted.sql"

if [ ! -f "$JOB_QUEUE_REASON_REDACTED_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_QUEUE_REASON_REDACTED_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job queue REASON_REDACTED forward DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_QUEUE_REASON_REDACTED_FILE"
echo "==> job queue REASON_REDACTED forward DDL applied successfully"

# ── job_queue_actions: the reason redaction becomes callable (r5 Task 1.4b-iii) ──
# ORDER IS PART OF THE SAFETY PROPERTY, not housekeeping. MUST run after the
# REASON_REDACTED file above (the enum value and CHECK branches the evidence row needs)
# and BEFORE the grants block below. This file drops the old two-argument redaction
# function (which redacts WITHOUT writing an evidence row) and creates the three-argument
# one that writes it, in one transaction. The grants block is what gives
# crm_retention_owner `UPDATE (reason)` and `INSERT`; applied before this file, the OLD
# function could use them to redact with no audit trace. Under `set -euo pipefail` a
# failure here stops the script before the grants block, so the grant cannot land in a
# deploy where this file did not. Also carries ck_job_queue_actions_redaction_reason_null
# (SR-M-5), which store part 1's CREATE TABLE IF NOT EXISTS cannot add to a deployed table.
# The file has its own BEGIN/COMMIT; idempotent; re-applied on every deploy.

# Source: apps/api/drizzle/manual/2026-10-22_job_queue_redaction_callable.sql
JOB_QUEUE_REDACTION_CALLABLE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-22_job_queue_redaction_callable.sql"

if [ ! -f "$JOB_QUEUE_REDACTION_CALLABLE_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_QUEUE_REDACTION_CALLABLE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job queue redaction-callable upgrade DDL (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_QUEUE_REDACTION_CALLABLE_FILE"
echo "==> job queue redaction-callable upgrade DDL applied successfully"

# ── job collection runs: single flight per source and per account (r5 Task 2.5 T1 + T1b) ──
# Adds job_collection_runs.account_key (NOT NULL), its format CHECK and two partial unique
# indexes. MUST run after store part 1 above, which creates job_collection_runs and
# job_account_meters (the backfill reads the meters), and BEFORE the grants block below and
# both privileges-check runs. Creates no relation, grants nothing. Its header also names
# store part 2 (the CONCURRENTLY indexes, applied after the grants below) as a predecessor;
# that is the table's neighbour index, not a dependency, and the deploy order here was
# proven on a scratch database (fresh and converged) in the wiring PR.
# `--single-transaction` is REQUIRED (backlog 337): the file is built for one transaction
# (no CONCURRENTLY, no BEGIN/COMMIT of its own), and its final check RAISEs when the end
# state is not the intended one; in one transaction that rolls every step back instead of
# leaving the column added behind a loud failure. Meant to be applied ONCE: a re-run on a
# converged database runs no DDL and takes no lock that conflicts with DML, but its momentary
# ACCESS SHARE can queue behind a pending ACCESS EXCLUSIVE request from another session and
# fail this step after `lock_timeout` (10s) — see docs/runbooks/deployment.md §9.
# check-prod-ddl-wiring.py fails CI if this psql call loses the flag.

# Source: apps/api/drizzle/manual/2026-10-24_job_run_single_flight.sql
JOB_RUN_SINGLE_FLIGHT_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-24_job_run_single_flight.sql"

if [ ! -f "$JOB_RUN_SINGLE_FLIGHT_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_RUN_SINGLE_FLIGHT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job collection runs single-flight DDL (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_RUN_SINGLE_FLIGHT_FILE"
echo "==> job collection runs single-flight DDL applied successfully"

# ── job sources: typed manifest forward seed delta (r5 Task 3.7; backlog 337) ──
# ORDER IS LOAD-BEARING. MUST run after store part 1 above: the delta writes
# job_sources.manifest_id / namespace / config_version / readiness, columns that file adds.
# The 2026-10-05 seed runs far above the store block, so "right after the seed" is the
# WRONG place and dies with: column "manifest_id" does not exist. Before the grants block
# below, because the delta creates (and drops) session TEMP tables, which the
# GRANTS-AFTER-CREATORS invariant of check-prod-ddl-wiring.py counts as relation creation.
# Every row it inserts is DISABLED (enabled = false).
# `--single-transaction` is REQUIRED (backlog 337): the delta ends in a RAISE when a
# manifest entry still has no row (an operator-made row of the same (type, config)
# swallowed the insert). Without the flag steps 1-3 would commit and step 4 never run; with
# it the whole delta rolls back. A PERMANENT collision of that kind fails EVERY deploy here
# until the row is claimed or retired by hand: docs/runbooks/deployment.md §9 says how.
# check-prod-ddl-wiring.py fails CI if this psql call loses the flag.
#
# Package B (r5 Task 2.5 T8) inserts its two files directly below this block and above the
# grants: 2026-10-24_job_source_hosts.sql, then 2026-10-24_job_sources_host_keys.sql (which
# needs both the hosts column and this delta's manifest_id).

# Source: apps/api/drizzle/manual/2026-10-24_job_sources_manifest_delta.sql
JOB_SOURCES_MANIFEST_DELTA_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-24_job_sources_manifest_delta.sql"

if [ ! -f "$JOB_SOURCES_MANIFEST_DELTA_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_SOURCES_MANIFEST_DELTA_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job sources manifest seed delta (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_SOURCES_MANIFEST_DELTA_FILE"
echo "==> job sources manifest seed delta applied successfully"

# ── job source hosts and host keys (r5 Task 2.5 T8) ──
# Hosts first: the host-keys file needs job_source_hosts and this delta's manifest_id.
# job_source_hosts.sql creates a table, so it MUST stay above the grants below
# (check-prod-ddl-wiring.py GRANTS-AFTER-CREATORS). Both run in one transaction each.
# Source: apps/api/drizzle/manual/2026-10-24_job_source_hosts.sql
JOB_SOURCE_HOSTS_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-24_job_source_hosts.sql"

if [ ! -f "$JOB_SOURCE_HOSTS_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_SOURCE_HOSTS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job source hosts (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_SOURCE_HOSTS_FILE"
echo "==> job source hosts applied successfully"

# Source: apps/api/drizzle/manual/2026-10-24_job_sources_host_keys.sql
JOB_SOURCES_HOST_KEYS_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-24_job_sources_host_keys.sql"

if [ ! -f "$JOB_SOURCES_HOST_KEYS_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_SOURCES_HOST_KEYS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job sources host keys (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_SOURCES_HOST_KEYS_FILE"
echo "==> job sources host keys applied successfully"

# Source: apps/api/drizzle/manual/2026-10-25_job_record_store.sql
# Creates the 3 record-store tables; MUST precede the grants file below (its privileges
# check requires them).
JOB_RECORD_STORE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-25_job_record_store.sql"

if [ ! -f "$JOB_RECORD_STORE_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_RECORD_STORE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job record store (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_RECORD_STORE_FILE"
echo "==> job record store applied successfully"

# The one-time tx_date Kyiv backfill (backlog 338) was applied on production 2026-10-26 and
# de-wired; it is listed in KNOWN_NOT_WIRED. Its backup table stays (privilege class E).

# ── transactions.tx_date NOT NULL (backlog 338, final step, owner-approved 2026-10-26) ──
# Permanent constraint, PERMANENTLY wired: idempotent (already NOT NULL -> NOTICE, no write),
# so every deploy re-asserts it. Fail-loud: any NULL tx_date RAISES and stops the deploy
# here, before the container swap, while the old API keeps serving. Creates no relation.
# lock_timeout 10s (in the file): a lock held by the old API fails this step (55P03)
# instead of queueing every query on transactions; nothing changed, retry the deploy.
# Rollback of the schema: ALTER TABLE public.transactions ALTER COLUMN tx_date DROP NOT NULL;
# Source: apps/api/drizzle/manual/2026-10-27_transactions_tx_date_not_null.sql
TX_DATE_NOT_NULL_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-27_transactions_tx_date_not_null.sql"

if [ ! -f "$TX_DATE_NOT_NULL_FILE" ]; then
  echo "ERROR: DDL file not found at $TX_DATE_NOT_NULL_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying transactions.tx_date NOT NULL (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TX_DATE_NOT_NULL_FILE"
echo "==> transactions.tx_date NOT NULL applied successfully"

# Source: apps/api/drizzle/manual/2026-10-31_job_bridge_deliveries.sql
# Creates the DOU bridge delivery ledger (Task 4.6 S6f); MUST precede the grants file below
# (its privileges check now requires the table). The feature stays dark: JOB_QUEUE_BRIDGE_ENABLED
# is default OFF.
JOB_BRIDGE_DELIVERIES_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-31_job_bridge_deliveries.sql"

if [ ! -f "$JOB_BRIDGE_DELIVERIES_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_BRIDGE_DELIVERIES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job bridge deliveries (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_BRIDGE_DELIVERIES_FILE"
echo "==> job bridge deliveries applied successfully"

# Source: apps/api/drizzle/manual/2026-11-01_job_source_record_inventory_misses.sql
# Creates the D4 missing-inventory counter (Task 4.6 S8a); MUST precede the grants file below
# (its privileges check now requires the table) and follow the record store (FK). The feature
# stays dark: JOB_AVAILABILITY_RECONCILE_ENABLED is default OFF.
JOB_INVENTORY_MISSES_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-01_job_source_record_inventory_misses.sql"

if [ ! -f "$JOB_INVENTORY_MISSES_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_INVENTORY_MISSES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job inventory misses (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_INVENTORY_MISSES_FILE"
echo "==> job inventory misses applied successfully"

# Source: apps/api/drizzle/manual/2026-11-02_job_source_records_source_id.sql
# Adds job_source_records.source_id + ON DELETE SET NULL FK + index and backfills existing rows (SR-H-2,
# PR #1227). The writer INSERTs source_id, so the column must exist in prod when the new image
# ships. Creates no grantable relation (ALTER + index on an already-granted table), so it grants
# nothing and may sit either side of the grants file; applied here after the record store.
JOB_SOURCE_ID_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-02_job_source_records_source_id.sql"

if [ ! -f "$JOB_SOURCE_ID_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_SOURCE_ID_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job source record source_id (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_SOURCE_ID_FILE"
echo "==> job source record source_id applied successfully"

# Source: apps/api/drizzle/manual/2026-10-31_job_run_metrics_slowdown.sql
# Run-metrics columns on job_collection_runs + job_sources.slowdown_level (backlog 434: the health
# tick failed in prod on the missing bytes_read). ALTERs of granted tables; creates no relation.
JOB_RUN_METRICS_SLOWDOWN_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-31_job_run_metrics_slowdown.sql"

if [ ! -f "$JOB_RUN_METRICS_SLOWDOWN_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_RUN_METRICS_SLOWDOWN_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job run metrics slowdown (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_RUN_METRICS_SLOWDOWN_FILE"
echo "==> job run metrics slowdown applied successfully"

# Source: apps/api/drizzle/manual/2026-10-31_job_source_health_events.sql
# Creates the append-only job_source_health_events table (A-log: SELECT, INSERT, never class B).
# MUST precede the grants file: its grant is unconditional and fails on a missing table.
JOB_SOURCE_HEALTH_EVENTS_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-31_job_source_health_events.sql"

if [ ! -f "$JOB_SOURCE_HEALTH_EVENTS_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_SOURCE_HEALTH_EVENTS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job source health events (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_SOURCE_HEALTH_EVENTS_FILE"
echo "==> job source health events applied successfully"

# Source: apps/api/drizzle/manual/2026-11-02_job_sources_inventory_uniqueness.sql
# Unique ATS (type, namespace) index + non-empty namespace CHECK on job_sources. Fails the deploy
# loudly (inside its transaction) on a duplicate or empty ATS namespace; audit prod first (runbook).
JOB_SOURCES_INVENTORY_UNIQUENESS_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-02_job_sources_inventory_uniqueness.sql"

if [ ! -f "$JOB_SOURCES_INVENTORY_UNIQUENESS_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_SOURCES_INVENTORY_UNIQUENESS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job sources inventory uniqueness (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_SOURCES_INVENTORY_UNIQUENESS_FILE"
echo "==> job sources inventory uniqueness applied successfully"

# Source: apps/api/drizzle/manual/2026-11-04_job_queue_submissions_per_senior.sql
# job_queue_assignments.senior_id + FK, UNIQUE(opportunity_id) widened to (opportunity_id, senior_id).
# Already present in prod (hand-applied); the guarded re-apply is a no-op. Creates no relation.
JOB_QUEUE_SUBMISSIONS_PER_SENIOR_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-04_job_queue_submissions_per_senior.sql"

if [ ! -f "$JOB_QUEUE_SUBMISSIONS_PER_SENIOR_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_QUEUE_SUBMISSIONS_PER_SENIOR_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job queue submissions per senior (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_QUEUE_SUBMISSIONS_PER_SENIOR_FILE"
echo "==> job queue submissions per senior applied successfully"

# Source: apps/api/drizzle/manual/2026-11-04_job_opportunities_evaluation_verdict.sql
# job_opportunity_verdict enum + evaluation columns on job_opportunities. Already present in prod
# (hand-applied); the guarded re-apply is a no-op. Creates no relation.
JOB_OPPORTUNITIES_EVALUATION_VERDICT_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-04_job_opportunities_evaluation_verdict.sql"

if [ ! -f "$JOB_OPPORTUNITIES_EVALUATION_VERDICT_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITIES_EVALUATION_VERDICT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunities evaluation verdict (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_OPPORTUNITIES_EVALUATION_VERDICT_FILE"
echo "==> job opportunities evaluation verdict applied successfully"

# Source: apps/api/drizzle/manual/2026-11-05_job_opportunities_role_family.sql
# job_opportunities.role_family + bounded CHECK. Already present in prod (hand-applied); the
# guarded re-apply is a no-op. Creates no relation.
JOB_OPPORTUNITIES_ROLE_FAMILY_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-05_job_opportunities_role_family.sql"

if [ ! -f "$JOB_OPPORTUNITIES_ROLE_FAMILY_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITIES_ROLE_FAMILY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunities role family (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_OPPORTUNITIES_ROLE_FAMILY_FILE"
echo "==> job opportunities role family applied successfully"

# Source: apps/api/drizzle/manual/2026-11-05_job_opportunities_manual_team.sql
# job_opportunities.manual_team_id + job_queue_assignments.resume_id with FKs. Already present in
# prod (hand-applied); the guarded re-apply is a no-op. Creates no relation.
JOB_OPPORTUNITIES_MANUAL_TEAM_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-05_job_opportunities_manual_team.sql"

if [ ! -f "$JOB_OPPORTUNITIES_MANUAL_TEAM_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITIES_MANUAL_TEAM_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunities manual team (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_OPPORTUNITIES_MANUAL_TEAM_FILE"
echo "==> job opportunities manual team applied successfully"

# Source: apps/api/drizzle/manual/2026-11-06_job_model_health.sql
# Creates job_model_route_daily + job_model_health_flags (class A) and, on an existing database,
# widens their route and flag CHECKs in place (re-runnable, widening only). MUST precede the grants
# file: their grants are unconditional and fail on a missing table.
JOB_MODEL_HEALTH_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-06_job_model_health.sql"

if [ ! -f "$JOB_MODEL_HEALTH_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_MODEL_HEALTH_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job model health (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_MODEL_HEALTH_FILE"
echo "==> job model health applied successfully"

# Source: apps/api/drizzle/manual/2026-11-14_senior_availability.sql
# Creates senior_availability (class A). MUST precede the grants file:
# its grants are unconditional and fail on a missing table.
SENIOR_AVAILABILITY_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-14_senior_availability.sql"

if [ ! -f "$SENIOR_AVAILABILITY_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_AVAILABILITY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior availability (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$SENIOR_AVAILABILITY_FILE"
echo "==> senior availability applied successfully"

# Source: apps/api/drizzle/manual/2026-11-11_senior_resumes_verification.sql
# Adds the verified-base-resume columns (facts, verification_*, verified_*, staged_*) and the
# resume_verification_status enum to senior_resumes. Every senior-resume read and the extraction
# cron select these columns, so they MUST exist before the container swap below, or the new image
# answers 500 on the whole resume surface. Needs senior_resumes and users (FK); additive and
# re-runnable (guarded CREATE TYPE, ADD COLUMN IF NOT EXISTS, guarded constraint). Creates no
# relation, so it grants nothing; applied before the grants file. One transaction: the file uses
# SET LOCAL lock_timeout, which only takes effect inside a transaction.
SENIOR_RESUMES_VERIFICATION_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-11_senior_resumes_verification.sql"

if [ ! -f "$SENIOR_RESUMES_VERIFICATION_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_RESUMES_VERIFICATION_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior resumes verification (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$SENIOR_RESUMES_VERIFICATION_FILE"
echo "==> senior resumes verification applied successfully"

# Source: apps/api/drizzle/manual/2026-11-16_senior_resumes_recheck_needed.sql
# Adds recheck_needed_at to senior_resumes. Every senior-resume read selects this column, so it
# MUST exist before the container swap below, or the new image answers 500 on the whole resume
# surface. Needs 2026-11-11_senior_resumes_verification.sql applied first (same table, same deploy
# step); additive and re-runnable (ADD COLUMN IF NOT EXISTS). Creates no relation, so it grants
# nothing; applied before the grants file. One transaction: the file uses SET LOCAL lock_timeout,
# which only takes effect inside a transaction.
SENIOR_RESUMES_RECHECK_NEEDED_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-16_senior_resumes_recheck_needed.sql"

if [ ! -f "$SENIOR_RESUMES_RECHECK_NEEDED_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_RESUMES_RECHECK_NEEDED_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior resumes recheck needed (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$SENIOR_RESUMES_RECHECK_NEEDED_FILE"
echo "==> senior resumes recheck needed applied successfully"

# Source: apps/api/drizzle/manual/2026-11-24_senior_resumes_header.sql
# Adds header (HR's overrides of the resume PDF header) to senior_resumes. Every senior-resume read
# selects this column, so it MUST exist before the container swap below. Needs the recheck-needed
# file above applied first (same table); additive and re-runnable (ADD COLUMN IF NOT EXISTS).
# Creates no relation, so it grants nothing. One transaction: the file uses SET LOCAL lock_timeout.
SENIOR_RESUMES_HEADER_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-24_senior_resumes_header.sql"

if [ ! -f "$SENIOR_RESUMES_HEADER_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_RESUMES_HEADER_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior resumes header (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose   -f docker-compose.prod.yml   -f docker-compose.ghcr.yml   --env-file .env.production   exec -T postgres   psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction   < "$SENIOR_RESUMES_HEADER_FILE"
echo "==> senior resumes header applied successfully"

# Source: apps/api/drizzle/manual/2026-11-17_technical_roles.sql
# Adds users.technical_roles and the job_opportunities role columns (technical_roles, role_status,
# role_classifier_version) plus their GIN index, and creates job_role_classifications (class A).
# The new image selects these columns, so they MUST exist before the container swap below. MUST
# precede the grants file: its grants name job_role_classifications and fail on a missing table.
# Needs users and job_opportunities (created far above); additive and re-runnable (IF NOT EXISTS,
# guarded constraints). One transaction: the file uses SET LOCAL lock_timeout, which only takes
# effect inside a transaction.
TECHNICAL_ROLES_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-17_technical_roles.sql"

if [ ! -f "$TECHNICAL_ROLES_FILE" ]; then
  echo "ERROR: DDL file not found at $TECHNICAL_ROLES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying technical roles (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TECHNICAL_ROLES_FILE"
echo "==> technical roles applied successfully"

# Source: apps/api/drizzle/manual/2026-11-18_job_opportunities_role_pending_index.sql
# Creates idx_job_opportunities_role_pending, the partial index the role-AI candidate scan reads
# (WHERE role_status = 'PENDING' ORDER BY last_observed_at DESC, id LIMIT n).
# MUST follow the technical roles file above: that one adds the job_opportunities.role_status column
# this index's predicate reads, so applied earlier this file fails with 42703 (undefined_column).
# Creates an index and no relation, so it needs no position relative to the grants file. It is
# applied before the container swap because the new image's role-AI pass reads the index; being only
# an index, a deploy that applied it late would be slow, never wrong. One transaction: the file uses
# SET LOCAL lock_timeout, which only takes effect inside a transaction — so this file must NOT be
# moved into the CONCURRENTLY group below, where psql runs without --single-transaction.
# Re-runnable (IF NOT EXISTS).
ROLE_PENDING_INDEX_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-18_job_opportunities_role_pending_index.sql"

if [ ! -f "$ROLE_PENDING_INDEX_FILE" ]; then
  echo "ERROR: DDL file not found at $ROLE_PENDING_INDEX_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying role PENDING index (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$ROLE_PENDING_INDEX_FILE"
echo "==> role PENDING index applied successfully"

# Source: apps/api/drizzle/manual/2026-11-19_role_status_out_of_scope.sql
# Widens ONE constraint: ck_job_opportunities_role_status on job_opportunities gains the value
# 'OUT_OF_SCOPE' for the recompute worker's role-scope gate.
# MUST follow the technical roles file (adds role_status) and role PENDING index above.
# Applied before the container swap: applied after it, every gated recompute fails with 23514.
# One transaction: the file uses SET LOCAL lock_timeout, which only takes effect inside a transaction.
# Idempotent (DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT in one transaction).
ROLE_OUT_OF_SCOPE_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-19_role_status_out_of_scope.sql"

if [ ! -f "$ROLE_OUT_OF_SCOPE_FILE" ]; then
  echo "ERROR: DDL file not found at $ROLE_OUT_OF_SCOPE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying role status OUT_OF_SCOPE DDL (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$ROLE_OUT_OF_SCOPE_FILE"
echo "==> role status OUT_OF_SCOPE DDL applied successfully"

# Source: apps/api/drizzle/manual/2026-11-21_job_opportunities_salary.sql
# Adds the five nullable structured-salary columns on job_opportunities (salary_min, salary_max,
# salary_currency, salary_period, salary_monthly_top), their three CHECKs and the partial index
# idx_job_opportunities_salary.
# Follows the role status OUT_OF_SCOPE file above (file order only, no dependency).
# MUST precede the container swap: the new API writes these columns on every canonical write
# (createOpportunity / refreshOpportunity), and against the old table each write fails with 42703.
# Adds columns, constraints and an index to an existing table; creates no relation, so it needs no
# position relative to the grants file. One transaction: the file uses SET LOCAL lock_timeout, which
# takes effect only inside a transaction.
# Idempotent (ADD COLUMN IF NOT EXISTS, DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT, CREATE INDEX IF
# NOT EXISTS).
JOB_OPPORTUNITIES_SALARY_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-21_job_opportunities_salary.sql"

if [ ! -f "$JOB_OPPORTUNITIES_SALARY_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITIES_SALARY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunities salary DDL (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_OPPORTUNITIES_SALARY_FILE"
echo "==> job opportunities salary DDL applied successfully"

# Source: apps/api/drizzle/manual/2026-11-19_interview_stage_submitted.sql
# Adds the value 'SUBMITTED' to the interview_stage enum, sorted immediately before 'HR_SCREEN'.
# MUST precede the container swap: the new API's senior-interview-card path (task-sources-07c) writes
# stage 'SUBMITTED' when HR submits a senior to a vacancy out of the queue, and against an old enum
# every such write fails with 22P02 (invalid_text_representation).
# MUST stay its OWN psql invocation, never merged with the interviews job-opportunity file below:
# Postgres permits `ALTER TYPE ... ADD VALUE` inside a transaction but forbids USING the added value
# until that transaction has committed, so anything that writes, compares or casts to 'SUBMITTED'
# must run in a later transaction. The file itself therefore only reads pg_enum in its closing
# check. One transaction: the file uses SET LOCAL lock_timeout, which takes effect only inside a
# transaction, and the closing check must be able to roll the ALTER back.
# Creates no relation, so it needs no position relative to the grants file.
# Re-runnable (ADD VALUE IF NOT EXISTS). IRREVERSIBLE once applied: Postgres cannot drop an enum
# value; the value is inert until the new image runs, so leaving it in place is harmless.
INTERVIEW_STAGE_SUBMITTED_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-19_interview_stage_submitted.sql"
if [ ! -f "$INTERVIEW_STAGE_SUBMITTED_FILE" ]; then
  echo "ERROR: DDL file not found at $INTERVIEW_STAGE_SUBMITTED_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi
echo "==> Applying interview stage SUBMITTED (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$INTERVIEW_STAGE_SUBMITTED_FILE"
echo "==> interview stage SUBMITTED applied successfully"

# Source: apps/api/drizzle/manual/2026-11-19_interviews_job_opportunity.sql
# Adds the nullable interviews.job_opportunity_id (FK to job_opportunities, ON DELETE SET NULL) and
# the partial unique index uq_interviews_job_opportunity_senior on (job_opportunity_id, senior_id)
# WHERE job_opportunity_id IS NOT NULL — the index is the database half of "one interview per
# opportunity per senior".
# MUST follow the interview stage enum file above: both halves of the task-sources-07c DDL land in
# one order, and the enum must exist in a COMMITTED transaction before the new image can write it.
# MUST precede the container swap: the new API selects interviews.job_opportunity_id, and against
# the old table every such select fails with 42703 (undefined_column).
# Adds a column, a constraint and an index to an existing table; creates no relation, so it needs no
# position relative to the grants file. One transaction: the file uses SET LOCAL lock_timeout, which
# takes effect only inside a transaction, so this file must NOT be moved into the CONCURRENTLY group
# below, where psql runs without --single-transaction.
# Re-runnable (IF NOT EXISTS on the column and the index, a pg_constraint guard on the FK).
INTERVIEWS_JOB_OPPORTUNITY_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-19_interviews_job_opportunity.sql"
if [ ! -f "$INTERVIEWS_JOB_OPPORTUNITY_FILE" ]; then
  echo "ERROR: DDL file not found at $INTERVIEWS_JOB_OPPORTUNITY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi
echo "==> Applying interviews job-opportunity link (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$INTERVIEWS_JOB_OPPORTUNITY_FILE"
echo "==> interviews job-opportunity link applied successfully"

# Source: apps/api/drizzle/manual/2026-11-21_tailored_resumes.sql
# Creates tailored_resumes (class A; FKs to job_opportunities, users, senior_resumes). MUST
# precede the grants file: its grants are unconditional and fail on a missing table.
# The table is inert until TAILORED_RESUME_ENABLED is true: nothing writes it before that.
# Also creates user_audit_log_action_created_at_idx (IF NOT EXISTS), the daily cap count index.
TAILORED_RESUMES_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-21_tailored_resumes.sql"

if [ ! -f "$TAILORED_RESUMES_FILE" ]; then
  echo "ERROR: DDL file not found at $TAILORED_RESUMES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying tailored resumes (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TAILORED_RESUMES_FILE"
echo "==> tailored resumes applied successfully"

# Source: apps/api/drizzle/manual/2026-11-24_job_opportunity_relevance.sql
# Creates job_opportunity_relevance (class A; Jev fit grade per vacancy-senior pair). MUST
# precede the grants file: its grants are unconditional and fail on a missing table.
# The table is inert until JOB_RELEVANCE_AI_ENABLED is true: only the relevance pass writes it.
JOB_OPPORTUNITY_RELEVANCE_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-24_job_opportunity_relevance.sql"

if [ ! -f "$JOB_OPPORTUNITY_RELEVANCE_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITY_RELEVANCE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunity relevance (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_OPPORTUNITY_RELEVANCE_FILE"
echo "==> job opportunity relevance applied successfully"

# Source: apps/api/drizzle/manual/2026-11-23_remove_muse_api.sql
# Deletes the MUSE_API source row, its runs and health events (owner A3 2026-11-23, the one
# sanctioned exception to the append-only health log) and rebuilds job_source_type without
# MUSE_API. MUST precede the container swap: the new API's shared enum has no MUSE_API and a
# remaining row would fail to parse. Applied as POSTGRES_USER, the table owner, because it
# toggles the job_source_health_events row-guard trigger inside the transaction. Creates no
# relation. Idempotent: a replay finds no source and no label and does nothing.
REMOVE_MUSE_API_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-23_remove_muse_api.sql"

if [ ! -f "$REMOVE_MUSE_API_FILE" ]; then
  echo "ERROR: DDL file not found at $REMOVE_MUSE_API_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying remove Muse API (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$REMOVE_MUSE_API_FILE"
echo "==> remove Muse API applied successfully"

# Source: apps/api/drizzle/manual/2026-11-25_job_queue_entries_published_at.sql
# Adds published_at (the publication-date snapshot the published sort orders by) to
# job_queue_generation_entries. The new API writes it on every generation publish and reads it on
# every queue list, so it MUST exist before the container swap below. Needs the job opportunities
# store file (creates the table, far above); additive and re-runnable (ADD COLUMN IF NOT EXISTS).
# Creates no relation, so it grants nothing. One transaction: the file uses SET LOCAL lock_timeout.
JOB_QUEUE_ENTRIES_PUBLISHED_AT_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-25_job_queue_entries_published_at.sql"

if [ ! -f "$JOB_QUEUE_ENTRIES_PUBLISHED_AT_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_QUEUE_ENTRIES_PUBLISHED_AT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job queue entries published_at (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_QUEUE_ENTRIES_PUBLISHED_AT_FILE"
echo "==> job queue entries published_at applied successfully"

# Source: apps/api/drizzle/manual/2026-11-27_accountant_role_retire.sql
# Manager-role plan PR 1a (owner A3 Q-C, 2026-11-28): deletes the ACCOUNTANT contract templates
# created before 2026-11-29 00:00 UTC. Refuses first, deleting nothing, when an ACCOUNTANT template
# is newer than that cutoff or when any row references one (every FK onto contract_templates is
# read from pg_constraint; a multi-column FK refuses too), then fails the deploy while any
# users.role or contract_templates.target_role holds ACCOUNTANT. MUST precede the container
# swap and PR 1d's role type rebuild. Compares through ::text, so it stays valid after the label
# is gone. Creates no relation, grants nothing. Idempotent: a replay deletes nothing.
ACCOUNTANT_ROLE_RETIRE_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-27_accountant_role_retire.sql"

if [ ! -f "$ACCOUNTANT_ROLE_RETIRE_FILE" ]; then
  echo "ERROR: DDL file not found at $ACCOUNTANT_ROLE_RETIRE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying accountant role retire (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$ACCOUNTANT_ROLE_RETIRE_FILE"
echo "==> accountant role retire applied successfully"

# Source: apps/api/drizzle/manual/2026-11-28_role_type_drop_accountant.sql
# Manager-role plan PR 1d (owner answer Q-B, recreate): rebuilds the `role` enum type without
# ACCOUNTANT (role_new from pg_enum minus the label, every role column converted through ::text,
# old type dropped WITHOUT CASCADE, renamed back, owner and defaults restored). MUST follow the
# accountant role retire step right above (it leaves no row holding ACCOUNTANT; this file refuses
# otherwise) and precede the container swap (the new API's shared enum has no ACCOUNTANT). The
# old API keeps serving meanwhile: it never compares to 'ACCOUNTANT' in SQL and uses no named
# prepared statements, so the type OID change reaches it only as text. ACCESS EXCLUSIVE on users
# and contract_templates for the rewrite (small tables), bounded by SET LOCAL lock_timeout, so one
# transaction. Creates no relation, grants nothing. Idempotent: no-op once the label is gone.
ROLE_TYPE_DROP_ACCOUNTANT_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-28_role_type_drop_accountant.sql"

if [ ! -f "$ROLE_TYPE_DROP_ACCOUNTANT_FILE" ]; then
  echo "ERROR: DDL file not found at $ROLE_TYPE_DROP_ACCOUNTANT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying role type drop accountant (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$ROLE_TYPE_DROP_ACCOUNTANT_FILE"
echo "==> role type drop accountant applied successfully"

# Source: apps/api/drizzle/manual/2026-11-29_role_manager.sql
# Manager-role plan PR 2: adds the MANAGER label to the `role` enum type, one statement only
# (ALTER TYPE ... ADD VALUE IF NOT EXISTS). Follows the role type rebuild right above (either
# order is safe: the rebuild copies the labels from pg_enum) and MUST precede the container swap:
# the new API writes and reads MANAGER. Its own transaction: a value added by ADD VALUE cannot be
# used before that transaction commits, so nothing else shares it. Creates no relation, grants
# nothing. Idempotent: a replay is a no-op.
ROLE_MANAGER_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-29_role_manager.sql"

if [ ! -f "$ROLE_MANAGER_FILE" ]; then
  echo "ERROR: DDL file not found at $ROLE_MANAGER_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying role manager (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$ROLE_MANAGER_FILE"
echo "==> role manager applied successfully"

# Source: apps/api/drizzle/manual/2026-11-30_manager_scope_columns.sql
# Manager-role plan PR 3: adds nullable projects.manager_id, teams.manager_id and
# users.created_by_id, each an FK to users(id) ON DELETE SET NULL, and re-creates the SELECT *
# views visible_projects / confirmed_projects so they carry manager_id. No default, no backfill:
# no table rewrite. Follows the role manager step right above and MUST precede the container
# swap: the new API reads and writes the three columns (the old API ignores them). One
# transaction: the columns and the view re-creation land together. Creates no new relation,
# grants nothing (CREATE OR REPLACE VIEW keeps the view's grants). Idempotent: a replay is a no-op.
MANAGER_SCOPE_COLUMNS_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-30_manager_scope_columns.sql"

if [ ! -f "$MANAGER_SCOPE_COLUMNS_FILE" ]; then
  echo "ERROR: DDL file not found at $MANAGER_SCOPE_COLUMNS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying manager scope columns (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$MANAGER_SCOPE_COLUMNS_FILE"
echo "==> manager scope columns applied successfully"

# Source: apps/api/drizzle/manual/2026-12-02_telemetry_main_thread_stall.sql
# Adds the `main_thread_stall` label to the `telemetry_event_type` enum, one statement only
# (ALTER TYPE ... ADD VALUE IF NOT EXISTS). MUST precede the container swap: the new API
# inserts a telemetry batch in ONE statement, so a single row with an unknown label fails the
# whole batch. Its own transaction (same as the role manager step): ADD VALUE runs inside a
# transaction block on Postgres >= 12, and nothing in the file uses the new label before commit.
# Creates no relation, grants nothing. Idempotent: a replay is a no-op.
TELEMETRY_MAIN_THREAD_STALL_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-02_telemetry_main_thread_stall.sql"

if [ ! -f "$TELEMETRY_MAIN_THREAD_STALL_FILE" ]; then
  echo "ERROR: DDL file not found at $TELEMETRY_MAIN_THREAD_STALL_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying telemetry main thread stall (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TELEMETRY_MAIN_THREAD_STALL_FILE"
echo "==> telemetry main thread stall applied successfully"

# Source: apps/api/drizzle/manual/2026-12-02_transactions_period_month.sql
# Adds the nullable transactions.period_month (manager-role plan PR 4), re-creates the
# `SELECT *` view non_deleted_transactions so it carries the column (each only on the first
# apply, while its relation lacks period_month: a replay takes no ACCESS EXCLUSIVE lock and
# leaves the view alone), backfills every row still
# NULL and fails loud (count only) if one is left. MUST precede the container swap: the new API
# writes the column on every transaction insert. One transaction (the backfill and its guard
# commit together or not at all). Idempotent: every UPDATE is WHERE period_month IS NULL, so a
# replay only stamps rows an old image wrote since the last deploy.
TRANSACTIONS_PERIOD_MONTH_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-02_transactions_period_month.sql"

if [ ! -f "$TRANSACTIONS_PERIOD_MONTH_FILE" ]; then
  echo "ERROR: DDL file not found at $TRANSACTIONS_PERIOD_MONTH_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying transactions period month (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TRANSACTIONS_PERIOD_MONTH_FILE"
echo "==> transactions period month applied successfully"

# Source: apps/api/drizzle/manual/2026-12-03_transactions_period_month_not_null.sql
# Sets transactions.period_month NOT NULL (manager-role plan PR 4b). MUST follow the period
# month step right above (its replay stamps rows an old image wrote) and precede the container
# swap. Fails loud (count only) on any NULL row; lock_timeout 10s bounds the one ACCESS
# EXCLUSIVE lock of the first apply. Idempotent: once NOT NULL, a replay prints a NOTICE and
# takes no table lock. One transaction (SET LOCAL lock_timeout needs it).
TRANSACTIONS_PERIOD_MONTH_NOT_NULL_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-03_transactions_period_month_not_null.sql"

if [ ! -f "$TRANSACTIONS_PERIOD_MONTH_NOT_NULL_FILE" ]; then
  echo "ERROR: DDL file not found at $TRANSACTIONS_PERIOD_MONTH_NOT_NULL_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying transactions period month NOT NULL (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TRANSACTIONS_PERIOD_MONTH_NOT_NULL_FILE"
echo "==> transactions period month NOT NULL applied successfully"

# Source: apps/api/drizzle/manual/2026-12-03_manager_share_snapshot.sql
# Adds the nullable manager share columns (users.manager_share_percent, teams/projects
# manager_share_percent_override, transactions.manager_id / manager_share_percent /
# manager_share_percent_source; manager-role plan PR 5a) and re-creates the `SELECT *` views
# visible_projects, confirmed_projects and non_deleted_transactions with them. No backfill.
# MUST precede the container swap: the new API reads and writes these columns. One
# transaction. Idempotent: every step runs only while its object is missing, so a replay takes
# no lock and changes nothing; fails loud naming any column still missing.
MANAGER_SHARE_SNAPSHOT_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-03_manager_share_snapshot.sql"

if [ ! -f "$MANAGER_SHARE_SNAPSHOT_FILE" ]; then
  echo "ERROR: DDL file not found at $MANAGER_SHARE_SNAPSHOT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying manager share snapshot (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$MANAGER_SHARE_SNAPSHOT_FILE"
echo "==> manager share snapshot applied successfully"

# Source: apps/api/drizzle/manual/2026-12-06_expense_attribution.sql
# Creates the enum types expense_category and expense_scope and adds the nullable columns
# transactions.expense_category / expense_scope (manager-role plan PR 5c), then re-creates the `SELECT *` view non_deleted_transactions with them. No backfill.
# MUST follow the manager share snapshot step and precede the container swap: the new API reads
# and writes these columns. One transaction. Idempotent: every step runs only while its object is
# missing, so a replay takes no lock and changes nothing; fails loud naming anything still missing.
EXPENSE_ATTRIBUTION_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-06_expense_attribution.sql"

if [ ! -f "$EXPENSE_ATTRIBUTION_FILE" ]; then
  echo "ERROR: DDL file not found at $EXPENSE_ATTRIBUTION_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying expense attribution (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$EXPENSE_ATTRIBUTION_FILE"
echo "==> expense attribution applied successfully"

# Source: apps/api/drizzle/manual/2026-12-28_drop_salary_override_columns.sql
# Drops project_finance_settings.junior_salary_override and transactions.salary_override_conflict
# (owner decision 2026-12-27) and creates the `SELECT *` view non_deleted_transactions again with
# its owner, options and grants. MUST follow the expense attribution step: an older copy of that
# file adds the flag again. Refuses, with nothing changed, when a row holds a value. One
# transaction. Idempotent: a replay finds no column and takes no lock on a table.
DROP_SALARY_OVERRIDE_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-28_drop_salary_override_columns.sql"

if [ ! -f "$DROP_SALARY_OVERRIDE_FILE" ]; then
  echo "ERROR: DDL file not found at $DROP_SALARY_OVERRIDE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Dropping the salary override columns (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$DROP_SALARY_OVERRIDE_FILE"
echo "==> salary override columns dropped successfully"

# Source: apps/api/drizzle/manual/2026-12-07_transaction_type_manager_payout.sql
# Adds the label MANAGER_PAYOUT to the type transaction_type (manager-role plan PR 7a). MUST
# precede the container swap: the new API names it in the company-account ledger SUM, and
# Postgres refuses a comparison with a label the type lacks. One statement, one transaction
# (the label is usable once it commits); lock_timeout 10s. Idempotent (ADD VALUE IF NOT EXISTS).
MANAGER_PAYOUT_TYPE_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-07_transaction_type_manager_payout.sql"

if [ ! -f "$MANAGER_PAYOUT_TYPE_FILE" ]; then
  echo "ERROR: DDL file not found at $MANAGER_PAYOUT_TYPE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying MANAGER_PAYOUT enum label (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$MANAGER_PAYOUT_TYPE_FILE"
echo "==> MANAGER_PAYOUT enum label applied successfully"

# Source: apps/api/drizzle/manual/2026-12-09_users_admin_until.sql
# Adds the nullable column users.admin_until (manager-role plan PR 9). MUST precede the container
# swap: the PR 9 API names admin_until in every users select, so an API without the column fails on
# every user read. The old API ignores it (nullable, no default). Right after the MANAGER_PAYOUT
# label. Idempotent (ADD COLUMN IF NOT EXISTS), one transaction.
USERS_ADMIN_UNTIL_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-09_users_admin_until.sql"

if [ ! -f "$USERS_ADMIN_UNTIL_FILE" ]; then
  echo "ERROR: DDL file not found at $USERS_ADMIN_UNTIL_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying users.admin_until column (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$USERS_ADMIN_UNTIL_FILE"
echo "==> users.admin_until column applied successfully"

# Source: apps/api/drizzle/manual/2026-12-09_transactions_party_indexes.sql
# Creates idx_transactions_sender_id / idx_transactions_receiver_id (manager-role plan PR 9). No API
# depends on them for correctness, only for speed, but they run before the swap with the rest of the
# schema DDL. Plain CREATE INDEX (CONCURRENTLY is refused inside the one transaction); the brief
# write lock on the small transactions table is accepted. Idempotent (CREATE INDEX IF NOT EXISTS).
TRANSACTIONS_PARTY_INDEXES_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-09_transactions_party_indexes.sql"

if [ ! -f "$TRANSACTIONS_PARTY_INDEXES_FILE" ]; then
  echo "ERROR: DDL file not found at $TRANSACTIONS_PARTY_INDEXES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying transactions party indexes (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$TRANSACTIONS_PARTY_INDEXES_FILE"
echo "==> transactions party indexes applied successfully"

# Source: apps/api/drizzle/manual/2026-12-07_finance_create_idempotency.sql
# Creates three partial unique indexes on transactions(idempotency_key), one each for EXPENSE,
# ADMIN_TRANSFER and COMPANY_DEPOSIT (redesign plan Task 1.1). MUST precede the container swap: the
# new API writes the keys, and without the indexes two concurrent requests with one key create two
# money rows. Depends on no other manual file (the column and the labels are long in production).
# Plain CREATE UNIQUE INDEX, one transaction, ten lock attempts of 2s: writes wait for the build, and a
# blocked or failed build fails the deploy here, with the old API still serving; re-run it.
# Idempotent (CREATE UNIQUE INDEX IF NOT EXISTS).
FINANCE_CREATE_IDEMPOTENCY_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-07_finance_create_idempotency.sql"

if [ ! -f "$FINANCE_CREATE_IDEMPOTENCY_FILE" ]; then
  echo "ERROR: DDL file not found at $FINANCE_CREATE_IDEMPOTENCY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying finance create idempotency indexes (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$FINANCE_CREATE_IDEMPOTENCY_FILE"
echo "==> finance create idempotency indexes applied successfully"

# Source: apps/api/drizzle/manual/2026-12-25_finance_read_indexes.sql
# Read indexes on payout_requests.senior_id and transactions.payout_request_id / recipient_id /
# project_id / manager_id, and what the older replays skip: a disabled salary trigger, a hand-edited
# view, an index with another definition (backlog 369, 562). Runs after every file that adds a column to `transactions`, and
# before the grants, because it can replace a view. No API depends on it. One transaction, ten lock
# attempts of 2s: a blocked build fails the deploy here, with the old API still serving; re-run it.
FINANCE_READ_INDEXES_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-25_finance_read_indexes.sql"

if [ ! -f "$FINANCE_READ_INDEXES_FILE" ]; then
  echo "ERROR: DDL file not found at $FINANCE_READ_INDEXES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying finance read indexes (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$FINANCE_READ_INDEXES_FILE"
echo "==> finance read indexes applied successfully"

# Source: apps/api/drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql
# S2 payout wallet-switch guard (company-account removal plan §5 S2, gate 1). MUST precede the
# container swap: the S2 API pays payout requests to the sole ADMIN's personal USDT wallet, and every
# request created before S2 stores the company wallet. One DO block, one transaction, lock_timeout
# 10s set by the file itself. Needs only long-existing tables (payout_requests, users,
# company_account, transactions); depends on no other manual file.
# Refuses (RAISE EXCEPTION, aggregate counts only, the old API keeps serving) on its FIRST run when
# any of: a PENDING payout request exists (Q-M), an active ADMIN's USDT wallet equals the company
# wallet, a payout request already has more than one PAYOUT_CONFIRMED row (Q-N), or a PENDING
# obligation is already partly settled from the company account (company_funded_partial_obligations).
# NOT covered: a partly settled source row with a NULL sender and no COMPANY_ACCOUNT marker; it passes here
# and the S2 API then refuses to settle it (fails closed). Then the file creates
# uq_transactions_payout_confirmed_per_request and sets the run marker, the index comment
# 's2-payout-wallet-switch-guard:applied'. A later deploy sees the marker and only prints a NOTICE,
# so a legitimate PENDING request created after S2 never blocks a deploy.
# NOT in the hard-required rollback list (plan §3.5 keeps S1 / S2 image-rollbackable until S3a), so
# the copy-compose job copies it only when the deployed commit has it. This script always comes from
# main, so a ROLLBACK to a pre-S2 target arrives without the file: notice-skip. A forward deploy
# without the file is a broken copy: fail closed. A file that is present always runs, rollback or
# not (a rollback to an S2+ image needs the gate on an unmarked database too).
# VERBOSITY=terse: a failed CREATE UNIQUE INDEX would print `Key (payout_request_id)=(<uuid>)` in
# DETAIL into the public Actions log. It also drops the file's HINT; the clearing steps live in
# docs/runbooks/deployment.md §9 (row 60tbm).
PAYOUT_WALLET_SWITCH_GUARD_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql"

if [ ! -f "$PAYOUT_WALLET_SWITCH_GUARD_FILE" ]; then
  if [ "$DEPLOY_IS_ROLLBACK" = "true" ]; then
    echo "::notice::payout wallet-switch guard SKIPPED: rollback deploy (image_tag=${IMAGE_TAG}) to a commit that predates the guard file; nothing to gate."
    echo "=== payout wallet-switch guard — SKIPPED (rollback to a pre-S2 commit, file absent) ===" >> /opt/crm/.last-ddl-summary.txt
  else
    echo "ERROR: guard file not found at $PAYOUT_WALLET_SWITCH_GUARD_FILE — scp-action may have flattened the tree."
    ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
    exit 1
  fi
else
  echo "==> Applying payout wallet-switch guard (one transaction; refuses on Q-M / Q-N / admin wallet) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== payout wallet-switch guard (2026-12-16_payout_wallet_switch_guard.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
      < "$PAYOUT_WALLET_SWITCH_GUARD_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> payout wallet-switch guard passed"
fi

# Source: apps/api/drizzle/manual/2026-11-28_nbu_daily_rates.sql
# Creates nbu_daily_rates (class A; the official NBU rate of one past day, no personal data).
# MUST precede the grants file: its grant names the table unconditionally and fails 42P01 on a
# missing one. Depends on nothing else. Applied before the container swap (the file's ORDER
# header); if it lags, the API prices past days at the live rate with stale=true. One transaction:
# the file uses SET LOCAL lock_timeout. Idempotent (CREATE TABLE IF NOT EXISTS).
NBU_DAILY_RATES_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-28_nbu_daily_rates.sql"

if [ ! -f "$NBU_DAILY_RATES_FILE" ]; then
  echo "ERROR: DDL file not found at $NBU_DAILY_RATES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying NBU daily rates (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$NBU_DAILY_RATES_FILE"
echo "==> NBU daily rates applied successfully"

# Source: apps/api/drizzle/manual/2026-12-06_retained_iou_close_backup.sql
# Creates _retained_iou_close_backup_20261206 (class E: ids and the prior funding_source of the
# IOUs the one-time retained IOU close changes; no grant to the app role). MUST precede the grants
# file (GRANTS-AFTER-CREATORS): the close itself runs after the container swap and creates no
# relation. Depends on nothing. One transaction (SET LOCAL lock_timeout). Idempotent
# (CREATE TABLE IF NOT EXISTS). De-wire with the close file after the prod run.
# Runs on a ROLLBACK deploy too, unlike the close: it never writes the run marker (the close
# does), and 2026-10-18_db_privileges_check.sql classifies the table and fails part 1 on a
# classified relation that does not exist. A rollback target is always at or after this
# wiring (the hard-required preflight refuses an older one), so its privileges check names it.
# VERBOSITY=terse (SR low / SO R5 of PR #1596): an error keeps its primary line but drops
# DETAIL / CONTEXT, which can carry row values (`Key (obligation_id)=(<uuid>)`) into the
# public Actions log. ON_ERROR_STOP still makes any error fatal.
RETAINED_IOU_CLOSE_BACKUP_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-06_retained_iou_close_backup.sql"

if [ ! -f "$RETAINED_IOU_CLOSE_BACKUP_FILE" ]; then
  echo "ERROR: DDL file not found at $RETAINED_IOU_CLOSE_BACKUP_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying retained IOU close backup table (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
  < "$RETAINED_IOU_CLOSE_BACKUP_FILE"
echo "==> retained IOU close backup table applied successfully"

# Source: apps/api/drizzle/manual/2026-12-21_company_details.sql
# Creates company_details (one row, seeded only when absent, so edited values survive a replay) and
# the nullable employee_contracts.company_details_snapshot column. MUST precede the grants file: its
# grant names the table unconditionally and fails 42P01 on a missing one. MUST also precede the
# container swap: the new API reads both objects; the old API ignores them. One transaction (SET
# LOCAL lock_timeout). Idempotent. VERBOSITY=terse: an error drops DETAIL, which can carry the
# company's bank details into the public Actions log.
COMPANY_DETAILS_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-21_company_details.sql"

if [ ! -f "$COMPANY_DETAILS_FILE" ]; then
  echo "ERROR: DDL file not found at $COMPANY_DETAILS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying company details (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
  < "$COMPANY_DETAILS_FILE"
echo "==> company details applied successfully"

# ── database privilege grants (r5 Task 1.3c) ──
# INVARIANT: every file in this script that creates a table, view or sequence is applied
# BEFORE this one. The multipart-salary PREPARE file (the last relation-creating file
# that used to sit after this point: it creates salary_month_initializations) was moved
# up in front of the job opportunities store block for exactly that reason; the store
# DDL and its indexes file precede this block. Files applied later are the activate file (it
# runs after the container swap by design; creates no relations), the one-time retained IOU
# close (after the swap; creates no relations: its backup table file is applied above) and the drop_cascade_origin
# marker SECOND PASS, a re-run of a file whose first application, and so its
# CREATE TABLE IF NOT EXISTS, is far above this block. The grants
# file names tables explicitly and fails on a missing one, so a fresh database ends the
# deploy with every relation granted by construction, not because production already
# has the tables. It is also BEFORE the append-only triggers file (r5 Task 1.3b,
# PR #1026), which attaches after the indexes below. One transaction, idempotent,
# re-applied on every deploy.
#
# The privileges check (r5 Task 1.3c) runs twice: once just before the container swap
# (fail-fast, old API still serving) and again as the LAST database step, after the
# marker second pass, so that the end state is what gets validated.
# Source: apps/api/drizzle/manual/2026-10-18_db_grants.sql
DB_GRANTS_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-18_db_grants.sql"

if [ ! -f "$DB_GRANTS_FILE" ]; then
  echo "ERROR: DDL file not found at $DB_GRANTS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying database privilege grants (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$DB_GRANTS_FILE"
echo "==> database privilege grants applied successfully"

# ── job opportunities store: part 2 (indexes, CREATE INDEX CONCURRENTLY) ──
# CONCURRENTLY cannot run inside a transaction block; this invocation has no
# `-1`/`--single-transaction`, so each statement autocommits and it is safe.
# The file's BEGIN is a plpgsql DO block, not a transaction.

# Source: apps/api/drizzle/manual/2026-10-17_job_opportunities_store_indexes.sql
JOB_OPPORTUNITIES_STORE_INDEXES_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-17_job_opportunities_store_indexes.sql"

if [ ! -f "$JOB_OPPORTUNITIES_STORE_INDEXES_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_OPPORTUNITIES_STORE_INDEXES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job opportunities store indexes (CONCURRENTLY, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_OPPORTUNITIES_STORE_INDEXES_FILE"
echo "==> job opportunities store indexes applied successfully"

# Source: apps/api/drizzle/manual/2026-11-02_job_dirty_work_pending_partial.sql
# CREATE INDEX CONCURRENTLY: no --single-transaction (cannot run in a transaction block). Since
# #1333 the file opens with a sweep that drops an abandoned INVALID index and closes with a check
# that raises on NOT indisvalid; the interrupted-build case is therefore handled by the sweep +
# closing check, not by IF NOT EXISTS keeping an INVALID index.
JOB_DIRTY_WORK_PENDING_PARTIAL_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-02_job_dirty_work_pending_partial.sql"

if [ ! -f "$JOB_DIRTY_WORK_PENDING_PARTIAL_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_DIRTY_WORK_PENDING_PARTIAL_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job dirty work pending partial index (CONCURRENTLY, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_DIRTY_WORK_PENDING_PARTIAL_FILE"
echo "==> job dirty work pending partial index applied successfully"

# Source: apps/api/drizzle/manual/2026-11-03_job_dirty_work_partition_partial.sql
# CREATE INDEX CONCURRENTLY: no --single-transaction. Same since-#1333 handling as the pending
# partial file above: the sweep drops an abandoned INVALID index and the closing check raises on
# NOT indisvalid; the repair is the next deploy's re-apply of this file.
JOB_DIRTY_WORK_PARTITION_PARTIAL_FILE="/opt/crm/apps/api/drizzle/manual/2026-11-03_job_dirty_work_partition_partial.sql"

if [ ! -f "$JOB_DIRTY_WORK_PARTITION_PARTIAL_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_DIRTY_WORK_PARTITION_PARTIAL_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job dirty work partition partial indexes (CONCURRENTLY, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_DIRTY_WORK_PARTITION_PARTIAL_FILE"
echo "==> job dirty work partition partial indexes applied successfully"

# Source: apps/api/drizzle/manual/2026-12-15_job_collection_runs_quarantined.sql
# Adds job_collection_runs.quarantined and rebuilds three CHECKs with it (backlog 471). MUST follow
# the job opportunities store DDL and its indexes file (the store creates the table and the CHECKs)
# and precede the container swap: the new API writes the column on every run finish. Creates no
# relation, so it may sit after the grants. One transaction (SET LOCAL lock_timeout 10s); replay-safe
# (ADD COLUMN IF NOT EXISTS; each CHECK is DROP IF EXISTS + ADD inside the one transaction).
JOB_COLLECTION_RUNS_QUARANTINED_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-15_job_collection_runs_quarantined.sql"

if [ ! -f "$JOB_COLLECTION_RUNS_QUARANTINED_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_COLLECTION_RUNS_QUARANTINED_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job collection runs quarantined column (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$JOB_COLLECTION_RUNS_QUARANTINED_FILE"
echo "==> job collection runs quarantined column applied successfully"

# Source: apps/api/drizzle/manual/2026-12-15_membership_indexes.sql
# team_members / project_members indexes (backlog 16 index half, 369b). Independent of the API image;
# applied before the swap with the rest of the schema DDL. The partial unique active-pair index is
# created only when no duplicate active pair exists, else a WARNING and the deploy continues. Plain
# CREATE INDEX (no CONCURRENTLY inside one transaction); creates no relation. Idempotent.
MEMBERSHIP_INDEXES_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-15_membership_indexes.sql"

if [ ! -f "$MEMBERSHIP_INDEXES_FILE" ]; then
  echo "ERROR: DDL file not found at $MEMBERSHIP_INDEXES_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying membership indexes (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$MEMBERSHIP_INDEXES_FILE"
echo "==> membership indexes applied successfully"

# --- BEGIN MEMBERSHIP_UIDX_CHECK
# Loud, NON-GATING post-apply check of the backlog 16 unique index (PR #1691 CR-M-1; owner
# decision 2026-12-18: "skip, but loudly"). The file above skips
# `team_members_team_user_active_uidx` with only a psql WARNING when prod holds a duplicate active
# (team_id, user_id) pair, and both branches exit 0. This read-only query re-reads the catalog
# AFTER the apply and prints exactly one sentinel line:
#   MEMBERSHIP_UIDX_OK        the index exists  -> a positive `==>` line
#   MEMBERSHIP_UIDX_MISSING   it does not       -> one `::error::` annotation with the duplicate
#                                                  pairs (ids only, first 50, plus the total)
#   anything else             the check itself did not run -> `::error::` too, never silence
# It exits 0 in every case, so the deploy continues. Pinned by
# apps/api/src/database/membership-indexes-forward-ddl.integration.spec.ts, which runs this SQL.
MEMBERSHIP_UIDX_SQL=$(
  cat <<'SQL'
WITH dup AS (
  SELECT team_id, user_id, count(*) AS active_rows
    FROM public.team_members
   WHERE left_at IS NULL
   GROUP BY team_id, user_id
  HAVING count(*) > 1
), shown AS (
  SELECT team_id, user_id, active_rows FROM dup ORDER BY team_id, user_id LIMIT 50
)
SELECT CASE
  WHEN to_regclass('public.team_members_team_user_active_uidx') IS NOT NULL
    THEN 'MEMBERSHIP_UIDX_OK'
  ELSE 'MEMBERSHIP_UIDX_MISSING ' || (SELECT count(*) FROM dup)
       || ' duplicate active (team_id, user_id) pair(s)'
       || coalesce(': ' || (SELECT string_agg('team_id=' || team_id || ' user_id=' || user_id
                                              || ' active_rows=' || active_rows,
                                              '; ' ORDER BY team_id, user_id)
                              FROM shown), '')
END;
SQL
)
MEMBERSHIP_UIDX_STATUS=0
MEMBERSHIP_UIDX_RESULT=$(docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -X -t -A \
  <<< "$MEMBERSHIP_UIDX_SQL" 2>&1) || MEMBERSHIP_UIDX_STATUS=$?
case "$MEMBERSHIP_UIDX_RESULT" in
  MEMBERSHIP_UIDX_OK)
    echo "==> team_members_team_user_active_uidx present: one active row per (team, user) is enforced (backlog 16)"
    ;;
  "MEMBERSHIP_UIDX_MISSING "*)
    echo "::error::team_members_team_user_active_uidx is MISSING (backlog 16 unique index NOT enforced): ${MEMBERSHIP_UIDX_RESULT#MEMBERSHIP_UIDX_MISSING }. Resolve by hand (set left_at on all but one active row of each pair; audit SELECT in apps/api/drizzle/manual/2026-12-15_membership_indexes.sql); the next deploy creates the index. The deploy continues (owner decision 2026-12-18)."
    ;;
  *)
    printf '%s\n' "$MEMBERSHIP_UIDX_RESULT"
    echo "::error::membership unique-index check did NOT run (psql exit ${MEMBERSHIP_UIDX_STATUS}; output above): whether team_members_team_user_active_uidx exists is UNKNOWN. Check by hand: SELECT to_regclass('public.team_members_team_user_active_uidx'). The deploy continues."
    ;;
esac
# --- END MEMBERSHIP_UIDX_CHECK

# Source: apps/api/drizzle/manual/2026-12-15_interviews_senior_index_archived_by.sql
# interviews(senior_id) index and the nullable interviews.archived_by column (backlog 476, 468). MUST
# precede the container swap: the new API names the column in every interviews select; the old API
# ignores it. Creates no relation, so it may sit after the grants. One transaction (SET LOCAL
# lock_timeout 10s); idempotent.
INTERVIEWS_SENIOR_INDEX_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-15_interviews_senior_index_archived_by.sql"

if [ ! -f "$INTERVIEWS_SENIOR_INDEX_FILE" ]; then
  echo "ERROR: DDL file not found at $INTERVIEWS_SENIOR_INDEX_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying interviews senior index and archived_by (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$INTERVIEWS_SENIOR_INDEX_FILE"
echo "==> interviews senior index and archived_by applied successfully"

# Source: apps/api/drizzle/manual/2026-12-19_interviews_resubmitted_at.sql
# The nullable interviews.resubmitted_at column (backlog 468). MUST precede the container swap: the
# new API names the column in every interviews select; the old API ignores it. Creates no relation, so
# it may sit after the grants. One transaction (SET LOCAL lock_timeout 10s); idempotent.
INTERVIEWS_RESUBMITTED_AT_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-19_interviews_resubmitted_at.sql"

if [ ! -f "$INTERVIEWS_RESUBMITTED_AT_FILE" ]; then
  echo "ERROR: DDL file not found at $INTERVIEWS_RESUBMITTED_AT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying interviews resubmitted_at (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$INTERVIEWS_RESUBMITTED_AT_FILE"
echo "==> interviews resubmitted_at applied successfully"

# Source: apps/api/drizzle/manual/2026-12-22_senior_resumes_pdf_render_claimed_at.sql
# senior_resumes.pdf_render_claimed_at (backlog 459). Nullable, idempotent; MUST precede the container
# swap: the new API names the column in every senior_resumes select, the old API ignores it.
SENIOR_RESUMES_RENDER_CLAIMED_AT_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-22_senior_resumes_pdf_render_claimed_at.sql"

if [ ! -f "$SENIOR_RESUMES_RENDER_CLAIMED_AT_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_RESUMES_RENDER_CLAIMED_AT_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior_resumes pdf_render_claimed_at (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$SENIOR_RESUMES_RENDER_CLAIMED_AT_FILE"
echo "==> senior_resumes pdf_render_claimed_at applied successfully"

# Source: apps/api/drizzle/manual/2026-12-22_senior_resumes_verified_text_latin.sql
# senior_resumes.verified_text_latin and verified_text_latin_at (backlog 489). Nullable, idempotent; MUST
# precede the container swap: the new API names both in every senior_resumes select, the old API
# ignores them.
SENIOR_RESUMES_VERIFIED_TEXT_LATIN_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-22_senior_resumes_verified_text_latin.sql"

if [ ! -f "$SENIOR_RESUMES_VERIFIED_TEXT_LATIN_FILE" ]; then
  echo "ERROR: DDL file not found at $SENIOR_RESUMES_VERIFIED_TEXT_LATIN_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying senior_resumes verified_text_latin (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$SENIOR_RESUMES_VERIFIED_TEXT_LATIN_FILE"
echo "==> senior_resumes verified_text_latin applied successfully"

# Source: apps/api/drizzle/manual/2026-12-23_manager_payout_idempotency.sql
# Partial unique index on transactions(idempotency_key) for MANAGER_PAYOUT (backlog 529). MUST precede
# the container swap: the new API writes the key, and without the index two concurrent requests with
# one key book two payouts. Runs after the MANAGER_PAYOUT label file above. Plain CREATE UNIQUE INDEX,
# one transaction, ten lock attempts of 2s: a blocked build fails the deploy here, with the old API
# still serving; re-run it. Idempotent (returns before the lock when the index exists).
MANAGER_PAYOUT_IDEMPOTENCY_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-23_manager_payout_idempotency.sql"

if [ ! -f "$MANAGER_PAYOUT_IDEMPOTENCY_FILE" ]; then
  echo "ERROR: DDL file not found at $MANAGER_PAYOUT_IDEMPOTENCY_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying manager payout idempotency index (one transaction, idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 --single-transaction \
  < "$MANAGER_PAYOUT_IDEMPOTENCY_FILE"
echo "==> manager payout idempotency index applied successfully"

# ── job queue append-only triggers (r5 Task 1.3b, PR #1026) ──
# Attach to the job_queue_* tables created by the store DDL above, so they MUST
# run after it. They also MUST run after the roles file (db_roles, applied earlier
# in this script): the triggers file's first statement raises undefined_object if
# crm_retention_owner / crm_app are absent, and crm_retention_owner OWNS the two
# retention functions it installs. The triggers file creates no relations, so it
# is allowed after the grants (check-prod-ddl-wiring.py GRANTS-AFTER-CREATORS).
# The catalog check follows the triggers; the privileges check (db_privileges_check)
# follows the catalog check and stays the last database step.

# Source: apps/api/drizzle/manual/2026-10-18_job_queue_append_only_triggers.sql
JOB_QUEUE_TRIGGERS_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-18_job_queue_append_only_triggers.sql"

if [ ! -f "$JOB_QUEUE_TRIGGERS_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_QUEUE_TRIGGERS_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Applying job queue append-only triggers (idempotent) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_QUEUE_TRIGGERS_FILE"
echo "==> job queue append-only triggers applied successfully"

# Source: apps/api/drizzle/manual/2026-10-18_job_queue_append_only_check.sql
JOB_QUEUE_CHECK_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-18_job_queue_append_only_check.sql"

if [ ! -f "$JOB_QUEUE_CHECK_FILE" ]; then
  echo "ERROR: DDL file not found at $JOB_QUEUE_CHECK_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Running job queue append-only catalog check (read-only) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$JOB_QUEUE_CHECK_FILE"
echo "==> job queue append-only catalog check passed"

# ── database privileges catalog check (r5 Task 1.3c) — read-only, FAILS THE DEPLOY ON DRIFT ──
# Not DDL: it signals drift with RAISE EXCEPTION, which psql turns into a non-zero exit
# ONLY under ON_ERROR_STOP=1 (without it the deploy would pass on a failed check).
# FIRST RUN: after every DDL that precedes the container swap (including the append-only
# triggers and their catalog check, PR #1026) and before `up -d` swaps the API, so a
# drift fails the deploy while the old API is still serving. A second, final run closes the
# script, after the post-cutover marker second pass.

# Source: apps/api/drizzle/manual/2026-10-18_db_privileges_check.sql
DB_PRIVILEGES_CHECK_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-18_db_privileges_check.sql"

if [ ! -f "$DB_PRIVILEGES_CHECK_FILE" ]; then
  echo "ERROR: DDL file not found at $DB_PRIVILEGES_CHECK_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Running database privileges catalog check (read-only) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$DB_PRIVILEGES_CHECK_FILE"
echo "==> database privileges catalog check passed"

# ── Step 2zz (preflight, task-infra-aop-observation, security review
# PR #555 AOP-3): cloudflare-origin-pull-ca.pem must exist on THIS
# host BEFORE the container swap below. nginx/conf.d/crm.conf,
# landing.conf and default-server.conf all reference this exact
# path via ssl_client_certificate (Authenticated Origin Pulls,
# observation phase — docs/runbooks/origin-mtls-and-firewall.md
# §2a). It is a RUNTIME-mounted file (docker-compose.prod.yml's
# `/etc/nginx/certs:/etc/nginx/certs:ro` bind), not baked into the
# image — see crm.conf's own comment for why nginx/Dockerfile's
# build-time `nginx -t` gate cannot and does not catch this file
# being absent on any PARTICULAR host. The earliest nginx itself
# would notice a missing file is on container boot, which is
# AFTER `up -d --remove-orphans` below has already torn down the
# currently-running (working) nginx container — this preflight
# exists specifically so that failure surfaces HERE, with the
# old container still serving traffic, instead of as a
# post-swap outage the smoke test discovers seconds later.
# This is the SAME class of risk the two pre-existing origin
# certs (app.cheekycheese.tech.crt/key, cheekycheese.tech.crt/key)
# already carry — not new — but THOSE were already present on
# the host before this pipeline existed, so there was never a
# first-deploy gap for them the way there is for a cert the
# owner had to add manually as a one-off prerequisite step.
# Security review round 2 (PR #555, AOP-7): existence alone is NOT
# enough — a plain `-f` check passes on an empty file or an HTML
# error page just as happily as on a real certificate. This is
# the EXACT failure mode runbook §2a step 1 already warns about
# (curl can save an error page that came with status 200) and
# already guards against there with a mandatory `openssl x509`
# check — this preflight now runs the same class of check, not
# just a weaker one. On a bad file nginx itself fails with
# `PEM_read_bio_X509_AUX() failed`, which `-f` alone would never
# catch. `command -v openssl` guards against a DIFFERENT failure
# mode this content check must not introduce: if `openssl` were
# ever absent from this host, an unconditional call would fail
# the deploy for a reason that has nothing to do with the
# certificate being bad — degrade to a warning in that case
# (the existence check above still ran and still hard-gates).
# Verified on all three shapes (good cert, empty file, HTML
# page) against a real `openssl x509 -noout -subject` — see
# PR #555's description for the exact exit codes.
CLOUDFLARE_AOP_CA_FILE="/etc/nginx/certs/cloudflare-origin-pull-ca.pem"
if [ ! -f "$CLOUDFLARE_AOP_CA_FILE" ]; then
  echo "ERROR: $CLOUDFLARE_AOP_CA_FILE not found on this VPS host."
  echo "nginx/conf.d/crm.conf, landing.conf and default-server.conf all"
  echo "reference this path via ssl_client_certificate (Authenticated"
  echo "Origin Pulls, observation phase — see"
  echo "docs/runbooks/origin-mtls-and-firewall.md §2a). nginx will fail"
  echo "to start without it. Fix: place the Cloudflare origin-pull CA at"
  echo "this exact path on the host (runbook §2a step 1) then re-run this"
  echo "deploy. Refusing to proceed with the container swap — the"
  echo "currently-running api/nginx containers are left as-is by THIS"
  echo "step (this does not cover the rarer path where Step 1 above has"
  echo "already reset the whole stack via 'down --remove-orphans' after a"
  echo "postgres network conflict — see that step's own 2026-07-31"
  echo "incident comment; if that branch fired, nginx was already stopped"
  echo "before this preflight ever ran)."
  exit 1
fi
if command -v openssl >/dev/null 2>&1; then
  if ! openssl x509 -in "$CLOUDFLARE_AOP_CA_FILE" -noout -subject >/dev/null 2>&1; then
    echo "ERROR: $CLOUDFLARE_AOP_CA_FILE exists but is not a valid X.509"
    echo "certificate (openssl x509 -noout -subject failed on it). This is"
    echo "the same failure shape runbook §2a step 1 warns about — a plain"
    echo "curl can silently save an HTML error page (HTTP 200) instead of"
    echo "the real PEM, and nginx fails to start on such a file with"
    echo "PEM_read_bio_X509_AUX() failed. Fix: re-download per §2a step 1"
    echo "and re-run BOTH commands there (the download AND the openssl"
    echo "verification) before re-running this deploy. Refusing to proceed"
    echo "with the container swap — same untouched-containers caveat as"
    echo "the existence check above."
    exit 1
  fi
else
  echo "::warning::openssl not found on this host — skipped the certificate-content validation (existence check above still passed)."
fi
echo "==> Preflight OK: $CLOUDFLARE_AOP_CA_FILE present on host and validated as a real certificate"

# ── Step 3: start / update api + nginx with new GHCR images ──────────────────────
# DDL is already applied — new api image will see the columns and indexes.
# --remove-orphans cleans up any containers from old service names.
echo "==> Starting / updating api and nginx (no-rebuild — GHCR images)"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  up -d --remove-orphans

# >>> extraction-entry-attach
# The opt-in extraction worker runs in its own compose project, which this
# script never names (ADR 2026-11-03 §8.6). It owns the internal network
# below; `api` is its caller (§2.4). A recreated `api` loses a runtime
# attachment, so re-attach it after every `up`. Soft by design: no network
# means extraction is not installed, and any failure here is a warning,
# never a failed deploy. Rehearsed by scripts/devops/rehearse-extraction-deploy-paths.sh.
EXTRACTION_ENTRY_NETWORK=crm-extraction-entry
if docker network inspect "$EXTRACTION_ENTRY_NETWORK" >/dev/null 2>&1; then
  # Only the network the extraction project created: internal, with its project label.
  # A same-named network from anywhere else is not joined.
  entry_props="$(docker network inspect -f '{{.Internal}} {{index .Labels "com.docker.compose.project"}}' \
    "$EXTRACTION_ENTRY_NETWORK" 2>/dev/null || true)"
  api_cid="$(docker compose -f docker-compose.prod.yml -f docker-compose.ghcr.yml \
    --env-file .env.production ps -q api 2>/dev/null || true)"
  # The project name, derived: this script never spells the project out (the isolation guard).
  if [ "$entry_props" != "true ${EXTRACTION_ENTRY_NETWORK%-entry}" ]; then
    echo "::warning::extraction entry: $EXTRACTION_ENTRY_NETWORK is not the extraction project's internal network ($entry_props); not attaching"
  elif [ -z "$api_cid" ]; then
    echo "::warning::extraction entry: no api container to attach"
  elif docker inspect -f '{{json .NetworkSettings.Networks}}' "$api_cid" 2>/dev/null \
      | grep -q "\"$EXTRACTION_ENTRY_NETWORK\""; then
    echo "==> extraction entry: api already attached"
  elif docker network connect "$EXTRACTION_ENTRY_NETWORK" "$api_cid"; then
    echo "==> extraction entry: api attached"
  else
    echo "::warning::extraction entry: attaching api failed; extraction calls fail until attached"
  fi
else
  echo "==> extraction entry: network absent, nothing to attach"
fi
# <<< extraction-entry-attach

# Multipart salary activation removes the unique index the PREVIOUS
# API image needs as its ON CONFLICT arbiter. Starting a container
# only proves it was launched, not that the new API can actually
# boot. Gate the breaking DDL on readiness of the NEW container so
# a crash-loop cannot leave the database incompatible with the last
# known-good API before the replacement is known to be runnable.
echo "==> Pre-activation health check — waiting for new API container"
for i in $(seq 1 20); do
  if docker compose \
       -f docker-compose.prod.yml \
       -f docker-compose.ghcr.yml \
       --env-file .env.production \
       exec -T api \
       wget -qO- http://127.0.0.1:3001/api/health 2>/dev/null; then
    echo ""
    echo "New API healthy before multipart salary activation after ${i}x checks"
    break
  fi
  if [ "$i" -eq 20 ]; then
    echo "ERROR: new API did not become healthy within 40s; refusing breaking salary activation"
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      logs --tail=50 api
    exit 1
  fi
  sleep 2
done

# The new API no longer depends on the old receiver/month uniqueness:
# automatic idempotency is now the salary_month_initializations marker.
# Apply the breaking half only after the image swap AND the readiness
# gate above so the previous API can never observe a database without
# its ON CONFLICT arbiter merely because the replacement failed to boot.
MULTIPART_SALARY_ACTIVATE_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-04_multiple_salary_transactions_activate.sql"
if [ ! -f "$MULTIPART_SALARY_ACTIVATE_FILE" ]; then
  echo "ERROR: migration file not found at $MULTIPART_SALARY_ACTIVATE_FILE — scp-action may have flattened the tree."
  ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
  exit 1
fi

echo "==> Activating multipart salary uniqueness model — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$MULTIPART_SALARY_ACTIVATE_FILE"
echo "==> multipart salary activation applied successfully"

# Verify the API remains healthy after the schema contract changes.
echo "==> Post-activation health check — verifying API container"
for i in $(seq 1 20); do
  if docker compose \
       -f docker-compose.prod.yml \
       -f docker-compose.ghcr.yml \
       --env-file .env.production \
       exec -T api \
       wget -qO- http://127.0.0.1:3001/api/health 2>/dev/null; then
    echo ""
    echo "API healthy after multipart salary activation (${i}x checks)"
    break
  fi
  if [ "$i" -eq 20 ]; then
    echo "ERROR: API did not become healthy within 40s"
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      logs --tail=50 api
    exit 1
  fi
  sleep 2
done

echo "==> Smoke test — external HTTP check (CRM API, non-fatal)"
if curl -sf --max-time 15 https://app.cheekycheese.tech/api/health; then
  echo "External health check PASSED"
else
  echo "WARNING: external check failed (Cloudflare/TLS may not be configured yet)"
  echo "Internal API is healthy — stack is running correctly"
fi

# ADR 2026-10-17-db-least-privilege-roles, measure 2: a `permission denied` /
# SQLSTATE 42501 in the NEW api container's logs is REPORTED here, loudly, and does NOT
# fail the deploy (REPORT-ONLY, decided in the PR #1041 review): a log line is not a
# channel a stranger cannot write to, and a gate a stranger can trip blocks releases on
# demand and teaches people to disable it. The owner is reached by the standing watch
# (api-permission-denied-watch.yml). What gates is the journal read at the end of this
# block: a channel a request cannot write (see the runbook).
# What STAYS fatal is our own tooling failing to LOOK: an unreadable log, no python3, a
# filter that fails its canary. "Could not look" must not read as "nothing there", and
# no request can cause any of them.
# The window opens at DEPLOY_STARTED_AT, so the old container's history is not
# this deploy's business. Only metadata is printed, never the matching lines: this log is
# public. Scope: only what the API did while booting and during the health checks.
# A cron that fires hours later is the standing watch's job, not this scan's.
# COVERAGE DEPENDS ON THE API LOGGING THE CONTRACT LINE (PR #1042):
# `db_privilege_denied sqlstate=42501 table=<T> ctx=<C>`. A Drizzle error's message is
# `Failed query: ...` and the 42501 lives on `.cause`, so until the chokepoint is deployed
# a swallowed privilege error will not match here either. The contract is the primary
# pattern; `permission denied` / `must be owner` are belt and braces (see the checker).
# PATTERN: keep identical to scripts/devops/check-api-permission-denied.sh
# (--print-pattern); tests/test-check-api-permission-denied.sh fails on drift.
PERMISSION_DENIED_RE='\[DatabasePrivilege\] db_privilege_denied.*sqlstate=42501|permission denied|must be (owner|superuser)'
# The contract alone (--print-contract-pattern): the ONLY pattern allowed to fail this deploy.
PERMISSION_DENIED_CONTRACT_RE='\[DatabasePrivilege\] db_privilege_denied.*sqlstate=42501'
# SR-H-5: the API's Fastify request logger writes `req.url` (query string included) and,
# for a 404, the requested path into pino JSON records, so an ANONYMOUS request such as
# `GET /api/health?code=42501` would otherwise fail this deploy. These records are dropped
# or stripped before matching: below level 50 dropped, from level 50 up without req/res/reqId.
# Only a line that STARTS as a JSON object (after docker's `service | timestamp ` prefix) is
# touched, so an attacker cannot get a genuine text line dropped by echoing `{...}`.
# FAIL-OPEN IS THE WRONG DIRECTION FOR A FILTER THAT REMOVES ATTACKER TEXT (SR-H-7).
# Docker's json-file driver splits a log line over 16384 bytes and `--timestamps` stamps
# EACH chunk, inline: a 16.5 KB pino record arrives with a second timestamp inside it. A
# stamp that lands between JSON tokens made `json.loads` raise, and the old code kept the
# line verbatim, `req.url` included; the client chooses where it lands (pino doubles each
# `"` it escapes, so the byte count is theirs to tune). So:
#   1. the level is read from the TEXT (`{"level":NN`), never from a parse: below 50 the
#      record is dropped before json.loads is even tried;
#   2. a record that will not parse has its embedded stamps stripped and is parsed again
#      (a split record then parses);
#   3. one that still will not, but LOOKS like pino (`{"level":`), is DROPPED, never kept,
#      and counted: the count is written to the file named in argv[1] and printed, so the
#      discard is visible rather than silent.
#
# Fail closed: no python3 (a documented VPS dependency already, see check-backup-freshness.sh),
# a crash, a python3 that exits 0 and prints nothing, or one that just copies its input
# (a broken shim or version-manager wrapper) fails the deploy, never "nothing found".
# The last two are caught by a CANARY pushed through the same invocation (below).
# --- BEGIN LOGSCAN_REQ_FILTER
read -r -d '' LOGSCAN_REQ_FILTER <<'PYEOF' || true
import json, re, sys
pre = re.compile(r"^((?:[^|{]{0,60}\| )?(?:\d{4}-\d\d-\d\dT[0-9:.]{8,20}Z )?)(\{.*)$")
lvl = re.compile(r'^\{"level":(\d{1,3})(?![0-9])')
stamp = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z ")
unparsed = 0
for raw in sys.stdin.buffer:
    line = raw.decode("utf-8", "replace").rstrip("\r\n")
    looks = False
    out = line
    try:
        m = pre.match(line)
        if m:
            head, rest = m.group(1), m.group(2)
            looks = rest.startswith('{"level":')
            lm = lvl.match(rest)
            if lm and int(lm.group(1)) < 50:
                out = None
            else:
                rec = None
                for cand in (rest, stamp.sub("", rest)):
                    try:
                        rec = json.loads(cand)
                        break
                    except Exception:
                        pass
                if isinstance(rec, dict):
                    for k in ("req", "res", "reqId"):
                        rec.pop(k, None)
                    out = head + json.dumps(rec, separators=(",", ":"))
                elif looks:
                    out = None
                    unparsed += 1
    except Exception:
        if looks:
            out = None
            unparsed += 1
    if out is not None:
        print(out)
if len(sys.argv) > 1:
    with open(sys.argv[1], "w") as f:
        f.write(str(unparsed))
PYEOF
# --- END LOGSCAN_REQ_FILTER
echo "==> Scanning the new api container's logs for permission denied / 42501 (since ${DEPLOY_STARTED_AT})"
if ! API_LOGS_SINCE_DEPLOY="$(docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  logs --no-color --since "${DEPLOY_STARTED_AT}" api 2>&1)"; then
  echo "ERROR: could not read the api container's logs; refusing to pass the 42501 check unread"
  exit 1
fi
# SR-M-8 / SR-M-12: a canary goes through the SAME invocation, and the filter must do every
# job it exists for. keep = a level-50 record WITH a req and a reqId, which must come back
# EXACTLY with both removed (a python3 that only drops level 30 leaves the req in); drop = a
# level-30 record, which must not come back; cut = a truncated level-50 record, which must not
# come back AND must be counted as unparsed. An empty-output or copy-input python3 returns
# the wrong set altogether. Whole-line matches: the canaries are un-prefixed, which no real
# compose-prefixed log line can equal.
LOGSCAN_CANARY_KEEP_IN='{"level":50,"reqId":"req-canary","req":{"method":"GET","url":"/canary?LOGSCAN_CANARY_REQ"},"msg":"LOGSCAN_CANARY"}'
LOGSCAN_CANARY_KEEP='{"level":50,"msg":"LOGSCAN_CANARY"}'
LOGSCAN_CANARY_DROP='{"level":30,"msg":"LOGSCAN_CANARY_DROP"}'
LOGSCAN_CANARY_CUT='{"level":50,"reqId":"req-canary","req":{"method":"GET","url":"/canary?LOGSCAN_CANARY_CUT"'
LOGSCAN_COUNTFILE="$(mktemp)"
if ! command -v python3 >/dev/null 2>&1 \
  || ! API_LOGS_FILTERED_ALL="$( { printf '%s\n%s\n%s\n' "$LOGSCAN_CANARY_KEEP_IN" "$LOGSCAN_CANARY_DROP" "$LOGSCAN_CANARY_CUT"; printf '%s\n' "$API_LOGS_SINCE_DEPLOY"; } | python3 -c "$LOGSCAN_REQ_FILTER" "$LOGSCAN_COUNTFILE")"; then
  rm -f "$LOGSCAN_COUNTFILE"
  echo "ERROR: could not filter the api logs (python3 missing or failed); refusing to pass the 42501 check unread"
  exit 1
fi
LOGSCAN_UNPARSED="$(cat "$LOGSCAN_COUNTFILE" 2>/dev/null || true)"
rm -f "$LOGSCAN_COUNTFILE"
# NEVER `printf "$BIG" | grep -q ...` in this script: it runs under `set -o pipefail`, and
# `grep -q` exits at the first match while printf is still writing. With enough input printf
# dies of SIGPIPE (141), the pipeline reports failure, and a canary that IS present reads as
# missing. That is exactly what failed the first real deploy: the unit tests used a few KB of
# log, production has hundreds. `grep -c` always reads to the end, so nothing is cut short.
logscan_has_line() { # <text> <whole line to look for>
  local n
  n="$(printf '%s\n' "$1" | grep -cxF -- "$2" || true)"
  [ "${n:-0}" -ge 1 ]
}
if ! logscan_has_line "$API_LOGS_FILTERED_ALL" "$LOGSCAN_CANARY_KEEP" \
  || logscan_has_line "$API_LOGS_FILTERED_ALL" "$LOGSCAN_CANARY_KEEP_IN" \
  || logscan_has_line "$API_LOGS_FILTERED_ALL" "$LOGSCAN_CANARY_DROP" \
  || logscan_has_line "$API_LOGS_FILTERED_ALL" "$LOGSCAN_CANARY_CUT"; then
  echo "ERROR: the log filter did not behave (canary check failed); refusing to pass the 42501 check unread"
  exit 1
fi
case "$LOGSCAN_UNPARSED" in '' | *[!0-9]*)
  echo "ERROR: the log filter reported no usable unparsed count; refusing to pass the 42501 check unread"
  exit 1 ;;
esac
if [ "$LOGSCAN_UNPARSED" -lt 1 ]; then
  echo "ERROR: the log filter did not count the truncated canary (canary check failed); refusing to pass the 42501 check unread"
  exit 1
fi
LOGSCAN_UNPARSED=$((LOGSCAN_UNPARSED - 1))
API_LOGS_FILTERED="$(printf '%s\n' "$API_LOGS_FILTERED_ALL" | grep -vxF "$LOGSCAN_CANARY_KEEP" || true)"
if [ "$LOGSCAN_UNPARSED" -gt 0 ]; then
  echo "::warning::${LOGSCAN_UNPARSED} pino-looking api log record(s) could not be parsed and were dropped from the 42501 scan (not shown)"
fi
# NO LOG LINE BELOW FAILS THE DEPLOY (SR-H-10). Both the unanchored text patterns and the
# contract line are forgeable by an anonymous request: a Nest text log line is NOT filtered
# and carries decoded request data (Drizzle puts the query `params:` into its error message,
# and Nest logs that message as a text line). The contract's `[DatabasePrivilege]` anchor
# needs only a space and a bracket, which `%20` and `%5B` supply, and the attacker can pick
# the table name from the public list. So both are counted and REPORTED, as warnings, and a
# stranger cannot stop a release with either. The contract is still reported separately and
# first, because it is the stronger signal. See the runbook, "what the gate can and cannot
# trust".
PERMISSION_DENIED_HITS="$(printf '%s\n' "$API_LOGS_FILTERED" | grep -aEi -e "$PERMISSION_DENIED_CONTRACT_RE" | grep -c . || true)"
PERMISSION_DENIED_OTHER="$(printf '%s\n' "$API_LOGS_FILTERED" | grep -aEi -e "$PERMISSION_DENIED_RE" | grep -aEiv -e "$PERMISSION_DENIED_CONTRACT_RE" | grep -c . || true)"
if [ "${PERMISSION_DENIED_OTHER:-0}" -gt 0 ]; then
  echo "::warning::${PERMISSION_DENIED_OTHER} other api log line(s) match 'permission denied' / 'must be owner' during this deploy: reported, NOT gating (an anonymous request can forge these). Read the container logs on the VPS if this is unexpected; this log deliberately does not repeat them."
fi
if [ "${PERMISSION_DENIED_HITS:-0}" -gt 0 ]; then
  echo "::warning::[DatabasePrivilege] db_privilege_denied sqlstate=42501 appeared ${PERMISSION_DENIED_HITS} time(s) in the api logs during this deploy: reported, NOT gating (a log line can be forged by a request; the standing watch reports it to the owner). If it is real, a grant is missing or a table is misclassified: read the container logs on the VPS (docker compose logs api); this log deliberately does not repeat them."
fi
# THE JOURNAL GATES (backlog 245). The API appends every 42501 its pool sees to a file on this
# host, mounted into its container (privilege-denied-reporter.ts). A request can write a log line
# but not a file, so an entry is genuine and fails the deploy. The file outlives the container, so
# the time filter starts when the running container STARTED: until then the OLD one may write to it,
# also after the new one was created. A crash and a restart move that start: then it is the creation.
# "No entry" counts only next to a `writer alive` record of the running process: the API writes one
# at its start and every 15 minutes. Without it (the server steps in the runbook are not done, a
# full disk, or a rollback to an image from before the journal) this gate did not look: said out
# loud, not fatal, so a rollback still goes through, and the standing watch is red on it. A failed
# read, or a file the API may not write to, IS fatal.
if ! PRIVILEGE_JOURNAL="$(docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T api \
  sh -c 'f=/var/lib/crm-privilege-journal/journal.jsonl; [ -e "$f" ] || { echo idle; exit; }; [ -w "$f" ] || exit 1; if [ -n "$(find "$f" -mmin -45)" ]; then echo written; else echo idle; fi; cat "$f"' </dev/null)"; then
  echo "ERROR: the api container's privilege journal cannot be read or written; refusing to pass the 42501 check unread"
  exit 1
fi
case "$PRIVILEGE_JOURNAL" in
  written* | idle*) ;;
  *)
    echo "ERROR: unexpected answer while reading the privilege journal; refusing to pass the 42501 check unread"
    exit 1 ;;
esac
PRIVILEGE_JOURNAL_CONTAINER="$(docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  ps -q api | xargs docker inspect -f '{{.RestartCount}} {{.Created}} {{.State.StartedAt}}' || true)"
case "$PRIVILEGE_JOURNAL_CONTAINER" in
  [0-9]*\ 20[0-9][0-9]-*T*Z\ 20[0-9][0-9]-*T*Z) ;;
  *)
    echo "ERROR: could not read when the api container started; refusing to pass the 42501 check unread"
    exit 1 ;;
esac
read -r PRIVILEGE_JOURNAL_RESTARTS PRIVILEGE_JOURNAL_SINCE PRIVILEGE_JOURNAL_STARTED <<<"$PRIVILEGE_JOURNAL_CONTAINER"
# To the millisecond without the Z, as in a record: Docker prints up to nine digits and drops
# trailing zeros ("31.5Z", "31Z"), and times of unequal length do not compare as text.
journal_time() { local t="${1%Z}"; [[ "$t" == *.* ]] || t="$t."; t="${t}000"; printf %s "${t:0:23}"; }
PRIVILEGE_JOURNAL_STARTED="$(journal_time "$PRIVILEGE_JOURNAL_STARTED")"
PRIVILEGE_JOURNAL_SINCE="$(journal_time "$PRIVILEGE_JOURNAL_SINCE")"
[ "$PRIVILEGE_JOURNAL_RESTARTS" != 0 ] || PRIVILEGE_JOURNAL_SINCE="$PRIVILEGE_JOURNAL_STARTED"
# A container this deploy did not recreate is older; its older entries are not this deploy's.
[[ "$PRIVILEGE_JOURNAL_SINCE" > "$DEPLOY_STARTED_AT" ]] || PRIVILEGE_JOURNAL_SINCE="$(journal_time "$DEPLOY_STARTED_AT")"
# "<refusals> <other lines>". Characters 8-30 of a record are its time to the millisecond. A line of another
# shape (a full disk cut it off) is no refusal: it is said apart, and the standing watch is red on it.
PRIVILEGE_JOURNAL_COUNTS="$(printf '%s\n' "$PRIVILEGE_JOURNAL" | awk -v since="$PRIVILEGE_JOURNAL_SINCE" 'NR == 1 { next } !/^[{]"ts":"[0-9-]+T[0-9:.]+Z","line":"(writer alive|db_privilege_denied sqlstate=42501 [^"]+)"[}]$/ { odd++; next } !/"writer alive"[}]$/ && substr($0, 8, 23) >= since { n++ } END { print n + 0, odd + 0 }')"
if [ "${PRIVILEGE_JOURNAL_COUNTS% *}" -gt 0 ]; then
  echo "::error::the API was refused by Postgres (sqlstate 42501): ${PRIVILEGE_JOURNAL_COUNTS% *} record(s) in its privilege journal since ${PRIVILEGE_JOURNAL_SINCE}Z. A grant is missing or a table is misclassified. The new containers are already running; read /opt/crm/privilege-journal/journal.jsonl on the VPS for the tables."
  exit 1
fi
if [ "${PRIVILEGE_JOURNAL_COUNTS#* }" -gt 0 ]; then
  echo "::warning::${PRIVILEGE_JOURNAL_COUNTS#* } line(s) in the privilege journal are not records the API writes, so the 42501 gate cannot say it passed. Usually a full disk cut a record off. Clear them as api-permission-denied-runbook.md says; the standing watch is red until then."
elif printf '%s\n' "$PRIVILEGE_JOURNAL" | awk -v started="$PRIVILEGE_JOURNAL_STARTED" 'NR == 1 && $0 != "written" { exit } /"line":"writer alive"[}]$/ && substr($0, 8, 23) >= started { ok = 1 } END { exit !ok }'; then
  echo "No permission denied / 42501 gate passed: the running API writes its privilege journal, no refusal in it since ${PRIVILEGE_JOURNAL_SINCE}Z."
else
  echo "::warning::the 42501 gate DID NOT LOOK: the running api container wrote no mark into its privilege journal. The server steps of api-permission-denied-runbook.md are not done, it cannot write the file (see 'privilege journal not writable' in its logs), or its image is from before the journal (a rollback)."
fi
echo "The log scan is report-only and never fails the deploy; scanned $(printf '%s\n' "$API_LOGS_SINCE_DEPLOY" | grep -c .) api log line(s) since ${DEPLOY_STARTED_AT}"

# task-infra-locale-edge (security-review round 1, HIGH-2 follow-up;
# hardened in round 2, LOW-3): unlike the CRM API check above (kept
# non-fatal, tolerates the DNS/TLS-not-configured-yet state a
# brand-new deployment can be in), this checks nginx's LANDING
# server block and is FATAL — nginx/Dockerfile's HIGH-2 fix (see
# scripts/devops/locale-routing-runbook.md §11) closes the
# config-injection vector that could make nginx fail to start, but
# this is the last line of defence against ANY OTHER future config
# mistake (not just build-arg injection) that produces the same
# failure mode: image builds fine, container crash-loops on boot,
# `docker compose up -d` still reports success, and without this
# check the deploy step would too — silently taking down the whole
# public site (landing AND, since nginx is shared, CRM) with a
# green pipeline.
#
# round 2 (LOW-3): the FIRST version of this check hit the public
# hostname (`https://cheekycheese.tech/`), meaning the VPS made an
# outbound request through Cloudflare and back to itself (a
# hairpin round-trip) — a transient CF blip or DNS hiccup unrelated
# to nginx's own health would fail the deploy. Fixed by hitting
# nginx's PUBLISHED PORT directly on loopback
# (`docker-compose.prod.yml` maps `80:80`/`443:443` to the host)
# with an explicit Host header, so the request still goes THROUGH
# nginx (exercises the real landing.conf server block, the
# locale-detect njs module, the merge-order guard — everything
# this PR added) but never leaves the VPS or depends on Cloudflare/
# DNS being reachable. Port 80 (not 443): no TLS handshake/cert
# complexity to add here, and the :80 server block runs the exact
# same locale-redirect logic as :443 (see nginx/conf.d/landing.conf
# — both blocks are kept in sync deliberately). Checks `/` (root)
# AND one locale-prefixed URL (`/uk/`) — the latter is safe to
# check regardless of feature/landing-i18n merge state: unmerged,
# the locale-edge guard (see runbook §4) makes `/uk/` fall back to
# a plain EN 200, not a 404 — still passes this check either way.
echo "==> Smoke test — landing origin through local nginx, Host header (FATAL)"
if curl -sf --max-time 15 -H 'Host: cheekycheese.tech' http://127.0.0.1/ > /dev/null \
   && curl -sf --max-time 15 -H 'Host: cheekycheese.tech' http://127.0.0.1/uk/ > /dev/null; then
  echo "Landing origin health check PASSED (/ and /uk/ both 200)"
else
  echo "ERROR: nginx is not returning 200 on / and/or /uk/ for the landing Host header."
  echo "This means nginx failed to start or is misconfigured — the deploy is NOT healthy"
  echo "even though earlier internal checks passed. See scripts/devops/locale-routing-runbook.md"
  echo "§11 for the config-injection class this guards against, and §6 for the general"
  echo "check-locale-routing.sh dry-run workflow to diagnose locally."
  exit 1
fi

# security review round 1 (PR #429, MED-3): scripts/devops/check-
# security-headers.sh was written to catch the HSTS/CSP/X-Frame-
# Options-loss class of regression (crm.conf's add_header-
# inheritance bug, and the Turnstile/R2 CSP-content gaps) but was
# never actually wired into anything — a repeat of exactly this
# bug class would ship silently through a green pipeline, same
# failure mode the landing check above already guards against for
# locale-routing. FATAL for the same reason: this is a "did nginx
# end up serving the config we think it did" class of check, not
# a soft warning. Hits 127.0.0.1 (not the public hostnames) for
# the SAME reason as the landing check immediately above (round 2,
# LOW-3 there) — avoids a Cloudflare/DNS hairpin dependency on
# what is fundamentally a "is nginx's OWN config correct" check.
# The script itself was scp'd to /opt/crm/scripts/devops/ in the
# copy-compose job above (see that step's comment) — it is not
# part of the VPS's normal file set otherwise.
#
# task-csp-reports-and-flip (Part B, security review round 2 LOW
# fix): explicit `[ -f ]` check BEFORE invoking the script —
# previously a scp failure/partial-tree (the exact "scp-action
# flattened the tree" class already guarded against for every DDL
# file above) would surface here as a bare `bash: ... No such
# file or directory` (exit 127), indistinguishable at a glance
# from the script itself failing its checks. Fails loud with the
# SAME diagnostic shape as the DDL guards for consistency.
#
# $CRM_CSP_MODE is already exported into this shell (see this
# step's `env:`/`envs:` above — same SSH env-passthrough
# mechanism as $IMAGE_TAG/$GH_ACTOR), sourced from this
# workflow's top-level `env:` block (single source of truth), so
# the guard below checks whichever CSP header name CRM is
# actually sending — matches the build-arg passed to the nginx
# image above. No explicit prefix needed on the invocation.
echo "==> Smoke test — security headers (HSTS/CSP), both domains via local nginx (FATAL)"
SECURITY_HEADERS_SCRIPT="/opt/crm/scripts/devops/check-security-headers.sh"
if [ ! -f "$SECURITY_HEADERS_SCRIPT" ]; then
  echo "ERROR: guard script not found at $SECURITY_HEADERS_SCRIPT — scp-action may have flattened the tree (see copy-compose job)."
  ls -la /opt/crm/scripts/devops/ 2>/dev/null || true
  exit 1
fi
if bash "$SECURITY_HEADERS_SCRIPT" http://127.0.0.1; then
  echo "Security headers check PASSED"
else
  echo "ERROR: nginx is not serving the expected security headers (HSTS/CSP/etc.) on one"
  echo "or both domains. This means a regression of the class fixed in PR #429 (nginx's"
  echo "add_header inheritance gotcha, or an incomplete/missing CSP directive) shipped —"
  echo "see scripts/devops/check-security-headers.sh's own header comment and"
  echo "scripts/devops/csp-report-only-rollout-runbook.md for how to diagnose locally."
  exit 1
fi

# security audit 2026-07-27 (MED-1/MED-5), gate added in the PR #439
# follow-up: same FATAL pattern as the security-headers check
# immediately above — this is the "did nginx end up serving the
# config we think it did" class of check, not a soft warning.
# Covers body-size limits, the default_server catch-all, the
# real-visitor regression guard (sends CF-Connecting-IP like
# Cloudflare would and asserts it is NOT rejected — POSTs to the
# real, public, GET-only /api/health, never touches the
# DB/S3/business logic), AND (security review, PR #439 follow-up,
# MED-3) a STATIC assertion that the origin gate's geo block is
# actually keyed on $realip_remote_addr, not $remote_addr — see
# that check's own header comment for why a plain HTTP probe
# cannot catch a reversion to the reverted-PR-#437 bug on its own.
#
# NGINX_EXEC_CMD gives that static check docker exec access to the
# running nginx container's compiled config (`nginx -T`) — same
# compose-file/env-file invocation already used for `exec -T
# postgres` a few steps above in this same script. Without it the
# check degrades to an explicit SKIP (see the script's own
# NGINX_EXEC_CMD handling), never a silent PASS.
export NGINX_EXEC_CMD="docker compose -f docker-compose.prod.yml -f docker-compose.ghcr.yml --env-file .env.production exec -T nginx"
echo "==> Smoke test — nginx perimeter (body limits, default_server, gate wiring), via local nginx (FATAL)"
NGINX_PERIMETER_SCRIPT="/opt/crm/scripts/devops/check-nginx-perimeter.sh"
if [ ! -f "$NGINX_PERIMETER_SCRIPT" ]; then
  echo "ERROR: guard script not found at $NGINX_PERIMETER_SCRIPT — scp-action may have flattened the tree (see copy-compose job)."
  ls -la /opt/crm/scripts/devops/ 2>/dev/null || true
  exit 1
fi
if bash "$NGINX_PERIMETER_SCRIPT" http://127.0.0.1; then
  echo "nginx perimeter check PASSED"
else
  echo "ERROR: nginx is not enforcing the expected request-body limits, the default_server"
  echo "catch-all is missing, real Cloudflare-forwarded visitors are being blocked, and/or"
  echo "the origin gate's geo block is no longer keyed on \$realip_remote_addr."
  echo "This means a regression of the class fixed in the 2026-07-27 security audit / PR #439"
  echo "(client_max_body_size silently reverted to nginx's 1 MB default, an unmatched Host"
  echo "falling through to a real vhost again, or a source-IP gate filtering on the"
  echo "client-supplied CF-Connecting-IP header instead of the real TCP peer) shipped — see"
  echo "scripts/devops/check-nginx-perimeter.sh's own header comment."
  exit 1
fi

# ── Step 3.5: drop_cascade_origin marker — SECOND PASS (idempotent, PERMANENT) ────
# security-review PR #443 (HIGH-1, round 4; confirmed safe-forever, round 5/6): Step
# 2k's application of this SAME file only catches rows that exist AT THE MOMENT it
# runs — which is BEFORE Step 3 restarts api/nginx. While the pull/restart/health-
# check sequence in Step 3 is in flight, the OLD api container (the PREVIOUS
# deploy's image, unaware of this column) is still the one answering real traffic
# and can still insert FRESH admin-declared DROP_PENDING_PAYOUT rows with
# drop_cascade_origin = NULL — the exact row shape Step 2k's UPDATE exists to
# sweep, just created a moment too late for that sweep to see them. Left uncaught
# until the NEXT deploy (which could be days later — the marker's own scheduled
# weekly rebuild is the only guaranteed upper bound), each such row would be
# wrongly BLOCKED from a legitimate COMPANY_ACCOUNT settle by the `<> false` guard
# in `settleByAdmin` — the same "company owes a real person and can't pay them
# from the account that is actually holding the money" class of harm HIGH-1 exists
# to prevent, just re-opened by the deploy window itself for however long the next
# deploy takes to arrive.
#
# security-review PR #443/#447 (round 6) — image ROLLBACK is only PARTIALLY
# covered, not fully. The same gap re-opens on an image ROLLBACK to a pre-#443
# build (old image running again, unaware of the column) — but a rollback
# happening MORE than 24h after this environment's first marker application falls
# OUTSIDE STEP 3's `first_applied_at + 24h` window: rows the rolled-back image
# books stay NULL and must be stamped manually (see the runbook). This second pass
# closes the cutover-window race of THIS deploy, not an arbitrarily-late rollback.
#
# Fix: re-apply the SAME marker file — its STEP 1 (state-table anchor) and STEP 2
# (schema) are both no-ops by now (state already stamped, column/nullability/
# default already converged, by Step 2k above); its STEP 3 UPDATE is idempotent
# (`WHERE ... IS NULL` — a row it already fixed no longer matches) — AFTER Step 3's
# `docker compose up -d` AND after every FATAL health/smoke-check above have
# already passed. By this point the api container has been recreated from the NEW
# image and has answered a healthy `/api/health` — the OLD image is confirmed
# stopped and no further stragglers from THIS cutover can be created.
#
# Round 5/6: safe to leave BOTH passes wired PERMANENTLY (this environment's own
# `first_applied_at + 24h` has elapsed) — once elapsed, STEP 3 is a permanent
# 0-row no-op (`first_applied_at` is never re-stamped), so it can never mask a
# future regression that forgets to stamp the column.
#
# NOT gated behind any opt-in flag: this is a mechanical closing of a narrow,
# well-understood deploy-window race — it needs no owner judgment call the way
# the (now de-wired, see the precount step above) one-time historical backfill
# did. Runs UNCONDITIONALLY (same file-presence guard as Step 2k — soft-skip
# on a rollback to an older commit), same as Step 2k itself — no per-run business decision
# needed here.
if [ ! -f "$DROP_CASCADE_MARKER_FILE" ]; then
  echo "::notice::drop_cascade_origin marker DDL not found at $DROP_CASCADE_MARKER_FILE — the deployed commit is older than this file (a rollback). Skipping the second pass."
  echo "=== drop_cascade_origin marker — SECOND PASS — SKIPPED (the deployed commit does not have the file) ===" >> /opt/crm/.last-ddl-summary.txt
else
  echo "==> Applying drop_cascade_origin marker DDL SECOND PASS (idempotent, sweeps deploy-window stragglers; new guarded api image already live+healthy) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== drop_cascade_origin marker — SECOND PASS, post-cutover sweep (2026-07-27_drop_cascade_origin_marker.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
      < "$DROP_CASCADE_MARKER_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> drop_cascade_origin marker SECOND PASS applied successfully"
fi

# ── retained-share IOU close, ONE-TIME data-fix (owner decision 2026-12-05, after #1594) ──
# Source: apps/api/drizzle/manual/2026-12-06_retained_iou_close.sql
# Closes the open company IOUs booked before #1594 for a share the payer already kept
# (transaction PAID + funding_source RETAINED, obligation CANCELLED). MUST follow the container
# swap and the post-activation health check: the #1594 API is live, so no such row can be booked
# again. Creates NO relation: it writes into _retained_iou_close_backup_20261206 (class E, created
# before the grants by 2026-12-06_retained_iou_close_backup.sql) and fails loud without it; the
# table comment is the run marker. One DO block = one transaction; lock_timeout 5s; fail-loud
# count checks roll everything back. Runs once: later deploys print "already applied, skipped".
# Output is aggregate counts only. De-wire into KNOWN_NOT_WIRED after the prod run.
# SKIPPED on a rollback deploy (CR-M-2 / SO-2 of PR #1596) so a rollback never runs a one-time
# data change: a rollback restores a known state, it does not move data forward. No psql call
# means no run marker, so the next forward deploy runs the close. The first layer is the
# hard-required rollback preflight in deploy.yml: it refuses a rollback target older than this
# wiring, so a rollback image always has the #1594 API; this skip is the second layer. The
# NOTICE / summary lines are also appended to /opt/crm/.last-ddl-summary.txt (job summary);
# `set -o pipefail` (top of file) keeps a psql failure fatal through the tee. VERBOSITY=terse:
# an error keeps its primary line, DETAIL / CONTEXT (row values) stay out of the public log.
RETAINED_IOU_CLOSE_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-06_retained_iou_close.sql"

if [ "$DEPLOY_IS_ROLLBACK" = "true" ]; then
  echo "::notice::retained IOU close SKIPPED: rollback deploy (image_tag=${IMAGE_TAG}); run marker not set, the next forward deploy runs it."
  echo "=== retained IOU close — SKIPPED (rollback deploy; run marker not set) ===" >> /opt/crm/.last-ddl-summary.txt
else
  if [ ! -f "$RETAINED_IOU_CLOSE_FILE" ]; then
    echo "ERROR: data-fix file not found at $RETAINED_IOU_CLOSE_FILE — scp-action may have flattened the tree."
    ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
    exit 1
  fi

  echo "==> Applying retained IOU close (one-time data-fix, one transaction) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== retained IOU close, one-time data-fix (2026-12-06_retained_iou_close.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
      < "$RETAINED_IOU_CLOSE_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> retained IOU close applied successfully"
fi

# ── cash manager snapshot backfill, ONE-TIME data-fix (manager-role plan PR 7a) ──
# Source: apps/api/drizzle/manual/2026-12-07_cash_manager_snapshot_backfill.sql
# Copies the income's manager snapshot onto the IOU and cash rows of a period after 2026-11
# written before PR 7a (through the income, or through the payout batch), only where
# manager_id IS NULL. MUST follow the container swap and the post-activation health check: the
# PR 7a API is live, so every row written from then on carries its snapshot. Creates no relation.
# One DO block = one transaction; lock_timeout 5s; a row holding a manager other than its income
# or batch gives raises and rolls everything back. Idempotent: a replay writes nothing new and
# prints zero counts. Output is aggregate counts only. SKIPPED on a rollback deploy, like the
# retained IOU close above. De-wire into KNOWN_NOT_WIRED after the prod run.
CASH_MANAGER_BACKFILL_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-07_cash_manager_snapshot_backfill.sql"

if [ "$DEPLOY_IS_ROLLBACK" = "true" ]; then
  echo "::notice::cash manager snapshot backfill SKIPPED: rollback deploy (image_tag=${IMAGE_TAG})."
  echo "=== cash manager snapshot backfill — SKIPPED (rollback deploy) ===" >> /opt/crm/.last-ddl-summary.txt
else
  if [ ! -f "$CASH_MANAGER_BACKFILL_FILE" ]; then
    echo "ERROR: data-fix file not found at $CASH_MANAGER_BACKFILL_FILE — scp-action may have flattened the tree."
    ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
    exit 1
  fi

  echo "==> Applying cash manager snapshot backfill (one-time data-fix, one transaction) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== cash manager snapshot backfill, one-time data-fix (2026-12-07_cash_manager_snapshot_backfill.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
      < "$CASH_MANAGER_BACKFILL_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> cash manager snapshot backfill applied successfully"
fi

# ── on-chain claim backfill, ONE-TIME data-fix (#1688) ──
# Source: apps/api/drizzle/manual/2026-12-27_onchain_claim_backfill.sql
# Writes the missing consumed_tx_hashes claims of old settled incomes and salaries. After the
# container swap and the health check, with the other one-time data-fixes. One transaction; any
# other set of rows than the approved one raises and rolls everything back: the new code is live by
# then, and later deploys stop here too until it is solved ("WHEN IT REFUSES" in the file). A replay
# writes nothing. SKIPPED on a rollback deploy. De-wire into KNOWN_NOT_WIRED after the prod run.
ONCHAIN_CLAIM_BACKFILL_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-27_onchain_claim_backfill.sql"

if [ "$DEPLOY_IS_ROLLBACK" = "true" ]; then
  echo "::notice::on-chain claim backfill SKIPPED: rollback deploy (image_tag=${IMAGE_TAG})."
  echo "=== on-chain claim backfill — SKIPPED (rollback deploy) ===" >> /opt/crm/.last-ddl-summary.txt
else
  if [ ! -f "$ONCHAIN_CLAIM_BACKFILL_FILE" ]; then
    echo "ERROR: data-fix file not found at $ONCHAIN_CLAIM_BACKFILL_FILE — scp-action may have flattened the tree."
    ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
    exit 1
  fi

  echo "==> Applying on-chain claim backfill (one-time data-fix, one transaction) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== on-chain claim backfill, one-time data-fix (2026-12-27_onchain_claim_backfill.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
      < "$ONCHAIN_CLAIM_BACKFILL_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> on-chain claim backfill applied successfully"
fi

# ── Tron claim backfill, ONE-TIME data-fix (#1721) ──
# Source: apps/api/drizzle/manual/2026-12-27_onchain_claim_backfill_tron.sql
# The same step for the transfers that a tronscan.org link names: same rules, same refusal, same
# replay. Its own file, because its set of rows is approved on its own.
TRON_CLAIM_BACKFILL_FILE="/opt/crm/apps/api/drizzle/manual/2026-12-27_onchain_claim_backfill_tron.sql"

if [ "$DEPLOY_IS_ROLLBACK" = "true" ]; then
  echo "::notice::Tron claim backfill SKIPPED: rollback deploy (image_tag=${IMAGE_TAG})."
  echo "=== Tron claim backfill — SKIPPED (rollback deploy) ===" >> /opt/crm/.last-ddl-summary.txt
else
  if [ ! -f "$TRON_CLAIM_BACKFILL_FILE" ]; then
    echo "ERROR: data-fix file not found at $TRON_CLAIM_BACKFILL_FILE — scp-action may have flattened the tree."
    ls -la /opt/crm/apps/api/drizzle/manual/ 2>/dev/null || true
    exit 1
  fi

  echo "==> Applying Tron claim backfill (one-time data-fix, one transaction) — user=${PGUSER} db=${PGDB}"
  {
    echo "=== Tron claim backfill, one-time data-fix (2026-12-27_onchain_claim_backfill_tron.sql) ==="
    docker compose \
      -f docker-compose.prod.yml \
      -f docker-compose.ghcr.yml \
      --env-file .env.production \
      exec -T postgres \
      psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction \
      < "$TRON_CLAIM_BACKFILL_FILE" 2>&1
  } | tee -a /opt/crm/.last-ddl-summary.txt
  echo "==> Tron claim backfill applied successfully"
fi

# ── job_opportunities role_status distribution (read-only, SR-L-2 of PR #1389) ──
# WHY THIS IS IN THE DEPLOY LOG: role_status is derived, and bumping
# ROLE_CLASSIFIER_VERSION (apps/api/src/job-sourcing/funnel/role-classifier.ts)
# re-derives every row — the recompute worker treats any row whose stored
# role_classifier_version differs from the constant as stale
# (apps/api/src/job-sourcing/runtime/recompute-worker.ts, the
# `role_classifier_version !== ROLE_CLASSIFIER_VERSION` branch). Rows the rules
# cannot classify land on PENDING until the AI pass gets to them, so the HR queue
# legitimately shrinks for a while after a bump. Without the distribution in the
# deploy log, that dip is indistinguishable from opportunities having gone
# missing, and the only way to tell them apart afterwards is a live query by hand.
#
# 100% READ-ONLY: one SELECT, no DDL and no write of any kind. NULL is its own
# GROUP BY bucket in Postgres, which is the one we most need to see — the
# technical-roles DDL adds the column NULL for every pre-existing row and
# deliberately does not backfill (apps/api/drizzle/manual/2026-11-17_technical_
# roles.sql, "BACKFILL: NOT HERE").
#
# PLACED HERE, not in the payment_type verification block ~2,900 lines above:
# that block runs before the job_opportunities table and its role_status column
# exist, where this SELECT would be a 42703/42P01 under ON_ERROR_STOP and would
# fail the deploy outright. It also runs before the container swap, so it could
# only ever report the PRE-bump distribution. Here the new image is live and has
# answered a healthy /api/health, so the numbers are the post-deploy state — and
# it stays BEFORE the final privileges check, which must remain the last database
# step (CHECK-LAST, enforced by scripts/devops/check-prod-ddl-wiring.py).
#
# NON-FATAL (round 4 review, SR-L-1). The script runs under `set -euo pipefail`,
# so without the `||` tail below an unreachable postgres or a docker hiccup here
# would abort an already-successful deploy — and everything after this line
# would be skipped: the final privileges catalog check (the CHECK-LAST gate). The visible
# outcome would be a red deploy job over a green, healthy production stack. The
# tail is an annotation and NOT a bare `|| true`: the failure stays in the log
# and on the run page, which is what verification-integrity.md asks for.
echo "==> job_opportunities role_status distribution (read-only) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  <<< "SELECT role_status, COUNT(*) FROM job_opportunities GROUP BY role_status ORDER BY role_status NULLS FIRST;" \
  || echo "::warning::role_status distribution query failed — read-only diagnostic, the deploy continues"

# ── database privileges catalog check, FINAL RUN (r5 Task 1.3c) — LAST database step ──
# Three files are applied after the first run: the multipart-salary activate file (it must
# follow the container swap), the drop_cascade_origin marker SECOND PASS (a
# post-cutover sweep) and the one-time retained IOU close, just above. This run is placed after the second pass, so nothing is
# applied after the gate and the end state of the deploy is what gets validated.
# check-prod-ddl-wiring.py enforces this (CHECK-LAST): it fails if any file psql applies
# comes after the last run of the check.
DB_PRIVILEGES_CHECK_FILE="/opt/crm/apps/api/drizzle/manual/2026-10-18_db_privileges_check.sql"

echo "==> Running database privileges catalog check, final run (read-only) — user=${PGUSER} db=${PGDB}"
docker compose \
  -f docker-compose.prod.yml \
  -f docker-compose.ghcr.yml \
  --env-file .env.production \
  exec -T postgres \
  psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 \
  < "$DB_PRIVILEGES_CHECK_FILE"
echo "==> database privileges catalog check (final) passed"

# Step 4 (drop-share pending-parity BACKFILL, one-time historical-data mutation,
# gated behind APPLY_DROP_SHARE_PENDING_PARITY_BACKFILL) used to run here, after
# Step 3's health checks. Removed 2026-08-01
# (task-infra-drop-share-backfill-dewire): the first prod run of the PRE-COUNT
# above (Step 2l, run 30691783655) printed 0 Path-B rows — nothing on prod was
# ever created via the pre-#443 bypass, so there was nothing to migrate, and the
# guarded code has been live since that same deploy, so no new such rows can
# appear either. See
# scripts/devops/drop-share-pending-parity-backfill-runbook.md for the historical
# record of why this step existed and what it would have done.

echo "==> Disk after deploy"
df -h / | tail -n 1 || true
docker system df || true

echo "==> Deploy complete. IMAGE_TAG=${IMAGE_TAG}"
