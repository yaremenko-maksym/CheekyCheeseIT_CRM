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
# The real timeout, resolved before any shim is on PATH.
REAL_TIMEOUT="$(command -v timeout)"

guard_test_shim "$SHIMS" docker '#!/usr/bin/env bash
printf "%s\n" "$*" >>"$FAKE_DOCKER_LOG"
[ -n "${POSTGRES_PASSWORD:-}" ] && echo "docker $1" >>"$FAKE_LEAK_LOG"
[ -n "${AWS_ACCESS_KEY_ID:-}${AWS_SECRET_ACCESS_KEY:-}" ] && echo "docker $1" >>"$FAKE_KEY_LOG"
# FAKE_TERM_ON_RM=1: each `docker rm` sends TERM to the drill (found by walking
# up the parent chain), i.e. a second signal arrives during cleanup. Each TERM
# really sent is recorded in $FAKE_DOCKER_LOG.term.
if [ "$1" = rm ] && [ "${FAKE_TERM_ON_RM:-}" = 1 ]; then
  p=$PPID
  for _ in 1 2 3 4; do
    case "$(ps -ww -o command= -p "$p")" in
      *check-backup-restore.sh*) kill -TERM "$p" && echo "TERM $p" >>"$FAKE_DOCKER_LOG.term"; break ;;
    esac
    p="$(ps -o ppid= -p "$p" | tr -d " ")"
    [ -n "$p" ] || break
  done
fi
# FAKE_RM_RC / FAKE_VOLRM_RC: the container / volume removal fails.
[ "$1" = rm ] && [ -n "${FAKE_RM_RC:-}" ] && exit "$FAKE_RM_RC"
[ "$1 $2" = "volume rm" ] && [ -n "${FAKE_VOLRM_RC:-}" ] && exit "$FAKE_VOLRM_RC"
case "$1" in
  info)
    [ "${FAKE_DOCKER_DOWN:-}" = 1 ] && exit 1
    case "$*" in *DockerRootDir*) printf "%s\n" "$FAKE_DOCKER_ROOT" ;; esac
    exit 0 ;;
  image) [ "${FAKE_IMAGE_MISSING:-}" = 1 ] && exit 1; exit 0 ;;
  ps) [ -n "${FAKE_PS_NAMES:-}" ] && printf "%s\n" $FAKE_PS_NAMES; exit 0 ;;
  volume)
    case "$2" in
      create) printf "%s\n" "$3" ;;
      ls) [ -n "${FAKE_VOL_NAMES:-}" ] && printf "%s\n" $FAKE_VOL_NAMES ;;
    esac
    exit 0 ;;
  run) [ -n "${FAKE_RUN_RC:-}" ] && exit "$FAKE_RUN_RC"; echo deadbeef; exit 0 ;;
  inspect)
    case "$*" in *Running*) echo "${FAKE_RUNNING:-true}" ;; *Pid*) echo 4242 ;; esac
    exit 0 ;;
  exec)
    case "$*" in *pg_isready*) exit "${FAKE_READY_RC:-0}" ;; esac
    sql="$(cat)"
    case "$sql" in
      *"restore-drill:verify"*)
        printf "%s\n" "$sql" >"$FAKE_VERIFY_SQL"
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
[ -n "${POSTGRES_PASSWORD:-}" ] && echo "aws $1" >>"$FAKE_LEAK_LOG"
[ -n "${AWS_ACCESS_KEY_ID:-}" ] && [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] && echo "aws $1 $2" >>"$FAKE_KEY_LOG.aws"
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

# Answers per path: FAKE_DF_ROOT_KB for the docker root, FAKE_DF_KB otherwise.
guard_test_shim "$SHIMS" df '#!/usr/bin/env bash
kb="${FAKE_DF_KB:-50000000}"
[ "${!#}" = "$FAKE_DOCKER_ROOT" ] && kb="${FAKE_DF_ROOT_KB:-$kb}"
printf "Filesystem 1024-blocks Used Available Capacity Mounted\n"
printf "/dev/fake 99999999 1 %s 1%% /\n" "$kb"'

# setsid is util-linux; Git Bash has none. The shim runs the watchdog in the
# background like setsid would (the drill kills it by PID on exit).
guard_test_shim "$SHIMS" setsid '#!/usr/bin/env bash
printf "%s\n" "$*" >>"$FAKE_SETSID_LOG"
[ -n "${AWS_ACCESS_KEY_ID:-}${AWS_SECRET_ACCESS_KEY:-}" ] && echo "setsid" >>"$FAKE_KEY_LOG"
if { : >&9; } 2>/dev/null; then echo "fd 9 open" >>"$FAKE_SETSID_LOG.fd9"; fi
echo "$$" >"$FAKE_SETSID_LOG.pid"
exec "$@"'

# Records every timeout call, then runs the real one.
# macOS has none: the same deadline and exit codes for the options the drill uses.
if [ -z "$REAL_TIMEOUT" ]; then
  REAL_TIMEOUT="$WS/timeout"
  cat >"$REAL_TIMEOUT" <<'PL'
#!/usr/bin/perl
shift while $ARGV[0] eq '--foreground';
splice @ARGV, 0, 2 if $ARGV[0] eq '-k';
my $limit = shift;
my $pid = fork // die;
if (!$pid) { exec @ARGV or exit 127 }
$SIG{ALRM} = sub { kill 'TERM', $pid; waitpid $pid, 0; exit 124 };
alarm $limit;
waitpid $pid, 0;
exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
PL
  chmod +x "$REAL_TIMEOUT"
fi
guard_test_shim "$SHIMS" timeout "#!/usr/bin/env bash
printf '%s\n' \"\$*\" >>\"\$FAKE_TIMEOUT_LOG\"
exec '$REAL_TIMEOUT' \"\$@\""

# flock is util-linux too: the shim answers busy when FAKE_FLOCK_RC says so.
guard_test_shim "$SHIMS" flock '#!/usr/bin/env bash
printf "%s\n" "$*" >>"$FAKE_DOCKER_LOG.flock"
exit "${FAKE_FLOCK_RC:-0}"'

cat >"$WS/backup.env" <<'EOF'
S3_BUCKET=fake-bucket
AWS_ACCESS_KEY_ID=fake-id
AWS_SECRET_ACCESS_KEY=SENTINEL_SECRET_VALUE
S3_REGION=fake-region
POSTGRES_PASSWORD=SENTINEL_PG_PASSWORD
EOF
printf 'MemTotal:        8000000 kB\nMemAvailable:    4000000 kB\n' >"$WS/meminfo"
printf 'MemTotal:        8000000 kB\nMemAvailable:     500000 kB\n' >"$WS/meminfo-low"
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
# pg_dump's plain format ends with this comment; newer 16.x adds \unrestrict after it.
printf 'SELECT 1; -- SENTINEL_ROW_DATA\n--\n-- PostgreSQL database dump complete\n--\n\n\\unrestrict abc\n' |
  gzip -c >"$WS/good.sql.gz"
printf 'SELECT 1; -- SENTINEL_ROW_DATA\nCOPY public.users (id) FROM stdin;\n' | gzip -c >"$WS/truncated.sql.gz"
printf 'this is not gzip SENTINEL_ROW_DATA\n' >"$WS/corrupt.sql.gz"

drill() {
  : >"$LOG"
  : >"$WS/aws.log"
  : >"$WS/leak.log"
  : >"$WS/setsid.log"
  : >"$WS/key.log"
  : >"$WS/key.log.aws"
  : >"$WS/timeout.log"
  rm -f "$WS/verify.sql" "$WS/setsid.log.fd9" "$WS/env-fd9" "$WS/setsid.log.pid" "$LOG.term"
  env PATH="$SHIMS/bin:$PATH" \
    FAKE_KEY_LOG="$WS/key.log" FAKE_TIMEOUT_LOG="$WS/timeout.log" \
    FAKE_LEAK_LOG="$WS/leak.log" FAKE_SETSID_LOG="$WS/setsid.log" FAKE_VERIFY_SQL="$WS/verify.sql" \
    MEMINFO_FILE="$WS/meminfo" DRILL_LOCK_FILE="$WS/drill.lock" \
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
# `cleaned timeout`: the wall-clock deadline may pass before `docker run` on a
# slow host; then a log without a run line is accepted, and whatever volume was
# created must still be removed by its exact name.
cleaned() {
  python3 - "$LOG" "$WS/tmp" "$@" <<'PY'
import os, re, sys
log = open(sys.argv[1], encoding="utf-8").read().splitlines()
runs = [l for l in log if l.startswith("run ")]
creates = [l.split()[2] for l in log if l.startswith("volume create ")]
if runs:
    m = re.search(r"--name (\S+)", runs[0])
    name = m.group(1) if m else ""
    need = [f"rm -f -v {name}", f"volume rm {name}"]
elif sys.argv[3:] == ["timeout"]:
    name = creates[0] if creates else "crm-restore-drill-0-0"
    need = [f"volume rm {name}"] if creates else []
else:
    print("no docker run in log"); sys.exit(1)
if not re.fullmatch(r"crm-restore-drill-[0-9]+-[0-9]+", name):
    print(f"unexpected container name {name!r}"); sys.exit(1)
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
             "--pids-limit ", "--security-opt no-new-privileges", "--oom-score-adj 1000",
             "postgres:16-alpine"):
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
assert_green "ok run: POSTGRES_PASSWORD from the env file never reaches docker or aws" \
  -- test ! -s "$WS/leak.log"
assert_green "ok run: the watchdog starts with an empty environment and a fixed PATH" \
  -- grep -q -- "^env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin sh -c " "$WS/setsid.log"
assert_green "ok run: the drill holds a non-blocking lock" -- grep -qx -- "-n 9" "$LOG.flock"
assert_green "ok run: the watchdog does not inherit the lock fd" -- test ! -e "$WS/setsid.log.fd9"
assert_green "the one watchdog launch line closes the lock fd" -- \
  bash -c "[ \"\$(grep -cE '^ *setsid .*9>&- ' '$DRILL')\" = 1 ]"
# A freshly created lock file is private (mode 600). Skipped, with the reason
# printed, on a filesystem that keeps no Unix modes (NTFS under Git Bash).
mode_of() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; } # GNU, else BSD (macOS)
rm -f "$WS/mode-probe" "$WS/fresh.lock"
(umask 077 && touch "$WS/mode-probe")
if [ "$(mode_of "$WS/mode-probe")" = 600 ]; then
  drill DRILL_LOCK_FILE="$WS/fresh.lock" >/dev/null 2>&1
  assert_green "ok run: a freshly created lock file has mode 600" \
    -- test "$(mode_of "$WS/fresh.lock")" = 600
else
  echo "SKIP  ok run: a freshly created lock file has mode 600 (no Unix modes here: a" \
    "file made under umask 077 shows $(mode_of "$WS/mode-probe"))"
fi
assert_green "ok run: the verify query sent is the one --verify-sql prints (the one CI runs for real)" \
  -- bash -c "DECLARED_TABLES=projects,transactions,users CORE_TABLES=users,projects,transactions \
    bash '$DRILL' --verify-sql | diff -q - '$WS/verify.sql'"
# Credentials only where used: the key pair reaches the two aws calls and
# neither docker (so not psql) nor the watchdog launcher.
drill >/dev/null 2>&1
assert_green "ok run: the AWS key pair reaches neither docker nor the watchdog" \
  -- bash -c "[ ! -s '$WS/key.log' ] || { cat '$WS/key.log'; exit 1; }"
assert_green "ok run: both aws calls get the AWS key pair" \
  --contains "s3api list-objects-v2" --contains "s3 cp" -- cat "$WS/key.log.aws"
# The env reader does not hold the lock: the file sees no fd 9.
cat "$WS/backup.env" >"$WS/fd9.env"
printf '{ : >&9; } 2>/dev/null && echo open >"%s"\n' "$WS/env-fd9" >>"$WS/fd9.env"
drill CRM_BACKUP_ENV_FILE="$WS/fd9.env" >/dev/null 2>&1
assert_green "ok run: the env reader does not hold the lock fd" -- test ! -e "$WS/env-fd9"
# Cleanup is bounded: each docker removal runs under timeout -k 5 30.
drill >/dev/null 2>&1
assert_green "ok run: both docker cleanup calls run under timeout -k 5 30" \
  -- bash -c "[ \"\$(grep -cE '^-k 5 30 docker (rm -f -v|volume rm) crm-restore-drill-' '$WS/timeout.log')\" = 2 ]"
docker_cleanup_bounded() {
  python3 - "$1" <<'PY2'
import re, sys
calls = [m for l in open(sys.argv[1], encoding="utf-8") if not l.lstrip().startswith("#")
         for m in re.finditer(r"(timeout -k [0-9]+ [0-9]+ )?docker (?:rm|volume rm)\b", l)]
bad = [m.group(0) for m in calls if not m.group(1)]
print(f"{len(calls)} docker cleanup calls, {len(bad)} without timeout -k")
sys.exit(1 if bad or not calls else 0)
PY2
}
assert_green "every docker cleanup call in the drill (trap, sweep, watchdog) runs under timeout -k" \
  -- docker_cleanup_bounded "$DRILL"
python3 -c 'import sys; s=open(sys.argv[1],encoding="utf-8").read(); assert "timeout -k 5 30 docker volume rm" in s; open(sys.argv[2],"w",encoding="utf-8").write(s.replace("timeout -k 5 30 docker volume rm","docker volume rm",1))' "$DRILL" "$WS/drill-no-timeout.sh" ||
  echo "could not build the copy" >"$WS/drill-no-timeout.sh"
assert_red "a docker cleanup call without timeout -k is red" --contains "1 without timeout -k" \
  -- docker_cleanup_bounded "$WS/drill-no-timeout.sh"
# The exit trap's removals, summed, stay 30 s inside the grace the workflow's
# outer `timeout -k` gives before its SIGKILL (the 30 s cover the work dir, the
# watchdog and the verdict line), so a hung daemon still gets a STATUS line.
cleanup_bound() {
  python3 - "$1" "$REPO_ROOT/.github/workflows/restore-drill.yml" <<'PY2'
import re, sys
s = open(sys.argv[1], encoding="utf-8").read()
m = re.search(r"(?ms)^cleanup\(\) \{\n(.*?)^\}", s)
calls = re.findall(r"timeout -k ([0-9]+) ([0-9]+) docker", m.group(1) if m else "")
total = sum(int(k) + int(d) for k, d in calls)
w = re.search(r"timeout -k ([0-9]+) [0-9]+ bash /opt/crm/scripts/devops/check-backup-restore\.sh",
              open(sys.argv[2], encoding="utf-8").read())
grace = int(w.group(1)) if w else 0
print(f"cleanup: {len(calls)} docker calls, {total}s at most; outer kill grace {grace}s")
sys.exit(0 if len(calls) == 2 and grace and total + 30 <= grace else 1)
PY2
}
assert_green "the exit trap's docker removals end 30 s inside the outer kill grace" \
  --contains "2 docker calls, 70s at most; outer kill grace 120s" -- cleanup_bound "$DRILL"
python3 -c 'import sys; s=open(sys.argv[1],encoding="utf-8").read(); assert "timeout -k 5 30 docker rm" in s; open(sys.argv[2],"w",encoding="utf-8").write(s.replace("timeout -k 5 30 docker rm","timeout -k 5 60 docker rm",1))' "$DRILL" "$WS/drill-slow-cleanup.sh" ||
  echo "could not build the copy" >"$WS/drill-slow-cleanup.sh"
assert_red "an exit-trap removal bound of 60 s is red (100 s + 30 s > 120 s)" --contains "100s at most" \
  -- cleanup_bound "$WS/drill-slow-cleanup.sh"
# The watchdog is stopped only when every removal that ran succeeded.
watchdog_pid() { cat "$WS/setsid.log.pid" 2>/dev/null || true; }
watchdog_gone() {
  local pid
  pid="$(watchdog_pid)"
  [ -n "$pid" ] || { echo "no watchdog pid recorded"; return 1; }
  for _ in 1 2 3 4 5 6; do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.5; done
  echo "watchdog $pid still running"
  return 1
}
# Checks the drill left its watchdog running, then stops it by PID after
# confirming it is this test's own (its command line names this workspace):
# first its sh, so the sleep ending cannot start its removals, then the sleep.
watchdog_kept() {
  local pid c kids=()
  pid="$(watchdog_pid)"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then echo "watchdog not running"; return 1; fi
  ps -ww -o command= -p "$pid" | grep -q -- "$WS/tmp/crm-restore-drill" ||
    { echo "pid $pid is not this test's watchdog"; return 1; }
  for c in $(pgrep -P "$pid"); do kids+=("$c"); done
  kill "$pid"
  [ "${#kids[@]}" = 0 ] || kill "${kids[@]}" 2>/dev/null || true
  echo "watchdog kept; stopped by the test"
}
drill >/dev/null 2>&1
assert_green "ok run: the drill stops its watchdog after every removal succeeded" -- watchdog_gone
# finish: a failing cleanup command or a second signal skips neither the
# cleanup nor the one verdict line.
guard_test_shim "$WS/rmfail" rm '#!/usr/bin/env bash
exit 1'
one_verdict() {
  local out
  out="$("$@" 2>&1)"
  printf '%s\n' "$out"
  [ "$(printf '%s\n' "$out" | grep -c '^STATUS=')" = 1 ]
}
assert_green "a failing container removal still prints the one verdict line" \
  --contains "STATUS=ok" -- one_verdict drill FAKE_RM_RC=1
assert_green "a failing container removal leaves the watchdog running" -- watchdog_kept
assert_green "a failing volume removal still prints the one verdict line" \
  --contains "STATUS=ok" -- one_verdict drill FAKE_VOLRM_RC=1
assert_green "a failing volume removal leaves the watchdog running" -- watchdog_kept
assert_green "a failing command in the cleanup still prints the one verdict line" \
  --contains "STATUS=ok" -- one_verdict drill PATH="$WS/rmfail/bin:$SHIMS/bin:$PATH"
assert_green "a work dir that cannot be removed leaves the watchdog running" -- watchdog_kept
rm -rf "$WS/tmp" && mkdir -p "$WS/tmp"
assert_green "a second signal during the cleanup still prints the one verdict line" \
  --contains "STATUS=ok" -- one_verdict drill FAKE_TERM_ON_RM=1
assert_green "a second signal during the cleanup: the TERM was really sent" -- test -s "$LOG.term"
assert_green "a second signal during the cleanup still removes everything" -- cleaned
rm -rf "$WS/tmp" && mkdir -p "$WS/tmp"
# Audit J7: every cleanup command today carries its own `||`, so no run above fails when
# `set +e` leaves finish(); this structural check keeps it first, before the cleanup.
finish_order() {
  python3 - "$1" <<'PY'
import re, sys
m = re.search(r"(?ms)^finish\(\) \{\n(.*?)^\}", open(sys.argv[1], encoding="utf-8").read())
body = [l.strip() for l in (m.group(1) if m else "").splitlines() if l.strip() and not l.strip().startswith("#")]
want = ["local rc=$?", "set +e", "trap '' TERM INT HUP", "cleanup"]
print("finish() opens with: " + " | ".join(body[:4]))
sys.exit(0 if body[:4] == want else 1)
PY
}
assert_green "finish() turns errexit off before the cleanup and the verdict" \
  --contains "finish() opens with: local rc=\$? | set +e | trap '' TERM INT HUP | cleanup" -- finish_order "$DRILL"
grep -v '^  set +e$' "$DRILL" >"$WS/finish-no-set.sh"
assert_red "finish(): set +e removed is red" -- finish_order "$WS/finish-no-set.sh"
python3 - "$DRILL" "$WS/finish-late-set.sh" <<'PY'
import sys
s = open(sys.argv[1], encoding="utf-8").read()
old = "  set +e\n  trap '' TERM INT HUP\n  cleanup\n"
assert s.count(old) == 1
open(sys.argv[2], "w", encoding="utf-8", newline="\n").write(s.replace(old, "  trap '' TERM INT HUP\n  cleanup\n  set +e\n"))
PY
assert_red "finish(): set +e moved after the cleanup is red" -- finish_order "$WS/finish-late-set.sh"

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
assert_green "another drill holds the lock: not_run busy, nothing else runs" \
  --contains "STATUS=not_run" --contains "REASON=busy" -- drill FAKE_FLOCK_RC=1
{ cat "$WS/backup.env"; echo "SENTINEL_MALFORMED_LINE oops"; } >"$WS/malformed.env"
assert_green "a malformed env-file line: not_run not_configured, its text never printed" \
  --contains "STATUS=not_run" --contains "REASON=not_configured" \
  --not-contains "SENTINEL_MALFORMED_LINE" -- drill CRM_BACKUP_ENV_FILE="$WS/malformed.env"
# Env files that end the reader early, fail, or print on exit: each ends with
# not_run not_configured, and no text from the file reaches stdout or stderr.
env_case() {
  { cat "$WS/backup.env"; printf '%s\n' "$2"; } >"$WS/env-case.env"
  assert_green "env file that $1: not_run not_configured, its text never printed" \
    --contains "STATUS=not_run" --contains "REASON=not_configured" --not-contains "SENTINEL" \
    -- drill CRM_BACKUP_ENV_FILE="$WS/env-case.env"
}
env_case "does exit 0" 'exit 0'
env_case "does exit 7" 'exit 7'
env_case "sets -u and reads an unset name" 'set -u; : "$SENTINEL_UNSET"'
env_case "does set -e; false" 'set -e; false'
env_case "ends with a failing line" 'SENTINEL_NO_SUCH_COMMAND'
env_case "sets an EXIT trap that echoes" "trap 'echo SENTINEL_TRAP_OUT; echo SENTINEL_TRAP_ERR >&2' EXIT"
env_case "sets empty values" $'S3_BUCKET=\nAWS_ACCESS_KEY_ID=\nS3_REGION='
env_case "has a multi-line value" $'S3_REGION="fake\nSENTINEL_SECOND_LINE"'
assert_green "a multi-line env value is named as the reason" --contains "spans more than one line" \
  --not-contains "SENTINEL_SECOND_LINE" -- drill CRM_BACKUP_ENV_FILE="$WS/env-case.env"
assert_green "busy: no container started, nothing downloaded" \
  -- bash -c "! grep -q '^run ' '$LOG' && ! grep -q 's3 cp' '$WS/aws.log'"
assert_green "low memory: not_run low_memory before any container" \
  --contains "STATUS=not_run" --contains "REASON=low_memory" --contains "MEM_AVAILABLE_MB=488" \
  -- drill MEMINFO_FILE="$WS/meminfo-low"
assert_green "low memory: no container was started" -- bash -c "! grep -q '^run ' '$LOG'"
assert_green "unreadable meminfo: not_run memory_unreadable" \
  --contains "STATUS=not_run" --contains "REASON=memory_unreadable" -- drill MEMINFO_FILE="$WS/absent"
assert_green "low disk under the docker root only: not_run low_disk (both paths count)" \
  --contains "STATUS=not_run" --contains "REASON=low_disk" -- drill FAKE_DF_ROOT_KB=1000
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
  -- drill FAKE_RESTORE_SLEEP=20 DRILL_LIMIT_SECONDS=7
assert_green "timeout run still cleans up by exact name" -- cleaned timeout
printf 'info\nimage inspect x\n' >"$LOG"
assert_red "cleanup check: a log without docker run is red outside the timeout case" -- cleaned
assert_green "cleanup check: a timeout before docker run has nothing to remove" -- cleaned timeout
printf 'volume create crm-restore-drill-1-2\n' >"$LOG"
assert_red "cleanup check: a volume created and never removed is red on timeout too" \
  --contains "missing cleanup call" -- cleaned timeout

# setsid is required: without it the drill does not run at all (no fallback).
NOSETSID="$WS/nosetsid"
mkdir -p "$NOSETSID"
cp "$SHIMS"/bin/* "$NOSETSID"/
rm -f "$NOSETSID/setsid"
for t in bash cat cut date grep rm tr gzip python3 timeout find; do
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v "$t")" >"$NOSETSID/$t"
  chmod +x "$NOSETSID/$t"
done
assert_green "no setsid on the host: not_run tooling_missing" \
  --contains "STATUS=not_run" --contains "REASON=tooling_missing" \
  -- drill PATH="$NOSETSID"
assert_green "no setsid: no container started, nothing downloaded" \
  -- bash -c "! grep -q '^run ' '$LOG' && ! grep -q 's3 cp' '$WS/aws.log'"
assert_green "connection lost mid-restore (psql exit 2): not_run restore_interrupted" \
  --contains "STATUS=not_run" --contains "REASON=restore_interrupted" -- drill FAKE_RESTORE_RC=2
assert_green "a malformed DECLARED_TABLES list: not_run bad_input, docker never runs" \
  --contains "STATUS=not_run" --contains "REASON=bad_input" \
  -- drill 'DECLARED_TABLES=users;drop table x'
assert_green "bad_input: no container started" -- bash -c "! grep -q '^run ' '$LOG'"
assert_green "an empty DECLARED_TABLES list: not_run bad_input" \
  --contains "REASON=bad_input" -- drill DECLARED_TABLES=

# ── leftovers of a killed run (host reboot) ───────────────────────────────────
NOW=$(date +%s)
mkdir -p "$WS/tmp/crm-restore-drill.OLDdir" "$WS/tmp/crm-restore-drill.NEWdir" "$WS/tmp/keep-me"
perl -e 'utime time - 7200, time - 7200, @ARGV' "$WS/tmp/crm-restore-drill.OLDdir" "$WS/tmp/keep-me"
drill FAKE_PS_NAMES="crm-restore-drill-1000-11 crm-restore-drill-${NOW}-22 crm-restore-drill-x crm-postgres-1" \
  FAKE_VOL_NAMES="crm-restore-drill-1000-11 crm-restore-drill-${NOW}-22 crm_pgdata" >"$WS/sweep.out"
assert_green "sweep: a stale drill container and volume are removed by exact name" \
  -- bash -c "grep -qx 'rm -f -v crm-restore-drill-1000-11' '$LOG' && grep -qx 'volume rm crm-restore-drill-1000-11' '$LOG'"
# Exact names only: the drill's own name can start in the same second and its
# random suffix with 22, so each name must end at a space or the line end.
sweep_left_alone() {
  ! grep -E "(rm|volume rm) .*(crm-restore-drill-${NOW}-22|crm-restore-drill-x|crm-postgres-1|crm_pgdata)( |\$)" "$1"
}
assert_green "sweep: a fresh drill name, a foreign name and production are left alone" \
  -- sweep_left_alone "$LOG"
printf 'rm -f -v crm-restore-drill-%s-223975766\nvolume rm crm-restore-drill-%s-223975766\n' "$NOW" "$NOW" \
  >"$WS/sweep-own.log"
assert_green "sweep check: the drill's own name that begins like the fresh name passes" \
  -- sweep_left_alone "$WS/sweep-own.log"
printf 'rm -f -v crm-restore-drill-%s-22\n' "$NOW" >"$WS/sweep-fresh.log"
assert_red "sweep check: removing the fresh drill name is red" -- sweep_left_alone "$WS/sweep-fresh.log"
printf 'volume rm crm_pgdata\n' >"$WS/sweep-prod.log"
assert_red "sweep check: removing the production volume is red" -- sweep_left_alone "$WS/sweep-prod.log"
printf 'rm -f -v crm-postgres-1\n' >"$WS/sweep-prod-ctr.log"
assert_red "sweep check: removing the production container is red" -- sweep_left_alone "$WS/sweep-prod-ctr.log"
assert_green "sweep: a stale drill temp dir is removed" -- test ! -e "$WS/tmp/crm-restore-drill.OLDdir"
assert_green "sweep: a fresh drill temp dir and another dir are kept" \
  -- test -d "$WS/tmp/crm-restore-drill.NEWdir" -a -d "$WS/tmp/keep-me"
assert_green "sweep: the drill itself still runs: STATUS=ok" -- grep -q "STATUS=ok" "$WS/sweep.out"
assert_green "sweep: never a prune" -- bash -c "! grep -q prune '$LOG'"
drill FAKE_PS_NAMES="crm-restore-drill-0999-1" FAKE_VOL_NAMES="crm-restore-drill-0999-1" >"$WS/sweep0.out"
assert_green "sweep: a leftover name with a leading zero is read as decimal, the drill goes on" \
  -- bash -c "grep -q 'STATUS=ok' '$WS/sweep0.out' && grep -qx 'rm -f -v crm-restore-drill-0999-1' '$LOG' && grep -qx 'volume rm crm-restore-drill-0999-1' '$LOG'"
rm -rf "$WS/tmp/crm-restore-drill.NEWdir" "$WS/tmp/keep-me"

# ── the backup is bad (bad) ───────────────────────────────────────────────────
assert_green "corrupt archive: bad corrupt_archive" \
  --contains "STATUS=bad" --contains "REASON=corrupt_archive" --not-contains "SENTINEL_ROW_DATA" \
  -- drill FAKE_DUMP="$WS/corrupt.sql.gz"
assert_green "corrupt run still cleans up" -- bash -c "! ls '$WS/tmp' | grep -q crm-restore-drill"
assert_green "a dump without pg_dump's completion line: bad dump_incomplete, no row data" \
  --contains "STATUS=bad" --contains "REASON=dump_incomplete" --not-contains "SENTINEL_ROW_DATA" \
  -- drill FAKE_DUMP="$WS/truncated.sql.gz"
assert_green "dump_incomplete: no container was started" -- bash -c "! grep -q '^run ' '$LOG'"
assert_green "restore stops on an error: bad restore_failed with SQLSTATE only" \
  --contains "STATUS=bad" --contains "REASON=restore_failed" --contains "SQLSTATE=23505" \
  --not-contains "SENTINEL_ROW_DATA" --not-contains "duplicate key" \
  -- drill FAKE_RESTORE_RC=3 \
  'FAKE_RESTORE_ERR=psql:<stdin>:4711: ERROR:  23505: duplicate key value violates unique constraint "users_email_key"
DETAIL:  Key (email)=(SENTINEL_ROW_DATA@example.com) already exists.'
assert_green "restore_failed run still cleans up by exact name" -- cleaned
assert_green "restore stopped by a resource error (SQLSTATE class 53): not_run restore_resource" \
  --contains "STATUS=not_run" --contains "REASON=restore_resource" --contains "SQLSTATE=53100" \
  --not-contains "SENTINEL_ROW_DATA" \
  -- drill FAKE_RESTORE_RC=3 'FAKE_RESTORE_ERR=psql:<stdin>:9: ERROR:  53100: could not extend file SENTINEL_ROW_DATA'
assert_green "restore stopped by an admin shutdown (class 57): not_run restore_resource" \
  --contains "REASON=restore_resource" \
  -- drill FAKE_RESTORE_RC=3 'FAKE_RESTORE_ERR=psql:<stdin>:9: ERROR:  57P01: terminating connection'
assert_green "restore stopped by a system error (class 58): not_run restore_resource" \
  --contains "REASON=restore_resource" \
  -- drill FAKE_RESTORE_RC=3 'FAKE_RESTORE_ERR=psql:<stdin>:9: ERROR:  58030: could not write'
assert_green "a restore error of another class (42P01) stays bad restore_failed" \
  --contains "STATUS=bad" --contains "REASON=restore_failed" \
  -- drill FAKE_RESTORE_RC=3 'FAKE_RESTORE_ERR=psql:<stdin>:9: ERROR:  42P01: relation does not exist'

assert_green "declared tables missing after restore: bad tables_missing with count" \
  --contains "STATUS=bad" --contains "REASON=tables_missing" --contains "MISSING_TABLES=2" \
  -- drill FAKE_MISSING_NAMES=projects,users
assert_green "a table declared by a schema change newer than the backup: not_run schema_newer_than_backup" \
  --contains "STATUS=not_run" --contains "REASON=schema_newer_than_backup" --contains "MISSING_TABLES=1" \
  -- drill FAKE_MISSING_NAMES=projects SCHEMA_EPOCH=$(($(date +%s) + 3600))
assert_green "a table missing from a backup newer than the schema change stays bad tables_missing" \
  --contains "STATUS=bad" --contains "REASON=tables_missing" \
  -- drill FAKE_MISSING_NAMES=projects SCHEMA_EPOCH=1000
assert_green "schema newer than the backup does not hide an empty core table: bad core_empty" \
  --contains "STATUS=bad" --contains "REASON=core_empty" \
  -- drill FAKE_MISSING_NAMES=projects FAKE_CORE_EMPTY=users SCHEMA_EPOCH=$(($(date +%s) + 3600))
assert_green "a malformed SCHEMA_EPOCH: not_run bad_input" \
  --contains "STATUS=not_run" --contains "REASON=bad_input" -- drill 'SCHEMA_EPOCH=12;x'
assert_green "an empty core table: bad core_empty naming the table" \
  --contains "STATUS=bad" --contains "REASON=core_empty" --contains "CORE_EMPTY=transactions" \
  -- drill FAKE_CORE_EMPTY=transactions
assert_green "verification query fails: not_run verify_failed (not a green)" \
  --contains "STATUS=not_run" --contains "REASON=verify_failed" -- drill FAKE_VERIFY_RC=1
assert_green "garbage from the verification query: not_run verify_failed" \
  --contains "STATUS=not_run" --contains "REASON=verify_failed" -- drill 'FAKE_RESTORED=12 rows'

# ── the verify query's predicates ─────────────────────────────────────────────
# CI runs this query against a real Postgres (ci-restore-drill-verify-sql.sh);
# these pin the two predicates the shim above cannot evaluate.
DECLARED_TABLES=a,b CORE_TABLES=a bash "$DRILL" --verify-sql >"$WS/vsql.txt"
assert_green "verify SQL: a declared table is missing exactly when to_regclass finds nothing" \
  -- python3 -c 'import re,sys; s=open(sys.argv[1]).read(); sys.exit(0 if re.search(r"FROM declared\s+WHERE to_regclass\(format\(\x27public\.%I\x27, t\)\) IS NULL\)", s) else 1)' "$WS/vsql.txt"
assert_green "verify SQL: a core table counts as empty unless EXISTS says true (NULL counts as empty)" \
  -- grep -qF "))[1]::text IS DISTINCT FROM 'true' END)" "$WS/vsql.txt"
assert_red "verify SQL: a malformed table list refuses to print" -- bash -c "DECLARED_TABLES='a;b' CORE_TABLES=a bash '$DRILL' --verify-sql"
CI_YML="$REPO_ROOT/.github/workflows/ci.yml"
verify_wiring() {
  python3 "$LIB_DIR/job-wiring.py" "$1" \
    --anchor '^\s+run: bash scripts/devops/ci-restore-drill-verify-sql\.sh\s*$' \
    --require '^      postgres:\s*$' \
    --step-require 'ci-restore-drill-verify-sql::PG_CONTAINER: \$\{\{ job\.services\.postgres\.id \}\}'
}
assert_green "ci.yml runs the verify query on its Postgres service" -- verify_wiring "$CI_YML"
grep -v 'ci-restore-drill-verify-sql' "$CI_YML" >"$WS/ci-no-verify.yml"
assert_red "wiring: a ci.yml without the real-Postgres verify step is red" --contains "no job runs" \
  -- verify_wiring "$WS/ci-no-verify.yml"

# ── interpret mode (runner side) ──────────────────────────────────────────────
interp() {
  : >"$WS/gh_out"
  env GITHUB_OUTPUT="$WS/gh_out" "$@" bash "$DRILL" --interpret >/dev/null 2>&1
  cat "$WS/gh_out"
}

# An env file whose lines print to stdout and stderr: none of that text reaches
# the drill's stdout, its stderr or the interpreted output, and its stray STATUS
# line cannot become the verdict (the interpreter refuses STATUS lines that differ).
cat "$WS/backup.env" >"$WS/noisy.env"
cat >>"$WS/noisy.env" <<'EOF'
echo "STATUS=ok"
echo "REASON=none"
echo "SENTINEL_ENV_STDOUT"
echo "SENTINEL_ENV_STDERR" >&2
EOF
drill FAKE_LIST_RC=255 CRM_BACKUP_ENV_FILE="$WS/noisy.env" >"$WS/noisy.out" 2>"$WS/noisy.err"
assert_green "noisy env file: the drill prints its own verdict on one STATUS line" \
  --contains "STATUS=not_run" --contains "REASON=aws_failed" --not-contains "SENTINEL_ENV" \
  -- bash -c "[ \"\$(grep -c '^STATUS=' '$WS/noisy.out')\" = 1 ] && cat '$WS/noisy.out'"
assert_green "noisy env file: nothing from it reaches stderr" --not-contains "SENTINEL_ENV" \
  -- cat "$WS/noisy.err"
assert_green "noisy env file: the interpreted verdict is the drill's, never ok" \
  --contains "verdict=not_run" --not-contains "verdict=ok" --not-contains "SENTINEL_ENV" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success COPY_OUTCOME=success \
  "SSH_STDOUT=$(cat "$WS/noisy.out")"
# The shape of a real run: the SSH action returns the whole block twice, then its
# own banner twice.
BANNER=$'===============================================\n✅ Successfully executed commands to all hosts.\n==============================================='
twice() { printf '%s\n%s\n%s\n%s' "$1" "$1" "$BANNER" "$BANNER"; }
assert_green "interpret: the action's doubled output with STATUS=ok -> verdict=ok" \
  --contains "verdict=ok" --contains "RESTORED_TABLES=89" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success \
  "SSH_STDOUT=$(twice $'STATUS=ok\nREASON=none\nRESTORED_TABLES=89\nMISSING_TABLES=0')"
assert_green "interpret: the action's doubled output with STATUS=bad -> verdict=bad" \
  --contains "verdict=bad" --contains "REASON=core_empty" --not-contains "verdict=ok" \
  -- interp SSH_OUTCOME=success PREP_OUTCOME=success \
  "SSH_STDOUT=$(twice $'STATUS=bad\nREASON=core_empty\nCORE_EMPTY=users')"
for pair in $'STATUS=ok\nSTATUS=bad' $'STATUS=bad\nSTATUS=ok' $'STATUS=ok\nSTATUS='; do
  assert_green "interpret: STATUS lines that differ (${pair//$'\n'/, }) -> verdict=not_run, never ok" \
    --contains "verdict=not_run" --contains "STATUS lines differ" --not-contains "verdict=ok" \
    -- interp SSH_OUTCOME=success PREP_OUTCOME=success "SSH_STDOUT=$(twice "$pair")"
done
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
assert_green "interpret: STATUS=ok but the ssh step failed -> the detail names the ssh step" \
  --contains "verdict=not_run" --contains "detail=ssh step failure after STATUS=ok" \
  --not-contains "unexpected STATUS" \
  -- interp SSH_OUTCOME=failure PREP_OUTCOME=success $'SSH_STDOUT=STATUS=ok\nREASON=none'
assert_green "interpret: prep (deployed schema) failed -> verdict=not_run prep_failed" \
  --contains "verdict=not_run" --contains "prep_failed" \
  -- interp SSH_OUTCOME=skipped PREP_OUTCOME=failure SSH_STDOUT=
assert_green "interpret: prep_failed detail names the prep step only" --not-contains "copy" \
  -- interp SSH_OUTCOME=skipped PREP_OUTCOME=failure COPY_OUTCOME=skipped SSH_STDOUT=
assert_green "interpret: a failed script copy -> verdict=not_run copy_failed, not prep_failed" \
  --contains "verdict=not_run" --contains "copy_failed" --not-contains "prep_failed" \
  -- interp SSH_OUTCOME=skipped PREP_OUTCOME=success COPY_OUTCOME=failure SSH_STDOUT=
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
# Every line the verdict or the alert reads, pinned verbatim: a changed,
# duplicated or deleted line is red (one mutated copy per pin below).
DRILL_PINS=()
while IFS= read -r pin; do DRILL_PINS+=("$pin"); done <<'PINS'
if: ${{ github.ref == 'refs/heads/main' }}
timeout-minutes: 70
issues: write
PRIVATE_REPO: yaremenko-maksym/cheekycheese-telemetry
fetch-depth: 0
id: prep
commit="$(curl -fsS --max-time 20 --retry 2 https://app.cheekycheese.tech/api/health | jq -r '.commit // empty')"
git archive "$sha" apps/api/src/database | tar -x -C "$dir"
tables="$(bash scripts/devops/check-backup-restore.sh --list-declared-tables "$dir/apps/api/src/database")"
schema_epoch="$(git log -1 --first-parent --format=%ct "$sha" -- apps/api/src/database)"
echo "sha=$sha"
echo "tables=$tables"
echo "schema_epoch=$schema_epoch"
id: drill_copy
if: ${{ steps.prep.outcome == 'success' }}
source: 'scripts/devops/check-backup-restore.sh'
target: '/opt/crm'
id: drill_ssh
if: ${{ steps.prep.outcome == 'success' && steps.drill_copy.outcome == 'success' }}
DECLARED_TABLES: ${{ steps.prep.outputs.tables }}
SCHEMA_EPOCH: ${{ steps.prep.outputs.schema_epoch }}
envs: DECLARED_TABLES,SCHEMA_EPOCH
command_timeout: 60m
capture_stdout: true
script: timeout -k 120 3000 bash /opt/crm/scripts/devops/check-backup-restore.sh
id: drill_status
PREP_OUTCOME: ${{ steps.prep.outcome }}
COPY_OUTCOME: ${{ steps.drill_copy.outcome }}
SSH_OUTCOME: ${{ steps.drill_ssh.outcome }}
SSH_STDOUT: ${{ steps.drill_ssh.outputs.stdout }}
run: bash scripts/devops/check-backup-restore.sh --interpret
id: channel
PAT: ${{ secrets.TELEMETRY_ISSUES_PAT }}
PUBLIC_REPO: ${{ github.repository }}
run: ./scripts/devops/resolve-alert-channel.sh
GH_TOKEN: ${{ steps.channel.outputs.use_pat == 'true' && secrets.TELEMETRY_ISSUES_PAT || github.token }}
ALERT_REPO: ${{ steps.channel.outputs.repo }}
RESULT: ${{ steps.drill_status.outputs.verdict == 'ok' && 'success' || 'failure' }}
FAILED_LEGS: ${{ format('{0} {1}', steps.drill_status.outputs.verdict || 'unknown', steps.drill_status.outputs.detail) }}
COMMIT_SHA: ${{ steps.prep.outputs.sha || github.sha }}
RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
KIND: restore-drill
run: ./scripts/devops/post-merge-alert.sh
VERDICT: ${{ steps.drill_status.outputs.verdict }}
if [ "$VERDICT" != "ok" ]; then
runs-on: ubuntu-latest
permissions:
contents: read
steps:
- name: Checkout (full history, to read the deployed commit's schema)
uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
- name: Resolve the deployed commit and its declared tables
set -euo pipefail
if ! [[ "$commit" =~ ^[0-9a-f]{7,40}$ ]]; then
sha="$(git rev-parse --verify --quiet "${commit}^{commit}")" || {
}
dir="$RUNNER_TEMP/deployed"
mkdir -p "$dir"
[[ "$schema_epoch" =~ ^[0-9]+$ ]] || { echo "::error::no schema commit time"; exit 1; }
{
} >> "$GITHUB_OUTPUT"
- name: Copy the drill script to the VPS via SCP
uses: appleboy/scp-action@917f8b81dfc1ccd331fef9e2d61bdc6c8be94634 # v0.1.7
- name: Run the restore drill on the VPS (SSH)
uses: appleboy/ssh-action@91f3272fc5907f4699dcf59761eb622a07342f5a # v1.2.3
- name: Interpret the drill result
- name: Resolve alert channel
- name: Open / update / close the alert issue
- name: Fail the run unless the drill verdict is ok
PINS
# Lines that occur more than once, pinned by their exact count (N::line).
DRILL_COUNTED=()
while IFS= read -r pin; do DRILL_COUNTED+=("$pin"); done <<'PINS'
6::env:
3::with:
2::run: |
3::exit 1
2::fi
2::host: ${{ secrets.VPS_HOST }}
2::username: ${{ secrets.VPS_USER }}
2::key: ${{ secrets.VPS_SSH_KEY }}
4::if: always()
PINS
# Pins catch a changed, duplicated or deleted pinned line. The final step is
# matched whole by FINAL_STEP_RX, so any line changed in or added to it is red.
# Elsewhere an added line is red only when a count, step rule or forbid below
# matches it (each has a red case); any other added line passes this check.
FINAL_STEP_RX='\A      - name: Fail the run unless the drill verdict is ok\n        if: always\(\)\n        env:\n          VERDICT: \$\{\{ steps\.drill_status\.outputs\.verdict \}\}\n        run: \|\n          if \[ "\$VERDICT" != "ok" \]; then\n            echo "::error::restore drill verdict: \$\{VERDICT:-unknown\}"\n            exit 1\n          fi\n*\Z'
# Allow-list: the one line holding the word `set` is `set -euo pipefail` alone on its line; read with
# comment lines kept, any other `set` is red, including a comment, echo or `set-output` holding it.
DRILL_SET_RX='^(?![ \t]*set -euo pipefail$).*\bset\b'
# At the top level only these keys in this spelling: YAML reads `"\x65nv":` and `!!str env:` as
# env too. The one env: allowed is the git stall limit, these two lines and no third.
STALL_ENV_RX='\n  GIT_HTTP_LOW_SPEED_LIMIT: [0-9]+\n  GIT_HTTP_LOW_SPEED_TIME: [0-9]+(?=\s*\Z|\s*\n\S)'
DRILL_TOP_RX="^(?!(name|on|concurrency|permissions):|env:$STALL_ENV_RX)\\S"
DRILL_ARGS=(--job drill \
    --anchor '^\s+script: timeout -k [0-9]+ [0-9]+ bash /opt/crm/scripts/devops/check-backup-restore\.sh\s*$' \
    --top-require "^    - cron: '[0-9]+ [0-9]+ [0-9]+ \\* \\*'" \
    --require "source: 'scripts/devops/check-backup-restore\\.sh'" \
    --line-count '2::fingerprint: SHA256:aUhFBjtfQIpwUlMUA9Z5oKWXn8cIEdedrqt2eHNnGzo' \
    --require 'capture_stdout: true' \
    --require 'envs: DECLARED_TABLES,SCHEMA_EPOCH' \
    --require "^    if: \\$\\{\\{ github\\.ref == 'refs/heads/main' \\}\\}" \
    --require 'PREP_OUTCOME: \$\{\{ steps\.prep\.outcome \}\}\s*$' \
    --require 'COPY_OUTCOME: \$\{\{ steps\.drill_copy\.outcome \}\}\s*$' \
    --require "RESULT: \\$\\{\\{ steps\\.drill_status\\.outputs\\.verdict == 'ok' && 'success' \\|\\| 'failure' \\}\\}\\s*$" \
    --step-require 'id: drill_status::^        if: always\(\)\s*$' \
    --step-require 'id: channel::^        if: always\(\)\s*$' \
    --step-require 'KIND: restore-drill::^        if: always\(\)\s*$' \
    --require 'run: bash scripts/devops/check-backup-restore\.sh --interpret' \
    --require 'KIND: restore-drill' \
    --require 'run: \./scripts/devops/post-merge-alert\.sh' \
    --require 'if \[ "\$VERDICT" != "ok" \]' \
    --require '^      contents: read\s*$' \
    --forbid '^    environment:' \
    --forbid 'AWS_SECRET_ACCESS_KEY|S3_BUCKET' \
    --count '3::^\s+continue-on-error:' \
    --step-require 'id: prep::^        continue-on-error: true\s*$' \
    --step-require 'id: drill_copy::^        continue-on-error: true\s*$' \
    --step-require 'id: drill_ssh::^        continue-on-error: true\s*$' \
    --step-require "name: Fail the run unless the drill verdict is ok::$FINAL_STEP_RX" \
    --forbid '\|\|\s*true\b' \
    --raw-forbid "$DRILL_SET_RX" \
    --forbid '^\s+shell:' \
    --forbid '\bexit 0\b' \
    --forbid '^\s*\?(\s|$)' \
    --top-forbid '^\s*\?(\s|$)' \
    --top-forbid "$DRILL_TOP_RX" \
    --forbid 'GITHUB_ENV|GITHUB_PATH' \
    --forbid "^\\s+(-\\s+)?([\"'][\\w-]+[\"']\\s*|[\\w-]+\\s+):(\\s|\$)" \
    --forbid '^\s*-\s*[{[]|:[ \t]*\{(?!\{)|:[ \t]*\[(?!\[)|:[ \t]*(#[^\n]*)?\n[ \t]*[{[]')
for pin in "${DRILL_PINS[@]}"; do DRILL_ARGS+=(--require-line "$pin"); done
for pin in "${DRILL_COUNTED[@]}"; do DRILL_ARGS+=(--line-count "$pin"); done
drill_wiring() { python3 "$LIB_DIR/job-wiring.py" "$1" "${DRILL_ARGS[@]}"; }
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

# Each line below was broken one at a time in review and the suite stayed green.
mutate() { python3 -c 'import sys; s=open(sys.argv[1],encoding="utf-8").read(); assert sys.argv[2] in s; open(sys.argv[4],"w",encoding="utf-8").write(s.replace(sys.argv[2],sys.argv[3],1))' "$DRILL_YML" "$1" "$2" "$3"; }
mutate "verdict == 'ok' && 'success' || 'failure'" "verdict != 'bad' && 'success' || 'failure'" "$WS/m-result.yml"
assert_red "wiring: an alert RESULT that is green on not_run is red" --contains "RESULT" -- drill_wiring "$WS/m-result.yml"
mutate "PREP_OUTCOME: \${{ steps.prep.outcome }}" "PREP_OUTCOME: success" "$WS/m-prep.yml"
assert_red "wiring: a hard-coded PREP_OUTCOME is red" --contains "PREP_OUTCOME" -- drill_wiring "$WS/m-prep.yml"
mutate "COPY_OUTCOME: \${{ steps.drill_copy.outcome }}" "COPY_OUTCOME: success" "$WS/m-copy.yml"
assert_red "wiring: a hard-coded COPY_OUTCOME is red" --contains "COPY_OUTCOME" -- drill_wiring "$WS/m-copy.yml"
mutate "    if: \${{ github.ref == 'refs/heads/main' }}" "    if: true" "$WS/m-main.yml"
assert_red "wiring: a drill job runnable from any ref is red" --contains "refs/heads/main" -- drill_wiring "$WS/m-main.yml"
for step in "id: drill_status" "id: channel" "KIND: restore-drill" "VERDICT: "; do
  python3 - "$DRILL_YML" "$step" "$WS/m-always.yml" <<'PY'
import re, sys
s = open(sys.argv[1], encoding="utf-8").read()
steps = re.split(r"(?m)^(?=      - )", s)
i = next(i for i, st in enumerate(steps) if sys.argv[2] in st)
assert "        if: always()\n" in steps[i]
steps[i] = steps[i].replace("        if: always()\n", "", 1)
open(sys.argv[3], "w", encoding="utf-8").write("".join(steps))
PY
  assert_red "wiring: the '$step' step without if: always() is red" --contains "always" \
    -- drill_wiring "$WS/m-always.yml"
done
# One mutated copy per pinned line; each must be red on its own.
assert_green "every pinned line of the drill job can be mutated on its own" \
  -- python3 "$LIB_DIR/mutate-line.py" "$DRILL_YML" drill "$WS/drill-pins" "${DRILL_PINS[@]}"
i=0
for pin in "${DRILL_PINS[@]}"; do
  i=$((i + 1))
  assert_red "wiring: pinned line changed: $pin" --contains "FAIL" \
    -- drill_wiring "$WS/drill-pins/$i.yml"
done

# A line ADDED to the drill job that could turn a red run green: each is red.
# A copy that cannot be built prints so and returns 0, which fails assert_red.
add_drill() {
  python3 "$LIB_DIR/insert-line.py" "$DRILL_YML" drill "$WS/drill-add.yml" "$@" ||
    { echo "could not build the copy"; return 0; }
  drill_wiring "$WS/drill-add.yml"
}
FINAL_STEP="- name: Fail the run unless the drill verdict is ok"
FINAL_ECHO='echo "::error::restore drill verdict: ${VERDICT:-unknown}"'
assert_red "wiring: continue-on-error added to the final step is red" \
  -- add_drill "$FINAL_STEP" 0 "        continue-on-error: true"
assert_red "wiring: continue-on-error added to the interpret step is red" \
  -- add_drill "- name: Interpret the drill result" 0 "        continue-on-error: true"
assert_red "wiring: continue-on-error added to the drill job is red" \
  -- add_drill "timeout-minutes: 70" 0 "    continue-on-error: true"
assert_red "wiring: shell: added to the final step is red" \
  -- add_drill "$FINAL_STEP" 0 "        shell: bash {0}"
assert_red "wiring: set +e added to the final step is red" \
  -- add_drill 'if [ "$VERDICT" != "ok" ]; then' -1 "          set +e"
assert_red "wiring: a command ending in || true added to the final step is red" \
  -- add_drill "$FINAL_ECHO" 0 "            false || true"
assert_red "wiring: exit 0 added to the final step is red" \
  -- add_drill "$FINAL_ECHO" 0 "            exit 0"
assert_red "wiring: a command after the final fi is red" \
  -- add_drill "$FINAL_ECHO" 2 "          true"
assert_red "wiring: a third fingerprint line is red" \
  -- add_drill "- name: Interpret the drill result" 0 \
  "        fingerprint: SHA256:aUhFBjtfQIpwUlMUA9Z5oKWXn8cIEdedrqt2eHNnGzo"
# Each counted line, added once more in the interpret step, is red with its own
# count's message (the count compares the line with blanks stripped).
for pin in "${DRILL_COUNTED[@]}"; do
  want="${pin%%::*}" lit="${pin#*::}"
  assert_red "wiring: one more '$lit' line in the interpret step is red" \
    --contains "has line '$lit' $((want + 1)) times, not $want" \
    -- add_drill "- name: Interpret the drill result" 0 "          $lit"
done
# Each forbid proven outside the final step (that step has its own whole-step
# rule), red with the forbid's own message.
INTERPRET_RUN="run: bash scripts/devops/check-backup-restore.sh --interpret"
assert_red "wiring: environment: added to the drill job is red" \
  --contains 'must not contain /^    environment:/' \
  -- add_drill "timeout-minutes: 70" 0 "    environment: production"
assert_red "wiring: shell: added to the interpret step is red" --contains 'must not contain /^\s+shell:/' \
  -- add_drill "- name: Interpret the drill result" 0 "        shell: bash {0}"
SET_MSG="with comment lines kept must not contain /$DRILL_SET_RX/"
assert_red "wiring: set +e added to the interpret step is red" --contains "$SET_MSG" \
  -- add_drill "$INTERPRET_RUN" replace $'        run: |\n          set +e\n          bash scripts/devops/check-backup-restore.sh --interpret'
assert_red "wiring: exit 0 added to the interpret step is red" --contains 'must not contain /\bexit 0\b/' \
  -- add_drill "$INTERPRET_RUN" replace $'        run: |\n          bash scripts/devops/check-backup-restore.sh --interpret\n          exit 0'
assert_red "wiring: || true added to the interpret step is red" --contains 'must not contain /\|\|\s*true\b/' \
  -- add_drill "$INTERPRET_RUN" replace "        $INTERPRET_RUN || true"
# Audit J7: workflow-level defaults/env reach every step; a step writing GITHUB_ENV or
# GITHUB_PATH changes the steps after it; a flow-style mapping hides its keys (an `if:`,
# a continue-on-error) from the line checks above. Each is red with its own message.
top_drill() { # top_drill <where: before|after> <block>: the block added at the top level
  python3 - "$DRILL_YML" "$WS/drill-top.yml" "$1" "$2" <<'PY' || { echo "could not build the copy"; return 0; }
import sys
s = open(sys.argv[1], encoding="utf-8").read()
assert s.count("\njobs:\n") == 1
block = sys.argv[4].replace("\\n", "\n") + "\n"
s = s.replace("\njobs:\n", "\n" + block + "jobs:\n") if sys.argv[3] == "before" else s.rstrip("\n") + "\n" + block
open(sys.argv[2], "w", encoding="utf-8", newline="\n").write(s)
PY
  drill_wiring "$WS/drill-top.yml"
}
TOP_MSG="top level must not contain /$DRILL_TOP_RX/"
assert_red "wiring: workflow-level defaults: is red" --contains "$TOP_MSG" \
  -- top_drill before 'defaults:\n  run:\n    shell: bash {0}'
assert_red "wiring: workflow-level env: is red" --contains "$TOP_MSG" \
  -- top_drill before 'env:\n  VERDICT: ok'
assert_red "wiring: workflow-level env: after the jobs block is red" \
  --contains "$TOP_MSG" -- top_drill after 'env:\n  VERDICT: ok'
for gap in '' '\n'; do
  sed "s/^  GIT_HTTP_LOW_SPEED_TIME: 60\$/&$gap\n  VERDICT: ok/" "$DRILL_YML" >"$WS/drill-env.yml"
  assert_red "wiring: a third line in the env of the git stall limit is red (gap '$gap')" --contains "$TOP_MSG" \
    -- drill_wiring "$WS/drill-env.yml"
done
for key in '"\\x65nv"' '\&k env' '!!str env'; do
  sed "s/^env:\$/$key:/; s/^  GIT_HTTP_LOW_SPEED_TIME: 60\$/&\n  BASH_ENV: \/tmp\/x/" "$DRILL_YML" >"$WS/drill-env.yml"
  assert_red "wiring: the top-level env: spelled $key: is red" --contains "$TOP_MSG" \
    -- drill_wiring "$WS/drill-env.yml"
done
assert_red "wiring: a quoted workflow-level \"defaults\": is red" --contains "$TOP_MSG" \
  -- top_drill before '"defaults":\n  run:\n    shell: bash {0}'
assert_red "wiring: a spaced workflow-level env : after the jobs block is red" --contains "$TOP_MSG" \
  -- top_drill after 'env :\n  VERDICT: ok'
KEY_MSG="must not contain /^\\s+(-\\s+)?([\"'][\\w-]+[\"']\\s*|[\\w-]+\\s+):(\\s|\$)/"
assert_red "wiring: a quoted \"continue-on-error\": step key is red" --contains "$KEY_MSG" \
  -- add_drill "- name: Interpret the drill result" 0 '        "continue-on-error": true'
assert_red "wiring: a spaced if : step key is red" --contains "$KEY_MSG" \
  -- add_drill "- name: Interpret the drill result" 0 '        if : false'
assert_red "wiring: a step writing GITHUB_ENV is red" --contains 'must not contain /GITHUB_ENV|GITHUB_PATH/' \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          echo "VERDICT=ok" >> "$GITHUB_ENV"'
assert_red "wiring: a step writing GITHUB_PATH is red" --contains 'must not contain /GITHUB_ENV|GITHUB_PATH/' \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          echo "$RUNNER_TEMP" >> "$GITHUB_PATH"'
FLOW_MSG='must not contain /^\s*-\s*[{[]|:[ \t]*\{(?!\{)|:[ \t]*\[(?!\[)|:[ \t]*(#[^\n]*)?\n[ \t]*[{[]/'
assert_red "wiring: a flow-style step carrying if: and continue-on-error is red" --contains "$FLOW_MSG" \
  -- add_drill "$FINAL_STEP" -1 '      - { name: Skip, if: false, continue-on-error: true, run: "true" }'
assert_red "wiring: a flow-style mapping value is red" --contains "$FLOW_MSG" \
  -- add_drill "- name: Interpret the drill result" 0 '        with: { if: false }'
assert_red "wiring: a flow-style sequence value is red" --contains "$FLOW_MSG" \
  -- add_drill "timeout-minutes: 70" 0 '    needs: [ prep ]'
assert_red "wiring: a flow value on its own line is red" --contains "$FLOW_MSG" \
  -- add_drill "- name: Interpret the drill result" 0 $'        with:\n          { if: false }'
assert_red "wiring: a YAML complex key on a step is red" --contains 'must not contain /^\s*\?(\s|$)/' \
  -- add_drill "- name: Interpret the drill result" 0 $'        ? continue-on-error\n        : true'
assert_red "wiring: a YAML complex key at the top level is red" \
  --contains 'top level must not contain /^\s*\?(\s|$)/' -- top_drill before '? env\n:\n  VERDICT: ok'
assert_red "wiring: set +o errexit in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          set +o errexit'
assert_red "wiring: set -u 2>&1 +e in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          set -u 2>&1 +e'
assert_red "wiring: set -e &>/dev/null +e in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          set -e &>/dev/null +e'
assert_red "wiring: set -euo pipefail 2>&1 +e in place of the allowed line is red" --contains "$SET_MSG" \
  -- add_drill 'set -euo pipefail' replace '          set -euo pipefail 2>&1 +e'
assert_red "wiring: set -euo pipefail; set +e in place of the allowed line is red" --contains "$SET_MSG" \
  -- add_drill 'set -euo pipefail' replace '          set -euo pipefail; set +e'
assert_red "wiring: set>/dev/null +e in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          set>/dev/null +e'
assert_red "wiring: a quoted \"set\" +e in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          "set" +e'
assert_red "wiring: set -o errexit in a drill step is red (only the one allowed line)" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          set -o errexit'
assert_red "wiring: set +x in a drill step is red (only the one allowed line)" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          set +x'
assert_red "wiring: the rule is not anchored: set +e in a trailing comment in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          true # no set +e here'
assert_red "wiring: set-output in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          echo "::set-output name=x::y"'
assert_red "wiring: set on a line starting with # inside a quoted string in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 $'          eval \'true\n          #\'; set +e'
assert_red "wiring: a whole-line comment holding set in a drill step is red" --contains "$SET_MSG" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          # set +e'
assert_green "wiring: a whole-line comment without the word in a drill step stays green" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          # a note'
assert_green "wiring: reset, offset, settings and setup in a drill step stay green" \
  -- add_drill 'echo "schema_epoch=$schema_epoch"' 0 '          echo reset offset settings setup'
# The final step is matched whole by one rule keyed on its name: any change
# inside it is red with that rule's message. Pairs OLD NEW, `\n` = newline.
FINAL_RULE="step /name: Fail the run unless the drill verdict is ok/"
final_mut() {
  python3 - "$DRILL_YML" "$WS/final-mut.yml" "$@" <<'PY' || { echo "could not build the copy"; return 0; }
import sys
s = open(sys.argv[1], encoding="utf-8").read()
head, mark, tail = s.partition("      - name: Fail the run unless the drill verdict is ok\n")
assert mark, "final step not found"
pairs = [a.replace("\\n", "\n") for a in sys.argv[3:]]
for old, new in zip(pairs[::2], pairs[1::2]):
    assert tail.count(old) == 1, old
    tail = tail.replace(old, new, 1)
open(sys.argv[2], "w", encoding="utf-8", newline="\n").write(head + mark + tail)
PY
  drill_wiring "$WS/final-mut.yml"
}
assert_red "wiring: a bare exit in the final step is red" --contains "$FINAL_RULE" \
  -- final_mut "            exit 1\n" "            exit\n"
assert_red "wiring: exit 00 in the final step is red" --contains "$FINAL_RULE" \
  -- final_mut "            exit 1\n" "            exit 00\n"
assert_red 'wiring: exit $? in the final step is red' --contains "$FINAL_RULE" \
  -- final_mut "            exit 1\n" "            exit \$?\n"
assert_red "wiring: VERDICT=ok set before the final if is red" --contains "$FINAL_RULE" \
  -- final_mut '          if [' '          VERDICT=ok\n          if ['
assert_red "wiring: a heredoc that swallows the final step body is red" --contains "$FINAL_RULE" \
  -- final_mut "        run: |\n" "        run: |\n          : <<'EOF'\n" "          fi" "          fi\n          EOF"
assert_red "wiring: a step-level if: false on the final step is red" --contains "$FINAL_RULE" \
  -- final_mut "        if: always()\n" "        if: false\n"
assert_green "wiring: insert-line refuses an anchor that is not one line of the job" \
  --contains "not one" -- add_drill "exit 1" 0 "x"

# Every line of the drill job is guarded (deleting or changing it alone turns
# the wiring check red), except these. Each entry says why it may change freely.
cat >"$WS/drill-allow.txt" <<'ALLOW'
why: job display name only; the job id `drill` is what the guard anchors on
name: Restore drill
why: log text before an `exit 1` that stays pinned; the step fails either way
echo "::error::/api/health did not report a commit sha"
echo "::error::deployed commit is not in this repository's history"
why: a count printed to the log; no output, verdict or alert reads it
echo "declared tables: $(printf '%s' "$tables" | tr ',' '\n' | grep -c .)"
ALLOW
assert_green "every line of the drill job is guarded or allow-listed (deleted, then changed)" \
  -- python3 "$LIB_DIR/wiring-walk.py" "$DRILL_YML" drill "$WS/drill-allow.txt" -- "${DRILL_ARGS[@]}"
# The walk itself: one pin dropped from the guard, or one entry dropped from the
# allow-list, is red; an entry the guard already covers is red too.
DRILL_ARGS_LESS=()
for a in "${DRILL_ARGS[@]}"; do [ "$a" = "runs-on: ubuntu-latest" ] && unset "DRILL_ARGS_LESS[${#DRILL_ARGS_LESS[@]}-1]" || DRILL_ARGS_LESS+=("$a"); done
assert_red "walk: a guard missing one pin is red" --contains "runs-on: ubuntu-latest" \
  -- python3 "$LIB_DIR/wiring-walk.py" "$DRILL_YML" drill "$WS/drill-allow.txt" -- "${DRILL_ARGS_LESS[@]}"
grep -v '^name: Restore drill$' "$WS/drill-allow.txt" >"$WS/drill-allow-less.txt"
assert_red "walk: an allow-list missing one entry is red" --contains "name: Restore drill" \
  -- python3 "$LIB_DIR/wiring-walk.py" "$DRILL_YML" drill "$WS/drill-allow-less.txt" -- "${DRILL_ARGS[@]}"
{ cat "$WS/drill-allow.txt"; echo "why: test"; echo "id: prep"; } >"$WS/drill-allow-more.txt"
assert_red "walk: an allow-list entry the guard covers is red" --contains "guarded already" \
  -- python3 "$LIB_DIR/wiring-walk.py" "$DRILL_YML" drill "$WS/drill-allow-more.txt" -- "${DRILL_ARGS[@]}"

guard_test_summary "check-backup-restore"
