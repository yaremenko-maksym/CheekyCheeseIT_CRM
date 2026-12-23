#!/usr/bin/env bash
# ci-image-boot-smoke.sh — task-audit-hardening §C2: start the production API image the
# PR just built and prove it boots and serves, before the merge rather than during deploy
# (precedent: `@crm/inference` missing from apps/api/Dockerfile failed 16 deploys).
#
#   ci-image-boot-smoke.sh <image>
#
# Env: SMOKE_DATABASE_URL (required: CI's throwaway Postgres, schema already pushed),
# SMOKE_PORT (default 3001), SMOKE_DEADLINE_SECONDS (default 120).
#
# Configuration is NODE_ENV=production with dummy values. Every value below is a
# placeholder that only clears env.ts's production refinements (which reject the
# checked-in dev defaults); none is a secret and none reaches any external service.
#
# Checks, each with its expected status:
#   GET /api/health            200 within the deadline (the container must stay up)
#   GET /api/public/vacancies  200 (a public route that reads the database)
#   GET /api/auth/me           401 (a protected route: the global JwtAuthGuard is live)
#   after the probes           the container still runs, with the start it had at health
#                              time and no restart (a crash on a served request fails)
set -euo pipefail

IMAGE="${1:?usage: ci-image-boot-smoke.sh <image>}"
: "${SMOKE_DATABASE_URL:?SMOKE_DATABASE_URL is required}"
PORT="${SMOKE_PORT:-3001}"
DEADLINE="${SMOKE_DEADLINE_SECONDS:-120}"
NAME="crm-api-smoke-$$"
BASE="http://127.0.0.1:$PORT"
DUMMY="ci-smoke-placeholder-not-a-secret-0000000000"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

fail() {
  echo "::error::$1"
  echo "::group::container log (last 200 lines)"
  docker logs --tail 200 "$NAME" 2>&1 || true
  echo "::endgroup::"
  exit 1
}

docker run -d --name "$NAME" --network host \
  -e NODE_ENV=production \
  -e API_PORT="$PORT" \
  -e DATABASE_URL="$SMOKE_DATABASE_URL" \
  -e FRONTEND_URL=http://localhost:3000 \
  -e GOOGLE_CLIENT_ID=ci-smoke-placeholder \
  -e GOOGLE_CLIENT_SECRET=ci-smoke-placeholder \
  -e GOOGLE_CALLBACK_URL=http://localhost:3001/api/auth/google/callback \
  -e JWT_SECRET="$DUMMY" \
  -e SESSION_SECRET="$DUMMY" \
  -e CREDENTIALS_ENC_KEY="$DUMMY" \
  -e AWS_ACCESS_KEY_ID=ci-smoke-placeholder \
  -e AWS_SECRET_ACCESS_KEY=ci-smoke-placeholder \
  -e TURNSTILE_SECRET_KEY=ci-smoke-placeholder \
  -e TELEMETRY_DIGEST_TOKEN="$DUMMY" \
  -e TELEMETRY_SESSION_SALT="$DUMMY" \
  "$IMAGE" >/dev/null

started=$(date +%s)
until curl -fsS --max-time 5 "$BASE/api/health" >/dev/null 2>&1; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != "true" ]; then
    fail "the API container exited before /api/health answered"
  fi
  if [ $(($(date +%s) - started)) -ge "$DEADLINE" ]; then
    fail "/api/health did not answer 200 within ${DEADLINE}s"
  fi
  sleep 2
done
echo "GET /api/health -> 200 after $(($(date +%s) - started))s"
booted_at=$(docker inspect -f '{{.State.StartedAt}}' "$NAME")

expect() {
  local path="$1" want="$2" got
  # Without the `||`, set -e would exit on a curl failure before the container log prints.
  got=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$BASE$path") ||
    fail "GET $path: curl itself failed (exit $?, http_code ${got:-none})"
  echo "GET $path -> $got (expected $want)"
  [ "$got" = "$want" ] || fail "GET $path answered $got, expected $want"
}
expect /api/public/vacancies 200
expect /api/auth/me 401
# No --restart policy is set, so a crash shows as "not running"; the restart count and
# start time also catch a restart if a policy is ever added.
state=$(docker inspect -f '{{.State.Running}} {{.RestartCount}} {{.State.StartedAt}}' "$NAME")
[ "$state" = "true 0 $booted_at" ] ||
  fail "the API container did not stay up after the probes (running, restarts, started: $state; started at health time: $booted_at)"
echo "Container still running after the probes, 0 restarts"
echo "Image boot smoke: OK"
