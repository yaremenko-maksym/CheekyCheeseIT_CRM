#!/usr/bin/env bash
# Fuzz the running CRM as one user: run-bombadil.sh <name> <email> <time limit, e.g. 10m> <minimum actions>
# The run changes data. Use a disposable database only.
# Replay a red night: `bombadil browser test --reproduce <trace.bin>` with the same cookie, URL and spec.
# Env: WEB_URL (default http://localhost:3000), OUT_DIR (default apps/e2e/test-results/bombadil).
# Exit: Bombadil's own code (0 = every property held, 2 = a property was violated). Any other code: no login,
# no run, fewer clicks and keystrokes than the minimum, or an app that no longer answers after the run.
# Bombadil itself exits 0 for the last two: a page with nothing to click breaks no property.
# Tests: scripts/devops/tests/test-run-bombadil.sh
set -euo pipefail
NAME="$1" EMAIL="$2" LIMIT="$3" MIN_ACTIONS="$4"
cd "$(dirname "$0")/../../apps/e2e"
WEB_URL="${WEB_URL:-http://localhost:3000}"
OUT_DIR="${OUT_DIR:-test-results/bombadil}"
mkdir -p "$OUT_DIR"

jwt=$(curl -sSf -i -X POST "$WEB_URL/api/auth/dev-login" \
  -H 'content-type: application/json' -d "{\"email\":\"$EMAIL\"}" |
  tr -d '\r' | sed -n 's/^set-cookie: \(jwt=[^;]*\).*/\1/Ip')
if [ -z "$jwt" ]; then
  echo "dev-login for $NAME returned no session cookie" >&2
  exit 1
fi

pnpm exec bombadil browser test --headless --width 1280 --height 800 \
  --cookie "$jwt; Path=/; HttpOnly" --time-limit "$LIMIT" \
  --output-path "$OUT_DIR/$NAME.bin" --output-path-overwrite \
  "$WEB_URL" bombadil/spec.ts 2>&1 | tee "$OUT_DIR/$NAME.log"

# Only actions that need something on the page: Bombadil can wait, scroll, reload and go back on a dead one.
actions=$(grep -cE '^[0-9:.]+ (Clicking|Double-clicking|Typing|Pressing) ' "$OUT_DIR/$NAME.log" || true)
echo "$NAME: $actions clicks and keystrokes (minimum $MIN_ACTIONS)"
if [ "$actions" -lt "$MIN_ACTIONS" ]; then
  echo "::error::Bombadil did too little as $NAME: the run proves nothing" >&2
  exit 1
fi
if ! curl -sSf --max-time 10 -o /dev/null "$WEB_URL/api/health"; then
  echo "::error::the app stopped answering during the run as $NAME" >&2
  exit 1
fi
