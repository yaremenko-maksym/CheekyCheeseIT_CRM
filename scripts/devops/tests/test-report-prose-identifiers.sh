#!/usr/bin/env bash
# test-report-prose-identifiers.sh — proves scripts/devops/report-prose-identifiers.mjs reports a
# backtick identifier that lives only in comments (the #607 `priorSettled` shape, mentioned twice,
# declared nowhere), stays quiet on one that is declared, ignores backticks inside string literals,
# exits 0 on findings (report-only) and non-zero on a usage error.
#
# Runs against a fixture git repo under mktemp, never this worktree.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SCRIPT="$GUARD_DIR/report-prose-identifiers.mjs"

echo "== test-report-prose-identifiers.sh =="
echo

if ! node --check "$SCRIPT"; then
  echo "FATAL: syntax error in $SCRIPT"
  exit 1
fi

TMP="$(guard_test_workspace)"
trap 'rm -rf "$TMP"' EXIT
R="$TMP/repo"
mkdir -p "$R/src"
cat >"$R/src/a.ts" <<'EOF'
// The clamp uses `priorSettled` to cap the amount.
/*
 * Also see `realFn()` and `priorSettled` here, and `Ledger.realFn`.
 * `some phrase with spaces` and `src/a.ts` are not identifiers.
 */
export function realFn(): number {
  return 1
}
const s = '// `notAComment` inside a string'
const t = `template // \`inTemplate\` ${realFn()} still a string`
// After the template: `ghostAfterTemplate` is declared nowhere.
EOF
cat >"$R/src/b.sql" <<'EOF'
SELECT settled_amount FROM transactions;
EOF
cat >"$R/src/c.ts" <<'EOF'
// The column `settled_amount` lives in SQL, so it resolves.
export const x = 1
EOF
git -C "$R" init -q
git -C "$R" add src

run_in() { (cd "$R" && node "$SCRIPT" "$@"); }

assert_green "reports the comment-only name at both comment lines" \
  --contains "src/a.ts:1: \`priorSettled\` unresolved" \
  --contains "src/a.ts:3: \`priorSettled\` unresolved" \
  -- run_in src
assert_green "reports a comment after a template literal" \
  --contains "src/a.ts:11: \`ghostAfterTemplate\` unresolved" -- run_in src
assert_green "declared and dotted names resolve; strings and phrases are not comments" \
  --not-contains "realFn" --not-contains "notAComment" --not-contains "inTemplate" \
  --not-contains "some phrase" --not-contains "settled_amount" -- run_in src
assert_green "summary counts the findings" \
  --contains "SUMMARY files=2 mentions=6 unresolved=3 unresolved_distinct=2" -- run_in src
assert_green "--summary-only prints the summary alone" \
  --contains "unresolved=3" --not-contains "src/a.ts:1:" -- run_in --summary-only src

assert_red "a missing path is a usage error" --contains "no such path" -- run_in src/nope.ts
assert_red "an unknown option is a usage error" --contains "unknown option" -- run_in --bogus src
NOGIT="$TMP/plain"
mkdir -p "$NOGIT"
assert_red "outside a git repo is an error, not an empty report" --contains "git rev-parse" \
  -- sh -c "cd '$NOGIT' && GIT_CEILING_DIRECTORIES='$TMP' node '$SCRIPT' ."

guard_test_summary "test-report-prose-identifiers.sh"
