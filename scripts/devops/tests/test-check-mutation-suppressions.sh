#!/usr/bin/env bash
# test-check-mutation-suppressions.sh — proves
# scripts/devops/check-mutation-suppressions.mjs goes RED for every way of
# switching a mutant off without saying why (task-mutation-gate, 2026-08-11).
#
# The guard takes a scan root as its one argument, so every case here is a
# throwaway directory holding one fabricated source file. The guard itself is
# the real, unmodified one CI runs.
#
# The sharpest negative is `placeholder-reason`: the suppression carries a reason
# that reads like a reason — `Ignored using a comment` — and is StrykerJS's OWN
# filler for "no reason was given" (@stryker-mutator/instrumenter,
# directive-bookkeeper.js `DEFAULT_REASON`). It is 22 alphanumerics long, so a
# "reason must be at least N characters" check passes it. That is not a
# hypothetical: the mutation gate's first report-side check had exactly that
# shape and let a reasonless suppression through green, which is why both the
# gate and this guard now reject the string by value. A guard that can be
# satisfied by the tool's own placeholder is decorative.
#
# `file-scoped` is the second one that matters: `// Stryker disable all` with a
# perfectly good reason still switches mutation off for the entire rest of the
# file, including code nobody has written yet. It must be red even though its
# reason is impeccable.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-mutation-suppressions.mjs"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, $2 = the suppression comment line (may be empty).
# Writes <ws>/<name>/src/thing.ts and echoes the root to scan.
new_case() {
  local name="$1" directive="$2"
  local root="$WS/$name"
  mkdir -p "$root/src"
  {
    printf 'export function pick(a: number, b: number): number {\n'
    [ -n "$directive" ] && printf '  %s\n' "$directive"
    printf '  return a > b ? a : b\n'
    printf '}\n'
  } >"$root/src/thing.ts"
  printf '%s' "$root"
}

CLEAN="$(new_case clean '')"
GOOD="$(new_case good '// Stryker disable next-line ConditionalExpression: both branches render identically, no assertion can tell them apart')"
RESTORE="$(new_case restore '// Stryker restore all')"
NO_REASON="$(new_case no-reason '// Stryker disable next-line ConditionalExpression')"
EMPTY_REASON="$(new_case empty-reason '// Stryker disable next-line ConditionalExpression:')"
PLACEHOLDER="$(new_case placeholder-reason '// Stryker disable next-line ConditionalExpression: Ignored using a comment')"
SHORT_REASON="$(new_case short-reason '// Stryker disable next-line ConditionalExpression: eq')"
FILE_SCOPED="$(new_case file-scoped '// Stryker disable all: this whole file is unusual and I would rather not explain it per line')"

# backlog #123 — $1 = case name, $2 = the directive, $3 = the line after the
# directive's code line. Writes a directive above `return items` and echoes the
# root to scan.
new_chain_case() {
  local name="$1" directive="$2" after="$3"
  local root="$WS/$name"
  mkdir -p "$root/src"
  {
    printf 'export function pick(items: number[]): number[] {\n'
    printf '  %s\n' "$directive"
    printf '  return items\n'
    printf '%s\n' "$after"
    printf '}\n'
  } >"$root/src/thing.ts"
  printf '%s' "$root"
}

GOOD_DIRECTIVE='// Stryker disable next-line MethodExpression: the filter is a no-op on every input this function receives'
CHAINED="$(new_chain_case chained "$GOOD_DIRECTIVE" '    .filter((n) => n > 0)')"
CHAINED_OPTIONAL="$(new_chain_case chained-optional "$GOOD_DIRECTIVE" '    ?.filter((n) => n > 0)')"
CHAINED_NO_REASON="$(new_chain_case chained-no-reason '// Stryker disable next-line MethodExpression' '    .filter((n) => n > 0)')"
NOT_CHAINED="$(new_chain_case not-chained "$GOOD_DIRECTIVE" '  // a comment, not a chain link')"
SPREAD_NOT_CHAINED="$(new_chain_case spread-not-chained "$GOOD_DIRECTIVE" '    ...rest,')"

# SPEC-M-1 (PR #1648) — $1 = case name, $2 = the link line the directive sits
# above ('mid' = a middle link, 'last' = the last link). Every call node of the
# chain starts on the head line, so a directive above a link suppresses nothing.
new_link_case() {
  local root="$WS/$1"
  mkdir -p "$root/src"
  {
    printf 'export function pick(items: number[]): number[] {\n'
    printf '  return items\n'
    [ "$2" = "mid" ] && printf '    %s\n' "$GOOD_DIRECTIVE"
    printf '    .filter((n) => n > 0)\n'
    [ "$2" = "last" ] && printf '    %s\n' "$GOOD_DIRECTIVE"
    printf '    ?.map((n) => n * 2)\n'
    printf '}\n'
  } >"$root/src/thing.ts"
  printf '%s' "$root"
}
ABOVE_MID_LINK="$(new_link_case above-mid-link mid)"
ABOVE_LAST_LINK="$(new_link_case above-last-link last)"

echo "== test-check-mutation-suppressions.sh =="
echo

assert_green "no suppressions at all — nothing to complain about" \
  --contains "0 suppression(s)" \
  -- node "$GUARD" "$CLEAN"

assert_green "line-scoped suppression with a written reason is accepted" \
  --contains "1 suppression(s)" \
  --contains "states a reason" \
  -- node "$GUARD" "$GOOD"

assert_green "\`Stryker restore\` needs no reason — it turns mutation back ON" \
  -- node "$GUARD" "$RESTORE"

assert_red "suppression with NO reason" \
  --contains "suppression with no reason" \
  -- node "$GUARD" "$NO_REASON"

assert_red "suppression with a bare colon and nothing after it" \
  --contains "suppression with no reason" \
  -- node "$GUARD" "$EMPTY_REASON"

assert_red "reason is Stryker's own 'no reason given' placeholder (22 chars — passes any length check)" \
  --contains "placeholder" \
  -- node "$GUARD" "$PLACEHOLDER"

assert_red "reason too short to mean anything" \
  --contains "too short" \
  -- node "$GUARD" "$SHORT_REASON"

assert_red "file-scoped disable, however well argued, switches the gate off for everything below it" \
  --contains "file-scoped" \
  -- node "$GUARD" "$FILE_SCOPED"

assert_green "a suppression above a multi-line member chain is WARNED, and the exit code stays 0" \
  --contains "WARN chained-call suppression: src/thing.ts:2" \
  --contains "1 chained-call suppression warning(s)" \
  --contains "states a reason" \
  -- node "$GUARD" "$CHAINED"

assert_green "the head-line warning names over-suppression of the links below" \
  --contains "above a chain head: it also suppresses the method mutants of every link below" \
  -- node "$GUARD" "$CHAINED"

assert_red "a directive directly above a middle chain link binds to nothing (backlog 315)" \
  --contains "FAIL  src/thing.ts:3" \
  --contains "binds to nothing" \
  -- node "$GUARD" "$ABOVE_MID_LINK"

assert_red "a directive directly above the LAST chain link (?.) binds to nothing" \
  --contains "FAIL  src/thing.ts:4" \
  --contains "binds to nothing" \
  -- node "$GUARD" "$ABOVE_LAST_LINK"

# backlog 579 — $1 = case name, $2 = the line after the directive (empty: end of file).
new_unbound_case() {
  local root="$WS/$1"
  mkdir -p "$root/src"
  {
    printf 'const a = b\n%s\n\n' "$GOOD_DIRECTIVE"
    printf '// an ordinary comment is skipped\n'
    [ -n "$2" ] && printf '  %s\n' "$2"
  } >"$root/src/thing.tsx"
  printf '%s' "$root"
}
n=0
for after in '' '}' '} catch {' ')' ']' '/>' '>' 'else {'; do
  n=$((n + 1))
  assert_red "a directive above \"${after:-end of file}\" binds to nothing" \
    --contains "FAIL  src/thing.tsx:2" \
    --contains "binds to nothing" \
    -- node "$GUARD" "$(new_unbound_case "unbound-$n" "$after")"
done
for after in 'elsewhere()' '{ a: 1 }' '...rest,' '(x) => x' '<br />' ': 1'; do
  n=$((n + 1))
  assert_green "control: a directive above \"$after\" is accepted" \
    --contains "1 suppression(s)" \
    -- node "$GUARD" "$(new_unbound_case "bound-$n" "$after")"
done

# A block comment between the directive and the next code is skipped like a `//` one.
for after in '/* note */' '/* note */ }' $'/* two\n  lines */\n  }' '/* a */ /* b */ }' \
  $'/* note */ // more\n  }' $'/* never closed\n  run()' $'/* two\r\n  lines */\r\n  }\r'; do
  n=$((n + 1))
  assert_red "a directive above \"$after\" binds to nothing" \
    --contains "FAIL  src/thing.tsx:2" \
    --contains "binds to nothing" \
    -- node "$GUARD" "$(new_unbound_case "unbound-$n" "$after")"
done
for after in '/* note */ run()' $'/* two\n  lines */\n  run()' '/* a */ /* b */ run()' \
  $'/* two\r\n  lines */\r\n  run()\r'; do
  n=$((n + 1))
  assert_green "control: a directive above \"$after\" is accepted" \
    --contains "1 suppression(s)" \
    -- node "$GUARD" "$(new_unbound_case "bound-$n" "$after")"
done

JSX="$WS/jsx"
mkdir -p "$JSX/src"
printf 'const a = (\n  <p>\n    {/* %s */}\n    <br />\n  </p>\n)\n' "${GOOD_DIRECTIVE#// }" >"$JSX/src/thing.tsx"
assert_red "a directive in a JSX comment is a child, not a leading comment: it binds to nothing" \
  --contains "FAIL  src/thing.tsx:3" \
  --contains "binds to nothing" \
  -- node "$GUARD" "$JSX"

REASON="${GOOD_DIRECTIVE#// }"
# $1 = case name, $2 = printf text that replaces the child of <p>.
new_jsx_case() {
  mkdir -p "$WS/$1/src"
  { printf 'const a = (\n  <p>\n'; printf '%b' "$2"; printf '  </p>\n)\n'; } >"$WS/$1/src/thing.tsx"
  printf '%s' "$WS/$1"
}
assert_red "...also when the closing brace of the JSX comment is on a later line" \
  --contains "FAIL  src/thing.tsx:3" --contains "binds to nothing" \
  -- node "$GUARD" "$(new_jsx_case jsx-multi "    {/* $REASON\n        in two lines */\n    }\n    <br />\n")"
# Stryker 9.6.1 honours these: the comment leads the expression in the same braces.
assert_green "a block comment before its own expression, on one line, is accepted (CR-M-1)" \
  --contains "1 suppression(s)" \
  -- node "$GUARD" "$(new_jsx_case jsx-expr "    {/* $REASON */ n > 9 ? 'i' : 'j'}\n")"
assert_green "...and with the expression on the next line" \
  --contains "1 suppression(s)" \
  -- node "$GUARD" "$(new_jsx_case jsx-expr-next "    {/* $REASON\n        in two lines */\n      n > 9 ? 'i' : 'j'}\n")"
assert_red "code after the comment is not a reason" \
  --contains "suppression with no reason" \
  -- node "$GUARD" "$(new_jsx_case jsx-no-reason "    {/* Stryker disable next-line all */ longEnoughName > 9 ? 'i' : 'j'}\n")"

# A directive is inside a block comment only when `/*` or a JSDoc `*` stands directly before it.
new_line_case() { # $1 = case name, $2 = printf text of the whole file
  mkdir -p "$WS/$1/src"
  printf '%b' "$2" >"$WS/$1/src/thing.ts"
  printf '%s' "$WS/$1"
}
n=0
for note in '/* Stryker note */' '/* Stryker restore all */'; do
  n=$((n + 1))
  assert_red "\"$note\" does not hide a file-scoped disable later on the line (CR-H-1)" \
    --contains "file-scoped" \
    -- node "$GUARD" "$(new_line_case "note-$n" "$note // Stryker disable all\nconst a = b > c\n")"
done
assert_red "\"/* see Stryker docs */\" does not hide a directive without a reason (CR-H-1)" \
  --contains "suppression with no reason" \
  -- node "$GUARD" "$(new_line_case note-docs "/* see Stryker docs */ // Stryker disable next-line all\nconst a = b > c\n")"
assert_green "\"*/\" inside a // reason does not cut the reason (CR-M-2)" \
  --contains "1 suppression(s)" \
  -- node "$GUARD" "$(new_line_case glob-reason "// Stryker disable next-line all: the glob src/**/x never matches here\nconst a = b > c\n")"
assert_green "\"/*\" inside a string before a // directive is not a block comment (CR-M-2)" \
  --contains "1 suppression(s)" \
  -- node "$GUARD" "$(new_line_case glob-string "const g = 'src/*' $GOOD_DIRECTIVE\nconst a = b > c\n")"
assert_green "a code line that starts with \"*\" is not a JSDoc line (CR-M-2)" \
  --contains "1 suppression(s)" \
  -- node "$GUARD" "$(new_line_case times "const x = 3\n  * 2 $GOOD_DIRECTIVE\nconst a = b > c\n")"
# The next line after a JSDoc body line is `*/`; the target is the code below it (CR-L-4).
assert_red "a directive in a JSDoc body binds to the code after the comment" \
  --contains "FAIL  src/thing.ts:3" --contains "binds to nothing" \
  -- node "$GUARD" "$(new_line_case jsdoc-unbound "if (a) b()\n/**\n * $REASON\n */\nelse c()\n")"
assert_green "control: the same JSDoc above a statement is accepted" \
  --contains "1 suppression(s)" \
  -- node "$GUARD" "$(new_line_case jsdoc-bound "/**\n * $REASON\n */\nconst a = b > c\n")"
assert_red "a directive in a comment that never closes binds to nothing" \
  --contains "binds to nothing" \
  -- node "$GUARD" "$(new_line_case unclosed "/* $REASON\nconst a = b > c\n")"

# Every directive that Stryker would honour is checked, also when it is not the first on its line.
n=0
for second in '/* Stryker disable all */' '// Stryker disable all'; do
  n=$((n + 1))
  assert_red "a good block directive does not hide \"$second\" after it" \
    --contains "file-scoped" \
    -- node "$GUARD" "$(new_line_case "second-$n" "/* $REASON */ $second\nconst a = b > c\n")"
done
assert_red "the second block directive on a line binds to the code after its own end" \
  --contains "binds to nothing" \
  -- node "$GUARD" "$(new_line_case second-bind "if (a) {\n/* note */ /* $REASON */ }\nconst a = b > c\n")"
assert_red "a directive on the line after \"/*\" is checked: file-scoped" \
  --contains "file-scoped" \
  -- node "$GUARD" "$(new_line_case opened-above "/*\nStryker disable all */ const a = b > c\n")"
assert_red "...and the code after it is not its reason" \
  --contains "suppression with no reason" \
  -- node "$GUARD" "$(new_line_case opened-above-code "/*\nStryker disable next-line all: */ const longEnoughName = b > c\n")"
assert_red "text after the mutator names does not hide a file-scoped disable" \
  --contains "file-scoped" \
  -- node "$GUARD" "$(new_line_case trailing "// Stryker disable all (temporary)\nconst a = b > c\n")"
assert_green "control: a comment that only quotes the directive is not one" \
  --contains "0 suppression(s)" \
  -- node "$GUARD" "$(new_line_case quoted "// a \`// Stryker disable next-line\` comment binds to a node\nconst a = b > c\n")"
assert_red "Windows line endings do not hide a file-scoped disable that has a reason" \
  --contains "file-scoped" \
  -- node "$GUARD" "$(new_line_case crlf "/**\r\n * Stryker disable all: this file is generated from a fixture\r\n */\r\nconst a = b > c\r\n")"

# The known list names the comment and excuses it once.
KNOWN_COMMENT='// Stryker disable next-line ConditionalExpression: fallback only if index is out of bounds'
new_known_case() { # $1 = case name, the rest = one comment each, all above an `else`
  local file="$WS/$1/apps/api/src/resumes/verification/contact-scan.ts"
  local root="$WS/$1"
  shift
  mkdir -p "$(dirname "$file")"
  printf '%s\nelse {\n' "$@" >"$file"
  printf '%s' "$root"
}
assert_green "a known unbound comment is excused" \
  --contains "1 suppression(s)" -- node "$GUARD" "$(new_known_case known-one "$KNOWN_COMMENT")"
assert_red "...once: a second copy in the same file is an error" \
  --contains "contact-scan.ts:3" --not-contains "contact-scan.ts:1" \
  -- node "$GUARD" "$(new_known_case known-twice "$KNOWN_COMMENT" "$KNOWN_COMMENT")"
assert_red "...and another comment does not take its place when it goes (CR-L-1)" \
  --contains "contact-scan.ts:1" -- node "$GUARD" "$(new_known_case known-other "$GOOD_DIRECTIVE")"

# The Windows separator, provable on Linux: there `\` is a legal character of one file name.
mkdir -p "$WS/known-backslash/apps/api/src/resumes/verification" # Windows needs the folders
printf '%s\nelse {\n' "$KNOWN_COMMENT" >"$WS/known-backslash/apps\\api\\src\\resumes\\verification\\contact-scan.ts"
assert_green "...also when the path is written with backslashes" \
  --contains "1 suppression(s)" -- node "$GUARD" "$WS/known-backslash"

assert_green "this repository has no unbound directive beyond the known list" \
  -- node "$GUARD"

assert_green "an optional-chain continuation (?.) is warned too" \
  --contains "WARN chained-call suppression: src/thing.ts:2" \
  -- node "$GUARD" "$CHAINED_OPTIONAL"

assert_red "the warning never masks a real failure: a reasonless chained suppression stays red" \
  --contains "suppression with no reason" \
  --contains "WARN chained-call suppression: src/thing.ts:2" \
  -- node "$GUARD" "$CHAINED_NO_REASON"

assert_green "control: a suppression above a single-line statement is not warned" \
  --contains "0 chained-call suppression warning(s)" \
  --not-contains "WARN chained-call" \
  -- node "$GUARD" "$NOT_CHAINED"

assert_green "control: a spread (...) on the next line is not a chain link" \
  --contains "0 chained-call suppression warning(s)" \
  --not-contains "WARN chained-call" \
  -- node "$GUARD" "$SPREAD_NOT_CHAINED"

assert_green "control: the single-line fixture above is not warned" \
  --contains "0 chained-call suppression warning(s)" \
  --not-contains "WARN chained-call" \
  -- node "$GUARD" "$GOOD"

guard_test_summary "test-check-mutation-suppressions.sh"
