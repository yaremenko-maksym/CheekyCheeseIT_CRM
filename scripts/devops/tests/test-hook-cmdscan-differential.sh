#!/usr/bin/env bash
# test-hook-cmdscan-differential.sh — the blocked-to-allowed differential over every consumer
# of lib/cmdscan.py (backlog 248, with the coverage notes of 250). 2026-12-15.
#
# WHY. Three of four defects in lib/cmdscan.py were introduced by a fix, each with the suites
# green: a suite asserts the verdicts it knows to ask about, and a refusal that disappears from
# a DIFFERENT consumer is an assertion nobody wrote. So every corpus line is replayed through
# every consumer at the merge base and at the working tree, and any (consumer, line) pair that
# the base REFUSED and the working tree PERMITS fails the run, unless it is listed with a
# reason in lib/differential-intended.txt. The reverse direction (newly refused) is a
# false-positive risk, not a failure; it is measured only with DIFFERENTIAL_REVERSE=1, because
# it doubles the run.
#
# WHAT IS COMPARED
#   consumers  every .claude/hooks/*.sh that hands the shared library to its analyzer
#              (a non-comment line naming CMDSCAN_LIB). The list below is explicit; a hook
#              that the grep finds and the list does not name fails the run.
#   base       DIFFERENTIAL_BASE if set; else `git merge-base HEAD origin/main` (its first
#              parent when that is HEAD itself: a squash pushed to main); else the first
#              parent of a merge commit HEAD (a CI pull_request checkout); else the run fails.
#              An unresolved base never passes.
#   head       the WORKING TREE, so an uncommitted loosening is caught before it is committed.
#   verdict    refused = exit 2 AND a {"decision": ...} body. Exit 2 without it, INTERNAL
#              ERROR on stderr, or a timeout is "not read": on the head side that fails the
#              run (a dead analyzer refuses everything and would make this check green while
#              measuring nothing); on the base side it is counted, printed, and compared as
#              REFUSED (a hook that cannot read refuses), never as "not refused".
#   cwd        a fabricated agent-worktree cwd for every consumer, plus the repository root
#              (outside any worktree) for the two launcher hooks, whose enforcement depends
#              on the cwd. Both trees are materialised under this run's own mktemp directory.
#
# COST. Only consumers whose hook file or lib/*.py differ between base and head are replayed;
# when nothing differs the run says so and passes in a second. Base runs over every pair, head
# only where base refused. Concurrency: GUARD_TEST_JOBS (default: CPU count).
#
# COVERAGE GAPS of the hand-run differential (backlog 250), as this file stands:
#   1. outside-a-worktree gating never entered   CLOSED: the launcher hooks also run in the
#                                                repository-root cwd.
#   2. no quoting/escaping inside the payload    PARTLY CLOSED: the corpus block "differential
#                                                payload families (248)" quotes the command
#                                                word inside the payload for bash; other
#                                                escapes and shells are not varied.
#   3. less common interpreter names are textual OPEN: dash and ksh are compared as text the
#                                                hooks read, never against the real shells.
#
# Nothing here executes a corpus command: each is handed to a hook as the text of a tool call.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"
. "$SELF_DIR/lib/hook-harness.sh"

CORPUS="$SELF_DIR/lib/command-corpus.txt"
INTENDED="$SELF_DIR/lib/differential-intended.txt"
HOOKS_DIR="$REPO_ROOT/.claude/hooks"
CONSUMERS="pre-bash-safety.sh pre-bash-live-db-guard.sh pre-bash-devserver-ttl-gate.sh pre-bash-swallowed-failure.sh pre-bash-cross-agent-blast.sh"
# cmdscan users the corpus differential does not judge, one reason each:
#   post-bash-worktree-ledger.sh  runs after the command (ledger), never refuses one
#   pre-bash-prettier-gate.sh     judges file formatting at push, not the command shape
EXEMPT="post-bash-worktree-ledger.sh pre-bash-prettier-gate.sh"
# Launcher hooks: enforce only inside an agent worktree, so they are also run outside one.
CWD_GATED="pre-bash-live-db-guard.sh pre-bash-devserver-ttl-gate.sh"
# Never refuses by design (hook-gates.md), so zero base refusals is its correct count.
ADVISORY="pre-bash-swallowed-failure.sh"

echo "== test-hook-cmdscan-differential.sh =="

if [ "${GUARD_TEST_HOOKS_TOUCHED:-1}" = "0" ]; then
  echo "   SKIPPED: GUARD_TEST_HOOKS_TOUCHED=0 - .claude/hooks/** and scripts/devops/tests/** are"
  echo "   unchanged in this PR, so no verdict can have moved."
  echo "   NOT checked: blocked-to-allowed pairs over the cmdscan consumers."
  echo "   run: GUARD_TEST_HOOKS_TOUCHED=1 bash scripts/devops/tests/test-hook-cmdscan-differential.sh"
  exit 0
fi

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# ── 1. the consumer list matches the code ─────────────────────────────────────
consumer_check() {
  local found f bad=0
  found="$(cd "$HOOKS_DIR" && grep -l -E '^[^#]*CMDSCAN_LIB' -- *.sh | sort)"
  [ -n "$found" ] || { echo "no hook names CMDSCAN_LIB - the discovery grep read nothing"; return 1; }
  for f in $found; do
    case " $CONSUMERS $EXEMPT " in *" $f "*) ;; *) echo "unlisted cmdscan consumer: $f"; bad=1 ;; esac
  done
  for f in $EXEMPT; do
    printf '%s\n' "$found" | grep -qx -- "$f" || { echo "exempt but not a consumer: $f"; bad=1; }
  done
  for f in $CONSUMERS; do
    printf '%s\n' "$found" | grep -qx -- "$f" || { echo "listed but not a consumer: $f"; bad=1; }
  done
  return "$bad"
}
assert_green "the consumer list plus EXEMPT equals the hooks that pass CMDSCAN_LIB" -- consumer_check

# ── 2. the base ───────────────────────────────────────────────────────────────
rgit() { (cd "$REPO_ROOT" && MSYS2_ARG_CONV_EXCL='*' git "$@"); }
BASE="${DIFFERENTIAL_BASE:-}"
BASE_HOW="DIFFERENTIAL_BASE"
# Fix round 3 (F8): merge-base first, in CI too. The first parent of HEAD is the base only
# when HEAD is one commit on top of main; on a branch of several commits it compared the
# last commit alone. CI checks out one commit at fetch-depth 2: a push to main has HEAD on
# origin/main (merge-base == HEAD, a vacuous base), so the first parent (main before the
# squash) is used; a pull_request checkout has no origin/main and HEAD is the PR merge
# commit, whose first parent is main (the HEAD^2 branch below).
# Fix round 6 (CR-L-1): a checkout with no origin/main ref (CI fetch-depth 2, a fresh clone) fetches
# it once. If the fetch fails, the chain below still ends in the loud FAIL.
if [ -z "$BASE" ] && ! rgit rev-parse -q --verify origin/main >/dev/null; then
  rgit fetch -q origin +refs/heads/main:refs/remotes/origin/main || echo "note: git fetch origin main failed; base falls back" >&2
fi
if [ -z "$BASE" ] && rgit rev-parse -q --verify origin/main >/dev/null; then
  BASE="$(rgit merge-base HEAD origin/main)" && BASE_HOW="merge-base HEAD origin/main" || BASE=""
  if [ -n "$BASE" ] && [ "$BASE" = "$(rgit rev-parse HEAD)" ]; then
    BASE="$(rgit rev-parse -q --verify 'HEAD^1')" && BASE_HOW="HEAD is on origin/main: its first parent" || BASE=""
  fi
fi
if [ -z "$BASE" ] && rgit rev-parse -q --verify 'HEAD^2' >/dev/null; then
  BASE="$(rgit rev-parse 'HEAD^1')" && BASE_HOW="first parent of the merge commit HEAD"
fi
if [ -z "$BASE" ]; then
  echo "FAIL: no base: origin/main is absent or unrelated and HEAD is not a merge commit." >&2
  echo "      fetch origin/main, or set DIFFERENTIAL_BASE=<commit>." >&2
  exit 1
fi
BASE="$(rgit rev-parse --verify "$BASE^{commit}")" || { echo "FAIL: base $BASE is not a commit" >&2; exit 1; }
echo "   base: $BASE ($BASE_HOW)   head: working tree"

# ── 3. materialise both trees under this run's own directory ──────────────────
for side in base head; do mkdir -p "$WS/$side/.claude/hooks/lib"; done
for f in $(rgit ls-tree --name-only "$BASE" -- .claude/hooks/lib/ | sed -n 's#^\.claude/hooks/lib/\([^/]*\.py\)$#\1#p'); do
  rgit show "$BASE:.claude/hooks/lib/$f" >"$WS/base/.claude/hooks/lib/$f" || exit 1
done
cp "$HOOKS_DIR"/lib/*.py "$WS/head/.claude/hooks/lib/"
CHANGED=""
NEW=""
for f in $CONSUMERS; do
  cp "$HOOKS_DIR/$f" "$WS/head/.claude/hooks/$f"
  if ! rgit cat-file -e "$BASE:.claude/hooks/$f" 2>/dev/null; then
    NEW="$NEW $f" # nothing to loosen from
    continue
  fi
  rgit show "$BASE:.claude/hooks/$f" >"$WS/base/.claude/hooks/$f" || exit 1
  if [ ! -s "$WS/base/.claude/hooks/$f" ] || [ ! -s "$WS/head/.claude/hooks/$f" ]; then
    echo "FAIL: $f materialised empty" >&2
    exit 1
  fi
  if ! cmp -s "$WS/base/.claude/hooks/$f" "$WS/head/.claude/hooks/$f" \
    || ! diff -rq "$WS/base/.claude/hooks/lib" "$WS/head/.claude/hooks/lib" >/dev/null; then
    CHANGED="$CHANGED $f"
  fi
done
[ -z "$NEW" ] || echo "   new at head, not compared:$NEW"

if [ -z "$CHANGED" ]; then
  echo "   every consumer and lib/*.py is byte-identical at base and head: 0 pairs to compare."
  guard_test_summary "test-hook-cmdscan-differential.sh"
  exit $?
fi
echo "   changed consumers:$CHANGED"

# ── 4. replay ─────────────────────────────────────────────────────────────────
JOBS="${GUARD_TEST_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
read -r -d '' DRIVER <<'PY'
import concurrent.futures as cf, json, os, shutil, subprocess, sys

ws, repo, corpus, intended, changed, gated, advisory, jobs, reverse = sys.argv[1:10]
changed, gated, advisory = changed.split(), set(gated.split()), set(advisory.split())
reverse = reverse == "1"

def hook_id(f):
    return "pre:bash:" + f[len("pre-bash-"):-len(".sh")]

rows, seen = [], set()
for line in open(corpus, encoding="utf-8"):
    parts = line.rstrip("\n").split("\t")
    if not parts[0] or parts[0].lstrip().startswith("#") or len(parts) < 3 or not parts[2]:
        continue
    if parts[2] not in seen:
        seen.add(parts[2])
        rows.append(parts[2])

allowed, problems = {}, []
for n, line in enumerate(open(intended, encoding="utf-8"), 1):
    line = line.rstrip("\n")
    if not line.strip() or line.lstrip().startswith("#"):
        continue
    parts = line.split("\t")
    if len(parts) != 3 or not parts[0].startswith("pre:bash:") or not parts[1] or not parts[2].strip():
        problems.append("differential-intended.txt:%d needs <hook id>TAB<corpus line or *>TAB<reason>" % n)
        continue
    allowed[(parts[0], parts[1])] = parts[2]

cwds = {"worktree": os.path.join(repo, ".claude", "worktrees", "agent-differential"), "outside": repo}
env = dict(os.environ, CROSS_AGENT_WORKTREE_OWNERS=os.path.join(ws, "owners-ledger"))
bash = shutil.which("bash") or sys.exit("bash is not on PATH")

def verdict(side, hook, cwd, row):
    payload = json.dumps({"session_id": "differential", "tool_name": "Bash", "cwd": cwds[cwd],
                          "tool_input": {"command": row.replace("<NL>", "\n")}})
    try:
        p = subprocess.run([bash, os.path.join(ws, side, ".claude", "hooks", hook)], input=payload,
                           capture_output=True, text=True, timeout=180, env=env)
    except subprocess.TimeoutExpired:
        return "unread"
    if "INTERNAL ERROR" in p.stderr:
        return "unread"
    if p.returncode == 2:
        return "refused" if '"decision"' in p.stdout else "unread"
    return "allowed"

pairs = [(h, c, r) for h in changed for c in (["worktree", "outside"] if h in gated else ["worktree"])
         for r in rows]
with cf.ThreadPoolExecutor(max_workers=int(jobs)) as ex:
    base = dict(zip(pairs, ex.map(lambda p: verdict("base", *p), pairs)))
    # A base pair that was not read (crash, timeout, no decision body) is compared as refused:
    # a hook that cannot read refuses, so "the base did not refuse it" would be a guess.
    todo = [p for p in pairs if reverse or base[p] != "allowed"]
    head = dict(zip(todo, ex.map(lambda p: verdict("head", *p), todo)))

base_unread = [p for p in pairs if base[p] == "unread"]
for p in base_unread[:20]:
    print("   BASE NOT READ (compared as refused) [%s %s] %s" % (hook_id(p[0]), p[1], p[2][:150]))
if len(base_unread) > 20:
    print("   BASE NOT READ: %d more" % (len(base_unread) - 20))
loose, unexpected, used = [], [], set()
for p in todo:
    h, c, r = p
    if head[p] == "unread":
        problems.append("head did not read [%s %s] %s" % (hook_id(h), c, r))
    if base[p] != "allowed" and head[p] == "allowed":
        key = next((k for k in ((hook_id(h), r), (hook_id(h), "*")) if k in allowed), None)
        loose.append(p)
        if key:
            used.add(key)
        else:
            unexpected.append(p)
for h in changed:
    n = sum(1 for p in pairs if p[0] == h and base[p] == "refused")
    u = sum(1 for p in base_unread if p[0] == h)
    print("   %-32s base refused %d of %d pairs, not read %d" % (hook_id(h), n,
                                                               sum(1 for p in pairs if p[0] == h), u))
    if n == 0 and h not in advisory:
        problems.append("%s: base refused nothing - the replay measured nothing" % hook_id(h))
newly = [p for p in todo if reverse and base[p] == "allowed" and head[p] == "refused"]
for p in newly:
    print("   NEWLY REFUSED [%s %s] %s" % (hook_id(p[0]), p[1], p[2][:150]))
for k in sorted(set(allowed) - used):
    print("   NOTE stale intended entry (prune once the base contains the change): %s %s" % k)
for p in unexpected:
    print("   UNEXPECTED blocked->allowed [%s %s] %s" % (hook_id(p[0]), p[1], p[2]))
print("   pairs compared: %d (base %d, head %d, base not read %d); blocked->allowed: %d (intended %d, "
      "unexpected %d); allowed->blocked: %s" % (
          len(pairs), len(base), len(head), len(base_unread), len(loose), len(loose) - len(unexpected),
          len(unexpected), len(newly) if reverse else "not measured (DIFFERENTIAL_REVERSE=1)"))
for m in problems:
    print("   PROBLEM " + m)
if not pairs:
    print("   PROBLEM 0 pairs compared although a consumer changed")
sys.exit(1 if unexpected or problems or not pairs else 0)
PY

differential() {
  python3 -I -B -c "$DRIVER" "$WS" "$REPO_ROOT" "$CORPUS" "$INTENDED" "$CHANGED" "$CWD_GATED" \
    "$ADVISORY" "$JOBS" "${DIFFERENTIAL_REVERSE:-0}"
}
# Printed on success too: the pair count is the evidence that the replay ran.
differential >"$WS/differential.log" 2>&1
DIFF_RC=$?
cat "$WS/differential.log"
assert_green "no pair refused at base is permitted at head unless listed as intended" -- test "$DIFF_RC" -eq 0

guard_test_summary "test-hook-cmdscan-differential.sh"
