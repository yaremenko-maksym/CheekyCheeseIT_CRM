#!/usr/bin/env bash
#
# check-api-permission-denied.sh — verdict for the standing SQLSTATE 42501 watch over the API's
# privilege journal. Measure 2 of the least-privilege ADR
# (docs/architecture/2026-10-17-db-least-privilege-roles.md, "What step 4 does not
# reach"), a PREREQUISITE of switching the API to `crm_app`.
#
# WHY IT EXISTS. Six of eight cron services test against a fully mocked
# DatabaseService, so a table misclassified in the privilege manifest is found not
# by CI but by the first cron fire as a 42501 inside a handler that swallows its
# errors. This is what shortens that exposure to "until the next scan".
#
# WHAT IT READS (backlog 245), on stdin: the journal the API writes on the VPS
# (privilege-denied-reporter.ts), then one line `JOURNAL_READ`. A request can write a log
# line, but not that file, so an entry is genuine. The marker comes from the forced command of
# the watch's own key (`cat <journal> && echo JOURNAL_READ`): it is there only when `cat` read the
# whole file, so a missing file, a cut connection and an empty answer all differ from "no entry".
#
# READ IS NOT WRITTEN. The API also writes `writer alive` into the journal every 15 minutes. Without
# one from the last 45 minutes nobody was writing: the API is down, its disk is full, or an image
# from before the journal runs. No refusal there says nothing, so that is BLIND.
#
# This repository and its Actions logs are PUBLIC: every line must be exactly the record the API
# writes. Any other line is BLIND and is counted, never printed.
#
# EXIT CODES (the contract the workflow and the tests rely on):
#   0  clean: the journal WAS read to its end, the API writes to it, no refusal in 36 hours.
#   1  HIT. The workflow goes red; GitHub's failed-run notification is the page.
#   2  BLIND: could not see. Red on purpose: "no output" must never read as "no problem".
#
# 36 HOURS, and not the time since the last scan: GitHub starts the schedule only a few times a
# day, with gaps of up to a day. So one refusal is reported by several runs, until it is older than
# that or the file is emptied after the fix (runbook).
#
# PATTERNS of the DEPLOY'S log scan, which only reports (a log line can be forged). One
# definition, here: `--print-pattern` (everything it counts) and `--print-contract-pattern`
# (the contract alone). The standing watch below does not use them: it reads the journal.
# deploy-stack-on-vps.sh runs on the VPS without this repository, so it carries a copy of
# the full pattern; tests/test-check-api-permission-denied.sh fails if the two differ.
#
#   THE CONTRACT (primary) — the line the API's one chokepoint emits, PR #1042,
#   apps/api/src/database/privilege-denied-reporter.ts:
#       db_privilege_denied sqlstate=42501 table=<T> ctx=<C>
#   matched as `[DatabasePrivilege] db_privilege_denied` ... `sqlstate=42501`: the logger
#   context it is emitted under (part of the contract, SR-M-9), the token, then the code in
#   any order (the API's own comment says the alert may rely on those and nothing else).
#   `table=<T>` is read from that field, never parsed out of Postgres text; `table=unknown`
#   means the 42501 named no table. This is the line to trust: one tested place emits it,
#   instead of eight handlers' formatting.
#
#   BELT AND BRACES (secondary) — text that a privilege error carries when it did NOT pass
#   the chokepoint (a callback-style pool call it cannot wrap) or when the chokepoint is
#   not deployed yet:
#       permission denied         the message of 42501 for tables/sequences/schemas/params
#       must be owner|superuser   also 42501 (ALTER TABLE .. DISABLE TRIGGER), no such phrase
#   These are reported as `src=text`, counted apart from the contract, and they can fire
#   for the same failure as a contract line (a handler's own diagnostic line quotes the
#   Postgres message). That is two lines for one failure, stated rather than hidden: the
#   summary says "N contract, M other".
#   NOT matched, deliberately: a bare `sqlstate=42501` / `code: 42501` (too generic: it
#   also matched the diagnostic fragment `db_sqlstate=42501`, so one swallowed failure
#   paged twice, and a client can put it in a query string).
# Known noise: a non-database "Permission denied" (EACCES, ssh publickey) matches the text
# patterns too; it is reported as sqlstate=unclassified. A false page read in a minute is
# the cheaper error.
set -uo pipefail

# ANCHORED ON THE LOGGER CONTEXT (SR-M-9). The contract is emitted under the Nest logger
# context `DatabasePrivilege` (PR #1042 asserts it in its own test and treats it as part of
# the contract). Anchoring on `[DatabasePrivilege]` means request data echoed into some
# other handler's error message or log line cannot forge the primary pattern: it would
# also have to inject that bracketed context. The contract stays on Nest's TEXT
# `Logger.error`: a pino record at warn level carrying a genuine 42501 would be dropped by
# the level rule in the filter, so it must never move there.
PERMISSION_DENIED_CONTRACT_RE='\[DatabasePrivilege\] db_privilege_denied.*sqlstate=42501'
PERMISSION_DENIED_RE="${PERMISSION_DENIED_CONTRACT_RE}"'|permission denied|must be (owner|superuser)'

# PUBLISHED INTERFACE. The output of `--print-pattern` and `--print-contract-pattern` has a
# CONSUMER outside this file: PR #1042 (the API side) reads these instead of keeping its own
# copy of the pattern. Changing either
# pattern changes what they see, so: change the two flags' output deliberately and in the same
# commit, update deploy-stack-on-vps.sh's copy, tell the API side, and update the pinned literals
# in tests/test-check-api-permission-denied.sh (they exist to make an accidental change loud).
#
# SHARED SUBSET (backlog 242). The API side reads these as a JavaScript RegExp, where a POSIX
# class (`[[:alpha:]]`), the word anchors `\<` `\>` and the shorthand `\d` (a literal `d` in POSIX
# ERE, a digit in JavaScript) parse but mean something else, so a test would stay green while the two sides disagree. Refuse to run with them at all; the golden
# samples in tests/fixtures/permission-denied-golden.txt pin the rest on both sides.
for _re in "$PERMISSION_DENIED_CONTRACT_RE" "$PERMISSION_DENIED_RE"; do
  case "$_re" in
    *'[[:'* | *'\<'* | *'\>'* | *'\d'*)
      echo "check-api-permission-denied: refusing to publish a pattern with a POSIX class, \\< \\> or \\d: not in the shared ERE/JavaScript subset (backlog 242)" >&2
      exit 2
      ;;
  esac
done
if [ "${1:-}" = "--print-pattern" ]; then
  printf '%s\n' "$PERMISSION_DENIED_RE"
  exit 0
fi
if [ "${1:-}" = "--print-contract-pattern" ]; then
  printf '%s\n' "$PERMISSION_DENIED_CONTRACT_RE"
  exit 0
fi

SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
WINDOW_HOURS=36
ALIVE_MINUTES=45

blind() {
  echo "::error title=API permission-denied watch is BLIND::$1"
  printf '## API permission-denied watch: BLIND\n\n%s\n\nIt cannot say there is no 42501, so this run is red.\n' "$1" >>"$SUMMARY"
  exit 2
}

[ ! -t 0 ] || blind "no journal on stdin (run it through scan-api-permission-denied.sh)"
export LC_ALL=C
INPUT="$(cat)"
case "${INPUT##*$'\n'}" in
  JOURNAL_READ) ;;
  KEY_NOT_PINNED) blind "the server ran the command the watch asked for: the key is not pinned with command= in authorized_keys, so it can do more than read the journal" ;;
  *) blind "the answer does not end with JOURNAL_READ: the connection failed, the journal is not there, or the read was cut" ;;
esac
RECORDS="${INPUT%JOURNAL_READ}"

RECORD_RE='^\{"ts":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z","line":"(writer alive|db_privilege_denied sqlstate=42501 table=[A-Za-z0-9_$.?-]{1,128} ctx=(pool|client))"\}$'
odd="$(printf '%s' "$RECORDS" | grep -Evc -e "$RECORD_RE" || true)"
[ "$odd" = 0 ] || blind "${odd:-?} journal line(s) are not the record the API writes; not printed, this log is public"

# GNU date first (the runner), then BSD date (a Mac).
minutes_ago() { date -u -d "$1 minutes ago" +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -v-"$1"M +%Y-%m-%dT%H:%M:%S; }
since="$(minutes_ago $((WINDOW_HOURS * 60)))"
alive_since="$(minutes_ago "$ALIVE_MINUTES")"
[ -n "$since" ] && [ -n "$alive_since" ] || blind "could not compute the start of the window"

# Characters 8-26 are the time to the second; ISO times sort as text.
total="$(printf '%s' "$RECORDS" | grep -c sqlstate= || true)"
alive="$(printf '%s' "$RECORDS" | awk -F'"' '$8 == "writer alive" { t = substr($4, 1, 19) } END { print t }')"
hits="$(printf '%s' "$RECORDS" | awk -F'"' -v since="$since" '$8 != "writer alive" && substr($0, 8, 19) >= since {
    split($8, f, " "); key = f[3] " " f[4]
    if (!(key in n)) first[key] = $4
    n[key]++; last[key] = $4
  } END { for (key in n) print "HIT " key " count=" n[key] " first=" first[key] " last=" last[key] }' | sort)" \
  || blind "could not read the records"
if [ -z "$hits" ]; then
  [[ ! "$alive" < "$alive_since" ]] \
    || blind "the API wrote no mark into its journal in the last $ALIVE_MINUTES minutes (the last one: ${alive:-none}): it is down, it cannot write the file, or an image from before the journal runs"
  echo "OK: the privilege journal was read to its end and the API writes to it: no 42501 in the last $WINDOW_HOURS hours, $total older record(s)." | tee -a "$SUMMARY"
  exit 0
fi

echo "::error title=Postgres refused the API (42501)::a grant is missing or a table is misclassified; see scripts/devops/api-permission-denied-runbook.md"
printf '%s\n' "$hits"
{
  echo "## Postgres refused the API (sqlstate 42501) in the last $WINDOW_HOURS hours"
  printf '\n```\n%s\n```\n\n' "$hits"
  echo "\`table=unknown\`: the error named no table. The statement is in Postgres' own server log near these times; it is not repeated here (public log)."
  echo ""
  echo "**Fix:** the table's class in the privilege manifest plus the one missing grant (ADR, Rollback: a forward fix, no widen-grants file). Then empty the journal (runbook)."
} >>"$SUMMARY"
exit 1
