#!/usr/bin/env bash
# test-check-job-source-credentials.sh — proves
# scripts/devops/check-job-source-credentials.sh goes RED on a missing secret
# and on a rejected credential, for all four services, WITHOUT calling any of
# the four live APIs.
#
# WHY OFFLINE: this test file runs on every push/PR via
# scripts/devops/tests/run-guard-tests.sh (wired into ci.yml — see that
# workflow's "Guard tests" step). One of the four services this guard checks
# (RapidAPI's JSearch) has a HARD 200-requests-per-MONTH cap on the free tier
# — a guard test that made one real call per PR would burn that quota in
# days and turn an unrelated PR red for a reason nobody touched. The other
# three do not have that specific cap, but calling third-party APIs from
# every PR run is a flake generator regardless (their outage/rate-limit is
# not this repo's CI's business) and this repo's own DevOps rule is "no
# unnecessary recurring CI calls to anything metered" (see
# .github/workflows/verify-job-source-credentials.yml's header — the guard
# it backs is workflow_dispatch-only for the identical reason).
#
# `curl` is replaced by a PATH shim (same technique as
# test-check-cloudflare-ips-freshness.sh) that recognizes the four real
# hostnames the guard calls and serves canned bodies/status codes from
# fixtures below — fixtures for the FAIL cases are verbatim copies of what
# the four real services actually returned to a deliberately-wrong
# credential when this guard was written (see the task's PR description for
# the live transcript); this is not a guess at their error shape.
#
# The redaction case is the one that matters most: it makes the curl SHIM
# ECHO THE REAL SECRET VALUE back on stderr (exactly what curl's own error
# text can do when a key is baked into the URL, e.g. Jooble's
# https://jooble.org/api/<key>), and then asserts the guard's own output
# does NOT contain that value anywhere. Proving "the guard fails on a bad
# key" is not enough on its own — this repo's hard requirement is "and never
# print it while doing so".
#
# UPDATED (task-fix-jsearch-search-v2, 2026-08-11): the first real
# post-merge run of the workflow this guard backs found the guard itself
# calling the wrong RapidAPI path (/search instead of /search-v2) — a VALID
# key got HTTP 404 "Endpoint '/search' does not exist", which the guard's
# report worded almost the same as a rejected key. Fixed in the guard
# script's rapidapi branch AND in parse_response()'s failure_label(), which
# now prefixes a 404 as "ENDPOINT NOT FOUND (not a credential problem)" and
# a 401/403 as "CREDENTIAL REJECTED" so the two stop being indistinguishable
# in the report. Both directions of THAT distinction are asserted below too
# (the "RapidAPI wrong path" and "RapidAPI bad key" cases), not just "it
# goes red" — a report that goes red for the right reason vs. the wrong
# reason is the entire lesson this fix exists to encode.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-job-source-credentials.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# ── fixture bodies ──────────────────────────────────────────────────────────

cat >"$WS/reed-ok.json" <<'EOF'
{"results":[{"jobId":1,"employerName":"Acme Corp","jobTitle":"Senior Developer","jobUrl":"https://www.reed.co.uk/jobs/1"}],"totalResults":1}
EOF

cat >"$WS/web3career-ok.json" <<'EOF'
["web3.career","Example metadata",[{"id":"example-1001","title":"Senior Engineer","company":"Acme Protocol"}]]
EOF

# Valid zero-result answers: each must be OK with records=0, not "no jobs array".
cat >"$WS/web3career-empty-dict.json" <<'EOF'
{"jobs":[]}
EOF

cat >"$WS/web3career-empty-nested.json" <<'EOF'
["web3.career","Example metadata",[]]
EOF

# A metadata list comes BEFORE the jobs list: the jobs list (dict elements)
# must be picked, not simply the first nested list.
cat >"$WS/web3career-meta-list-first.json" <<'EOF'
["web3.career",["tag-a","tag-b"],[{"id":"example-1002","title":"Protocol Engineer","company":"Acme Labs"},{"id":"example-1003","title":"Solidity Dev","company":"Acme Labs"}]]
EOF

cat >"$WS/web3career-401.json" <<'EOF'
{"error":"Invalid API token"}
EOF

cat >"$WS/findwork-ok.json" <<'EOF'
{"count":1,"next":null,"previous":null,"results":[{"id":51001,"role":"Senior Backend Engineer","company_name":"Acme Ltd"}]}
EOF

cat >"$WS/findwork-401.json" <<'EOF'
{"detail":"Invalid token."}
EOF

cat >"$WS/theirstack-ok.json" <<'EOF'
{"metadata":{"total_results":null},"data":[{"id":1,"job_title":"Senior Engineer","company":"Acme Corp","url":"https://example.test/1"}]}
EOF

cat >"$WS/theirstack-401.json" <<'EOF'
{"error":{"title":"Unauthorized","description":"Invalid API key"}}
EOF

cat >"$WS/jooble-echoes-key.json" <<'EOF'
{"totalCount":1,"jobs":[{"title":"Dev","company":"Acme Corp","link":"https://jooble.org/api/CAPTURE-LEAK-CANARY"}]}
EOF

cat >"$WS/jooble-ok.json" <<'EOF'
{"totalCount":1,"jobs":[{"title":"Backend Developer","location":"Berlin","company":"Acme Corp","link":"https://jooble.org/jdp/1","salary":"","source":"jooble"}]}
EOF

# Verbatim shape of what jooble.org actually returned to a garbage key when
# this guard was written: Cloudflare intercepts with an HTML bot-challenge
# page before Jooble's own API even sees the request, HTTP 403.
cat >"$WS/jooble-bad-key.html" <<'EOF'
<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue</body></html>
EOF

cat >"$WS/adzuna-ok.json" <<'EOF'
{"results":[{"title":"Java Developer","company":{"display_name":"Acme Corp"},"location":{"display_name":"Warsaw"}}],"count":42}
EOF

# Result has no company sub-object at all — the EURES-shaped case the task
# explicitly cares about: "returned N records" is still true, "does a record
# carry a company name" must independently read "no".
cat >"$WS/adzuna-ok-no-company.json" <<'EOF'
{"results":[{"title":"Java Developer","location":{"display_name":"Warsaw"}}],"count":42}
EOF

# Verbatim: what api.adzuna.com actually returned to a garbage app_id/app_key
# pair, HTTP 401.
cat >"$WS/adzuna-bad-key.json" <<'EOF'
{"doc":"https://api.adzuna.com/v1/doc","display":"Authorisation failed","__CLASS__":"Adzuna::API::Response::Exception","exception":"AUTH_FAIL"}
EOF

cat >"$WS/careerjet-ok.json" <<'EOF'
{"type":"JOBS","hits":10,"jobs":[{"title":"PHP Developer","company":"Acme Corp","locations":"Berlin"}]}
EOF

# Verbatim: what public.api.careerjet.net actually returned to a garbage
# affid (with a Referer header present), HTTP 401 — Careerjet has been
# steering this legacy endpoint towards its v4 API, so this exact message
# does not distinguish "wrong affid" from "endpoint closed to non-legacy
# accounts"; either way the guard must treat it as a failed credential, not
# a pass.
cat >"$WS/careerjet-bad-key.json" <<'EOF'
{"error":"The legacy Job Search API is only accessible for authenticated legacy users. Please use the new API (v4) instead: https://www.careerjet.com/partners/api","type":"ERROR"}
EOF

# A shape that DOES echo an affid back in its error text (Careerjet's real
# error for a missing affid does this: "Your Careerjet affiliate ID needs to
# be supplied..." — this fixture goes one step further and puts a
# recognizable value inline) — the redaction test below feeds this fixture
# while also making the affid env var equal that exact same string, so a
# leak would show up as a plain substring match.
cat >"$WS/careerjet-echoes-key.json" <<'EOF'
{"error":"Unknown affid: SECRET-AFFID-LEAK-CANARY","type":"ERROR"}
EOF

# CONFIRMED shape (task-fix-jsearch-response-shape, 2026-08-12): 'data' is an
# OBJECT, not the jobs array itself — the array is one level in, at
# data.jobs. This fixture also carries the two fields recorded in the guard
# script's own rapidapi-branch comment for later use (job_publisher,
# job_apply_is_direct), so a future reader of THIS fixture sees the same
# shape the guard's comment describes, not a stripped-down stand-in for it.
cat >"$WS/rapidapi-ok.json" <<'EOF'
{"status":"OK","request_id":"abc-123","parameters":{"query":"developer"},"data":{"jobs":[{"job_id":"jsearch-1","job_title":"Data Engineer","employer_name":"Acme Corp","employer_logo":null,"employer_website":"https://acme.example","job_publisher":"LinkedIn","job_employment_type":"FULLTIME","job_apply_link":"https://acme.example/apply","job_apply_is_direct":false,"job_country":"DE"}]}}
EOF

# Verbatim: what jsearch.p.rapidapi.com actually returned to a garbage
# x-rapidapi-key, HTTP 403 — the RapidAPI gateway itself rejects the key
# before the request is proxied to JSearch, which is also WHY this rejection
# does not consume any of the 200-requests-a-month quota (confirmed live).
cat >"$WS/rapidapi-bad-key.json" <<'EOF'
{"message":"You are not subscribed to this API."}
EOF

# Verbatim: what jsearch.p.rapidapi.com returned when this guard called the
# WRONG path (/search instead of /search-v2) with a perfectly VALID,
# subscribed key — task-fix-jsearch-search-v2's whole reason for existing.
# The gateway 404s a route it doesn't recognize independent of credential
# validity; a report that reads this the same as a rejected key sends
# whoever's on call to reissue a working key instead of fixing the URL,
# which is exactly what nearly happened here.
cat >"$WS/rapidapi-wrong-path.json" <<'EOF'
{"message":"Endpoint '/search' does not exist"}
EOF

# ── shape-mismatch fixtures (task-fix-credential-check-self-diagnosing,
# 2026-08-11) ────────────────────────────────────────────────────────────────
# Each of these is a plausible "the service renamed/restructured its response"
# body: valid JSON, HTTP 200, but not shaped the way this guard's parser
# expects (no 'jobs'/'results'/'data' array under the name it looks for, or —
# for careerjet — no recognizable 'type' field at all). The guard must still
# go red on every one of these AND now must also name the fields it actually
# found, so a human does not have to reproduce the request by hand to learn
# them. The distinctive values below (company names, job titles) exist ONLY
# to prove the guard prints field NAMES and never VALUES — see the
# --not-contains assertions on these fixtures further down.
cat >"$WS/jooble-shape-mismatch.json" <<'EOF'
{"totalCount":3,"vacancies":[{"job_title":"Senior Kotlin Engineer","employer":"NordicPay Ltd"}]}
EOF

cat >"$WS/adzuna-shape-mismatch.json" <<'EOF'
{"listings":[{"role":"Java Developer","org":"Acme Global Systems"}],"total":42}
EOF

cat >"$WS/careerjet-shape-mismatch.json" <<'EOF'
{"status":"success","postings":[{"position":"PHP Developer","employer_name":"Riverside Tech"}]}
EOF

# A hypothetical FUTURE surprise, kept as a guard even after the real shape
# was confirmed (task-fix-jsearch-response-shape, 2026-08-12): status=OK (so
# the guard's first check passes) but the array is at the TOP level under
# 'results' instead of nested at data.jobs — a different reshuffle than the
# one that actually happened, and the guard must catch this class too, not
# just the one already fixed.
cat >"$WS/rapidapi-shape-mismatch.json" <<'EOF'
{"status":"OK","request_id":"9f31-fixture","results":[{"job_title":"Data Engineer","company_name":"BrightWave Analytics"}]}
EOF

# Top level is not even a JSON object — a bare array. Proves shape_hint()'s
# non-dict branch, not just its "wrong key inside a dict" branch.
cat >"$WS/jooble-bare-array.json" <<'EOF'
[{"title":"Backend Developer","company":"Quantum Analytics"}]
EOF

# ── depth-walk fixtures (task-fix-credential-check-shape-depth, 2026-08-11;
# rapidapi-nested-level2 adjusted by task-fix-jsearch-response-shape,
# 2026-08-12) ─────────────────────────────────────────────────────────────────
# PR #512's shape_hint() only looked ONE level deep, and that shipped, ran for
# real, and reported exactly this against RapidAPI's actual /search-v2 body:
# `top-level fields: status, request_id, parameters, data; no top-level array
# field` — true (there is no field that IS an array at the top level) and
# still not the answer, because 'data' EXISTS as a top-level field and is an
# OBJECT with the real jobs array one level further inside it. That live
# report (via THIS guard's own shape_hint()) is what confirmed the real path
# is data.jobs — which check-job-source-credentials.sh's rapidapi branch now
# parses directly. That turns "an object with an array one level inside
# 'data' called jobs" from a hypothetical INTO the happy path (see
# rapidapi-ok.json above), so this fixture's array is now named 'listings'
# instead — still a genuine one-level-deep mismatch relative to the now-fixed
# expectation, exercising the same depth the original RapidAPI surprise did,
# under a name that is not the one the parser looks for.
cat >"$WS/rapidapi-nested-level2.json" <<'EOF'
{"status":"OK","request_id":"nested-l2","parameters":{"query":"developer"},"data":{"listings":[{"job_title":"Cloud Engineer","employer_name":"Helios Systems"}]}}
EOF

# Same idea, one level deeper still — proves the walk reaches MAX_SHAPE_DEPTH
# (3 dotted segments: data.meta.listings), not just one level past the top.
cat >"$WS/rapidapi-nested-level3.json" <<'EOF'
{"status":"OK","request_id":"nested-l3","parameters":{"query":"developer"},"data":{"meta":{"listings":[{"role":"Data Analyst","org_name":"Vertex Labs"}]}}}
EOF

# No array anywhere, at any depth the walk is willing to reach — the report
# must say so plainly rather than silently stopping at the top level again.
cat >"$WS/rapidapi-nested-none.json" <<'EOF'
{"status":"OK","request_id":"nested-none","parameters":{"query":"developer","country":"us"},"data":{"meta":{"total":0}}}
EOF

# The limiter test: a hundred top-level fields, none of them arrays. Proves
# the field-name list collapses to "… (+N more)" instead of dumping every
# name (and, transitively, every response this guard ever prints stays one
# line worth reading in a CI log, not a body dump). Generated, not hand-typed
# — python3 is already a hard dependency of this guard's own parser.
python3 -c "
import json
data = {f'field_{i:03d}': f'value_{i:03d}' for i in range(1, 101)}
print(json.dumps(data))
" >"$WS/rapidapi-hundred-keys.json"

: >"$WS/empty.txt"

# ── curl shim ────────────────────────────────────────────────────────────────
# Understands: -o <path> (capture target) and one arg starting with http(s)://
# (the request URL — for careerjet, the guard uses -G so the URL arg has no
# query string; matching on hostname substring is enough for all four).
read -r -d '' SHIM_BODY <<'SHIM' || true
#!/bin/sh
out=""
url=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then out="$a"; fi
  if [ "$prev" = "--data-urlencode" ]; then
    # Records what the guard actually sent, so a test can assert on it.
    [ -n "${SHIM_ARGS_FILE:-}" ] && printf '%s\n' "$a" >>"$SHIM_ARGS_FILE"
    # Echoes the value the way curl 8.x puts it on the wire: LOWERCASE hex,
    # '+' for a space (deliberately NOT the guard's own encoder). The
    # "shim matches real curl" case below pins this to curl's observed output.
    [ "${SHIM_ECHO_ENCODED:-0}" = "1" ] &&
      V="$a" python3 -c 'import os,re,sys,urllib.parse;k,_,v=os.environ["V"].partition("=");sys.stderr.write(k+"="+re.sub(r"%[0-9A-F]{2}",lambda m:m.group(0).lower(),urllib.parse.quote_plus(v,safe=""))+"\n")'
  fi
  case "$a" in http://*|https://*) url="$a" ;; esac
  prev="$a"
done
[ "${SHIM_ECHO_ENCODED:-0}" = "1" ] && { echo "curl: (7) Failed to connect to $url" >&2; exit 7; }

if [ "${SHIM_CURL_FAIL:-0}" = "1" ]; then
  # Simulates curl's OWN error text echoing back the request URL — which,
  # for Jooble, has the raw key baked into the path. This is what the
  # redaction test proves the guard scrubs before it can reach stdout.
  echo "curl: (7) Failed to connect to $url" >&2
  exit 7
fi

case "$url" in
  *jooble.org*) body="$SHIM_JOOBLE_BODY"; code="$SHIM_JOOBLE_CODE" ;;
  *adzuna.com*) body="$SHIM_ADZUNA_BODY"; code="$SHIM_ADZUNA_CODE" ;;
  *careerjet.net*) body="$SHIM_CAREERJET_BODY"; code="$SHIM_CAREERJET_CODE" ;;
  *rapidapi.com*) body="$SHIM_RAPIDAPI_BODY"; code="$SHIM_RAPIDAPI_CODE" ;;
  *reed.co.uk*) body="$SHIM_REED_BODY"; code="$SHIM_REED_CODE" ;;
  *theirstack.com*) body="$SHIM_THEIRSTACK_BODY"; code="$SHIM_THEIRSTACK_CODE" ;;
  *web3.career*) body="$SHIM_WEB3CAREER_BODY"; code="$SHIM_WEB3CAREER_CODE" ;;
  *findwork.dev*) body="$SHIM_FINDWORK_BODY"; code="$SHIM_FINDWORK_CODE" ;;
  *) echo "shim: unrecognized url: $url" >&2; exit 3 ;;
esac

[ -n "$out" ] || { echo "shim: no -o output path seen in args" >&2; exit 4; }
cat "$body" >"$out"
printf '%s' "$code"
SHIM
guard_test_shim "$WS" curl "$SHIM_BODY"

# run_jooble/adzuna/careerjet/rapidapi <secret-env-value-or-empty> <fixture> <code> [curl-fail]
run_jooble() {
  local key="$1" fixture="$2" code="$3" fail="${4:-0}"
  PATH="$WS/bin:$PATH" JOOBLE_API_KEY="$key" \
    SHIM_JOOBLE_BODY="$fixture" SHIM_JOOBLE_CODE="$code" SHIM_CURL_FAIL="$fail" \
    bash "$GUARD" jooble
}
run_adzuna() {
  local id="$1" key="$2" fixture="$3" code="$4"
  PATH="$WS/bin:$PATH" ADZUNA_APP_ID="$id" ADZUNA_APP_KEY="$key" \
    SHIM_ADZUNA_BODY="$fixture" SHIM_ADZUNA_CODE="$code" \
    bash "$GUARD" adzuna
}
run_careerjet() {
  local affid="$1" fixture="$2" code="$3" user_ip="${4:-}"
  PATH="$WS/bin:$PATH" CAREERJET_AFFID="$affid" CAREERJET_USER_IP="$user_ip" \
    SHIM_CAREERJET_BODY="$fixture" SHIM_CAREERJET_CODE="$code" \
    bash "$GUARD" careerjet
}
run_rapidapi() {
  local key="$1" fixture="$2" code="$3"
  PATH="$WS/bin:$PATH" RAPIDAPI_KEY="$key" \
    SHIM_RAPIDAPI_BODY="$fixture" SHIM_RAPIDAPI_CODE="$code" \
    bash "$GUARD" rapidapi
}

run_reed() {
  local key="$1" fixture="$2" code="$3"
  PATH="$WS/bin:$PATH" REED_API_KEY="$key" \
    SHIM_REED_BODY="$fixture" SHIM_REED_CODE="$code" \
    bash "$GUARD" reed
}
run_theirstack() {
  local key="$1" fixture="$2" code="$3"
  PATH="$WS/bin:$PATH" THEIRSTACK_API_KEY="$key" \
    SHIM_THEIRSTACK_BODY="$fixture" SHIM_THEIRSTACK_CODE="$code" \
    bash "$GUARD" theirstack
}
run_web3career() {
  local token="$1" fixture="$2" code="$3"
  PATH="$WS/bin:$PATH" WEB3CAREER_API_TOKEN="$token" \
    SHIM_WEB3CAREER_BODY="$fixture" SHIM_WEB3CAREER_CODE="$code" \
    bash "$GUARD" web3career
}
run_findwork() {
  local token="$1" fixture="$2" code="$3"
  PATH="$WS/bin:$PATH" FINDWORK_API_TOKEN="$token" \
    SHIM_FINDWORK_BODY="$fixture" SHIM_FINDWORK_CODE="$code" \
    bash "$GUARD" findwork
}
# run_careerjet_recording <args-file> <careerjet args...>: the shim appends
# every --data-urlencode value it receives to <args-file>.
run_careerjet_recording() {
  local file="$1"
  shift
  (export SHIM_ARGS_FILE="$file"; run_careerjet "$@")
}
# run_echo_encoded <run-fn> <args...>: the shim echoes every --data-urlencode
# value percent-encoded on stderr and fails like curl would.
run_echo_encoded() {
  (export SHIM_ECHO_ENCODED=1; "$@")
}
# run_jooble_capture <key> <fixture> <capture-dir>: the opt-in raw capture.
run_jooble_capture() {
  local key="$1" fixture="$2" dir="$3"
  PATH="$WS/bin:$PATH" JOOBLE_API_KEY="$key" CAPTURE_DIR="$dir" \
    SHIM_JOOBLE_BODY="$fixture" SHIM_JOOBLE_CODE=200 \
    bash "$GUARD" jooble
}
# capture_kept <dir>: the run kept the body byte-for-byte and its meta.
capture_kept() {
  run_jooble_capture "dummy-valid-key" "$WS/jooble-ok.json" "$1" &&
    cmp -s "$WS/jooble-ok.json" "$1/jooble.body" &&
    grep -qx 'http=200' "$1/jooble.meta" &&
    echo "capture files present"
}
# capture_refused <dir>: a body carrying the key leaves NO file behind.
capture_refused() {
  run_jooble_capture "CAPTURE-LEAK-CANARY" "$WS/jooble-echoes-key.json" "$1"
  local rc=$?
  [ ! -e "$1/jooble.body" ] && [ ! -e "$1/jooble.meta" ] && echo "no capture file"
  return "$rc"
}

echo "== test-check-job-source-credentials.sh =="
echo

# ── usage / unknown service ───────────────────────────────────────────────────
assert_red "no service argument -> red (not a silent success)" \
  --contains "Usage:" \
  -- bash "$GUARD"

assert_red "unknown service name -> red" \
  --contains "Usage:" \
  -- bash "$GUARD" indeed

# ── missing secret -> loud SKIP, non-zero, never a silent pass ────────────────
assert_red "JOOBLE_API_KEY unset -> SKIP, not a silent pass" \
  --contains "result:                 SKIP" \
  --contains "JOOBLE_API_KEY is not set" \
  -- run_jooble "" "$WS/jooble-ok.json" 200

assert_red "ADZUNA_APP_ID and ADZUNA_APP_KEY both unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "both not set" \
  -- run_adzuna "" "" "$WS/adzuna-ok.json" 200

assert_red "ADZUNA_APP_KEY alone unset -> SKIP (half a credential pair is not a credential)" \
  --contains "result:                 SKIP" \
  --contains "ADZUNA_APP_KEY is not set" \
  -- run_adzuna "some-id" "" "$WS/adzuna-ok.json" 200

assert_red "CAREERJET_AFFID unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "CAREERJET_AFFID is not set" \
  -- run_careerjet "" "$WS/careerjet-ok.json" 200

assert_red "RAPIDAPI_KEY unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "RAPIDAPI_KEY is not set" \
  -- run_rapidapi "" "$WS/rapidapi-ok.json" 200

assert_red "REED_API_KEY unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "REED_API_KEY is not set" \
  -- run_reed "" "$WS/reed-ok.json" 200

assert_red "THEIRSTACK_API_KEY unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "THEIRSTACK_API_KEY is not set" \
  -- run_theirstack "" "$WS/theirstack-ok.json" 200

assert_red "WEB3CAREER_API_TOKEN unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "WEB3CAREER_API_TOKEN is not set" \
  -- run_web3career "" "$WS/web3career-ok.json" 200

assert_red "FINDWORK_API_TOKEN unset -> SKIP" \
  --contains "result:                 SKIP" \
  --contains "FINDWORK_API_TOKEN is not set" \
  -- run_findwork "" "$WS/findwork-ok.json" 200

# ── positive: a working credential is reported OK with real counts ────────────
assert_green "Reed valid key -> OK, 1 record, employerName present" \
  --contains "result:                 OK" \
  --contains "records returned:       1" \
  --contains "company field present:  yes" \
  --contains "totalResults=1" \
  -- run_reed "dummy-valid-key" "$WS/reed-ok.json" 200

assert_green "TheirStack valid key -> OK, 1 record, company present" \
  --contains "result:                 OK" \
  --contains "records returned:       1" \
  --contains "company field present:  yes" \
  -- run_theirstack "dummy-valid-key" "$WS/theirstack-ok.json" 200

assert_red "TheirStack bad key (HTTP 401) -> red, labeled CREDENTIAL REJECTED" \
  --contains "result:                 FAIL" \
  --contains "CREDENTIAL REJECTED" \
  -- run_theirstack "dummy-bad-key" "$WS/theirstack-401.json" 401

assert_red "Reed: array renamed -> red, reports the real field names" \
  --contains "result:                 FAIL" \
  --contains "no 'results' array" \
  -- run_reed "dummy-key" "$WS/theirstack-ok.json" 200

# ── opt-in raw capture (CAPTURE_DIR): kept byte-for-byte, refused on a leak ──
assert_green "CAPTURE_DIR set -> the body is kept byte-for-byte with its HTTP code" \
  --contains "capture:                kept (sha256 " \
  --contains "capture files present" \
  -- capture_kept "$WS/cap-ok"

assert_green "CAPTURE_DIR set and the body carries the key -> nothing kept, key never printed" \
  --contains "capture:                REFUSED" \
  --contains "no capture file" \
  --not-contains "CAPTURE-LEAK-CANARY" \
  -- capture_refused "$WS/cap-leak"

assert_green "CAPTURE_DIR unset -> no capture line at all" \
  --not-contains "capture:" \
  -- run_jooble "dummy-valid-key" "$WS/jooble-ok.json" 200

assert_green "Jooble valid key -> OK, 1 record, company present" \
  --contains "result:                 OK" \
  --contains "records returned:       1" \
  --contains "company field present:  yes" \
  -- run_jooble "dummy-valid-key" "$WS/jooble-ok.json" 200

assert_green "Adzuna valid key -> OK, 1 record, company present" \
  --contains "result:                 OK" \
  --contains "records returned:       1" \
  --contains "company field present:  yes" \
  -- run_adzuna "dummy-id" "dummy-key" "$WS/adzuna-ok.json" 200

assert_green "Adzuna result WITHOUT a company sub-object -> OK but company=no (EURES-shaped case)" \
  --contains "result:                 OK" \
  --contains "company field present:  no" \
  -- run_adzuna "dummy-id" "dummy-key" "$WS/adzuna-ok-no-company.json" 200

assert_green "Careerjet valid affid -> OK, type=JOBS, company present" \
  --contains "result:                 OK" \
  --contains "company field present:  yes" \
  -- run_careerjet "dummy-affid" "$WS/careerjet-ok.json" 200

assert_green "RapidAPI JSearch valid key -> OK, status=OK, company present" \
  --contains "result:                 OK" \
  --contains "company field present:  yes" \
  -- run_rapidapi "dummy-key" "$WS/rapidapi-ok.json" 200

assert_green "Careerjet valid affid with custom CAREERJET_USER_IP -> OK" \
  --contains "result:                 OK" \
  --contains "company field present:  yes" \
  -- run_careerjet "dummy-affid" "$WS/careerjet-ok.json" 200 "198.51.100.25"

assert_green "Web3career valid token -> OK, 1 record, company present" \
  --contains "result:                 OK" \
  --contains "records returned:       1" \
  --contains "company field present:  yes" \
  -- run_web3career "dummy-valid-token" "$WS/web3career-ok.json" 200

assert_green "Web3career {\"jobs\": []} -> OK, records=0 (a valid empty result)" \
  --contains "result:                 OK" \
  --contains "records returned:       0" \
  --contains "company field present:  no" \
  -- run_web3career "dummy-valid-token" "$WS/web3career-empty-dict.json" 200

assert_green "Web3career empty nested jobs list -> OK, records=0" \
  --contains "result:                 OK" \
  --contains "records returned:       0" \
  -- run_web3career "dummy-valid-token" "$WS/web3career-empty-nested.json" 200

printf '[]\n' >"$WS/web3career-bare-empty.json"
assert_green "Web3career bare top-level [] -> OK, records=0" \
  --contains "result:                 OK" \
  --contains "records returned:       0" \
  -- run_web3career "dummy-valid-token" "$WS/web3career-bare-empty.json" 200

assert_green "Web3career metadata list before the jobs list -> picks the jobs list" \
  --contains "result:                 OK" \
  --contains "records returned:       2" \
  --contains "company field present:  yes" \
  -- run_web3career "dummy-valid-token" "$WS/web3career-meta-list-first.json" 200

# CAREERJET_USER_IP must actually be sent, not only accepted.
: >"$WS/careerjet-args.txt"
assert_green "Careerjet CAREERJET_USER_IP is sent as user_ip=" \
  --contains "result:                 OK" \
  -- run_careerjet_recording "$WS/careerjet-args.txt" "dummy-affid" "$WS/careerjet-ok.json" 200 "198.51.100.25"
assert_green "Careerjet args file records user_ip=198.51.100.25" \
  -- grep -qx 'user_ip=198.51.100.25' "$WS/careerjet-args.txt"

# SR-M-1: a secret sent via --data-urlencode travels percent-encoded; curl's
# error text can echo that form. Neither raw nor encoded may reach stdout.
# Pins the shim to curl's REAL wire form: `curl -G --data-urlencode
# "x=tok+en/with=chars a"` on curl 8.7.1 emits x=tok%2ben%2fwith%3dchars+a
# (lowercase hex, '+' for space). If the shim drifts from that, this fails.
assert_red "curl shim echoes curl's real encoding (lowercase hex, + for space)" \
  --contains "x=tok%2ben%2fwith%3dchars+a" \
  -- env PATH="$WS/bin:$PATH" SHIM_ECHO_ENCODED=1 curl -G "https://web3.career/api/v1" --data-urlencode "x=tok+en/with=chars a"

assert_red "Web3career token echoed in curl's wire encoding is redacted" \
  --contains "result:                 FAIL" \
  --contains "token=[REDACTED]" \
  --not-contains "tok+en/with=chars a" \
  --not-contains "tok%2ben%2fwith%3dchars+a" \
  --not-contains "tok%2Ben%2Fwith%3Dchars+a" \
  --not-contains "tok%2ben%2fwith%3dchars%20a" \
  --not-contains "tok%2Ben%2Fwith%3Dchars%20a" \
  -- run_echo_encoded run_web3career "tok+en/with=chars a" "$WS/web3career-ok.json" 200

# Glob metacharacters: redact() must match the secret LITERALLY. With an
# unquoted ${out//$v/...} the value below is a glob pattern that does not
# match its own text, and the raw key would be printed.
assert_red "secret with glob metacharacters (* ? [) is redacted literally" \
  --contains "result:                 FAIL" \
  --contains "REDACTED" \
  --not-contains "GLOB*KEY?[x]" \
  -- run_jooble "GLOB*KEY?[x]" "$WS/jooble-ok.json" 200 1

assert_red "Careerjet affid and CAREERJET_USER_IP echoed back are redacted" \
  --contains "result:                 FAIL" \
  --contains "user_ip=[REDACTED]" \
  --not-contains "198.51.100.25" \
  --not-contains "aff+id/secret x" \
  --not-contains "aff%2bid%2fsecret+x" \
  --not-contains "aff%2Bid%2Fsecret%20x" \
  -- run_echo_encoded run_careerjet "aff+id/secret x" "$WS/careerjet-ok.json" 200 "198.51.100.25"

assert_green "Findwork valid token -> OK, 1 record, company present" \
  --contains "result:                 OK" \
  --contains "records returned:       1" \
  --contains "company field present:  yes" \
  --contains "count=1" \
  -- run_findwork "dummy-valid-token" "$WS/findwork-ok.json" 200

# ── negative: THE CASE THAT MATTERS — a wrong credential must go red ──────────
# Every fixture below is a verbatim copy of what the real service returned to
# a deliberately-wrong credential (see this file's header).
assert_red "Jooble bad key (Cloudflare bot-challenge, HTTP 403) -> red" \
  --contains "result:                 FAIL" \
  --contains "http status:            403" \
  -- run_jooble "dummy-invalid-key" "$WS/jooble-bad-key.html" 403

assert_red "Adzuna bad app_id/app_key (HTTP 401, Authorisation failed) -> red" \
  --contains "result:                 FAIL" \
  --contains "Authorisation failed" \
  -- run_adzuna "bad-id" "bad-key" "$WS/adzuna-bad-key.json" 401

assert_red "Careerjet bad affid (HTTP 401) -> red" \
  --contains "result:                 FAIL" \
  --contains "legacy users" \
  -- run_careerjet "bad-affid" "$WS/careerjet-bad-key.json" 401

assert_red "Web3career bad token (HTTP 401) -> red, labeled CREDENTIAL REJECTED" \
  --contains "result:                 FAIL" \
  --contains "CREDENTIAL REJECTED" \
  -- run_web3career "dummy-bad-token" "$WS/web3career-401.json" 401

assert_red "Findwork bad token (HTTP 401) -> red, labeled CREDENTIAL REJECTED" \
  --contains "result:                 FAIL" \
  --contains "CREDENTIAL REJECTED" \
  -- run_findwork "dummy-bad-token" "$WS/findwork-401.json" 401

assert_red "RapidAPI bad key (HTTP 403, gateway rejects before proxying — no quota spent) -> red, labeled CREDENTIAL REJECTED" \
  --contains "result:                 FAIL" \
  --contains "not subscribed" \
  --contains "CREDENTIAL REJECTED" \
  --not-contains "ENDPOINT NOT FOUND" \
  -- run_rapidapi "bad-key" "$WS/rapidapi-bad-key.json" 403

# task-fix-jsearch-search-v2 regression case: a 404 (wrong path — this guard
# itself briefly shipped with /search instead of /search-v2, against a VALID
# key) must NOT be reported the same way as a rejected credential. This is
# the distinction that would have saved the "is the key even right?" detour.
assert_red "RapidAPI wrong path (HTTP 404, even with a valid key) -> red, labeled ENDPOINT NOT FOUND not a credential problem" \
  --contains "result:                 FAIL" \
  --contains "http status:            404" \
  --contains "ENDPOINT NOT FOUND" \
  --contains "does not exist" \
  --not-contains "CREDENTIAL REJECTED" \
  -- run_rapidapi "a-perfectly-valid-key" "$WS/rapidapi-wrong-path.json" 404

# ── HTTP 200 but not the documented shape (e.g. a challenge/HTML page slipping
# through with a 200) must never be treated as success ─────────────────────────
assert_red "HTTP 200 but body is not JSON at all -> red, never a silent pass" \
  --contains "result:                 FAIL" \
  --contains "not JSON" \
  -- run_jooble "dummy-key" "$WS/jooble-bad-key.html" 200

assert_red "HTTP 200 JSON but missing the documented envelope key -> red" \
  --contains "result:                 FAIL" \
  -- run_rapidapi "dummy-key" "$WS/empty.txt" 200

# ── shape diagnostics: on a mismatch, the report names the fields it ACTUALLY
# got — for every service, not just RapidAPI — and never their values ────────
# This is the behaviour task-fix-credential-check-self-diagnosing added: the
# old report said only "response has no 'jobs' array" and left "so what IS it
# called now" to a human re-running the request by hand. Every case below
# proves both halves: the guard still goes red (nothing here should ever
# start passing), AND the field names it found are now in the report, AND the
# values from those fields are not.
assert_red "Jooble: array renamed to 'vacancies' -> red, reports the real field names" \
  --contains "result:                 FAIL" \
  --contains "top-level fields: totalCount, vacancies" \
  --contains "first array found at 'vacancies'" \
  --contains "job_title, employer" \
  --not-contains "Senior Kotlin Engineer" \
  --not-contains "NordicPay Ltd" \
  -- run_jooble "dummy-key" "$WS/jooble-shape-mismatch.json" 200

assert_red "Adzuna: array renamed to 'listings' -> red, reports the real field names" \
  --contains "result:                 FAIL" \
  --contains "top-level fields: listings, total" \
  --contains "first array found at 'listings'" \
  --contains "role, org" \
  --not-contains "Java Developer" \
  --not-contains "Acme Global Systems" \
  -- run_adzuna "dummy-id" "dummy-key" "$WS/adzuna-shape-mismatch.json" 200

assert_red "Careerjet: no 'type' field at all -> red, reports the real field names" \
  --contains "result:                 FAIL" \
  --contains "top-level fields: status, postings" \
  --contains "first array found at 'postings'" \
  --contains "position, employer_name" \
  --not-contains "PHP Developer" \
  --not-contains "Riverside Tech" \
  -- run_careerjet "dummy-affid" "$WS/careerjet-shape-mismatch.json" 200

# The motivating case: status=OK, but the array is called 'results', not
# 'data'. This is precisely the kind of surprise that used to require a
# person to re-run the request by hand to learn.
assert_red "RapidAPI: status=OK but array renamed to 'results' -> red, reports the real field names" \
  --contains "result:                 FAIL" \
  --contains "top-level fields: status, request_id, results" \
  --contains "first array found at 'results'" \
  --contains "job_title, company_name" \
  --not-contains "Data Engineer" \
  --not-contains "BrightWave Analytics" \
  -- run_rapidapi "dummy-key" "$WS/rapidapi-shape-mismatch.json" 200

assert_red "top level is not even a JSON object (bare array) -> red, still reports field names, not values" \
  --contains "result:                 FAIL" \
  --contains "JSON array" \
  --contains "title, company" \
  --not-contains "Backend Developer" \
  --not-contains "Quantum Analytics" \
  -- run_jooble "dummy-key" "$WS/jooble-bare-array.json" 200

# ── depth walk: the array is not at the top level, and the report must say
# WHERE it actually is, not just that it isn't where expected
# (task-fix-credential-check-shape-depth, 2026-08-11) ─────────────────────────
# PR #512's flat, one-level shape_hint() shipped and immediately hit exactly
# this against the real RapidAPI response: a top-level 'data' field that
# EXISTS (so "no top-level array field" was the literal truth) but is an
# OBJECT, with the real jobs array nested inside IT. Every case below proves
# the walk finds an array that is NOT at the top level, names the DOTTED PATH
# to it (not just a bare field name), and still never prints a value.
#
# The first case's array is now called 'listings', not 'jobs' — after
# task-fix-jsearch-response-shape confirmed the real path is data.jobs and
# the parser was pointed at it, an array actually AT data.jobs is the happy
# path (see rapidapi-ok.json), not a mismatch to catch here.
assert_red "RapidAPI: array one level inside 'data', under an unexpected name -> red, path is 'data.listings'" \
  --contains "result:                 FAIL" \
  --contains "top-level fields: status, request_id, parameters, data" \
  --contains "first array found at 'data.listings'" \
  --contains "job_title, employer_name" \
  --not-contains "Cloud Engineer" \
  --not-contains "Helios Systems" \
  -- run_rapidapi "dummy-key" "$WS/rapidapi-nested-level2.json" 200

assert_red "RapidAPI: jobs array two levels inside 'data.meta' -> red, path is 'data.meta.listings'" \
  --contains "result:                 FAIL" \
  --contains "first array found at 'data.meta.listings'" \
  --contains "role, org_name" \
  --not-contains "Data Analyst" \
  --not-contains "Vertex Labs" \
  -- run_rapidapi "dummy-key" "$WS/rapidapi-nested-level3.json" 200

assert_red "RapidAPI: no array anywhere the walk reaches -> red, says so plainly (not silently top-level-only)" \
  --contains "result:                 FAIL" \
  --contains "top-level fields: status, request_id, parameters, data" \
  --contains "no array found within 3 levels" \
  -- run_rapidapi "dummy-key" "$WS/rapidapi-nested-none.json" 200

# The limiter: a hundred top-level fields, none of them arrays. The report
# must still be one line worth reading, not a 100-name dump — proves
# MAX_SHAPE_KEYS actually bites, independent of the char-count REASON
# truncation the earlier PR already had.
assert_red "RapidAPI: a hundred-field body -> red, field list collapses to '… (+N more)'" \
  --contains "result:                 FAIL" \
  --contains "field_001, field_002" \
  --contains "… (+88 more)" \
  --not-contains "field_100" \
  --not-contains "value_001" \
  -- run_rapidapi "dummy-key" "$WS/rapidapi-hundred-keys.json" 200

# ── curl itself cannot complete the request (network down, DNS, timeout) ──────
assert_red "curl transport failure -> red, not silently skipped" \
  --contains "result:                 FAIL" \
  --contains "could not complete the request" \
  -- run_jooble "dummy-key" "$WS/jooble-ok.json" 200 1

# ── THE REQUIREMENT THAT MATTERS MOST: secret values never reach stdout ───────
# The shim above, when SHIM_CURL_FAIL=1, echoes the REQUEST URL to stderr —
# which for Jooble contains the raw key (https://jooble.org/api/<key>). Proves
# do_curl()'s redact() actually strips it before the guard's own report is
# built, not just "the API didn't happen to echo it back this time".
assert_red "secret baked into the failing URL is REDACTED from the guard's own output" \
  --contains "result:                 FAIL" \
  --contains "REDACTED" \
  --not-contains "MOST-SECRET-VALUE-EVER" \
  -- run_jooble "MOST-SECRET-VALUE-EVER" "$WS/jooble-ok.json" 200 1

# A body that itself echoes a credential-shaped value back must also never
# surface it verbatim (belt-and-suspenders redaction on the parsed REASON,
# independent of the do_curl-level redaction proven above).
assert_red "secret echoed inside the response BODY is also never printed verbatim" \
  --contains "result:                 FAIL" \
  --not-contains "SECRET-AFFID-LEAK-CANARY" \
  -- run_careerjet "SECRET-AFFID-LEAK-CANARY" "$WS/careerjet-echoes-key.json" 401

guard_test_summary "test-check-job-source-credentials.sh"
