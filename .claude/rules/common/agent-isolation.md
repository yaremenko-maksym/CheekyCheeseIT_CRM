# Rule: Agent isolation — each agent has its own workspace

**Status:** Always-on (2 hooks + report lines; see "How we know it is violated")
**Applies to:** all agents and everyone who dispatches agents (Master / orchestrator)

> Rationale: `docs/architecture/rules-rationale/agent-isolation.md`

---

## One cause

> **An agent's session directory is derived from the agent's own identifier and is never inherited
> from the orchestrator.**

The harness resets an agent's working directory to its session directory between Bash calls, so a `cd` is not retained; harmless unless that directory is shared.

In practice: a write-agent gets `isolation="worktree"`; a reviewer gets its own checkout in its own
scratchpad, and only when it really needs one.

## What the harness already covers

It refuses `git -C <foreign path>` and `cd <foreign> && git ...` for isolated agents only. It does **not** stop `cd <foreign worktree> && ls`, `git worktree remove <foreign worktree>`, or `pkill -f <pattern>`; `pre:bash:cross-agent-blast` closes those three. (Command-by-command table: rationale file.)

## Rules

### 1. Dispatch: a write-agent — always with its own directory

`coder`, `autotest`, `devops`, `ui-ux-designer`, `manual-qa`, `legal`, `pm`, `architect`, as well as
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

### 3. A shared working directory is not issued in the prompt

The working directory path is **never** set by the orchestrator as an absolute path of the form
`/tmp/rev<PR>`: the PR number is the same for all reviewers of that PR, so such a path is shared by
construction.

The path is derived from the **agent's own** identifier: its worktree (`git rev-parse
--show-toplevel`) or its session-scratchpad, which the harness issues to each agent personally.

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

### 5. Processes — only your own, by PID

`pkill -f` / `killall` hit by pattern and extinguish any agent's processes. Your own processes are
killed by PID: `lsof -ti tcp:<your port>` → `kill <PID>`. Before `kill <PID>`, confirm the PID is
yours: `ps -o etime=,command= -p <PID>` must match your own command and start time, and
`lsof -a -p <PID> -d cwd` must show your own worktree as its working directory (`ps` does not print
the cwd; a long `etime` alone does not make it a zombie). If it does not match or you are unsure, report to
the orchestrator instead of killing. A deliberate mass sweep is the owner's prerogative, not the
task's.

### 6. A foreign worktree is not removed

An agent does not see other agents and **cannot reasonably judge** whether a foreign worktree is
abandoned. Your own — remove it. The session main thread may also remove its own session's subagent checkouts. Anything else — report it; the owner runs `scripts/devops/sweep-orphan-worktrees.sh`.

**The scratchpad is SHARED with sibling agents**, so a scratch path proves nothing about ownership. After `git worktree add` really created a tree below your session's scratch root, `post:bash:worktree-ledger` records `<agent_id> <session_id> <path>`; the hook permits removing only what is recorded against you (`WORKTREE-UNRECORDED` otherwise). Remove by a literal path:

```bash
echo "$SCRATCH"                                          # once, to get the literal
git worktree add --detach /abs/scratch/co-pr1024 <sha>   # recorded as yours
git worktree remove --force /abs/scratch/co-pr1024       # permitted
```

Remove your own tree by an explicit path, never a variable (`WORKTREE-OPAQUE`); batch cleanup — expand, then remove one by one. A sibling's checkout, a failed add, and a re-dispatched instance of yourself (a new agent_id) stay refused.

### 7. The worktree vanished — stop and report

An agent that discovers its worktree is gone (or that `git rev-parse --show-toplevel` does not match
the issued path) **must stop and report**, not continue in the directory it was thrown into.

### 8. Reconciliation before the first edit (a mandatory step)

The first command in any write-agent's session:

```bash
git rev-parse --show-toplevel     # must match the issued worktree
```

No match → rule 7 (stop + report). The environment's self-representation cannot be trusted: trust
only a fact obtained by a command. The match of `--show-toplevel` with the issued path is the only
signal: signals inherited from the parent — the `CLAUDE.md` path, the scratchpad path, the memory dir
— belong to the parent and are not checked, and a `locked` worktree is the normal state of your own
directory.

### 9. Screenshots — your agent directory, or the path the tool reports

A screenshot file you write yourself goes to `<scratchpad>/<agent-dir>/screenshots/` (rule 3). For a
set you will cite (QA evidence, responsive sets, measurements) the reliable route is your own Node
script on the monorepo's `@playwright/test`, run from Bash in your own worktree: measured to work for
a subagent (backlog 148, #646).

With the Playwright MCP `browser_take_screenshot`, the tool decides where the file lands: on #646 a
relative name landed in the root of another agent's worktree. Start the filename with your
`<agent-dir>` so the file is attributable, and cite only the path the tool reports back.
**Known limit, not re-verified:** on #646 the MCP accepted only paths under the parent session's
allowed roots and refused an absolute path into the agent's own worktree (backlog 148 part 1). The repo pins no `--output-dir` for that server, so its output
directory is the tool's default and this rule cannot move it.

### 10. One agent per shared Playwright MCP browser

At most one agent drives the shared Playwright MCP browser at a time; the orchestrator serialises
visual agents. Parallel visual agents use their own `npx playwright` with their own `storageState` /
`--user-data-dir` inside their own worktree.

## How we know it is violated (a mandatory answer for every rule)

A rule without observability is not a rule. For each one above:

- 1, 3 — `pre:agent:dispatch-isolation` (matcher `Agent|Task`) refuses at dispatch, including an absolute `/tmp/rev<PR>` path in the prompt. Because that hook does not match `delegate_task`, isolation for `delegate_task` dispatches (including `stage-planner` and `Mode: swarm-leaf`) is verified by the mandatory `Worktree:` report line below, `pre:edit-write:zone-of-write` (refuses edits to `apps/**` / `packages/**` in main), and Master's `git status --porcelain` check on the parent checkout after each agent; a `Checkout:` line in a reviewer's report (two identical paths = a collision).
- 2 — the same hook passes read-only types silently (smoke-test case).
- 4 — `pre:bash:cross-agent-blast`, predicates `FOREIGN-WORKTREE`, `SHARED-BRANCH-REF` (forcing a branch another tree has checked out), `SHARED-CWD-CHECKOUT` (an agent moving the HEAD of a tree it shares, such as its dispatcher's) and `JUNCTION-FOREIGN` (a Windows directory link to a tree not yours).
- 5 — same hook, `BROADCAST-KILL`.
- 6 — same hook, `WORKTREE-REMOVE` / `WORKTREE-PRUNE` / `WORKTREE-OPAQUE` (path not literal, ownership unverifiable) / `WORKTREE-UNRECORDED` (in the shared scratchpad, no record ties it to you) / `WORKTREE-JUNCTION` (your tree still holds a link pointing out of it).
- 7, 8 — no mechanic: the report line below. No line = the reconciliation was not done; Master returns the agent.
- 9 — no hook: a screenshot taken by agent A does not appear in agent B's directory.
- 10 — no hook: the orchestrator serialises visual agents, or parallel ones run their own `npx playwright` and each keeps its own dev-login user through the session.

**The report line (mandatory for write-agents and for reviewers that made a checkout):**

```
Worktree: /abs/path (verified: toplevel == dispatched path)
```

No line → Master returns the agent for rework, as for a missing verdict. It is the only thing that
makes rules 7 and 8 observable: the harness gives no hook for "an agent reads the wrong directory".

## Gate tests and false positives

How the two hooks are tested and how they decide (first token of a segment, the `WORKTREE-OPAQUE`
exception) moved to `.claude/rules/common/hook-gates.md`; read it before you edit either hook or
its tests (it auto-loads on `.claude/hooks/**`).

## Related rules

- `.claude/rules/common/zone-of-write.md` — which paths are whose (this file — about **which tree**).
- `.claude/rules/common/review-findings-transfer.md` — transferring review findings (the same family: a channel without a gate).
- `.claude/rules/common/light-track.md` — concurrency ceiling, sweep of zombie dev servers.
- `.claude/skills/code-review-discipline/SKILL.md` §6 — the reviewer's own checkout.
- `.claude/agents/contracts.md` — Master-direct-dispatch contracts (dispatch with isolation).
