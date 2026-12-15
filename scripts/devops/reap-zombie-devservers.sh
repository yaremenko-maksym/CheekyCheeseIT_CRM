#!/bin/bash
# reap-zombie-devservers.sh — external supervisor ("reaper") for dev servers
# left behind by Claude agent sessions.
#
# Kills node/esbuild processes whose command line points into a Claude agent
# worktree (.claude/worktrees/**) or scratchpad (/tmp/claude-*/**) when:
#   (a) the referenced path no longer exists on disk (worktree deleted →
#       the process is an orphan by definition), OR
#   (b) the process is older than REAPER_MAX_AGE_SECONDS (default 6h — no
#       agent task legitimately keeps a dev server that long; in-flight
#       agents are always younger).
#
# Never touches main-repo processes (standing UT stack on :3000/:3001) —
# candidates must carry the worktree/scratchpad marker in argv, and only
# node/esbuild executables qualify (shells, git, claude binaries are skipped).
#
# Rule (c), any executable: a process whose argv names a path under a FINISHED
# agent scratchpad session (<root>/<project>/<session>/...) is reaped when the
# session dir is gone or has no file modified for REAPER_SCRATCH_MAX_AGE_HOURS
# (default 6) AND the process itself is older than that. Backlog 149: a
# reviewer's `zsh -c` busy-loops outlived it by 22 h; rules (a)/(b) skip shells.
# Only the current user's processes; `claude` binaries and this script's own
# process tree are never candidates.
#
# Installed as a launchd agent (every 30 min) by install-devserver-reaper.sh.
# Manual dry-run: REAPER_DRY_RUN=1 scripts/devops/reap-zombie-devservers.sh
set -u

MAX_AGE="${REAPER_MAX_AGE_SECONDS:-21600}"
DRY_RUN="${REAPER_DRY_RUN:-0}"
LOG="${REAPER_LOG:-$HOME/Library/Logs/cheekycheeseit-devserver-reaper.log}"
MARKER='\.claude/worktrees/|/tmp/claude-'
SCRATCH_MAX_AGE=$((${REAPER_SCRATCH_MAX_AGE_HOURS:-6} * 3600))
# Test-only override: lets the test reach the threshold in seconds, not hours.
SCRATCH_MAX_AGE="${REAPER_SCRATCH_MAX_AGE_SECONDS:-$SCRATCH_MAX_AGE}"
# ERE for the scratchpad root; default covers the /private/tmp alias on macOS.
SCRATCH_ROOT_RE="${REAPER_SCRATCH_ROOT:-(/private)?/tmp/claude-$(id -u)}"

log() {
  mkdir -p "$(dirname "$LOG")"
  echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >>"$LOG"
}

# ps etime formats: SS / MM:SS / HH:MM:SS / DD-HH:MM:SS
etime_to_seconds() {
  local e="$1" days=0 h=0 m=0 s=0
  case "$e" in *-*)
    days="${e%%-*}"
    e="${e#*-}"
    ;;
  esac
  local IFS=:
  # shellcheck disable=SC2086
  set -- $e
  case $# in
  3)
    h=$1 m=$2 s=$3
    ;;
  2)
    m=$1 s=$2
    ;;
  1)
    s=$1
    ;;
  esac
  echo $((10#${days:-0} * 86400 + 10#$h * 3600 + 10#$m * 60 + 10#$s))
}

VICTIMS=()
REASONS=()

while IFS= read -r pid; do
  [ -n "$pid" ] || continue
  cmdline=$(ps -p "$pid" -o command= 2>/dev/null) || continue
  comm=$(ps -p "$pid" -o comm= 2>/dev/null) || continue
  base=$(basename "$comm")
  # Executable allow-list: dev servers / their build sidecars only.
  case "$base" in node | esbuild) ;; *) continue ;; esac
  echo "$cmdline" | grep -qE "$MARKER" || continue

  reason=""
  # Rule (a): orphan — the worktree/scratchpad file it runs is gone.
  ref=$(echo "$cmdline" | tr ' ' '\n' | grep -E "$MARKER" | head -1)
  if [ -n "$ref" ] && [ ! -e "$ref" ]; then
    reason="orphan (path gone: $ref)"
  else
    # Rule (b): age.
    etime=$(ps -p "$pid" -o etime= 2>/dev/null | tr -d ' ') || continue
    [ -n "$etime" ] || continue
    age=$(etime_to_seconds "$etime")
    if [ "$age" -gt "$MAX_AGE" ]; then
      reason="age ${age}s > ${MAX_AGE}s"
    fi
  fi
  [ -n "$reason" ] || continue
  VICTIMS+=("$pid")
  REASONS+=("pid=$pid $reason :: ${cmdline:0:160}")
done < <(pgrep -f "$MARKER")

# Rule (c): processes under a finished scratchpad session (see header).
scratch_cutoff_ref=""
scratch_finished() { # $1 = session dir; finished = gone, or nothing newer than cutoff
  [ -d "$1" ] || return 0
  if [ -z "$scratch_cutoff_ref" ]; then
    local c stamp
    c=$(($(date +%s) - SCRATCH_MAX_AGE))
    # GNU date first, BSD date as the fallback.
    stamp=$(date -d "@$c" +%Y%m%d%H%M.%S 2>/dev/null || date -r "$c" +%Y%m%d%H%M.%S) || return 1
    scratch_cutoff_ref=$(mktemp "${TMPDIR:-/tmp}/reaper-cutoff.XXXXXX") || return 1
    touch -t "$stamp" "$scratch_cutoff_ref" || return 1
  fi
  [ -z "$(find "$1" -newer "$scratch_cutoff_ref" -print 2>/dev/null | head -1)" ]
}

while IFS= read -r pid; do
  [ -n "$pid" ] || continue
  [ "$pid" = "$$" ] || [ "$pid" = "$PPID" ] && continue
  case " ${VICTIMS[*]-} " in *" $pid "*) continue ;; esac
  cmdline=$(ps -p "$pid" -o command= 2>/dev/null) || continue
  comm=$(ps -p "$pid" -o comm= 2>/dev/null) || continue
  [ "$(basename "$comm")" = claude ] && continue
  sess=$(echo "$cmdline" | grep -oE "$SCRATCH_ROOT_RE/[^/ ]+/[^/ ]+" | head -1)
  [ -n "$sess" ] || continue
  etime=$(ps -p "$pid" -o etime= 2>/dev/null | tr -d ' ') || continue
  [ -n "$etime" ] || continue
  age=$(etime_to_seconds "$etime")
  [ "$age" -gt "$SCRATCH_MAX_AGE" ] || continue
  scratch_finished "$sess" || continue
  VICTIMS+=("$pid")
  REASONS+=("pid=$pid finished scratchpad ($sess) age ${age}s > ${SCRATCH_MAX_AGE}s :: ${cmdline:0:160}")
done < <(pgrep -U "$(id -u)" -f "$SCRATCH_ROOT_RE/")
[ -n "$scratch_cutoff_ref" ] && rm -f "$scratch_cutoff_ref"

if [ "${#VICTIMS[@]}" -eq 0 ]; then
  exit 0 # quiet no-op — keep the log signal-only
fi

for r in "${REASONS[@]}"; do log "REAP $r"; done

if [ "$DRY_RUN" = "1" ]; then
  printf '%s\n' "${REASONS[@]}"
  log "DRY_RUN — no kills"
  exit 0
fi

# zsh lesson from the 2026-07-24 sweep: never `kill $LIST` — xargs only.
printf '%s\n' "${VICTIMS[@]}" | xargs kill -TERM 2>/dev/null
sleep 5
ALIVE=()
for pid in "${VICTIMS[@]}"; do
  kill -0 "$pid" 2>/dev/null && ALIVE+=("$pid")
done
if [ "${#ALIVE[@]}" -gt 0 ]; then
  printf '%s\n' "${ALIVE[@]}" | xargs kill -KILL 2>/dev/null
  log "KILL escalated for: ${ALIVE[*]}"
fi
log "reaped ${#VICTIMS[@]} process(es)"

# Cap log size.
if [ -f "$LOG" ] && [ "$(wc -l <"$LOG")" -gt 1000 ]; then
  tail -n 500 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi
