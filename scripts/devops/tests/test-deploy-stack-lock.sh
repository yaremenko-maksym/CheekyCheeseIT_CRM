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
my $fd = pop; # flock -w <seconds> <fd> | flock -n <fd>
my $wait = $ARGV[0] eq "-w" ? $ARGV[1] : 0;
open(my $h, ">&=", $fd) or die "fd $fd: $!";
for (0 .. $wait * 10) { exit 0 if flock($h, LOCK_EX | LOCK_NB); select(undef, undef, undef, 0.1); }
exit 1;'
fi

FIRST_WRITE='echo "run ${DEPLOY_RUN:-unknown}" > /opt/crm/.last-ddl-summary.txt'
# A held script goes on by itself after 30 seconds: without the lock a check would wait for it forever.
HELD='for _ in $(seq 300); do [ -e hold ] || break; sleep 0.1; done'
build() { # <wait seconds> <file>
  sed -n '/^set -euo pipefail$/,$p' "$GUARD_DIR/deploy-stack-on-vps.sh" |
    awk -v stop="$FIRST_WRITE" '{ print } $0 == stop { found = 1; exit } END { exit !found }' |
    sed -e "s#/opt/crm#$WS/opt#g" -e "s/flock -w 600 /flock -w $1 /" >"$2"
  cat >>"$2" <<STEPS
echo "\$1 first DDL" >>steps.log
$HELD
sleep "\$2"
echo "\$1 second DDL" >>steps.log
STEPS
}
build 30 "$WS/waits.sh"
build 1 "$WS/gives-up.sh"
assert_green "the first write of the deploy script was found" \
  -- grep -qF "$WS/opt/.last-ddl-summary.txt" "$WS/waits.sh"

run() { PATH="$WS/bin:$PATH" bash "$@"; }
# A script that must still run when a check ends is held by this file, not by a number of seconds.
hold() { touch "$WS/opt/hold"; }
release() { rm "$WS/opt/hold"; }
wait_until() { # <command...>
  for _ in $(seq 1 600); do
    "$@" && return 0
    sleep 0.1
  done
  echo "FAIL  never came true: $*" >&2
  cat "$WS"/*.log >&2
  exit 1
}
# Starts deploy A and returns when it is inside its steps.
start_a() { # <seconds between its two steps>
  rm -f "$WS/opt/steps.log"
  run "$WS/waits.sh" A "$1" >"$WS/a.log" 2>&1 &
  A_PID=$!
  wait_until test -s "$WS/opt/steps.log"
}
steps() { paste -sd, "$WS/opt/steps.log"; }

start_a 2
run "$WS/waits.sh" B 0 >"$WS/b.log" 2>&1
wait "$A_PID"
assert_green "the second deploy waits: the steps of the two never mix" \
  -- test "$(steps)" = "A first DDL,A second DDL,B first DDL,B second DDL"

hold
start_a 0
assert_red "a deploy that cannot get the lock says so and exits" \
  --contains "another deploy or a salary month shift is still running on this server" \
  -- run "$WS/gives-up.sh" B 0
release
wait "$A_PID"
assert_green "the refused deploy did no step" -- test "$(steps)" = "A first DDL,A second DDL"

assert_green "the next deploy gets the lock at once" -- run "$WS/gives-up.sh" C 0

# The running script reads files that the next run replaces (.env.production, compose and DDL files,
# the script itself), so every job of deploy.yml that writes to the server starts with a step that
# waits for that script. The test copies live in "$WS", so the step cannot see a script of another test.
# "Re-run failed jobs" starts in the middle of the file, so each job needs a wait of its own.
WORKFLOWS="$GUARD_DIR/../../.github/workflows"
DEPLOY_YML="$WORKFLOWS/deploy.yml"
SCRIPT_PATTERN='bash .*deploy-stack-on-vps[.]sh'
READ_WORKFLOWS="$(cat <<'PY'
import re, sys, yaml

workflows, out = sys.argv[1:]
jobs = yaml.safe_load(open(f"{workflows}/deploy.yml"))["jobs"]
NAME = "Wait for a deploy script left on the server"


def on_server(step):
    return "appleboy/" in step.get("uses", "") or re.search(r"\b(ssh|scp|sftp|rsync)\b", step.get("run", ""))


waits, all_server = [], []
for name, job in jobs.items():
    server = [step for step in job.get("steps", []) if on_server(step)]
    if not server:
        continue
    all_server += server
    waits.append(server[0])
    if server[0].get("name") != NAME:
        print(f"{name}: its first server step is not the wait")
    if job.get("continue-on-error"):
        print(f"{name}: a failed wait does not stop the next job")
if len(waits) < 3:
    print(f"only {len(waits)} jobs with a server step were found")
wait = waits[0]
if any(other != wait for other in waits):
    print("the wait is not the same in all jobs")
if set(wait) != {"name", "uses", "with"}:
    print(f"the wait step has more than name, uses and with: {sorted(wait)}")
script = wait["with"]["script"]
tries, pause = (int(re.search(word + r" (\d+)", script)[1]) for word in ("seq 1", "sleep"))
if int(re.fullmatch(r"(\d+)m", wait["with"].get("command_timeout", "10m"))[1]) * 60 <= tries * pause:
    print("command_timeout ends the wait before its own message")
if "deploy-stack-on-vps.sh" in script:
    print("the text of the wait names the script, so the wait finds itself")

fetch = next(step for step in all_server if step.get("id") == "dspp_ddl_summary")
deploy = next(step for step in all_server if step["with"].get("script", "").endswith("deploy-stack-on-vps.sh"))
RUN = "${{ github.run_id }}-${{ github.run_attempt }}"
if deploy["env"].get("DEPLOY_RUN") != RUN or "DEPLOY_RUN" not in deploy["with"]["envs"].split(","):
    print("the deploy script does not get the number of its run")
shift = yaml.safe_load(open(f"{workflows}/salary-month-shift.yml"))["jobs"]["shift-salary-months"]["steps"][0]
for name, text in (
    ("wait", script),
    ("fetch", fetch["with"]["script"].replace(RUN, "7-1")),
    ("shift", shift["with"]["script"]),
):
    open(f"{out}/{name}.txt", "w").write(text)
PY
)"
assert_green "each job of deploy.yml starts its server steps with the same wait, and that wait can stop it" \
  --not-contains " " -- python3 -c "$READ_WORKFLOWS" "$WORKFLOWS" "$WS"

wait_step() { # <tries> <file>
  sed -e "s#/opt/crm#$WS/opt#g" -e "s/seq 1 120/seq 1 $1/" -e "s/sleep 5/sleep 0.2/" \
    -e "s#bash [.][*]deploy#bash .*$WS/.*deploy#" "$WS/wait.txt" >"$2"
}
wait_step 150 "$WS/env-waits.sh"
wait_step 5 "$WS/env-gives-up.sh"
# sshd starts the step as one command string, so its text is in the process list too.
run_step() { PATH="$WS/bin:$PATH" bash -c "$(cat "$1")"; }

assert_green "the step looks for the process of the deploy script" \
  -- grep -qF "pgrep -f 'bash .*$WS/.*deploy-stack-on-vps[.]sh'" "$WS/env-waits.sh"
assert_green "the command line that deploy.yml starts is one the step finds" \
  -- grep -qE "^          script: $SCRIPT_PATTERN\$" "$DEPLOY_YML"
assert_green "the step goes on at once when no script is left" -- run_step "$WS/env-gives-up.sh"

hold
start_a 2
assert_red "a run that finds the lock held says so and exits" \
  --contains "an earlier deploy script or a salary month shift is still running on this server" \
  -- run_step "$WS/env-gives-up.sh"
release
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after the running script ended" \
  -- test "$(steps)" = "A first DDL,A second DDL"
wait "$A_PID"

# A connection lost in the first lines leaves a script that has not taken the lock yet.
mkdir "$WS/early"
sed "s#^exec 9>#touch early; $HELD; sleep 1; exec 9>#" "$WS/waits.sh" >"$WS/early/deploy-stack-on-vps.sh"
rm -f "$WS/opt/steps.log"
hold
run "$WS/early/deploy-stack-on-vps.sh" E 0 >"$WS/e.log" 2>&1 &
E_PID=$!
wait_until test -e "$WS/opt/early"
assert_red "a script that has not reached the lock is seen" \
  --contains "an earlier deploy script or a salary month shift is still running on this server" \
  -- run_step "$WS/env-gives-up.sh"
release
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after that script ended" \
  -- test "$(steps)" = "E first DDL,E second DDL"
wait "$E_PID"

# Two scripts are left: one works, one waits for its lock. The step must not slip in between.
mkdir "$WS/queued"
cp "$WS/waits.sh" "$WS/queued/deploy-stack-on-vps.sh"
hold
start_a 2
run "$WS/queued/deploy-stack-on-vps.sh" Q 1 >"$WS/q.log" 2>&1 &
Q_PID=$!
wait_until pgrep -f "bash $WS/queued/deploy" >/dev/null
release
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after the script that waited ended" \
  -- test "$(steps)" = "A first DDL,A second DDL,Q first DDL,Q second DDL"
wait "$A_PID" "$Q_PID"

mkdir "$WS/no-pgrep"
for tool in mkdir seq sleep; do ln -s "$(command -v "$tool")" "$WS/no-pgrep/$tool"; done
assert_red "a server without pgrep stops the run instead of passing" --contains "pgrep is not installed" \
  -- env PATH="$WS/no-pgrep" "$BASH" "$WS/env-gives-up.sh"

mkdir "$WS/bad-pgrep"
printf '#!/bin/sh\nexit 3\n' >"$WS/bad-pgrep/pgrep"
chmod +x "$WS/bad-pgrep/pgrep"
assert_red "a pgrep that fails is not read as: no script runs" --contains "its last exit code: 3" \
  -- env PATH="$WS/bad-pgrep:$WS/bin:$PATH" bash "$WS/env-gives-up.sh"

# After a refused wait or lock the summary file still holds the numbers of the script that runs.
sed "s#/opt/crm#$WS/opt#g" "$WS/fetch.txt" >"$WS/fetch.sh"
DEPLOY_RUN=6-1 run "$WS/waits.sh" O 0
echo "rows 42" >>"$WS/opt/.last-ddl-summary.txt"
assert_green "the numbers of another run are not shown as this run's" \
  --contains "no output captured" --not-contains "rows 42" -- bash "$WS/fetch.sh"
DEPLOY_RUN=7-1 run "$WS/waits.sh" M 0
echo "rows 43" >>"$WS/opt/.last-ddl-summary.txt"
assert_green "the numbers of this run are shown" \
  --contains "rows 43" --not-contains "no output captured" -- bash "$WS/fetch.sh"

# salary-month-shift.yml writes to the same database. Its script up to the first query:
export INPUT_MODE=dry-run
printf 'POSTGRES_USER=crm\nPOSTGRES_DB=crm\n' >"$WS/opt/.env.production"
sed -e '/docker/,$d' -e "s#/opt/crm#$WS/opt#g" -e "s/flock -w 300 /flock -w 1 /" "$WS/shift.txt" >"$WS/shift.sh"
echo 'echo "shift first query" >>steps.log; '"$HELD"'; sleep "$1"; echo "shift last query" >>steps.log' >>"$WS/shift.sh"
hold
start_a 0
assert_red "the salary shift does not start while a deploy runs" \
  --contains "a deploy is still running on this server" -- run "$WS/shift.sh" 0
release
wait "$A_PID"
assert_green "the refused shift ran no query" -- test "$(steps)" = "A first DDL,A second DDL"
rm "$WS/opt/steps.log"
hold
run "$WS/shift.sh" 1 >"$WS/s.log" 2>&1 &
S_PID=$!
wait_until test -s "$WS/opt/steps.log"
assert_red "a deploy does not start while the salary shift runs" \
  --contains "a salary month shift is still running on this server" -- run "$WS/gives-up.sh" B 0
release
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the wait of deploy.yml goes on only after the shift ended" \
  -- test "$(steps)" = "shift first query,shift last query"
wait "$S_PID"

# A cancelled run can leave this step waiting on the server, so a late end of it must change nothing.
rm -rf "$WS/opt"
run_step "$WS/env-waits.sh"
assert_green "the waiting step writes nothing but the lock file" \
  -- test "$(ls -A "$WS/opt")" = .deploy.lock

# The other half: a merge does not cancel a deploy that is running.
assert_green "deploy.yml queues the next run instead of cancelling the running one" \
  -- grep -qE '^  cancel-in-progress: false$' "$DEPLOY_YML"

# A run by hand changes something only from main. deploy.yml gates its first job, and a job whose
# `needs` was skipped is skipped too, so every other job must need it.
main_only() { # <workflow> <job>: rc 0 when the job has the main condition
  awk -v job="  $2:" '
    $0 == job { on = 1; next }
    /^  [a-z-]+:$/ { on = 0 }
    on && $0 == "    if: github.ref == \047refs/heads/main\047" { found = 1 }
    END { if (!found) print "FAIL: the job is not limited to main"; exit !found }' "$1"
}
SHIFT_YML="$GUARD_DIR/../../.github/workflows/salary-month-shift.yml"
LABELS_YML="$GUARD_DIR/../../.github/workflows/labels-sync.yml"
assert_green "deploy.yml: the build job runs only from main" -- main_only "$DEPLOY_YML" build
assert_green "salary-month-shift.yml: the job runs only from main" -- main_only "$SHIFT_YML" shift-salary-months
assert_green "labels-sync.yml: the job runs only from main" -- main_only "$LABELS_YML" sync
grep -v "refs/heads/main" "$SHIFT_YML" >"$WS/shift-any-ref.yml"
assert_red "a workflow without the condition is caught" --contains "not limited to main" \
  -- main_only "$WS/shift-any-ref.yml" shift-salary-months
ungated="$(awk '
  /^jobs:$/ { jobs = 1; next }
  jobs && /^  [a-z-]+:$/ { job = $1; if (job != "build:" && job != "only-from-main:") seen[job] = 1 }
  /^    needs: / && /[ \[]build[],]?/ { delete seen[job] }
  END { for (j in seen) print j }' "$DEPLOY_YML")"
assert_green "every other job of deploy.yml needs build" -- test -z "$ungated"
assert_green "a refused run never replaces a deploy that waits" -- grep -qxF \
  "  group: deploy-production\${{ github.ref != 'refs/heads/main' && '-refused' || '' }}" "$DEPLOY_YML"
assert_green "a refused run or a dry run never replaces a label sync that waits" -- grep -qxF \
  "  group: labels-sync\${{ github.ref != 'refs/heads/main' && '-refused' || inputs.dry-run && '-dry-run' || '' }}" "$LABELS_YML"

# With only skipped jobs a run from another branch looks as if it did the work, so it must fail with
# one error that names the right command. The condition is the exact opposite of the one above.
refusal() { # <workflow>: checks the refusal job and runs its script
  awk '
    $0 == "  only-from-main:" { on = 1; next }
    /^  [a-z-]+:$/ { on = 0 }
    on && $0 == "    if: github.ref != \047refs/heads/main\047" { found = 1 }
    on && $0 == "    permissions: {}" { none = 1 }
    on && !/^ *#/ && /secrets\.|needs:/ { bad = 1 }
    run && /^          / { body = body substr($0, 11) "\n" }
    on && $0 == "      - run: |" { run = 1 }
    !on { run = 0 }
    END { printf "%s", (found && none && !bad) ? body : "echo no refusal job\n" }' "$1" >"$WS/refusal.sh"
  bash "$WS/refusal.sh" >"$WS/refusal.log" 2>&1
  echo "rc=$? errors=$(grep -c '^::error::' "$WS/refusal.log")"
  cat "$WS/refusal.log"
}
for wf in deploy salary-month-shift labels-sync; do
  assert_green "$wf.yml: a start from another branch fails with one error that names main" \
    --contains "rc=1 errors=1" --contains "gh workflow run $wf.yml --ref main" --not-contains "no refusal job" \
    -- refusal "$GUARD_DIR/../../.github/workflows/$wf.yml"
done
sed 's/!= .refs/== '"'"'refs/' "$DEPLOY_YML" >"$WS/never-refuses.yml"
assert_green "a refusal job that never runs is caught" --contains "no refusal job" -- refusal "$WS/never-refuses.yml"

guard_test_summary "deploy-stack-lock"
