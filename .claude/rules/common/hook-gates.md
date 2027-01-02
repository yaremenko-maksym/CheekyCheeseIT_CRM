---
paths:
  - '.claude/hooks/**'
  - '.claude/settings*.json'
  - 'scripts/devops/tests/**'
  - 'scripts/devops/check-guard-tests-exist.sh'
---

# Rule: hook gates — internals of the always-on gates

**Status:** Path-scoped (loads when you read or edit a hook, the hook registration or a hook test)
**Applies to:** whoever edits or tests a hook (Architect), and anyone debugging a gate refusal

> Moved verbatim (2026-11-08) out of always-on rules, which keep the one-line behaviour of each gate
> and point here. Edit the behaviour line in the source rule and the detail here together.

---

## From `agent-isolation.md`

> Rationale references here mean `docs/architecture/rules-rationale/agent-isolation.md`.

### Which predicate watches which rule

A rule without observability is not a rule, so each rule of `agent-isolation.md` has an answer:

- 1, 3 — `pre:agent:dispatch-isolation` (matcher `Agent|Task`) refuses at dispatch, including an absolute
  `/tmp/rev<PR>` path in the prompt. It does not match `delegate_task`; the checks that cover it are in
  `orchestration-routing.md` §"Dispatch isolation".
- 2 — the same hook passes read-only types silently (smoke-test case).
- 4 — `pre:bash:cross-agent-blast`, predicates `FOREIGN-WORKTREE`, `SHARED-BRANCH-REF` (forcing a branch another
  tree has checked out), `SHARED-CWD-CHECKOUT` (an agent moving the HEAD of a tree it shares, such as its
  dispatcher's), `READONLY-WRITE` (a read-only role writing into a checkout it shares) and `JUNCTION-FOREIGN` (a
  Windows directory link to a tree not yours).
- 5 — same hook, `BROADCAST-KILL`.
- 6 — same hook, `WORKTREE-REMOVE` / `WORKTREE-PRUNE` / `WORKTREE-OPAQUE` (path not literal, ownership
  unverifiable) / `WORKTREE-UNRECORDED` (in the shared scratchpad, no record ties it to you) /
  `WORKTREE-JUNCTION` (your tree still holds a link pointing out of it).
- 7, 8 — same hook, `FOREIGN-CWD`, for one case: an agent resumed in another agent's worktree while its own is on
  disk. When its own tree is gone, or it was thrown into the main checkout, only the mandatory `Worktree:` report
  line shows it.
- 9 — no hook: a screenshot taken by agent A does not appear in agent B's directory. On #646 a relative
  Playwright MCP name landed in the root of another agent's worktree, and the MCP accepted only paths under the
  parent session's allowed roots. The repo pins no `--output-dir` for that server, so its output directory is the
  tool's default and the rule cannot move it.
- 10 — no hook: the orchestrator serialises visual agents.

The harness itself refuses only `git -C <foreign path>` and `cd <foreign> && git ...`, for isolated agents. What it
does **not** stop on its own: `cd <foreign worktree> && ls`, `git worktree remove` of a foreign
worktree, `pkill -f <pattern>`. `pre:bash:cross-agent-blast` closes those three. (Command-by-command table:
rationale file.)

Accepted gap (backlog 582): `pre:edit-write:zone-of-write` sees only the edit tools. A shell redirect or `sed -i`
that writes to `apps/**` / `packages/**` in a clone is refused only for a read-only role (`READONLY-WRITE`).

### Checking the gates

```bash
bash .claude/hooks/tests/cross-agent-hooks-smoke.sh   # both sides: refusals and silence
```

Called from `scripts/devops/tests/test-pre-bash-cross-agent-blast.sh`, part of `run-guard-tests.sh` —
a step inside a **required** check. Each hook also has its own cases in `scripts/devops/tests/`,
because the meta-guard `check-guard-tests-exist.sh` reads the hook list from `.claude/settings.json`
and requires a negative case from every hook that can refuse.

The smoke test also requires, of a blocked case, the body `{"decision":"block"}` (rationale file).

### False positives

Both hooks decide by the **first token of a command segment**, not a substring: `grep -rn "pkill" .claude/hooks/` and `echo "do not run pkill"` pass. `WORKTREE-OPAQUE` is the one exception that refuses by unverifiability; do not extend that pattern to ordinary mutators (rationale file). Its one deliberate reach to them: a `git worktree remove`/`move` on the same line as `ln`/`mv`/`cp`/`rsync`/`install`/`ditto` is refused (the target could be relinked after the check); the remove passes as a command of its own.

### The worktree-ownership ledger (v2, backlog 227/228/234/322/423)

Who may remove a scratch checkout is decided by `<session scratch root>/.cross-agent-worktree-owners`. Each line is
`<agent_id or -> TAB <session_id> TAB <path>`. Old `<agent_id> TAB <path>` lines still count for their agent.
Shared code: `.claude/hooks/lib/worktree_ledger.py`.

- **Recording.** `pre:bash:cross-agent-blast` records nothing. For an allowed command with a `git worktree add`, it
  saves the worktree list and a timestamp to `.cross-agent-pending/<tool_use_id>`. Then `post:bash:worktree-ledger`
  runs; it is registered for both PostToolUse and PostToolUseFailure, because a chain can fail after the add worked.
  It records a path only if all of these hold: the path is new in the list, is strictly below the caller's scratch
  root, and its `.git` is newer than the snapshot. The path must also be a literal target of the command, or one of
  at most as many new paths as the command has non-literal adds. Its `.git` must name a directory in the adding
  repo's `worktrees/`, and that directory must name it back. If another worktree command's snapshot was open
  when the tree appeared, and that command named a target with the same last path component or had an add
  with no literal target, the path gets a CONTESTED line (`!`) instead. A snapshot that names only other
  paths does not contest it, even when it is orphaned (its post hook never ran). An orphaned snapshot of an add with
  no literal target does: for an hour (`PENDING_MAX_AGE`) it contests every new checkout of the session. It appears when
  another hook refuses the command, also when the add was only text in a heredoc that a shell reads, or in any
  heredoc when the same command also runs a shell (`bash x.sh`). A CONTESTED line grants nobody, and no second owner is ever recorded for a path. The post hook never refuses.
- **Granting.** A line matches the path itself or anything below it. An agent gets a match through its own
  agent_id. The main thread (no agent_id) gets a match through a v2 line with its own session_id. A different
  session never matches. These lines are always ignored: a line for the scratch root, a line for `<root>/scratchpad`,
  and a line for the caller's cwd or any parent of it. The path must be owned both as written and as its realpath
  (git removes what a link points at). A relative path must also be owned as every worktree it suffix-matches
  (git's `find_worktree` tries the suffix first, case-folded on macOS). A remove in the same command as
  `ln`, `mv`, `cp`, `rsync`, `install` or `ditto` is refused.
- **`LEDGER-WRITE`** refuses a redirect, `tee`, a mutator or `dd of=` that names the ledger or the pending directory.
  This includes names hidden by quotes split inside a word, by a backslash, by `$'…'`, or by a glob or brace that
  expands to them, in any letter case. An unquoted glob on a line with one command (plus literal `cd`s, resolved
  in order) is expanded against the filesystem, so `rm -rf ./.c*` outside a scratch root passes; in a scratch root
  (also through a link) the ledger names count as present even before they exist. Every other glob that could
  match a ledger name is refused: a quoted pattern (`find -name '.cross-agent-w*'`), `**`,
  a variable, `cd -`, or a second command on the line. Any redirect operator counts (`<>` too). A heredoc body is data and is not read. Fail closed:
  a segment the parser cannot read that mentions `cross-agent`, too many brace alternatives, or a brace left over
  next to `cross-agent`. A sed program is not a path, unless it names `cross-agent` (`w <file>`) or the command holds an unquoted glob, brace, `~`, `<`, backtick or `$(…)` (a `$VAR` operand is fine here; `FOREIGN-WORKTREE` still reads the program then). A word made only of `*` is not refused (dotglob is a stated gap). Also stated gaps: writes from an
  interpreter, a path held in a variable, and the Write/Edit tools.
- **Windows scratchpad (422).** A scratch root is `/tmp/claude-<x>/<slug>/<session>`, its Git Bash spelling
  `/tmp/claude/<slug>/<session>`, or `/<drive>/…/AppData/Local/Temp/claude/<slug>/<session>`. The `/tmp/claude`
  and `/c/…` spellings of one directory are different strings, so a remove written in the other spelling stays
  refused (fail-safe): type it as git prints it. `test-post-bash-worktree-ledger.sh` runs the same cases on
  Windows as on Linux.
- **`WORKTREE-JUNCTION`** (Windows only, 400) refuses removing your own tree while a link inside it (symlink or
  reparse point, walked without following links) resolves to a directory outside it, or when the walk cannot finish.
- **Tests.** `test-post-bash-worktree-ledger.sh` (real git: failed add, literal, variable, `cd` chain, the races)
  and the ledger section of `test-pre-bash-cross-agent-blast.sh`. The owner removes what nobody can:
  `scripts/devops/sweep-orphan-worktrees.sh` (`docs/runbooks/human-only.md` §14). The script refuses when any
  agent marker is set (`AGENT_MARKERS` in the script), and **`OWNER-SWEEP`** refuses running it from an agent's
  Bash tool, because `env -i` clears every marker. A command that names the script as a word (also by a glob or a brace
  list) is refused unless the program that gets the word only reads, moves or edits files (`READERS` in the analyzer;
  `bash -n`; `perl` only with `-e`). It also reads the code of `trap`, `eval`, `-c` and `ssh`, and refuses a word the shell fills in
  (`$S`, `$1`, the `{}` of `find -exec` or `xargs -I`) as a program or script when the command names the sweep. A lone `*` in
  command position is a doc-comment line and passes, and `\*` is a literal star; other glob words such as `s*` in the text of
  a file the same command runs later stay refused: write that file with Edit or Write. What stays open: gap 6 in the hook's header.

### Shared refs, shared directories, junctions (backlog 143, 312, 400)

The git dir of each `git` segment is its literal `-C`, else the last literal `cd`/`pushd` (`popd` restores),
else cwd. A literal `--git-dir`, `--work-tree`, `GIT_DIR=` or `GIT_WORK_TREE=` (also exported) adds the tree it names,
and `env -C <dir>` adds that directory. `~+` and `$PWD` are the current directory.
The git dir of a linked worktree (`<main>/.git/worktrees/<name>`) counts as the tree it serves.
A non-literal `cd`/`-C` or `cd -` makes the dir unknown, and an unknown dir passes (gap 1); only the reading
"each `cd` could fail" below follows `cd -`. The scanner flattens `( )`, so on a line with a parenthesis the dir before each `cd` stays
a candidate too and any refusing candidate refuses: `(cd <scratch>/co && git checkout x)` is refused, while
`git -C <scratch>/co checkout x` (the form the refusal prescribes) passes. Options are read as git reads them:
short groups (`-fB b`) and unique long prefixes (`--force-c b`).

- **`SHARED-BRANCH-REF`** refuses `checkout -B <b>`, `switch -C|--force-create <b>` and `branch -f <b>` when
  `git worktree list --porcelain` shows `<b>` checked out in a tree other than this one. git 2.54 refuses these
  itself, except `checkout --ignore-other-worktrees -B` (measured 2026-12-15). A non-literal branch, or a git
  that does not answer, passes.
- **`FOREIGN-WORKTREE`** and **`SHARED-CHECKOUT`** also resolve relative paths: `rm ../agent-<other>/x`,
  `cd ../agent-<other> && rm x`, `git -C ../agent-<other> commit`, and a glob by the folder before it (`rm -rf ../*`).
  A path that git writes (`git clone <source> ../agent-<other>/x`, `--output=`) counts when that worktree is on disk.
  Every `cd` is taken as done, and one in `( )` ends with its group. The command is then judged again as if each `cd`
  could fail: that reading refuses only a path into a worktree that is on disk, and one into the shared checkout when
  a `cd` can miss: it names no existing directory, comes after `&&` or `||` on another command, or stands in a block, a
  background job or a pipe. A directory in a variable stays unknown (gap 3).
- **`SHARED-CWD-CHECKOUT`** refuses `checkout`/`switch` (with arguments) and `reset`/`restore` from an agent,
  decided per git dir. Never shared: a scratch root, and the agent's own `.claude/worktrees/agent-<prefix of its
agent_id, 8+ chars>`. Shared: `CLAUDE_PROJECT_DIR`, the main checkout (asked from git, so it
  counts when that variable is unset or names a T3 worktree) and any other `.claude/worktrees/` or `.t3/worktrees/`
  tree, for every agent; and anything else when the agent has no tree of its own (its cwd is not in its agent
  tree, not in a scratch root, and not outside `CLAUDE_PROJECT_DIR`). The main thread and `delegate_task`
  children (no `agent_id`) are not gated. Not covered: a `cd` that fails before the command (`cd /nope; git checkout x`), `gh pr checkout`, merge, rebase, pull, stash (for a read-only role:
  `READONLY-WRITE`).
- **`READONLY-WRITE`** refuses a write by a native `code-reviewer`, `security-reviewer`, `copy-reviewer`,
  `spec-reviewer`, `silent-failure-hunter`, `Explore` or `Plan` (`agent_type` of the payload, also with a plugin prefix
  as in `pr-review-toolkit:code-reviewer`, and with an `agent_id`) into a shared checkout (as in the bullet above) or
  another agent's worktree: a redirect, a file command, `gh pr checkout`, every git subcommand that is not in `GIT_READERS`
  (`stash`, `commit`, `push` and the like; a dry run passes when its option comes first), a `branch`, `tag`, `config`
  or `remote` command that does more than list, a `fetch` into a local branch or tag (`main:main`), or a file git
  writes there (`worktree add`, `--output=`). `--help` passes as the first word. A glob is judged by the folder before
  it (`rm -rf apps/*`). A `cd` counts as done only for what `&&` joins to it: after `cd /tmp; rm x` both directories
  are judged, because that `cd` can fail. A block joined by `&&` (`cd /tmp && { rm x; rm y; }`, also `( )`, `if`, `for`,
  `while`) keeps the `cd`, unless the block holds another `cd` or the command holds a `case`, a function or a comment.
  `cd -` goes back to the directory before the last `cd`; with no earlier `cd` it counts as staying. A `>` inside
  `[[ ]]` or `(( ))` is a comparison, unless the command also holds a substitution or a heredoc, or parentheses stand inside
  the test: `(( (a+1) > 2 ))` is refused, so write `[ $((a+1)) -gt 2 ]`. A scratch root and the agent's own tree pass,
  and so does a copy out of the shared tree. A doubtful option spelling is refused, not read: this role can always write
  in its scratch directory. Not seen: a target that starts with `~-`, `$(pwd)` command substitution, or a variable other than `$PWD`, `declare -x` / `typeset -x` exports, `env -S` split-string flags, paths from a pipe (`| xargs rm`), a link in
  a scratch directory that leads into the checkout, a glob that matches the checkout's own name (`cd ../Cheeky*`,
  `> ../Cheeky*/f`: judged by the folder before it), git in a scratch worktree of this repository that changes the shared
  refs (`push`, `branch -D`), a git subcommand in a variable, a program that writes files itself
  (`prettier --write`, `perl -i`, `sed -f`, the `e` of GNU `sed`), `delegate_task` children (no `agent_type`). The role list stands in the wrapper's pre-filter and in the analyzer: change both.
- **`FOREIGN-CWD`** (171) refuses every command of an agent whose cwd is in `.claude/worktrees/agent-<other>` while
  `agent-<its own id>` is on disk beside it, a read too: it would describe the wrong tree. A command that starts
  with a literal `cd <own tree> &&` is judged as run from there, so the agent can save its work, unless a
  part of it runs in the background (`&`) or it goes back: `cd ../agent-<other>`, `git -C` there, `cd -`, `$OLDPWD`,
  or a directory the text does not name. The id in the path is read by two patterns, `TREE_ID` in the wrapper and
  `beside` in the analyzer: change both. An `Agent(cwd=...)` dispatch into an existing tree has no tree of its own and passes.
- **`JUNCTION-FOREIGN`** refuses `mklink /J|/D` and `New-Item -ItemType Junction|SymbolicLink` whose literal
  target is neither your worktree nor a scratch tree recorded for you, also inside `cmd /c` and
  `powershell -Command`. Not read: the PowerShell tool, `-EncodedCommand`, and a script.

### `pre:bash:safety` and a file written by a heredoc (backlog 148)

A heredoc body is text when the command only writes it (`cat > x.mjs <<'EOF'`). When the same command also runs a
shell, or a program the hook does not know, the body is judged as code, because that program may execute the file.
A QA script with a `while` loop or `page.evaluate` + `fetch` is then refused. Write the file with Write, or in a
Bash call of its own, and run it in the next one. `test-hook-prompt-commands.sh` pins both sides.

## From `verification-integrity.md`

> Rationale references here mean `docs/architecture/rules-rationale/verification-integrity.md`.

### The mechanism: `pre:bash:swallowed-failure` (advisory)

Form 1 and the zsh trap are mechanised (evidence and counts: rationale file).

`pre:bash:swallowed-failure` prints one note and **never refuses**:

- **SWALLOWED-COUNT** — a named-object read (`git show` / `cat-file` / `log` / `diff`, `cat`, `head`,
  `tail`, `jq`) whose stderr is discarded, piped into a counter (`grep -c`/`-q`, `wc -l`/`-w`/`-c`).
- **ZSH-REVSPEC** — an unbraced `$VAR:` in such a read, reported with or without a discard.

It is advisory by decision: service probes (`curl`, `nc`, `ssh-keyscan`, `pg_isready`) are deliberately not readers, because their producer is expected to fail. Form 2, form 3 and the shape inside an authored script are **not** covered.

## From `git-policy.md`

> Rationale references here mean `docs/architecture/rules-rationale/git-policy.md`.

### Pre-push AC gate

Claude PreToolUse:Bash hook `.claude/hooks/pre-bash-coder-push-gate.sh` (id
`pre:bash:coder-push-gate`) blocks `git push` if the last commit **on any branch** does not contain an
`ac_verified:` line. Do not bypass — finish the AC.

**The gate closes everything but three exceptions:** `main` / `master` (not a work branch), and
`architect/*` and `legal/*` (their tasks have no AC list in the task file). The cost of each exception
is spelled out in the hook's header — read it **before** adding a fourth.

A branch that honestly has nothing to verify (screenshots, notes) has two answers, both an assertion
rather than a bypass: `wip:` in the commit subject, or `ac_verified: n/a (<why>)`.

Test: `scripts/devops/tests/test-pre-bash-coder-push-gate.sh` (28 cases, by execution).

### Prettier pre-push gate (catch formatting BEFORE push)

Claude PreToolUse:Bash hook `.claude/hooks/pre-bash-prettier-gate.sh` (id `pre:bash:prettier-gate`)
blocks `git push` if the files changed vs `origin/main` (`ts/tsx/js/jsx/mjs/cjs/json/md/yml/yaml`) did not pass
`prettier --check` — a local mirror of the CI gate `check-no-skip-hooks.yml`.

It resolves prettier worktree-safe (local `.bin` → MAIN-repo `.bin` via git-common-dir → `pnpm exec`);
if prettier is unreachable — **fail-loud BLOCK** with the instruction `pnpm install`, not a silent
skip. On a block it prints the exact fix command `prettier --write <files>`.

It refuses, without a formatting verdict, whenever its verdict would not mirror CI:

- **No diff base:** neither `origin/main` nor `main` resolves even after one bounded (20 s) fetch of
  `origin/main` → `NO-DIFF-BASE`; no merge-base (orphan branch, shallow clone cut above the fork
  point) → `NO-MERGE-BASE`.
- **Wrong formatter:** `prettier --version` fails → `PRETTIER-UNRUNNABLE`; HEAD's `pnpm-lock.yaml`
  resolves no prettier for the root importer → `LOCKFILE-PRETTIER-UNKNOWN`; the installed version
  differs from the lockfile's → `PRETTIER-VERSION-MISMATCH` naming both (fix: `pnpm install
--frozen-lockfile`).

It gates the directory the push **targets**, normalised to its top level: `git -C <dir> push`
(repeated and relative `-C` resolved like git) checks `<dir>`, and a push from a subdirectory checks
the same files as one from the root. A non-literal `-C`, `--git-dir` / `--work-tree`, or a relative
`-C` after a `cd` → `UNVERIFIABLE-TARGET`. The hook runs before the permission prompt, so it fetches
and runs prettier only in a repository sharing a git common dir with the session project or the
hook's cwd, and a target other than the cwd's top level must also be listed by `git worktree list`
(a forged `.git` file can claim the common dir); any other target that is not provably foreign →
`UNVERIFIABLE-TARGET` before any of its binaries run. Pushes inside `bash -c` / `eval` / `$(...)` are found
(`lib/cmdscan.py`); heredoc bodies are text. Not covered: `cd <dir> && git push` and `GIT_DIR=` (both
gate the hook's cwd), and a shell fed a heredoc (`bash <<EOF`).

It skips a push from **another repository** only on positive proof: a different git common dir, a
non-shallow pushing repo, and none of this repo's identity commits present there: the pinned root
commit `REPO_ROOT_COMMIT` (every full clone holds it, however stale) plus the session project's
parentless commits (its cut-off commits when the project checkout is shallow). Anything unresolvable
enforces.
