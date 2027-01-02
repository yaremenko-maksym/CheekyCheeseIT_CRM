# Rule: Agent isolation — each agent has its own workspace

**Status:** Always-on (2 hooks + report lines; see "How we know it is violated")
**Applies to:** all agents and everyone who dispatches agents (Master / orchestrator)

> Rationale: `docs/architecture/rules-rationale/agent-isolation.md`

An agent's session directory comes from its own identifier and is never inherited from the orchestrator.
The harness resets the working directory to it between Bash calls, so a `cd` is not retained.

## Rules

### 1. Dispatch: a write-agent always gets its own directory

Write-agents, stage planners and swarm leaf workers run only in their own worktree. **Before you dispatch any
agent, read `orchestration-routing.md` §"Dispatch isolation"**: the dispatcher's half of rules 1-3 and 10.

### 2. A read-only agent is not forced a worktree

Reviewers and explorers read the diff via `gh pr diff` / GitHub MCP. To **run or roll back** something (a
redness check, a measurement, a reproduction), a reviewer needs its own checkout: rule 4.

### 3. Paths come from your own identifier

Work in your worktree or your scratchpad, never in a path built from a PR number (`/tmp/rev<PR>`): every
reviewer of that PR would share it.

This is the one home of the scratch-file location; prompts and skills point here. Every scratch file goes
under your **agent directory** `<scratchpad>/<agent-dir>/`:

- `<scratchpad>`: the session scratchpad path the harness gives you; without one, `${TMPDIR:-/tmp}`.
- `<agent-dir>`: the basename of `git rev-parse --show-toplevel` if you were dispatched with your own
  worktree; otherwise `<role>-<epoch>`, with `<epoch>` from `date +%s` taken **once** at your start.
  Expand both once and reuse the literal path.
- The write-then-post body (PR review, PR description, legal Mode B) is `<agent-dir>/pr-<N>-body.md`, one
  file per PR. Name the path in your report so Master can recover it.

A flat filename in the scratchpad (`pr-body.md`) or a role-wide directory (`/tmp/<role>-output/`) is shared
with your siblings.

### 4. A foreign tree is not mutated. Ever

Mutate only in **your own** checkout, at a literal path with a name of your own, and only if you ran its
`git worktree add` yourself:

```bash
mkdir -p /abs/scratchpad/<agent-dir> && mktemp -d /abs/scratchpad/<agent-dir>/checkout.XXXXXX
# paste the path it printed as a literal, never a variable:
git worktree add --detach /abs/scratchpad/<agent-dir>/checkout.<suffix> <sha of the real PR commit>
```

Run `pnpm install` and create links only inside your own checkout. Before you remove it, check that no link in the
main checkout's `node_modules` points into it; otherwise the removal breaks the owner's tools.

Also forbidden: forcing a branch that another tree has checked out, moving the HEAD of a tree you share (such
as your dispatcher's), and a Windows directory link (junction, symlink) to a tree that is not yours.

### 5. Processes: only your own, by PID

`pkill -f` / `killall` (Windows: `taskkill` with `/IM` or `/FI`) hit any agent's processes. Confirm the PID is
yours, then kill it:

- **macOS / Linux:** `lsof -ti tcp:<your port>` → PID. `ps -o etime=,command= -p <PID>` must match your own
  command and start time, and `lsof -a -p <PID> -d cwd` must show your own worktree. Then `kill <PID>`.
- **Windows Git Bash:** read `dev-flow-resilience` §C4 first (`kill` there does not take a Windows PID).

A long running time alone does not make a process a zombie. No match, or unsure → report to the orchestrator
instead of killing. A deliberate mass sweep is the owner's.

### 6. A foreign worktree is not removed

You cannot see other agents, so you cannot judge that a tree is abandoned. Remove your own; the session main
thread may also remove its own subagents' checkouts. Report anything else: the owner runs
`scripts/devops/sweep-orphan-worktrees.sh`.

The scratchpad is shared with sibling agents, so a path there proves nothing. `post:bash:worktree-ledger` records
the tree your `git worktree add` created **below your session's scratch root**, and the hook permits removing only
what is recorded against you (`WORKTREE-UNRECORDED` otherwise). Add it as in rule 4, then
`git worktree remove --force <the same literal path>`, one tree at a time; a variable is refused
(`WORKTREE-OPAQUE`). Never `git worktree prune`, and never remove your tree while it holds a link pointing out of
it. A sibling's checkout, a failed add, and a re-dispatched instance of yourself (a new agent_id) stay refused.

### 7. The worktree vanished: stop and report

Your worktree is gone, or `git rev-parse --show-toplevel` is not the issued path → **stop and report**. Do not
continue in the directory you were thrown into.

### 8. Reconciliation before the first edit (mandatory)

The first command of a write-agent's session, and again after a resume, a cut answer or a context summary:

```bash
git rev-parse --show-toplevel     # must match the issued worktree; no match → rule 7
git branch --show-current         # must be your branch; a resume can restore the harness's own branch
```

Trust only this. The `CLAUDE.md` path, the scratchpad path and the memory dir belong to the parent, and a `locked`
worktree is the normal state of your own directory.

### 9. Screenshots: your agent directory, or the path the tool reports

Files you write go to `<scratchpad>/<agent-dir>/screenshots/`. With the Playwright MCP, start the filename with
your `<agent-dir>` and cite only the path the tool reports back. **Before you take screenshots you will cite,
read `playwright-patterns` §6.**

### 10. One agent per shared Playwright MCP browser

Parallel visual agents run their own `npx playwright` instead (`playwright-patterns` §6).

## How we know it is violated

Hooks: `pre:agent:dispatch-isolation` (rules 1-3, native `Agent` only) and `pre:bash:cross-agent-blast` (rules
4-6, a read-only role writing into a shared checkout, and one case of rule 7). Predicates and blind spots:
`hook-gates.md`; read it before you edit either hook or its tests. The rest of rules 7 and 8 shows only in this
report line, mandatory for write-agents and for reviewers that made a checkout:

```
Worktree: /abs/path (verified: toplevel == dispatched path)
```

No line → Master returns the agent for rework, as for a missing verdict. Two reviewers with the same `Checkout:`
path = a collision.
