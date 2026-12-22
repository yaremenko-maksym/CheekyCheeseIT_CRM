#!/usr/bin/env bash
# test-origin-gate-runtime-trust.sh — the nginx entrypoint script that trusts the
# container's own default-route gateway must say "trusting" only when there IS a gateway.
# The rollout runbook tells the operator to read that line before ORIGIN_GATE_MODE=enforce.
#
# The real script runs, with its two absolute paths pointed at a fixture; the case after the
# substitution check proves that the paths were really replaced.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SCRIPT="$REPO_ROOT/nginx/docker-entrypoint.d/25-origin-gate-runtime-trust.sh"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

echo "== test-origin-gate-runtime-trust.sh =="
echo

sed -e "s|^OUT_FILE=.*|OUT_FILE=$WS/trusted.conf|" -e "s|^ROUTE_FILE=.*|ROUTE_FILE=$WS/route|" \
  "$SCRIPT" >"$WS/script.sh"
if [ "$(grep -c "^OUT_FILE=$WS/\|^ROUTE_FILE=$WS/" "$WS/script.sh")" != "2" ]; then
  echo "FATAL: OUT_FILE / ROUTE_FILE were not found in $SCRIPT; update this test"
  exit 1
fi

# $1 = the gateway field of the default route ("" = no default route). Prints the log and the
# written file, returns the script's exit code.
run_trust() {
  local rc
  {
    printf 'Iface\tDestination\tGateway\tFlags\n'
    printf 'eth0\t000011AC\t00000000\t0001\n'
    [ -z "$1" ] || printf 'eth0\t00000000\t%s\t0003\n' "$1"
  } >"$WS/route"
  rm -f "$WS/trusted.conf"
  sh "$WS/script.sh"
  rc=$?
  echo "--- file ---"
  cat "$WS/trusted.conf"
  return "$rc"
}

assert_green "a real gateway -> trusted, in the log and in the file" \
  --contains "trusting default-route gateway 172.17.0.1" \
  --contains "172.17.0.1 1;" \
  -- run_trust 010011AC

assert_green "an on-link default route -> no 'trusting' line, an empty list, exit 0" \
  --contains "on-link" \
  --contains "No default-route gateway discovered" \
  --not-contains "trusting" \
  --not-contains "0.0.0.0 1;" \
  -- run_trust 00000000

assert_green "no default route -> an empty list, exit 0" \
  --contains "no usable default-route gateway" \
  --not-contains "trusting" \
  -- run_trust ""

assert_green "a gateway field that is not hex -> an empty list, exit 0" \
  --contains "not hex" \
  --not-contains "trusting" \
  -- run_trust 0100ZZAC

guard_test_summary "test-origin-gate-runtime-trust.sh"
