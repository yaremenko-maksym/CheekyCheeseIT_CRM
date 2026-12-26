#!/usr/bin/env bash
# test-start-scratch-stack.sh — proves scripts/devops/start-scratch-stack.sh refuses the live
# database and a missing DATABASE_URL, and that --dry-run skips a busy port pair instead of
# touching it. The start-path cases run a COPY of the script in a fake repo root whose dev-ttl.sh
# is a stub, with `pnpm` and `curl` stubs on PATH: the real launch, lock, PID checks and readiness
# loop run, but no real server starts.
#
# Port occupancy is faked with an `lsof` stub on PATH (FAKE_BUSY_PORTS), so the result does not
# depend on what happens to listen on this machine.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SCRIPT="$GUARD_DIR/start-scratch-stack.sh"

echo "== test-start-scratch-stack.sh =="
echo

if ! bash -n "$SCRIPT"; then
  echo "FATAL: syntax error in $SCRIPT"
  exit 1
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/scratch-stack-test.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

mkdir "$TMP/bin"
cat >"$TMP/bin/lsof" <<'EOF'
#!/bin/bash
# fake lsof: `lsof -ti tcp:<port>` prints a pid when <port> is in FAKE_BUSY_PORTS
port="${2#tcp:}"
case " ${FAKE_BUSY_PORTS:-} " in *" $port "*) echo 4242 ;; esac
exit 0
EOF
chmod +x "$TMP/bin/lsof"

QA=postgresql://crm_user:password@localhost:5432/crm_qa
LIVE=postgresql://crm_user:password@localhost:5432/crm_db

run() { env PATH="$TMP/bin:$PATH" "$@"; }

# Backlog 246: three agent prompts start a stack with one line each. Every such line must pass the
# gates that will judge it, or the agent that follows its prompt is refused.
. "$SELF_DIR/lib/hook-harness.sh"
for agent in coder manual-qa ui-ux-designer; do
  line="$(grep -E '^[^#`]*start-scratch-stack\.sh' "$REPO_ROOT/.claude/agents/$agent.md")"
  assert_green "$agent.md starts the stack with exactly one line" \
    -- test "$(printf '%s\n' "$line" | grep -c 'start-scratch-stack')" = 1
  for gate in live-db-guard devserver-ttl-gate safety; do
    assert_green "$agent.md: pre-bash-$gate passes that line" \
      -- hook_at "$REPO_ROOT/.claude/hooks/pre-bash-$gate.sh" "$line"
  done
done
assert_red "control: the live-db guard refuses a dev server on crm_db" --contains "crm_db" \
  -- hook_at "$REPO_ROOT/.claude/hooks/pre-bash-live-db-guard.sh" \
  "DATABASE_URL=$LIVE scripts/devops/dev-ttl.sh -- pnpm --filter @crm/api dev"

assert_red "refuses the live crm_db" --contains "crm_db is the live database" \
  -- run DATABASE_URL="$LIVE" bash "$SCRIPT" --dry-run
assert_red "refuses crm_db with a query string" --contains "crm_db is the live database" \
  -- run DATABASE_URL="$LIVE?sslmode=disable" bash "$SCRIPT" --dry-run
assert_red "refuses dbname=crm_db in the query string" --contains "query string sets dbname" \
  -- run DATABASE_URL="postgresql://u:p@localhost:5432/crm_qa?dbname=crm_db" bash "$SCRIPT" --dry-run
assert_red "refuses a %-encoded live name" --contains "does not look disposable" \
  -- run DATABASE_URL="postgresql://u:p@localhost:5432/%63rm_db" bash "$SCRIPT" --dry-run
assert_red "refuses a missing DATABASE_URL" --contains "DATABASE_URL is not set" \
  -- run env -u DATABASE_URL bash "$SCRIPT" --dry-run
assert_red "refuses an empty DATABASE_URL" --contains "DATABASE_URL is not set" \
  -- run DATABASE_URL= bash "$SCRIPT" --dry-run
assert_red "refuses the live 3000/3001 pair as a candidate" --contains "live pair" \
  -- run DATABASE_URL="$QA" SCRATCH_PORT_PAIRS="3000:3001" bash "$SCRIPT" --dry-run
assert_red "all pairs busy: refuses, kills nothing" --contains "no free port pair" \
  -- run DATABASE_URL="$QA" FAKE_BUSY_PORTS="3010 3013" SCRATCH_PORT_PAIRS="3010:3011 3012:3013" bash "$SCRIPT" --dry-run
assert_red "unknown argument is refused" --contains "unknown argument" \
  -- run DATABASE_URL="$QA" bash "$SCRIPT" --bogus

assert_green "--dry-run on a free first pair picks it" \
  --contains "WEB_PORT=3010" --contains "API_PORT=3011" --contains "DRY_RUN=1" \
  -- run DATABASE_URL="$QA" FAKE_BUSY_PORTS="" bash "$SCRIPT" --dry-run
assert_green "--dry-run skips a pair with one busy port" \
  --contains "WEB_PORT=3012" --contains "API_PORT=3013" --not-contains "WEB_PORT=3010" \
  -- run DATABASE_URL="$QA" FAKE_BUSY_PORTS="3011" bash "$SCRIPT" --dry-run
assert_green "--dry-run prints dev-ttl.sh with assignments before it, never the URL" \
  --contains "API_PORT=3011 $GUARD_DIR/dev-ttl.sh -- pnpm --filter @crm/api dev" \
  --contains "DATABASE_URL= PGDATABASE=crm_qa VITE_PROXY_API_TARGET=http://localhost:3011 $GUARD_DIR/dev-ttl.sh -- pnpm --filter @crm/web dev --port 3010" \
  --not-contains "password" \
  -- run DATABASE_URL="$QA" bash "$SCRIPT" --dry-run
assert_red "refuses service= in the query string" --contains "sets service=" \
  -- run DATABASE_URL="$QA?service=live" bash "$SCRIPT" --dry-run
assert_red "refuses PGSERVICE in the environment" --contains "PGSERVICE" \
  -- run DATABASE_URL="$QA" PGSERVICE=live bash "$SCRIPT" --dry-run

# S2-F1: the db name the guard checks must be the one node-pg (pg-connection-string) connects to.
assert_red "refuses a #fragment that hides the live name (pg reads crm_db)" --contains "fragment" \
  -- run DATABASE_URL="postgresql://u:p@localhost:5432/crm_db#/crm_x" bash "$SCRIPT" --dry-run
assert_red "refuses a %-encoded key in the query string" --contains "%-encoded" \
  -- run DATABASE_URL="$QA?%64bname=crm_db" bash "$SCRIPT" --dry-run
assert_red "refuses options= after another query key" --contains "query string sets dbname" \
  -- run DATABASE_URL="$QA?sslmode=require&options=x" bash "$SCRIPT" --dry-run
assert_red "refuses database= after another query key" --contains "query string sets dbname" \
  -- run DATABASE_URL="$QA?sslmode=require&database=crm_db" bash "$SCRIPT" --dry-run
assert_red "refuses a path the consumer reads differently (pg: crm_db/crm_x)" --contains "connection parser reads" \
  -- run DATABASE_URL="postgresql://u:p@localhost:5432/crm_db/crm_x" bash "$SCRIPT" --dry-run
mkdir "$TMP/nonode"
printf '%s\n' '#!/bin/bash' 'exit 1' >"$TMP/nonode/node"
chmod +x "$TMP/nonode/node"
assert_red "fails closed when node cannot run the connection parser" --contains "connection parser" \
  -- env PATH="$TMP/nonode:$TMP/bin:$PATH" DATABASE_URL="$QA" bash "$SCRIPT" --dry-run
assert_red "a parser error never echoes the URL (password)" --not-contains "password" \
  -- env PATH="$TMP/nonode:$TMP/bin:$PATH" DATABASE_URL="$QA" bash "$SCRIPT" --dry-run

# S2 LOW: port pairs are compared as numbers and must be web:api.
assert_red "refuses the live pair written with leading zeros" --contains "live pair" \
  -- run DATABASE_URL="$QA" SCRATCH_PORT_PAIRS="03000:03001" bash "$SCRIPT" --dry-run
assert_red "refuses a pair entry without a colon" --contains "bad SCRATCH_PORT_PAIRS entry" \
  -- run DATABASE_URL="$QA" SCRATCH_PORT_PAIRS="3010" bash "$SCRIPT" --dry-run

# ── real start path (stubs) ──────────────────────────────────────────────────
ROOT2="$TMP/root"
LOCKS="$TMP/locks"
LOCK1="$LOCKS/crm-scratch-port-3010-3011.lock"
mkdir -p "$ROOT2/scripts/devops" "$LOCKS"
S2="$ROOT2/scripts/devops/start-scratch-stack.sh"
cp "$SCRIPT" "$S2"
# the copy resolves pg-connection-string through <root>/apps/api, as the real script does
mkdir -p "$ROOT2/apps/api"
ln -s "$GUARD_DIR/../../apps/api/node_modules" "$ROOT2/apps/api/node_modules"
printf '%s\n' '#!/bin/bash' '[ "${1:-}" = "--" ] && shift' 'exec "$@"' >"$ROOT2/scripts/devops/dev-ttl.sh"
# pnpm stub — STUB_PNPM=live: note whether the pair lock is held, then stay alive; die: exit at once
printf '%s\n' '#!/bin/bash' \
  '[ -d "$TMPDIR/crm-scratch-port-3010-3011.lock" ] && echo held >>"$TMPDIR/lock-seen"' \
  '[ "${STUB_PNPM:-live}" = die ] && exit 1' \
  'exec sleep 30' >"$TMP/bin/pnpm"
# curl stub — STUB_CURL=ok: 2xx; 500: a server answering 500 (fails only under -f, like real curl)
printf '%s\n' '#!/bin/bash' \
  '[ "${STUB_CURL:-ok}" = ok ] && exit 0' \
  'for a in "$@"; do case "$a" in -f | -f?*) exit 22 ;; esac; done' \
  'exit 0' >"$TMP/bin/curl"
chmod +x "$ROOT2/scripts/devops/dev-ttl.sh" "$TMP/bin/pnpm" "$TMP/bin/curl"

start() { run DATABASE_URL="$QA" TMPDIR="$LOCKS" SCRATCH_LOG_DIR="$TMP/logs" FAKE_BUSY_PORTS="" "$@"; }
# kill what the last start left running, by the PIDs it printed
reap_pids() {
  local p
  for p in $(printf '%s\n' "$_GT_OUT" | grep -E '^(API|WEB)_PID=' | cut -d= -f2); do kill "$p" 2>/dev/null; done
  return 0
}

# start, stop what it started (by the printed PIDs), then report the pair-lock state:
# LOCK_SEEN=1 = the lock existed while pnpm ran; LOCK_LEFT=1 = it is still there after exit.
start_report() {
  local out rc p
  rm -f "$LOCKS/lock-seen"
  out=$(start "$@" 2>&1)
  rc=$?
  printf '%s\n' "$out"
  for p in $(printf '%s\n' "$out" | grep -E '^(API|WEB)_PID=' | cut -d= -f2); do kill "$p" 2>/dev/null; done
  grep -q held "$LOCKS/lock-seen" 2>/dev/null && echo LOCK_SEEN=1
  [ -e "$LOCK1" ] && echo LOCK_LEFT=1
  return "$rc"
}

assert_green "healthy own stack: READY=1, the pair lock held during start and released on exit" \
  --contains "READY=1" --contains "LOCK_SEEN=1" --not-contains "LOCK_LEFT=1" \
  -- start_report STUB_PNPM=live STUB_CURL=ok bash "$S2" --tries 2

assert_red "own PID dead but the port answers: no READY" --contains "has exited" --not-contains "READY=1" \
  -- start STUB_PNPM=die STUB_CURL=ok bash "$S2" --tries 2
assert_red "own stack answers 500: no READY (curl -f)" --contains "READY=0" --not-contains "READY=1" \
  -- start STUB_PNPM=live STUB_CURL=500 bash "$S2" --tries 1
reap_pids

mkdir "$LOCK1"
echo $$ >"$LOCK1/pid"
assert_green "a pair locked by a live PID is skipped" --contains "WEB_PORT=3012" --contains "READY=1" \
  -- start SCRATCH_PORT_PAIRS="3010:3011 3012:3013" STUB_CURL=ok bash "$S2" --tries 1
reap_pids
bash -c 'exit 0' &
dead=$!
wait "$dead"
echo "$dead" >"$LOCK1/pid"
assert_green "a lock whose PID is dead is stale: taken, then released" \
  --contains "WEB_PORT=3010" --contains "READY=1" --not-contains "LOCK_LEFT=1" \
  -- start_report SCRATCH_PORT_PAIRS="3010:3011 3012:3013" STUB_CURL=ok bash "$S2" --tries 1

guard_test_summary "test-start-scratch-stack.sh"
