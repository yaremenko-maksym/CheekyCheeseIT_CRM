#!/usr/bin/env bash
# Guard test for the disk step of deploy-stack-on-vps.sh: old images go before the pull, and a
# deploy without room for the new ones stops before it changes anything. Runs the real step.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
SCRIPT="$GUARD_DIR/deploy-stack-on-vps.sh"

{
  echo 'set -euo pipefail'
  sed -n '/^MIN_FREE_MB=/,/^fi$/p' "$SCRIPT"
  echo 'echo PULLED'
} >"$WS/step.sh"

guard_test_shim "$WS" docker '#!/usr/bin/env bash
echo "docker $*" | tee -a "$DOCKER_LOG"
exit "${PRUNE_STATUS:-0}"'
guard_test_shim "$WS" df '#!/usr/bin/env bash
[ -n "${FREE:-}" ] || exit 1
grep -q "until=1h" "$DOCKER_LOG" && FREE="${FREE_AFTER_1H:-$FREE}"
echo "Filesystem 1048576-blocks Used Available Capacity Mounted on"
echo "/dev/sda1 76588 1 $FREE 1% /"'

run() {
  : >"$WS/docker.log"
  env PATH="$WS/bin:$PATH" DOCKER_LOG="$WS/docker.log" "$@" bash "$WS/step.sh"
}

assert_green "enough room: old images are removed and the deploy goes on" \
  --contains "docker image prune -af --filter until=48h" -- run FREE=5120
assert_green "enough room: the images of the last two days stay" \
  -- test "$(grep -c . "$WS/docker.log")" -eq 1
assert_green "still too little room: all but the last hour go, then the deploy goes on" \
  --contains "PULLED" -- run FREE=5119 FREE_AFTER_1H=5120
assert_red "too little room stops the deploy" \
  --contains "needs 5120 MB free on the server, found: 5119" -- run FREE=5119
assert_red "an unreadable disk stops the deploy" \
  --contains "found: unknown" -- run FREE=
assert_green "an unreadable disk: the images of the last two days stay" \
  -- test "$(grep -c . "$WS/docker.log")" -eq 1
assert_green "a failed prune is reported" \
  --contains "This image prune failed" -- run FREE=9000 PRUNE_STATUS=1
assert_green "a failed prune does not stop a deploy that has room" \
  --contains "PULLED" -- run FREE=9000 PRUNE_STATUS=1

line_of() { grep -nm1 "$1" "$SCRIPT" | cut -d: -f1; }
assert_green "the step runs after the server lock is taken" \
  -- test "$(line_of 'flock -w')" -lt "$(line_of '^MIN_FREE_MB=')"
assert_green "the step runs before the images are pulled" \
  -- test "$(line_of '^MIN_FREE_MB=')" -lt "$(line_of '^  pull api nginx$')"

guard_test_summary "deploy-disk-space"
