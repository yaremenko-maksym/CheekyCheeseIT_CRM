#!/usr/bin/env bash
# test-check-script-swallowed-failure.sh — proves scripts/devops/check-script-swallowed-failure.py
# goes RED on a committed script whose interior swallows a failing exit code (the backlog-275
# closing check: "commit a script whose interior swallows a failing exit code, no suppression
# note: CI must fail"), stays GREEN on the safe spellings, honours `swallow-ok` and the
# baseline, and refuses (exit 2) when its scope is empty or it cannot read its inputs.
#
# Every fixture body is written through a quoted heredoc: the guard skips heredoc bodies,
# so this test file does not trip the guard it tests when the real repo is scanned.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

GUARD="$GUARD_DIR/check-script-swallowed-failure.py"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# new_repo <name>: an empty git repo with an empty baseline. Script body comes on stdin
# and lands in scripts/devops/s.sh.
new_repo() {
  local r="$WS/$1"
  mkdir -p "$r/scripts/devops"
  (
    cd "$r" || exit 2
    git init -q -b main
    git config user.email test@example.invalid
    git config user.name test
    printf '# header\n' >scripts/devops/swallowed-failure-baseline.txt
  ) || { echo "FATAL: fixture $1"; exit 2; }
  printf '%s' "$r"
}
track() { git -C "$1" add -A >/dev/null; }
case_script() { # case_script <name>  (body on stdin) -> prints repo path
  local r
  r="$(new_repo "$1")"
  cat >"$r/scripts/devops/s.sh"
  track "$r"
  printf '%s' "$r"
}

R="$(case_script shape1 <<'EOF'
#!/usr/bin/env bash
n=$(ls /nonexistent 2>/dev/null | wc -l)
EOF
)"
assert_red "shape 1: stderr discarded into wc -l -> 1" \
  --contains "scripts/devops/s.sh:2: swallowed-count" --contains "fix:" --not-contains "could not look" \
  -- python3 "$GUARD" --root "$R"

R="$(case_script shape1jq <<'EOF'
count=$(curl -s "$URL" 2>&- | jq '. | length')
EOF
)"
assert_red "shape 1: 2>&- into jq length (pipe inside quotes not split) -> 1" \
  --contains "s.sh:1: swallowed-count" -- python3 "$GUARD" --root "$R"

R="$(case_script shape1multi <<'EOF'
total="$(git show "$REV:x" &>/dev/null \
  | grep -c foo)"
EOF
)"
assert_red "shape 1 across a backslash continuation -> 1" \
  --contains "s.sh:1: swallowed-count" -- python3 "$GUARD" --root "$R"

R="$(case_script shape2 <<'EOF'
grep -c needle file.txt && echo "found some"
EOF
)"
assert_red "shape 2: grep -c as a non-last && link -> 1" \
  --contains "s.sh:1: grep-c-in-and-chain" -- python3 "$GUARD" --root "$R"

R="$(case_script shape2assign <<'EOF'
n=$(grep -c needle file.txt) && echo "$n"
EOF
)"
assert_red "shape 2: n=\$(grep -c ...) && ... -> 1" \
  --contains "grep-c-in-and-chain" -- python3 "$GUARD" --root "$R"

R="$(case_script safe <<'EOF'
#!/usr/bin/env bash
echo start && grep -c needle file.txt
n=$(grep -c needle file.txt || true) && echo "$n"
[ "$(grep -c needle file.txt)" -gt 0 ] && echo many
local_fn() { local n=$(grep -c needle file.txt) && echo "$n"; }
out=$(ls /x 2>/dev/null) && echo "$out" | wc -l
echo "do not write: ls 2>/dev/null | wc -l"
echo 'nor grep -c x f && y'
cat > note.txt <<'NOTE'
ls /x 2>/dev/null | wc -l
NOTE
# ls /x 2>/dev/null | wc -l   (a comment)
EOF
)"
assert_green "safe spellings: counter last, || true, test bracket, local, quoted, heredoc, comment -> 0" \
  --contains "raw hits: 0" --contains "OK:" -- python3 "$GUARD" --root "$R"

R="$(case_script suppressed <<'EOF'
n=$(ls /x 2>/dev/null | wc -l)  # swallow-ok: an empty dir and a missing dir both mean zero here
# swallow-ok: legacy probe, the count is advisory only and never gates
m=$(ls /y 2>/dev/null | wc -l)
EOF
)"
assert_green "swallow-ok with a reason (same line and line above) -> 0" \
  --contains "suppressed: 2" --contains "OK:" -- python3 "$GUARD" --root "$R"

R="$(case_script shortreason <<'EOF'
n=$(ls /x 2>/dev/null | wc -l)  # swallow-ok: fine
EOF
)"
assert_red "swallow-ok with a reason under 10 chars -> 1" \
  --contains "reason is under 10 chars" -- python3 "$GUARD" --root "$R"

# Baseline: the hit is frozen, then the line moves down; it must still match.
R="$(case_script baseline <<'EOF'
n=$(ls /x 2>/dev/null | wc -l)
EOF
)"
python3 "$GUARD" --root "$R" --update >/dev/null
cat >"$R/scripts/devops/s.sh" <<'EOF'
#!/usr/bin/env bash
# moved down by two lines
n=$(ls   /x  2>/dev/null |   wc -l)
EOF
assert_green "baseline match with a shifted line number (and re-spaced) -> 0" \
  --contains "baseline entries: 1, new: 0" -- python3 "$GUARD" --root "$R"

cat >>"$R/scripts/devops/s.sh" <<'EOF'
n=$(ls /x 2>/dev/null | wc -l)
EOF
assert_red "baseline is a multiset: a second identical line is new -> 1" \
  --contains "new: 1" --contains "s.sh:4: swallowed-count" -- python3 "$GUARD" --root "$R"

printf '#!/usr/bin/env bash\necho fixed\n' >"$R/scripts/devops/s.sh"
assert_green "stale baseline entry -> ::notice::, still 0" \
  --contains "::notice::stale swallowed-failure baseline entry" -- python3 "$GUARD" --root "$R"

R="$(case_script shape2if <<'EOF'
if grep -c needle file.txt && echo more; then :; fi
EOF
)"
assert_red "shape 2 inside an if condition -> 1" \
  --contains "grep-c-in-and-chain" -- python3 "$GUARD" --root "$R"

# A `<<TAG` with no terminator (prose in a string) and a shift must not blind the rest.
R="$(case_script noblind <<'EOF'
msg="a note that goes on
and mentions <<EOF as text on its second line"
x=$(( 1 << 2 ))
n=$(ls /x 2>/dev/null | wc -l)
EOF
)"
assert_red "unterminated <<TAG and a << shift do not hide a later hit" \
  --contains "s.sh:4: swallowed-count" --contains "without a terminator line" \
  -- python3 "$GUARD" --root "$R"

# Top-level files are in scope (a plain `**/` pathspec would drop them).
R="$(new_repo toplevel)"
mkdir -p "$R/.claude/hooks" "$R/.husky/_"
cat >"$R/.claude/hooks/h.sh" <<'EOF'
n=$(ls /x 2>/dev/null | wc -l)
EOF
cat >"$R/.husky/pre-commit" <<'EOF'
grep -c needle file.txt && echo more
EOF
cat >"$R/.husky/_/husky.sh" <<'EOF'
grep -c needle file.txt && echo generated shim, out of scope
EOF
track "$R"
assert_red "top-level .claude/hooks/*.sh and .husky/* are scanned; .husky/_/ is not" \
  --contains ".claude/hooks/h.sh:1: swallowed-count" --contains ".husky/pre-commit:1: grep-c-in-and-chain" \
  --contains "raw hits: 2" -- python3 "$GUARD" --root "$R"

# Workflow run: blocks are in scope; the same text outside run: is not code.
R="$(new_repo workflow)"
mkdir -p "$R/.github/workflows"
cat >"$R/.github/workflows/ci.yml" <<'EOF'
name: "ls /x 2>/dev/null | wc -l"
jobs:
  a:
    steps:
      - name: ok
        run: |
          echo hi
          n=$(ls /x 2>/dev/null | wc -l)
        env:
          X: "grep -c a b && c"
      - run: grep -c a b && echo inline
EOF
track "$R"
assert_red "workflow run: block and inline run: hits are found, other keys are not" \
  --contains "ci.yml:8: swallowed-count" --contains "ci.yml:11: grep-c-in-and-chain" \
  --contains "raw hits: 2" -- python3 "$GUARD" --root "$R"

R="$(case_script untracked <<'EOF'
echo clean
EOF
)"
cat >"$R/scripts/devops/untracked.sh" <<'EOF'
n=$(ls /x 2>/dev/null | wc -l)
EOF
assert_green "untracked files are out of scope (git ls-files)" \
  --contains "files scanned: 1" -- python3 "$GUARD" --root "$R"

R="$(new_repo emptyscope)"
assert_red "empty scope -> 2" --contains "could not look" --contains "empty scope" \
  -- python3 "$GUARD" --root "$R"

mkdir -p "$WS/notgit"
assert_red "not a git repo -> 2" --contains "could not look" --contains "git ls-files failed" \
  -- python3 "$GUARD" --root "$WS/notgit"

R="$(case_script nobaseline <<'EOF'
echo clean
EOF
)"
rm "$R/scripts/devops/swallowed-failure-baseline.txt"
assert_red "missing baseline -> 2" --contains "could not look" --contains "cannot read baseline" \
  -- python3 "$GUARD" --root "$R"

python3 "$GUARD" --root "$WS/shape1" >/dev/null
rc=$?
python3 "$GUARD" --root "$WS/emptyscope" >/dev/null
rc2=$?
assert_green "exit codes are exactly 1 (violation) and 2 (could not look)" -- test "$rc:$rc2" = "1:2"

assert_green "real repo -> 0" --contains "new: 0" --contains "OK:" -- python3 "$GUARD"

guard_test_summary "test-check-script-swallowed-failure"
