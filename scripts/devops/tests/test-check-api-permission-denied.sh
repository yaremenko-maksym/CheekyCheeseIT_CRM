#!/usr/bin/env bash
# test-check-api-permission-denied.sh — proves the two readers of SQLSTATE 42501:
#   - the standing watch: scan-api-permission-denied.sh (ssh with its own pinned key) and
#     check-api-permission-denied.sh (the verdict over the API's privilege journal);
#   - the inline log scan and journal gate in deploy-stack-on-vps.sh.
# Each FIRES on a 42501, STAYS QUIET without one, goes RED when it cannot see, and never prints
# raw production text: this repository's Actions logs are PUBLIC.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-api-permission-denied.sh"
SCAN_SH="$GUARD_DIR/scan-api-permission-denied.sh"
DEPLOY_SCRIPT="$GUARD_DIR/deploy-stack-on-vps.sh"
WORKFLOW="$GUARD_DIR/../../.github/workflows/api-permission-denied-watch.yml"
COMPOSE="$GUARD_DIR/../../docker-compose.prod.yml"
REPORTER="$GUARD_DIR/../../apps/api/src/database/privilege-denied-reporter.ts"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

RE="$(bash "$GUARD" --print-pattern)"
CONTRACT_RE="$(bash "$GUARD" --print-contract-pattern)"

assert_exit_code() {
  local desc="$1" expected="$2" rc
  shift 2
  "$@" >/dev/null 2>&1
  rc=$?
  if [ "$rc" -eq "$expected" ]; then
    GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
    printf 'PASS  [code=%s] %s\n' "$expected" "$desc"
  else
    GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
    printf 'FAIL  [code!=%s] %s (got %s)\n' "$expected" "$desc" "$rc"
  fi
}

# ═══ 1. the verdict over the journal ════════════════════════════════════════════
minutes_ago() { date -u -d "$1 minutes ago" +%Y-%m-%dT%H:%M:%S.123Z 2>/dev/null || date -u -v-"$1"M +%Y-%m-%dT%H:%M:%S.123Z; }
hours_ago() { minutes_ago $(($1 * 60)); }
alive_line() { printf '{"ts":"%s","line":"writer alive"}\n' "$1"; }
journal_line() { printf '{"ts":"%s","line":"db_privilege_denied sqlstate=42501 table=%s ctx=%s"}\n' "$1" "$2" "${3:-pool}"; }
NOW="$(hours_ago 0)"
verdict() { env -u GITHUB_STEP_SUMMARY bash "$GUARD" <"$1"; }

mkdir "$WS/v"
{ alive_line "$(hours_ago 9)"; alive_line "$(minutes_ago 40)"; echo JOURNAL_READ; } >"$WS/v/clean"
{ journal_line "$(hours_ago 37)" users; alive_line "$NOW"; echo JOURNAL_READ; } >"$WS/v/old"
echo JOURNAL_READ >"$WS/v/never-written"
{ journal_line "$(hours_ago 37)" users; alive_line "$(minutes_ago 50)"; echo JOURNAL_READ; } >"$WS/v/mark-stale"
{ alive_line "$NOW" | tr -d '}'; echo JOURNAL_READ; } >"$WS/v/mark-cut"
{ journal_line "$(hours_ago 37)" users; journal_line "$(hours_ago 35)" vacancies; journal_line "$NOW" vacancies; journal_line "$NOW" unknown client; alive_line "$(hours_ago 2)"; echo JOURNAL_READ; } >"$WS/v/hit"
: >"$WS/v/nothing"
journal_line "$(hours_ago 37)" users >"$WS/v/no-marker"
echo KEY_NOT_PINNED >"$WS/v/not-pinned"
{ journal_line "$NOW" users; printf '{"ts":"20'; echo JOURNAL_READ; } >"$WS/v/cut-record"
{ echo; echo JOURNAL_READ; } >"$WS/v/empty-line"
{ echo 'DELETE FROM users -- jane.doe@example.com'; echo '::error::INJECTED'; echo JOURNAL_READ; } >"$WS/v/raw"
{ journal_line "$NOW" 'users;jane.doe@example.com'; echo JOURNAL_READ; } >"$WS/v/odd-table"
{ echo JOURNAL_READ; journal_line "$NOW" users; } >"$WS/v/marker-first"

assert_green "clean: a journal with fresh marks and no refusal" --contains "0 older record(s)" -- verdict "$WS/v/clean"
assert_green "clean: a refusal older than 36 hours is counted, not paged" \
  --contains "OK: the privilege journal was read to its end" --contains "1 older record(s)" --not-contains "HIT" -- verdict "$WS/v/old"
assert_red "HIT: refusals inside the window are grouped by table and context, the older one is left out" \
  --contains "HIT table=vacancies ctx=pool count=2 first=" --contains "HIT table=unknown ctx=client count=1" \
  --contains "last=$NOW" --not-contains "table=users" -- verdict "$WS/v/hit"
assert_exit_code "HIT: exit 1" 1 verdict "$WS/v/hit"
GITHUB_STEP_SUMMARY="$WS/v/summary" bash "$GUARD" <"$WS/v/hit" >/dev/null 2>&1
assert_green "HIT: the run summary names the table and the fix" -- \
  bash -c "grep -q 'HIT table=vacancies' '$WS/v/summary' && grep -q 'privilege manifest' '$WS/v/summary'"

for blind_case in never-written mark-stale mark-cut nothing no-marker not-pinned cut-record empty-line raw odd-table marker-first; do
  assert_exit_code "BLIND ($blind_case): exit 2, never 0 or 1" 2 verdict "$WS/v/$blind_case"
done
assert_red "BLIND: a journal nobody writes to is not a clean one" --contains "wrote no mark" --contains "the last one: none" -- verdict "$WS/v/never-written"
assert_red "BLIND: ...nor one the API stopped writing to; the last mark is named" \
  --contains "the last one: 20" --not-contains "OK:" -- verdict "$WS/v/mark-stale"
assert_red "BLIND: a key that is not pinned is named as the reason" --contains "not pinned with command=" -- verdict "$WS/v/not-pinned"
assert_red "BLIND: raw text is counted, not printed" \
  --contains "2 journal line(s) are not the record" --not-contains "jane.doe" --not-contains "INJECTED" --not-contains "DELETE" -- verdict "$WS/v/raw"
assert_red "BLIND: a table slot with other text in it is not printed" --not-contains "jane.doe" -- verdict "$WS/v/odd-table"
# A tool the verdict needs that fails must not read as "no record matched".
for broken in awk grep date; do
  mkdir -p "$WS/broken-$broken"
  printf '#!/bin/sh\nexit 3\n' >"$WS/broken-$broken/$broken"
  chmod +x "$WS/broken-$broken/$broken"
  assert_exit_code "BLIND: a failing $broken over a journal with a hit is blind, not clean" 2 \
    env -u GITHUB_STEP_SUMMARY PATH="$WS/broken-$broken:$PATH" bash "$GUARD" <"$WS/v/hit"
done

# The path is one value in four places, and the record is one format on both sides.
JOURNAL_DIR=/var/lib/crm-privilege-journal
assert_green "PATH: the API writes the journal into the mounted directory" -- \
  grep -F "PRIVILEGE_JOURNAL_PATH = '$JOURNAL_DIR/journal.jsonl'" "$REPORTER"
assert_green "PATH: docker-compose.prod.yml mounts that directory from the host" -- \
  grep -Fx "      - ./privilege-journal:$JOURNAL_DIR" "$COMPOSE"
assert_green "MARK: the API writes one every 15 minutes; the watch and the deploy want one from the last 45" -- \
  bash -c 'grep -qF "write('"'writer alive'"')" "$1" && grep -qF "PRIVILEGE_JOURNAL_MARK_MS = 15 * 60_000" "$1" && grep -qx "ALIVE_MINUTES=45" "$2" && grep -qF -e "-mmin -45" "$3"' _ "$REPORTER" "$GUARD" "$DEPLOY_SCRIPT"
assert_green "PATH: the deploy reads that file" -- grep -F "f=$JOURNAL_DIR/journal.jsonl;" "$DEPLOY_SCRIPT"

# ── the published interface: --print-pattern / --print-contract-pattern have a CONSUMER ──
# PR #1042 (the API side) reads these instead of copying the pattern. The literals are pinned
# so that changing a pattern is a deliberate act that also updates this test, the deploy copy
# and the other side, never a side effect of an edit elsewhere.
assert_green "published interface: --print-contract-pattern is exactly the anchored contract" \
  --contains '\[DatabasePrivilege\] db_privilege_denied.*sqlstate=42501' -- bash "$GUARD" --print-contract-pattern
assert_green "published interface: --print-pattern is exactly contract | permission denied | must be owner|superuser" \
  --contains '\[DatabasePrivilege\] db_privilege_denied.*sqlstate=42501|permission denied|must be (owner|superuser)' -- bash "$GUARD" --print-pattern
assert_green "published interface: ...and the two flags print one line each, nothing else" -- \
  bash -c "[ \"\$(bash '$GUARD' --print-pattern | wc -l | tr -d ' ')\" = 1 ] && [ \"\$(bash '$GUARD' --print-contract-pattern | wc -l | tr -d ' ')\" = 1 ]"

# ── the pattern itself ───────────────────────────────────────────────────────
pat_hits() { printf '%s\n' "$1" | grep -aEi -e "$RE" >/dev/null; }
assert_green "pattern: 'permission denied for table x'" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'ERROR permission denied for table x'"
assert_green "pattern: THE CONTRACT line the API's chokepoint emits (PR #1042)" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool'"
assert_green "pattern: ...whatever the field order after the first token" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits '[DatabasePrivilege] db_privilege_denied ctx=pool table=users sqlstate=42501'"
assert_red "pattern: a bare 'sqlstate=42501' is NOT the contract (too generic: a client can put it in a URL)" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'cron failed sqlstate=42501'"
assert_red "pattern: a JSON \"code\":\"42501\" alone is NOT matched either (narrowed on purpose)" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits '{\"code\":\"42501\"}'"
assert_red "pattern: #1042's diagnostic fragment db_sqlstate=42501 must NOT match (one failure, one contract line)" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'db_error db_sqlstate=42501 db_table=- db_constraint=- db_column=- db_message=- db_statement=\"select 1\"'"
assert_red "pattern: 'db_privilege_denied' with a DIFFERENT sqlstate (28P01) is not a 42501 contract line" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'db_privilege_denied sqlstate=28P01 table=unknown'"
# SR-M-9: the contract is anchored on the logger context, so user data echoed into another
# handler's message or log line cannot forge the primary pattern.
assert_red "SR-M-9: the contract token under ANOTHER logger context is not the contract (nor any hit)" -- \
  bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'ERROR [VacanciesRetentionCronService] db_privilege_denied sqlstate=42501 table=users ctx=pool'"
assert_red "SR-M-9: request data echoed into an unhandled-error message does not forge it" -- \
  bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'ERROR [ExceptionsHandler] Cannot parse GET /x?db_privilege_denied&sqlstate=42501'"
assert_green "contract regex is a subset of the full regex (everything contract is also a hit)" -- \
  bash -c "printf '%s\n' '[DatabasePrivilege] db_privilege_denied sqlstate=42501 table=x ctx=pool' | grep -aEi -e '$CONTRACT_RE' >/dev/null && printf '%s\n' '[DatabasePrivilege] db_privilege_denied sqlstate=42501 table=x ctx=pool' | grep -aEi -e '$RE' >/dev/null"
assert_red "contract regex does NOT match the belt-and-braces text (the two are distinguishable)" -- \
  bash -c "printf '%s\n' 'permission denied for table x' | grep -aEi -e '$CONTRACT_RE'"
assert_red "pattern: a bare number 42501 elsewhere (an id, a port) does NOT fire" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'processed 42501 rows'"
assert_red "pattern: the pool-listener's other codes (57P01, 28P01) do NOT fire" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'Postgres pool client error sqlstate=57P01: terminating connection'"
assert_red "pattern: the Drizzle wrapper message alone does NOT fire (why the API must log .cause)" -- bash -c "$(declare -f pat_hits); RE='$RE'; pat_hits 'Failed query: DELETE FROM telemetry_events WHERE ts < \$1'"

# ═══ 2. the real deploy block, against a fake docker ═══════════════════════════

guard_test_shim "$WS" docker '#!/usr/bin/env bash
case " $* " in
  # The deploy reads the privilege journal: run its REAL command, on the file the case supplies.
  *" exec "*)
    cmd="${!#}"
    sh -c "${cmd//\/var\/lib\/crm-privilege-journal\/journal.jsonl/${FAKE_JOURNAL:-/dev/null}}"
    exit $? ;;
  *" inspect "*) echo "${FAKE_STARTED_AT-0 2026-10-19T03:00:00.500000000Z 2026-10-19T03:00:01.000000000Z}"; exit 0 ;;
  *" ps "*)
    [ "${FAKE_DOCKER_MODE:-}" = "psnoise" ] && echo "Welcome to the VPS stray line on docker stdout"
    [ "${FAKE_DOCKER_MODE:-}" = "nocontainer" ] || echo "crm-api-1"
    exit 0 ;;
  *" logs "*)
    [ "${FAKE_DOCKER_MODE:-}" = "fail" ] && { echo "Error response from daemon: no such service" >&2; exit 1; }
    # The REAL `docker compose logs` shape: every line is prefixed `<service>-<n>  | `
    # and, with --timestamps, the RFC3339 time follows. (A first version of this shim
    # emitted bare lines, which is how a timestamp regex that never matched went
    # unnoticed: a test that builds its own input cannot discover what the producer emits.)
    { case "${FAKE_DOCKER_MODE:-}" in
      hit)   printf "%s\n" \
               "2026-10-19T03:00:01.000000001Z [Nest] 18  - 10/19/2026, 3:00:01 AM     LOG [HealthController] ok" \
               "2026-10-19T03:00:02.123456789Z [Nest] 18  - 10/19/2026, 3:00:02 AM   ERROR [VacanciesRetentionCronService] retention failed error: permission denied for table vacancy_applications" ;;
      # A log taken verbatim from a file (SR-H-7: records chunked by the Docker json-file driver).
      file)    cat "$FAKE_LOG_FILE" ;;
      # The contract TOKEN under a handler own context is not the contract (SR-M-9).
      ctx_other) printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [VacanciesRetentionCronService] db_privilege_denied sqlstate=42501 table=users ctx=pool" ;;
      # PR #1042: the contract line (one chokepoint) and the handler diagnostic fragment.
      contract)       printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool" ;;
      contract_dash)  printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=unknown ctx=client" ;;
      contract_off)   printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=we?ird?t ctx=pool" ;;
      contract_diag)  printf "%s\n" \
                        "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool" \
                        "2026-10-19T03:00:02.100000001Z [Nest] 18  - x   ERROR [DocumentAccessLogRetentionCronService] retention failed db_error db_sqlstate=42501 db_table=document_access_log db_constraint=- db_column=- db_message=\"permission denied for table document_access_log\" db_statement=\"delete from document_access_log\"" ;;
      contract_diag_quiet) printf "%s\n" \
                        "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool" \
                        "2026-10-19T03:00:02.100000001Z [Nest] 18  - x   ERROR [DocumentAccessLogRetentionCronService] retention failed db_error db_sqlstate=42501 db_table=- db_constraint=- db_column=- db_message=- db_statement=\"select 1\"" ;;
      diag_alone)     printf "%s\n" "2026-10-19T03:00:02.100000001Z [Nest] 18  - x   ERROR [DocumentAccessLogRetentionCronService] retention failed db_error db_sqlstate=42501 db_table=- db_constraint=- db_column=- db_message=- db_statement=\"select 1\"" ;;
      upper) printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [VacanciesRetentionCronService] error: PERMISSION DENIED for table public.vacancy_applications" ;;
      owner) printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [DocumentAccessLogRetentionCronService] error: must be owner of table document_access_log" ;;
      hostile) printf "%s\n" \
               "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [VacanciesRetentionCronService] DELETE FROM vacancy_applications WHERE email = \$1 params: jane.doe@example.com,+380501234567 ::error::INJECTED permission denied for table vacancy_applications" \
               "GET /x?q=permission%20denied token=SECRETVALUE123" ;;
      realfastify) awk "{print \"2026-10-19T03:00:01.000000001Z \" \$0}" "$REAL_FASTIFY_FILE" ;;
      realfastify_boom) awk "{print \"2026-10-19T03:00:01.000000001Z \" \$0}" "$REAL_FASTIFY_ALL" ;;
      realfastify_flood) for i in $(seq 1 30); do awk "{print \"2026-10-19T03:00:01.000000001Z \" \$0}" "$REAL_FASTIFY_FILE"; done
               printf "%s\n" "2026-10-19T03:00:09.000000001Z [Nest] 18  - x   ERROR [TelemetryRetentionCronService] retention failed sqlstate=42501: permission denied for table telemetry_events" ;;
      realfastify_flood_contract) for i in $(seq 1 30); do awk "{print \"2026-10-19T03:00:01.000000001Z \" \$0}" "$REAL_FASTIFY_FILE"; done
               printf "%s\n" "2026-10-19T03:00:09.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=telemetry_events ctx=pool" ;;
      textecho) printf "%s\n" "2026-10-19T03:00:09.000000001Z [Nest] 18  - x   ERROR [TelemetryRetentionCronService] retention failed: permission denied for table telemetry_events {\"level\":30,\"msg\":\"echoed by a client\"}" ;;
      evil)  printf "%s\n" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x   ERROR [VacanciesRetentionCronService] lookup for user input ERROR [EVIL-TOKEN-xyz-attacker-chosen-text] failed: permission denied for table \"jane_doe_example_com\"" ;;
      *)     printf "%s\n" "2026-10-19T03:00:01.000000001Z [Nest] 18  - 10/19/2026, 3:00:01 AM     LOG [HealthController] ok" "2026-10-19T03:00:02.000000001Z [Nest] 18  - x     LOG [Cron] retention pruned 0 rows" ;;
    esac; } | sed "s/^/api-1  | /"
    exit 0 ;;
esac
exit 0'

# ── SR-H-5: the REAL producer of request log lines ────────────────────────────
# lib/real-fastify-request-log.ts runs the repository's own createRedactingReqSerializer
# inside a real Fastify and injects real anonymous requests. It needs `pnpm install` (CI's
# guard_tests job does that); without it this FAILS LOUDLY rather than skipping: a skip
# here would quietly drop the regression for the exact forgery the deploy must survive.
# LOGSCAN_API_DIR points at an apps/api that has node_modules (worktrees without an install).
REAL_API_DIR="${LOGSCAN_API_DIR:-$GUARD_DIR/../../apps/api}"
REAL_TSX="$REAL_API_DIR/node_modules/.bin/tsx"
REAL_FASTIFY_ALL="$WS/real-fastify.all"
REAL_FASTIFY_FILE="$WS/real-fastify.forgeries"
if [ -x "$REAL_TSX" ] \
  && LOGSCAN_API_DIR="$REAL_API_DIR" "$REAL_TSX" "$SELF_DIR/lib/real-fastify-request-log.ts" >"$REAL_FASTIFY_ALL" 2>"$WS/real-fastify.err" \
  && [ -s "$REAL_FASTIFY_ALL" ]; then
  GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
  printf 'PASS  fixture: %s real Fastify log records generated by the repository serializer\n' "$(wc -l <"$REAL_FASTIFY_ALL" | tr -d ' ')"
else
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  fixture: could not generate the real Fastify records (needs `pnpm install`, or LOGSCAN_API_DIR): %s\n' "$(head -c 200 "$WS/real-fastify.err" 2>/dev/null)"
  : >"$REAL_FASTIFY_ALL"
fi
# The record that carries a GENUINE error message (the throwing route) is split out so
# "forgeries only" is a clean log and the genuine one stays detectable.
grep -v 'real_hit_from_a_handler' "$REAL_FASTIFY_ALL" >"$REAL_FASTIFY_FILE" || true
export REAL_FASTIFY_FILE REAL_FASTIFY_ALL

DEPLOY_BLOCK_OK=1
sed -n "/^PERMISSION_DENIED_RE='/,/^echo \"The log scan is/p" "$DEPLOY_SCRIPT" >"$WS/deploy-block.body"
[ -s "$WS/deploy-block.body" ] || DEPLOY_BLOCK_OK=0
{
  echo 'set -euo pipefail'
  echo 'DEPLOY_STARTED_AT=2026-10-19T03:00:00Z'
  cat "$WS/deploy-block.body"
  echo 'echo DEPLOY-CONTINUED'
} >"$WS/deploy-block.sh"

deploy_step() { ( cd "$WS" && PATH="$WS/bin:$PATH" FAKE_DOCKER_MODE="$1" bash "$WS/deploy-block.sh" ); }

assert_green "extraction: the deploy block was found" -- [ "$DEPLOY_BLOCK_OK" = 1 ]

# ── THE CONTRACT (PR #1042): db_privilege_denied sqlstate=42501 table=<T> ctx=<C> ──
assert_green "CONTRACT: in the deploy the contract line is REPORTED (warning, counted once) and NOT gating: the deploy continues" \
  --contains "::warning::[DatabasePrivilege] db_privilege_denied" --contains "appeared 1 time(s)" --contains "NOT gating" --contains "DEPLOY-CONTINUED" -- deploy_step contract
# ── THE JOURNAL (backlog 245): the channel a request cannot write, so the deploy gates on it ──
journal_deploy() { ( export FAKE_JOURNAL="$1"; deploy_step "$2" ); }
MARK="$(alive_line 2026-10-19T03:00:32.500Z)"
{ journal_line 2026-10-19T03:00:02.123Z users; echo "$MARK"; } >"$WS/journal-genuine"
{ journal_line 2026-10-19T02:59:59.999Z users; echo "$MARK"; } >"$WS/journal-old"
cat "$WS/journal-old" "$WS/journal-genuine" >"$WS/journal-both"
printf 'not a journal line\n' >"$WS/journal-odd"
# Empty, cut off inside the time, and a space at character 8: each sorts BEFORE the deploy start.
{ printf '\n{"ts":"20\n1234567 x\n'; journal_line 2026-10-19T02:59:59.999Z users; } >"$WS/journal-odd-low"
echo "$MARK" | tee "$WS/journal-clean" >>"$WS/journal-odd"
mkdir "$WS/journal-unreadable"
assert_red "JOURNAL: a genuine 42501 in the journal FAILS the deploy, with a clean log" \
  --contains "::error::the API was refused by Postgres (sqlstate 42501): 1 record(s)" --not-contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-genuine" clean
assert_green "JOURNAL: a FORGED contract line in the log with an empty journal does not fail the deploy" \
  --contains "NOT gating" --contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-clean" realfastify_flood_contract
old_container() { ( export FAKE_STARTED_AT="0 2026-10-19T03:00:30.500000000Z 2026-10-19T03:00:31.000000000Z"; journal_deploy "$1" clean ); }
no_start_time() { ( export FAKE_STARTED_AT=; journal_deploy "$WS/journal-clean" clean ); }
not_recreated() { ( export FAKE_STARTED_AT="0 2026-10-01T03:00:00.500000000Z 2026-10-01T03:00:01.000000000Z"; journal_deploy "$1" clean ); }
{ journal_line 2026-10-19T03:00:30.700Z users; echo "$MARK"; } >"$WS/journal-stopping"
journal_line 2026-10-19T03:00:31.500Z users >"$WS/journal-new-container"
assert_green "JOURNAL: an entry the OLD container wrote while this deploy ran does not fail it (the file outlives the container)" \
  --contains "gate passed" --contains "since 2026-10-19T03:00:31.000Z" --contains "DEPLOY-CONTINUED" -- old_container "$WS/journal-genuine"
assert_green "JOURNAL: ...nor one it wrote while it stopped, after the new container was created" \
  --contains "gate passed" --contains "DEPLOY-CONTINUED" -- old_container "$WS/journal-stopping"
assert_red "JOURNAL: ...and one the new container wrote in its first second does" \
  --contains "(sqlstate 42501): 1 record(s)" -- old_container "$WS/journal-new-container"
# Docker drops trailing zeros, so the start is given in its short forms too.
same_second() { ( export FAKE_STARTED_AT="0 2026-10-19T03:00:30.5Z $1"; journal_deploy "$2" clean ); }
{ journal_line 2026-10-19T03:00:31.200Z users; alive_line 2026-10-19T03:00:31.950Z; } >"$WS/journal-before-start"
{ journal_line 2026-10-19T03:00:31.920Z users; alive_line 2026-10-19T03:00:31.950Z; } >"$WS/journal-after-start"
for started in 2026-10-19T03:00:31.900123456Z 2026-10-19T03:00:31.9Z; do
  assert_green "JOURNAL ($started): a refusal of the same second BEFORE the start does not fail it, and the mark after it counts" \
    --contains "gate passed" --contains "since 2026-10-19T03:00:31.900Z" -- same_second "$started" "$WS/journal-before-start"
  assert_red "JOURNAL ($started): ...and one of the same second AFTER the start does" \
    --contains "(sqlstate 42501): 1 record(s)" -- same_second "$started" "$WS/journal-after-start"
done
assert_green "JOURNAL: a mark of the same second from BEFORE the start is the old container's: did not look" \
  --contains "DID NOT LOOK" --not-contains "gate passed" -- same_second 2026-10-19T03:00:31.96Z "$WS/journal-before-start"
assert_red "JOURNAL: a start at a full second, which Docker prints without a fraction" \
  --contains "(sqlstate 42501): 1 record(s)" -- same_second 2026-10-19T03:00:31Z "$WS/journal-before-start"
assert_green "JOURNAL: a container this deploy did not recreate: only entries since the deploy started count" \
  --contains "gate passed" --contains "since 2026-10-19T03:00:00.000Z" --contains "DEPLOY-CONTINUED" -- not_recreated "$WS/journal-old"
assert_red "JOURNAL: ...and an entry after that does fail it" --contains "(sqlstate 42501): 1 record(s)" -- not_recreated "$WS/journal-genuine"
assert_red "JOURNAL: a start time that cannot be read fails the deploy instead of passing unread" \
  --contains "could not read when the api container started" --not-contains "DEPLOY-CONTINUED" -- no_start_time
assert_green "JOURNAL: an entry from before this deploy does not fail it" \
  --contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-old" clean
assert_red "JOURNAL: ...and the old entry is not counted next to a new one" \
  --contains "(sqlstate 42501): 1 record(s)" -- journal_deploy "$WS/journal-both" clean
assert_green "JOURNAL: a line of an unknown shape is no refusal: a warning of its own, and never 'passed'" \
  --contains "::warning::1 line(s) in the privilege journal" --not-contains "gate passed" --contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-odd" clean
assert_green "JOURNAL: an empty line, a cut-off line and a line with a space at character 8 are all counted there" \
  --contains "::warning::3 line(s) in the privilege journal" --not-contains "gate passed" -- journal_deploy "$WS/journal-odd-low" clean
cat "$WS/journal-odd-low" "$WS/journal-genuine" >"$WS/journal-odd-and-genuine"
assert_red "JOURNAL: ...and they do not hide a refusal next to them" \
  --contains "(sqlstate 42501): 1 record(s)" -- journal_deploy "$WS/journal-odd-and-genuine" clean
assert_red "JOURNAL: a journal that cannot be read fails the deploy instead of passing unread" \
  --contains "privilege journal cannot be read or written" --not-contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-unreadable" clean
cp "$WS/journal-clean" "$WS/journal-readonly"
chmod 444 "$WS/journal-readonly"
if [ "$(id -u)" = 0 ]; then
  echo "SKIP  JOURNAL: read-only file (root can write to it anyway)"
else
  assert_red "JOURNAL: a journal the API cannot write to fails the deploy: it would stay empty for ever" \
    --contains "privilege journal cannot be read or written" --not-contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-readonly" clean
fi
restarted() { ( export FAKE_STARTED_AT="1 2026-10-19T03:00:10.500000000Z 2026-10-19T03:00:31.000000000Z"; journal_deploy "$1" clean ); }
{ journal_line 2026-10-19T03:00:20.000Z users; echo "$MARK"; } >"$WS/journal-before-crash"
assert_red "JOURNAL: a refusal the new container wrote before it crashed and restarted still fails the deploy" \
  --contains "(sqlstate 42501): 1 record(s)" -- restarted "$WS/journal-before-crash"
# No fresh mark of the running process: the gate did not look, says so, and lets the deploy (a rollback) through.
alive_line 2026-10-19T03:00:00.900Z >"$WS/journal-rollback"
: >"$WS/journal-never-written"
echo "$MARK" >"$WS/journal-stopped"
touch -t 202610190400 "$WS/journal-stopped"
for quiet in rollback never-written stopped absent; do
  assert_green "JOURNAL ($quiet): no mark of the running API is 'did not look', never 'passed'" \
    --contains "::warning::the 42501 gate DID NOT LOOK" --not-contains "gate passed" --contains "DEPLOY-CONTINUED" -- journal_deploy "$WS/journal-$quiet" clean
done
assert_green "JOURNAL: ...and with a mark it is 'passed'" --contains "gate passed" --not-contains "DID NOT LOOK" -- journal_deploy "$WS/journal-clean" clean

# python3 stand-in: runs the real one, or fails on demand (the filter must fail CLOSED).
guard_test_shim "$WS" python3 '#!/usr/bin/env bash
[ "${FAKE_PYTHON_FAIL:-}" = 1 ] && exit 1
# A broken shim or version-manager wrapper that reads stdin and exits 0 with NO output, or
# one that just copies its input: neither is the filter, and neither may read as "clean".
[ "${FAKE_PYTHON_EMPTY:-}" = 1 ] && { cat >/dev/null; exit 0; }
[ "${FAKE_PYTHON_CAT:-}" = 1 ] && { cat; exit 0; }
# SR-M-12: a filter that only does PART of the job. Invoked as python3 -c CODE COUNTFILE, so
# the count file is the third argument.
#   DROP30    drops level-30 records and the truncated record, claims one unparsed, but passes
#             a level-50 record through UNCHANGED (its req and reqId survive)
#   NOCOUNT   is the real filter but never reports the truncated record as unparsed
[ "${FAKE_PYTHON_DROP30:-}" = 1 ] && { grep -v "\"level\":30" | grep -v LOGSCAN_CANARY_CUT; printf 1 >"$3"; exit 0; }
if [ "${FAKE_PYTHON_NOCOUNT:-}" = 1 ]; then
  real0="$(PATH=/usr/bin:/usr/local/bin:/opt/homebrew/bin:/bin command -v python3)"
  "$real0" "$@"; rc=$?; printf 0 >"$3"; exit $rc
fi
real="$(PATH=/usr/bin:/usr/local/bin:/opt/homebrew/bin:/bin command -v python3)"
exec "$real" "$@"'

# ═══ SR-H-5: anonymous requests must not forge a hit in the deploy ═══
forged_unfiltered="$(grep -aEic -e "$RE" "$REAL_FASTIFY_FILE" || true)"
assert_green "SR-H-5 non-vacuity: the REAL Fastify records WOULD match the pattern unfiltered ($forged_unfiltered of them)" -- \
  bash -c "[ '${forged_unfiltered:-0}' -ge 4 ]"

assert_green "SR-H-5 DEPLOY: the same anonymous forgeries do not fail the deploy" \
  --contains "The log scan is report-only" --contains "DEPLOY-CONTINUED" -- deploy_step realfastify
# SR-H-10: a TEXT pattern (`permission denied`) can be forged by an anonymous request through
# any Nest text log line that carries decoded request data, so it may be REPORTED but must
# never be able to stop a release. Only the contract line gates the deploy.
assert_green "SR-H-5/SR-H-10 DEPLOY: a genuine error in a real level-50 record is REPORTED (1 other line), counted once, and does NOT gate the deploy" \
  --contains "1 other api log line(s)" --contains "NOT gating" --contains "DEPLOY-CONTINUED" -- deploy_step realfastify_boom
assert_green "SR-H-5/SR-H-10 DEPLOY: forgeries plus one text hit are reported with a count of exactly 1 and do not gate" \
  --contains "1 other api log line(s)" --contains "DEPLOY-CONTINUED" -- deploy_step realfastify_flood
assert_green "SR-H-5 DEPLOY: a genuine TEXT line that ends in an echoed {...} is NOT dropped" \
  --contains "1 other api log line(s)" -- deploy_step textecho
assert_green "SR-H-5 DEPLOY: forgeries plus one CONTRACT line are reported with a count of exactly 1 and do not gate" \
  --contains "appeared 1 time(s)" --contains "NOT gating" --contains "DEPLOY-CONTINUED" -- deploy_step realfastify_flood_contract

# The filter fails CLOSED: no python means "could not look", never "found nothing".
assert_red "SR-H-5 DEPLOY: a failing python filter fails the deploy instead of passing unread" \
  --contains "refusing to pass the 42501 check unread" --not-contains "DEPLOY-CONTINUED" -- \
  env FAKE_PYTHON_FAIL=1 bash -c "$(declare -f deploy_step); WS='$WS'; deploy_step clean"

# ═══ SR-H-7: Docker splits a log line over 16384 bytes and stamps EACH chunk ═══════════
# `docker compose logs --timestamps` therefore hands the filter a pino record with a second
# timestamp INSIDE it. Where it lands decides whether json.loads works, and the client
# chooses (pino doubles each escaped quote, so the byte count is theirs to tune). The old
# filter kept a record it could not parse, request data included. Here the record is the
# REAL serializer output in a REAL Fastify, padded so the URL's closing quote is at byte
# 16384, and the stamp goes right after it, between two JSON tokens.
with_file() { FAKE_LOG_FILE="$1"; export FAKE_LOG_FILE; shift; "$@"; }
make_long() { LOGSCAN_LONG_PAD="$2" LOGSCAN_LONG_ROUTE="$1" LOGSCAN_API_DIR="$REAL_API_DIR" "$REAL_TSX" "$SELF_DIR/lib/real-fastify-request-log.ts" 2>/dev/null; }
url_end() { python3 -I -c 'import sys;s=sys.stdin.read().rstrip("\n");i=s.index("\"url\":\"")+7;print(s.index("\"",i)+1)'; }
not_json() { python3 -I -c 'import json,sys
t=open(sys.argv[1]).read().rstrip("\n").split(" ",1)[1]
try:
    json.loads(t)
except ValueError:
    sys.exit(0)
sys.exit(1)' "$1"; }
is_json() { python3 -I -c 'import json,sys
json.loads(open(sys.argv[1]).read().rstrip("\n").split(" ",1)[1])' "$1"; }
long_record() { # <route> <selector> -> the real record whose url ends at byte 16384, on stdout
  local route="$1" sel="$2"
  # ONE node process measures and builds (LOGSCAN_LONG_URL_END), so the pid, which precedes the
  # url in the record, is the same for both. The assertions below stay the independent check.
  LOGSCAN_LONG_URL_END=16384 make_long "$route" 0 | grep -m1 -- "$sel"
}
build_long() { # <route> <selector>
  local route="$1" sel="$2" rec
  rec="$(long_record "$route" "$sel")"
  if [ -z "$rec" ]; then : >"$WS/long-$route.json"; return 0; fi
  printf '%s\n' "$rec" >"$WS/long-$route.json"
  printf '%s' "$rec" | url_end >"$WS/long-$route.idx" 2>/dev/null
  python3 -I - "$WS/long-$route.json" "$WS/long-$route.split" "$WS/long-$route.cut" "$WS/long-$route.nosplit" <<'PYEOF'
import sys
rec = open(sys.argv[1], encoding="utf-8").read().rstrip("\n")
first, rest = rec[:16384], rec[16384:]
lead = "2026-10-19T03:00:01.000000001Z "
stamp = "2026-10-19T03:00:02.123456789Z "
open(sys.argv[2], "w").write(lead + first + stamp + rest + "\n")  # the Docker shape
open(sys.argv[3], "w").write(lead + first + "\n")                 # only the first chunk
open(sys.argv[4], "w").write(lead + rec + "\n")                   # control: no split
PYEOF
}
if [ -s "$REAL_FASTIFY_ALL" ]; then
  echo "  building the >16 KB records with the real serializer (a few seconds)"
  build_long health '"msg":"incoming request"'
  build_long boom '"level":50'
fi

for route in health boom; do
  assert_green "SR-H-7 fixture ($route): the real record's url ends exactly at byte 16384" -- \
    bash -c "[ \"\$(cat '$WS/long-$route.idx' 2>/dev/null)\" = 16384 ]"
  assert_green "SR-H-7 fixture ($route): the split record is NOT valid JSON (the exact input the old filter kept)" -- not_json "$WS/long-$route.split"
  assert_green "SR-H-7 fixture ($route): ...while the same record unsplit IS valid JSON" -- is_json "$WS/long-$route.nosplit"
done
# The offset must not depend on the pid. pino writes "pid":<n> BEFORE the url, so a fixture that
# measured in one process and built in another landed on byte 16385 whenever the two pids differed
# in digit count (found when an unrelated PR shifted the job's pid counter across 9999 -> 10000;
# main was green only because its counter sat elsewhere). Each start value below makes consecutive
# node processes straddle a digit boundary at a different spot (a run may spend one or two pids).
pid_straddle_url_end() { # <counter start>
  printf '%s' "$1" >"$WS/pid.counter"
  FORCE_PID_FILE="$WS/pid.counter" NODE_OPTIONS="--require $SELF_DIR/lib/force-pid.cjs" long_record boom '"level":50' | url_end 2>/dev/null
}
for start in 9996 9997 9998 99996 99997 99998; do
  assert_green "SR-H-7 fixture is pid-independent: pids straddling a digit boundary (counter at $start) still end the url at byte 16384" -- \
    bash -c "[ \"\$($(declare -f make_long long_record url_end pid_straddle_url_end); WS='$WS'; SELF_DIR='$SELF_DIR'; REAL_API_DIR='$REAL_API_DIR'; REAL_TSX='$REAL_TSX'; pid_straddle_url_end $start)\" = 16384 ]"
done

assert_green "SR-H-7 non-vacuity: unfiltered, the split health record matches the CONTRACT (a keep-what-you-cannot-parse filter would publish it)" -- \
  bash -c "grep -aEiq -e '$CONTRACT_RE' '$WS/long-health.split'"

# ── health: a level-30 record. Dropped from the TEXT, before json.loads is even tried ───
assert_green "SR-H-7 DEPLOY: the chunked level-30 record does not fail the deploy" \
  --contains "The log scan is report-only" --contains "DEPLOY-CONTINUED" -- with_file "$WS/long-health.split" deploy_step file

# ── boom: a REAL level-50 500. Stamps stripped and re-parsed: the genuine error stays, the
#    forged hostname goes ───────────────────────────────────────────────────────────────
assert_green "SR-H-7 DEPLOY: ...the same record gives exactly ONE reported line in the deploy (the genuine one), not two, and does not gate" \
  --contains "1 other api log line(s)" --contains "DEPLOY-CONTINUED" -- with_file "$WS/long-boom.split" deploy_step file

# ── cut: only the first chunk, a level-50 pino record that cannot be parsed at all ───────
assert_green "SR-H-7 DEPLOY: an unparseable pino-looking record is dropped and counted, never kept, and the deploy is not failed by it" \
  --contains "::warning::1 pino-looking api log record(s) could not be parsed" --contains "DEPLOY-CONTINUED" -- with_file "$WS/long-boom.cut" deploy_step file

# ── the same through the REAL Docker json-file driver, when this machine has one ────────
# A skip is printed as SKIP, never as a pass; the synthetic stamp above always runs.
DOCKER_IMG=""
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  for c in debian:bookworm-slim alpine:latest busybox:latest ubuntu:24.04; do
    if docker image inspect "$c" >/dev/null 2>&1; then DOCKER_IMG="$c"; break; fi
  done
fi
if [ -n "$DOCKER_IMG" ] && [ -s "$WS/long-health.json" ]; then
  for route in health boom; do
    echo "  docker: throwaway container ($DOCKER_IMG) writes the $route record; reading it back with --timestamps"
    cname="logscan-chunk-$$-$route"
    docker run --name "$cname" -v "$WS:/d:ro" "$DOCKER_IMG" cat "/d/long-$route.json" >/dev/null 2>&1
    docker logs --timestamps "$cname" >"$WS/long-$route.docker" 2>/dev/null
    docker rm -f "$cname" >/dev/null 2>&1
    assert_green "SR-H-7 REAL DOCKER ($route): the json-file driver put a SECOND timestamp inside the record" -- \
      python3 -I -c 'import re,sys;t=open(sys.argv[1]).read();sys.exit(0 if len(re.findall(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z ",t))>=2 else 1)' "$WS/long-$route.docker"
    assert_green "SR-H-7 REAL DOCKER ($route): ...and that record is not valid JSON as delivered" -- not_json "$WS/long-$route.docker"
  done
  assert_green "SR-H-7 REAL DOCKER: ...and does not fail the deploy gate" \
    --contains "DEPLOY-CONTINUED" -- with_file "$WS/long-health.docker" deploy_step file
else
  echo "SKIP  SR-H-7 REAL DOCKER: no running docker or no local debian/alpine/busybox/ubuntu image (the synthetic stamp at byte 16384 above still ran)"
fi

# ═══ SR-M-8: the canary. A python3 that exits 0 and prints nothing, or just copies its input,
#     must never turn a genuine hit into "clean" ══════════════════════════════════════════════
deploy_py() { ( export "$1=1"; deploy_step "$2" ); }
assert_red "SR-M-8 DEPLOY: an empty-output python3 fails the deploy instead of passing a genuine hit" \
  --contains "canary check failed" --not-contains "DEPLOY-CONTINUED" -- deploy_py FAKE_PYTHON_EMPTY contract
assert_red "SR-M-8 DEPLOY: a copy-input python3 fails the deploy too" \
  --contains "canary check failed" --not-contains "DEPLOY-CONTINUED" -- deploy_py FAKE_PYTHON_CAT contract

# ═══ SR-M-12: a filter that only does PART of the job must not pass the canary ═════════════
# A python3 that drops level 30 but leaves a level-50 record untouched (its req and reqId
# survive) used to pass, because the keep-canary had no req to strip. It now has one, the
# exact stripped output is required, and a truncated canary must be dropped AND counted.
assert_red "SR-M-12 DEPLOY: ...and fails the deploy" \
  --contains "canary check failed" --not-contains "DEPLOY-CONTINUED" -- deploy_py FAKE_PYTHON_DROP30 contract
assert_red "SR-M-12 DEPLOY: ...and fails the deploy" \
  --contains "canary check failed" --not-contains "DEPLOY-CONTINUED" -- deploy_py FAKE_PYTHON_NOCOUNT contract

# ═══ SR-M-11: a hostile LINE must not blind the scan ════════════════════════════════════════
# 5000 digits after "level": made int() raise OUTSIDE the try, and a 200000-deep array raised
# RecursionError, which `except ValueError` did not catch. Both gave BLIND, and a stranger can
# put either in a log line (SR-H-10), so a stranger could switch the watch off.
# Truncated (no closing brace), so it can never parse: deterministic across Python versions.
printf '2026-10-19T03:00:01.000000001Z {"level":%s\n' "$(head -c 5000 /dev/zero | tr '\0' 7)" >"$WS/bigdigits.log"
# Closed, so it is valid JSON with a huge integer: whether it parses depends on the Python
# version (3.11+ refuses more than 4300 digits). Either way it must not blind the scan.
printf '2026-10-19T03:00:01.000000001Z {"level":%s}\n' "$(head -c 5000 /dev/zero | tr '\0' 7)" >"$WS/bigdigits-closed.log"
{ printf '2026-10-19T03:00:01.000000001Z {"level":50,"x":'; head -c 200000 /dev/zero | tr '\0' '['; head -c 200000 /dev/zero | tr '\0' ']'; printf '}\n'; } >"$WS/deep.log"
{ cat "$WS/bigdigits.log" "$WS/deep.log"; printf '2026-10-19T03:00:09.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool\n'; } >"$WS/hostile-plus-hit.log"
for hostile_case in bigdigits deep; do
  assert_green "SR-M-11 DEPLOY ($hostile_case): ...and the deploy block survives it too" \
    --contains "DEPLOY-CONTINUED" --contains "1 pino-looking" -- with_file "$WS/$hostile_case.log" deploy_step file
done
assert_green "SR-M-11 DEPLOY (bigdigits-closed): ...nor the deploy block" --contains "DEPLOY-CONTINUED" -- with_file "$WS/bigdigits-closed.log" deploy_step file
assert_green "SR-M-11 DEPLOY: ...and the genuine contract line next to the hostile lines is still REPORTED (count 1), not gating" \
  --contains "appeared 1 time(s)" --contains "NOT gating" --contains "DEPLOY-CONTINUED" -- with_file "$WS/hostile-plus-hit.log" deploy_step file

# ═══ PRODUCTION-SIZE INPUT: `grep -q` in a pipe under `pipefail` (the first real deploy failed) ═══
# The first deploy on main went red with "canary check failed" while the app was healthy: the
# deploy script runs under `set -o pipefail`, `printf "$BIG" | grep -qxF "$KEEP"` makes grep exit
# at the first match (the keep canary is the FIRST line), printf is still writing, dies of
# SIGPIPE (141), and the pipeline reads as failure although the canary was present. Every test
# before this one used a few KB of log, where printf always finishes before grep exits. These
# use production-sized input: a real api container's startup output is hundreds of KB.
{ i=0; while [ "$i" -lt 3000 ]; do
    printf '%s\n' "2026-10-19T23:19:14.000000001Z [Nest] 18  - 10/19/2026, 11:19:14 PM     LOG [RouterExplorer] Mapped {/api/health, GET} route"
    i=$((i + 1))
  done; } >"$WS/big.log"
{ cat "$WS/big.log"; printf '2026-10-19T23:19:20.000000001Z [Nest] 18  - x   ERROR [DatabasePrivilege] db_privilege_denied sqlstate=42501 table=document_access_log ctx=pool\n'; cat "$WS/big.log"; } >"$WS/big-plus-hit.log"
assert_green "PRODUCTION SIZE: the log is really big (over the 64 KB pipe buffer, so the writer can hit SIGPIPE)" -- \
  bash -c "[ \"\$(wc -c <'$WS/big.log' | tr -d ' ')\" -gt 200000 ]"
assert_green "PRODUCTION SIZE DEPLOY: a 400 KB log passes the canary under the deploy script's pipefail and the deploy continues" \
  --contains "DEPLOY-CONTINUED" --not-contains "canary check failed" -- with_file "$WS/big.log" deploy_step file
assert_green "PRODUCTION SIZE DEPLOY: ...and a genuine contract line inside 800 KB is still REPORTED (count 1)" \
  --contains "appeared 1 time(s)" --contains "DEPLOY-CONTINUED" --not-contains "canary check failed" -- with_file "$WS/big-plus-hit.log" deploy_step file

# ═══ SR-M-9: the contract token under another logger context is not the contract ═════════
assert_green "SR-M-9 DEPLOY: it is not counted and does not fail the deploy" --not-contains "appeared" --contains "DEPLOY-CONTINUED" -- deploy_step ctx_other

assert_green "DEPLOY: a text-only 42501 (permission denied) is REPORTED but cannot stop the release" \
  --contains "1 other api log line(s)" --contains "NOT gating" --contains "DEPLOY-CONTINUED" --not-contains "VacanciesRetentionCronService" -- deploy_step hit
assert_green "DEPLOY: report-only means report-only: the contract line is reported and the deploy reaches the next step" \
  --contains "appeared 1 time(s)" --contains "report-only and never fails the deploy" --contains "DEPLOY-CONTINUED" -- deploy_step contract
# What STAYS fatal in the deploy is our own tooling failing to LOOK (nothing a request can cause).
assert_red "DEPLOY: ...but an unreadable log still fails it (could not look is not nothing there)" \
  --contains "could not read" --not-contains "DEPLOY-CONTINUED" -- deploy_step fail
assert_exit_code "DEPLOY: ...and a deploy block that scans a contract hit exits 0 (a forged contract cannot stop a release)" 0 deploy_step contract
assert_green "DEPLOY: a hostile text line (PII, SQL, injection) is reported by count only: no raw text reaches the log, and it cannot gate" \
  --contains "1 other api log line(s)" --not-contains "jane.doe" --not-contains "INJECTED" --not-contains "DELETE FROM" --contains "DEPLOY-CONTINUED" -- deploy_step hostile
assert_green "DEPLOY: clean logs let the deploy continue" \
  --contains "The log scan is report-only" --contains "DEPLOY-CONTINUED" -- deploy_step clean
assert_red "DEPLOY: an unreadable log fails the deploy instead of passing unread" \
  --contains "could not read" --not-contains "DEPLOY-CONTINUED" -- deploy_step fail

# ═══ 3. the copy on the VPS must equal the definition ══════════════════════════
deploy_re="$(sed -n "s/^PERMISSION_DENIED_RE='\(.*\)'\$/\1/p" "$DEPLOY_SCRIPT" | head -n 1)"
if [ "$deploy_re" = "$RE" ]; then
  GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
  printf 'PASS  deploy-stack-on-vps.sh carries the same pattern as the checker\n'
else
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  pattern drift: deploy script has [%s], checker has [%s]\n' "$deploy_re" "$RE"
fi

# ═══ 6. golden samples across the ERE→JS boundary (backlog 242) ════════════════
# The published patterns are ERE here and a JavaScript RegExp in apps/api (alert-patterns.ts).
# fixtures/permission-denied-golden.txt pins INPUTS and VERDICTS, and both sides assert every line:
# this side through `grep -Ei` (as the alert runs them), alert-patterns.spec.ts through RegExp 'i'.
# A construct the two dialects read differently then fails one of the two, instead of neither.
GOLDEN="$SELF_DIR/fixtures/permission-denied-golden.txt"
golden_seen=""
while IFS=$'\t' read -r g_verdict g_tier g_text; do
  case "$g_verdict" in '' | '#'*) continue ;; esac
  case "$g_tier" in
    contract) g_re="$CONTRACT_RE" ;;
    full) g_re="$RE" ;;
    *) g_re="" ;;
  esac
  if [ -z "$g_re" ] || [ -z "$g_text" ] || { [ "$g_verdict" != MATCH ] && [ "$g_verdict" != NOMATCH ]; }; then
    GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
    printf 'FAIL  golden: malformed line: %s|%s|%s\n' "$g_verdict" "$g_tier" "$g_text"
    continue
  fi
  printf '%s\n' "$g_text" | grep -Eqi -e "$g_re"
  g_rc=$?
  case "$g_rc" in
    0) g_got=MATCH ;;
    1) g_got=NOMATCH ;;
    *) g_got="grep-error-$g_rc" ;;
  esac
  if [ "$g_got" = "$g_verdict" ]; then
    GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
    printf 'PASS  golden %s on %s: %s\n' "$g_verdict" "$g_tier" "$g_text"
  else
    GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
    printf 'FAIL  golden %s on %s (got %s): %s\n' "$g_verdict" "$g_tier" "$g_got" "$g_text"
  fi
  golden_seen="$golden_seen $g_verdict/$g_tier"
done <"$GOLDEN"
for g_need in MATCH/contract NOMATCH/contract MATCH/full NOMATCH/full; do
  assert_green "golden: the fixture has at least one $g_need line (a missing file cannot pass vacuously)" -- \
    bash -c 'case " $1 " in *" $2 "*) exit 0 ;; *) exit 1 ;; esac' _ "$golden_seen" "$g_need"
done

# Publication refuses ERE-only syntax that JavaScript reads differently: a POSIX class and the
# word anchors \< \>, and \d (ERE: a literal d; JavaScript: a digit). Proven on a copy whose
# contract line is mutated, never by an env override.
g_n=0
for g_bad in '[[:digit:]]' '\<' '\>' '\d'; do
  g_n=$((g_n + 1))
  g_copy="$WS/refuse-$g_n.sh"
  G_BAD="$g_bad" awk 'index($0, "PERMISSION_DENIED_CONTRACT_RE=") == 1 { i = index($0, "db_privilege_denied"); $0 = substr($0, 1, i + 18) ENVIRON["G_BAD"] substr($0, i + 19) } { print }' "$GUARD" >"$g_copy"
  assert_green "golden: the mutated copy really carries $g_bad in its contract pattern" -- \
    grep -qF -e "db_privilege_denied$g_bad" "$g_copy"
  for g_flag in --print-pattern --print-contract-pattern; do
    assert_red "publication: $g_flag refuses a pattern containing $g_bad, naming why, printing no pattern" \
      --contains "not in the shared ERE/JavaScript subset" --not-contains "db_privilege_denied.*" -- \
      bash "$g_copy" "$g_flag"
    assert_green "publication: $g_flag with $g_bad prints nothing on stdout" -- \
      bash -c '[ -z "$(bash "$1" "$2" 2>/dev/null)" ]' _ "$g_copy" "$g_flag"
  done
done

# ═══ 5. THE SEAM: the driver between the real producer (ssh) and the checker ════
# A test that builds its own input cannot discover what the producer emits. So this section runs
# scan-api-permission-denied.sh itself: 5a with a stand-in for `ssh` (argv, key mode, failure),
# always; 5b over a real connection to a throwaway sshd whose authorized_keys carries the line
# the runbook gives, where this machine has one.
mkdir -p "$WS/sshshim"
cat >"$WS/sshshim/ssh" <<'EOF'
#!/usr/bin/env bash
# Stand-in for ssh (tests only): records argv and the key file's mode, writes noise to
# stderr the way ssh does, then fails or answers with the file the case supplies.
printf '%s\n' "$@" >"$SHIM_ARGS_FILE"
key=""; prev=""
for a in "$@"; do [ "$prev" = "-i" ] && key="$a"; prev="$a"; done
{ [ -f "$key" ] && [ -n "$(find "$key" -perm 600 2>/dev/null)" ] && echo "KEY_MODE_600"; echo "KEY_PATH=$key"; } >>"$SHIM_ARGS_FILE"
echo "Warning: Permanently added 'vps.example.test' to the list of known hosts." >&2
[ "${SHIM_SSH_FAIL:-}" = 1 ] && exit 255
exec cat "$SHIM_ANSWER"
EOF
chmod +x "$WS/sshshim/ssh"

scan() { # <answer file> [env args...]
  local answer="$1"; shift
  rm -f "$WS/ssh-args.txt"
  env -u GITHUB_STEP_SUMMARY PATH="$WS/sshshim:$PATH" SHIM_ANSWER="$answer" SHIM_ARGS_FILE="$WS/ssh-args.txt" \
    VPS_HOST=vps.example.test VPS_USER=deploy PERMISSION_WATCH_SSH_KEY="FAKE-KEY-CONTENT-NOT-A-KEY" \
    VPS_KNOWN_HOSTS="vps.example.test ssh-ed25519 AAAAFAKEHOSTKEY" "$@" bash "$SCAN_SH"
}

assert_green "SEAM 5a: a clean journal through the driver; ssh's stderr noise does not reach the checker" \
  --contains "Permanently added" --contains "OK: the privilege journal" -- scan "$WS/v/clean"
assert_exit_code "SEAM 5a: a refusal exits 1" 1 scan "$WS/v/hit"
assert_exit_code "SEAM 5a: a failed ssh is blind, never clean" 2 scan "$WS/v/clean" SHIM_SSH_FAIL=1
for empty_input in VPS_HOST VPS_USER PERMISSION_WATCH_SSH_KEY VPS_KNOWN_HOSTS; do
  assert_red "SEAM 5a: an empty $empty_input is refused by name" \
    --contains "required input $empty_input is empty" -- scan "$WS/v/clean" "$empty_input="
  assert_green "SEAM 5a: ...before any ssh" -- [ ! -e "$WS/ssh-args.txt" ]
done
assert_red "SEAM 5a: a hostile VPS_HOST (option injection) is refused and ssh is never run" \
  --contains "VPS_HOST has an unexpected shape" -- scan "$WS/v/clean" "VPS_HOST=-oProxyCommand=touch_pwned"
assert_green "SEAM 5a: ...and the stand-in ssh was indeed never invoked for it" -- [ ! -e "$WS/ssh-args.txt" ]
scan "$WS/v/clean" >/dev/null 2>&1
assert_green "SEAM 5a: the key reached ssh in a 0600 file, passed with -i, never on the command line" -- \
  bash -c "grep -qx KEY_MODE_600 '$WS/ssh-args.txt' && grep -qx -e '-i' '$WS/ssh-args.txt' && ! grep -q 'FAKE-KEY-CONTENT' '$WS/ssh-args.txt'"
assert_green "SEAM 5a: ...and the key file is gone after the driver exits" -- \
  bash -c "p=\$(sed -n 's/^KEY_PATH=//p' '$WS/ssh-args.txt'); [ -n \"\$p\" ] && [ ! -e \"\$p\" ]"
assert_green "SEAM 5a: host key is verified (StrictHostKeyChecking=yes), no agent or password fallback" -- \
  bash -c "grep -qx 'StrictHostKeyChecking=yes' '$WS/ssh-args.txt' && grep -qx 'BatchMode=yes' '$WS/ssh-args.txt'"

# The workflow must call the driver and hand it everything the driver requires, and not the deploy key.
assert_green "WIRING: the workflow uses no third-party ssh action" -- bash -c "! grep -q 'uses: appleboy' '$WORKFLOW'"
assert_green "WIRING: the watch does not get the deploy key" -- bash -c "! grep -q 'secrets.VPS_SSH_KEY' '$WORKFLOW'"
assert_green "WIRING: the workflow's last step runs the driver" -- \
  bash -c "grep -q 'run: scripts/devops/scan-api-permission-denied.sh' '$WORKFLOW'"
required_vars="$(sed -n 's/^for v in \(.*\); do$/\1/p' "$SCAN_SH" | head -n 1)"
missing_wiring=""
for v in $required_vars; do
  grep -q "^          $v: \${{" "$WORKFLOW" || missing_wiring="$missing_wiring $v"
done
if [ -n "$required_vars" ] && [ -z "$missing_wiring" ]; then
  GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
  printf 'PASS  WIRING: every variable the driver requires (%s) is set by the workflow step\n' "$required_vars"
else
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  WIRING: driver requires [%s]; the workflow does not set:%s\n' "$required_vars" "$missing_wiring"
fi

# ── 5b: the same driver over a REAL ssh connection ────────────────────────────
RUNBOOK_LINE="$(sed -n "s/^ *LINE='\\(restrict,command=\".*\"\\) ssh-ed25519 .*$/\\1/p" "$GUARD_DIR/api-permission-denied-runbook.md" | head -n 1)"
assert_green "RUNBOOK: gives the authorized_keys line that prints the journal and nothing else" -- \
  [ "$RUNBOOK_LINE" = 'restrict,command="cat /opt/crm/privilege-journal/journal.jsonl && echo JOURNAL_READ"' ]
SSHD_BIN=""
for c in /usr/sbin/sshd /usr/local/sbin/sshd; do [ -x "$c" ] && SSHD_BIN="$c" && break; done
SSHD_PID=""
trap '[ -z "$SSHD_PID" ] || kill "$SSHD_PID" 2>/dev/null; rm -rf "$WS"' EXIT
if [ -n "$SSHD_BIN" ] && command -v ssh-keygen >/dev/null 2>&1; then
  SD="$WS/sshd"; mkdir -p "$SD"
  for k in hostkey otherhostkey watchkey plainkey strangerkey openkey; do ssh-keygen -q -t ed25519 -N '' -f "$SD/$k"; done
  # The runbook's line with only the file replaced, one key without it, and one that is not installed.
  { printf '%s ' "${RUNBOOK_LINE//\/opt\/crm\/privilege-journal\/journal.jsonl/$SD/journal.jsonl}"; cat "$SD/watchkey.pub" "$SD/plainkey.pub"; printf 'command="true" '; cat "$SD/openkey.pub"; } >"$SD/authorized_keys"
  chmod 600 "$SD/authorized_keys"
  SSHD_PORT="$(python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')"
  cat >"$SD/sshd_config" <<CONF
Port $SSHD_PORT
ListenAddress 127.0.0.1
HostKey $SD/hostkey
PidFile $SD/sshd.pid
AuthorizedKeysFile $SD/authorized_keys
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
StrictModes no
PermitUserEnvironment no
LogLevel ERROR
CONF
  "$SSHD_BIN" -f "$SD/sshd_config" -D -e >"$SD/sshd.log" 2>&1 &
  SSHD_PID=$!
  up=0
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    if ssh-keyscan -T 2 -p "$SSHD_PORT" 127.0.0.1 2>/dev/null | grep -q ed25519; then up=1; break; fi
    echo "  sshd: waiting for the throwaway server ($i/20)"
    sleep 0.5
  done
  if [ "$up" = 1 ]; then
    KH="[127.0.0.1]:$SSHD_PORT $(cut -d' ' -f1,2 "$SD/hostkey.pub")"
    OTHER_KH="[127.0.0.1]:$SSHD_PORT $(cut -d' ' -f1,2 "$SD/otherhostkey.pub")"
    real() { # <key name> [env args...]
      local key="$1"; shift
      env -u GITHUB_STEP_SUMMARY VPS_HOST=127.0.0.1 SSH_PORT="$SSHD_PORT" VPS_USER="$(id -un)" \
        PERMISSION_WATCH_SSH_KEY="$(cat "$SD/$key")" VPS_KNOWN_HOSTS="$KH" "$@" bash "$SCAN_SH"
    }
    assert_red "SEAM 5b REAL ssh: no journal file is red, not clean" --contains "does not end with JOURNAL_READ" -- real watchkey
    alive_line "$NOW" >"$SD/journal.jsonl"
    assert_green "SEAM 5b REAL ssh: the pinned key over a journal without a refusal is clean" --contains "OK: the privilege journal" -- real watchkey
    { journal_line "$NOW" users; journal_line "$NOW" users; } >"$SD/journal.jsonl"
    assert_red "SEAM 5b REAL ssh: the pinned key over a journal with refusals FIRES" --contains "HIT table=users ctx=pool count=2" -- real watchkey
    assert_exit_code "SEAM 5b REAL ssh: ...exit 1" 1 real watchkey
    assert_red "SEAM 5b REAL ssh: a key WITHOUT the forced command is named as not pinned" --contains "not pinned with command=" -- real plainkey
    assert_exit_code "SEAM 5b REAL ssh: ...exit 2, over a journal that has a refusal" 2 real plainkey
    assert_red "SEAM 5b REAL ssh: a key the server does not know (the wrong secret) is red" --contains "does not end with JOURNAL_READ" -- real strangerkey
    assert_red "SEAM 5b REAL ssh: a pinned host key that does NOT match is refused, not trusted" \
      --contains "does not end with JOURNAL_READ" --not-contains "HIT" -- real watchkey "VPS_KNOWN_HOSTS=$OTHER_KH"
    # What the pinned key can do when somebody else holds it: nothing but print the journal.
    touch_target="$SD/written-by-the-key"
    printf '%s\n' "$KH" >"$SD/known_hosts"
    ssh -n -i "$SD/watchkey" -p "$SSHD_PORT" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile="$SD/known_hosts" -o LogLevel=ERROR "$(id -un)@127.0.0.1" "touch $touch_target" >"$SD/other-command.out" 2>&1
    assert_green "SEAM 5b REAL ssh: another command on the pinned key does not run, the journal comes back instead" -- \
      bash -c "[ ! -e '$touch_target' ] && tail -n 1 '$SD/other-command.out' | grep -qx JOURNAL_READ"
    # `restrict` closes forwarding; the runbook's check for it has to tell a line without it apart.
    forward() { ssh -i "$SD/$1" -p "$SSHD_PORT" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
      -o UserKnownHostsFile="$SD/known_hosts" -W "127.0.0.1:$SSHD_PORT" "$(id -un)@127.0.0.1" </dev/null; }
    assert_red "SEAM 5b REAL ssh: the runbook's line forwards no port" --contains "administratively prohibited" -- forward watchkey
    assert_green "SEAM 5b REAL ssh: ...and command= without restrict does, so the runbook's check sees the difference" --contains "SSH-2.0" -- forward openkey
  else
    echo "SKIP  SEAM 5b REAL ssh: the throwaway sshd did not come up on this machine (5a still ran):"
    head -n 3 "$SD/sshd.log" | sed 's/^/        /'
  fi
else
  echo "SKIP  SEAM 5b REAL ssh: no sshd on this machine (5a, the stand-in seam, still ran)"
fi

guard_test_summary "test-check-api-permission-denied.sh"
