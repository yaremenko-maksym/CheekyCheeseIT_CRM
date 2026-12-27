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
# the script itself), so deploy.yml takes the same lock before the first of them. Runs the real lines
# of the write-env step, from the lock to its first write.
DEPLOY_YML="$GUARD_DIR/../../.github/workflows/deploy.yml"
env_step() { # <wait seconds> <file>
  {
    echo 'set -euo pipefail'
    sed -n '/^  write-env:$/,/^  copy-compose:$/p' "$DEPLOY_YML" |
      sed -n '/^ *exec 9>/,/touch .*env\.production/p' |
      sed -e "s#/opt/crm#$WS/opt#g" -e "s/flock -w 600 /flock -w $1 /"
    echo "echo 'B env file' >>$WS/opt/steps.log"
  } >"$2"
}
env_step 30 "$WS/env-waits.sh"
env_step 1 "$WS/env-gives-up.sh"
assert_green "the lock comes before the first write of deploy.yml" \
  -- grep -qF "touch $WS/opt/.env.production" "$WS/env-waits.sh"

start_a 4
assert_red "a run that cannot get the lock says so and exits" \
  --contains "an earlier deploy script is still running on this server" \
  -- run "$WS/env-gives-up.sh"
assert_red "the refused run wrote no file" -- test -e "$WS/opt/.env.production"
run "$WS/env-waits.sh" >"$WS/b.log" 2>&1
wait "$A_PID"
assert_green "the next run writes its files only after the running script ends" \
  -- test "$(steps)" = "A first DDL,A second DDL,B env file"
assert_green "compose and DDL files are copied after that wait" \
  -- grep -qxF '    needs: [build, write-env]' "$DEPLOY_YML"

# The other half: a merge does not cancel a deploy that is running.
assert_green "deploy.yml queues the next run instead of cancelling the running one" \
  -- grep -qE '^  cancel-in-progress: false$' "$DEPLOY_YML"

guard_test_summary "deploy-stack-lock"
