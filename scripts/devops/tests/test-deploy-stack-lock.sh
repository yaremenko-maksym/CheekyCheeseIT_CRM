#!/usr/bin/env bash
# Guard test for the deploy lock (backlog 580): two copies of deploy-stack-on-vps.sh on one server
# never mix their steps. Runs the real head of the script, up to its first write, against a
# temporary directory in place of /opt/crm.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
mkdir -p "$WS/opt"

# macOS has no flock(1). Perl takes the same kernel lock on the same descriptor.
if ! command -v flock >/dev/null; then
  guard_test_shim "$WS" flock '#!/usr/bin/env perl
use Fcntl ":flock";
my (undef, $wait, $fd) = @ARGV;
open(my $h, ">&=", $fd) or die "fd $fd: $!";
for (0 .. $wait * 10) { exit 0 if flock($h, LOCK_EX | LOCK_NB); select(undef, undef, undef, 0.1); }
exit 1;'
fi

FIRST_WRITE=': > /opt/crm/.last-ddl-summary.txt'
build() { # <wait seconds> <file>
  sed -n '/^set -euo pipefail$/,$p' "$GUARD_DIR/deploy-stack-on-vps.sh" |
    awk -v stop="$FIRST_WRITE" '{ print } $0 == stop { found = 1; exit } END { exit !found }' |
    sed -e "s#/opt/crm#$WS/opt#g" -e "s/flock -w 600 /flock -w $1 /" >"$2"
  cat >>"$2" <<'STEPS'
echo "$1 first DDL" >>steps.log
sleep "$2"
echo "$1 second DDL" >>steps.log
STEPS
}
build 30 "$WS/waits.sh"
build 1 "$WS/gives-up.sh"
assert_green "the first write of the deploy script was found" \
  -- grep -qF "$WS/opt/.last-ddl-summary.txt" "$WS/waits.sh"

run() { PATH="$WS/bin:$PATH" bash "$@"; }
# Starts deploy A and returns when it is inside its steps.
start_a() { # <seconds between its two steps>
  rm -f "$WS/opt/steps.log"
  run "$WS/waits.sh" A "$1" >"$WS/a.log" 2>&1 &
  A_PID=$!
  for _ in $(seq 1 100); do
    [ -s "$WS/opt/steps.log" ] && return 0
    sleep 0.1
  done
  echo "FAIL  deploy A never started"
  cat "$WS/a.log"
  exit 1
}
steps() { paste -sd, "$WS/opt/steps.log"; }

start_a 2
run "$WS/waits.sh" B 0 >"$WS/b.log" 2>&1
wait "$A_PID"
assert_green "the second deploy waits: the steps of the two never mix" \
  -- test "$(steps)" = "A first DDL,A second DDL,B first DDL,B second DDL"

start_a 4
assert_red "a deploy that cannot get the lock says so and exits" \
  --contains "another deploy is still running on this server" \
  -- run "$WS/gives-up.sh" B 0
wait "$A_PID"
assert_green "the refused deploy did no step" -- test "$(steps)" = "A first DDL,A second DDL"

assert_green "the next deploy gets the lock at once" -- run "$WS/gives-up.sh" C 0

# The running script reads files that the next run replaces (.env.production, compose and DDL files,
# the script itself), so deploy.yml waits for the same lock before it touches the server.
DEPLOY_YML="$GUARD_DIR/../../.github/workflows/deploy.yml"
WAIT_STEP='      - name: Wait for a deploy script left on the server'
wait_step() { # <wait seconds> <file>: the real script of that step
  awk -v name="$WAIT_STEP" '
    $0 == name { step = 1; next }
    step && /^      - / { exit }
    on { print substr($0, 13) }
    step && /^          script: / { on = 1 }' "$DEPLOY_YML" |
    sed -e "s#/opt/crm#$WS/opt#g" -e "s/flock -w 600 /flock -w $1 /" >"$2"
}
wait_step 30 "$WS/env-waits.sh"
wait_step 1 "$WS/env-gives-up.sh"

start_a 4
assert_red "a run that cannot get the lock says so and exits" \
  --contains "an earlier deploy script is still running on this server" \
  -- run "$WS/env-gives-up.sh"
run "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after the running script ended" \
  -- test "$(steps)" = "A first DDL,A second DDL"
wait "$A_PID"
# A cancelled run can leave this step waiting on the server, so a late end of it must change nothing.
rm -rf "$WS/opt"
run "$WS/env-waits.sh"
assert_green "the waiting step writes nothing but the lock file" \
  -- test "$(ls -A "$WS/opt")" = .deploy.lock

# Nothing reaches the server before that step: it is the first SSH or SCP step of the file, and
# every other job with such a step comes after its job.
assert_green "the wait is the first server step of deploy.yml" \
  -- test "$(awk '/^      - name: /{ name = $0 } /uses: appleboy/{ print name; exit }' "$DEPLOY_YML")" = "$WAIT_STEP"
unordered="$(awk '
  /^  [a-z-]+:$/ { job = $1 }
  /^    needs: / { needs[job] = $0 }
  /uses: appleboy/ && job != "write-env:" && needs[job] !~ /write-env/ { print job }' "$DEPLOY_YML")"
assert_green "every other job that writes to the server waits for write-env" -- test -z "$unordered"

# The other half: a merge does not cancel a deploy that is running.
assert_green "deploy.yml queues the next run instead of cancelling the running one" \
  -- grep -qE '^  cancel-in-progress: false$' "$DEPLOY_YML"

# A run by hand changes the server only from main. deploy.yml gates its first job, and a job whose
# `needs` was skipped is skipped too, so every other job must need it.
main_only() { # <workflow> <job>: rc 0 when the job has the main condition
  awk -v job="  $2:" '
    $0 == job { on = 1; next }
    /^  [a-z-]+:$/ { on = 0 }
    on && $0 == "    if: github.ref == \047refs/heads/main\047" { found = 1 }
    END { if (!found) print "FAIL: the job is not limited to main"; exit !found }' "$1"
}
SHIFT_YML="$GUARD_DIR/../../.github/workflows/salary-month-shift.yml"
assert_green "deploy.yml: the build job runs only from main" -- main_only "$DEPLOY_YML" build
assert_green "salary-month-shift.yml: the job runs only from main" -- main_only "$SHIFT_YML" shift-salary-months
grep -v "refs/heads/main" "$SHIFT_YML" >"$WS/shift-any-ref.yml"
assert_red "a workflow without the condition is caught" --contains "not limited to main" \
  -- main_only "$WS/shift-any-ref.yml" shift-salary-months
ungated="$(awk '
  /^jobs:$/ { jobs = 1; next }
  jobs && /^  [a-z-]+:$/ { job = $1; if (job != "build:") seen[job] = 1 }
  /^    needs: / && /[ \[]build[],]?/ { delete seen[job] }
  END { for (j in seen) print j }' "$DEPLOY_YML")"
assert_green "every other job of deploy.yml needs build" -- test -z "$ungated"
assert_green "a skipped run never replaces a deploy that waits" -- grep -qxF \
  "  group: deploy-production\${{ github.ref != 'refs/heads/main' && '-skipped' || '' }}" "$DEPLOY_YML"

guard_test_summary "deploy-stack-lock"
