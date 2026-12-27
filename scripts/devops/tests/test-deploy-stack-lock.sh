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
# the script itself), so every job of deploy.yml that writes to the server starts with a step that
# waits for that script. The test copies live in "$WS", so the step cannot see a script of another test.
DEPLOY_YML="$GUARD_DIR/../../.github/workflows/deploy.yml"
WAIT_STEP='      - name: Wait for a deploy script left on the server'
SCRIPT_PATTERN='bash .*deploy-stack-on-vps[.]sh'
wait_steps() { # the whole step, once per job
  awk -v name="$WAIT_STEP" '
    /^      - / || /^      #/ || /^  [^ ]/ { on = 0 }
    $0 == name { on = 1 }
    on && NF { print }' "$DEPLOY_YML"
}
wait_step() { # <tries> <file>: the real script of that step
  wait_steps | awk '/^      - / { if (n++) exit } on { print substr($0, 13) } /^          script: / { on = 1 }' |
    sed -e "s#/opt/crm#$WS/opt#g" -e "s/seq 1 120/seq 1 $1/" -e "s/sleep 5/sleep 0.2/" \
      -e "s#bash [.][*]deploy#bash .*$WS/.*deploy#" >"$2"
}
wait_step 150 "$WS/env-waits.sh"
wait_step 5 "$WS/env-gives-up.sh"
# sshd starts the step as one command string, so its text is in the process list too.
run_step() { PATH="$WS/bin:$PATH" bash -c "$(cat "$1")"; }

assert_green "the step looks for the process of the deploy script" \
  -- grep -qF "pgrep -f 'bash .*$WS/.*deploy-stack-on-vps[.]sh'" "$WS/env-waits.sh"
assert_green "the command line that deploy.yml starts is one the step finds" \
  -- grep -qE "^          script: $SCRIPT_PATTERN\$" "$DEPLOY_YML"
assert_green "the step does not find itself" -- test "$(wait_steps | grep -cE "$SCRIPT_PATTERN")" = 0

start_a 4
assert_red "a run that finds the lock held says so and exits" \
  --contains "an earlier deploy script is still running on this server" \
  -- run_step "$WS/env-gives-up.sh"
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after the running script ended" \
  -- test "$(steps)" = "A first DDL,A second DDL"
wait "$A_PID"

# A connection lost in the first lines leaves a script that has not taken the lock yet.
mkdir "$WS/early"
sed "s#^exec 9>#sleep 3; exec 9>#" "$WS/waits.sh" >"$WS/early/deploy-stack-on-vps.sh"
rm -f "$WS/opt/steps.log"
run "$WS/early/deploy-stack-on-vps.sh" E 0 >"$WS/e.log" 2>&1 &
E_PID=$!
sleep 0.5
assert_red "a script that has not reached the lock is seen" \
  --contains "an earlier deploy script is still running on this server" \
  -- run_step "$WS/env-gives-up.sh"
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after that script ended" \
  -- test "$(steps)" = "E first DDL,E second DDL"
wait "$E_PID"

# Two scripts are left: one works, one waits for its lock. The step must not slip in between.
mkdir "$WS/queued"
cp "$WS/waits.sh" "$WS/queued/deploy-stack-on-vps.sh"
start_a 2
run "$WS/queued/deploy-stack-on-vps.sh" Q 1 >"$WS/q.log" 2>&1 &
Q_PID=$!
run_step "$WS/env-waits.sh" >"$WS/b.log" 2>&1
assert_green "the next run goes on only after the script that waited ended" \
  -- test "$(steps)" = "A first DDL,A second DDL,Q first DDL,Q second DDL"
wait "$A_PID" "$Q_PID"

mkdir "$WS/no-pgrep"
for tool in mkdir seq sleep; do ln -s "$(command -v "$tool")" "$WS/no-pgrep/$tool"; done
assert_red "a server without pgrep stops the run instead of passing" --contains "pgrep is not installed" \
  -- env PATH="$WS/no-pgrep" "$BASH" "$WS/env-gives-up.sh"

# A cancelled run can leave this step waiting on the server, so a late end of it must change nothing.
rm -rf "$WS/opt"
run_step "$WS/env-waits.sh"
assert_green "the waiting step writes nothing but the lock file" \
  -- test "$(ls -A "$WS/opt")" = .deploy.lock

# "Re-run failed jobs" starts in the middle of the file, so each job needs a wait of its own.
unguarded="$(awk -v name="$WAIT_STEP" '
  /^  [a-z-]+:$/ { job = $1; seen = 0 }
  /^      - name: / { step = $0 }
  /uses: appleboy/ && !seen++ { jobs++; if (step != name) print job }
  END { if (jobs < 3) print "only " jobs + 0 " jobs with a server step were found" }' "$DEPLOY_YML")"
assert_green "in every job the wait is the first server step" -- test -z "$unguarded"
# Split at the name line, all copies must be one text.
assert_green "the wait is the same in all jobs" -- test 1 = "$(wait_steps |
  awk -v name="$WAIT_STEP" '$0 == name { n++; next } { text[n] = text[n] "\n" $0 }
    END { for (i in text) if (!(text[i] in seen)) { seen[text[i]] = 1; kinds++ } print kinds }')"

# The other half: a merge does not cancel a deploy that is running.
assert_green "deploy.yml queues the next run instead of cancelling the running one" \
  -- grep -qE '^  cancel-in-progress: false$' "$DEPLOY_YML"

guard_test_summary "deploy-stack-lock"
