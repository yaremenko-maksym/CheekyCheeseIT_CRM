#!/usr/bin/env bash
# Guard tests for scripts/devops/check-post-deploy-smoke.py (audit F3).
#
# The smoke check runs on the runner after a deploy and looks at production
# from OUTSIDE, with no credentials. Here it runs against a local fixture
# server (lib/fake-smoke-origin.py) that serves a healthy site by default; each
# red case breaks exactly one thing and asserts the check notices it, each
# green case proves the check does not cry wolf on a variant that is fine.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SMOKE="$GUARD_DIR/check-post-deploy-smoke.py"
WS="$(guard_test_workspace)"
SRV_PID=""
cleanup() {
  [ -n "$SRV_PID" ] && kill "$SRV_PID" 2>/dev/null
  [ -n "$SRV_PID" ] && wait "$SRV_PID" 2>/dev/null
  rm -rf "$WS"
}
trap cleanup EXIT

# ── the healthy site ──────────────────────────────────────────────────────────
cat >"$WS/base.py" <<'PY'
import json, sys
crm_index = """<!doctype html>
<html lang="uk"><head><meta charset="UTF-8" /><title>CRM CheekyCheeseIT</title>
<link rel="icon" href="/favicon.ico" sizes="48x48" />
<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="manifest" href="/site.webmanifest" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link
  rel="stylesheet"
  href="https://fonts.googleapis.com/css2?family=Inter"
/>
<script type="module" crossorigin src="/assets/index-abc123.js"></script>
<link rel="modulepreload" crossorigin href="/assets/vendor-def456.js">
<link rel="stylesheet" crossorigin href="/assets/index-ghi789.css">
</head><body><div id="root"></div></body></html>"""
health = {"status": "ok", "timestamp": "2026-12-23T00:00:00Z",
          "commit": "abc1234def5678", "buildTime": "2026-12-23T00:00:00Z"}
routes = {
  "/landing/": {"status": 200, "type": "text/html; charset=utf-8",
    "body": "<!doctype html><html lang=\"en\" class=\"dark\"><head><title>CheekyCheeseIT — AI, EdTech, E-Commerce</title></head><body></body></html>"},
  "/": {"status": 200, "type": "text/html; charset=utf-8", "body": crm_index},
  "/api/health": {"status": 200, "type": "application/json; charset=utf-8", "body": json.dumps(health)},
  "/api/health/ready": {"status": 200, "type": "application/json; charset=utf-8", "body": json.dumps({"status": "ok"})},
  "/api/auth/me": {"status": 401, "type": "application/json; charset=utf-8",
    "body": json.dumps({"message": "Unauthorized", "statusCode": 401})},
  "/favicon.ico": {"status": 200, "type": "image/x-icon", "body": "ICO"},
  "/favicon.svg": {"status": 200, "type": "image/svg+xml", "body": "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"},
  "/apple-touch-icon.png": {"status": 200, "type": "image/png", "body": "PNG"},
  "/site.webmanifest": {"status": 200, "type": "application/manifest+json", "body": "{\"name\":\"CRM\"}"},
  "/assets/index-abc123.js": {"status": 200, "type": "application/javascript", "body": "console.log(1)"},
  "/assets/vendor-def456.js": {"status": 200, "type": "application/javascript", "body": "export{}"},
  "/assets/index-ghi789.css": {"status": 200, "type": "text/css", "body": "body{}"},
}
# argv[2] (optional) is a JSON patch: {path: route-or-null}. A route given as
# {"merge": {...}} is merged over the healthy route instead of replacing it.
patch = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
for path, route in patch.items():
    if route is None:
        routes.pop(path, None)
    elif "merge" in route:
        routes[path] = {**routes[path], **route["merge"]}
    else:
        routes[path] = route
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump(routes, f)
PY

routes() {
  local patch="${1:-}"
  [ -n "$patch" ] || patch='{}'
  python3 "$WS/base.py" "$WS/srv/routes.json" "$patch"
}

mkdir -p "$WS/srv"
routes
python3 "$LIB_DIR/fake-smoke-origin.py" --root "$WS/srv" --port-file "$WS/srv/port" \
  >"$WS/srv.log" 2>&1 &
SRV_PID=$!
i=0
while [ ! -s "$WS/srv/port" ] && [ "$i" -lt 100 ]; do
  sleep 0.05
  i=$((i + 1))
done
if [ ! -s "$WS/srv/port" ]; then
  echo "fixture server did not start:" >&2
  cat "$WS/srv.log" >&2
  exit 1
fi
BASE="http://127.0.0.1:$(cat "$WS/srv/port")"

# The route is passed without its leading slash: Git Bash on Windows rewrites
# a bare /path argument into a filesystem path before python sees it.
hits() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("/" + sys.argv[2], 0))' "$WS/srv/hits.json" "$1"; }
reset_hits() { rm -f "$WS/srv/hits.json"; }

# Runs the smoke check against the fixture server with fast polling. Extra
# VAR=value arguments override the defaults (env applies them left to right).
smoke() {
  env CRM_URL="$BASE" LANDING_URL="$BASE/landing/" EXPECTED_COMMIT=abc1234 \
    SMOKE_HEALTH_TRIES=3 SMOKE_HEALTH_INTERVAL=0 SMOKE_ALLOW_UNKNOWN_COMMIT= \
    "$@" python3 "$SMOKE"
}

# ── green: the healthy site passes ───────────────────────────────────────────
routes
assert_green "healthy site passes every check" \
  --contains "SMOKE_RESULT=pass" --contains "assets_checked=7" --contains "assets_external=1" \
  -- smoke
assert_green "health commit given as full sha prefix-matches a short EXPECTED_COMMIT" \
  -- smoke EXPECTED_COMMIT=abc1234def5678aa

# ── public pages ──────────────────────────────────────────────────────────────
routes '{"/landing/": {"merge": {"status": 500, "body": "SENTINEL_BODY_TEXT"}}}'
assert_red "landing answering 500 is red" \
  --contains "landing" --contains "SMOKE_RESULT=fail" --not-contains "SENTINEL_BODY_TEXT" -- smoke
routes '{"/landing/": {"merge": {"body": "<html><body>parked domain</body></html>"}}}'
assert_red "landing 200 without the stable marker is red" --contains "landing" -- smoke
routes '{"/landing/": {"merge": {"type": "text/plain"}}}'
assert_red "landing served as text/plain is red" --contains "landing" -- smoke
routes '{"/": {"merge": {"body": "<!doctype html><html><head><title>CRM CheekyCheeseIT</title></head><body>maintenance</body></html>"}}}'
assert_red "CRM shell without the #root mount point is red" --contains "crm_shell" -- smoke
routes '{"/landing/": {"status": 403, "type": "text/html", "body": "<html><title>Just a moment...</title></html>", "headers": {"cf-mitigated": "challenge"}}}'
assert_red "a Cloudflare challenge page is red with its own reason" \
  --contains "cloudflare_challenge" -- smoke

# ── health endpoint ───────────────────────────────────────────────────────────
routes '{"/api/health": {"merge": {"body": "{\"status\":\"ok\",\"commit\":\"0000000aaaa\"}"}}}'
reset_hits
assert_red "health reporting another commit is red" --contains "commit_mismatch" -- smoke
assert_green "a commit mismatch is polled exactly SMOKE_HEALTH_TRIES times" \
  -- test "$(hits api/health)" = "3"
routes '{"/api/health": {"merge": {"bodies": ["{\"status\":\"ok\",\"commit\":\"0000000aaaa\"}", "{\"status\":\"ok\",\"commit\":\"0000000aaaa\"}", "{\"status\":\"ok\",\"commit\":\"abc1234def\"}"]}}}'
reset_hits
assert_green "health that catches up within the tries is green (cache lag)" -- smoke
assert_green "the lagging health endpoint was really polled until it caught up" \
  -- test "$(hits api/health)" = "3"
routes '{"/api/health": {"merge": {"body": "{\"status\":\"degraded\",\"commit\":\"abc1234def\"}"}}}'
assert_red "health status other than ok is red" --contains "health" -- smoke
routes '{"/api/health": {"merge": {"status": 502, "type": "text/html", "body": "<html>bad gateway</html>"}}}'
assert_red "health answering 502 is red" --contains "health" -- smoke
routes '{"/api/health": {"merge": {"body": "{\"status\":\"ok\",\"commit\":\"unknown\"}"}}}'
assert_red "health commit 'unknown' is red on a normal deploy" --contains "commit_mismatch" -- smoke
assert_green "health commit 'unknown' is accepted when SMOKE_ALLOW_UNKNOWN_COMMIT=1 (rollback)" \
  -- smoke SMOKE_ALLOW_UNKNOWN_COMMIT=1

# ── readiness (database reachable) ────────────────────────────────────────────
routes '{"/api/health/ready": {"merge": {"status": 503, "body": "{\"status\":\"unavailable\"}"}}}'
assert_red "readiness answering 503 (database unreachable) is red" --contains "FAIL ready: http_503" -- smoke
routes '{"/api/health/ready": {"merge": {"body": "{\"status\":\"degraded\"}"}}}'
assert_red "readiness 200 with a status other than ok is red" --contains "FAIL ready: status_not_ok" -- smoke
routes '{"/api/health/ready": null}'
assert_red "a missing readiness route is red" --contains "FAIL ready: http_404" -- smoke

# ── protected route without a cookie ──────────────────────────────────────────
routes '{"/api/auth/me": {"merge": {"status": 200, "body": "{\"id\":1}"}}}'
assert_red "protected route answering 200 without a cookie is red" --contains "protected_401" -- smoke
routes '{"/api/auth/me": {"merge": {"type": "text/html", "body": "<!doctype html><html></html>"}}}'
assert_red "401 with an HTML body (no JSON envelope) is red" --contains "protected_401" -- smoke
routes '{"/api/auth/me": {"merge": {"body": "{\"error\":\"nope\"}"}}}'
assert_red "401 JSON without statusCode 401 + message is red" --contains "protected_401" -- smoke
routes '{"/api/auth/me": {"merge": {"status": 404, "body": "{\"message\":\"Not Found\",\"statusCode\":404}"}}}'
assert_red "protected route answering 404 is red" --contains "protected_401" -- smoke

# ── assets referenced by the served index.html ────────────────────────────────
routes '{"/assets/index-abc123.js": null}'
assert_red "a missing JS asset (404) is red" --contains "/assets/index-abc123.js" -- smoke
routes '{"/assets/vendor-def456.js": {"status": 200, "type": "text/html", "body": "<!doctype html><html><div id=\"root\"></div></html>"}}'
assert_red "SPA fallback HTML behind a .js URL is red" --contains "/assets/vendor-def456.js" -- smoke
routes '{"/assets/vendor-def456.js": {"merge": {"body": "<!DOCTYPE html><html></html>"}}}'
assert_red "an HTML body behind a .js URL is red even with a JS content type" \
  --contains "html_body" -- smoke
routes '{"/assets/index-ghi789.css": {"merge": {"type": "text/plain"}}}'
assert_red "a stylesheet with a non-CSS content type is red" --contains "/assets/index-ghi789.css" -- smoke
routes '{"/site.webmanifest": null}'
assert_red "a missing manifest is red" --contains "/site.webmanifest" -- smoke
routes '{"/favicon.svg": {"merge": {"type": "text/html"}}}'
assert_red "an icon served as HTML is red" --contains "/favicon.svg" -- smoke
routes '{"/": {"merge": {"body": "<!doctype html><html><head><title>CRM CheekyCheeseIT</title></head><body><div id=\"root\"></div></body></html>"}}}'
assert_red "an index.html with zero assets is red" --contains "zero_assets" -- smoke
routes '{"/": {"merge": {"body": "<!doctype html><html><head><title>CRM CheekyCheeseIT</title><link rel=\"icon\" href=\"/favicon.ico\"></head><body><div id=\"root\"></div></body></html>"}}}'
assert_red "an index.html with no script asset is red" --contains "no_script" -- smoke

# ── redirects: the final URL must stay on the requested scheme and host ──────
PORT="${BASE##*:}"
LANDING_OK='{"status": 200, "type": "text/html", "body": "<html><title>CheekyCheese</title></html>"}'
routes "{\"/landing/\": {\"status\": 302, \"type\": \"text/plain\", \"body\": \"\", \"headers\": {\"Location\": \"http://localhost:${PORT}/moved/\"}}, \"/moved/\": ${LANDING_OK}}"
assert_red "a redirect to another host is red even when that host answers 200" \
  --contains "FAIL landing: redirect_off_origin" -- smoke
routes "{\"/landing/\": {\"status\": 302, \"type\": \"text/plain\", \"body\": \"\", \"headers\": {\"Location\": \"/moved/\"}}, \"/moved/\": ${LANDING_OK}}"
assert_green "a redirect on the same scheme and host is green" -- smoke

# ── one wall-clock limit for the whole run ────────────────────────────────────
routes '{"/api/health": {"merge": {"body": "{\"status\":\"ok\",\"commit\":\"0000000aaaa\"}"}}}'
t0=$(date +%s)
assert_red "the wall-clock limit ends a long run with a FAIL (never a job timeout)" \
  --contains "FAIL deadline" --contains "SMOKE_RESULT=fail" \
  -- smoke SMOKE_DEADLINE=3 SMOKE_HEALTH_TRIES=100 SMOKE_HEALTH_INTERVAL=1
assert_green "the wall-clock limit really stopped the run early" -- test "$(($(date +%s) - t0))" -lt 20
assert_green "the default limit stays clearly under the smoke job's 10-minute timeout" \
  -- grep -q 'SMOKE_DEADLINE", "420"' "$SMOKE"

# ── configuration ─────────────────────────────────────────────────────────────
routes
assert_red "missing EXPECTED_COMMIT refuses to run" --contains "EXPECTED_COMMIT" \
  -- smoke EXPECTED_COMMIT=
assert_red "a non-hex EXPECTED_COMMIT refuses to run" --contains "EXPECTED_COMMIT" \
  -- smoke 'EXPECTED_COMMIT=abc1234;x'

# ── wiring: deploy.yml runs the smoke after a successful deploy ───────────────
# The smoke is worthless if the job that runs it is deleted or loses its
# guard condition; these cases fail the guard-test suite when that happens.
DEPLOY_YML="$REPO_ROOT/.github/workflows/deploy.yml"
# Every line the verdict or the alert reads, pinned verbatim: a changed,
# duplicated or deleted line is red (one mutated copy per pin below).
SMOKE_PINS=()
while IFS= read -r pin; do SMOKE_PINS+=("$pin"); done <<'PINS'
name: Post-deploy smoke
needs: [build, deploy]
if: ${{ needs.deploy.result == 'success' }}
timeout-minutes: 10
contents: read
EXPECTED_COMMIT: ${{ needs.build.outputs.image_tag }}
SMOKE_ALLOW_UNKNOWN_COMMIT: ${{ inputs.image_tag != '' && '1' || '' }}
run: python3 scripts/devops/check-post-deploy-smoke.py
runs-on: ubuntu-latest
permissions:
steps:
- name: Checkout (smoke script)
uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
- name: Smoke-check production from outside (no credentials)
env:
PINS
# Pins catch a changed, duplicated or deleted pinned line. An added line is red
# only when a forbid below matches it (each has a red case); any other added
# line passes this check.
# A step-level `if:` at the step-key indentation (8 spaces, as in deploy.yml):
# plain, quoted, spaced, or as the first key on the step's dash line.
SMOKE_IF_RX="^      [- ] [\"']?if[\"']?[ \\t]*:"
SMOKE_ARGS=(--job smoke \
    --anchor '^\s+run: python3 scripts/devops/check-post-deploy-smoke\.py\s*$' \
    --require '^    needs: \[[^]]*\bdeploy\b[^]]*\]' \
    --require "^    if: \\$\\{\\{ needs\\.deploy\\.result == 'success' \\}\\}" \
    --require '^      contents: read\s*$' \
    --require 'EXPECTED_COMMIT: \$\{\{ needs\.build\.outputs\.image_tag \}\}' \
    --require "SMOKE_ALLOW_UNKNOWN_COMMIT: \\$\\{\\{ inputs\\.image_tag != '' && '1' \\|\\| '' \\}\\}" \
    --require '^    timeout-minutes: 10\s*$' \
    --forbid '\bsecrets\b' \
    --top-forbid '\bsecrets\b' \
    --forbid '^    environment:' \
    --forbid '^      (issues|packages|pull-requests|id-token): write' \
    --forbid '^\s+continue-on-error:' \
    --forbid "$SMOKE_IF_RX" \
    --forbid '\|\|\s*true\b' \
    --forbid '\bset[ \t](?:[^\n;&|]*[ \t])?\+[a-zA-Z]*[eo]' \
    --forbid '^\s+shell:' \
    --forbid "^\\s+(-\\s+)?[\"']?(continue-on-error|shell)[\"']?\\s*:" \
    --forbid "[{,]\\s*[\"']?(continue-on-error|shell)[\"']?\\s*:" \
    --forbid '^\s*\?(\s|$)' \
    --forbid '\bexit 0\b')
for pin in "${SMOKE_PINS[@]}"; do SMOKE_ARGS+=(--require-line "$pin"); done
smoke_wiring() { python3 "$LIB_DIR/job-wiring.py" "$1" "${SMOKE_ARGS[@]}"; }
assert_green "deploy.yml wires the smoke job after deploy, credential-free" -- smoke_wiring "$DEPLOY_YML"

grep -v 'check-post-deploy-smoke.py' "$DEPLOY_YML" >"$WS/no-smoke.yml"
assert_red "wiring: a deploy.yml without the smoke step is red" --contains "no job runs" \
  -- smoke_wiring "$WS/no-smoke.yml"
sed "s/    if: \${{ needs.deploy.result == 'success' }}//" "$DEPLOY_YML" >"$WS/no-if.yml"
assert_red "wiring: a smoke job without its deploy-succeeded condition is red" \
  --contains "needs\\.deploy\\.result" -- smoke_wiring "$WS/no-if.yml"
python3 - "$DEPLOY_YML" "$WS/with-secret.yml" <<'PY'
import sys
s = open(sys.argv[1], encoding="utf-8").read()
s = s.replace("          SMOKE_ALLOW_UNKNOWN_COMMIT:", "          TOKEN: ${{ secrets.VPS_SSH_KEY }}\n          SMOKE_ALLOW_UNKNOWN_COMMIT:", 1)
open(sys.argv[2], "w", encoding="utf-8").write(s)
PY
assert_red "wiring: a smoke job handed a secret is red" --contains "secrets" \
  -- smoke_wiring "$WS/with-secret.yml"
# A top-level env after the jobs block reaches every job's steps, the smoke job's too.
{ cat "$DEPLOY_YML"; printf 'env:\n  TOKEN: ${{ secrets.VPS_SSH_KEY }}\n'; } >"$WS/top-env-secret.yml"
assert_red "wiring: a top-level env after the jobs block that uses a secret is red" \
  --contains "top level must not contain /\\bsecrets\\b" -- smoke_wiring "$WS/top-env-secret.yml"
sed "s/\${{ needs.build.outputs.image_tag }}/\${{ secrets['VPS_SSH_KEY'] }}/" "$DEPLOY_YML" >"$WS/bracket-secret.yml"
assert_red "wiring: a smoke job reading a secret by bracket access is red" \
  --contains "must not contain /\\bsecrets\\b" -- smoke_wiring "$WS/bracket-secret.yml"
{ cat "$DEPLOY_YML"; printf 'env:\n  ALL: ${{ toJSON(secrets) }}\n'; } >"$WS/top-tojson-secrets.yml"
assert_red "wiring: a top-level env with toJSON(secrets) is red" \
  --contains "top level must not contain /\\bsecrets\\b" -- smoke_wiring "$WS/top-tojson-secrets.yml"

sed "s/inputs.image_tag != '' \&\& '1'/'1'/" "$DEPLOY_YML" >"$WS/always-unknown.yml"
assert_red "wiring: a smoke that always accepts an unknown commit is red" \
  --contains "SMOKE_ALLOW_UNKNOWN_COMMIT" -- smoke_wiring "$WS/always-unknown.yml"
# One mutated copy per pinned line; each must be red on its own.
assert_green "every pinned line of the smoke job can be mutated on its own" \
  -- python3 "$LIB_DIR/mutate-line.py" "$DEPLOY_YML" smoke "$WS/smoke-pins" "${SMOKE_PINS[@]}"
i=0
for pin in "${SMOKE_PINS[@]}"; do
  i=$((i + 1))
  assert_red "wiring: pinned line changed: $pin" --contains "FAIL" \
    -- smoke_wiring "$WS/smoke-pins/$i.yml"
done

# A line ADDED to the smoke job that could turn a red run green: each is red.
# A copy that cannot be built prints so and returns 0, which fails assert_red.
add_smoke() {
  python3 "$LIB_DIR/insert-line.py" "$DEPLOY_YML" smoke "$WS/smoke-add.yml" "$@" ||
    { echo "could not build the copy"; return 0; }
  smoke_wiring "$WS/smoke-add.yml"
}
SMOKE_STEP="- name: Smoke-check production from outside (no credentials)"
assert_red "wiring: continue-on-error added to the smoke job is red" \
  -- add_smoke "timeout-minutes: 10" 0 "    continue-on-error: true"
assert_red "wiring: continue-on-error added to the smoke step is red" \
  -- add_smoke "$SMOKE_STEP" 0 "        continue-on-error: true"
assert_red "wiring: shell: added to the smoke step is red" \
  -- add_smoke "$SMOKE_STEP" 0 "        shell: bash {0}"
SMOKE_KEY_MSG="must not contain /^\\s+(-\\s+)?[\"']?(continue-on-error|shell)"
SMOKE_FLOW_MSG="must not contain /[{,]\\s*[\"']?(continue-on-error|shell)"
assert_red 'wiring: a quoted "continue-on-error": on the smoke step is red' --contains "$SMOKE_KEY_MSG" \
  -- add_smoke "$SMOKE_STEP" 0 '        "continue-on-error": true'
assert_red "wiring: a spaced 'shell :' on the smoke step is red" --contains "$SMOKE_KEY_MSG" \
  -- add_smoke "$SMOKE_STEP" 0 '        shell : bash {0}'
assert_red "wiring: a flow-style step with continue-on-error is red" --contains "$SMOKE_FLOW_MSG" \
  -- add_smoke "steps:" 0 '      - { run: "true", continue-on-error: true }'
assert_red "wiring: a flow-style step with shell, on its own line, is red" --contains "$SMOKE_FLOW_MSG" \
  -- add_smoke "steps:" 0 $'      -\n        { run: "true",\n          shell: bash }'
assert_red "wiring: a YAML complex key on the smoke step is red" --contains 'must not contain /^\s*\?(\s|$)/' \
  -- add_smoke "$SMOKE_STEP" 0 $'        ? continue-on-error\n        : true'
assert_red "wiring: set +o errexit in the smoke step is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +o errexit'
assert_red "wiring: set +xe in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +xe'
assert_red "wiring: set +u +e in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +u +e'
assert_red "wiring: set -o pipefail +e in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -o pipefail +e'
assert_red "wiring: set -u +o errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -u +o errexit'
assert_red "wiring: set +o errexit +x in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +o errexit +x'
assert_red "wiring: set -euo pipefail +e in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -euo pipefail +e'
assert_red "wiring: set -euo pipefail +o errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -euo pipefail +o errexit'
assert_red "wiring: set +xo errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +xo errexit'
assert_red "wiring: set +uo errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +uo errexit'
assert_red "wiring: set -x +uo errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -x +uo errexit'
assert_red "wiring: set +ox errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +ox errexit'
assert_red "wiring: set +ou errexit in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +ou errexit'
assert_red "wiring: set -ou nounset +e in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -ou nounset +e'
assert_red "wiring: set -ox pipefail +e in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set -ox pipefail +e'
assert_green "wiring: set +u in the smoke job stays green" \
  -- add_smoke "steps:" 0 '      - run: set +u'
assert_green "wiring: set -u in the smoke job stays green" \
  -- add_smoke "steps:" 0 '      - run: set -u'
assert_red "wiring: the rule is not anchored: set +e in an echo in the smoke job is red" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: echo "no set +e here"'
assert_green "wiring: set +x in the smoke job stays green" \
  -- add_smoke "steps:" 0 '      - run: set +x'
assert_red "wiring: set +o nounset in the smoke job is red (the rule is coarse on purpose)" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +o nounset'
assert_red "wiring: set +xo nounset in the smoke job is red (the rule is coarse on purpose)" --contains 'must not contain /\bset[ \t]' \
  -- add_smoke "steps:" 0 '      - run: set +xo nounset'
assert_green "wiring: set -o errexit in the smoke job stays green" \
  -- add_smoke "steps:" 0 '      - run: set -o errexit'
assert_green "wiring: set -euo pipefail and set +x in the smoke job stay green" \
  -- add_smoke "steps:" 0 $'      - run: |\n          set -euo pipefail\n          set +x'
IF_MSG="must not contain /$SMOKE_IF_RX/"
assert_red "wiring: a step-level if: on the smoke step is red" --contains "$IF_MSG" \
  -- add_smoke "$SMOKE_STEP" 0 "        if: false"
assert_red 'wiring: a step-level "if": on the smoke step is red' --contains "$IF_MSG" \
  -- add_smoke "$SMOKE_STEP" 0 '        "if": false'
assert_red "wiring: a step-level 'if': on the smoke step is red" --contains "$IF_MSG" \
  -- add_smoke "$SMOKE_STEP" 0 "        'if': false"
assert_red "wiring: a step-level 'if :' on the smoke step is red" --contains "$IF_MSG" \
  -- add_smoke "$SMOKE_STEP" 0 "        if : false"
assert_red "wiring: an if: as the first key of the smoke step is red" --contains "$IF_MSG" \
  -- add_smoke "$SMOKE_STEP" replace $'      - if: false\n        name: Smoke-check production from outside (no credentials)'
assert_red "wiring: environment: added to the smoke job is red" \
  --contains 'must not contain /^    environment:/' \
  -- add_smoke "timeout-minutes: 10" 0 "    environment: production"
assert_red "wiring: a write permission added to the smoke job is red" \
  --contains 'must not contain /^      (issues|packages|pull-requests|id-token): write/' \
  -- add_smoke "contents: read" 0 "      issues: write"
assert_red "wiring: set +e added to the smoke job is red" --contains 'must not contain /\bset[ \t](?:[^\n;&|]*[ \t])?\+[a-zA-Z]*[eo]/' \
  -- add_smoke "run: python3 scripts/devops/check-post-deploy-smoke.py" 0 \
  $'      - name: Extra\n        run: |\n          set +e\n          true'
assert_red "wiring: exit 0 added to the smoke job is red" --contains 'must not contain /\bexit 0\b/' \
  -- add_smoke "run: python3 scripts/devops/check-post-deploy-smoke.py" 0 \
  $'      - name: Extra\n        run: |\n          true\n          exit 0'
assert_red "wiring: || true on the smoke command is red" \
  -- add_smoke "run: python3 scripts/devops/check-post-deploy-smoke.py" replace \
  "        run: python3 scripts/devops/check-post-deploy-smoke.py || true"
assert_red "wiring: a command ending in || true added to the smoke job is red" \
  --contains 'must not contain /\|\|\s*true\b/' \
  -- add_smoke "run: python3 scripts/devops/check-post-deploy-smoke.py" 0 \
  $'      - name: Extra\n        run: false || true'

# Every line of the smoke job is guarded: the allow-list is empty.
printf '' >"$WS/smoke-allow.txt"
assert_green "every line of the smoke job is guarded (deleted, then changed)" \
  -- python3 "$LIB_DIR/wiring-walk.py" "$DEPLOY_YML" smoke "$WS/smoke-allow.txt" -- "${SMOKE_ARGS[@]}"
SMOKE_ARGS_LESS=()
for a in "${SMOKE_ARGS[@]}"; do [ "$a" = "runs-on: ubuntu-latest" ] && unset "SMOKE_ARGS_LESS[-1]" || SMOKE_ARGS_LESS+=("$a"); done
assert_red "walk: a smoke guard missing one pin is red" --contains "runs-on: ubuntu-latest" \
  -- python3 "$LIB_DIR/wiring-walk.py" "$DEPLOY_YML" smoke "$WS/smoke-allow.txt" -- "${SMOKE_ARGS_LESS[@]}"

guard_test_summary "check-post-deploy-smoke"
