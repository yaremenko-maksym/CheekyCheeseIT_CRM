#!/bin/bash
# start-scratch-stack.sh — the one place an agent's scratch dev stack (api + web) is started.
#
# Why a script (backlog 246): coder.md, manual-qa.md and ui-ux-designer.md each carried their own
# copy of the launch, and that command needed five corrections in one evening (bare launch,
# dev-ttl.sh argument order, unbounded wait, kill-by-port, a shared example port pair). Each fix
# had to land in three files. The rules now live here once:
#   - the database is a scratch one: DATABASE_URL is required and its db name must not be crm_db
#     (live-db-access.md); the web process gets DATABASE_URL= (empty), as before;
#   - the port pair is picked from free ones (lsof prints nothing); a busy port is skipped, never
#     killed — it may be another agent's stack or the owner's live pair;
#   - both servers run under dev-ttl.sh, assignments BEFORE it (it runs "$@", so NAME=v after `--`
#     is a command word and fails with "command not found");
#   - the chosen pair is claimed with an atomic lock dir (mkdir) holding this script's PID, so two
#     agents starting in the same second cannot both take it; a lock whose PID is dead is stale;
#   - the readiness wait is bounded (--tries) and prints READY=1 only while BOTH PIDs this script
#     started are alive AND both answer 2xx (curl -f) — a dead own PID is an error even when
#     something else answers on the port.
#
# Usage:
#   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa scripts/devops/start-scratch-stack.sh [--dry-run] [--tries N]
#
#   --dry-run   print the chosen ports and the two commands; start nothing.
#   --tries N   readiness probes, 2 s apart (default 60 = 2 min).
#
# Env: SCRATCH_PORT_PAIRS  "web:api ..." candidates, first free pair wins
#                          (default "3010:3011 3012:3013 3014:3015 3016:3017 3018:3019").
#      SCRATCH_LOG_DIR     where api.log / web.log go (default: a fresh mktemp dir).
#
# Output (stdout, one KEY=value per line): WEB_PORT, API_PORT, WEB_URL, API_URL, API_PID, WEB_PID,
# API_LOG, WEB_LOG. Stop your stack by PID: `kill <API_PID> <WEB_PID>` (dev-ttl.sh kills the
# whole process group on TERM). Exit 0 = both answered; non-zero = refused or not ready.
#
# Locks: ${TMPDIR:-/tmp}/crm-scratch-port-<web>-<api>.lock/pid, held only while this script runs
# (removed on exit); after that the running servers keep the ports busy, which lsof sees.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEV_TTL="$ROOT/scripts/devops/dev-ttl.sh"
PAIRS="${SCRATCH_PORT_PAIRS:-3010:3011 3012:3013 3014:3015 3016:3017 3018:3019}"
DRY_RUN=0
TRIES=60

die() {
  echo "start-scratch-stack: $*" >&2
  exit "${2:-1}"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --tries)
      TRIES="${2:-}"
      shift
      ;;
    -h | --help)
      sed -n '2,36p' "$0"
      exit 0
      ;;
    *) die "unknown argument '$1' (see --help)" 64 ;;
  esac
  shift
done
case "$TRIES" in '' | *[!0-9]*) die "--tries needs a positive integer, got '$TRIES'" 64 ;; esac

# ── scratch database ───────────────────────────────────────────────────────────
[ -n "${DATABASE_URL:-}" ] || die "refused: DATABASE_URL is not set. Set it inline to a scratch db, e.g.
  DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa $0"
# A #fragment hides from the shell parse below what node-pg connects to (`crm_db#/crm_x` reads
# as crm_x here, crm_db there); a %-encoded query key evades the literal key patterns further down.
case "$DATABASE_URL" in *'#'*) die "refused: DATABASE_URL contains a #fragment; name the scratch db in the path only." ;; esac
case "$DATABASE_URL" in *\?*%*) die "refused: DATABASE_URL query string has a %-encoded character; use plain keys and values." ;; esac
DB_NAME="${DATABASE_URL%%\?*}"
DB_NAME="${DB_NAME##*/}"
[ -n "$DB_NAME" ] && [ "$DB_NAME" != "$DATABASE_URL" ] || die "refused: cannot read a database name from DATABASE_URL"
[ "$DB_NAME" != "crm_db" ] || die "refused: crm_db is the live database (live-db-access.md). Use a scratch db such as crm_qa."
# Allowlist, same rule as apps/api/src/database/seed-db-guard.ts (crm_ prefix): a %-encoded or
# odd name cannot slip past the crm_db denylist above.
printf '%s' "$DB_NAME" | grep -Eq '^crm_[a-z0-9_]+$' ||
  die "refused: database name '$DB_NAME' does not look disposable (expected crm_<name>, lowercase)."
# libpq lets the query string override the path's database: refuse those keys outright.
case "$DATABASE_URL" in
  *\?*dbname=* | *\&dbname=* | *\?*database=* | *\?*options=*)
    die "refused: DATABASE_URL query string sets dbname/database/options; put the scratch db in the path only." ;;
  *\?*service=*)
    die "refused: DATABASE_URL query string sets service= (pg_service.conf can pick another database); put the scratch db in the path only." ;;
esac
# PGSERVICE / PGSERVICEFILE select a pg_service.conf entry the script cannot inspect.
[ -z "${PGSERVICE:-}" ] && [ -z "${PGSERVICEFILE:-}" ] ||
  die "refused: PGSERVICE/PGSERVICEFILE is set and may pick another database; unset it and name the scratch db in DATABASE_URL."
# The checks above read the URL with shell patterns; the API reads it with pg-connection-string
# (node-pg). Ask that parser, resolved through apps/api's pg, and require the same name. Fail
# closed when node or the parser cannot run. The URL goes in by env and is never printed.
PG_DB="$(DATABASE_URL="$DATABASE_URL" CRM_ROOT="$ROOT" node -e '
try {
  const { createRequire } = require("module")
  const pg = createRequire(process.env.CRM_ROOT + "/apps/api/package.json").resolve("pg")
  const db = createRequire(pg)("pg-connection-string").parse(process.env.DATABASE_URL).database
  if (typeof db !== "string" || db === "") process.exit(3)
  process.stdout.write(db)
} catch { process.exit(2) }')" ||
  die "refused: the connection parser (node + pg-connection-string from apps/api) could not read DATABASE_URL; run pnpm install, or fix the URL."
[ "$PG_DB" = "$DB_NAME" ] ||
  die "refused: the connection parser reads a different database than '$DB_NAME'; name the scratch db plainly in the path."

# ── free port pair ─────────────────────────────────────────────────────────────
command -v lsof >/dev/null || die "refused: lsof is not on PATH, so free ports cannot be verified"
port_free() { [ -z "$(lsof -ti "tcp:$1")" ]; }

LOCK=""
release_lock() { [ -n "$LOCK" ] && rm -rf "$LOCK"; LOCK=""; }
trap release_lock EXIT
# take_lock <web> <api>: atomic mkdir; a lock whose recorded PID is dead is stale and is taken over.
take_lock() {
  local l="${TMPDIR:-/tmp}"
  l="${l%/}/crm-scratch-port-$1-$2.lock"
  if mkdir "$l" 2>/dev/null; then
    echo "$$" >"$l/pid"
    LOCK="$l"
    return 0
  fi
  local owner
  owner="$(cat "$l/pid" 2>/dev/null)"
  case "$owner" in '' | *[!0-9]*) return 1 ;; esac # being created or unreadable: busy
  kill -0 "$owner" 2>/dev/null && return 1
  # shortcut: two agents taking over the SAME stale lock in the same instant can both win;
  # the lock only spans agents sharing TMPDIR. Upgrade to flock(1) if either recurs.
  rm -rf "$l" && mkdir "$l" 2>/dev/null || return 1
  echo "$$" >"$l/pid"
  LOCK="$l"
}

WEB_PORT=""
API_PORT=""
for pair in $PAIRS; do
  w="${pair%%:*}"
  a="${pair##*:}"
  # exactly one colon, both sides non-empty digits
  [ -n "$w" ] && [ -n "$a" ] && [ "$w:$a" = "$pair" ] || die "bad SCRATCH_PORT_PAIRS entry '$pair' (want web:api)" 64
  case "$w$a" in *[!0-9]*) die "bad SCRATCH_PORT_PAIRS entry '$pair' (want web:api)" 64 ;; esac
  w=$((10#$w)) a=$((10#$a)) # compare as numbers: 03000 is the live 3000
  case " $w $a " in *" 3000 "* | *" 3001 "*) die "refused: 3000/3001 are the owner's live pair" 64 ;; esac
  port_free "$w" && port_free "$a" || continue
  if [ "$DRY_RUN" = 1 ] || take_lock "$w" "$a"; then
    # re-check after the lock: the previous holder may have bound the ports before releasing it
    if [ "$DRY_RUN" = 1 ] || { port_free "$w" && port_free "$a"; }; then
      WEB_PORT="$w"
      API_PORT="$a"
      break
    fi
    release_lock
  fi
done
[ -n "$WEB_PORT" ] || die "no free port pair among: $PAIRS (busy or locked ports are never killed — free one of yours by PID or set SCRATCH_PORT_PAIRS)"

API_URL="http://localhost:$API_PORT"
WEB_URL="http://localhost:$WEB_PORT"
API_CMD="DATABASE_URL=<scratch:$DB_NAME> PGDATABASE=$DB_NAME API_PORT=$API_PORT $DEV_TTL -- pnpm --filter @crm/api dev"
WEB_CMD="DATABASE_URL= PGDATABASE=$DB_NAME VITE_PROXY_API_TARGET=$API_URL $DEV_TTL -- pnpm --filter @crm/web dev --port $WEB_PORT"

echo "WEB_PORT=$WEB_PORT"
echo "API_PORT=$API_PORT"
echo "WEB_URL=$WEB_URL"
echo "API_URL=$API_URL"

if [ "$DRY_RUN" = 1 ]; then
  echo "DRY_RUN=1 (nothing started)"
  echo "API_CMD=$API_CMD"
  echo "WEB_CMD=$WEB_CMD"
  exit 0
fi

# ── start ──────────────────────────────────────────────────────────────────────
LOG_DIR="${SCRATCH_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/scratch-stack.XXXXXX")}"
mkdir -p "$LOG_DIR" || die "cannot create log dir $LOG_DIR"
API_LOG="$LOG_DIR/api.log"
WEB_LOG="$LOG_DIR/web.log"

cd "$ROOT" || die "cannot cd to $ROOT"
DATABASE_URL="$DATABASE_URL" PGDATABASE="$DB_NAME" API_PORT="$API_PORT" \
  nohup "$DEV_TTL" -- pnpm --filter @crm/api dev >"$API_LOG" 2>&1 &
API_PID=$!
DATABASE_URL='' PGDATABASE="$DB_NAME" VITE_PROXY_API_TARGET="$API_URL" \
  nohup "$DEV_TTL" -- pnpm --filter @crm/web dev --port "$WEB_PORT" >"$WEB_LOG" 2>&1 &
WEB_PID=$!

echo "API_PID=$API_PID"
echo "WEB_PID=$WEB_PID"
echo "API_LOG=$API_LOG"
echo "WEB_LOG=$WEB_LOG"

# ── bounded readiness wait ─────────────────────────────────────────────────────
own_alive() { kill -0 "$API_PID" 2>/dev/null && kill -0 "$WEB_PID" 2>/dev/null; }
i=0
WHY="not ready after $TRIES probe(s)"
while [ "$i" -lt "$TRIES" ]; do
  sleep 2
  i=$((i + 1))
  # own PIDs first: if ours died (e.g. lost a bind), whoever answers on the port is not our stack
  own_alive || { WHY="a process this script started has exited (probe $i)"; break; }
  if curl -fs -o /dev/null --max-time 2 "$API_URL/api/health" && curl -fs -o /dev/null --max-time 2 "$WEB_URL"; then
    own_alive || { WHY="a process this script started exited during probe $i"; break; }
    echo "READY=1"
    exit 0
  fi
done

echo "READY=0 — $WHY; stopping the two processes this script started (by PID)" >&2
kill "$API_PID" "$WEB_PID" 2>/dev/null
echo "--- tail $API_LOG ---" >&2
tail -n 20 "$API_LOG" >&2
echo "--- tail $WEB_LOG ---" >&2
tail -n 20 "$WEB_LOG" >&2
exit 1
