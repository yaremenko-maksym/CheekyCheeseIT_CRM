#!/usr/bin/env bash
# check-job-source-credentials.sh — proves five newly-provisioned job-board API
# credentials actually work, by making ONE minimal real request per service.
#
# Since task-audit-hardening F2 the scheduled credential check is the provider
# canary (apps/api/src/test/provider-canary, docs/runbooks/provider-canary.md). This
# script stays as the LOCAL fixture-capture tool (CAPTURE_DIR, read by
# apps/api/src/job-sourcing/providers/sources/__fixtures__/trim-keyed-captures.mjs).
# Careerjet is the exception to both: the canary does not call it, and the
# `careerjet` branch below calls the old affid endpoint, not the adapter's API.
#
# WHY (task-verify-job-source-credentials, 2026-08-11): the owner created five
# repo secrets (JOOBLE_API_KEY, ADZUNA_APP_ID, ADZUNA_APP_KEY, CAREERJET_AFFID,
# RAPIDAPI_KEY) and nobody had verified any of them actually authenticate. "The
# secret exists" and "the secret works" are different claims, and the only way
# to tell them apart is a real call to the real service.
#
# Usage:
#   check-job-source-credentials.sh <jooble|adzuna|careerjet|rapidapi|reed|theirstack|web3career|findwork>
#
# Reads credentials from env (never from argv, so they never appear in `ps`):
#   jooble     -> JOOBLE_API_KEY
#   adzuna     -> ADZUNA_APP_ID, ADZUNA_APP_KEY
#   careerjet  -> CAREERJET_AFFID, CAREERJET_USER_IP (optional)
#   rapidapi   -> RAPIDAPI_KEY
#   reed       -> REED_API_KEY
#   theirstack -> THEIRSTACK_API_KEY
#   web3career -> WEB3CAREER_API_TOKEN
#   findwork   -> FINDWORK_API_TOKEN
#
# Exit codes: 0 = verified working. 2 = required secret missing (loud skip,
# NOT a silent pass — see redact()/missing_secret() below). 1 = the service
# was reachable but rejected the credential, or returned something this
# script could not make sense of. Every one of these is "the workflow step
# should be considered red"; the workflow's continue-on-error steps rely on
# the exit code alone (the retired verify-job-source-credentials.yml; the
# scheduled check is now the provider canary, docs/runbooks/provider-canary.md)
# — the distinction between 1 and 2 is for a human reading the log, not for
# control flow.
#
# SECRET HYGIENE (hard requirement, not a nicety): the raw value of every
# credential this script reads is passed through redact() before it can reach
# stdout/stderr, on BOTH the success and failure paths, and BOTH curl's own
# error text (e.g. "could not connect to <url-with-key-in-it>") and the
# remote service's response body (some of these services put the offending
# key back in an error message). This is defence in depth: the code below
# also tries hard not to print raw bodies at all, preferring short,
# structured fields extracted by the python3 parser — but redact() runs
# regardless, so a mistake in the extraction logic cannot leak a key.
#
# Only chromium^H^H^H^H only curl + python3 + bash are used — both are on the
# ubuntu-latest runner with zero setup, and both are already required by the
# guard scripts this one sits next to (see e.g.
# check-cloudflare-ips-freshness.sh). No node/pnpm install for a script this
# small.
#
# Proven both directions (green AND red — including a fixture that echoes the
# secret back, to prove redact() actually holds) by
# scripts/devops/tests/test-check-job-source-credentials.sh, offline, via a
# curl PATH shim — see that file's header for why it cannot use the live
# services (this repo's own "no unnecessary recurring CI job" + RapidAPI's
# 200-requests-a-month hard cap; a per-PR guard-test run would burn that
# quota in days). The workflow this script backs is workflow_dispatch-only
# for the same reason — see the workflow file's own header.
set -u

SERVICE="${1:-}"

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/job-source-check-XXXXXX")"
trap 'rm -rf "$WORKDIR"' EXIT

usage() {
  echo "Usage: $(basename "$0") <jooble|adzuna|careerjet|rapidapi|reed|theirstack|web3career|findwork>" >&2
  exit 2
}

case "$SERVICE" in
  jooble | adzuna | careerjet | rapidapi | reed | theirstack | web3career | findwork) ;;
  *) usage ;;
esac

# redact <secret>... — reads stdin, replaces every non-empty argument with
# [REDACTED], writes to stdout. Applied to anything derived from a live HTTP
# exchange before it is used in a message this script prints — see the header.
redact() {
  local out
  out="$(cat)"
  local v
  for v in "$@"; do
    [ -n "$v" ] || continue
    # Quoted: an unquoted $v is a glob pattern, and a secret holding * [ ? would not match itself.
    out="${out//"$v"/[REDACTED]}"
  done
  printf '%s' "$out"
}

# report <service> <OK|FAIL|SKIP> <http_code> <count> <company:yes|no|-> <reason...>
# Prints a human section AND one machine-parseable "REPORT ..." line (the
# workflow's summary step greps for that line — see its own comments for why
# a single job with continue-on-error steps was chosen over one job per
# service). The reason is redacted by the caller before it ever reaches here.
report() {
  local svc="$1" result="$2" http="$3" count="$4" company="$5"
  shift 5
  local reason="$*"
  echo
  echo "== ${svc} =="
  echo "  result:                 ${result}"
  echo "  http status:            ${http}"
  echo "  records returned:       ${count}"
  echo "  company field present:  ${company}"
  if [ -n "$reason" ]; then
    echo "  reason:                 ${reason}"
  fi
  echo "REPORT service=${svc} result=${result} http=${http} count=${count} company=${company} reason=${reason}"
}

missing_secret() {
  local svc="$1"
  shift
  report "$svc" SKIP "-" "-" "-" "$*"
  exit 2
}

# do_curl <secret-to-redact...> -- <curl args...>
# Runs curl, capturing body + HTTP status code + stderr separately, and
# ALWAYS redacts every given secret out of stderr before it is readable by
# the rest of this script. Sets HTTP_CODE / CURL_EXIT / BODY_FILE / ERR_TEXT.
HTTP_CODE=""
CURL_EXIT=0
BODY_FILE=""
HDR_FILE=""
ERR_TEXT=""
do_curl() {
  local secrets=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    secrets+=("$1")
    shift
  done
  shift # drop --

  BODY_FILE="$WORKDIR/body-$$-$RANDOM"
  HDR_FILE="$WORKDIR/hdr-$$-$RANDOM"
  local err_file="$WORKDIR/err-$$-$RANDOM"

  # This script never sets -e itself, but do_curl is written defensively
  # anyway: capture curl's exit status explicitly rather than relying on it
  # propagating "correctly" through a command substitution under whatever
  # shell options happen to be active when this runs.
  local had_e=0
  case "$-" in *e*) had_e=1 ;; esac
  set +e
  HTTP_CODE="$(curl -sS --max-time 20 -D "$HDR_FILE" -o "$BODY_FILE" -w '%{http_code}' "$@" 2>"$err_file")"
  CURL_EXIT=$?
  [ "$had_e" = "1" ] && set -e

  ERR_TEXT="$(redact "${secrets[@]+"${secrets[@]}"}" <"$err_file")"

  # curl writes "000" (or nothing at all, on some failure modes) when it never
  # got an HTTP response at all — treat both the same: no code, no exchange.
  if [ "$CURL_EXIT" -ne 0 ] || [ -z "$HTTP_CODE" ] || [ "$HTTP_CODE" = "000" ]; then
    HTTP_CODE="${HTTP_CODE:-000}"
  fi
}

# parse_response <service> <http_code> <body_file>
# Shared python3 parser for all four response shapes. Emits exactly four
# lines (RESULT=/COUNT=/COMPANY=/REASON=) on stdout for the caller to read —
# never the raw body itself, and REASON is truncated + single-line so it is
# safe to fold into the one-line REPORT record above.
#
# SHAPE DIAGNOSTICS (task-fix-credential-check-self-diagnosing, 2026-08-11;
# deepened by task-fix-credential-check-shape-depth, 2026-08-11): when an
# HTTP-200 body parses as JSON but does not have the field/array this script
# was told to expect, every branch below used to say only "response has no
# 'X' array" — true, but it left the actual next step (what IS this service
# calling its array now?) to a human reading a screenshot. That is exactly
# what happened with RapidAPI twice in a row (see the git history of this
# file / PR #509 and #510): wrong path, then wrong parse assumption, each
# one costing a full round trip through a person. shape_hint() below closes
# that loop generically for all four services, not just RapidAPI — any one
# of them can rename or restructure its response on its own schedule.
#
# THE FIRST VERSION OF THIS ONLY LOOKED ONE LEVEL DEEP, AND THAT WAS NOT
# ENOUGH: it shipped (PR #512), ran for real, and RapidAPI's actual
# /search-v2 shape turned out to be `{"status":"OK","request_id":...,
# "parameters":{...},"data":{...}}` — a top-level 'data' field that EXISTS
# (so the flat scan's "is there a field literally called an array" check
# never even considered it missing) but is an OBJECT, with the real jobs
# array nested one level further inside it. The flat report read "no
# top-level array field" — true, and still useless, for the same reason the
# original "response has no 'jobs' array" was: it named what was missing
# without naming what was there instead, one level down. So shape_hint() now
# walks the body DEPTH-FIRST looking for the first array it can find, and
# reports the DOTTED PATH to it (e.g. `data.jobs`), not just a same-level
# field name — equally useful whether the array turns out to be top-level,
# one level down (today's RapidAPI case), or two. Two bounds keep this from
# becoming a body dump folded into a CI log on some future service's
# hundred-field envelope: MAX_SHAPE_DEPTH caps how many '.'-segments a
# reported path may have (three is enough to reach any nesting seen in these
# four APIs so far, and this script does not need to promise more), and
# MAX_SHAPE_KEYS caps how many field names any one field list shows before
# it collapses to "… (+N more)". Names only, never values, at every level:
# the field names are what the next fix needs, and the request-hygiene rule
# this script already follows (see redact()'s header) is "print the least
# that gets the point across", not "the response body is secret" — it
# usually isn't, but there is no reason to print more of it than a field
# list, however deep that list had to be found.
parse_response() {
  local svc="$1" http="$2" body="$3"
  python3 - "$svc" "$http" "$body" <<'PY'
import json
import sys

svc, http, path = sys.argv[1], sys.argv[2], sys.argv[3]

try:
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()
except OSError:
    raw = ""


def emit(result, count, company, reason):
    # 320, not the original 200: shape_hint() below can legitimately add a
    # field list (top-level names + one array's first-record names) to this
    # same string, and truncating THAT away would recreate the exact problem
    # this change exists to fix — a report that says "didn't match" without
    # saying what it got instead.
    reason = " ".join(str(reason or "").split())[:320]
    print(f"RESULT={result}")
    print(f"COUNT={count}")
    print(f"COMPANY={company}")
    print(f"REASON={reason}")


def first_reason(d):
    # Common "why did this fail" keys across these four APIs' error envelopes.
    for key in ("error", "display", "message", "Message", "exception", "errorMessage"):
        v = d.get(key)
        if v:
            return v
    return None


# How many '.'-segments a path shape_hint() reports may have — i.e. how many
# dict levels below the top it will descend into looking for an array. See
# the parse_response() comment above for why 3.
MAX_SHAPE_DEPTH = 3

# How many field names any one list in shape_hint()'s output may show before
# it collapses to "… (+N more)".
MAX_SHAPE_KEYS = 12


def _truncated_keys(keys):
    keys = list(keys)
    if not keys:
        return "(none)"
    if len(keys) <= MAX_SHAPE_KEYS:
        return ", ".join(keys)
    shown = ", ".join(keys[:MAX_SHAPE_KEYS])
    return f"{shown}, … (+{len(keys) - MAX_SHAPE_KEYS} more)"


# _find_array(node, path_parts, remaining_depth) — depth-first search for the
# first array reachable from `node` by descending through nested OBJECTS
# only (never through array elements — the first list found IS the answer,
# not a place to keep digging). `remaining_depth` is a budget, not a running
# total: it starts at MAX_SHAPE_DEPTH and is spent one unit per dict level
# descended into, so the longest path this can ever return has exactly
# MAX_SHAPE_DEPTH segments. Returns (dotted_path, the_list) or (None, None).
def _find_array(node, path_parts, remaining_depth):
    if not isinstance(node, dict) or remaining_depth <= 0:
        return None, None
    for k, v in node.items():
        parts = path_parts + [str(k)]
        if isinstance(v, list):
            return ".".join(parts), v
        if isinstance(v, dict):
            found_path, found_arr = _find_array(v, parts, remaining_depth - 1)
            if found_path is not None:
                return found_path, found_arr
    return None, None


# shape_hint(data) — see the parse_response() comment above for why this
# exists. Names only, never values, at any depth: the top-level field NAMES,
# and — for the first array _find_array() can reach within MAX_SHAPE_DEPTH
# levels — the DOTTED PATH to it plus the field NAMES of its first record.
# Handles a non-dict/non-list top level too (a bare string/number/null
# body), since "the shape changed" can mean the envelope itself stopped
# being an object.
def shape_hint(data):
    if isinstance(data, dict):
        parts = ["top-level fields: " + _truncated_keys(data.keys())]
        array_path, array_val = _find_array(data, [], MAX_SHAPE_DEPTH)
        if array_path is None:
            parts.append(f"no array found within {MAX_SHAPE_DEPTH} levels")
        elif not array_val:
            parts.append(f"array at '{array_path}' is empty")
        elif isinstance(array_val[0], dict):
            parts.append(
                f"first array found at '{array_path}', its first record's fields: "
                + _truncated_keys(array_val[0].keys())
            )
        else:
            parts.append(f"first array found at '{array_path}', but its first record is not an object")
        return "; ".join(parts)
    if isinstance(data, list):
        if not data:
            return "top level is a JSON array (empty)"
        if isinstance(data[0], dict):
            return "top level is a JSON array; first record's fields: " + _truncated_keys(data[0].keys())
        return "top level is a JSON array of non-object records"
    return f"top level is not a JSON object or array (type={type(data).__name__})"


# failure_label(http) — task-fix-jsearch-search-v2 (2026-08-11): a 404 and a
# 401/403 both used to land in the same generic "HTTP <code>: <reason>"
# bucket, and that cost real time once — this script's own RapidAPI request
# had the wrong PATH (/search instead of /search-v2), the gateway 404'd it
# with "Endpoint '/search' does not exist", and the report read close enough
# to a credential rejection that reissuing the key was the first instinct,
# not fixing the URL. A 404 from any of these four gateways means "this
# request does not map to a real route" — true independent of whether the
# credential is valid, wrong, or missing; a 401/403 means the gateway (or the
# service behind it) evaluated the credential and rejected it. Different
# causes, different fixes — so the REASON text now says which, up front, not
# just the bare HTTP code.
def failure_label(http_code):
    if http_code == "404":
        return "ENDPOINT NOT FOUND (not a credential problem — check the request path/config)"
    if http_code in ("401", "403"):
        return "CREDENTIAL REJECTED"
    return None


if http != "200":
    body_hint = raw.strip()
    reason = body_hint if body_hint else "empty response body"
    try:
        data = json.loads(raw)
        if isinstance(data, dict):
            reason = first_reason(data) or reason
    except (json.JSONDecodeError, TypeError):
        pass
    label = failure_label(http)
    if label:
        emit("FAIL", "-", "-", f"HTTP {http} — {label}: {reason}")
    else:
        emit("FAIL", "-", "-", f"HTTP {http}: {reason}")
    sys.exit(0)

try:
    data = json.loads(raw)
except json.JSONDecodeError:
    # HTTP 200 with a non-JSON body is exactly what a bot-challenge / captcha
    # / HTML error page looks like from here — never treat 200 as success
    # without a body shaped like the documented response.
    emit("FAIL", "-", "-", "HTTP 200 but the body is not JSON (bot-challenge page? wrong endpoint?)")
    sys.exit(0)

if svc == "web3career":
    # A jobs list is a list of dicts, or empty (a valid zero-result answer).
    def is_jobs(v):
        return isinstance(v, list) and all(isinstance(x, dict) for x in v)

    jobs = None
    if isinstance(data, list):
        nested = [el for el in data if is_jobs(el)]
        if nested:
            # Skip metadata lists (strings); prefer a non-empty jobs list.
            jobs = next((el for el in nested if el), nested[0])
        elif not data or any(isinstance(el, dict) and el.get("title") for el in data):
            jobs = data
    elif isinstance(data, dict):
        for key in ("jobs", "data"):
            if is_jobs(data.get(key)):
                jobs = data[key]
                break

    if not isinstance(jobs, list):
        base = first_reason(data) if isinstance(data, dict) else None
        base = base or "response has no jobs array"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)

    count = len(jobs)
    company = "yes" if jobs and isinstance(jobs[0], dict) and jobs[0].get("company") else "no"
    emit("OK", count, company, f"records={count}")

elif not isinstance(data, dict):
    emit("FAIL", "-", "-", f"HTTP 200 but the body is not a JSON object — {shape_hint(data)}")
    sys.exit(0)

elif svc == "jooble":
    jobs = data.get("jobs")
    if not isinstance(jobs, list):
        base = first_reason(data) or "response has no 'jobs' array"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    count = len(jobs)
    company = "yes" if jobs and isinstance(jobs[0], dict) and jobs[0].get("company") else "no"
    emit("OK", count, company, f"totalCount={data.get('totalCount', '?')}")

elif svc == "adzuna":
    results = data.get("results")
    if not isinstance(results, list):
        base = first_reason(data) or "response has no 'results' array"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    count = len(results)
    company = "no"
    if results and isinstance(results[0], dict):
        comp = results[0].get("company")
        if isinstance(comp, dict) and comp.get("display_name"):
            company = "yes"
    emit("OK", count, company, f"count={data.get('count', '?')}")

elif svc == "careerjet":
    if data.get("type") != "JOBS":
        base = first_reason(data) or f"type={data.get('type')!r} (expected JOBS)"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    jobs = data.get("jobs")
    if not isinstance(jobs, list):
        emit("FAIL", "-", "-", f"type=JOBS but no 'jobs' array — {shape_hint(data)}")
        sys.exit(0)
    count = len(jobs)
    company = "yes" if jobs and isinstance(jobs[0], dict) and jobs[0].get("company") else "no"
    emit("OK", count, company, f"hits={data.get('hits', '?')}")

elif svc == "rapidapi":
    # CONFIRMED against a live /search-v2 response (task-fix-jsearch-response-
    # shape, 2026-08-12, via this guard's own shape_hint(), which is exactly
    # the case it exists for): the top-level 'data' field is not the jobs
    # array itself — it is an OBJECT, and the array is one level further in,
    # at data.jobs. The company field really is 'employer_name' — the guess
    # this branch already made before ever seeing a live response — but the
    # PATH guessed alongside it (top-level 'data' being the array) was wrong,
    # and shape_hint() is what told us so instead of a screenshot.
    #
    # Two more fields confirmed present on each record, worth recording here
    # so nobody has to re-derive them from a live call:
    #   job_publisher       — the source board the listing came from (e.g.
    #                         "LinkedIn", "Indeed"). Answers whether direct
    #                         per-board access is worth pursuing: sample this
    #                         across enough real responses and see who's
    #                         actually represented before building anything
    #                         that assumes a specific publisher mix.
    #   job_apply_is_direct — whether job_apply_link goes straight to the
    #                         source posting or through an intermediary
    #                         (aggregator) page. Neither field is consumed by
    #                         this guard (it only reports OK/FAIL + a record
    #                         count + "does a company name show up"), but the
    #                         next thing built on top of this integration
    #                         will want both without re-discovering them.
    if data.get("status") != "OK":
        base = first_reason(data) or f"status={data.get('status')!r} (expected OK)"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    envelope = data.get("data")
    items = envelope.get("jobs") if isinstance(envelope, dict) else None
    if not isinstance(items, list):
        emit("FAIL", "-", "-", f"status=OK but no 'data.jobs' array — {shape_hint(data)}")
        sys.exit(0)
    count = len(items)
    company = "yes" if items and isinstance(items[0], dict) and items[0].get("employer_name") else "no"
    emit("OK", count, company, f"request_id={data.get('request_id', '?')}")

elif svc == "reed":
    results = data.get("results")
    if not isinstance(results, list):
        base = first_reason(data) or "response has no 'results' array"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    count = len(results)
    company = "yes" if results and isinstance(results[0], dict) and results[0].get("employerName") else "no"
    emit("OK", count, company, f"totalResults={data.get('totalResults', '?')}")

elif svc == "theirstack":
    items = data.get("data")
    if not isinstance(items, list):
        base = first_reason(data) or "response has no 'data' array"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    count = len(items)
    company = "yes" if items and isinstance(items[0], dict) and items[0].get("company") else "no"
    emit("OK", count, company, f"records={count}")

elif svc == "findwork":
    results = data.get("results")
    if not isinstance(results, list):
        base = first_reason(data) or "response has no 'results' array"
        emit("FAIL", "-", "-", f"{base} — {shape_hint(data)}")
        sys.exit(0)
    count = len(results)
    company = "yes" if results and isinstance(results[0], dict) and results[0].get("company_name") else "no"
    emit("OK", count, company, f"count={data.get('count', '?')}")

else:
    emit("FAIL", "-", "-", f"unknown service {svc!r} — parser was not taught its response shape")
PY
}

# capture_raw <service> <secret...>
# Opt-in (CAPTURE_DIR set): keeps the bytes of the ONE request this run made,
# for the fixture tooling (apps/api/src/job-sourcing/providers/sources/
# __fixtures__/README.md): the body as received, the response headers (their
# Date: is the fixture's fetchedAt), the HTTP code and the sha256 of the body.
# Never a second request. FAIL-CLOSED: if any secret appears in the body or
# the headers, nothing is kept and only that fact is printed (never the
# match). LOCAL USE ONLY: never set it in a workflow of this public
# repository (an artifact there is public, and responses carry third-party
# personal data); nothing of the response is ever printed to stdout.
capture_raw() {
  local svc="$1"
  shift
  [ -n "${CAPTURE_DIR:-}" ] || return 0
  mkdir -p "$CAPTURE_DIR"
  local v
  for v in "$@"; do
    [ -n "$v" ] || continue
    if grep -qF -- "$v" "$BODY_FILE" "$HDR_FILE"; then
      echo "  capture:                REFUSED (a credential appears in the response; nothing kept)"
      return 0
    fi
  done
  [ -f "$BODY_FILE" ] && cp "$BODY_FILE" "$CAPTURE_DIR/${svc}.body"
  # Only the Date: header is kept (it is the fixture's fetchedAt): never a
  # cookie, an account id or a rate-limit header.
  [ -f "$HDR_FILE" ] && { grep -i '^date:' "$HDR_FILE" || true; } >"$CAPTURE_DIR/${svc}.hdr"
  local digest="-"
  if [ -f "$BODY_FILE" ]; then
    digest="$(python3 -c 'import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$BODY_FILE")"
  fi
  printf 'http=%s\nsha256=%s\n' "$HTTP_CODE" "$digest" >"$CAPTURE_DIR/${svc}.meta"
  echo "  capture:                kept (sha256 ${digest})"
}

# run_service <service> <secret-for-redaction...> -- <curl args...>
# Wires do_curl -> parse_response -> report, and turns the parsed RESULT
# into this script's exit code.
run_service() {
  local svc="$1"
  shift
  local secrets=()
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    secrets+=("$1")
    shift
  done
  shift # drop --

  # A secret sent via --data-urlencode (Web3.career token, Careerjet affid /
  # user_ip) travels percent-encoded, and curl's error text or a response can
  # echo it back in that form — so every encoded form is redacted too. curl
  # 8.x itself writes LOWERCASE hex and '+' for a space (verified: curl 8.7.1
  # sends "tok+en a" as "tok%2ben+a"), other encoders write uppercase / %20,
  # so all four variants are covered. Passed to python3 through the
  # environment, never argv (argv is visible in ps).
  local v enc forms
  for v in "${secrets[@]+"${secrets[@]}"}"; do
    [ -n "$v" ] || continue
    forms="$(REDACT_VALUE="$v" python3 -c '
import os, re, urllib.parse
v = os.environ["REDACT_VALUE"]
low = lambda s: re.sub(r"%[0-9A-F]{2}", lambda m: m.group(0).lower(), s)
q, qp = urllib.parse.quote(v, safe=""), urllib.parse.quote_plus(v, safe="")
for f in dict.fromkeys((q, low(q), qp, low(qp))):
    if f != v:
        print(f)
')"
    while IFS= read -r enc; do
      [ -n "$enc" ] && secrets+=("$enc")
    done <<<"$forms"
  done

  do_curl "${secrets[@]+"${secrets[@]}"}" -- "$@"

  if [ "$CURL_EXIT" -ne 0 ] && [ "$HTTP_CODE" = "000" ]; then
    report "$svc" FAIL "$CURL_EXIT" "-" "-" "curl could not complete the request: ${ERR_TEXT:-no output}"
    exit 1
  fi

  local parsed
  parsed="$(parse_response "$svc" "$HTTP_CODE" "$BODY_FILE")"
  # Belt-and-suspenders: redact the secrets out of whatever the parser
  # extracted too, in case a response body ever echoes a key back inside a
  # field the parser surfaces as REASON.
  parsed="$(printf '%s' "$parsed" | redact "${secrets[@]+"${secrets[@]}"}")"

  local result count company reason
  result="$(printf '%s\n' "$parsed" | sed -n 's/^RESULT=//p')"
  count="$(printf '%s\n' "$parsed" | sed -n 's/^COUNT=//p')"
  company="$(printf '%s\n' "$parsed" | sed -n 's/^COMPANY=//p')"
  reason="$(printf '%s\n' "$parsed" | sed -n 's/^REASON=//p')"

  report "$svc" "$result" "$HTTP_CODE" "$count" "$company" "$reason"
  capture_raw "$svc" "${secrets[@]+"${secrets[@]}"}"
  [ "$result" = "OK" ]
}

case "$SERVICE" in
  jooble)
    [ -n "${JOOBLE_API_KEY:-}" ] || missing_secret jooble "JOOBLE_API_KEY is not set — this credential was never exercised this run."
    # CORRECTED 2026-08-11 (task-fix-jsearch-search-v2, an unrelated fix that
    # surfaced this): the very first version of this script called a bad key
    # "possibly a Cloudflare bot-challenge against the CI runner, not
    # necessarily the key" (see this script's own git history / PR #509),
    # because a garbage key returned an HTML "Just a moment..." challenge
    # page over HTTP 403. That reading turned out to be wrong: the FIRST real
    # run against a real GH Actions runner, with a VALID key, got a clean
    # HTTP 200 with real job data — no challenge at all. So the 403+challenge
    # page IS jooble.org's rejection for a bad key specifically (Cloudflare
    # fronting an auth failure, not fingerprinting the runner as a bot).
    # Recorded here so nobody re-inherits the original, disproven suspicion.
    run_service jooble "$JOOBLE_API_KEY" -- \
      -X POST "https://jooble.org/api/${JOOBLE_API_KEY}" \
      -H "Content-Type: application/json" \
      -H "User-Agent: Mozilla/5.0 (compatible; CheekyCheeseIT-CredCheck/1.0; +https://app.cheekycheese.tech)" \
      -d '{"keywords":"senior developer","location":"remote","page":1,"ResultOnPage":5}'
    ;;

  adzuna)
    if [ -z "${ADZUNA_APP_ID:-}" ] && [ -z "${ADZUNA_APP_KEY:-}" ]; then
      missing_secret adzuna "ADZUNA_APP_ID and ADZUNA_APP_KEY are both not set — this credential pair was never exercised this run."
    fi
    [ -n "${ADZUNA_APP_ID:-}" ] || missing_secret adzuna "ADZUNA_APP_ID is not set — this credential was never exercised this run."
    [ -n "${ADZUNA_APP_KEY:-}" ] || missing_secret adzuna "ADZUNA_APP_KEY is not set — this credential was never exercised this run."
    # Ukraine is not in Adzuna's country coverage; `pl` (Poland) is the
    # nearest covered market and doubles as a plausible real search for this
    # CRM's candidate pool. results_per_page=1: the cheapest non-empty call.
    run_service adzuna "$ADZUNA_APP_ID" "$ADZUNA_APP_KEY" -- \
      "https://api.adzuna.com/v1/api/jobs/pl/search/1?app_id=${ADZUNA_APP_ID}&app_key=${ADZUNA_APP_KEY}&results_per_page=1&what=developer&content-type=application/json"
    ;;

  careerjet)
    [ -n "${CAREERJET_AFFID:-}" ] || missing_secret careerjet "CAREERJET_AFFID is not set — this credential was never exercised this run."
    # public.api.careerjet.net only answers on plain HTTP (their host refuses
    # :443 outright — verified by hand, not an oversight here) and 403s any
    # request with no Referer at all, independent of affid validity, so both
    # are supplied to reach the affid check itself. See this script's own
    # test file / the workflow's header for what a currently-live response
    # looks like — Careerjet has been nudging this legacy endpoint towards
    # their v4/Basic-Auth API, so a FAIL here can mean "this affid was never
    # valid" OR "the legacy endpoint no longer accepts anyone"; the reason
    # text this script prints is the API's own message either way.
    # CAREERJET_USER_IP is optional; defaults to 203.0.113.10 when unset.
    user_ip="${CAREERJET_USER_IP:-203.0.113.10}"
    redact_secrets=("$CAREERJET_AFFID")
    if [ -n "${CAREERJET_USER_IP:-}" ]; then
      redact_secrets+=("$CAREERJET_USER_IP")
    fi
    run_service careerjet "${redact_secrets[@]}" -- \
      -H "Referer: https://app.cheekycheese.tech/jobs" \
      -G "http://public.api.careerjet.net/search" \
      --data-urlencode "affid=${CAREERJET_AFFID}" \
      --data-urlencode "keywords=developer" \
      --data-urlencode "location=Berlin" \
      --data-urlencode "locale_code=en_GB" \
      --data-urlencode "pagesize=1" \
      --data-urlencode "user_ip=${user_ip}" \
      --data-urlencode "user_agent=CheekyCheeseIT-CredCheck/1.0" \
      --data-urlencode "url=https://app.cheekycheese.tech/jobs"
    ;;

  rapidapi)
    [ -n "${RAPIDAPI_KEY:-}" ] || missing_secret rapidapi "RAPIDAPI_KEY is not set — this credential was never exercised this run."
    # ONE call. RapidAPI's free JSearch tier is capped at 200 requests per
    # MONTH, hard — see the workflow's own comment on this step for why that
    # number means this whole workflow stays workflow_dispatch-only forever.
    #
    # /search-v2, not /search (task-fix-jsearch-search-v2, 2026-08-11): the
    # endpoint is versioned IN THE PATH, and the plain /search path this
    # script used to call does not exist. The gateway checks the credential
    # BEFORE it checks the route: an invalid key 403s on /search AND on
    # /search-v2 alike (verified live — both say "You are not subscribed to
    # this API", no route ever gets evaluated), so that half of this bug was
    # never visible against a bad key. It only showed up against the real,
    # VALID key — which passed the auth check, reached route-matching, and
    # got "Endpoint '/search' does not exist" as a 404. That is exactly why
    # this read as "the key is broken" at first, when the key was the one
    # thing that was fine: a 404 route error and a 403 credential rejection
    # both used to land in this script's generic "non-200 -> FAIL" bucket —
    # see parse_response()'s http-code framing below, added for precisely
    # this reason. Params (query/num_pages/country/date_posted) match the
    # vendor's own dashboard example for this endpoint verbatim — search-v2
    # uses cursor pagination, not the old page= param.
    run_service rapidapi "$RAPIDAPI_KEY" -- \
      -H "x-rapidapi-key: ${RAPIDAPI_KEY}" \
      -H "x-rapidapi-host: jsearch.p.rapidapi.com" \
      "https://jsearch.p.rapidapi.com/search-v2?query=senior%20backend%20developer%20remote&num_pages=1&country=us&date_posted=week&work_from_home=true"
    ;;

  reed)
    [ -n "${REED_API_KEY:-}" ] || missing_secret reed "REED_API_KEY is not set — this credential was never exercised this run."
    # HTTP Basic: the key is the username, the password is empty (Reed's own
    # rule). `-u` keeps the key out of the URL; the base64 form is registered
    # for redaction too, because that is the form that travels.
    # resultsToTake=5: the smallest page that still shows the record shape.
    run_service reed "$REED_API_KEY" "$(printf '%s:' "$REED_API_KEY" | base64)" -- \
      -u "${REED_API_KEY}:" \
      -G "https://www.reed.co.uk/api/1.0/search" \
      --data-urlencode "keywords=senior developer" \
      --data-urlencode "resultsToTake=5" \
      --data-urlencode "resultsToSkip=0"
    ;;

  theirstack)
    [ -n "${THEIRSTACK_API_KEY:-}" ] || missing_secret theirstack "THEIRSTACK_API_KEY is not set — this credential was never exercised this run."
    # BILLED PER RETURNED RECORD (1 credit per job), so limit=3: at most three
    # credits. A posted-date filter is mandatory for the API. Bearer header,
    # never the URL.
    run_service theirstack "$THEIRSTACK_API_KEY" -- \
      -X POST "https://api.theirstack.com/v1/jobs/search" \
      -H "Authorization: Bearer ${THEIRSTACK_API_KEY}" \
      -H "Content-Type: application/json" \
      -H "Accept: application/json" \
      -d '{"page":0,"limit":3,"posted_at_max_age_days":7,"workplace_types_or":["remote"],"job_seniority_or":["senior"]}'
    ;;

  web3career)
    [ -n "${WEB3CAREER_API_TOKEN:-}" ] || missing_secret web3career "WEB3CAREER_API_TOKEN is not set — this credential was never exercised this run."
    # Web3.career (GET https://web3.career/api/v1): token query parameter.
    # limit=1: cheapest call.
    run_service web3career "$WEB3CAREER_API_TOKEN" -- \
      -G "https://web3.career/api/v1" \
      --data-urlencode "limit=1" \
      --data-urlencode "show_description=true" \
      --data-urlencode "token=${WEB3CAREER_API_TOKEN}"
    ;;

  findwork)
    [ -n "${FINDWORK_API_TOKEN:-}" ] || missing_secret findwork "FINDWORK_API_TOKEN is not set — this credential was never exercised this run."
    # Findwork (GET https://findwork.dev/api/jobs/): Authorization: Token <token> header.
    run_service findwork "$FINDWORK_API_TOKEN" -- \
      -H "Authorization: Token ${FINDWORK_API_TOKEN}" \
      "https://findwork.dev/api/jobs/"
    ;;
esac
