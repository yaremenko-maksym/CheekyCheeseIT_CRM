#!/usr/bin/env bash
# with-heartbeat.sh — run a long command without letting the stream watchdog see silence.
#
# Why: the harness cuts an agent after 600 s with nothing written to its stream,
# and a long quiet foreground command is the commonest way that happens
# (stream-watchdog.md, backlog #239). Wrapping the command prints a heartbeat
# line on stderr every HEARTBEAT_SECONDS while it runs, so waiting is never
# silent without depending on the agent remembering to print.
#
# Usage:
#   scripts/devops/with-heartbeat.sh <command> [args...]
#
# Env:
#   HEARTBEAT_SECONDS   interval between heartbeat lines on stderr (default 60;
#                       must be a positive integer)
#
# The wrapped command is executed from argv with "$@" — never through eval — so
# arguments, quoting and exit status pass through unchanged. The ticker is a
# background subshell killed by an EXIT trap; the script exits with the
# command's own status.
set -u

if [ "$#" -eq 0 ]; then
  echo "with-heartbeat.sh: usage: $0 <command> [args...]" >&2
  exit 2
fi

INTERVAL="${HEARTBEAT_SECONDS:-60}"
case "$INTERVAL" in
'' | 0 | *[!0-9]*)
  echo "with-heartbeat.sh: HEARTBEAT_SECONDS must be a positive integer, got '$INTERVAL'" >&2
  exit 2
  ;;
esac

HB_PID=""

cleanup() {
  if [ -n "$HB_PID" ]; then
    kill "$HB_PID" 2>/dev/null || true
    wait "$HB_PID" 2>/dev/null || true
    HB_PID=""
  fi
}

ticker() {
  local sleep_pid=""
  trap '[ -n "$sleep_pid" ] && kill "$sleep_pid" 2>/dev/null; exit 0' TERM INT
  while :; do
    sleep "$INTERVAL" &
    sleep_pid=$!
    wait "$sleep_pid" 2>/dev/null || true
    sleep_pid=""
    # The script was SIGKILLed (no EXIT trap ran): stop instead of ticking forever as an orphan.
    kill -0 "$$" 2>/dev/null || exit 0
    printf 'with-heartbeat: still running (%ss interval): %s\n' "$INTERVAL" "$*" >&2
  done
}

ticker "$@" &
HB_PID=$!
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"$@"
status=$?
exit "$status"
