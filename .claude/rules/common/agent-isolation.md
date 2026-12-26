# Rule: Agent isolation — each agent has its own workspace

**Status:** Always-on (2 hooks + report lines; see "How we know it is violated")
**Applies to:** all agents and everyone who dispatches agents (Master / orchestrator)

> Rationale: `docs/architecture/rules-rationale/agent-isolation.md`

---

## One cause

> **An agent's session directory is derived from the agent's own identifier and is never inherited
> from the orchestrator.**

Between Bash calls the harness resets the working directory to that directory, so a `cd` is not retained.

The harness itself refuses only `git -C <foreign path>` and `cd <foreign> && git ...`, for isolated agents; `pre:bash:cross-agent-blast` gates rules 4-6.

## Rules

### 1. Dispatch: a write-agent — always with its own directory

`coder`, `autotest`, `devops`, `ui-ux-designer`, `manual-qa`, `legal`, `architect`, as well as
`delegate_task` **stage planners** (`role: stage-planner`) and **swarm leaf workers** (`Mode: swarm-leaf`),
are dispatched **only** with `isolation="worktree"` (or an explicit `cwd=` for native `Agent`, if a
specific existing directory is needed — the parameters are mutually exclusive).

A stage planner integrates accepted leaf work into its own worktree **by commit SHA** (`git cherry-pick <sha>`
or `git merge --no-ff <sha>`) — never by mutating or calling `git worktree remove` on a leaf worktree
(both are refused by `pre:bash:cross-agent-blast`, and T3 manages child worktree cleanup).

An error here is the **dispatcher's** error, not the agent's.

### 2. A read-only agent is NOT forced a worktree

`code-reviewer`, `security-reviewer`, `copy-reviewer`, `Explore`, `Plan`, the `codebase-audit`
fan-out do **not** require isolation and should not pay for an extra worktree: they read the diff via
`gh pr diff` / GitHub MCP, not via a local tree. The gate passes them silently.

**But:** as soon as a reviewer needs to **run or roll back** something (a redness check, a
measurement, a reproduction), it needs **its own** checkout — see rule 4.

A read-only agent that shares your checkout can still write into it, and no hook sees that. The dispatcher
runs `git rev-parse HEAD; git status --porcelain` in that checkout before the dispatch and again after the
report. A difference you did not make: save the diff, report it, and distrust that review. Undo it only when it
is surely the reviewer's; it can be live work of the owner or another agent.

### 3. A shared working directory is not issued in the prompt

The orchestrator **never** sets the working directory as an absolute path like `/tmp/rev<PR>`: every reviewer
of that PR would share it. The path comes from the **agent's own** identifier: its worktree
(`git rev-parse --show-toplevel`) or its session-scratchpad.

Files follow the same rule. This is the one home of the scratch-file location; prompts and skills
point here. Every scratch file of yours goes under your **agent directory** `<scratchpad>/<agent-dir>/`:

- `<scratchpad>` — the session scratchpad path the harness gives you; without one, `${TMPDIR:-/tmp}`.
- `<agent-dir>` — the basename of `git rev-parse --show-toplevel` if you were dispatched with your own
  worktree; otherwise `<role>-<epoch>`, with `<epoch>` from `date +%s` taken **once** at your start.
  Expand both once and reuse the literal path.
- The write-then-post body (PR review, PR description, legal Mode B) is
  `<agent-dir>/pr-<N>-body.md`: one file per PR, so a session that posts on several PRs keeps each
  body. Name the path in your report so Master can recover it.

A flat filename in the shared scratchpad (`pr-body.md`) or a role-wide directory
(`/tmp/<role>-output/`) is shared with every sibling of that role.

### 4. A foreign tree is not mutated. Ever

A redness check requires mutation — so it is done in **your own** checkout:

```bash
echo "$SCRATCH"                                                  # expand it once
git worktree add --detach /abs/scratch/co-pr<N> <sha of the real PR commit>
```

Use a **literal** path and a name of your own (`co-pr1024`, not `checkout` — siblings use that too), in your own checkout, never in another agent's tree or a shared one.

Also forbidden: forcing a branch that another tree has checked out, moving the HEAD of a tree you share (such as your dispatcher's), and a Windows directory link (junction, symlink) to a tree that is not yours.

### 5. Processes — only your own, by PID

`pkill -f` / `killall` (Windows: `taskkill` with `/IM` or `/FI`) hit by pattern and extinguish any agent's
processes. Your own processes are killed by PID, after you confirm the PID is yours:

- **macOS / Linux:** `lsof -ti tcp:<your port>` → PID. `ps -o etime=,command= -p <PID>` must match your own
  command and start time, and `lsof -a -p <PID> -d cwd` must show your own worktree as its working
  directory (`ps` does not print the cwd). Then `kill <PID>`.
- **Windows Git Bash:** `netstat -ano | grep LISTENING | grep ':<your port> '` → PID, last column. The command
  below must show your own command and start time, and your own worktree in the command line (Windows does not
  show the cwd). Then `taskkill //PID <PID> //F`; Git Bash `kill` does not take a Windows PID.

```bash
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'ProcessId=<PID>' | Format-List CreationDate,CommandLine"
```

A long running time alone does not make a process a zombie. If it does not match or you are unsure, report to
the orchestrator instead of killing. A deliberate mass sweep is the owner's prerogative, not the
task's.

### 6. A foreign worktree is not removed

An agent does not see other agents and **cannot reasonably judge** whether a foreign worktree is
abandoned. Your own — remove it. The session main thread may also remove its own session's subagent checkouts. Anything else — report it; the owner runs `scripts/devops/sweep-orphan-worktrees.sh`.

**The scratchpad is SHARED with sibling agents**, so a scratch path proves nothing about ownership. `post:bash:worktree-ledger` records the tree your `git worktree add` really created below your session's scratch root, and the hook permits removing only what is recorded against you (`WORKTREE-UNRECORDED` otherwise): add it as in rule 4, then `git worktree remove --force <the same literal path>`.

Remove your own tree by an explicit path, never a variable (`WORKTREE-OPAQUE`); batch cleanup — expand, then remove one by one. Never `git worktree prune`, and do not remove your tree while it still holds a link pointing out of it. A sibling's checkout, a failed add, and a re-dispatched instance of yourself (a new agent_id) stay refused.

### 7. The worktree vanished — stop and report

An agent that discovers its worktree is gone (or that `git rev-parse --show-toplevel` does not match
the issued path) **must stop and report**, not continue in the directory it was thrown into.

### 8. Reconciliation before the first edit (a mandatory step)

The first command in any write-agent's session:

```bash
git rev-parse --show-toplevel     # must match the issued worktree
```

Run it again after a resume, a cut answer or a context summary: the harness may put you back in another directory.

No match → rule 7 (stop + report). This match is the only signal: trust only a fact obtained by a command.
Signals inherited from the parent (the `CLAUDE.md` path, the scratchpad path, the memory dir) belong to the
parent and are not checked, and a `locked` worktree is the normal state of your own directory.

### 9. Screenshots — your agent directory, or the path the tool reports

A screenshot file you write yourself goes to `<scratchpad>/<agent-dir>/screenshots/` (rule 3). For a
set you will cite (QA evidence, responsive sets, measurements) use your own Node script on the
monorepo's `@playwright/test`, run from Bash in your own worktree.

With the Playwright MCP `browser_take_screenshot`, the tool decides where the file lands, possibly in another
agent's worktree. Start the filename with your `<agent-dir>`, and cite only the path the tool reports back.
It may refuse an absolute path into your own worktree (backlog 148 part 1, not re-verified).

### 10. One agent per shared Playwright MCP browser

At most one agent drives the shared Playwright MCP browser at a time; the orchestrator serialises
visual agents. Parallel visual agents use their own `npx playwright` with their own `storageState` /
`--user-data-dir` inside their own worktree, and each keeps its own dev-login user through the session.

## How we know it is violated

Two hooks watch rules 1-6: `pre:agent:dispatch-isolation` (1-3) and `pre:bash:cross-agent-blast` (4-6).
Predicate per rule: `.claude/rules/common/hook-gates.md`. What they do not see:

- **`delegate_task` dispatches** (including `stage-planner` and `Mode: swarm-leaf`) bypass the dispatch hook. They are
  verified by the `Worktree:` line below, `pre:edit-write:zone-of-write` (refuses edits to `apps/**` /
  `packages/**` in main), and Master's `git status --porcelain` check on the parent checkout after each agent.
- **Reviewers' checkouts:** a `Checkout:` line in the report; two identical paths = a collision.
- **Rules 7, 8:** only the report line below. Rules 9, 10: no hook.

**The report line (mandatory for write-agents and for reviewers that made a checkout):**

```
Worktree: /abs/path (verified: toplevel == dispatched path)
```

No line = the reconciliation was not done → Master returns the agent for rework, as for a missing verdict.

Before you edit either hook or its tests, read `.claude/rules/common/hook-gates.md` (it auto-loads on
`.claude/hooks/**`).

## Related rules

- `.claude/rules/common/zone-of-write.md` — which paths are whose (this file — about **which tree**).
- `.claude/rules/common/review-findings-transfer.md` — transferring review findings (the same family: a channel without a gate).
- `.claude/rules/common/light-track.md` — concurrency ceiling, sweep of zombie dev servers.
- `.claude/skills/code-review-discipline/SKILL.md` §6 — the reviewer's own checkout.
- `.claude/agents/contracts.md` — Master-direct-dispatch contracts (dispatch with isolation).
