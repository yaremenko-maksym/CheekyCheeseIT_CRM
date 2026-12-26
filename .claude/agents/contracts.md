# contracts — Master-direct-dispatch contracts

A formalized contract between agents: who sends state to whom and when. Master
(the USER session) directly dispatches agents (via `Agent` or T3 Code `delegate_task`) and owns the
top-level pipeline — global plan, decomposition, review sets, aggregate verdict, label gating,
User Testing. There is no separate PM agent (removed 2026-10-05: a native Claude `Agent` sub-agent
cannot spawn sub-agents, and the old BA/PM ceremony was never executed). Under T3 Code, `delegate_task`
children DO carry `mcp__t3-code__delegate_task`, enabling depth-2 `stage-planner → leaf worker`
execution inside a single stage (`orchestration-routing.md` Decision 1, §2.4 below) while Master
retains all PR review, User Testing, label, and merge authority.

**Who should read:** Master (on a cross-cutting dispatch), Coder/Reviewer/AutoTest/Designer/
Manual-QA (on-demand, when you need to understand the verdict semantics or recovery).

This file holds what does not belong to a single agent: the labels lifecycle, the dispatch triggers
for the remaining agents, the verdict semantics, the flaky-E2E SLA, the Coder recovery layers.

---

## 1. Labels lifecycle (single source of truth)

| Label                   | Who sets it                                                             | Semantics                                                                                     | Who removes it                              |
| ----------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `ai-review-ready`       | Coder/DevOps after a PR open                                            | The PR is ready for Review (historically — an auto-trigger of the archived `ai-review.yml`; now informational) | Master when it sets `awaiting-pm-review` (§4 label and User Testing gate), or manual |
| `awaiting-pm-review`    | Master, after the complete review set approves (§4, label and User Testing gate) | The complete review set approved; Master goes into User Testing                 | Master on User Testing approve              |
| `do-not-merge`          | Master on `Verdict: BLOCK`                                              | A critical issue found, merge blocked                                                         | Master when a new head's complete review set has no blocking verdict (§4 label and User Testing gate) |
| `merge-approved`        | **ONLY Master/owner** after an explicit "merge" from the owner          | User-approve received, CI does the squash-merge                                               | (no one; auto-merge removes it after merge) |
| `ci-failed`             | CI / Master on `e2e_failed`                                             | An E2E or CI step failed — a fix is needed                                                    | Master after merging the fix-task           |
| `e2e-broken` (on an issue) | CI (the `notify_e2e` job)                                            | E2E on main is broken — a global blocker, Coder does not start new tasks                      | CI auto-close when E2E on main is green      |
| `hook-bypass-warning`   | (reserved for CI hook detection if `--no-verify` was used)              | A marker that the commit bypassed the pre-push hook                                           | Master after an investigation               |

> **Invariant (golden rule, did NOT belong to PM):** `merge-approved` is set **only** by
> Master/owner and **only** after an explicit "merge" from the owner in the chat. No agent
> (including the reviewers) touches it. Incident 2026-06-21 (#270): a reviewer agent
> arbitrarily added the label → the PR merged before the review finished. See
> `.claude/rules/common/design-gate.md` + the memory `feedback_reviewer_self_merge_incident`.

### 1.1. Label state machine (Mermaid)

```mermaid
stateDiagram-v2
    [*] --> PR_OPENED: Coder push PR
    PR_OPENED --> ai_review_ready: Coder label
    ai_review_ready --> awaiting_pm_review: Complete review set approves (§4 gate)
    ai_review_ready --> do_not_merge: Reviewer COMMENT Verdict: BLOCK
    do_not_merge --> ai_review_ready: Master dispatch fix-task → Coder push → re-review
    awaiting_pm_review --> merge_approved: Master after User Testing + explicit "merge"
    awaiting_pm_review --> awaiting_pm_review: User Testing — edits → fix-task
    merge_approved --> MERGED: CI auto-merge-on-label
    MERGED --> [*]: Master memory append → next task
    do_not_merge --> [*]: review_rounds >= 3 (§4 counter) → escalation to USER
```

---

## 2. Task file → agent mapping

The task files (`.claude/tasks/`) are owned by Master. He creates them during decomposition and passes
the path to the agent in the dispatch prompt.

| Task pattern              | Agent              | Triggered by                                          |
| ------------------------- | ------------------ | ----------------------------------------------------- |
| `task-<slug>.md`          | `stage-planner` (default for ≥3 files / ≥2 layers) or Coder (1–2 files) | Master (decomposition; use `stage-planner` via `jev route --stage` on any multi-file PR/task or swarm directly on `swarm: true` — §2.4) |
| `Mode: swarm-leaf` (leaf spec) | Routed role (`coder` / `autotest` / `devops` / `ui-ux-designer` / generic) | Master (depth 1) or `stage-planner` (depth 2) via `delegate_task(..., isolation: "worktree")` (§2.4) |
| `task-design-<slug>.md`   | UI/UX Designer     | Master (a UI-heavy feature — Mode A direction)        |
| `task-fix-pr-<N>.md`      | `stage-planner` / swarm leaves (≥3 files or >3 independent findings across layers) or Coder (1–2 files) | Master after each review round (§4.2 device 1) or User Testing edits (do NOT dump multi-file rounds into an old monolithic coder via `t3_thread_send`) |
| `task-fix-e2e-<slug>.md`  | AutoTest / `stage-planner` (multi-spec) or Coder | Master on `e2e_failed`                                |
| `task-fix-test-<slug>.md` | AutoTest / `stage-planner` (multi-spec)          | Master on discovering a gap in coverage               |
| `task-infra-<slug>.md`    | DevOps / `stage-planner` (multi-file)            | Master from an incident / infra need                  |
| `task-<X>.blocked.md`     | (agent X)          | Agent X created it, Master reads it                   |
| `task-<X>.progress.md`    | Coder              | The Coder sentinel for large tasks (>4 files)         |

**The role and the project context travel with every dispatch.** `jev route` reads
`.claude/agents/*.md` and prints the `agent` for the task, `swarm` (`true` at T2+ or ≥3 files), and a
`brief` line. A native `Agent` gets the role as `subagent_type`. A `delegate_task` child sees only its
`task` text, and only Claude loads `CLAUDE.md` by itself (Gemini reads only `GEMINI.md`, which this repo
does not have), so every `delegate_task` task starts with `brief` (or `role: stage-planner` followed by
`brief` for a stage planner): it names `AGENTS.md`, `CLAUDE.md`, the role file (when jev picked one) and
the rules they point to. Details: `.claude/rules/common/model-routing.md` §"The agent role and swarm flags".

---

## 2.1. Critical-path trigger zones (cost-of-error gate)

If the task/PR touches any of the zones below — **the full track + a MANDATORY `security-reviewer`**
in parallel with `code-reviewer`. This axis (cost-of-error) runs **first** and beats everything
below: neither light-track nor the autonomy axis weakens it (a decision in these zones cannot be A1 —
see `autonomy-levels.md`).

- auth / sessions / JWT / OAuth
- finance / calculation logic / split math / rates
- RBAC / role visibility / data masking, with all of `apps/api/src/projects/**` and `apps/api/src/contracts/**`
- wallets / transactions / company-account (USDT)
- Drizzle migrations / new tables
- secrets: code that places a credential in an outbound request (header, query, body) or formats one
  for a log
- redaction: code that defines or relaxes a redaction boundary (what a redactor, sanitizer or log
  serializer strips)
- captured third-party content: code or a diff that commits or relocates fetched pages as fixtures

Flow Gate (`scripts/architect/flow-gate.mjs`, `CRITICAL_PATH_GLOBS`) mechanises the zones by path,
plus a content check on the diff patch of each product-code file. A line, added **or removed**,
requires `Security-Review` when it sets or names: a credential header (`Authorization`,
`Proxy-Authorization`, `Cookie`, `Ocp-Apim-Subscription-Key`, `PRIVATE-TOKEN`, any `X-…-Key`,
`X-…-Token` or `X-…-Secret`); a body or JSON key `apiKey` / `api_key`, `secret`, `client_secret` /
`clientSecret`, `password`, `token`, any snake-case `…_token` / `…_secret` / `…_password` key, or the
camel-case `accessToken`, `refreshToken`, `apiToken`, `authToken`, `bearerToken`, `idToken`; the
scheme `Bearer ` (case-insensitive, so prose "bearer token" matches too); a credential query parameter (`key`, `token`,
`secret`, `api_key`, `access_token`, `auth_token`, `app_key`) or a `searchParams.set` of one; or
`withSecrets(` / `requireApiKey(`. A removed redaction or sanitization line also requires it. Not
covered: a bare `key:` body key (too common in UI code), other camel-case keys (`sessionToken`,
`signingSecret`, `userPassword`), the `Basic ` scheme, and a line that only uses a header name held
in an unchanged constant; the path globs back those up. False positives (a type field
`token: string`, an argument list `fn(a, token)`, the word in a comment) only make the gate fail
closed. When GitHub omits the patch of a product-code file
(binary, oversized), the gate **fails closed**: `Security-Review` is required and the row says the
content check could not run. The one exemption is a rename that cannot carry unread content: the
rename source is itself product code, and the head blob sha of the new path equals the base blob
sha of the source (the workflow fetches both). A patchless rename whose blob changed, or whose sha
could not be fetched, fails closed. A rename or copy into product code from a source that is not
product code (a script, a test file, a `.txt`, a `.md`, or no source name) fails closed with or
without a patch: the patch diffs against that source, so lines carried over unchanged are context
the content check never reads. Wherever a zone carries no matching file name,
Master applies the zone by behaviour and dispatches `security-reviewer` itself. A
`Security-Review | n/a` line is a hint, never proof the diff is outside the zones.

**Split by domain.** Plan write work in these zones as one domain per PR, never one PR for all: each
PR then carries one Concurrency design (§2.3) and a review set that can converge (§4.2). A domain is
the `apps/api/src/<module>` folder whose code issues the write (`teams`, `projects`, `users`, ...); a
PR writes in a domain when its diff adds or changes a write issued from that folder, whichever
module's tables it touches. Check: spec-reviewer reports a critical-zone PR that writes in two or more
domains as a `SPEC-` finding. Remedy: Master splits the PR, or records an owner waiver line in the PR
body: `Domain waiver: <owner decision ref>`. The waiver is valid when the ref names an owner decision
(a chat date or a PR / issue comment) that covers this PR; the spec-reviewer accepts only a ref it can
read (a PR or issue comment link). A readable valid waiver ends the check: spec-reviewer writes
`Domain waiver seen: <ref>` in its review body and raises no finding. A chat-date ref is checked by
Master, not by the spec-reviewer: spec-reviewer writes the fixed line
`Domain waiver seen: <ref> (chat date — Master confirms)` in its review body and raises no finding;
Master writes `Domain waiver confirmed: <ref>` in the PR body and a waiver row
(`- waiver: <ref> — confirmed`) in the round's ledger block (§4.2 device 1). The PR is not mergeable
until that confirmation line exists. If Master finds no such owner decision, the waiver is void and
the remedy above applies: Master splits the PR by domain.

This table is the canonical source (moved here 2026-10-05 from the removed `pm.md`).
The "critical-path trigger zones" references from `orchestration-routing.md`, `autonomy-levels.md`,
`model-routing.md` point here.

---

## 2.2. Token economy in dispatch and acceptance

Binding on every dispatch (`rules/common/token-economy.md`, skill `token-economy`, added 2026-10-24):

- **Acceptance:** a report that restates the diff/task in prose where the
  fixed lines would do is a finding.
- **Master's own turns:** tier by `model-routing.md`; no text turn on a non-terminal event; bulk output to a
  scratchpad file; breadth-first surveys are a fan-out (`orchestration-routing.md`), not Master's context.
- **Tooling conflicts:** RTK compacts Bash output — evidence to be read verbatim is run as
  `RTK_DISABLED=1 <cmd>`; `rtk bypass|proxy|err|test|run|summary` (they execute their operand) are refused by `pre:bash:rtk-exec-gate`. The other `pre:bash:*` guards treat `rtk <tool>` as transparent (differential-tested,
  `docs/architecture/rules-rationale/token-economy.md`); a guard that decides differently on `rtk <cmd>` vs
  `<cmd>` is a defect to fix in `lib/cmdscan.py`, never a reason to disable RTK or a guard.

---

## 2.3. Concurrency design (critical-zone check-then-write)

**Trigger:** the task adds or changes a write in a §2.1 zone that reads state and then writes on it
(a role, "is this my user", `archivedAt`, a share).

**The carrier — one pair.** The section `## Concurrency design` in the task file, mirrored under the
same heading in the PR body. Master writes the task-file section **before** Coder starts (a plan's
design is copied into it before dispatch) and copies it into the PR body when the PR opens, before
the first review. Every role reads that pair, nowhere else; when the two differ, the PR-body copy
wins. A fix-round task file for the PR carries the section or points to the original task file's
section.

```
## Concurrency design
- Lock order: <e.g. user rows senior-before-drop → team rows → advisory locks>
- Guaranteed under lock: <invariant> — <rows locked and re-read>
- Accepted best-effort: CD-<N> <invariant> — <why: e.g. needs a concurrent ADMIN write, loses no data> — backlog <ref> [— owner decision <ref>]
- Helper: <the one function that takes the locks in order and re-checks on the locked rows>
```

**Done when** every check-then-write path the task touches is listed under the helper and every
invariant sits in exactly one of the two lists.

**Accepted best-effort entries** are not a free pass. Each carries an id (`CD-<N>`) and a backlog
reference, and meets the stop-rule eligibility (§4.2 device 3) or cites an explicit owner decision. Master writes
them; Coder proposes none. A Coder-added entry, or an entry that meets neither condition, is a
reviewer finding, and so is a race on it.

**Changes.** Coder routes every write path of this class through that one helper. Master alone
edits the section (task file and PR body), and only between review sets: the section is frozen
while a review set runs (§4.2 device 1). Coder that needs a new
path or a new lock, or finds a race it cannot lock, writes it in its report, or in `.blocked.md` when
it blocks the task; Master updates both copies before the next set starts. Each reviewer compares the
PR-body copy with the task-file copy and reports a mismatch as a finding addressed to Master.

**Missing section.** Coder holding a §2.1 check-then-write task without the section writes
`.blocked.md`. A reviewer that finds a §2.1 PR with a check-then-write path and no section reports a
finding addressed to Master: Master writes the section (task file + PR body); it is not a Coder
fix-task.

---

## 2.4. Swarm and Stage-Planner contract (depth 1 & depth 2)

Connects the global `swarm` skill to this repo's `Flow Gate` (§4.1), `zone-of-write`, `cross-agent-blast`,
and `## Concurrency design` (§2.3). Trigger rules live in `orchestration-routing.md` Decision 1.

### Stage planner (`role: stage-planner`, depth 2)

Default dispatch for **any** ≥3-file / multi-layer PR, feature, multi-spec AutoTest batch, multi-file DevOps
batch, multi-file UI batch, multi-file fix round (≥3 files or >3 independent findings across layers), or
epic stage — across `coder`, `autotest`, `devops`, `ui-ux-designer`, and `architect` zones (skip
`stage-planner` when a task has only 1–2 obvious leaves). Concurrency ceiling across the whole tree:
**≤3 parallel stages and ≤6 active leaf workers total**, staggered **≤3–4 simultaneous starts per wave**
(`light-track.md`). Dispatched by Master via
**`delegate_task(..., role: "implementation", isolation: "worktree")`** after routing with
`node ~/.claude/hooks/jev.mjs route "<stage spec>" --files <owned files> --stage`. Never dispatched via
Claude's native `Agent` tool (native sub-agents cannot spawn leaf workers). For a multi-file fix round on
an existing PR branch, dispatch a fresh `role: stage-planner` (or depth-1 swarm leaves) on that branch
instead of piling findings onto an old monolithic `coder` via `t3_thread_send`.

1. **Dispatch format:** line 1 is `role: stage-planner`, line 2 is `brief`, followed by the stage spec
   (or task-file path), fixed cross-stage contracts, `## Concurrency design` (when §2.1 applies), and
   its worker budget (`floor(6 / parallel_stages)`; global cap ≤3 stages, ≤6 active leaves).
2. **Scope, zone, and decisions:** owns one stage (typically one PR; on §2.1 critical paths, strictly one
   domain per PR). Keep every leaf of a stage within one `zone-of-write` envelope (typically Coder's zone:
   `apps/**`, `packages/**`, `apps/e2e/**`, which also covers `autotest` spec leaves); cross-zone work
   (e.g. `.github/workflows/**` DevOps or `.claude/**` Architect) stays in its own stage/PR unless Master
   explicitly records a cross-zone scope in the stage task file. Internal design decisions belong to the
   stage planner (recorded as A1 lines in `## Assumptions`, `autonomy-levels.md`). Cross-stage contracts
   and `## Concurrency design` are fixed: if a change is required, stop and report to Master instead of
   changing them locally.
3. **Cut and route leaves (per-leaf critical boundary — project-level override of global `swarm` skill's
   whole-goal T3 leaf lock, owner rule 2026-12-12):** write one short design note and disjoint leaf specs
   (goal, owned files, exact signatures/shapes/error behavior, leaf acceptance command, what not to touch).
   - **Critical-logic leaves stay on Claude (never free/non-Claude or `haiku`):** any leaf whose owned
     files or behavior implements, enforces, or asserts a §2.1 critical-path property (auth, RBAC guards,
     UI role-gating/masking, 403/RBAC tests, money/ledger/split math and its tests/mutants,
     locks/transactions, Drizzle migrations, secrets, `.claude/hooks/**`, `.github/workflows/**`). Name
     those properties explicitly in the leaf spec — never disguise them to evade `jev`'s floor.
   - **Strictly non-critical leaves** (Lingui `uk`/`en` catalogs, purely cosmetic UI without role-gating
     or business logic, non-critical wiring/renames/selector updates, in-zone docs) keep their spec
     focused on their own contract (zero secrets, PII, candidate/user data, or seed financial records so
     `jev.mjs sendcheck` passes; `:free`/`-free` routes only). Route every leaf with plain
     `node ~/.claude/hooks/jev.mjs route "<leaf spec>" --files <owned files>` (never `--stage`) and
     dispatch **strictly what `jev route` prints** (never hand-downgrade; obey `model-routing.md` `haiku`
     FORBIDDEN list).
4. **Dispatch leaf workers:** call `orchestrator_capabilities` once, then dispatch leaves via
   `delegate_task(..., isolation: "worktree")` within the worker budget (staggering simultaneous starts to
   ≤ 3–4 per wave per `light-track.md`; independent leaves in parallel, dependent leaves in order). Every
   leaf task includes `brief`, **`Mode: swarm-leaf`**, the leaf spec, and: *"Start no agents; do not push
   or open a PR; commit locally on your leaf branch and report `Leaf commit: <sha> (branch: <branch>)`."*
5. **Integrate without cross-agent blast and keep stage work durable:** integrate each completed leaf into
   the stage worktree **by commit SHA** (`git merge --no-ff <sha>` or `git cherry-pick <sha>`) — never
   mutate or run `git worktree remove` on a leaf worktree (`pre:bash:cross-agent-blast` refuses both; T3
   manages child worktrees). Run the leaf acceptance command in the stage worktree after integration.
   Failure: revert or reset the failed pick, retry once with the exact error, then escalate one rung
   (`model-routing.md`). **Durability (`stream-watchdog.md`):** push a milestone every 1–2 integrated leaves
   and before long test/E2E runs (`DATABASE_URL= git push`); note that `pre:bash:coder-push-gate` passes
   merge commits (`>1` parent) and `wip:` commits, whereas a cherry-picked leaf commit has 1 parent and no
   `ac_verified:` line — amend or add a `wip(<stage>): integrated <leaf>` commit before pushing intermediate
   milestones.
6. **Stage verification & handoff:** once all leaves pass, run full stage checks
   (`pnpm typecheck && pnpm lint && pnpm test`, plus local scratch-DB E2E and Playwright vision check if
   the stage touches `apps/web/**` or `apps/e2e/**`). Make the final commit with `ac_verified:` (so
   `pre:bash:coder-push-gate` and Flow Gate `AC` pass), push (`DATABASE_URL= git push`), and open/update
   the stage PR with the `## Flow` block (`Task:`, `Plan:`, `## Assumptions` for A1 decisions, and
   `## Concurrency design` if §2.1) and label `ai-review-ready` — unless Master's brief says "local commit
   only, Master pushes/merges", in which case report `Stage commit: <sha> (branch: <branch>)`. Never write
   `Skip-<Step>:` lines for review/QA/design steps in the PR body: Master owns the review set and any skips.
7. **Forbidden for a stage planner:** never spawn another `stage-planner` (max depth = 2), never run
   `second-opinion` / `council`, never dispatch project reviewers, never write `Skip-*` lines for review
   steps, and never merge PRs or set `merge-approved`.
8. **Final report:** `Worktree: <path> (verified)`, routing line per leaf, each leaf's acceptance
   result, outside-file changes workers reported, open questions, `Pushed: <branch> @ <sha>` (or
   `Stage commit: <sha>`).

### Swarm leaf worker (`Mode: swarm-leaf`)

Dispatched by Master (depth 1) or a stage planner (depth 2) via `delegate_task(..., isolation: "worktree")`.
Overrides the monolithic PR/push sections of `coder.md` / `autotest.md` / `devops.md` / `ui-ux-designer.md` / `manual-qa.md` / `architect.md`:

- **Do:** verify worktree (`git rev-parse --show-toplevel`), respect `zone-of-write` and owned files
  (licensed breakage: if an edit outside the leaf's owned-file list is truly required **within your
  `zone-of-write`**, make the smallest one, add a one-line comment explaining why, stage it explicitly,
  and report it; any change outside your `zone-of-write` still stops and writes `.blocked.md`), follow
  reuse-first / blast-radius / TDD / `mcp__eslint__lint-files` and `live-db-access.md` (`DATABASE_URL=...crm_qa`
  inline, `scripts/devops/dev-ttl.sh`, free scratch ports for any DB/server leaf), run the leaf acceptance
  command, and make one clean local commit on the leaf branch (`git add <owned files and any reported
  in-zone outside-file edit>` — explicit paths, never `git add .`).
- **Skip:** `wip-push` / `git push` to `origin`, creating or editing a PR, adding labels, running full-repo
  E2E (unless the leaf acceptance command explicitly runs E2E), running `second-opinion` / `council`, and
  spawning any sub-agents (including ECC sub-agents).
- **Report:** `Worktree: <path> (verified)`, `Leaf commit: <sha> (branch: <branch>)`,
  `Pushed: nothing — swarm leaf (planner integrates)`, acceptance command + exact pass output,
  outside-file changes (or `none`).

### Review & Flow Gate ownership

The review unit is the integrated PR (whole swarm tree or integrated stage PR), **never** an individual
leaf. Master runs the complete project review set (§3–§4, including mandatory `security-reviewer` on §2.1
PRs and mandatory `copy-reviewer` whenever Lingui `uk`/`en` catalogs change per §4.1) and one
`second-opinion` per integrated PR. For a multi-file fix round executed by a `stage-planner` or depth-1
swarm, the stage planner (or Master in depth-1 swarm) owns the current `### Round <R>` block (§4.2 device
1), pushes the integrated fix commit(s) to the PR branch, and Master closes each finding row with
`@ <sha>` of the pushed PR-branch commit (and remains sole owner of the §4.2 stop rule and ledger).

---

## 3. AutoTest dispatch decision

After the Coder created/updated a PR — Master checks the diff for E2E coverage **BEFORE**
dispatching AutoTest:

```bash
# How many spec.ts files are in the PR diff
gh api repos/yaremenko-maksym/CheekyCheeseIT_CRM/pulls/<N>/files \
  --jq '[.[] | select(.filename | test("apps/e2e/tests/.*\\.spec\\.ts$"))] | length'
```

| State                                                                  | Action                                          |
| ---------------------------------------------------------------------- | ----------------------------------------------- |
| The Coder did NOT add specs AND the PR touches `apps/web/**` or `apps/api/**` | **MUST dispatch AutoTest**                |
| The Coder added specs, but the test names do NOT cover the AC from the task file | **MUST dispatch AutoTest** in the "supplement" mode |
| The Coder added specs, the test names cover the AC                     | **Skip AutoTest** (reason: coder-added-e2e)     |
| The PR touches only docs/business/\*\* or CI                           | **Skip AutoTest** (reason: no-product-code)     |

**A skip is recorded as a decision** — in the PR body / task file note the skip reason (as an A1 decision
per `autonomy-levels.md`). A silent skip is forbidden.

---

## 3.1. Manual QA dispatch decision

Manual QA — an interactive sub-agent, walks a feature on the LIVE stack via Playwright MCP.
Complements AutoTest (that one writes `.spec.ts` with mocked data), Manual QA catches what mocked
E2E misses: visual defects, broken/empty states, Cyrillic in PDF/CSV, real RBAC
behavior, console errors.

**When to dispatch:**

| State                                                                                    | Action                                                            |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| The PR touches `apps/web/**` AND adds a new visual feature / screen / flow               | **MUST dispatch Manual QA** before merge                          |
| The PR contains a download / export (PDF / CSV / file) to check Cyrillic / layout        | **MUST dispatch Manual QA**                                       |
| The PR touches RBAC-gated routes or changes role visibility                              | **MUST dispatch Manual QA**                                       |
| The PR is only backend / refactor / `apps/api/**` without a UI surface                   | **Skip Manual QA** (reason: no-ui-surface)                        |
| The PR is only docs / CI / `.github/**` / migrations without UI                          | **Skip Manual QA** (reason: no-ui-surface)                        |
| AutoTest added a `.spec.ts` covering the golden path, BUT the feature is visually new / complex | **MUST additionally dispatch Manual QA** (mocked E2E ≠ visual UT) |

**Parallelism:** Manual QA is dispatched **in parallel** with code-reviewer (`run_in_background=True`).
The Reviewer does static analysis of the code; Manual QA — a dynamic visual / functional pass.

**Finale:** Manual QA writes a report to Master (a severity table + screenshots). Cosmetic UI bugs
Manual QA fixes itself in `apps/web/**` and pushes. Backend / functional bugs → Master decides:
`task-fix-pr-<N>.md` for Coder.

See `manual-qa.md` for the full workflow + zone-of-write.

---

## 3.2. UI/UX Designer dispatch decision

The Designer works in modes A/B/C/D/E (see `ui-ux-designer.md`). When to dispatch:

### Mode A — Design Direction (pre-feature)

| Trigger                                                                                    | Action                                        |
| ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| The task describes a new screen / flow / dashboard / a UI-heavy feature (not a table CRUD) | **MUST dispatch Designer Mode A** BEFORE Coder |
| Backend-only / API-only / migration / CI                                                   | **Skip Designer Mode A** (reason: no-ui)      |
| A minor UI tweak (text / color / inline edit without a new layout)                         | **Skip Designer Mode A** (reason: minor-tweak)|

The Designer Mode A / E output → `docs/design/<slug>.md` spec → Master passes the link into the Coder's task file.

### Mode B / C — Visual Audit + fidelity + AI-slop check (post-impl, in parallel with code-reviewer)

| Trigger                                                                                  | Action                                              |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| The PR touches `apps/web/**` (a new screen / new components / styling changes)           | **MUST dispatch Designer Mode B** (includes Mode C) |
| The PR is only `apps/web/app/components/ui/<existing>.tsx` with minor classNames / a token rename | **Optional** — Master decides by the PR description |
| The PR is only backend / refactor / migrations / CI                                      | **Skip Designer**                                   |

The Designer Mode B verdict (`Design Review:` + `Fidelity:`):

- `PASS` → counts toward the complete review set; the label follows the §4 label and User Testing gate.
- `POLISH-REQUESTED` / `ISSUES` → by strictness = BLOCK before merge (a fix-task).
- `BLOCK` → the `do-not-merge` label, `task-fix-pr-<N>.md` for Coder.

### Mode D — Polish pass

Trigger: code-reviewer / Manual QA / Designer Mode B flagged a LOW-severity cosmetic issue →
Designer Mode D Edits the cosmetic itself in `apps/web/**` + re-verify with a screenshot + push.

**Aggregate verdict logic:** Master combines the verdicts (code-reviewer + security-reviewer
if triggered + spec-reviewer + Manual QA + Designer Mode B + copy-reviewer on text) →
if ALL PASS → `awaiting-pm-review` (§4 label and User Testing gate). Any BLOCK → `do-not-merge`.

See `ui-ux-designer.md` for the full workflow + zone-of-write.

---

## 3.3. Flaky E2E SLA

The zero-flaky policy: any flake is fixed immediately, not masked and not "waited out"
via a re-run.

**Signs of a flake:**

- CI shows tests with the `flaky` status (passed with a retry) — a flaky-report in the summary;
- the E2E job passed only after a manual re-run;
- an agent/USER observed instability locally.

**SLA — the same day (before the next `merge-approved`):**

1. Master records `flaky_detected` (spec / test / run_url) in the task file / notes.
2. Master dispatches `autotest` in the **Fix-Flaky Mode** (prompt: `<spec>:<test>` + links to the runs).
3. Until the dispatch the flake is NOT "forgiven": a re-run to unblock the merge is allowed, but ONLY
   together with the record + dispatch — otherwise it is masking.

**Definition of fixed:** a root cause found (NOT raising the timeouts, NOT retry-masking),
the test 10/10 green locally in isolation + the full shard 1×. A known class of causes: a dev/prod
build difference — CI runs the production build, where dev-only elements are tree-shaken (see
`memory/autotest/lessons.md`).

---

## 3.4. spec-reviewer dispatch decision

The second review axis: conformance of the diff to the **task**. Complements `code-reviewer` (code
correctness) and `security-reviewer` (security). Neither of them answers the question "was
what was asked done, and only that" — before the axis existed, the only carrier of this fact was
the trailer `ac_verified:`, which the coder writes about himself.

| State                                                                                | Action                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| The PR has an original task (`task-<slug>.md` or an issue via `Closes #N`)           | **MUST dispatch spec-reviewer**                                    |
| A fix-PR for review findings (`task-fix-pr-<N>.md`)                                  | **MUST dispatch** — the task is the fix-task with the identifiers  |
| There is no task in any form (an ad-hoc edit, a hotfix per verbal instruction)       | **Skip** (reason: no-source-spec)                                  |
| A docs-only diff without AC                                                           | **Skip** (reason: docs-only)                                       |

**Parallelism:** dispatched in the same message as `code-reviewer` (+ `security-reviewer`
on the critical-path, + `manual-qa` / `ui-ux-designer` on UI), all with `run_in_background=True`.

**Verdict:** `Spec Review: PASS | ISSUES | BLOCK`, findings with the `SPEC-` prefix, the control
line `Findings: … (N)`. `ISSUES` by strictness is equated to BLOCK before merge.

See `spec-reviewer.md` for the full workflow.

---

## 4. Reviewer verdict semantics

| Event API         | Body first line                 | Semantics                             | Master action                                                           |
| ----------------- | ------------------------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| `APPROVE`         | (any)                           | OK, the PR can be merged              | counts toward the complete review set; label `awaiting-pm-review`, then User Testing, per the label and User Testing gate below; plus a fix-task for any `[CONC]` finding that fails the stop-rule check (§4.2 device 3) |
| `COMMENT`         | `Verdict: BLOCK`                | Critical issues, merge forbidden      | a blocking verdict (`review_rounds` below), label `-awaiting-pm-review, +do-not-merge`, a fix-task; plus a fix-task for any `[CONC]` finding that fails the stop-rule check (§4.2 device 3) |
| `COMMENT`         | `Verdict: APPROVE` / `Spec Review: PASS` | OK from an AI reviewer (AI reviewers post `COMMENT`, never `APPROVE`) | as the `APPROVE` row: counts toward the complete review set; label `awaiting-pm-review`, then User Testing, per the label and User Testing gate below; plus a fix-task for any `[CONC]` finding that fails the stop-rule check (§4.2 device 3) |
| `COMMENT`         | (other)                         | An informational comment              | Optional read, no state change                                          |
| `REQUEST_CHANGES` | (any)                           | From an external reviewer (not AI)    | a fix-task (no AI reviewer uses it, so it never moves `review_rounds`)  |
| `COMMENT`         | `Spec Review: BLOCK` / `ISSUES` | The diff diverged from the task       | a blocking verdict (`review_rounds` below), label `-awaiting-pm-review, +do-not-merge`, a fix-task with `SPEC-` findings |
| `COMMENT`         | `Spec Review: N/A`              | The task was not found — a question to the task-setting | Master decides: create a task or record a skip        |

**Label and User Testing gate.** Master sets `awaiting-pm-review` and starts User Testing once the
complete review set of the head (§4.2 device 1) is in, with no blocking verdict and no open fix-task
(device 1 defines "open"). Each approving verdict only counts toward that set: one early
`Verdict: APPROVE` / `Spec Review: PASS` changes nothing on its own, and the security HIGH/MED early
start (device 1) only starts the fix round. In the same step Master removes `ai-review-ready` and,
if present, `do-not-merge`. Every approving row above, the §1 label table, the §1.1
diagram and §3.2 follow this gate.

**Order on an approving verdict with a stop-rule-failing `[CONC]` finding.** The fix-task comes
first; the review set then re-runs on the new head, and the gate above applies to that head.

**`review_rounds` — the one breaker counter.** It counts the distinct heads of the PR that received at
least one blocking verdict: code-reviewer `Verdict: BLOCK`, security-reviewer `Verdict: BLOCK`, or
spec-reviewer `Spec Review: ISSUES` / `BLOCK`. It moves once per head, never once per reviewer. The
§1.1 diagram, §4.2 device 4, §6 and `model-routing.md` use this counter and no other. A spec review
gives one of three verdicts, `PASS | ISSUES | BLOCK` (`spec-reviewer.md`, `flow-gate.mjs`), or `N/A`
when no task was found; Master's spec dispatch briefs name exactly these words, and a review with any
other word is returned to the reviewer.

**Brief and acceptance duties on every review** (reviewer side: skill `code-review-discipline` §8–§9):

- **Head sha.** Master returns a review whose `Reviewed: <PR>@<sha>` line is missing or names a sha
  other than the PR head at acceptance (a copy review's `Commit:` line plays that role). A review of
  another head is a review of other code.
- **Security measurement.** A security-reviewer brief for a §2.1 zone PR names the expected
  measurement (a request that must get 403, a mutation the tests must kill, a corpus to replay). A
  security report with only read evidence is a **partial pass**: Master returns it, unless it states
  why running was impossible, and that sentence is itself a finding.

**Terminology.** A **review round** is one dispatch of the review set on one head (the fix task for a
round is written per such a round, §4.2 device 1). **`review_rounds`** is the breaker counter: the
number of distinct heads that received at least one blocking verdict. Each term is used only in its
own meaning — a review round is a dispatch, the counter is a number of heads.

**Why AI agents do not use `REQUEST_CHANGES` / `APPROVE`:** the GitHub API forbids both,
when author == reviewer (one owner account `yaremenko-maksym`) — `APPROVE` returns 422
`"Can not approve your own pull request"`. `COMMENT` + `Verdict:` on the first line
of the body is used, Master parses the first line. Verified on PR #536 (2026-08-17).

**Before merge, all H/M/L findings are resolved.** "Resolved" = fixed, answered with a reason
(`review-findings-transfer.md` §3), or `Accepted (stop rule)` + a backlog item (§4.2 device 3).

### 4.1. Flow Gate — the flow as a required check

Until 2026-10-21 the flow (task → plan → tests → review → security / spec / copy review → QA /
design → AC) lived only in this file and in Master's pipeline. A collaborator working from another
harness merged five critical-path PRs with zero reviews. The owner then decided that **the flow is
the default for everyone** (owner, collaborator, any harness), and skipping a step must be
deliberate. The `Flow Gate` check (`.github/workflows/flow-gate.yml`; logic and step table
`STEPS` in `scripts/architect/flow-gate.mjs`) enforces that on every PR into `main`.

**Exemption:** a docs-only diff passes outright: every changed path, rename sources included, ends
in `.md`. Non-markdown files under `.claude/` (hooks, settings, scripts) are process config and go
through the steps.

**Each step** is either satisfied by evidence, or skipped by a PR-body line
`Skip-<Step>: <reason>`. The key is case-insensitive and may be a list item. The reason must be at
least 10 characters, and it is echoed into the job summary. A skip inside an HTML comment does not
count.

| Step              | Required when                                                                                           | Evidence                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `Task`            | always                                                                                                  | PR-body line `Task: <path or issue link>` (declared, not verified)                       |
| `Plan`            | always                                                                                                  | PR-body line `Plan: <where>`                                                             |
| `Tests`           | non-test code (`.ts/.tsx/.js/.jsx/.mjs/.cjs`) changes under `apps/` or `packages/` | the diff also changes a test file (`*.spec\|test.*`, `__tests__/`, `__test-helpers__/`, `apps/e2e/**`) |
| `Review`          | always                                                                                                  | review: `Verdict: APPROVE` is the latest counting `Verdict:`. In a review with a line that starts as the security marker (any case or markup; status-word prose such as `Security review - not needed` excepted), `Verdict: APPROVE` does not count and `Verdict: BLOCK` does: only a later code-reviewer `Verdict: APPROVE` lifts it                      |
| `Security-Review` | a critical path (§2.1 zones, plus `.github/workflows/**`, `.claude/hooks/**`, `.claude/settings*.json`); or the latest `Security Review:` on any diff is negative | review: `Security Review: APPROVE` is the latest (security-reviewer)                     |
| `Spec-Review`     | a `Task:` line is declared                                                                              | review: `Spec Review: PASS` is the latest (`ISSUES` / `BLOCK` are negative)              |
| `Copy-Review`     | `packages/shared/src/i18n/locales/**` or `apps/landing/app/i18n/dictionaries/**` changes                | review **or PR comment**: `Copy Review: PASS` is the latest                                                |
| `QA`              | non-test UI code changes under `apps/web/` or `apps/landing/`                                           | review **or PR comment**: `QA Verdict: PASS` is the latest (`FAIL` is negative)          |
| `Design-Review`   | same as `QA`                                                                                            | review **or PR comment**: `Design Review: PASS` is the latest (`POLISH-REQUESTED` / `BLOCK` negative) |
| `AC`              | always                                                                                                  | the last non-`wip`, non-merge commit has a line starting `ac_verified:`                  |

**Verdict semantics, the same for every step:**

- A verdict is a line of its own. Markdown decoration is tolerated. The first marker of a kind in a
  body is that body's verdict; a verdict quoted in the middle of a sentence does not count.
- For each kind, the **latest** counting verdict decides.
- A step whose latest verdict is negative reads `REJECTED`; one with no verdict of its kind reads
  `MISSING`. Both fail the step; the remedy differs (address the findings vs run the reviewer).
- **A verdict is pinned to the commit it was given on.** A positive verdict on a commit that is not
  the head reads `STALE`, which fails the step and reads differently from `MISSING`: the remedy is a
  fresh pass on the new code, not a first pass. A **review** carries its commit in `commit_id`,
  which GitHub records. A **PR comment** does not, so a comment-borne verdict must name it in a
  second line `Commit: <sha>` (7-40 hex, abbreviations resolved against the PR's commits) — a
  comment without that line is `STALE`, and the check says so rather than guessing from timestamps.
  No commit date is consulted anywhere: a committer date is set by whoever makes the commit.
- **Two kinds of follow-up commit keep a verdict standing**, so that currency costs no review
  round: one that touches only **inert** paths, and a merge from the base branch that leaves every
  file the PR owns byte-identical. "Owns" is the union of the PR's changed-file set now and at the
  reviewed commit, so a file reverted after the verdict still counts. Resolving a conflict in a file
  the PR changed is therefore **not** exempt.
- **Inert is an allowlist, not "it ends in `.md`"** (`isInertDoc`): dated records under
  `docs/architecture/` (`<YYYY-MM-DD>-*.md`), `docs/business/**`, and the root `README.md`.
  Everything else markdown takes a fresh pass — `CLAUDE.md`, `CONTEXT.md` and `AGENTS.md`, all of
  `.claude/**`, `docs/runbooks/**`, `docs/architecture/rules-rationale/**`, the vendored
  `agents/**` / `skills/**` / `docs/superpowers/**`, and `.github/pull_request_template.md` — because
  in this repository an agent reads those as behaviour. The direction is chosen for the asymmetry of
  being wrong: a missing allowlist entry costs one review round and the author says so, while a
  missing denylist entry silently exempts behaviour from review. The pre-existing **whole-PR**
  docs-only exemption still goes by extension alone, and that is deliberate — there the required
  reviewers are looking at the diff itself.
- Anything the check cannot measure is `STALE`, never fresh: a review with no `commit_id`, a
  reviewed commit no longer in the PR (force-push or rebase), a head missing from the listed
  commits, and a drift measurement that failed or was too large to list.
- A dismissed positive verdict does not count. A negative one counts even if dismissed. Pending
  reviews are ignored.
- Verdicts count only from `OWNER` / `MEMBER` / `COLLABORATOR` associations, positive and negative
  alike. The repo is public, so any GitHub user can comment. The PR author is not excluded: the
  owner's agents post as the owner.
- A recorded skip passes even after a BLOCK.

**Fail-closed completeness.** If the listed files or commits differ from the PR's own
`changed_files` / `commits`, the check fails. It also fails at or above the API caps (3000 files,
250 commits). The message is _"could not read the whole PR"_, and no skip line covers it.

**What it is, and is not.** It enforces an intentional, recorded choice: a skipped step becomes a
visible, attributable line instead of silence. It is **not** a defence against a malicious
write-role user. Anyone with write access can post `Verdict: APPROVE` or write a skip line, and
self-review counts.

**Known limitations (accepted with the lite model):**

1. **A comment-borne verdict is only as good as its own `Commit:` line.** The line is the
   reviewer's attributable statement, at the same trust level as the verdict itself — which the
   threat model above already accepts — and unlike a date it cannot be set as a side-effect of
   committing. An agent that would rather not carry a sha can post a **COMMENT review** instead of
   a comment: a review records `commit_id` itself and needs no line.
2. **Re-run on every PR event, reviews included.** Push, body edit, label change, reopen and
   ready-for-review start the gate directly (`pull_request_target`). A review, a review comment or a
   PR comment cannot: `pull_request_review` runs the PR's own workflow copy. So
   `flow-gate-relay.yml` (no token, evaluates nothing) signals, and `flow-gate-recheck.yml`
   (default-branch copy, `workflow_run` + `issue_comment`, `actions: write` only) re-runs the latest
   Flow Gate run of the PR head (`scripts/architect/flow-gate-recheck.mjs`). The re-run is a new
   attempt on the head's own check suite and reads the PR state live. Only comments, reviews and
   review comments by OWNER / MEMBER / COLLABORATOR trigger it; other such activity does not. Limits: an event made by `GITHUB_TOKEN` (a bot label,
   comment or push) starts no workflow at all, so it re-checks nothing; a run older than 30 days
   or already re-run 50 times cannot be re-run; a failed recheck shows on main's commit, not on the PR. Fallback: if the check
   has not re-run a few minutes after the last event, edit the PR body or toggle a label.
3. **Stale red run vs auto-merge.** `auto-merge-on-label.yml` fails fast on a failing required
   check. If `merge-approved` is applied while the previous Flow Gate run is red, auto-merge can
   read that run before the label-triggered run has started. It then posts its "did not complete"
   comment. Re-applying the label fixes it. `auto-merge-on-label.yml` is deliberately unchanged.
4. **`COLLABORATOR` is not "has write".** GitHub reports `COLLABORATOR` for an invited
   collaborator at any permission level, read and triage included, so a read-only collaborator's
   verdict counts too. Checking the actual permission would cost an API call per author; the lite
   model accepts it, since every such verdict is still attributed by name in the summary.

**Light-track PRs** skip the steps they do not run with the reason `light-track: <why>`
(`light-track.md`). The PR template (`.github/pull_request_template.md`) carries a `## Flow` block,
and root `AGENTS.md` tells other harnesses the same.

**Owner follow-up, after merge.** The context must exist first. Add it to the required checks,
bound to the GitHub Actions app so that a hand-posted commit status cannot satisfy it. The PATCH
replaces the whole list, so it restates the four existing checks:

```bash
gh api -X PATCH repos/yaremenko-maksym/CheekyCheeseIT_CRM/branches/main/protection/required_status_checks \
  --input - <<'EOF'
{"strict": false, "checks": [
  {"context": "Typecheck · Lint · Unit Tests", "app_id": 15368},
  {"context": "E2E Tests", "app_id": 15368},
  {"context": "Integration Tests (Postgres)", "app_id": 15368},
  {"context": "Mutation Gate", "app_id": 15368},
  {"context": "Flow Gate", "app_id": 15368}
]}
EOF
```

Verify: `gh api repos/yaremenko-maksym/CheekyCheeseIT_CRM/branches/main/protection --jq '.required_status_checks.contexts'`
lists `Flow Gate`.

**Changing the required checks (task-audit-hardening §M2).** The merge automation
(`auto-merge-on-label.yml`, `owner-verdict-merge.yml`) reads the required check names from
`.github/required-checks.json` on `main`. While the branch protection API answers, its
`required_status_checks` list must equal that file as a set; any difference stops every automatic merge
until the two are equal again. The two cannot change in one step, so one side always changes first:

1. The new check's job exists on `main` in a workflow that runs on pull requests
   (`check-required-checks-file.py` refuses a name no such job carries).
2. Merge the PR that changes `.github/required-checks.json`. It is judged by the list already on `main`,
   which still equals branch protection, so it can merge automatically (it is in the Owner Verdict
   `pipeline` zone, so it needs the owner's verdict).
3. Right after that merge, the owner runs the `required_status_checks` PATCH above with the same set.
   Between steps 2 and 3 every automatic merge stops with the list difference named in its run log;
   re-apply `merge-approved` (or wait for the next Owner Verdict Merge trigger) after step 3.

The reverse order (PATCH first) also works, but then the PR that changes the file is itself judged by a
mismatched list and must be merged by the owner by hand. Either way, whichever side changes first, a
merge in that window needs the owner. When branch protection is not available on the plan, the file
alone decides and step 3 does not exist.

### 4.2. Fix-round convergence

**Goal:** each review round leaves fewer open findings than the one before. The four devices below
enforce it; the goal itself is not counted.

**Severity means impact.** For a `[CONC]` finding, the `<SEV>` letter of its identifier follows the
reviewer's `impact`: `none` → L; `data` / `rbac` / `money` → H. When unsure, rate impact up. An
`impact=none` finding whose effect still rates above L (e.g. a user-visible 500) carries that higher
severity. A reviewer posts every `[CONC]` finding whatever its confidence (the Pre-Report Gate in
`code-reviewer.md` / `security-reviewer.md` does not apply) and records that confidence in the tag as
`conf=`. A stop-rule-eligible `[CONC]` finding (severity L, `writer=ADMIN`, `impact=none`; device 3)
never counts toward `Verdict: BLOCK` and never moves `review_rounds`, whatever its `conf=`: a review
whose only blocking candidates are eligible `[CONC]` findings is `Verdict: APPROVE`, and the
`### Accepted (stop rule)` PR-body line is the record. Confidence decides one thing only, for a `[CONC]` finding that
fails the stop-rule check: it counts toward `Verdict: BLOCK` only at `conf=HIGH`. Severity and confidence are separate fields: wherever a rule names a security-reviewer
HIGH / MED finding, HIGH / MED is its **severity** (`SR-H-` / `SR-M-`), never its `conf=`. Tag
format: `review-findings-transfer.md` §1.

1. **One fix round per complete review set.** The set for a head is every review the PR actually
   requires: code; security (its §4.1 Security-Review trigger, workflows / hooks / settings included,
   not only §2.1); spec; copy (its §4.1 trigger); manual-qa / ui-ux-designer when dispatched; Master's
   second opinion. A review skipped through a light-track or Flow Gate `Skip-<Step>:` line is out of
   the set. A reviewer that dies or is rate-limited is re-dispatched (same role, model per routing),
   never waited on. Only a posted security-reviewer finding of severity HIGH / MED (a `[CONC]` one included, whatever its
   `conf=`) starts the round before the set is complete; an early-started round is still a review round on that
   head, and if it carries a blocking verdict it counts in `review_rounds`. Master then cancels the
   pending reviews, and they re-run on the new head.
   **The set ledger.** Master writes `task-fix-pr-<N>.md` for every review round, including a round
   whose findings are all Master-addressed (a missing or mismatched §2.3 section, a PR-body item). One
   file per PR: its header `Review round: <R>` is updated in place each round, and one
   `### Round <R> — head <sha>` block is appended per round under `## Review set ledger`, earlier
   blocks kept. Coder-addressed findings become numbered items (from 1 inside the block) under that
   round's block; the round executor (`Coder` on a 1–2 file fix, or `stage-planner` / depth-1 swarm on a
   ≥3-file / cross-layer fix round per §2.4) works only the current round's block and pushes the integrated
   fix commit(s) to the PR branch (individual leaves never push or edit the ledger). Master-addressed
   findings are no executor item and stay only as ledger rows, with their resolution. A round with no
   executor items has no implementation dispatch; its block then holds ledger rows only:

   ```
   ## Review set ledger
   ### Round <R> — head <sha>
   - review: code — <GitHub review id> — design checked
   - review: security — <GitHub review id> — design checked
   - review: spec — <GitHub review id>
   - review: copy — <GitHub review id>
   - review: second opinion — <jev verdict line>
   - review: manual-qa — <report path>
   - review: design — <report path>
   - finding: CR-M-1 — class: lock-order — fix item 2 @ <sha>
   - finding: SR-L-2 [CONC writer=ADMIN impact=none conf=HIGH] — class: archived-at-recheck — Accepted (stop rule), backlog <ref>
   - finding: SPEC-3 — class: design-missing — Master: section written
   - Owner decision: <date> <scope>
   - waiver: <ref> — confirmed
   ```

   A review row names its artifact: the GitHub review id (code / security / spec / copy), the
   `jev verdict` line (second opinion), or the report path (manual-qa / ui-ux-designer). On a PR with a
   Concurrency design, the code and security rows name the review whose body carries the device 2
   scope line, and say `design checked`. A finding row carries a stable class id (a short kebab-case
   name of the invariant or row family, e.g. `class: lock-order`), reused unchanged in later rounds for
   the same class. The ledger row copies a `[CONC ...]` tag verbatim from the originating reviewer's
   review; on any mismatch the review body wins (device 3). A second-opinion finding has no
   reviewer tag: Master writes its tag (device 3). **Done when** every review row names its
   artifact and every finding row names its class and its resolution. A Coder item's resolution is the
   commit that fixed it: Master appends `@ <sha>` to the row on accepting the push
   (`fix item 2 @ <sha>`); a bare `fix item <n>` is a route, not yet a resolution.
   **Open fix-task.** The fix-task of a round is open while its `### Round <R>` block falls short of
   that Done when: a Coder item with no `@ <sha>`, or a Master-addressed row with no resolution. A
   `task-fix-pr-<N>.md` that exists with every row of the current block resolved is not open. The
   `## QA / User Testing fixes` section below never makes it open.

   **QA / User Testing fixes.** A manual-qa or ui-ux-designer pass dispatched as part of the review
   set (§3.1, §3.2) is a review: its `QA-` / design findings are ledger finding rows like any other.
   Only fix items from User Testing (§1.1, §2), or from a QA pass run outside the set after it is
   complete, go in their own section `## QA / User Testing fixes`, outside `## Review set ledger`;
   they never move `review_rounds`. They are numbered from 1 inside that section, and each closes by
   naming its resolution (`@ <sha>` of the fixing commit, or a reason). The Coder works that section
   only when Master's dispatch names it.

2. **Whole-PR review against the design.** On a PR with a Concurrency design (§2.3 pair), code- and
   security-reviewer review the whole PR against it on every round, not only the round's delta, and
   write `Scope: whole PR vs Concurrency design @ <sha>` in the review body (any line but the first).
   A race on an accepted best-effort entry is "accepted by design", not a finding, only when the entry
   is valid under §2.3 and the race itself is eligible under the stop rule (device 3). A finding of
   severity M or H (a security-reviewer one included), data loss, RBAC bypass or money is never
   accepted by design. A §2.1 PR with a check-then-write path and no section
   is a finding addressed to Master (§2.3).
3. **Stop rule** (standing owner decision 2026-12-01, recorded in PR #1562). **Eligibility is one tag
   check:** severity L (the identifier's `<SEV>`) **and** the originating reviewer's tag reads
   `[CONC writer=ADMIN impact=none conf=<level>]`. ADMIN means the ADMIN role only, never SENIOR,
   MANAGER or another privileged role. A finding of severity M or H is never eligible: a
   security-reviewer HIGH / MED finding, or an `impact=none` finding rated above L (the user-visible
   500 above) — the owner's "security HIGH/MED" exclusion is a severity exclusion, and severity L
   already excludes it. A second-opinion `[CONC]`
   finding carries no reviewer tag: Master verifies it and tags it (writer / impact / conf) before
   the check; that is the only tag Master writes. The ledger finding row (device 1) carries the full
   tag, a verbatim copy of the originating reviewer's tag (for a second-opinion finding, the tag
   Master wrote); on any mismatch the review body wins. The
   eligibility check reads that row. Master applies the tag as written; a missing or unclear tag fails
   the check. For an eligible finding, Master opens a backlog item and writes `<ID> — backlog <ref>`
   under the PR-body section `### Accepted (stop rule)`, plus the finding's report line
   (`review-findings-transfer.md` §3). A `[CONC]` finding that fails the check is an ordinary finding
   and goes into the fix task whatever its confidence and whatever the review's verdict, `APPROVE`
   included; its confidence decides only whether it counts toward `Verdict: BLOCK`.
4. **Same-class escalation.** Two findings are the same class when they break the same invariant or
   lock the same row family; the ledger's class id (device 1) records it. When the third or any later
   review round on the PR again reports a class id that an earlier round's ledger block carries, Master
   starts no fix round: the PR goes to the owner as A3 (`autonomy-levels.md`), with a root-cause round
   (the §2.3 helper or a design update, applied to every path of the class) as the recommendation.
   Findings accepted under the stop rule do not count toward a class. This device and the
   `review_rounds >= 3` breaker (§4 counter; §1.1 diagram, §6 table) are one escalation: when either
   trigger fires on the third or a later review round, Master sends one brief naming the triggers that
   fired, and no fix round starts until the owner answers. Master records the answer as an
   `Owner decision: <date> <scope>` line in the PR body and in the current ledger block. The answer
   governs the later rounds of that PR, and every later round's dispatch brief cites that line.

### 4.3. Merge skew: the last check before the merge

Branch protection has `strict: false` and a user-owned repository has no merge queue, so a PR merges on
checks that ran against an older `main`. Two PRs, each green alone, can break `main` together. Right
before the merge (the label, or `gh pr merge` for a workflow PR), Master compares the packages that the PR
changes with those `main` changed since the PR's last CI run was created:

```bash
bash -euo pipefail -s <PR> <<'EOF'
H=$(gh pr view "$1" --json headRefOid --jq .headRefOid)
git fetch -q origin main "$H"
T=$(gh run list --workflow ci.yml --event pull_request --commit "$H" --limit 1 --json createdAt --jq '.[0].createdAt')
: "${T:?no CI run for $H}"
pkgs() { sed -nE 's#^((apps|packages)/[^/]+)/.*#\1#p' | sort -u; }
PR=$(git diff --name-only "origin/main...$H" | pkgs)
MAIN=$(git log --first-parent --since="$T" --name-only --format= origin/main | pkgs)
BOTH=$(comm -12 <(echo "$PR") <(echo "$MAIN") | xargs)
if [[ "$PR" == *apps/* && "$MAIN" == *packages/shared* ]]; then BOTH="$BOTH shared-contract"; fi
echo "${H:0:9} since $T: ${BOTH:-no skew}"
EOF
```

- **`no skew`** → merge.
- **Anything else after the colon** → `gh pr update-branch <PR>`, wait for the required checks on the new head,
  merge. (`shared-contract`: `main` changed `packages/shared`, which every app compiles against.)
- **An error or no line** → the check did not run. Fix that first; it is not a "no".

One update per PR is enough. `main` can move again while the checks run; the post-merge CI run covers that
remainder, and §4.4 says who answers it. The update keeps a verdict only when every file the PR owns stays
byte-identical (§4.1); a file that both sides changed makes the verdicts stale, and a conflict goes back to
the PR's author. A re-run of an old run keeps its old base, which is why the command reads the creation
time of the run and not the start time of a job.

### 4.4. A red signal on `main` has one owner

A signal is an open alert issue. A red or missing scheduled run opens one too (label
`scheduled-workflow-health`). Master lists them at the start of a session that will dispatch or merge, in the
private channel and in this repository, which is its fallback:

```bash
for R in yaremenko-maksym/cheekycheese-telemetry yaremenko-maksym/CheekyCheeseIT_CRM; do
  gh issue list --repo "$R" --state open --limit 200 --json number,createdAt,labels,title \
    --jq '.[] | select([.labels[].name] | any(test("broken|red$|health|stale|prod-error|surviving"))) | "\(.number) \(.createdAt[0:10]) \(.title)"'
done
```

- **Post-merge CI or deploy red** → the session that merged the named commit owns it, the same day: a revert or a
  hotfix PR.
- **Any other signal older than 2 days** → it becomes a task: a file in `.claude/tasks/` or a backlog item with one
  named owner (a session or a role), and a comment on the issue that links it. The signal then has an answer,
  and the next session does not triage it again.
- **A false alarm** → the fix is in the signal, not in closing the issue: an alert that is often wrong stops
  being read.

Every fix of an **escaped bug** (found on `main`, in production or by the owner, after its PR was green) names the bug
class and the check that now catches the class, in the PR body: `diagnosing-bugs` Phase 6. Master asks for that
line in the fix task and checks it at acceptance.

---

## 5. Coder watchdog — recovery layers

See `coder.md` section 8.

| Layer | Type                                                    | Where the data is                      | Purpose                                    |
| ----- | ------------------------------------------------------- | -------------------------------------- | ------------------------------------------ |
| 8.1   | Auto-hook (PostToolUse Edit/Write)                      | `.claude/coder-activity.log`           | "Is the Coder alive" — last activity timestamp |
| 8.1.1 | Opt-in intent markers (`scripts/coder/coder-intent.sh`) | The same log, type `INTENT`            | "What the Coder intended" — semantic context |
| 8.2   | Semantic milestones (`<task>.progress.md`)              | A file in `.claude/tasks/` (committed) | "Which milestone is reached"               |

**Master on detecting a hang:**

1. `awk -F'\t' '$2=="INTENT"' .claude/coder-activity.log | tail -5` — the last intents
2. `awk -F'\t' '$2!="INTENT"' .claude/coder-activity.log | tail -10` — the last edits
3. From the last line extract `<cwd>` → `git -C <cwd> log/status` for recovery
4. If `<task>.progress.md` exists — read `current_milestone` for the resume point

---

## 6. Out-of-band escalation

| Situation                                      | Who initiates                                      | Where                                  |
| ---------------------------------------------- | -------------------------------------------------- | -------------------------------------- |
| The Coder discovered undescribed business logic | The Coder creates `.claude/tasks/<task>.blocked.md` | Master reads → decides / asks the USER |
| `review_rounds >= 3` (§4: three heads with a blocking verdict), or a finding class repeats on review round 3 or later (§4.2 device 4) | Master (one escalation, §4.2 device 4)  | USER directly                          |
| E2E sustained failure after 2 fix-attempts     | Master                                             | USER directly                          |
| A workflow file edit is needed                 | Coder/AutoTest → `.blocked.md`                     | Master → a DevOps task                 |

---

## 7. Compaction recovery

```
[SESSION ENDS / COMPACTION]
[NEW SESSION STARTS]

Any agent:
  1. Read .claude/agents/<self>.md → Golden rules + Recovery checklist
  2. Read .claude/RULES.md → cross-agent rules
  3. Read .claude/agents/project-state.md → the current phases
  4. Read .claude/agents/memory/<self>/lessons.md

Coder additional:
  5. cat .claude/tasks/<my-task>.progress.md (if any)
  6. tail -3 .claude/coder-activity.log | grep INTENT
  7. git status / git log --oneline -5 / pwd
  8. Resume on milestone N+1 if the sentinel says N done
```

---

## 8. Where to update this file

- When the label semantics change → §1
- When a new task pattern is added → §2
- When the dispatch decision matrix changes → §3 / §3.1–§3.4
- When the Reviewer event semantics change → §4
- When the Concurrency design or fix-round convergence rules change → §2.3 / §4.2 (and the pointers in `review-findings-transfer.md`, `code-review-discipline` SKILL §7, `coder.md`, `code-reviewer.md`, `security-reviewer.md`, `spec-reviewer.md`, `autonomy-levels.md`); when the `review_rounds` counter changes → §4 and `model-routing.md` §"Escalation → `opus`"
- When the Swarm or Stage-Planner contract changes → §2.4 (and `orchestration-routing.md`, `model-routing.md`, `coder.md` §Swarm leaf mode)
- When the recovery protocol is updated → §5 (details — in `coder.md` section 8)
