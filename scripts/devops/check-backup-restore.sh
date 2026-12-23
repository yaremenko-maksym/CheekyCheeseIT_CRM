#!/usr/bin/env bash
# check-backup-restore.sh — monthly restore drill (audit F4).
#
# A backup nobody has restored is a hope, not a backup. check-backup-freshness.sh
# proves an object exists and is recent; this proves the newest one RESTORES and
# holds the schema and data the deployed code expects.
#
# Three modes, one file (one guard test):
#
#   (default)                          the drill, ON THE VPS, over SSH from
#                                      .github/workflows/restore-drill.yml
#   --list-declared-tables <db-dir>    runner: the tables the Drizzle schema of
#                                      the deployed commit declares (<db-dir> =
#                                      apps/api/src/database), comma-separated
#   --interpret                        runner: SSH_OUTCOME / PREP_OUTCOME /
#                                      COPY_OUTCOME / SSH_STDOUT -> GITHUB_OUTPUT
#                                      verdict + detail
#   --verify-sql                       the verification query for DECLARED_TABLES
#                                      / CORE_TABLES (CI runs it on a real
#                                      Postgres: ci-restore-drill-verify-sql.sh)
#
# THE DRILL
#   0. Takes a non-blocking lock (a second drill is `not_run busy`), then removes
#      its OWN leftovers older than the watchdog window (a reboot kills the
#      watchdog): crm-restore-drill.* temp dirs, crm-restore-drill-<epoch>-<n>
#      containers and volumes, each by its exact name.
#   1. Loads /etc/crm-backup.env exactly like check-backup-freshness.sh (the
#      backups-scoped credentials live only on the VPS, never in GitHub).
#   2. Finds the newest backups/ object; checks free disk and MemAvailable
#      BEFORE downloading.
#   3. Downloads it into a mode-700 temp dir, decompresses it once: the gzip
#      stream must be intact and end with pg_dump's completion line.
#   4. Starts a throwaway Postgres of the SAME image the production compose file
#      names (`--pull never`), with `--network none`, no published port, hard
#      memory/CPU/pid limits, its own named volume and a unique name. Its OOM
#      score is the highest, so under memory pressure it dies, not production.
#   5. Restores with psql ON_ERROR_STOP in a single transaction, at low CPU and
#      IO priority.
#   6. Checks every table in DECLARED_TABLES exists and every CORE_TABLES table
#      has at least one row. A declared table missing from a backup taken before
#      the deployed schema change (SCHEMA_EPOCH) is `not_run
#      schema_newer_than_backup`, not `bad`.
#   7. A trap removes the container, the volume and the temp dir by exact name
#      on every exit; a detached watchdog does the same if the drill itself is
#      killed. No prune, no compose, nothing named after production.
#
# It never connects to, stops or writes to the production container, database,
# volume or compose project: the only compose interaction is READING the image
# name out of the compose file as text.
#
# OUTPUT CONTRACT (stdout, the only thing the workflow reads): exactly these
# lines, counts / booleans / table names only, never rows, keys or error text:
#   STATUS=ok|bad|not_run
#   REASON=none|<token>[,<token>]
#   AGE_HOURS DECLARED_TABLES RESTORED_TABLES MISSING_TABLES MISSING_NAMES
#   CORE_EMPTY SQLSTATE DISK_FREE_MB DISK_NEED_MB MEM_AVAILABLE_MB IO_PRIORITY
# `not_run` = the drill could not prove anything (config, docker, disk, memory,
# network, timeout, a restore stopped by a resource error: SQLSTATE class 53, 57
# or 58); `bad` = the backup itself failed (corrupt, incomplete dump, restore
# error, missing tables, empty core table). Both alert; neither is green. psql and aws stderr go
# to files in the temp dir and are never printed: a constraint error quotes row
# data. From a failed restore only the 5-character SQLSTATE is reported.
# Exit status is 0 whenever a STATUS line was printed (same as the freshness
# check): the verdict travels in stdout, not in the exit code.
#
# Env (tests override the paths; production uses the defaults):
#   DECLARED_TABLES       required, comma-separated [a-z_][a-z0-9_]* names
#   SCHEMA_EPOCH          optional, unix time of the deployed schema change
#   CORE_TABLES           default below; must be non-empty after restore
#   CRM_BACKUP_ENV_FILE   default /etc/crm-backup.env
#   COMPOSE_FILE          default /opt/crm/docker-compose.prod.yml
#   DRILL_TMP_ROOT        default /var/tmp
#   DRILL_LIMIT_SECONDS   wall-clock budget of the whole drill, default 2700
#   DRILL_READY_TIMEOUT   seconds to wait for the throwaway Postgres, default 180
#   DISK_FACTOR / DISK_FLOOR_MB  free space needed = compressed size x factor
#                         + floor, on the temp dir AND the docker root
#   DRILL_MEM_MIN_MB      MemAvailable needed to start, default 1536 (the
#                         container is capped at 1 GiB); MEMINFO_FILE for tests
#   DRILL_LOCK_FILE       default /opt/crm/.crm-restore-drill.lock
set -euo pipefail

# Core tables (A1 (F4)): the rows the business cannot lose and that are never
# empty in a live CRM. users + user_emails = who can sign in; projects = the
# work; transactions + transaction_audit_log = the money and its append-only
# trail (every money write adds an audit row).
DEFAULT_CORE_TABLES="users,user_emails,projects,transactions,transaction_audit_log"
NAME_RE='^[a-z_][a-z0-9_]*$'

# The verification query: one row "restored|missing|core_empty". Callers
# validate both lists against NAME_RE first, so names are safe in a literal.
verify_sql() {
  cat <<SQL
-- restore-drill:verify
WITH declared AS (SELECT unnest(string_to_array('${DECLARED_TABLES}', ',')) AS t),
     core AS (SELECT unnest(string_to_array('${CORE_TABLES}', ',')) AS t)
SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')),
  coalesce((SELECT string_agg(t, ',' ORDER BY t) FROM declared
    WHERE to_regclass(format('public.%I', t)) IS NULL), ''),
  coalesce((SELECT string_agg(t, ',' ORDER BY t) FROM core
    WHERE CASE WHEN to_regclass(format('public.%I', t)) IS NULL THEN true
          ELSE (xpath('/row/e/text()', query_to_xml(
                 format('SELECT EXISTS (SELECT 1 FROM public.%I) AS e', t),
                 false, true, '')))[1]::text IS DISTINCT FROM 'true' END), '');
SQL
}

valid_list() {
  local list="$1" t
  [ -n "$list" ] || return 1
  local IFS=,
  for t in $list; do
    [[ "$t" =~ $NAME_RE ]] || return 1
  done
}

# ── runner mode: declared tables ───────────────────────────────────────────────
if [ "${1:-}" = "--list-declared-tables" ]; then
  python3 - "${2:-}" <<'PY'
import os, re, sys
d = sys.argv[1]
barrel = os.path.join(d, "schema.ts")
try:
    text = open(barrel, encoding="utf-8").read()
except OSError:
    print(f"list-declared-tables: cannot read {barrel}", file=sys.stderr)
    sys.exit(1)
files = []
for m in re.finditer(r"""^\s*export\s+\*\s+from\s+['"](\./[^'"]+)['"]""", text, re.M):
    p = os.path.normpath(os.path.join(d, m.group(1)))
    files.append(p if p.endswith(".ts") else p + ".ts")
calls, literal, names = 0, 0, set()
for f in [barrel] + files:
    try:
        src = open(f, encoding="utf-8").read()
    except OSError:
        print(f"list-declared-tables: barrel names a missing file {f}", file=sys.stderr)
        sys.exit(1)
    calls += len(re.findall(r"\bpgTable\s*\(", src))
    found = re.findall(r"""\bpgTable\s*\(\s*['"]([a-z_][a-z0-9_]*)['"]""", src)
    literal += len(found)
    names.update(found)
if calls == 0:
    print("list-declared-tables: zero pgTable( calls found", file=sys.stderr)
    sys.exit(1)
if literal != calls:
    print(f"list-declared-tables: {calls} pgTable( calls but {literal} with a literal name; "
          "the list would be incomplete", file=sys.stderr)
    sys.exit(1)
print(",".join(sorted(names)))
PY
  exit $?
fi

# ── CI mode: print the verification query ──────────────────────────────────────
if [ "${1:-}" = "--verify-sql" ]; then
  DECLARED_TABLES="${DECLARED_TABLES:-}"
  CORE_TABLES="${CORE_TABLES:-$DEFAULT_CORE_TABLES}"
  valid_list "$DECLARED_TABLES" && valid_list "$CORE_TABLES" || {
    echo "check-backup-restore: --verify-sql needs valid DECLARED_TABLES / CORE_TABLES" >&2
    exit 2
  }
  verify_sql
  exit 0
fi

# ── runner mode: interpret the drill's stdout ──────────────────────────────────
if [ "${1:-}" = "--interpret" ]; then
  SSH_OUTCOME="${SSH_OUTCOME:-}"
  PREP_OUTCOME="${PREP_OUTCOME:-success}"
  COPY_OUTCOME="${COPY_OUTCOME:-success}"
  SSH_STDOUT="${SSH_STDOUT:-}"
  # `|| true`: grep finding nothing must not end the script under pipefail
  # before a verdict is written (the interpret-backup-freshness.sh incident).
  # The SSH action returns the drill's output twice, so equal STATUS lines count
  # as one. No STATUS line, or lines that differ, is not_run.
  statuses="$(printf '%s\n' "$SSH_STDOUT" | grep '^STATUS=' | sort -u || true)"
  status="${statuses#STATUS=}"
  [[ "$statuses" != *$'\n'* ]] || status=""
  detail=""
  for key in STATUS REASON AGE_HOURS DECLARED_TABLES RESTORED_TABLES MISSING_TABLES \
    MISSING_NAMES CORE_EMPTY SQLSTATE DISK_FREE_MB DISK_NEED_MB MEM_AVAILABLE_MB IO_PRIORITY; do
    val="$(printf '%s\n' "$SSH_STDOUT" | grep -m1 "^${key}=" | cut -d= -f2- || true)"
    # Allow-list of characters: a value with anything else is dropped, so no
    # free text can reach the public alert issue. (ERE caps a bound at 255.)
    if [ -n "$val" ] && [[ "$val" =~ ^[A-Za-z0-9_,.-]{1,200}$ ]]; then
      detail="${detail:+$detail }${key}=${val}"
    fi
  done
  if [ "$PREP_OUTCOME" != "success" ]; then
    verdict=not_run
    detail="prep_failed: could not resolve the deployed commit or its schema"
  elif [ "$COPY_OUTCOME" != "success" ]; then
    verdict=not_run
    detail="copy_failed: could not copy the drill script to the host"
  elif [ "$SSH_OUTCOME" = "success" ] && [ "$status" = "ok" ]; then
    verdict=ok
  elif [ "$status" = "bad" ]; then
    verdict=bad
  else
    verdict=not_run
    if [ "$status" = "ok" ]; then
      detail="ssh step ${SSH_OUTCOME:-unknown} after STATUS=ok ${detail}"
    elif [ -n "$status" ] && [ "$status" != "not_run" ]; then
      detail="unexpected STATUS ${detail}"
    fi
    [ -z "$status" ] && detail="no STATUS line (ssh step ${SSH_OUTCOME:-unknown})"
    [[ "$statuses" == *$'\n'* ]] && detail="STATUS lines differ (ssh step ${SSH_OUTCOME:-unknown})"
  fi
  out="${GITHUB_OUTPUT:-/dev/stdout}"
  {
    echo "verdict=${verdict}"
    echo "detail=${detail}"
  } >>"$out"
  echo "restore drill verdict: ${verdict} (${detail})"
  exit 0
fi

# ── the drill (VPS) ─────────────────────────────────────────────────────────────
CRM_BACKUP_ENV_FILE="${CRM_BACKUP_ENV_FILE:-/etc/crm-backup.env}"
COMPOSE_FILE="${COMPOSE_FILE:-/opt/crm/docker-compose.prod.yml}"
DRILL_TMP_ROOT="${DRILL_TMP_ROOT:-/var/tmp}"
DRILL_LIMIT_SECONDS="${DRILL_LIMIT_SECONDS:-2700}"
DRILL_READY_TIMEOUT="${DRILL_READY_TIMEOUT:-180}"
DISK_FACTOR="${DISK_FACTOR:-15}"
DISK_FLOOR_MB="${DISK_FLOOR_MB:-2048}"
DRILL_MEM_MIN_MB="${DRILL_MEM_MIN_MB:-1536}"
MEMINFO_FILE="${MEMINFO_FILE:-/proc/meminfo}"
DRILL_LOCK_FILE="${DRILL_LOCK_FILE:-/opt/crm/.crm-restore-drill.lock}"
SCHEMA_EPOCH="${SCHEMA_EPOCH:-}"
DECLARED_TABLES="${DECLARED_TABLES:-}"
CORE_TABLES="${CORE_TABLES:-$DEFAULT_CORE_TABLES}"
BACKUP_PREFIX="backups/"

START=$(date +%s)
DEADLINE=$((START + DRILL_LIMIT_SECONDS))
NAME="crm-restore-drill-${START}-${RANDOM}${RANDOM}"
WORK=""
CONTAINER_MADE=0
VOLUME_MADE=0
WATCHDOG_PID=""

STATUS=""
REASON="none"
AGE_HOURS=none
DECLARED_COUNT=0
RESTORED_TABLES=none
MISSING_TABLES=none
MISSING_NAMES=none
CORE_EMPTY=none
SQLSTATE=none
DISK_FREE_MB=none
DISK_NEED_MB=none
MEM_AVAILABLE_MB=none
IO_PRIORITY=default
BACKUP_EPOCH=none
# The watchdog's delay, and the age past which an own-named leftover is stale.
WATCHDOG_AFTER=$((DRILL_LIMIT_SECONDS + 600))

emit() {
  printf 'STATUS=%s\nREASON=%s\nAGE_HOURS=%s\nDECLARED_TABLES=%s\nRESTORED_TABLES=%s\n' \
    "$STATUS" "$REASON" "$AGE_HOURS" "$DECLARED_COUNT" "$RESTORED_TABLES"
  printf 'MISSING_TABLES=%s\nMISSING_NAMES=%s\nCORE_EMPTY=%s\nSQLSTATE=%s\n' \
    "$MISSING_TABLES" "$MISSING_NAMES" "$CORE_EMPTY" "$SQLSTATE"
  printf 'DISK_FREE_MB=%s\nDISK_NEED_MB=%s\nMEM_AVAILABLE_MB=%s\nIO_PRIORITY=%s\n' \
    "$DISK_FREE_MB" "$DISK_NEED_MB" "$MEM_AVAILABLE_MB" "$IO_PRIORITY"
}

# Each removal is bounded to 35 s (30 s, then KILL after 5 more), so both docker
# calls end well inside the outer timeout's 120 s grace before its SIGKILL.
# The watchdog is stopped only when every removal that ran succeeded; otherwise
# it stays and repeats them later.
cleanup() {
  local removed=1
  if [ "$CONTAINER_MADE" = 1 ]; then timeout -k 5 30 docker rm -f -v "$NAME" >/dev/null 2>&1 || removed=0; fi
  if [ "$VOLUME_MADE" = 1 ]; then timeout -k 5 30 docker volume rm "$NAME" >/dev/null 2>&1 || removed=0; fi
  if [ -n "$WORK" ] && [ -d "$WORK" ]; then rm -rf "$WORK" || removed=0; fi
  if [ -n "$WATCHDOG_PID" ] && [ "$removed" = 1 ]; then kill "$WATCHDOG_PID" >/dev/null 2>&1 || true; fi
}

finish() {
  local rc=$?
  # First: no failed command and no further signal can skip the cleanup or the
  # verdict line below.
  set +e
  trap '' TERM INT HUP
  cleanup
  if [ -z "$STATUS" ]; then
    STATUS=not_run
    if [ "$rc" = 124 ]; then REASON=timeout; else REASON=script_error; fi
  fi
  emit
  exit 0
}
trap finish EXIT
trap 'exit 124' TERM INT HUP

# result <status> <reason>: record the verdict and stop.
result() {
  STATUS="$1"
  REASON="$2"
  exit 0
}

left() {
  local now
  now=$(date +%s)
  echo $((DEADLINE - now))
}

# Runs "$@" within what is left of the wall-clock budget. --foreground keeps the
# command in the drill's process group, so an outer `timeout` reaches it too.
budget() {
  local l
  l=$(left)
  [ "$l" -gt 0 ] || return 124
  timeout --foreground "$l" "$@"
}

# 0. inputs and tools — nothing below runs on a malformed table list.
valid_list "$DECLARED_TABLES" || result not_run bad_input
valid_list "$CORE_TABLES" || result not_run bad_input
[ -z "$SCHEMA_EPOCH" ] || [[ "$SCHEMA_EPOCH" =~ ^[0-9]{1,12}$ ]] || result not_run bad_input
DECLARED_COUNT=$(printf '%s' "$DECLARED_TABLES" | tr ',' '\n' | grep -c . || true)

for tool in docker aws gzip python3 df timeout flock find setsid; do
  command -v "$tool" >/dev/null 2>&1 || result not_run tooling_missing
done

# One drill at a time: fd 9 stays open, so the lock lasts until the drill exits.
umask 077
exec 9>>"$DRILL_LOCK_FILE" || result not_run lock_failed
flock -n 9 || result not_run busy

# 1. credentials, the freshness check's way: drop inherited values first so a
#    stale variable cannot stand in for a missing line.
[ -f "$CRM_BACKUP_ENV_FILE" ] || result not_run not_configured
unset S3_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY S3_REGION S3_ENDPOINT
# The file is read in a subshell with all of its output discarded (an error
# can quote a line of it). Only the five credential variables come back; any
# other value in the file never enters this shell. A line that fails, or a
# file that ends the subshell early, counts as a broken file: not_configured.
ENV_BAD=0
set +e
ENV_OUT="$(
  # fd 9 (the drill lock) is closed here: nothing the file starts can hold it.
  exec 2>/dev/null </dev/null 9>&-
  trap 'exit 3' ERR
  set +eu
  # shellcheck disable=SC1090
  . "$CRM_BACKUP_ENV_FILE" >/dev/null 2>&1
  printf '%s\n' "${S3_BUCKET:-}" "${AWS_ACCESS_KEY_ID:-}" "${AWS_SECRET_ACCESS_KEY:-}" \
    "${S3_REGION:-}" "${S3_ENDPOINT:-}" end
)"
[ $? = 0 ] || ENV_BAD=1
# Plain reads, not mapfile (bash 4 only). Six lines, the last one `end`;
# more lines that still end in `end` mean a value holds a newline.
{ IFS= read -r S3_BUCKET; IFS= read -r AWS_ACCESS_KEY_ID; IFS= read -r AWS_SECRET_ACCESS_KEY
  IFS= read -r S3_REGION; IFS= read -r S3_ENDPOINT; IFS= read -r ENV_END
  IFS= read -r -d '' ENV_REST; } <<<"$ENV_OUT"
if [ "$ENV_END" != end ] || [ -n "$ENV_REST" ]; then
  if [ "$ENV_BAD" = 0 ] && [ "${ENV_OUT##*$'\n'}" = end ]; then ENV_BAD=2; else ENV_BAD=1; fi
  S3_BUCKET="" AWS_ACCESS_KEY_ID="" AWS_SECRET_ACCESS_KEY="" S3_REGION="" S3_ENDPOINT=""
fi
set -e
unset ENV_OUT ENV_END ENV_REST
# The key pair stays unexported: only the two aws calls below are given it, as
# a prefix on `budget`, so the `date` and `timeout` inside budget see it too.
if [ "$ENV_BAD" = 2 ]; then
  echo "check-backup-restore: a value in ${CRM_BACKUP_ENV_FILE} spans more than one line" >&2
  result not_run not_configured
fi
if [ "$ENV_BAD" = 1 ]; then
  echo "check-backup-restore: ${CRM_BACKUP_ENV_FILE} has a line that does not parse" >&2
  result not_run not_configured
fi
for var in S3_BUCKET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY S3_REGION; do
  if [ -z "${!var:-}" ]; then
    echo "check-backup-restore: ${CRM_BACKUP_ENV_FILE} lacks ${var}" >&2
    result not_run not_configured
  fi
done
AWS_EXTRA_ARGS=()
if [ -n "${S3_ENDPOINT:-}" ]; then
  AWS_EXTRA_ARGS+=(--endpoint-url "${S3_ENDPOINT}")
fi

# 2. docker and the production image (read from the compose file as text).
docker info >/dev/null 2>&1 || result not_run docker_unavailable
IMAGE="$(awk '
  /^services:[[:space:]]*$/ { in_s = 1; next }
  in_s && /^[^[:space:]#]/ { in_s = 0 }
  in_s && /^  [A-Za-z0-9_-]+:[[:space:]]*$/ { svc = $1; sub(":", "", svc); next }
  in_s && svc == "postgres" && /^    image:/ {
    v = $0; sub(/^    image:[[:space:]]*/, "", v); gsub(/["\047[:space:]]/, "", v); print v; exit
  }' "$COMPOSE_FILE" 2>/dev/null || true)"
[[ "$IMAGE" =~ ^[a-z0-9][a-z0-9./_:@-]*$ ]] || result not_run image_unresolved
docker image inspect "$IMAGE" >/dev/null 2>&1 || result not_run image_missing
DOCKER_ROOT="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
[ -n "$DOCKER_ROOT" ] || result not_run docker_unavailable

# Leftovers of a drill killed with its watchdog (a host reboot). Under the lock
# no other drill runs; only own names past the watchdog window are touched.
find "$DRILL_TMP_ROOT" -maxdepth 1 -type d -name 'crm-restore-drill.*' -user "$(id -u)" \
  -mmin +$((WATCHDOG_AFTER / 60 + 1)) -exec rm -rf -- {} + 2>/dev/null || true
LEFT_RE='^crm-restore-drill-([0-9]+)-[0-9]+$'
for n in $(docker ps -a --filter 'name=^crm-restore-drill-' --format '{{.Names}}' 2>/dev/null || true); do
  if [[ "$n" =~ $LEFT_RE ]] && [ $((START - 10#${BASH_REMATCH[1]})) -gt "$WATCHDOG_AFTER" ]; then
    timeout -k 5 30 docker rm -f -v "$n" >/dev/null 2>&1 || true
  fi
done
for n in $(docker volume ls -q --filter 'name=^crm-restore-drill-' 2>/dev/null || true); do
  if [[ "$n" =~ $LEFT_RE ]] && [ $((START - 10#${BASH_REMATCH[1]})) -gt "$WATCHDOG_AFTER" ]; then
    timeout -k 5 30 docker volume rm "$n" >/dev/null 2>&1 || true
  fi
done

# 3. the newest backup: key, size, age. The key is never printed.
set +e
LISTING=$(AWS_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY" \
  budget aws s3api list-objects-v2 \
  --bucket "$S3_BUCKET" --prefix "$BACKUP_PREFIX" --region "$S3_REGION" \
  "${AWS_EXTRA_ARGS[@]+"${AWS_EXTRA_ARGS[@]}"}" \
  --query 'sort_by(Contents, &LastModified)[-1].[Key,Size,LastModified]' \
  --output text 2>/dev/null)
rc=$?
set -e
[ "$rc" = 124 ] && result not_run timeout
[ "$rc" = 0 ] || result not_run aws_failed
IFS=$'\t' read -r KEY SIZE MODIFIED <<<"$LISTING" || true
if [ -z "${KEY:-}" ] || [ "$KEY" = "None" ]; then result not_run no_backup; fi
[[ "$KEY" =~ ^[A-Za-z0-9/._-]+$ ]] || result not_run aws_failed
[[ "${SIZE:-}" =~ ^[0-9]+$ ]] || result not_run aws_failed
read -r AGE_HOURS BACKUP_EPOCH <<<"$(python3 - "${MODIFIED:-}" <<'PY' || echo none none
import sys, datetime
try:
    dt = datetime.datetime.fromisoformat(sys.argv[1].strip().replace("Z", "+00:00"))
except ValueError:
    print("none none"); sys.exit(0)
if dt.tzinfo is None:
    dt = dt.replace(tzinfo=datetime.timezone.utc)
age = int((datetime.datetime.now(datetime.timezone.utc) - dt).total_seconds() // 3600)
print(age, int(dt.timestamp()))
PY
)"

# 4. disk, BEFORE the download: the dump lands in the temp dir, the restored
#    cluster in the docker root. Too little space skips loudly.
free_mb() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'; }
size_mb=$(((SIZE + 1048575) / 1048576))
DISK_NEED_MB=$((size_mb * DISK_FACTOR + DISK_FLOOR_MB))
tmp_free=$(free_mb "$DRILL_TMP_ROOT")
root_free=$(free_mb "$DOCKER_ROOT")
[[ "$tmp_free" =~ ^[0-9]+$ ]] && [[ "$root_free" =~ ^[0-9]+$ ]] || result not_run disk_unreadable
DISK_FREE_MB=$((tmp_free < root_free ? tmp_free : root_free))
[ "$DISK_FREE_MB" -ge "$DISK_NEED_MB" ] || result not_run low_disk
MEM_AVAILABLE_MB=$(awk '/^MemAvailable:/ { print int($2 / 1024); exit }' "$MEMINFO_FILE" 2>/dev/null || true)
[[ "$MEM_AVAILABLE_MB" =~ ^[0-9]+$ ]] || { MEM_AVAILABLE_MB=none; result not_run memory_unreadable; }
[ "$MEM_AVAILABLE_MB" -ge "$DRILL_MEM_MIN_MB" ] || result not_run low_memory

# 5. download into a private temp dir and test the archive (umask 077 is set above).
WORK="$(mktemp -d "${DRILL_TMP_ROOT%/}/crm-restore-drill.XXXXXX")"
chmod 700 "$WORK"
# A detached watchdog removes the container, the volume and the dump if this
# script is killed before its trap runs (SIGKILL after the outer timeout).
# Started before the download, so the dump is covered too. Values go in as
# arguments, never spliced into the command text.
# An empty environment with a fixed PATH: nothing from the env file reaches it.
# fd 9 (the drill lock) is closed for it, so its sleep never holds the lock.
# setsid puts it in its own session, out of reach of the outer timeout's kill.
# shellcheck disable=SC2016
WATCHDOG_BODY='sleep "$1"; timeout -k 5 30 docker rm -f -v "$2"; timeout -k 5 30 docker volume rm "$2"; rm -rf -- "$3"'
setsid env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh -c "$WATCHDOG_BODY" sh "$WATCHDOG_AFTER" "$NAME" "$WORK" 9>&- >/dev/null 2>&1 </dev/null &
WATCHDOG_PID=$!
DUMP="$WORK/dump.sql.gz"
set +e
AWS_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY" \
  budget aws s3 cp "s3://${S3_BUCKET}/${KEY}" "$DUMP" --region "$S3_REGION" \
  "${AWS_EXTRA_ARGS[@]+"${AWS_EXTRA_ARGS[@]}"}" --only-show-errors \
  >/dev/null 2>"$WORK/aws.err"
rc=$?
set -e
[ "$rc" = 124 ] && result not_run timeout
[ "$rc" = 0 ] && [ -s "$DUMP" ] || result not_run aws_failed
LOWPRIO=(nice -n 19)
if command -v ionice >/dev/null 2>&1; then LOWPRIO+=(ionice -c 3); fi
# One decompression pass: the stream must be intact (gzip fails on a bad CRC
# or a cut archive) and end with pg_dump's completion line (a dump cut short
# by pg_dump itself is valid gzip). The tail stays in the private dir.
set +e
budget "${LOWPRIO[@]}" gzip -dc "$DUMP" 2>/dev/null | tail -c 4096 >"$WORK/dump.tail"
rc=$?
set -e
[ "$rc" = 124 ] && result not_run timeout
[ "$rc" = 0 ] || result bad corrupt_archive
grep -qxF -- '-- PostgreSQL database dump complete' "$WORK/dump.tail" || result bad dump_incomplete

# 6. the throwaway Postgres.

VOLUME_MADE=1
docker volume create "$NAME" >/dev/null 2>&1 || result not_run container_failed
CONTAINER_MADE=1
# --network none: no port, no route to anything, including production. trust
# auth is safe only because nothing can connect from outside the container.
docker run -d --name "$NAME" --pull never --network none \
  --memory 1g --memory-swap 1g --cpus 1 --pids-limit 512 \
  --security-opt no-new-privileges --oom-score-adj 1000 \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_USER=crm_user -e POSTGRES_DB=crm_db \
  -v "$NAME:/var/lib/postgresql/data" "$IMAGE" >/dev/null 2>&1 ||
  result not_run container_failed

# Low IO priority for the server: backends inherit it from the postmaster.
# Best effort (needs the right to renice another uid); reported either way.
PG_PID="$(docker inspect -f '{{.State.Pid}}' "$NAME" 2>/dev/null || true)"
if [[ "$PG_PID" =~ ^[0-9]+$ ]] && command -v ionice >/dev/null 2>&1 &&
  ionice -c 3 -p "$PG_PID" >/dev/null 2>&1; then
  IO_PRIORITY=idle
fi

# TCP on 127.0.0.1 inside the container: the image's init-phase server listens
# on the socket only, so this answers only once the real server is up.
ready_by=$(($(date +%s) + DRILL_READY_TIMEOUT))
until docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U crm_user -d crm_db >/dev/null 2>&1; do
  running="$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)"
  [ "$running" = "true" ] || result not_run container_failed
  [ "$(date +%s)" -lt "$ready_by" ] || result not_run container_failed
  [ "$(left)" -gt 0 ] || result not_run timeout
  sleep 2
done

# 7. restore. stdout (query results inside the dump) and stderr (may quote
#    rows) stay in files; only the SQLSTATE leaves.
set +e
budget "${LOWPRIO[@]}" gzip -dc "$DUMP" |
  budget docker exec -i "$NAME" psql -X -q -U crm_user -d crm_db \
    -v ON_ERROR_STOP=1 -v VERBOSITY=verbose --single-transaction \
    >/dev/null 2>"$WORK/restore.err"
codes=("${PIPESTATUS[@]}")
set -e
if [ "${codes[0]}" = 124 ] || [ "${codes[1]}" = 124 ]; then result not_run timeout; fi
case "${codes[1]}" in
  0) [ "${codes[0]}" = 0 ] || result bad corrupt_archive ;;
  3)
    code="$(sed -nE 's/.*ERROR:  ([0-9A-Z]{5}):.*/\1/p' "$WORK/restore.err" | head -n 1 || true)"
    [ -n "$code" ] && SQLSTATE="$code"
    # Classes 53 (resources), 57 (operator intervention), 58 (system error)
    # say the host stopped the restore, not that the backup is broken.
    case "$code" in 53* | 57* | 58*) result not_run restore_resource ;; esac
    result bad restore_failed
    ;;
  *) result not_run restore_interrupted ;;
esac

# 8. verify: one query (verify_sql above), one row "restored|missing|core_empty".
set +e
ROW=$(verify_sql |
  budget docker exec -i "$NAME" psql -X -q -At -F '|' -U crm_user -d crm_db \
    -v ON_ERROR_STOP=1 2>"$WORK/verify.err")
rc=$?
set -e
[ "$rc" = 124 ] && result not_run timeout
[ "$rc" = 0 ] || result not_run verify_failed
IFS='|' read -r restored missing core_empty <<<"$ROW" || true
[[ "${restored:-}" =~ ^[0-9]+$ ]] || result not_run verify_failed
[ -z "${missing:-}" ] || [[ "$missing" =~ ^[a-z0-9_,]+$ ]] || result not_run verify_failed
[ -z "${core_empty:-}" ] || [[ "$core_empty" =~ ^[a-z0-9_,]+$ ]] || result not_run verify_failed
RESTORED_TABLES="$restored"
if [ -n "${missing:-}" ]; then
  MISSING_TABLES=$(printf '%s' "$missing" | tr ',' '\n' | grep -c . || true)
  MISSING_NAMES="$(printf '%s' "$missing" | cut -d, -f1-10)"
else
  MISSING_TABLES=0
fi
[ -n "${core_empty:-}" ] && CORE_EMPTY="$core_empty"

# A1 (F4): a declared table missing from a backup taken before the deployed
# schema change is explained by the backup's age: not_run, never bad.
# Limit: SCHEMA_EPOCH is the merge time, but a table reaches production at
# deploy. A backup taken between the two reports a new table as tables_missing
# (bad). No margin: one wide enough for a weekly deploy would turn every missing
# table into not_run for a week, and both verdicts alert anyway.
schema_newer=0
if [[ "$BACKUP_EPOCH" =~ ^[0-9]+$ ]] && [ -n "$SCHEMA_EPOCH" ] && [ "$BACKUP_EPOCH" -lt "$SCHEMA_EPOCH" ]; then
  schema_newer=1
fi
reasons=""
[ "$MISSING_TABLES" = 0 ] || [ "$schema_newer" = 1 ] || reasons="tables_missing"
[ "$CORE_EMPTY" = none ] || reasons="${reasons:+$reasons,}core_empty"
[ -z "$reasons" ] || result bad "$reasons"
[ "$MISSING_TABLES" = 0 ] || result not_run schema_newer_than_backup
result ok none
