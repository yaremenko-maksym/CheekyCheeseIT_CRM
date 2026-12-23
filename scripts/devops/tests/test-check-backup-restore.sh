#!/usr/bin/env bash
# Guard tests for scripts/devops/check-backup-restore.sh (audit F4).
#
# The drill runs on the VPS: it restores the newest backup into a throwaway
# Postgres container and checks the result. Here docker, aws, df and setsid are
# PATH shims (no Docker, no network, no bucket): the docker shim logs every
# call, so the tests can assert what the drill asked docker to do (isolation
# flags, exact-name cleanup, never compose), and plays back the restore and
# verification results each case needs. Every red rule has a green twin.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

DRILL="$GUARD_DIR/check-backup-restore.sh"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
SHIMS="$WS/shims"
LOG="$WS/docker.log"
mkdir -p "$WS/tmp" "$WS/dockerroot"

guard_test_shim "$SHIMS" docker '#!/usr/bin/env bash
printf "%s\n" "$*" >>"$FAKE_DOCKER_LOG"
case "$1" in
  info)
    [ "${FAKE_DOCKER_DOWN:-}" = 1 ] && exit 1
    case "$*" in *DockerRootDir*) printf "%s\n" "$FAKE_DOCKER_ROOT" ;; esac
    exit 0 ;;
  image) [ "${FAKE_IMAGE_MISSING:-}" = 1 ] && exit 1; exit 0 ;;
  volume) [ "$2" = create ] && printf "%s\n" "$3"; exit 0 ;;
  run) [ -n "${FAKE_RUN_RC:-}" ] && exit "$FAKE_RUN_RC"; echo deadbeef; exit 0 ;;
  inspect)
    case "$*" in *Running*) echo "${FAKE_RUNNING:-true}" ;; *Pid*) echo 4242 ;; esac
    exit 0 ;;
  exec)
    case "$*" in *pg_isready*) exit "${FAKE_READY_RC:-0}" ;; esac
    sql="$(cat)"
    case "$sql" in
      *"restore-drill:verify"*)
        [ -n "${FAKE_VERIFY_RC:-}" ] && exit "$FAKE_VERIFY_RC"
        printf "%s|%s|%s\n" "${FAKE_RESTORED-90}" "${FAKE_MISSING_NAMES:-}" "${FAKE_CORE_EMPTY:-}"
        exit 0 ;;
      *)
        sleep "${FAKE_RESTORE_SLEEP:-0}"
        [ -n "${FAKE_RESTORE_ERR:-}" ] && printf "%s\n" "$FAKE_RESTORE_ERR" >&2
        exit "${FAKE_RESTORE_RC:-0}" ;;
    esac ;;
esac
exit 0'

guard_test_shim "$SHIMS" aws '#!/usr/bin/env bash
printf "%s\n" "$*" >>"$FAKE_AWS_LOG"
case "$1 $2" in
  "s3api list-objects-v2")
    [ -n "${FAKE_LIST_RC:-}" ] && exit "$FAKE_LIST_RC"
    if [ "${FAKE_NO_BACKUP:-}" = 1 ]; then printf "None\tNone\tNone\n"; exit 0; fi
    printf "%s\t%s\t%s\n" "backups/crm-db-SENTINELKEY.sql.gz" "${FAKE_SIZE:-1000}" "$(date -u +%Y-%m-%dT%H:%M:%S+00:00)"
    exit 0 ;;
  "s3 cp")
    [ -n "${FAKE_CP_RC:-}" ] && { echo "SENTINEL_AWS_ERR backups/crm-db-SENTINELKEY.sql.gz" >&2; exit "$FAKE_CP_RC"; }
    cp "$FAKE_DUMP" "$4"
    exit 0 ;;
esac
exit 0'

guard_test_shim "$SHIMS" df '#!/usr/bin/env bash
printf "Filesystem 1024-blocks Used Available Capacity Mounted\n"
printf "/dev/fake 99999999 1 %s 1%% /\n" "${FAKE_DF_KB:-50000000}"'

# setsid is util-linux; Git Bash has none. The shim runs the watchdog in the
# background like setsid would (the drill kills it by PID on exit).
guard_test_shim "$SHIMS" setsid '#!/usr/bin/env bash
exec "$@"'

cat >"$WS/backup.env" <<'EOF'
S3_BUCKET=fake-bucket
AWS_ACCESS_KEY_ID=fake-id
AWS_SECRET_ACCESS_KEY=SENTINEL_SECRET_VALUE
S3_REGION=fake-region
EOF
cat >"$WS/compose.yml" <<'EOF'
services:
  api:
    image: ghcr.io/example/api:latest
  postgres:
    image: "postgres:16-alpine"
    volumes:
      - pgdata:/var/lib/postgresql/data
  nginx:
    image: nginx:alpine
EOF
printf 'SELECT 1; -- SENTINEL_ROW_DATA\n' | gzip -c >"$WS/good.sql.gz"
printf 'this is not gzip SENTINEL_ROW_DATA\n' >"$WS/corrupt.sql.gz"

drill() {
  : >"$LOG"
  : >"$WS/aws.log"
  env PATH="$SHIMS/bin:$PATH" \
    CRM_BACKUP_ENV_FILE="$WS/backup.env" COMPOSE_FILE="$WS/compose.yml" \
    DRILL_TMP_ROOT="$WS/tmp" FAKE_DOCKER_LOG="$LOG" FAKE_AWS_LOG="$WS/aws.log" \
    FAKE_DOCKER_ROOT="$WS/dockerroot" FAKE_DUMP="$WS/good.sql.gz" \
    DECLARED_TABLES="projects,transactions,users" \
    CORE_TABLES="users,projects,transactions" \
    DRILL_LIMIT_SECONDS=120 DRILL_READY_TIMEOUT=5 \
    "$@" bash "$DRILL"
}

# The container and volume the drill created were removed by their exact name,
# and the mode-700 work dir is gone. Prints the reason when not.
cleaned() {
  python3 - "$LOG" "$WS/tmp" <<'PY'
import os, re, sys
log = open(sys.argv[1], encoding="utf-8").read().splitlines()
runs = [l for l in log if l.startswith("run ")]
if not runs:
    print("no docker run in log"); sys.exit(1)
m = re.search(r"--name (\S+)", runs[0])
name = m.group(1) if m else ""
if not re.fullmatch(r"crm-restore-drill-[0-9]+-[0-9]+", name):
    print(f"unexpected container name {name!r}"); sys.exit(1)
need = [f"rm -f -v {name}", f"volume rm {name}"]
for n in need:
    if n not in log:
        print(f"missing cleanup call: {n}"); sys.exit(1)
for l in log:
    if l.startswith(("rm ", "volume rm", "stop", "kill")) and not l.endswith(name):
        print(f"cleanup touched another name: {l}"); sys.exit(1)
left = [d for d in os.listdir(sys.argv[2]) if d.startswith("crm-restore-drill")]
if left:
    print(f"work dir left behind: {left}"); sys.exit(1)
print("cleaned")
PY
}

# No docker call reaches production: no compose, no prune, no name other than
# the drill's own, and the run is isolated.
isolated() {
  python3 - "$LOG" <<'PY'
import re, sys
log = open(sys.argv[1], encoding="utf-8").read().splitlines()
bad = [l for l in log if re.search(r"\bcompose\b|\bprune\b", l)]
if bad:
    print(f"forbidden docker call: {bad[0]}"); sys.exit(1)
runs = [l for l in log if l.startswith("run ")]
if len(runs) != 1:
    print(f"expected exactly one docker run, got {len(runs)}"); sys.exit(1)
r = runs[0]
for flag in ("--network none", "--memory ", "--memory-swap ", "--cpus ", "--pull never",
             "--pids-limit ", "--security-opt no-new-privileges", "postgres:16-alpine"):
    if flag not in r:
        print(f"docker run lacks {flag.strip()}"); sys.exit(1)
if re.search(r"(^| )(-p|--publish|-P|--publish-all)( |=|$)", r):
    print("docker run publishes a port"); sys.exit(1)
if re.search(r"-v (?!crm-restore-drill-)", r) or "/var/lib/docker" in r:
    print("docker run mounts something other than its own volume"); sys.exit(1)
names = set()
for l in log:
    for m in re.finditer(r"crm-restore-drill-[0-9]+-[0-9]+", l):
        names.add(m.group(0))
if len(names) != 1:
    print(f"expected one drill name, got {sorted(names)}"); sys.exit(1)
print("isolated")
PY
}

# ── green: a good backup ──────────────────────────────────────────────────────
assert_green "a good backup restores: STATUS=ok" \
  --contains "STATUS=ok" --contains "DECLARED_TABLES=3" --contains "RESTORED_TABLES=90" \
  --contains "MISSING_TABLES=0" --contains "CORE_EMPTY=none" \
  --not-contains "SENTINEL_SECRET_VALUE" --not-contains "SENTINELKEY" --not-contains "SENTINEL_ROW_DATA" \
  -- drill
assert_green "ok run: docker run is isolated and never touches compose" -- isolated
assert_green "ok run: container, volume and work dir removed by exact name" -- cleaned
assert_green "ok run: the restore is fed through psql with ON_ERROR_STOP in one transaction" \
  -- grep -q -- "psql .*-v ON_ERROR_STOP=1.*--single-transaction" "$LOG"

# ── could not run (not_run) ───────────────────────────────────────────────────
assert_green "missing env file: not_run not_configured" \
  --contains "STATUS=not_run" --contains "REASON=not_configured" \
  -- drill CRM_BACKUP_ENV_FILE="$WS/absent.env"
assert_green "docker down: not_run docker_unavailable" \
  --contains "STATUS=not_run" --contains "REASON=docker_unavailable" -- drill FAKE_DOCKER_DOWN=1
assert_green "image not present locally: not_run image_missing (never pulls)" \
  --contains "STATUS=not_run" --contains "REASON=image_missing" -- drill FAKE_IMAGE_MISSING=1
assert_green "listing the bucket fails: not_run aws_failed" \
  --contains "STATUS=not_run" --contains "REASON=aws_failed" -- drill FAKE_LIST_RC=255
assert_green "empty bucket: not_run no_backup" \
  --contains "STATUS=not_run" --contains "REASON=no_backup" -- drill FAKE_NO_BACKUP=1
assert_green "low disk: not_run low_disk BEFORE any download" \
  --contains "STATUS=not_run" --contains "REASON=low_disk" -- drill FAKE_DF_KB=1000
assert_green "low disk: nothing was downloaded" -- bash -c "! grep -q 's3 cp' '$WS/aws.log'"
assert_green "low disk: no container was started" -- bash -c "! grep -q '^run ' '$LOG'"
assert_green "download fails: not_run aws_failed, aws stderr not forwarded" \
  --contains "STATUS=not_run" --contains "REASON=aws_failed" \
  --not-contains "SENTINEL_AWS_ERR" --not-contains "SENTINELKEY" -- drill FAKE_CP_RC=1
assert_green "postgres never gets ready: not_run container_failed" \
  --contains "STATUS=not_run" --contains "REASON=container_failed" -- drill FAKE_READY_RC=2
assert_green "container_failed run still cleans up by exact name" -- cleaned
assert_green "restore cut off by the wall-clock limit: not_run timeout" \
  --contains "STATUS=not_run" --contains "REASON=timeout" \
  -- drill FAKE_RESTORE_SLEEP=20 DRILL_LIMIT_SECONDS=3
assert_green "timeout run still cleans up by exact name" -- cleaned
assert_green "connection lost mid-restore (psql exit 2): not_run restore_interrupted" \
  --contains "STATUS=not_run" --contains "REASON=restore_interrupted" -- drill FAKE_RESTORE_RC=2
assert_green "a malformed DECLARED_TABLES list: not_run bad_input, docker never runs" \
  --contains "STATUS=not_run" --contains "REASON=bad_input" \
  -- drill 'DECLARED_TABLES=users;drop table x'
assert_green "bad_input: no container started" -- bash -c "! grep -q '^run ' '$LOG'"
assert_green "an empty DECLARED_TABLES list: not_run bad_input" \
  --contains "REASON=bad_input" -- drill DECLARED_TABLES=

# ── the backup is bad (bad) ───────────────────────────────────────────────────
assert_green "corrupt archive: bad corrupt_archive" \
  --contains "STATUS=bad" --contains "REASON=corrupt_archive" --not-contains "SENTINEL_ROW_DATA" \
  -- drill FAKE_DUMP="$WS/corrupt.sql.gz"
assert_green "corrupt run still cleans up" -- bash -c "! ls '$WS/tmp' | grep -q crm-restore-drill"
assert_green "restore stops on an error: bad restore_failed with SQLSTATE only" \
  --contains "STATUS=bad" --contains "REASON=restore_failed" --contains "SQLSTATE=23505" \
  --not-contains "SENTINEL_ROW_DATA" --not-contains "duplicate key" \
  -- drill FAKE_RESTORE_RC=3 \
  'FAKE_RESTORE_ERR=psql:<stdin>:4711: ERROR:  23505: duplicate key value violates unique constraint "users_email_key"
DETAIL:  Key (email)=(SENTINEL_ROW_DATA@example.com) already exists.'
assert_green "restore_failed run still cleans up by exact name" -- cleaned
assert_green "declared tables missing after restore: bad tables_missing with count" \
  --contains "STATUS=bad" --contains "REASON=tables_missing" --contains "MISSING_TABLES=2" \
  -- drill FAKE_MISSING_NAMES=projects,users
assert_green "an empty core table: bad core_empty naming the table" \
  --contains "STATUS=bad" --contains "REASON=core_empty" --contains "CORE_EMPTY=transactions" \
  -- drill FAKE_CORE_EMPTY=transactions
assert_green "verification query fails: not_run verify_failed (not a green)" \
  --contains "STATUS=not_run" --contains "REASON=verify_failed" -- drill FAKE_VERIFY_RC=1
assert_green "garbage from the verification query: not_run verify_failed" \
  --contains "STATUS=not_run" --contains "REASON=verify_failed" -- drill 'FAKE_RESTORED=12 rows'

# ── interpret mode (runner side) ──────────────────────────────────────────────
interp() {
  : >"$WS/gh_out"
  env GITHUB_OUTPUT="$WS/gh_out" "$@" bash "$DRILL" --interpret >/dev/null 2>&1
  cat "$WS/gh_out"
}
assert_green "interpret: STATUS=ok + success -> verdict=ok" --contains "verdict=ok" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success $'SSH_STDOUT=STATUS=ok\nREASON=none\nMISSING_TABLES=0'
assert_green "interpret: STATUS=bad -> verdict=bad with reason in detail" \
  --contains "verdict=bad" --contains "REASON=core_empty" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success $'SSH_STDOUT=noise\nSTATUS=bad\nREASON=core_empty\nCORE_EMPTY=users'
assert_green "interpret: STATUS=not_run -> verdict=not_run" --contains "verdict=not_run" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success $'SSH_STDOUT=STATUS=not_run\nREASON=low_disk'
assert_green "interpret: no STATUS line (ssh died) -> verdict=not_run, never ok" \
  --contains "verdict=not_run" --not-contains "verdict=ok" \
  -- interp SSH_OUTCOME=failure PREP_OUTCOME=success SSH_STDOUT=
assert_green "interpret: STATUS=ok but the ssh step failed -> not ok" \
  --not-contains "verdict=ok" -- interp SSH_OUTCOME=failure PREP_OUTCOME=success SSH_STDOUT=STATUS=ok
assert_green "interpret: prep (deployed schema) failed -> verdict=not_run prep_failed" \
  --contains "verdict=not_run" --contains "prep_failed" \
  -- interp SSH_OUTCOME=skipped PREP_OUTCOME=failure SSH_STDOUT=
assert_green "interpret: an unknown STATUS value -> verdict=not_run" --contains "verdict=not_run" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success SSH_STDOUT=STATUS=fresh
assert_green "interpret: detail drops values outside the allow-list (no free text)" \
  --not-contains "SENTINEL" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success $'SSH_STDOUT=STATUS=bad\nREASON=x y SENTINEL\nNOTE=SENTINEL'

# ── declared-table lister (runner side, reads the deployed Drizzle schema) ───
mk_schema() {
  local d="$1"
  mkdir -p "$d/schema"
  printf "export * from './schema/users';\nexport * from './schema/money';\n" >"$d/schema.ts"
  printf "import { pgTable } from 'drizzle-orm/pg-core';\nexport const users = pgTable('users', {});\nexport const userEmails = pgTable(\n  'user_emails',\n  {},\n);\n" >"$d/schema/users.ts"
  printf "export const tx = pgTable(\"transactions\", {});\n" >"$d/schema/money.ts"
  printf "export const orphan = pgTable('not_exported', {});\n" >"$d/schema/orphan.ts"
}
mk_schema "$WS/s1"
assert_green "lister: follows the barrel, handles a name on the next line, skips unexported files" \
  --contains "transactions,user_emails,users" --not-contains "not_exported" \
  -- bash "$DRILL" --list-declared-tables "$WS/s1"
mk_schema "$WS/s2"
printf "const name = 'dyn';\nexport const d = pgTable(name, {});\n" >>"$WS/s2/schema/money.ts"
assert_red "lister: a pgTable call without a literal name is red (count mismatch)" \
  --contains "pgTable" -- bash "$DRILL" --list-declared-tables "$WS/s2"
mkdir -p "$WS/s3"
printf "export {};\n" >"$WS/s3/schema.ts"
assert_red "lister: zero declared tables is red" -- bash "$DRILL" --list-declared-tables "$WS/s3"
assert_red "lister: a missing schema.ts is red" -- bash "$DRILL" --list-declared-tables "$WS/absent"
assert_green "lister: the real repo schema declares tables (smoke on the live tree)" \
  -- bash "$DRILL" --list-declared-tables "$REPO_ROOT/apps/api/src/database"

# ── wiring: restore-drill.yml runs the drill monthly and alerts on it ─────────
# The drill is worthless if its step, its schedule or its alert is deleted;
# these cases fail the guard-test suite when that happens.
DRILL_YML="$REPO_ROOT/.github/workflows/restore-drill.yml"
drill_wiring() {
  python3 "$LIB_DIR/job-wiring.py" "$1" \
    --anchor '^\s+script: timeout -k [0-9]+ [0-9]+ bash /opt/crm/scripts/devops/check-backup-restore\.sh\s*$' \
    --top-require "^    - cron: '[0-9]+ [0-9]+ [0-9]+ \\* \\*'" \
    --require "source: 'scripts/devops/check-backup-restore\\.sh'" \
    --require 'fingerprint: SHA256:aUhFBjtfQIpwUlMUA9Z5oKWXn8cIEdedrqt2eHNnGzo' \
    --require 'capture_stdout: true' \
    --require 'envs: DECLARED_TABLES' \
    --require 'run: bash scripts/devops/check-backup-restore\.sh --interpret' \
    --require 'KIND: restore-drill' \
    --require 'run: \./scripts/devops/post-merge-alert\.sh' \
    --require 'if \[ "\$VERDICT" != "ok" \]' \
    --require '^      contents: read\s*$' \
    --forbid '^    environment:' \
    --forbid 'AWS_SECRET_ACCESS_KEY|S3_BUCKET'
}
assert_green "restore-drill.yml wires the drill, its schedule and its alert" -- drill_wiring "$DRILL_YML"

grep -v 'bash /opt/crm/scripts/devops/check-backup-restore.sh' "$DRILL_YML" >"$WS/no-drill.yml"
assert_red "wiring: a workflow without the drill step is red" --contains "no job runs" \
  -- drill_wiring "$WS/no-drill.yml"
grep -v -- "- cron:" "$DRILL_YML" >"$WS/no-cron.yml"
assert_red "wiring: a drill workflow without its schedule is red" --contains "cron" \
  -- drill_wiring "$WS/no-cron.yml"
grep -v 'KIND: restore-drill' "$DRILL_YML" >"$WS/no-alert.yml"
assert_red "wiring: a drill workflow without its alert is red" --contains "restore-drill" \
  -- drill_wiring "$WS/no-alert.yml"
grep -v 'if \[ "\$VERDICT" != "ok" \]' "$DRILL_YML" >"$WS/no-fail.yml"
assert_red "wiring: a drill workflow that never turns red is red" --contains "VERDICT" \
  -- drill_wiring "$WS/no-fail.yml"
sed 's|          KIND: restore-drill|          KIND: restore-drill\n          AWS_SECRET_ACCESS_KEY: ${{ secrets.X }}|' "$DRILL_YML" >"$WS/with-s3.yml"
assert_red "wiring: backup credentials handed to the workflow are red" --contains "AWS_SECRET" \
  -- drill_wiring "$WS/with-s3.yml"

guard_test_summary "check-backup-restore"
