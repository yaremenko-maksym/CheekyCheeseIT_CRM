#!/usr/bin/env bash
# Prepare the environment before User Testing + public tunnel via serveo.net (SSH).
# Usage: bash scripts/pm/prep-user-testing.sh <pr_branch>
#
# Steps: branch checkout → scratch DB → db:push + seed → unit-tests →
#       production build (api+web) → start API+preview → wait for ready →
#       Serveo SSH tunnel → blocks until Ctrl+C.
#
# IMPORTANT: production build + Vite preview (not dev) is used. This is needed for
# proper operation through the tunnel: dev mode pulls hundreds of unbundled modules
# through the tunnel + HMR socket = flaky on mobile. Preview serves the minified
# bundle and proxies /api → NestJS on 3001.
#
# Tunnel provider: serveo.net. Chosen after LocalTunnel failures (503),
# Cloudflare quick tunnel (blocked in our network), ngrok (requires registration).
# Serveo works via SSH reverse forward, no client install required.
# URL format: https://<random-hash>-<ip-dashed>.serveousercontent.com
# See docs/runbooks/user-testing-tunnel.md for the full pre-flight checklist.
#
# The script runs in FOREGROUND. Ctrl+C / SIGTERM kills API + preview + SSH tunnel
# via trap, leaving no hanging processes. For background mode — call with `&`.
#
# Returns 0 if everything OK, non-0 if something failed.
#
# Env overrides:
#   POSTGRES_HOST (default: localhost)
#   POSTGRES_PORT (default: 5432)
#   POSTGRES_DB   (default: crm_user_testing; crm_db is refused)
#   POSTGRES_USER (default: crm_user)
#   POSTGRES_PASSWORD (default: password)
#   SKIP_TUNNEL=1 (disable tunnel, only local server on localhost:3000)
#   SKIP_UNIT_TESTS=1 (skip unit tests on step 4 — flake workaround, risk of showing
#                      a broken bundle to the user; see runbook)
#
# The script uses its own scratch database, created and seeded on the first run. The live
# crm_db is refused: the API will not serve it outside production (backlog 247).

set -euo pipefail

# A3: Explicit API_PORT/PORT=3001 to override any inherited environment
# (PM could have set them during a previous run of another project).
# Without this NestJS may start not on 3001 → curl /api/health times out.
export API_PORT=3001
export PORT=3001

PR_BRANCH="${1:-}"
if [ -z "$PR_BRANCH" ]; then
  echo "❌ Usage: $0 <pr_branch>" >&2
  exit 2
fi

PG_HOST="${POSTGRES_HOST:-localhost}"
PG_PORT="${POSTGRES_PORT:-5432}"
PG_DB="${POSTGRES_DB:-crm_user_testing}"
PG_USER="${POSTGRES_USER:-crm_user}"
PG_PW="${POSTGRES_PASSWORD:-password}"
# Passed inline to each command that needs it; it wins over a DATABASE_URL in an existing .env.
PG_URL="postgresql://$PG_USER:$PG_PW@$PG_HOST:$PG_PORT/$PG_DB"

if [[ "$PG_DB" == "crm_db" || ! "$PG_DB" =~ ^crm_[a-z0-9_]+$ ]]; then
  echo "❌ POSTGRES_DB='$PG_DB': need a scratch database named crm_<name>, never crm_db." >&2
  exit 2
fi

psql_q() {
  PGPASSWORD="$PG_PW" psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$PG_DB" -tAc "$1" 2>/dev/null
}

SKIP_TUNNEL="${SKIP_TUNNEL:-0}"
SKIP_UNIT_TESTS="${SKIP_UNIT_TESTS:-0}"
TUNNEL_LOG=""
TUNNEL_URL=""
# Steps: 1=checkout, 2=pnpm install, 3=.env setup, 4=shared build, 5=database,
#       6=db:push + seed, 7=unit tests, 8=build + start, 9=wait for ready, 10=tunnel.
TOTAL_STEPS="10"
[ "$SKIP_TUNNEL" = "1" ] && TOTAL_STEPS="9"

# ────────────────────────────────────────────────────────────────────────────
# A1: timeout shim for macOS compatibility.
# GNU `timeout` is not on macOS without brew coreutils. Attempt order:
#   1. timeout (Linux / macOS with coreutils symlink)
#   2. gtimeout (brew coreutils installs as gtimeout)
#   3. perl alarm — available everywhere, fallback of last resort
# Usage: _timeout SECONDS COMMAND [ARGS...]
# ────────────────────────────────────────────────────────────────────────────
_timeout() {
  local secs="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$secs" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$secs" "$@"
  else
    # perl alarm-fallback. Run the command via bash -c "..." so that callers
    # can pass constructs like `bash -c 'until ...'`.
    perl -e '
      my $secs = shift @ARGV;
      my $pid = fork();
      if ($pid == 0) { exec @ARGV; exit 127; }
      eval {
        local $SIG{ALRM} = sub { kill "TERM", $pid; sleep 1; kill "KILL", $pid; die "timeout\n"; };
        alarm $secs;
        waitpid($pid, 0);
        alarm 0;
        exit($? >> 8);
      };
      if ($@ =~ /^timeout/) { exit 124; }
    ' "$secs" "$@"
  fi
}

# ────────────────────────────────────────────────────────────────────────────
# A4: kill processes by PORT, not by name.
# `pkill -f vite` kills unrelated Vite dev projects — hostile.
# Idempotent: no process → no-op, no error.
# Usage: _kill_port PORT [SIGNAL]
# ────────────────────────────────────────────────────────────────────────────
_kill_port() {
  local port="$1"
  local signal="${2:-TERM}"
  local pids
  pids=$(lsof -ti ":${port}" 2>/dev/null || true)
  if [ -n "$pids" ]; then
    # shellcheck disable=SC2086  # we want word-split
    kill -"$signal" $pids 2>/dev/null || true
    # Give the process time to die before the next actions
    sleep 1
    # If still alive — finish with KILL
    pids=$(lsof -ti ":${port}" 2>/dev/null || true)
    if [ -n "$pids" ]; then
      # shellcheck disable=SC2086
      kill -KILL $pids 2>/dev/null || true
    fi
  fi
}

# ────────────────────────────────────────────────────────────────────────────
# B2: check that the port is free after kill. If not — diagnostics.
# Runs AFTER _kill_port — gives a clear error instead of silent fail
# on port-already-in-use for preview/api servers.
# Usage: _check_port_free PORT NAME
# ────────────────────────────────────────────────────────────────────────────
_check_port_free() {
  local port="$1"
  local name="$2"
  local pids
  pids=$(lsof -ti ":${port}" 2>/dev/null || true)
  if [ -n "$pids" ]; then
    echo "❌ Port $port (${name}) is busy after kill — cannot start server." >&2
    echo "" >&2
    echo "Who holds the port:" >&2
    for pid in $pids; do
      # ps -p may output an empty string if the process died between lsof and ps — ignore
      local cmd
      cmd=$(ps -p "$pid" -o command= 2>/dev/null || echo "<unknown>")
      echo "  PID $pid: $cmd" >&2
    done
    echo "" >&2
    echo "Solution:" >&2
    echo "  1. Close the process manually: kill -9 $pids" >&2
    echo "  2. Restart the script" >&2
    echo "" >&2
    echo "Possible sources: VSCode dev server, forgotten pnpm dev session," >&2
    echo "another User Testing process, test Vite on 3000." >&2
    exit 1
  fi
}

# ────────────────────────────────────────────────────────────────────────────
# A5: checkout branch with auto-detect worktrees.
# Our dev environment has many worktrees — one branch may be checked out in another.
# `git checkout X` fails with `fatal: 'X' is already checked out at ...` → bash exit.
# Strategy:
#   - parse `git worktree list --porcelain`, find the worktree owning the branch
#   - if it's the current worktree — plain pull
#   - if another worktree — `cd` there, pull, continue working from it
#   - if the branch is checked out nowhere — plain checkout + pull
# Usage: _checkout_branch BRANCH
# ────────────────────────────────────────────────────────────────────────────
_checkout_branch() {
  local branch="$1"
  local current_wt
  current_wt=$(git rev-parse --show-toplevel)

  # Parse worktree list. Format:
  #   worktree /path/to/wt
  #   HEAD <sha>
  #   branch refs/heads/<branch>
  #   (empty line)
  # Looking for the worktree path for our branch.
  local target_wt=""
  local wt_path=""
  while IFS= read -r line; do
    if [[ "$line" == worktree\ * ]]; then
      wt_path="${line#worktree }"
    elif [[ "$line" == "branch refs/heads/${branch}" ]]; then
      target_wt="$wt_path"
      break
    fi
  done < <(git worktree list --porcelain)

  if [ -n "$target_wt" ] && [ "$target_wt" != "$current_wt" ]; then
    echo "  ↪ Branch $branch already checked out in another worktree: $target_wt"
    echo "  ↪ Switching there (cd) and continuing from it."
    cd "$target_wt"
    git pull --ff-only origin "$branch"
  elif [ -n "$target_wt" ]; then
    # In the current worktree — plain pull
    git pull --ff-only origin "$branch"
  else
    # Branch not checked out anywhere yet
    git checkout "$branch"
    git pull --ff-only origin "$branch"
  fi
}

# Cleanup trap — kills API + Web preview + tunnel on ANY script exit
# (success, error, Ctrl+C, kill). Leaves no hanging processes.
# Uses _kill_port (by ports, not by name) so as not to kill unrelated Vite/Node.
cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM  # disable trap to avoid looping
  echo ""
  echo "🛑 Stopping API + Web preview + tunnel..."
  _kill_port 3001 TERM                                       # API NestJS
  _kill_port 3000 TERM                                       # Vite preview
  pkill -f "ssh.*serveo\.net" 2>/dev/null || true            # Serveo SSH tunnel (remote port)
  [ -n "$TUNNEL_LOG" ] && [ -f "$TUNNEL_LOG" ] && rm -f "$TUNNEL_LOG"
  echo "✅ Cleanup complete."
  exit "$exit_code"
}
trap cleanup EXIT INT TERM

echo "🔄 Preparing User Testing for branch: $PR_BRANCH"
echo "──────────────────────────────────────────────────"

# 1. Switch to the PR branch (with auto-detect worktrees — A5)
echo "[1/$TOTAL_STEPS] Fetch + checkout + pull"
git fetch origin
_checkout_branch "$PR_BRANCH"

# 2. pnpm install — fresh worktrees / merges may change the lockfile.
# Without install: `drizzle-kit: command not found` (on fresh worktree node_modules is empty),
# `Cannot find module '@crm/shared'` (if new dependencies), etc.
# --frozen-lockfile: guarantees the lockfile is not modified (CI≡local contract).
echo "[2/$TOTAL_STEPS] pnpm install (frozen lockfile)"
if ! pnpm install --frozen-lockfile; then
  echo "❌ pnpm install fail. Check pnpm-lock.yaml vs package.json — lockfile may be behind main." >&2
  exit 1
fi

# 3. .env setup — on a fresh worktree the file is missing, env.ts fails on required vars.
# Z3 schema requires JWT_SECRET.min(32), SESSION_SECRET.min(32), GOOGLE_* non-empty.
# Through tunnel real Google creds are not needed (OAuth does not work due to redirect_uri
# mismatch — User Testing uses Dev Login via email). We substitute stubs.
# NestJS ConfigModule reads .env from cwd = apps/api/ when `pnpm --filter @crm/api start`,
# so we copy a second time into apps/api/.env.
echo "[3/$TOTAL_STEPS] Env setup (.env + apps/api/.env)"
if [ ! -f .env ]; then
  cp .env.example .env
  # sed -i.bak — BSD/macOS compat (without .bak fails with "extra characters at end").
  # 32+ chars for JWT/SESSION (zod .min(32)), placeholder for GOOGLE_* (not used via tunnel).
  sed -i.bak 's|^JWT_SECRET=$|JWT_SECRET=dev-secret-not-for-production-32chars-min|' .env
  sed -i.bak 's|^SESSION_SECRET=$|SESSION_SECRET=dev-session-not-for-production-32chars-min|' .env
  sed -i.bak 's|^GOOGLE_CLIENT_ID=$|GOOGLE_CLIENT_ID=dev-not-used-via-tunnel|' .env
  sed -i.bak 's|^GOOGLE_CLIENT_SECRET=$|GOOGLE_CLIENT_SECRET=dev-not-used-via-tunnel|' .env
  # The API rejects a key that is present but blank (`Invalid URL`); an absent optional key is fine.
  sed -i.bak '/^[A-Z0-9_]*=$/d' .env
  rm -f .env.bak
  echo "  ↪ .env created from .env.example (dev only — NOT for prod)"
else
  echo "  ↪ .env already exists — leaving as is"
fi
# NestJS ConfigModule cwd = apps/api/ → copy needed there.
# Recreate every time (in case the root .env was updated manually).
cp .env apps/api/.env

# 4. packages/shared build — generates dist/*.d.ts for api/web TypeScript.
# Without this: api `Cannot find module '@crm/shared'`. Workspace symlinks don't help —
# real .d.ts files are needed for tsc/vite.
echo "[4/$TOTAL_STEPS] Build packages/shared (TS declarations for api/web)"
if ! pnpm --filter @crm/shared build; then
  echo "❌ packages/shared build fail. Without this api/web will fail with 'Cannot find module @crm/shared'." >&2
  exit 1
fi

# 5. The scratch database: create it when it is missing.
echo "[5/$TOTAL_STEPS] Database $PG_DB"
if ! psql_q "SELECT 1" >/dev/null; then
  if ! PGPASSWORD="$PG_PW" createdb -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" "$PG_DB"; then
    echo "❌ Cannot connect to or create $PG_DB ($PG_USER@$PG_HOST:$PG_PORT)." >&2
    echo "Is Postgres up? docker-compose up -d" >&2
    exit 1
  fi
fi

# 6. Sync the schema (db:push), then seed an empty database so Dev Login has users.
# The name guard in apps/api/src/database/seed-db-guard.ts applies: no confirm variable here.
echo "[6/$TOTAL_STEPS] DB schema + seed"
DATABASE_URL="$PG_URL" pnpm --filter @crm/api db:push --force
if [ "$(psql_q "SELECT EXISTS (SELECT 1 FROM users)")" != "t" ]; then
  DATABASE_URL="$PG_URL" pnpm --filter @crm/api db:seed
fi

# 7. Run unit tests — if they fail, don't show to the user.
# IMPORTANT: `pnpm test` without filter pulls @crm/e2e (Playwright), which connects to
# localhost:3000 — the server isn't up yet (that's step 8). Filter explicitly — only
# unit/integration suites from api/web/shared. E2E runs separately in CI.
# B3: SKIP_UNIT_TESTS=1 — flake workaround (risk of showing a broken bundle).
if [ "$SKIP_UNIT_TESTS" = "1" ]; then
  echo "[7/$TOTAL_STEPS] ⚠️ SKIP_UNIT_TESTS=1 — unit tests skipped. Broken bundle possible."
else
  echo "[7/$TOTAL_STEPS] Unit tests (api + web + shared, without Playwright E2E)"
  if ! pnpm --filter @crm/shared --filter @crm/api --filter @crm/web test; then
    echo "❌ Unit tests failed. DO NOT show to the user. Create a fix task for Coder." >&2
    echo "   If flakes and you need the workaround — SKIP_UNIT_TESTS=1 bash $0 $PR_BRANCH" >&2
    exit 1
  fi
fi

# 8. Production build + start preview server + start API in production mode.
# WHY not dev server: via LocalTunnel dev mode loads hundreds of unbundled modules,
# source maps, HMR socket — tens of seconds of loading on mobile and flaky HMR
# through the tunnel. Production build = one minified bundle, no HMR,
# works like real prod. Vite preview server proxies /api → :3001.
echo "[8/$TOTAL_STEPS] Kill previous processes + production build + start"

# A4: kill by ports, not by name — don't kill unrelated Vite/Node of the developer.
_kill_port 3001 TERM   # API
_kill_port 3000 TERM   # Vite preview
pkill -f "ssh.*serveo\.net" 2>/dev/null || true   # Serveo SSH (remote port, lsof not suitable here)

# L2 (session-2026-06-02): kill stale dev processes that may have remained from Coder
# agents in worktrees. NestJS `nest start --watch` restarts itself on file change —
# port-only kill won't catch it because a new child process grabs the port again.
# Killer by pattern `@crm/api.*dev` catches the main watch wrapper, which then
# won't resurrect the child. Cosmetic precaution: vite preview/dev from other
# branches also finish. If the developer has a legit running `vite dev`
# on 3000 in another project — it doesn't use these patterns.
pkill -f "@crm/api.*\<dev\>" 2>/dev/null || true   # NestJS watch wrapper
pkill -f "@crm/web.*\<dev\>" 2>/dev/null || true   # Vite dev
pkill -f "@crm/web.*preview" 2>/dev/null || true   # Vite preview (old instance from another branch)

sleep 2

# B2: pre-flight check that ports are really free. If not — clear diagnostics
# with PID/command instead of silent fail on bind() later.
_check_port_free 3001 "API NestJS"
_check_port_free 3000 "Vite preview"

# Build api + web in parallel via turbo.
# VITE_API_URL=/api → the bundle makes requests relative to origin, so the tunnel URL
# works (otherwise hardcoded http://localhost:3001/api refers to localhost
# of the MOBILE ITSELF — nothing available).
# B1: VITE_DEV_LOGIN=true — mandatory for User Testing! In production build
# import.meta.env.DEV === false, without VITE_DEV_LOGIN the Dev Login button disappears
# from login.tsx → cannot log in through tunnel (Google OAuth = redirect_uri_mismatch).
# That's the whole point of the script — Dev Login must be present.
echo "  ↪ pnpm build (api + web, production, VITE_API_URL=/api, VITE_DEV_LOGIN=true)"
if ! VITE_API_URL=/api VITE_DEV_LOGIN=true pnpm --filter @crm/api --filter @crm/web build; then
  echo "❌ Build failed. DO NOT show to the user. Create a fix task for Coder." >&2
  exit 1
fi

# Start production servers in the background.
echo "  ↪ Start API (node dist/main) + Web preview"
DATABASE_URL="$PG_URL" nohup pnpm --filter @crm/api start >/tmp/pm-api.log 2>&1 &
nohup pnpm --filter @crm/web start >/tmp/pm-web.log 2>&1 &

# 9. Wait for readiness
# A1: _timeout shim — works on macOS without brew coreutils.
echo "[9/$TOTAL_STEPS] Wait for services"
if ! _timeout 60 bash -c 'until curl -sf http://localhost:3001/api/health >/dev/null; do sleep 2; done'; then
  echo "❌ API did not come up within 60 s. Log: /tmp/pm-api.log" >&2
  exit 1
fi
if ! _timeout 30 bash -c 'until curl -sf http://localhost:3000 >/dev/null; do sleep 2; done'; then
  echo "❌ Web preview did not come up within 30 s. Log: /tmp/pm-web.log" >&2
  exit 1
fi

# Sanity check: preview server must proxy /api → :3001.
# If proxy not configured in vite.config.ts, /api/health through :3000 gives 404.
if ! curl -sf --max-time 5 http://localhost:3000/api/health >/dev/null; then
  echo "⚠️ /api/health through preview (3000) unavailable — preview.proxy not configured in vite.config.ts" >&2
  echo "Through tunnel API will not work. Check preview.proxy in apps/web/vite.config.ts." >&2
  exit 1
fi
echo "  ↪ /api proxy through preview works"

# 10. Serveo SSH tunnel — public URL for phone testing
if [ "$SKIP_TUNNEL" = "1" ]; then
  echo "──────────────────────────────────────────────────"
  echo "✅ Environment ready (WITHOUT tunnel — SKIP_TUNNEL=1)."
  echo "Local: http://localhost:3000  (Vite preview, production build)"
  echo "API log:   /tmp/pm-api.log"
  echo "Web log:   /tmp/pm-web.log"
  echo "Press Ctrl+C to stop API + preview."
  wait
  exit 0
fi

echo "[10/$TOTAL_STEPS] Bringing up Serveo SSH tunnel"

# Double check that localhost:3000 really responds (200/3xx/4xx — main thing is not connection refused)
if ! curl -sf --max-time 5 --retry 3 --retry-delay 1 http://localhost:3000 >/dev/null; then
  echo "❌ localhost:3000 not responding after wait-for-services. Tunnel launch is pointless." >&2
  exit 1
fi

# Serveo requires an SSH client. On macOS/Linux it's usually available out of the box.
if ! command -v ssh >/dev/null 2>&1; then
  echo "❌ SSH not installed. Serveo requires ssh client." >&2
  echo "  - macOS: should be available out of the box. If not — xcode-select --install" >&2
  echo "  - Linux: apt install openssh-client / pacman -S openssh" >&2
  echo "  - Workaround: SKIP_TUNNEL=1 bash $0 $PR_BRANCH" >&2
  exit 1
fi

# A2: macOS-compatible temp file. BSD mktemp template differs from GNU.
# Explicit name via $$ (PID) + $RANDOM — deterministic, cross-platform,
# unique (PID alone would suffice — adding $RANDOM for safety
# in case PID is reused between fast runs).
TUNNEL_LOG="/tmp/pm-serveo-$$-${RANDOM}.log"
: >"$TUNNEL_LOG"

# SSH reverse forward: remote :80 → local :3000.
# - StrictHostKeyChecking=accept-new: accept serveo.net fingerprint (no interactive prompt)
# - UserKnownHostsFile=/tmp/pm-serveo-known-hosts: don't clutter ~/.ssh/known_hosts
# - ServerAliveInterval=60: NAT keepalive so the tunnel doesn't drop
# - ConnectTimeout=15: quick fail if serveo.net is unreachable
# - LogLevel=ERROR: suppress verbose SSH output, only URL goes to the log
nohup ssh -R 80:localhost:3000 \
  -o StrictHostKeyChecking=accept-new \
  -o UserKnownHostsFile=/tmp/pm-serveo-known-hosts \
  -o ServerAliveInterval=60 \
  -o ConnectTimeout=15 \
  -o ExitOnForwardFailure=yes \
  serveo.net >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!

# Wait until the tunnel issues a URL (max 30 s). Meanwhile check the process is alive.
TUNNEL_URL=""
for i in {1..30}; do
  # Tunnel process died early → diagnose and exit
  if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
    echo "❌ Serveo SSH tunnel crashed. Log:" >&2
    cat "$TUNNEL_LOG" >&2
    echo "" >&2
    echo "Possible causes:" >&2
    echo "  - serveo.net unreachable (network/firewall blocks outbound SSH on 22)" >&2
    echo "  - ExitOnForwardFailure triggered — :80 on serveo already taken by another client" >&2
    echo "  - SSH key rejection — try removing /tmp/pm-serveo-known-hosts" >&2
    echo "  - Workaround: SKIP_TUNNEL=1 bash $0 $PR_BRANCH" >&2
    exit 1
  fi

  # Parse URL from log. Serveo prints: "Forwarding HTTP traffic from https://xxx.serveousercontent.com"
  # (anonymous) or "https://xxx.serveo.net" (with SSH key auth).
  URL=$(grep -oE 'https://[a-z0-9.-]+\.(serveousercontent\.com|serveo\.net)' "$TUNNEL_LOG" 2>/dev/null | head -1 || true)
  if [ -n "$URL" ]; then
    TUNNEL_URL="$URL"
    break
  fi
  sleep 1
done

if [ -z "$TUNNEL_URL" ]; then
  echo "❌ Serveo did not issue a URL within 30 s. Log:" >&2
  cat "$TUNNEL_LOG" >&2
  echo "" >&2
  echo "Workaround: SKIP_TUNNEL=1 bash $0 $PR_BRANCH" >&2
  exit 1
fi

echo "──────────────────────────────────────────────────"
echo "✅ Environment ready."
echo ""
printf '╔══════════════════════════════════════════════════════════════════╗\n'
printf '║                                                                  ║\n'
printf '║  🔗 USER TESTING URL:                                            ║\n'
printf '║                                                                  ║\n'
printf '║  %-64s║\n' "$TUNNEL_URL"
printf '║                                                                  ║\n'
printf '║  📱 Open from phone directly — no password/bypass pages.         ║\n'
printf '║     Google OAuth does not work through tunnel (redirect_uri      ║\n'
printf '║     mismatch) — use Dev Login via email on /login.               ║\n'
printf '║                                                                  ║\n'
printf '╚══════════════════════════════════════════════════════════════════╝\n'
echo ""
echo "Local URL:   http://localhost:3000  (Vite preview, production build)"
echo "Public URL:  $TUNNEL_URL"
echo "API log:     /tmp/pm-api.log"
echo "Web log:     /tmp/pm-web.log"
echo "Serveo log:  $TUNNEL_LOG"
echo ""
echo "Ctrl+C — will stop API + preview + Serveo SSH (cleanup automatic)."
echo "──────────────────────────────────────────────────"

# Block execution — keep servers and tunnel alive until Ctrl+C / SIGTERM.
# Trap cleanup on EXIT guarantees all processes are killed together.
wait
