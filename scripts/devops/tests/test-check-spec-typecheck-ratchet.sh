#!/usr/bin/env bash
# test-check-spec-typecheck-ratchet.sh — proves scripts/devops/check-spec-typecheck-ratchet.mjs
# fails on a new or increased per-file spec type-error count, passes on a drop,
# and refuses (exit 2) when tsc did not actually look.
#
# A run that checked types prints "Check time: <n>s" (tsc --diagnostics). After a
# syntax or a config error tsc 5.9 skips the type check and prints 0.00s.
#
# tsc output is canned (SPEC_RATCHET_TSC_OUTPUT_FILE + SPEC_RATCHET_TSC_EXIT) and
# the baseline lives in the temp workspace (SPEC_RATCHET_BASELINE), so no tsc run
# and no write to the real baseline.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-spec-typecheck-ratchet.mjs"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

cat >"$WS/baseline.json" <<'EOF'
{
  "generated": "2026-12-15",
  "total": 3,
  "files": {
    "apps/api/src/a.spec.ts": 2,
    "apps/api/src/b.spec.ts": 1
  }
}
EOF

cat >"$WS/same.txt" <<'EOF'
apps/api/src/a.spec.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.
apps/api/src/a.spec.ts(2,1): error TS2322: Type 'string' is not assignable to type 'number'.
apps/api/src/b.spec.ts(3,5): error TS2345: Argument of type 'x' is not assignable.
  Continuation line of a multi-line message.
EOF

cat >"$WS/new-file.txt" <<'EOF'
apps/api/src/a.spec.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.
apps/api/src/a.spec.ts(2,1): error TS2322: Type 'string' is not assignable to type 'number'.
apps/api/src/b.spec.ts(3,5): error TS2345: Argument of type 'x' is not assignable.
apps/api/src/clean.spec.ts(9,9): error TS2339: Property 'nope' does not exist on type 'Foo'.
EOF

cat >"$WS/increased.txt" <<'EOF'
apps/api/src/a.spec.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.
apps/api/src/a.spec.ts(2,1): error TS2322: Type 'string' is not assignable to type 'number'.
apps/api/src/b.spec.ts(3,5): error TS2345: Argument of type 'x' is not assignable.
apps/api/src/b.spec.ts(4,5): error TS2554: Expected 2 arguments, but got 1.
EOF

cat >"$WS/decreased.txt" <<'EOF'
apps/api/src/a.spec.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.
EOF

: >"$WS/zero.txt"
printf '%s\n' 'Error: Cannot find module typescript/lib/tsc.js' '    at Module._resolveFilename' >"$WS/crash.txt"

cat >"$WS/unsorted.txt" <<'EOF'
apps/api/src/z.spec.ts(1,1): error TS2322: x
apps/api/src/m.spec.ts(1,1): error TS2322: x
apps/api/src/z.spec.ts(2,1): error TS2322: x
apps/api/src/a.spec.ts(1,1): error TS2322: x
EOF

for f in same new-file increased decreased zero unsorted; do
  printf 'Check time:     12.34s\n' >>"$WS/$f.txt"
done

# One parse error in a baselined file: the only output of the whole run.
cat >"$WS/syntax.txt" <<'EOF'
apps/api/src/a.spec.ts(1,24): error TS1109: Expression expected.
Check time:      0.00s
EOF

cat >"$WS/config.txt" <<'EOF'
error TS18003: No inputs were found in config file 'apps/api/tsconfig.spec.json'.
Check time:      0.00s
EOF

# tsc checks types after an unknown compiler option, so the check time is above zero.
cat >"$WS/unknown-option.txt" <<'EOF'
apps/api/tsconfig.spec.json(4,5): error TS5023: Unknown compiler option 'noSuchOption'.
Check time:     12.34s
EOF
{ echo "error TS5023: Unknown compiler option 'noSuchOption'."; echo 'Check time:     12.34s'; } \
  >"$WS/unknown-option-global.txt"

grep -v '^Check time' "$WS/same.txt" >"$WS/no-check-time.txt"

# Semantic errors of the TS1xxx range exist too; they do not stop the type check.
cat >"$WS/semantic-ts1.txt" <<'EOF'
apps/api/src/a.spec.ts(1,1): error TS1343: The 'import.meta' meta-property is not allowed.
Check time:     12.34s
EOF

run_guard() {
  SPEC_RATCHET_TSC_OUTPUT_FILE="$1" SPEC_RATCHET_TSC_EXIT="$2" SPEC_RATCHET_BASELINE="${3:-$WS/baseline.json}" \
    node "$GUARD" ${4:+"$4"}
}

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

assert_green "same counts as baseline -> pass" \
  --contains "total 3 / baseline 3" --contains "regressions 0" -- \
  run_guard "$WS/same.txt" 2

assert_red "clean file gains an error -> fail naming it" \
  --contains "apps/api/src/clean.spec.ts has 1 errors (baseline 0)" --contains "TS2339" -- \
  run_guard "$WS/new-file.txt" 2
assert_exit_code "new-file regression exits 1" 1 run_guard "$WS/new-file.txt" 2

assert_red "file count rises above baseline -> fail" \
  --contains "apps/api/src/b.spec.ts has 2 errors (baseline 1)" -- \
  run_guard "$WS/increased.txt" 2
assert_exit_code "increase exits 1" 1 run_guard "$WS/increased.txt" 2
assert_red "the failure text allows --update for a renamed file" --contains "renamed" -- \
  run_guard "$WS/new-file.txt" 2

assert_green "count drops -> pass with a notice" \
  --contains "::notice file=apps/api/src/a.spec.ts" --contains "--update" -- \
  run_guard "$WS/decreased.txt" 2

assert_green "zero errors with tsc exit 0 -> pass" --contains "total 0 / baseline 3" -- \
  run_guard "$WS/zero.txt" 0

assert_red "tsc exit non-zero with no parsable diagnostics -> refuse" \
  --contains "cannot look" --contains "Cannot find module" -- \
  run_guard "$WS/crash.txt" 1
assert_exit_code "crash exits 2, not 1" 2 run_guard "$WS/crash.txt" 1

assert_red "syntax error in a baselined file -> refuse" \
  --contains "did not check types" --contains "TS1109" -- \
  run_guard "$WS/syntax.txt" 2
assert_exit_code "syntax error exits 2" 2 run_guard "$WS/syntax.txt" 2
assert_red "no check time in the output -> refuse" --contains "did not check types" -- \
  run_guard "$WS/no-check-time.txt" 2
assert_green "a semantic TS1xxx error is counted, not refused" --contains "total 1 / baseline 3" -- \
  run_guard "$WS/semantic-ts1.txt" 2

assert_red "--update after a config error -> refuse" --contains "TS18003" -- \
  run_guard "$WS/config.txt" 2 "$WS/config-baseline.json" --update
assert_red "the refused --update wrote no baseline" --contains "baseline not found" -- \
  run_guard "$WS/same.txt" 2 "$WS/config-baseline.json"

for f in unknown-option unknown-option-global; do
  assert_red "--update after $f -> refuse" --contains "refuses a config error" --contains "TS5023" -- \
    run_guard "$WS/$f.txt" 2 "$WS/$f-baseline.json" --update
  assert_red "the refused --update after $f wrote no baseline" --contains "baseline not found" -- \
    run_guard "$WS/same.txt" 2 "$WS/$f-baseline.json"
  assert_exit_code "the normal check after $f exits 1" 1 run_guard "$WS/$f.txt" 2
done

for bad in '"2"' 0 -1 1.5 null; do
  printf '{"total": 1, "files": {"apps/api/src/a.spec.ts": %s, "apps/api/src/b.spec.ts": 1}}\n' "$bad" \
    >"$WS/bad-baseline.json"
  assert_red "baseline count $bad -> refuse" --contains "is not a positive integer" -- \
    run_guard "$WS/same.txt" 2 "$WS/bad-baseline.json"
done

assert_red "missing baseline -> refuse" --contains "baseline not found" -- \
  run_guard "$WS/same.txt" 2 "$WS/no-such-baseline.json"

assert_green "--update writes the baseline" --contains "4 errors in 3 files" -- \
  run_guard "$WS/unsorted.txt" 2 "$WS/new-baseline.json" --update

expected_keys='apps/api/src/a.spec.ts,apps/api/src/m.spec.ts,apps/api/src/z.spec.ts|4|2'
got_keys="$(node -e '
  const b = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(Object.keys(b.files).join(",") + "|" + b.total + "|" + b.files["apps/api/src/z.spec.ts"]);
' "$WS/new-baseline.json" 2>&1)"
if [ "$got_keys" = "$expected_keys" ]; then
  GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
  echo "PASS  [green] --update baseline keys are sorted with correct counts"
else
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  echo "FAIL  [green] --update baseline keys: expected '$expected_keys', got '$got_keys'"
fi

assert_green "updated baseline then passes the same output" --contains "regressions 0" -- \
  run_guard "$WS/unsorted.txt" 2 "$WS/new-baseline.json"

guard_test_summary "test-check-spec-typecheck-ratchet"
