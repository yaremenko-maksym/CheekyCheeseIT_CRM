#!/usr/bin/env bash
# Guard tests for scripts/devops/check-finance-invariants.sh (audit H2).
#
# The check runs the read-only invariant file on the VPS over plain ssh and
# prints one public verdict line: ok / violations / not_run. Here ssh,
# ssh-keyscan and ssh-keygen are PATH shims (no network): the ssh shim logs its
# arguments and stdin and plays back the output each case needs. The real
# Postgres side (each invariant red and green on the head schema, the write
# probe) is ci-finance-invariants-controls.sh in the ddl_parity job.
# Every red rule has a green twin.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

CHECK="$GUARD_DIR/check-finance-invariants.sh"
SQL="$GUARD_DIR/finance-invariants.sql"
WF="$REPO_ROOT/.github/workflows/finance-invariants-nightly.yml"
DRILL_WF="$REPO_ROOT/.github/workflows/restore-drill.yml"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
SHIMS="$WS/shims"
mkdir -p "$WS/tmp"
# Never append to the CI job's own output file or the runner temp.
export GITHUB_OUTPUT="$WS/github_output"
export RUNNER_TEMP="$WS/tmp"
export DETAIL_FILE="$WS/detail"

NAMES="$(bash "$CHECK" --list-invariants)"
N_INV="$(printf '%s\n' "$NAMES" | grep -c .)"

# ── fixtures: psql output shapes ─────────────────────────────────────────────
# block <name>=<count>... : a full output, every invariant 0 unless given.
block() {
  local n c
  printf 'DB=crm_db\nREAD_ONLY=on\nROLE=pg_read_all_data\nHAS_ROWS=true\nPAYOUT_ROWS=true\n'
  for n in $NAMES; do
    c=0
    for kv in "$@"; do [ "${kv%%=*}" = "$n" ] && c="${kv#*=}"; done
    printf 'INV|%s|%s\n' "$n" "$c"
  done
  printf 'END\n'
}
block >"$WS/clean.txt"
block settled_exceeds_amount=2 >"$WS/viol.txt"
block settled_exceeds_amount=2 share_percent_out_of_range=1 >"$WS/viol2.txt"
# The shape a capturing ssh action returns: the whole block twice, then its banners twice.
{
  echo '======CMD======'
  cat "$WS/clean.txt"
  echo '======END======'
  cat "$WS/clean.txt"
  for _ in 1 2; do
    echo '=============================================='
    echo '✅ Successfully executed commands to all hosts.'
    echo '=============================================='
  done
} >"$WS/repeated.txt"
{ cat "$WS/clean.txt"; block settled_exceeds_amount=1; } >"$WS/differing.txt"
sed 's/^DB=crm_db$/DB=crm_other/' "$WS/clean.txt" >"$WS/wrongdb.txt"
sed 's/^READ_ONLY=on$/READ_ONLY=off/' "$WS/clean.txt" >"$WS/rw.txt"
grep -v '^END$' "$WS/clean.txt" >"$WS/noend.txt"
awk 'NR==1 || !/^INV\|/ || seen++' "$WS/clean.txt" >"$WS/missing.txt"
{ grep -v '^END$' "$WS/clean.txt"; echo 'INV|extra_invariant|0'; echo END; } >"$WS/extra.txt"
sed 's/^\(INV|settled_exceeds_amount|\)0$/\1x/' "$WS/clean.txt" >"$WS/nonint.txt"
sed 's/^\(INV|settled_exceeds_amount|\)0$/\1-1/' "$WS/clean.txt" >"$WS/negative.txt"
sed 's/^ROLE=.*/ROLE=crm_user/' "$WS/clean.txt" >"$WS/role.txt"
grep -v '^ROLE=' "$WS/clean.txt" >"$WS/norole.txt"
sed 's/^HAS_ROWS=.*/HAS_ROWS=false/' "$WS/clean.txt" >"$WS/norows.txt"
grep -v '^HAS_ROWS=' "$WS/clean.txt" >"$WS/nohasrows.txt"
sed 's/^PAYOUT_ROWS=.*/PAYOUT_ROWS=false/' "$WS/clean.txt" >"$WS/nopayout.txt"
grep -v '^PAYOUT_ROWS=' "$WS/clean.txt" >"$WS/nopayoutline.txt"
sed 's/^PAYOUT_ROWS=.*/PAYOUT_ROWS=maybe/' "$WS/clean.txt" >"$WS/badpayout.txt"
{ cat "$WS/clean.txt"; echo 'PAYOUT_ROWS=false'; } >"$WS/payoutdiffer.txt"
sed 's/^\(INV|settled_exceeds_amount|\)0$/\1junk|0/' "$WS/clean.txt" >"$WS/extrafield.txt"
sed 's/^\(INV|settled_exceeds_amount|\)0$/\1 0/' "$WS/clean.txt" >"$WS/spacecount.txt"
tr -d '\r' <"$WS/clean.txt" | sed 's/$/\r/' >"$WS/crlf.txt"
: >"$WS/empty.txt"

# verdict_is <v> <rc> <file> [detail substring]: --interpret prints exactly one
# line, `finance invariants verdict: <v>`, exits 0, and the private detail holds
# the substring. Non-zero (with the reason) otherwise.
verdict_is() {
  local want="$1" rc="$2" file="$3" detail="${4:-}" out code
  rm -f "$DETAIL_FILE"
  out="$(SSH_RC="$rc" bash "$CHECK" --interpret <"$file")"
  code=$?
  printf '%s\n' "$out"
  [ "$code" = 0 ] || { echo "exit $code"; return 1; }
  [ "$(printf '%s\n' "$out" | grep -c .)" = 1 ] || { echo "not exactly one public line"; return 1; }
  [ "$out" = "finance invariants verdict: $want" ] || { echo "verdict is not $want"; return 1; }
  [ -z "$detail" ] || grep -qF -- "$detail" "$DETAIL_FILE" || { echo "detail lacks: $detail"; return 1; }
}

assert_green "the sql file declares seven invariants" -- test "$N_INV" = 7
assert_green "clean output: ok" -- verdict_is ok 0 "$WS/clean.txt" "ok: 7 invariants clean"
assert_green "real capture shape (block twice plus banners): ok" -- verdict_is ok 0 "$WS/repeated.txt"
assert_green "CRLF line ends: ok" -- verdict_is ok 0 "$WS/crlf.txt"
assert_green "one violation: violations, the detail names only it" \
  -- verdict_is violations 0 "$WS/viol.txt" "violations: settled_exceeds_amount=2"
assert_green "violations: the public line carries no invariant name or count" \
  --not-contains settled_exceeds_amount --not-contains "=2" --not-contains "INV|" \
  -- verdict_is violations 0 "$WS/viol.txt"
assert_green "two violations: both named in the detail" \
  -- verdict_is violations 0 "$WS/viol2.txt" "share_percent_out_of_range=1"

assert_red "differing repeats are not ok" -- verdict_is ok 0 "$WS/differing.txt"
assert_green "differing repeats: not_run" -- verdict_is not_run 0 "$WS/differing.txt" "differing repeats"
assert_red "wrong database is not ok" -- verdict_is ok 0 "$WS/wrongdb.txt"
assert_green "wrong database: not_run" -- verdict_is not_run 0 "$WS/wrongdb.txt" "database"
assert_red "a writable session is not ok" -- verdict_is ok 0 "$WS/rw.txt"
assert_green "a writable session: not_run" -- verdict_is not_run 0 "$WS/rw.txt"
assert_red "no END is not ok" -- verdict_is ok 0 "$WS/noend.txt"
assert_green "no END: not_run" -- verdict_is not_run 0 "$WS/noend.txt" "no END"
assert_red "fewer results than invariants is not ok" -- verdict_is ok 0 "$WS/missing.txt"
assert_green "fewer results than invariants: not_run" \
  -- verdict_is not_run 0 "$WS/missing.txt" "($((N_INV - 1)) of $N_INV)"
assert_red "an extra invariant is not ok" -- verdict_is ok 0 "$WS/extra.txt"
assert_green "an extra invariant: not_run" -- verdict_is not_run 0 "$WS/extra.txt"
assert_red "a non-integer count is not ok" -- verdict_is ok 0 "$WS/nonint.txt"
assert_green "a non-integer count: not_run" -- verdict_is not_run 0 "$WS/nonint.txt"
assert_red "a negative count is not ok" -- verdict_is ok 0 "$WS/negative.txt"
assert_red "an INV line with an extra field is not ok" -- verdict_is ok 0 "$WS/extrafield.txt"
assert_green "an INV line with an extra field: not_run" \
  -- verdict_is not_run 0 "$WS/extrafield.txt" "INV|<name>|<digits>"
assert_red "an INV count with a space is not ok" -- verdict_is ok 0 "$WS/spacecount.txt"
assert_red "a session as another role is not ok" -- verdict_is ok 0 "$WS/role.txt"
assert_green "a session as another role: not_run" \
  -- verdict_is not_run 0 "$WS/role.txt" "role is not pg_read_all_data"
assert_red "no ROLE line is not ok" -- verdict_is ok 0 "$WS/norole.txt"
assert_red "HAS_ROWS=false is not ok" -- verdict_is ok 0 "$WS/norows.txt"
assert_green "HAS_ROWS=false: not_run" -- verdict_is not_run 0 "$WS/norows.txt" "no proof of finance data"
assert_red "no HAS_ROWS line is not ok" -- verdict_is ok 0 "$WS/nohasrows.txt"
assert_green "PAYOUT_ROWS=false: still ok, the detail says payout_requests judged nothing" \
  -- verdict_is ok 0 "$WS/nopayout.txt" "ok: 7 invariants clean; payout_requests is empty, its invariants judged nothing"
assert_red "PAYOUT_ROWS=true: the detail carries no empty-table note" \
  -- sh -c 'SSH_RC=0 bash "$1" --interpret <"$2" >/dev/null && grep -q "payout_requests is empty" "$DETAIL_FILE"' _ "$CHECK" "$WS/clean.txt"
assert_red "no PAYOUT_ROWS line is not ok" -- verdict_is ok 0 "$WS/nopayoutline.txt"
assert_green "no PAYOUT_ROWS line: not_run" -- verdict_is not_run 0 "$WS/nopayoutline.txt" "no PAYOUT_ROWS"
assert_red "a malformed PAYOUT_ROWS value is not ok" -- verdict_is ok 0 "$WS/badpayout.txt"
assert_green "a malformed PAYOUT_ROWS value: not_run" -- verdict_is not_run 0 "$WS/badpayout.txt" "no PAYOUT_ROWS"
assert_green "differing PAYOUT_ROWS repeats: not_run" \
  -- verdict_is not_run 0 "$WS/payoutdiffer.txt" "differing repeats for PAYOUT_ROWS"
assert_red "empty output is not ok" -- verdict_is ok 0 "$WS/empty.txt"
assert_green "empty output: not_run" -- verdict_is not_run 0 "$WS/empty.txt" "no output"
assert_red "producer exit 255 with a clean block is not ok" -- verdict_is ok 255 "$WS/clean.txt"
assert_green "producer exit 255: not_run" -- verdict_is not_run 255 "$WS/clean.txt" "exit 255"
assert_green "timeout (124): not_run" -- verdict_is not_run 124 "$WS/clean.txt" "exit 124"
assert_green "empty producer status: not_run" -- verdict_is not_run "" "$WS/clean.txt"
assert_green "the verdict reaches GITHUB_OUTPUT" -- grep -qx 'verdict=not_run' "$GITHUB_OUTPUT"

# ── the sql lint: fail closed ────────────────────────────────────────────────
lint() { FI_SQL_FILE="$1" bash "$CHECK" --lint-sql; }
# mutant <name> <awk program>: a copy of the real file rewritten by awk.
mutant() { awk "$2" "$SQL" >"$WS/$1.sql"; }
# before_end <name> <line>: the real file with <line> inserted before SELECT 'END';
before_end() { L="$2" awk '/^SELECT .END.;/{print ENVIRON["L"]} {print}' "$SQL" >"$WS/$1.sql"; }

assert_green "the real sql file passes the lint" -- lint "$SQL"
mutant commit '{sub(/^ROLLBACK;/, "COMMIT;")} {print}'
assert_red "COMMIT instead of ROLLBACK is red" -- lint "$WS/commit.sql"
mutant norollback '!/^ROLLBACK;/'
assert_red "no trailing ROLLBACK is red" -- lint "$WS/norollback.sql"
mutant notro '{sub(/^BEGIN TRANSACTION READ ONLY;/, "BEGIN;")} {print}'
assert_red "BEGIN without READ ONLY is red" -- lint "$WS/notro.sql"
mutant nostmt '!/statement_timeout/'
assert_red "no statement_timeout is red" -- lint "$WS/nostmt.sql"
mutant nolock '!/lock_timeout/'
assert_red "no lock_timeout is red" -- lint "$WS/nolock.sql"
mutant noonerr '!/ON_ERROR_STOP/'
assert_red "no ON_ERROR_STOP is red" -- lint "$WS/noonerr.sql"
mutant nodbcheck '!/expected_db/'
assert_red "no database check is red" -- lint "$WS/nodbcheck.sql"
mutant extramarker '{print} END{print "-- invariant: not_queried"}'
assert_red "a marker without its INV query is red" -- lint "$WS/extramarker.sql"
before_end insert "INSERT INTO users SELECT * FROM users;"
assert_red "an INSERT is red" -- lint "$WS/insert.sql"
before_end update "UPDATE users SET drop_share_percent = 7;"
assert_red "an UPDATE is red" -- lint "$WS/update.sql"
before_end second_rb "ROLLBACK;"
assert_red "a second ROLLBACK is red" -- lint "$WS/second_rb.sql"
before_end setrole "SET ROLE postgres;"
assert_red "a SET other than the two timeouts is red" -- lint "$WS/setrole.sql"
before_end sleep "SELECT pg_sleep(1);"
assert_red "a side-effect function is red" -- lint "$WS/sleep.sql"
before_end shell '\! id'
assert_red "a shell meta-command is red" -- lint "$WS/shell.sql"
before_end gset2 'SELECT 1 AS x \gset'
assert_red "a meta-command line outside the allowlist is red" -- lint "$WS/gset2.sql"
before_end block_c "SELECT 1 /* x */;"
assert_red "a block comment is red" -- lint "$WS/block_c.sql"
before_end inline_c "SELECT 1; -- x"
assert_red "an inline comment is red" -- lint "$WS/inline_c.sql"
before_end dollar 'SELECT $$x$$;'
assert_red "dollar quoting is red" -- lint "$WS/dollar.sql"
before_end estr "SELECT E'x';"
assert_red "an E'' string is red" -- lint "$WS/estr.sql"
# A quote inside a quoted identifier would shift the literal stripping and hide the DELETE.
before_end qident "SELECT 1 AS \"a'\"; DELETE FROM users; SELECT 'b';"
assert_red "a quoted identifier is red" -- lint "$WS/qident.sql"
before_end multiline "SELECT 'a
b';"
assert_red "a literal spanning lines is red" -- lint "$WS/multiline.sql"
before_end othervar "SELECT :'other';"
assert_red "a psql variable other than expected_db is red" -- lint "$WS/othervar.sql"
before_end barevar "SELECT :foo;"
assert_red "a bare psql variable other than db_ok is red" -- lint "$WS/barevar.sql"
before_end harmless "SELECT 1::int;"
assert_green "a cast (::) stays green" -- lint "$WS/harmless.sql"
# The allow-list: each rule has a case that fails on that rule's own message.
mutant after_to '{sub(/^SET LOCAL lock_timeout = .5s.;$/, "SET LOCAL lock_timeout = '"'"'5s'"'"'; RESET ALL;")} {print}'
assert_red "a second statement after an allowed timeout line is red" --contains "second statement" \
  -- lint "$WS/after_to.sql"
before_end two_lines "SELECT 1
;DELETE FROM users;"
assert_red "a statement continuing after ; on the next line is red" --contains "second statement" \
  -- lint "$WS/two_lines.sql"
before_end start_tx "START TRANSACTION;"
assert_red "a START TRANSACTION line is red" --contains "not SELECT or an allowed line" -- lint "$WS/start_tx.sql"
before_end with_q "WITH x AS (SELECT 1) SELECT 1;"
assert_red "a statement that does not start with SELECT is red" --contains "not SELECT or an allowed line" \
  -- lint "$WS/with_q.sql"
mutant zero_to '{sub(/^SET LOCAL statement_timeout = .15s.;$/, "SET LOCAL statement_timeout = '"'"'0s'"'"';")} {print}'
assert_red "a disabled statement_timeout is red" --contains "not SELECT or an allowed line" -- lint "$WS/zero_to.sql"
mutant late_to '/^SET LOCAL lock_timeout/{held=$0; next} {print} /^SELECT .END.;/{print held}'
assert_red "a timeout that is not among the first statements is red" --contains "does not open with" \
  -- lint "$WS/late_to.sql"
before_end begin2 "BEGIN TRANSACTION READ ONLY;"
assert_red "a second BEGIN line is red" --contains "not exactly one BEGIN" -- lint "$WS/begin2.sql"
before_end rowlock "SELECT 1 FROM users FOR UPDATE;"
assert_red "a row lock is red" --contains "row lock" -- lint "$WS/rowlock.sql"
before_end selinto "SELECT 1 INTO scratch;"
assert_red "SELECT INTO is red" --contains "INTO" -- lint "$WS/selinto.sql"
before_end setcfg "SELECT set_config('role', 'pg_monitor', true);"
assert_red "a function outside the list is red" --contains "function outside" -- lint "$WS/setcfg.sql"
before_end splitfn "SELECT pg_sleep
(1);"
assert_red "a function call split across lines is red" --contains "function outside" -- lint "$WS/splitfn.sql"
mutant lit_rows '{sub(/^SELECT .HAS_ROWS=. [|][|] .*$/, "SELECT '"'"'HAS_ROWS=true'"'"';")} {print}'
assert_red "a literal in place of the computed HAS_ROWS line is red" --contains "not computed" \
  -- lint "$WS/lit_rows.sql"
mutant lit_payout '{sub(/^SELECT .PAYOUT_ROWS=. [|][|] .*$/, "SELECT '"'"'PAYOUT_ROWS=true'"'"';")} {print}'
assert_red "a literal in place of the computed PAYOUT_ROWS line is red" --contains "not computed" \
  -- lint "$WS/lit_payout.sql"
mutant lit_role '{sub(/^SELECT .ROLE=. [|][|] current_user;$/, "SELECT '"'"'ROLE=pg_read_all_data'"'"';")} {print}'
assert_red "a literal in place of the computed ROLE line is red" --contains "not computed" -- lint "$WS/lit_role.sql"
before_end extra_db "SELECT 'DB=crm_db';"
assert_red "an extra literal proof line is red" --contains "written another way" -- lint "$WS/extra_db.sql"

# ── the driver: host key pin, ssh options, stdin ─────────────────────────────
guard_test_shim "$SHIMS" ssh-keyscan '#!/usr/bin/env bash
echo "fakehost ssh-ed25519 AAAAFAKEKEY"'
guard_test_shim "$SHIMS" ssh-keygen '#!/usr/bin/env bash
echo "256 $FAKE_FP fakehost (ED25519)"'
guard_test_shim "$SHIMS" ssh '#!/usr/bin/env bash
printf "%s\n" "$@" >"$FAKE_SSH_LOG"
cat >"$FAKE_SSH_LOG.stdin"
[ -n "${FAKE_SSH_ERR:-}" ] && printf "%s\n" "$FAKE_SSH_ERR" >&2
[ -n "${FAKE_SSH_OUT:-}" ] && cat "$FAKE_SSH_OUT"
exit "${FAKE_SSH_RC:-0}"'
# macOS has no timeout; the fake ssh needs no deadline.
command -v timeout >/dev/null || guard_test_shim "$SHIMS" timeout '#!/usr/bin/env bash
shift 3
exec "$@"'
PIN="$(sed -n "s/^HOST_KEY_FINGERPRINT='\(SHA256:[^']*\)'$/\1/p" "$CHECK")"
SSH_LOG="$WS/ssh.log"

# drive <want> <fp> <out file> <rc> [detail] [stderr]: one default-mode run.
drive() {
  local want="$1" fp="$2" outf="$3" rc="$4" detail="${5:-}" err="${6:-}" out
  rm -f "$SSH_LOG" "$SSH_LOG.stdin" "$DETAIL_FILE"
  out="$(PATH="$SHIMS/bin:$PATH" FAKE_FP="$fp" FAKE_SSH_LOG="$SSH_LOG" FAKE_SSH_OUT="$outf" \
    FAKE_SSH_RC="$rc" FAKE_SSH_ERR="$err" VPS_HOST=203.0.113.7 VPS_USER=deploy \
    VPS_SSH_KEY=fake-key bash "$CHECK")" || { echo "exit $?"; return 1; }
  printf '%s\n' "$out"
  [ "$out" = "finance invariants verdict: $want" ] || { echo "verdict is not $want"; return 1; }
  [ -z "$detail" ] || grep -qF -- "$detail" "$DETAIL_FILE" || { echo "detail lacks: $detail"; return 1; }
}

assert_green "the pinned fingerprint equals the restore drill's" -- grep -qF "fingerprint: $PIN" "$DRILL_WF"
assert_green "driver: pinned host key and a clean block: ok" -- drive ok "$PIN" "$WS/clean.txt" 0
assert_green "driver: ssh pins the host key strictly" -- grep -qx 'StrictHostKeyChecking=yes' "$SSH_LOG"
assert_green "driver: ssh never asks for a password" -- grep -qx 'BatchMode=yes' "$SSH_LOG"
assert_green "driver: ssh stdin is exactly the sql file" -- cmp -s "$SQL" "$SSH_LOG.stdin"
assert_green "driver: the remote psql session is read-only, runs as the read role and refuses row level security" \
  -- grep -qF "PGOPTIONS='-c default_transaction_read_only=on -c role=pg_read_all_data -c row_security=off'" "$SSH_LOG"
assert_green "driver: ssh reads no global known_hosts file" -- grep -qx 'GlobalKnownHostsFile=/dev/null' "$SSH_LOG"
assert_green "driver: the remote psql stops on the first error" -- grep -qF 'ON_ERROR_STOP=1' "$SSH_LOG"
assert_red "driver: an EXPECTED_DB of another shape is not ok" \
  -- eval 'EXPECTED_DB="crm_db;x" drive ok "$PIN" "$WS/clean.txt" 0'
assert_green "driver: an EXPECTED_DB of another shape is not_run before ssh" \
  -- eval 'EXPECTED_DB="crm_db;x" drive not_run "$PIN" "$WS/clean.txt" 0 "EXPECTED_DB" && test ! -e "$SSH_LOG"'
assert_red "driver: a host key with another fingerprint is not ok" \
  -- drive ok "SHA256:someotherkey" "$WS/clean.txt" 0
assert_green "driver: another fingerprint is not_run and ssh is never called" \
  -- eval 'drive not_run "SHA256:someotherkey" "$WS/clean.txt" 0 "pinned fingerprint" && test ! -e "$SSH_LOG"'
assert_green "driver: a violation" -- drive violations "$PIN" "$WS/viol.txt" 0 "settled_exceeds_amount=2"
assert_green "driver: ssh failure (255) is not_run" -- drive not_run "$PIN" "$WS/empty.txt" 255 "exit 255"
assert_green "driver: a read-only refusal (25006) keeps only the sqlstate" \
  --not-contains "cannot execute" \
  -- drive not_run "$PIN" "$WS/empty.txt" 3 "sqlstate 25006" \
  "psql:<stdin>:40: ERROR:  25006: cannot execute UPDATE in a read-only transaction"
assert_green "driver: the sql error text stays out of the detail" \
  -- eval '! grep -q "cannot execute" "$DETAIL_FILE"'
assert_green "driver: a missing secret is not_run" -- eval \
  'out="$(VPS_HOST= VPS_USER=deploy VPS_SSH_KEY=k bash "$CHECK")"; [ "$out" = "finance invariants verdict: not_run" ]'
assert_red "driver: a broken sql file is never sent" \
  -- eval 'FI_SQL_FILE="$WS/commit.sql" drive ok "$PIN" "$WS/clean.txt" 0'
assert_green "driver: a broken sql file is not_run before ssh" \
  -- eval 'FI_SQL_FILE="$WS/commit.sql" drive not_run "$PIN" "$WS/clean.txt" 0 "sql lint" && test ! -e "$SSH_LOG"'

# Bounds nest: the remote timeout fires before the ssh timeout, and the ssh
# timeout before the job's timeout-minutes, so each layer reports its own cause.
# bounds_problem <check> <workflow>: prints the first problem, non-zero.
bounds_problem() {
  local r s j
  r="$(sed -n 's/^REMOTE="timeout -k 10 \([0-9][0-9]*\) .*/\1/p' "$1")"
  s="$(sed -n 's/^timeout -k 10 "${FI_SSH_TIMEOUT:-\([0-9][0-9]*\)}" ssh .*/\1/p' "$1")"
  j="$(sed -n 's/^    timeout-minutes: \([0-9][0-9]*\)$/\1/p' "$2")"
  { [ -n "$r" ] && [ -n "$s" ] && [ -n "$j" ]; } || { echo "a bound not found"; return 1; }
  [ "$r" -lt "$s" ] || { echo "remote bound $r is not below ssh bound $s"; return 1; }
  [ "$s" -lt $((j * 60)) ] || { echo "ssh bound $s is not below the job bound $((j * 60))"; return 1; }
}
assert_green "bounds: remote < ssh < job timeout-minutes" -- bounds_problem "$CHECK" "$WF"
sed 's/^REMOTE="timeout -k 10 [0-9]* /REMOTE="timeout -k 10 240 /' "$CHECK" >"$WS/bounds-remote.sh"
assert_red "bounds: a remote bound raised to the ssh bound is red" --contains "remote bound" \
  -- bounds_problem "$WS/bounds-remote.sh" "$WF"
sed 's/FI_SSH_TIMEOUT:-[0-9]*}" ssh/FI_SSH_TIMEOUT:-600}" ssh/' "$CHECK" >"$WS/bounds-ssh.sh"
assert_red "bounds: an ssh bound raised to the job bound is red" --contains "ssh bound" \
  -- bounds_problem "$WS/bounds-ssh.sh" "$WF"
sed 's/^    timeout-minutes: [0-9]*$/    timeout-minutes: 4/' "$WF" >"$WS/bounds-job.yml"
assert_red "bounds: a job bound lowered below the ssh bound is red" --contains "job bound" \
  -- bounds_problem "$CHECK" "$WS/bounds-job.yml"
grep -v '^REMOTE=' "$CHECK" >"$WS/bounds-none.sh"
assert_red "bounds: a missing bound is red" --contains "not found" -- bounds_problem "$WS/bounds-none.sh" "$WF"

# ── the workflow ─────────────────────────────────────────────────────────────
# wf_problem <file>: prints the first problem, non-zero; silent and 0 when fine.
wf_problem() {
  local f="$1" outs
  grep -qF "cron: '47 4 * * *'" "$f" || { echo "no nightly cron"; return 1; }
  grep -qE '^  workflow_dispatch:' "$f" || { echo "no workflow_dispatch"; return 1; }
  grep -qF "if: \${{ github.ref == 'refs/heads/main' }}" "$f" || { echo "not main-only"; return 1; }
  # The job holds secrets: it runs on the trusted runner variable, default ubuntu-latest.
  grep -qxF "    runs-on: \${{ vars.CI_RUNNER_TRUSTED || 'ubuntu-latest' }}" "$f" ||
    { echo "runs-on is not the trusted runner variable"; return 1; }
  ! grep -v '^[[:space:]]*#' "$f" | grep -qE 'appleboy|capture_stdout' || { echo "uses the capturing ssh action"; return 1; }
  ! grep -qF '${{ runner.' "$f" || { echo "runner context in the workflow"; return 1; }
  grep -qx '        run: bash scripts/devops/check-finance-invariants.sh' "$f" || { echo "no check step"; return 1; }
  grep -qx '          KIND: finance-invariants' "$f" || { echo "no alert kind"; return 1; }
  grep -qF './scripts/devops/post-merge-alert.sh' "$f" || { echo "no alert"; return 1; }
  outs="$(grep -oE 'steps\.fi\.outputs\.[A-Za-z_]+' "$f" | sort -u)"
  [ "$outs" = "steps.fi.outputs.verdict" ] || { echo "reads a check output other than verdict"; return 1; }
  grep -qF '[ "$VERDICT" != "ok" ]' "$f" || { echo "no fail step on a verdict other than ok"; return 1; }
}
assert_green "the workflow has the required shape" -- wf_problem "$WF"
sed 's/^  workflow_dispatch:/  push:/' "$WF" >"$WS/wf-nodispatch.yml"
assert_red "a workflow without workflow_dispatch is red" --contains "no workflow_dispatch" \
  -- wf_problem "$WS/wf-nodispatch.yml"
{ cat "$WF"; echo '      - uses: appleboy/ssh-action@x'; } >"$WS/wf-appleboy.yml"
assert_red "a workflow using the capturing ssh action is red" --contains "capturing" \
  -- wf_problem "$WS/wf-appleboy.yml"
{ cat "$WF"; echo '        run: echo ${{ steps.fi.outputs.detail }}'; } >"$WS/wf-detail.yml"
assert_red "a workflow printing another check output is red" --contains "other than verdict" \
  -- wf_problem "$WS/wf-detail.yml"
grep -vF '[ "$VERDICT" != "ok" ]' "$WF" >"$WS/wf-nofail.yml"
assert_red "a workflow that cannot go red is red" --contains "no fail step" -- wf_problem "$WS/wf-nofail.yml"
awk '/^    runs-on:/{print "    runs-on: ubuntu-latest"; next} {print}' "$WF" >"$WS/wf-hardrunner.yml"
assert_red "a hard-coded runner instead of the trusted variable is red" --contains "trusted runner" \
  -- wf_problem "$WS/wf-hardrunner.yml"

# ── the alert kind ───────────────────────────────────────────────────────────
# The dry run prints with printf %q, whose quoting depends on the locale
# (backslash-escaped spaces under UTF-8, $'...' under C). Dropping every
# backslash makes the plain-space substrings below match in both.
alert() {
  local out rc=0
  out="$(env DRY_RUN=1 KIND=finance-invariants ALERT_REPO=example/private COMMIT_SHA=0123456789abcdef \
    RUN_URL=https://example.invalid/run "$@" bash "$GUARD_DIR/post-merge-alert.sh" 2>&1)" || rc=$?
  printf '%s\n' "${out//\\/}"
  return "$rc"
}
assert_green "alert: a red verdict opens a finance-invariants-red issue" \
  --contains "finance-invariants-red" --contains "Nightly finance invariant check red" \
  -- alert RESULT=failure FAILED_LEGS=not_run
assert_green "alert: the next ok closes the open issue" --contains "gh issue close 5" --contains "finance invariant check is ok again" \
  -- alert RESULT=success DRY_RUN_OPEN_ISSUE=5

guard_test_summary "check-finance-invariants"
