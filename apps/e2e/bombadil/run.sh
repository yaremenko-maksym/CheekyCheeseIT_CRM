#!/usr/bin/env bash
# Fuzz the running CRM as one user: run.sh <name> <email> <time limit, e.g. 10m>
# The run changes data. Use a disposable database only.
# Replay a red night: `bombadil browser test --reproduce <trace.bin>` with the same cookie, URL and spec.
# Env: WEB_URL (default http://localhost:3000), OUT_DIR (default apps/e2e/test-results/bombadil).
# Exit: Bombadil's own code (0 = every property held, 2 = a property was violated). Any other code: no login or no run.
set -euo pipefail
NAME="$1" EMAIL="$2" LIMIT="$3"
cd "$(dirname "$0")/.."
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
