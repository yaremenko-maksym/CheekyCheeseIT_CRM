---
name: code-review-discipline
description: 'Use when code-reviewer or security-reviewer formulates a Verdict and posts a PR review: owner==reviewer (REQUEST_CHANGES forbidden, use COMMENT + Verdict: BLOCK first line), write-then-post against MCP hangs, zone-of-write violation = BLOCK.'
when_to_use: "Use when the code-reviewer or security-reviewer formulates a Verdict and posts a PR review for the CRM. Examples: 'posting a review on a PR', 'need Verdict BLOCK', 'owner==reviewer, how to review my own PR', 'zone-of-write violation in the diff', 'write-then-post so the review is not lost on an MCP hang'."
allowed-tools:
  - Read
  - Grep
  - Glob
  - Write
  - mcp__github__create_pull_request_review
  - mcp__github__get_pull_request_files
---

# Code Review Discipline (delta vs ECC)

Project-specific additions to the ECC `code-reviewer.md` Pre-Report Gate. **Does NOT duplicate** ECC — lifts only the delta not covered upstream.

## When to invoke

- Before `mcp__github__create_pull_request_review` (any review event)
- When formulating a Verdict for a PR (BLOCK / APPROVE)
- When the PR diff contains files outside the Coder's zone-of-write
- When investigating an MCP hang during a posted review
- If a previous review "hung" > 2× the expected duration without appearing on the PR

## Patterns

### 1. Verdict: BLOCK first-line (owner==reviewer constraint)

**Rule:** To block a PR use `event: COMMENT` + the first line of the body `Verdict: BLOCK`. Do **NOT** use `event: REQUEST_CHANGES`.

**Source of the problem:** The GitHub API forbids, when the reviewer account == author, **both** blocking/approving events: `REQUEST_CHANGES` and `APPROVE`. In the CRM ALL AI agents work under a single owner — so both will always return 422 (`APPROVE` → `"Can not approve your own pull request"`, verified on PR #536 2026-08-17). There is exactly one working option: `event: COMMENT` + the verdict on the first line.

**Implementation:**

```ts
mcp__github__create_pull_request_review({
  pull_number: N,
  event: 'COMMENT',
  body: `Verdict: BLOCK\n\n<rationale + HIGH findings>`,
})
```

**Decision rule for Master:**

- Master parses `Verdict: BLOCK` in the first line → removes `awaiting-pm-review` → puts `do-not-merge` → creates a fix-task for the Coder.
- `Verdict: APPROVE` (or the absence of a BLOCK marker) → continues the Mode 2 aggregate verdict logic.

### 2. Write-then-post pattern (MCP hang recovery)

**Rule:** Save the review body to `<scratchpad>/<agent-dir>/pr-<N>-body.md` (the location is defined once, in `agent-isolation.md` rule 3) **BEFORE** `mcp__github__create_pull_request_review`. MCP can hang > 10 min (real incident 2026-05-23) → watchdog crash → the review is lost. The file survives the crash, is available for manual recovery.

**Implementation order:**

1. Formed the body string.
2. `Write` that file with the body; name its path in your report.
3. `mcp__github__create_pull_request_review` — Attempt #1.
4. If MCP hangs / fails → `gh api repos/.../pulls/<N>/reviews -X POST -F event=COMMENT -F body=@<that file>` — Attempt #2 (Bash fallback).
5. If both failed → Master recovery: Master reads the file and posts it manually.

**For security-reviewer:** the same; its `<agent-dir>` (`security-reviewer-<epoch>`) keeps it apart from the code-reviewer body.

### 3. Zone-of-write violation → automatic BLOCK

**Rule:** If the PR diff contains changes outside the Coder's zone-of-write — Verdict: BLOCK with the specific file named.

**Coder forbidden zones (from the 2026-05-23 D1-D4 RCA):**

- `scripts/pm/**` (Master-only)
- `scripts/devops/**` (DevOps-only)
- `.claude/agents/**` (Architect-only)
- `docs/business/**` (BA-only)
- `.github/workflows/**` (DevOps-only, except the E2E shard-list line, `zone-of-write.md`)
- `.claude/hooks/**` (DevOps + Architect)
- Others' task files

**Implementation:**

```bash
gh pr view <N> --json files --jq '.files[].path' | grep -E '^(scripts/pm/|scripts/devops/|.claude/agents/|docs/business/|\.github/workflows/|\.claude/hooks/)'
```

If there is a match (except a `ci.yml` diff that only adds the PR's own new spec to an E2E shard list, `zone-of-write.md`) → Verdict: BLOCK + the body contains the specific file paths and a link to the `coder.md` "Zone-of-write" section.

### 4. Confidence-tagged findings (cross-reference ECC)

**Already in ECC code-reviewer.md** — this skill **does NOT duplicate** the HIGH/MED/LOW gate. Reference: `.claude/agents/code-reviewer.md` §"Confidence policy (Pre-Report Gate)".

**Delta on top of ECC:**

- HIGH with a zone-of-write violation = automatic BLOCK (this file §3).
- A MED finding on a `--no-verify` push (Coder bypassed the pre-push hook) = BLOCK (this is a P0 invariant for the CRM, see coder/lessons.md 2026-06-02).
- A LOW finding on a "pre-existing flake" rationalization (Coder wrote off an E2E as a flake without isolated rerun proof) = MED escalation (see coder/lessons.md 2026-06-02).

### 5. Owner==reviewer also affects approve flow

**Rule:** In the CRM there is a single AI owner — this means `event: APPROVE` also cannot come from the same account as the author. When code-reviewer/security-reviewer wants APPROVE — use `event: COMMENT` + the first line `Verdict: APPROVE`. Master parses it the same way as BLOCK.

**Real impact:** The GitHub UI on the PR will show the review as a "comment" with an emoji, but Master's aggregate verdict logic works correctly (parses the Verdict: line, not the event type).

### 6. Your own checkout — and proof that it matches the reviewed commit

**Rule:** by default the reviewer **does not take a worktree** and reads the diff via
`gh pr diff` / GitHub MCP. To **run, measure or roll back** code (checking redness,
reproducing, measuring), make **your own** checkout in a directory that `mktemp -d` creates
under your own agent directory, and work only in it. **Refuse any checkout whose
`git worktree add` you did not run yourself**, even if you were handed its path and it looks clean.

**Source of the problem (two incidents, both cost cycles):**

- **PR #493, 2026-08-07.** Two reviewers got the same working directory
  (`/tmp/rev<PR>` — the path from the PR number is the same for everyone reviewing this PR).
  Mid-check, someone else's changes appeared in the security reviewer's directory:
  an injected min-width and an extraneous test file — the trace of a parallel
  code reviewer. He noticed and re-ran the measurements, but he might not have: then
  one agent's mutation would have gotten into another's conclusions **as a property of the code**. In the same
  PR this already happened: "858 px" went into the report as a measurement of a live component,
  being a consequence of his own injection.
- **PR #551, 2026-08-17.** A reviewer was checking redness — rolling a file back to
  the previous version — **in the live worktree of a coder working at that moment**.
  Had the timing been different: either the coder's work would be spoiled, or the review read
  mutated code and rendered a verdict on it.

**Implementation:**

```bash
# 1. a unique directory under YOUR agent directory (`agent-isolation.md` rule 3): the scratchpad is
#    shared with every sibling agent, so a fixed `$SCRATCH/checkout` is theirs too.
mkdir -p /abs/scratchpad/<role>-<epoch> && mktemp -d /abs/scratchpad/<role>-<epoch>/checkout.XXXXXX
#    Paste the path it printed as a literal in step 2 and step 4: step 4 refuses a variable.
#    The variable is only for the read-only checks in steps 3 and 5.
CHECKOUT=/abs/scratchpad/<role>-<epoch>/checkout.<suffix>

# 2. the real head commit of the PR, not the "latest main"
SHA=$(gh pr view <N> --json headRefOid --jq .headRefOid)
git worktree add --detach /abs/scratchpad/<role>-<epoch>/checkout.<suffix> "$SHA"
#    "already exists" → the directory is not empty, so it is not the one you just made: redo step 1.

# 3. MANDATORY before any measurement: the tree == the reviewed commit and clean.
#    One command — this exact step saved #493.
git -C "$CHECKOUT" status --porcelain && git -C "$CHECKOUT" rev-parse HEAD
#    empty + SHA matched → measuring is allowed. Non-empty → this is NOT the code in the PR:
#    stop, rather than "probably unimportant".
#    The PR's file list and diff come from `gh pr diff <N>`. A local diff takes three dots,
#    `git diff origin/main...HEAD` (from the merge-base): `origin/main` moves between rounds, and
#    two dots then show main's own changes as the PR's. Its file count must equal
#    `gh pr view <N> --json changedFiles`.

# 4. finished — clean up YOUR OWN checkout, by the literal path (a variable is refused):
git worktree remove --force /abs/scratchpad/<role>-<epoch>/checkout.<suffix>
#    Refused as WORKTREE-UNRECORDED → leave it and name the path in your report (rule 6).

# 5. nothing of yours survives the run: empty output = done. Own uid, own literal checkout
#    path only: the scratchpad is shared, so a sibling's live process would match "$SCRATCH".
ps -o pid,etime,command -U "$(id -u)" | grep -F "$CHECKOUT" | grep -v grep
#    Windows Git Bash (no `ps -o`; command lines mix / and \, so normalise first):
powershell -NoProfile -Command 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }' |
  tr '\\' '/' | grep -iF "$(cygpath -m "$CHECKOUT")" | grep -v grep
```

**A load generator** (busy-loops, a stress run) carries its own end: wrap it in `timeout <sec>`
(macOS: `gtimeout`, or a `sleep <sec>; kill` watchdog). In the same script, collect `$!` after
every `&` and kill that list on exit, so its own children die with it:
`pids=(); <cmd> & pids+=($!); trap 'kill "${pids[@]}" 2>/dev/null' EXIT`. Not `kill $(jobs -p)`:
zsh's `jobs -p` prints the job-table line (`[1]  + 66926 running …`), not bare PIDs, and the
`2>/dev/null` hides the failed kill. Never `kill 0`: it signals the whole process group, which can
include the agent's shell. Step 5 is the proof. Backlog 149: 16 busy-loops outlived a
reviewer by 22 h and held the load average at 150–320. The zombie reaper's scratchpad rule (c) is no
backstop yet: it only logs `WOULD-REAP` until the owner sets `REAPER_SCRATCH_ENFORCE=1`, and it never
touches shells.

**A mandatory line in the review body** (without it the measurements are unverifiable):

```
Checkout: <abs path> @ <sha> (clean)
```

Two reviewers with the same `Checkout:` = a directory collision, visible to Master in the aggregate.

**Red lines:**

- Do not mutate someone else's tree — never. Mutation for a redness check is done in your own checkout.
- Do not work in the shared checkout (the orchestrator's directory). `pre:bash:cross-agent-blast` refuses, but relying on the hook — the second echelon, not the first.
- Do not delete someone else's worktree; your own — clean up after yourself.

### 7. Numbering the findings (so they can be transferred one by one)

**Rule:** each finding gets a stable identifier `<ROLE>-<SEV>-<N>`
(`CR-H-1`, `SR-M-2`, …) **at the moment the review is written**, and at the end of the body —
a control line:

```
Findings: CR-H-1, CR-H-2, CR-M-1 (3)
```

**Race findings** carry the `[CONC writer=<role> impact=<none|data|rbac|money> conf=<HIGH|MED|LOW>]`
tag on the finding line, right after the identifier; the control line keeps bare identifiers. A
`[CONC]` finding is posted whatever its confidence, and its `<SEV>` follows impact. A
LOW-race one (severity L, `writer=ADMIN`, `impact=none`) never counts toward
`Verdict: BLOCK`, whatever its `conf=`; any other counts only at `conf=HIGH` (`contracts.md` §4.2). An `impact=none` finding whose effect still rates above L
(e.g. a user-visible 500) carries that higher severity and is not LOW-race eligible. Format and
meaning: `review-findings-transfer.md` §1, `contracts.md` §4.2.

**Why:** on PR #504 (2026-08-11) the orchestrator, when compiling the "what to
finish" list, **lost a security finding** — a bypass of the glyph check. He did not reject it,
he simply did not transfer it; the coder predictably did not do it. It was caught only by comparing
the report with the original review. Numbering + a control line turn this comparison into a
comparison of two numbers.

The full rule (who transfers, who reports, why not a CI gate) —
`.claude/rules/common/review-findings-transfer.md`.

### 8. Name the content you reviewed

**Rule:** read the PR at its head commit (`gh pr diff <N>`, `git show <sha>:<path>`), never from the
tree you happen to stand in. A read-only reviewer has no worktree, so its directory is the
dispatcher's live workspace, often on another branch. Every review body carries:

```
Reviewed: <PR>@<head sha> via gh pr diff
```

Take the sha from `gh pr view <N> --json headRefOid --jq .headRefOid`. **Master rejects** a report
whose sha differs from the PR head at acceptance, or that has no `Reviewed:` line (backlog 276). A copy
review's `Commit:` line plays that role (`copy-reviewer.md`).

### 9. A security-surface review runs something

**Rule:** a brief for a security-surface PR (`contracts.md` §2.1 critical-path zones) names the
**expected measurement**: a request that must get 403, a mutation the tests must kill, a corpus to
replay, a handshake against the real host. The reviewer runs it in its own checkout (§6) and reports
the command and its output. Reading finds what the author already believed; running finds the rest.

A report on such a surface with only read evidence is a **partial pass**. Master returns it, unless
the report states why running was impossible; that sentence is itself a finding (backlog 257).

## Anti-patterns

| ❌ Don't                                                                                 | ✅ Do                                                                                                                      |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `event: REQUEST_CHANGES` to block OR `event: APPROVE` to approve                         | `event: COMMENT` + the first line `Verdict: BLOCK` \| `Verdict: APPROVE`                                                   |
| `mcp__github__create_pull_request_review` without a prior `Write`                        | Write file → MCP → gh fallback → Master recovery (chain)                                                                   |
| Ignoring diff trojan-changes in `scripts/pm/**` / `.github/workflows/**`                 | Auto-BLOCK (except the E2E shard-list line, `zone-of-write.md`) + specific file paths in the body                          |
| Posting a review with a LOW finding in the body                                          | LOW only in the summary for Master, NOT in the PR body (see ECC Pre-Report Gate); a `[CONC]` finding is always posted (§7) |
| BLOCK without naming the specific line of code / link to a rule                          | Each HIGH finding with file:line + a reference to `.clauderules` / coder.md zone                                           |
| Working in a directory from the PR number (`/tmp/rev<PR>`) or in someone else's worktree | Your own checkout from your own identifier + the line `Checkout: <path> @ <sha>` (§6)                                      |
| Rolling a file back for a redness check in the live tree of a working agent              | The same rollback in YOUR OWN checkout of the needed commit (§6)                                                           |
| Measuring/running without checking that the tree == the reviewed commit                  | `git status --porcelain` + `rev-parse HEAD` before measuring (§6, saved #493)                                              |
| Findings without identifiers — they cannot be transferred one by one                     | `CR-H-1` … + the control line `Findings: … (N)` (§7)                                                                       |

## References

- Source lessons (lifted 2026-06-03):
  - `.claude/agents/memory/reviewer/lessons.md` (2026-05-21, 2026-05-23 — 3 substantive items)
- ECC equivalent (parent, NOT duplicated here):
  - `.claude/agents/code-reviewer.md` §"Confidence policy (Pre-Report Gate)" — HIGH/MED/LOW levels
  - `.claude/agents/security-reviewer.md` §"Confidence policy" — OWASP-tagged HIGH
- Related agent docs:
  - `.claude/agents/contracts.md` §4 (aggregate verdict logic + review-timeout recovery)
  - `.claude/agents/coder.md` §"Zone-of-write" (full forbidden list)
- Related rules (§6–§7, added 2026-08-17):
  - `.claude/rules/common/agent-isolation.md` — why the directory is derived from one's own identifier; what the harness already gates, and what the hooks do
  - `.claude/rules/common/review-findings-transfer.md` — transferring findings by identifier, a report on each
  - `docs/architecture/2026-08-17-agent-collision-mechanics.md` — the analysis of incidents #493 / #551 / #504
- Related skills:
  - `dev-flow-resilience` (write-then-post — same pattern, applied to Coder/Master)
