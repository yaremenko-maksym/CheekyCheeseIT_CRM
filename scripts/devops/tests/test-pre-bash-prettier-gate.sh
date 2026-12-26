#!/usr/bin/env bash
# test-pre-bash-prettier-gate.sh — proves .claude/hooks/pre-bash-prettier-gate.sh
# refuses a push whose changed files are not formatted, AND refuses just as
# loudly when it cannot check at all, BY EXECUTION against fake repos.
#
# WHY IT HAD NO TEST UNTIL 2026-09-01: the meta-guard
# scripts/devops/check-guard-tests-exist.sh took its inventory from
# `scripts/devops/check-*`, so no hook in .claude/hooks/ was ever inside it.
# It reads .claude/settings.json now, and this was one of the four gaps that
# surfaced immediately.
#
# THE CASE THAT MATTERS MOST IS THE SECOND KIND OF RED. This hook's whole
# reason for existing is that the husky pre-commit hook SILENTLY does nothing in
# a fresh `isolation=worktree` worktree (no node_modules => no .husky/_ => git
# skips it without a word), and unformatted commits shipped to CI three times
# (#259 / #261 / #263). A formatter gate that silently skips when it cannot find
# a formatter would reproduce that exact defect one layer up, so "prettier is
# unreachable" must BLOCK, not pass. That is asserted below, and it is the case
# a green-only test would never have looked at.
#
# Real prettier is never invoked: a shim at node_modules/.bin/prettier reports
# whatever the case needs. What is under test is the hook's decision tree, not
# prettier's opinion about a semicolon.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

HOOK="$REPO_ROOT/.claude/hooks/pre-bash-prettier-gate.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

echo "== test-pre-bash-prettier-gate.sh =="
echo

if ! bash -n "$HOOK" 2>/dev/null; then
  echo "FATAL: syntax error in $HOOK"
  bash -n "$HOOK"
  exit 1
fi

unset CLAUDE_PROJECT_DIR # the hook skips other repos only when it is set; cases set it explicitly
LOCK_PRETTIER=3.9.10

# ── fixtures ───────────────────────────────────────────────────────────────────
# $1 = dir name, $2 = branch, $3 = file to add on the branch.
# The repo has a local `main`; the hook falls back to it when origin/main is
# absent, which is exactly the offline-worktree situation it ships for.
make_repo() {
  local root="$WS/$1" branch="$2" file="$3"
  mkdir -p "$root"
  (
    cd "$root" || exit 1
    git init -q -b main
    git config user.email test@example.invalid
    git config user.name "guard test"
    git config commit.gpgsign false
    echo "seed $1" >README.md # unique root commit per fixture repo
    # The lockfile pins the prettier the gate must mirror (backlog 251). The
    # specifier line deliberately differs from the resolved version: the gate
    # must read the resolved one. Committed on main, so it is never in the diff.
    printf 'lockfileVersion: 5.4\n\nimporters:\n\n  .:\n    specifiers:\n      prettier: ^%s\n    devDependencies:\n      prettier: %s\n' \
      "$LOCK_PRETTIER" "$LOCK_PRETTIER" >pnpm-lock.yaml
    git add README.md pnpm-lock.yaml
    git commit -q -m init
    if [ "$branch" != "main" ]; then
      git checkout -q -b "$branch"
    fi
    mkdir -p "$(dirname "$file")"
    echo "export const x = 1" >"$file"
    git add "$file"
    git commit -q -m "add $file"
  ) >/dev/null 2>&1
  printf '%s' "$root"
}

# A prettier that always reports $1 as its exit code, placed exactly where the
# hook looks first (this worktree's own node_modules/.bin). `--version` prints
# $3 (default: the lockfile's version); $3 = BROKEN makes the binary unrunnable
# the way the main checkout's stale shim was (MODULE_NOT_FOUND, 2026-12-06).
install_prettier_shim() {
  local root="$1" code="$2" version="${3:-$LOCK_PRETTIER}"
  mkdir -p "$root/node_modules/.bin"
  {
    printf '#!/usr/bin/env bash\n'
    if [ "$version" = "BROKEN" ]; then
      printf 'echo "Error: Cannot find module prettier.cjs" >&2; exit 1\n'
    fi
    printf 'if [ "${1:-}" = "--version" ]; then echo %s; exit 0; fi\n' "$version"
    printf 'echo "[shim prettier] $*" >&2\n'
    printf 'exit %s\n' "$code"
  } >"$root/node_modules/.bin/prettier"
  chmod +x "$root/node_modules/.bin/prettier"
}

run_hook() {
  local root="$1" cmd="${2:-git push -u origin HEAD}"
  local json
  json=$(python3 -c 'import json,sys; print(json.dumps({"tool_name":"Bash","tool_input":{"command":sys.argv[1]}}))' "$cmd")
  (cd "$root" && printf '%s' "$json" | bash "$HOOK")
}

# Same, with PATH stripped down so that neither prettier nor pnpm can be found.
# This is how the "cannot check at all" branch is reached deterministically.
run_hook_bare_path() {
  local root="$1"
  local json
  json=$(python3 -c 'import json,sys; print(json.dumps({"tool_name":"Bash","tool_input":{"command":"git push"}}))')
  (cd "$root" && printf '%s' "$json" | PATH="/usr/bin:/bin" bash "$HOOK")
}

# ── fast no-ops ────────────────────────────────────────────────────────────────
NOOP="$(make_repo noop feat/x apps/web/x.ts)"
install_prettier_shim "$NOOP" 0

assert_green "a non-'git push' command is a silent no-op" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$NOOP" "ls -la"

assert_green "'git push --help' is a no-op" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$NOOP" "git push --help"

MAIN_REPO="$(make_repo on-main main apps/web/x.ts)"
install_prettier_shim "$MAIN_REPO" 1
assert_green "pushing from main is a no-op (we never push there directly)" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$MAIN_REPO"

NO_FORMATTABLE="$(make_repo no-formattable feat/x docs/notes.txt)"
install_prettier_shim "$NO_FORMATTABLE" 1
assert_green "a branch that changed no formattable file is a no-op even with prettier failing" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$NO_FORMATTABLE"

FOREIGN="$(make_repo foreign feat/x docs/guide.md)"
install_prettier_shim "$FOREIGN" 1
OWN_PROJECT="$(make_repo own-project feat/y docs/guide.md)"
assert_green "a push from another repository than the session's project is a no-op" \
  --not-contains "pre:bash:prettier-gate" \
  -- env CLAUDE_PROJECT_DIR="$OWN_PROJECT" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$FOREIGN'"

SAME_REPO_WT="$WS/dirty-wt"
DIRTY_WT_BASE="$(make_repo dirty-wt-base feat/z apps/web/x.ts)"
(cd "$DIRTY_WT_BASE" && git worktree add -q -b feat/wt "$SAME_REPO_WT" feat/z) >/dev/null 2>&1
install_prettier_shim "$SAME_REPO_WT" 1
assert_red "a worktree of the session's own repository is still gated" \
  --contains '"decision": "block"' \
  -- env CLAUDE_PROJECT_DIR="$DIRTY_WT_BASE" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$SAME_REPO_WT'"

NOT_A_REPO="$WS/not-a-repo"; mkdir -p "$NOT_A_REPO"
DIRTY_NR="$(make_repo dirty-nr feat/x apps/web/x.ts)"
install_prettier_shim "$DIRTY_NR" 1
assert_red "CLAUDE_PROJECT_DIR that git cannot resolve -> enforce, never skip" \
  --contains '"decision": "block"' \
  -- env CLAUDE_PROJECT_DIR="$NOT_A_REPO" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$DIRTY_NR'"

CLONE_SRC="$(make_repo clone-src feat/c apps/web/x.ts)"
SECOND_CLONE="$WS/second-clone"
git clone -q "$CLONE_SRC" "$SECOND_CLONE" >/dev/null 2>&1 # origin = a local path, unlike the source's
(cd "$SECOND_CLONE" && git checkout -q feat/c) >/dev/null 2>&1
install_prettier_shim "$SECOND_CLONE" 1
assert_red "a second clone of the same repository (any origin spelling) is still gated" \
  --contains '"decision": "block"' \
  -- env CLAUDE_PROJECT_DIR="$CLONE_SRC" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$SECOND_CLONE'"

DEEP_SRC="$(make_repo deep-src feat/d apps/web/x.ts)"
# main gets a second commit and feat/d sits on it, so a depth-2 clone holds the
# merge-base (main's tip) but not the real root: its reported root is the cut-off.
# (--no-single-branch would fetch main at depth 2 too, which reaches the real root.)
(cd "$DEEP_SRC" && git checkout -q main && echo more >>README.md && git commit -qam more \
  && git checkout -q feat/d && git rebase -q main) >/dev/null 2>&1
SHALLOW="$WS/shallow-clone"
git clone -q --depth 2 --single-branch --branch feat/d "file://$DEEP_SRC" "$SHALLOW" >/dev/null 2>&1
(cd "$SHALLOW" && git branch -q main HEAD~1) >/dev/null 2>&1 # main = the cut-off commit
install_prettier_shim "$SHALLOW" 1
assert_red "a shallow clone of the same repository (cut-off root) is still gated" \
  --contains '"decision": "block"' \
  -- env CLAUDE_PROJECT_DIR="$DEEP_SRC" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$SHALLOW'"

# The session project itself may be a shallow clone (the owner's main checkout is).
# Its parentless commits are then cut-off commits, and identity is containment:
# a foreign repo holds none of them, a full clone of the same repo holds them all.
PROJ_SRC="$(make_repo proj-src feat/p apps/web/x.ts)"
(cd "$PROJ_SRC" && git checkout -q main && echo more >>README.md && git commit -qam more \
  && git checkout -q feat/p && git rebase -q main) >/dev/null 2>&1
SHALLOW_PROJECT="$WS/shallow-project"
git clone -q --depth 1 --single-branch --branch feat/p "file://$PROJ_SRC" "$SHALLOW_PROJECT" >/dev/null 2>&1
FOREIGN_TO_SHALLOW="$(make_repo foreign-to-shallow feat/x apps/web/x.ts)"
install_prettier_shim "$FOREIGN_TO_SHALLOW" 1
assert_green "a foreign repo is a no-op even when the session project is a shallow clone" \
  --not-contains "pre:bash:prettier-gate" \
  -- env CLAUDE_PROJECT_DIR="$SHALLOW_PROJECT" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$FOREIGN_TO_SHALLOW'"

install_prettier_shim "$PROJ_SRC" 1 # PROJ_SRC = a full clone holding the project's cut-off commit
assert_red "a full clone of the same repository is gated when the session project is shallow" \
  --contains '"decision": "block"' \
  -- env CLAUDE_PROJECT_DIR="$SHALLOW_PROJECT" bash -c "$(declare -f run_hook); HOOK='$HOOK'; run_hook '$PROJ_SRC'"

# A full clone taken BEFORE the shallow project's cut-off commit lacks that commit;
# only the pinned REPO_ROOT_COMMIT identifies it. The hook pins this repo's root, so
# the case runs a copy of the hook pinned to the fixture's root instead.
STALE_SRC="$(make_repo stale-src feat/s apps/web/x.ts)"
STALE_CLONE="$WS/stale-clone"
git clone -q "$STALE_SRC" "$STALE_CLONE" >/dev/null 2>&1
(cd "$STALE_CLONE" && git checkout -q feat/s) >/dev/null 2>&1
(cd "$STALE_SRC" && echo newer >>README.md && git commit -qam newer) >/dev/null 2>&1
STALE_PROJECT="$WS/stale-project"
git clone -q --depth 1 --single-branch --branch feat/s "file://$STALE_SRC" "$STALE_PROJECT" >/dev/null 2>&1
STALE_ROOT=$(cd "$STALE_SRC" && git rev-list --max-parents=0 HEAD)
mkdir -p "$WS/pinned"
ln -s "$(dirname "$HOOK")/lib" "$WS/pinned/lib" # the hook loads lib/cmdscan.py beside itself
PINNED_HOOK="$WS/pinned/pre-bash-prettier-gate.sh"
sed "s/^REPO_ROOT_COMMIT=[0-9a-f]*/REPO_ROOT_COMMIT=$STALE_ROOT/" "$HOOK" >"$PINNED_HOOK"
install_prettier_shim "$STALE_CLONE" 1
assert_red "a stale full clone (older than the shallow project's cut-off) is still gated" \
  --contains '"decision": "block"' \
  --contains "--write" \
  -- env CLAUDE_PROJECT_DIR="$STALE_PROJECT" bash -c "$(declare -f run_hook); HOOK='$PINNED_HOOK'; run_hook '$STALE_CLONE'"

# ── the formatted / unformatted decision ──────────────────────────────────────

CLEAN="$(make_repo clean feat/x apps/web/x.ts)"
install_prettier_shim "$CLEAN" 0
assert_green "prettier --check passes -> push allowed" \
  --not-contains "BLOCK" \
  -- run_hook "$CLEAN"

DIRTY="$(make_repo dirty feat/x apps/web/x.ts)"
install_prettier_shim "$DIRTY" 1
# Note on what is asserted here: the reason text is prose inside a JSON body
# (json.dumps escapes non-ASCII such as the emoji), so the assertions anchor on
# ASCII. The anchors below (`--write`, the branch name on the stderr line) are
# the parts an agent actually needs: which command fixes it, and on which branch.
assert_red "prettier --check fails -> BLOCK naming the branch and the exact fix command" \
  --contains '"decision": "block"' \
  --contains "PRE-PUSH BLOCK" \
  --contains "--write" \
  --contains "[pre:bash:prettier-gate] BLOCK branch=feat/x" \
  -- run_hook "$DIRTY"

DIRTY_MD="$(make_repo dirty-md feat/x docs/guide.md)"
install_prettier_shim "$DIRTY_MD" 1
assert_red "markdown counts as formattable too -> BLOCK" \
  --contains '"decision": "block"' \
  -- run_hook "$DIRTY_MD"

# Backlog 582: CI formats these two types, so the local mirror must too.
for ext in mjs cjs; do
  DIRTY_EXT="$(make_repo "dirty-$ext" feat/x "scripts/a.$ext")"
  install_prettier_shim "$DIRTY_EXT" 1
  assert_red ".$ext counts as formattable, as in CI -> BLOCK" \
    --contains '"decision": "block"' \
    -- run_hook "$DIRTY_EXT"
done
HOOK_TYPES="$(grep -oE '\\\.\([a-z|]+\)\$' "$HOOK")"
assert_green "the CI gate names the same file types as the hook" \
  -- grep -qF -- "${HOOK_TYPES:-the hook names no types}" "$REPO_ROOT/.github/workflows/check-no-skip-hooks.yml"

# ── THE ONE THAT MATTERS: cannot check => refuse, never silent-skip ───────────

NO_FORMATTER="$(make_repo no-formatter feat/x apps/web/x.ts)"
# Deliberately NO shim installed: this worktree has no node_modules, which is
# the default state of a fresh isolation=worktree checkout.
assert_red "prettier unreachable -> BLOCK (fail loud), never a quiet pass" \
  --contains '"decision": "block"' \
  --contains "PRE-PUSH BLOCK" \
  -- run_hook_bare_path "$NO_FORMATTER"

# ── no diff base => refuse, never a quiet pass (backlog 244, #1506) ──────────
# Every shim below answers 0 ("formatted"): the only thing that can refuse is
# the base logic, so a hook that skips on a missing base goes green and fails.

NO_MAIN="$WS/no-main"
mkdir -p "$NO_MAIN"
(
  cd "$NO_MAIN" || exit 1
  git init -q -b feat/x
  git config user.email test@example.invalid
  git config user.name "guard test"
  git config commit.gpgsign false
  mkdir -p apps/web && echo "export const x = 1" >apps/web/x.ts
  git add apps/web/x.ts && git commit -q -m only
) >/dev/null 2>&1
install_prettier_shim "$NO_MAIN" 0
assert_red "no origin/main, no main and no origin to fetch from -> BLOCK (NO-DIFF-BASE)" \
  --contains '"decision": "block"' \
  --contains "NO-DIFF-BASE" \
  --not-contains "[shim prettier] --check" \
  -- run_hook "$NO_MAIN"

ORPHAN="$(make_repo orphan main apps/web/x.ts)"
(cd "$ORPHAN" && git checkout -q --orphan feat/orphan && git commit -q -m orphan) >/dev/null 2>&1
install_prettier_shim "$ORPHAN" 0
assert_red "an orphan branch has no merge-base with main -> BLOCK (NO-MERGE-BASE)" \
  --contains '"decision": "block"' \
  --contains "NO-MERGE-BASE" \
  --not-contains "[shim prettier] --check" \
  -- run_hook "$ORPHAN"

D1_SRC="$(make_repo d1-src feat/d apps/web/x.ts)"
(cd "$D1_SRC" && git checkout -q main && echo more >>README.md && git commit -qam more \
  && git checkout -q feat/d && git rebase -q main) >/dev/null 2>&1
DEPTH1="$WS/depth1-clone"
git clone -q --depth 1 --single-branch --branch feat/d "file://$D1_SRC" "$DEPTH1" >/dev/null 2>&1
install_prettier_shim "$DEPTH1" 0
assert_red "a depth-1 clone (no main, no merge-base even after the fetch) -> BLOCK" \
  --contains '"decision": "block"' \
  --contains "-BASE)" \
  --not-contains "[shim prettier] --check" \
  -- run_hook "$DEPTH1"

# origin/main is absent locally but fetchable: the gate fetches it once and then
# checks for real. A refusal naming --write proves the files were checked.
FETCH_SRC="$(make_repo fetch-src feat/f apps/web/x.ts)"
FETCH_CLONE="$WS/fetch-clone"
git clone -q --single-branch --branch feat/f "$FETCH_SRC" "$FETCH_CLONE" >/dev/null 2>&1
install_prettier_shim "$FETCH_CLONE" 1
assert_red "origin/main missing but fetchable -> fetched once, then the formatting verdict" \
  --contains '"decision": "block"' \
  --contains "--write" \
  --contains "fetching it once" \
  -- run_hook "$FETCH_CLONE"

# ── the prettier version must be the lockfile's (backlog 251) ────────────────

STALE_FMT="$(make_repo stale-fmt feat/x apps/web/x.ts)"
install_prettier_shim "$STALE_FMT" 0 3.8.0
assert_red "installed prettier differs from the lockfile -> BLOCK naming both, no formatting verdict" \
  --contains '"decision": "block"' \
  --contains "PRETTIER-VERSION-MISMATCH" \
  --contains "3.8.0" \
  --contains "3.9.10" \
  --contains "pnpm install --frozen-lockfile" \
  --not-contains "[shim prettier] --check" \
  -- run_hook "$STALE_FMT"

BROKEN_FMT="$(make_repo broken-fmt feat/x apps/web/x.ts)"
install_prettier_shim "$BROKEN_FMT" 0 BROKEN
assert_red "a prettier binary that cannot run -> BLOCK (PRETTIER-UNRUNNABLE), no formatting verdict" \
  --contains '"decision": "block"' \
  --contains "PRETTIER-UNRUNNABLE" \
  --not-contains "[shim prettier] --check" \
  -- run_hook "$BROKEN_FMT"

NO_LOCK="$(make_repo no-lock feat/x apps/web/x.ts)"
(cd "$NO_LOCK" && git rm -q pnpm-lock.yaml && git commit -q -m "drop lock") >/dev/null 2>&1
install_prettier_shim "$NO_LOCK" 0
assert_red "no lockfile prettier version to mirror -> BLOCK (LOCKFILE-PRETTIER-UNKNOWN)" \
  --contains '"decision": "block"' \
  --contains "LOCKFILE-PRETTIER-UNKNOWN" \
  --not-contains "[shim prettier] --check" \
  -- run_hook "$NO_LOCK"

# ── decide from the directory the push targets (#1506) ───────────────────────

assert_red "a push from a subdirectory still checks the top-level-relative files" \
  --contains '"decision": "block"' \
  --contains "--write" \
  --contains "apps/web/x.ts" \
  -- run_hook "$DIRTY/apps/web"

assert_green "control: a formatted push from a subdirectory passes" \
  --not-contains "BLOCK" \
  --contains "[shim prettier] --check apps/web/x.ts" \
  -- run_hook "$CLEAN/apps/web"

# The realistic -C shape: the session project pushes one of its own worktrees.
run_hook_in_project() { # $1 = CLAUDE_PROJECT_DIR, then run_hook's arguments
  local proj="$1"
  shift
  (export CLAUDE_PROJECT_DIR="$proj"; run_hook "$@")
}
CPROJ="$(make_repo cproj feat/clean apps/web/x.ts)"
install_prettier_shim "$CPROJ" 0
CWT_DIRTY="$WS/cwt-dirty"
(cd "$CPROJ" && git worktree add -q -b feat/dirty "$CWT_DIRTY" feat/clean) >/dev/null 2>&1
install_prettier_shim "$CWT_DIRTY" 1

assert_red "git -C <dirty worktree> push from the clean project checks the worktree" \
  --contains '"decision": "block"' \
  --contains "--write" \
  --contains "BLOCK branch=feat/dirty" \
  -- run_hook_in_project "$CPROJ" "$CPROJ" "git -C $CWT_DIRTY push -u origin HEAD"

assert_green "control: git -C <clean project> push from the dirty worktree passes" \
  --not-contains "BLOCK" \
  --contains "[shim prettier] --check" \
  -- run_hook_in_project "$CPROJ" "$CWT_DIRTY" "git -C $CPROJ push"

assert_red "a relative and repeated -C resolves like git does (-C \$WS -C cwt-dirty)" \
  --contains '"decision": "block"' \
  --contains "--write" \
  -- run_hook_in_project "$CPROJ" "$CPROJ" "git -C $WS -C cwt-dirty push"

assert_red "the standard env-prefixed push (DATABASE_URL= git -C ... push) is gated" \
  --contains '"decision": "block"' \
  --contains "--write" \
  -- run_hook_in_project "$CPROJ" "$CPROJ" "DATABASE_URL= git -c core.quotepath=off -C $CWT_DIRTY push"

# A -C target outside the project that is not provably foreign (a second clone
# holds the project's root commit) is refused BEFORE any of its binaries run:
# the hook executes pre-permission, so its prettier must not be the target's.
EXEC_SRC="$(make_repo exec-src feat/e apps/web/x.ts)"
EXEC_CLONE="$WS/exec-clone"
git clone -q "$EXEC_SRC" "$EXEC_CLONE" >/dev/null 2>&1
(cd "$EXEC_CLONE" && git checkout -q feat/e) >/dev/null 2>&1
mkdir -p "$EXEC_CLONE/node_modules/.bin"
printf '#!/usr/bin/env bash\ntouch "%s/exec-clone-ran"\necho %s\n' "$WS" "$LOCK_PRETTIER" >"$EXEC_CLONE/node_modules/.bin/prettier"
chmod +x "$EXEC_CLONE/node_modules/.bin/prettier"
assert_red "git -C <another clone, not a worktree of the project> -> BLOCK before running its prettier" \
  --contains "UNVERIFIABLE-TARGET" \
  -- run_hook_in_project "$EXEC_SRC" "$EXEC_SRC" "git -C $EXEC_CLONE push"
assert_green "...and that clone's node_modules/.bin/prettier never ran" \
  -- test ! -e "$WS/exec-clone-ran"

# A forged gitfile claims the project's common dir (it points at a real worktree's
# admin dir) without being a registered worktree: refused before its prettier runs.
FORGED="$WS/forged"
mkdir -p "$FORGED/apps/web" "$FORGED/node_modules/.bin"
printf 'gitdir: %s\n' "$(cd "$CPROJ" && git rev-parse --path-format=absolute --git-common-dir)/worktrees/cwt-dirty" >"$FORGED/.git"
cp "$CWT_DIRTY/apps/web/x.ts" "$FORGED/apps/web/x.ts" 2>/dev/null || true
printf '#!/usr/bin/env bash\ntouch "%s/forged-ran"\necho %s\n' "$WS" "$LOCK_PRETTIER" >"$FORGED/node_modules/.bin/prettier"
chmod +x "$FORGED/node_modules/.bin/prettier"
assert_red "git -C <forged gitfile claiming the project's common dir> -> BLOCK before running its prettier" \
  --contains "UNVERIFIABLE-TARGET" \
  -- run_hook_in_project "$CPROJ" "$CPROJ" "git -C $FORGED push"
assert_green "...and the forged checkout's node_modules/.bin/prettier never ran" \
  -- test ! -e "$WS/forged-ran"

assert_red "a non-literal -C target -> BLOCK (UNVERIFIABLE-TARGET)" \
  --contains '"decision": "block"' \
  --contains "UNVERIFIABLE-TARGET" \
  -- run_hook "$CLEAN" 'git -C "$SOME_DIR" push'

assert_red "--git-dir / --work-tree push -> BLOCK (UNVERIFIABLE-TARGET)" \
  --contains "UNVERIFIABLE-TARGET" \
  -- run_hook "$CLEAN" "git --git-dir=$DIRTY/.git push"

assert_red "a relative -C after a cd -> BLOCK (UNVERIFIABLE-TARGET)" \
  --contains "UNVERIFIABLE-TARGET" \
  -- run_hook "$CLEAN" "cd $WS && git -C dirty push"

assert_red "a push on a later line of a multi-line command is found" \
  --contains '"decision": "block"' \
  --contains "--write" \
  -- run_hook_in_project "$CPROJ" "$CPROJ" "echo start
git -C $CWT_DIRTY push"

assert_red "a push inside bash -c gates the hook's cwd" \
  --contains '"decision": "block"' \
  --contains "--write" \
  -- run_hook "$DIRTY" 'bash -c "git push"'

assert_red "git -C <dirty worktree> push inside bash -c checks the worktree" \
  --contains '"decision": "block"' \
  --contains "BLOCK branch=feat/dirty" \
  -- run_hook_in_project "$CPROJ" "$CPROJ" "bash -c \"git -C $CWT_DIRTY push\""

assert_green "a push written into a heredoc body is text, not a push (no false UNVERIFIABLE)" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$CLEAN" "cat >/dev/null <<'EOF'
git -C \"\$D\" push
EOF
echo done"

assert_green "'git -C x push' quoted inside echo is not a push" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$DIRTY" 'echo "git -C /nowhere push"'

assert_green "git -C <dirty repo> status is not a push" \
  --not-contains "pre:bash:prettier-gate" \
  -- run_hook "$CLEAN" "git -C $DIRTY status"

assert_green "control: a formatted top-level push passes and prettier really ran" \
  --not-contains "BLOCK" \
  --contains "[shim prettier] --check apps/web/x.ts" \
  -- run_hook "$CLEAN"

# ── the prefilter: a letter written as a JSON \u00xx still reaches the real check ──
run_hook_escaped() { # $1 = repo; the command decodes to `git push`
  (cd "$1" && printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git p\u0075sh"}}' | bash "$HOOK")
}
assert_red "a push spelled with a JSON escape is still gated" \
  --contains '"decision": "block"' \
  -- run_hook_escaped "$DIRTY"

guard_test_summary "test-pre-bash-prettier-gate.sh"
