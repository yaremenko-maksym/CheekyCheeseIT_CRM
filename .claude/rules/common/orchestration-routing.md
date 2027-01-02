# Rule: Orchestration routing — agent vs swarm vs workflow vs light-track

**Status:** On-demand (not auto-loaded: listed in `claudeMdExcludes`, `.claude/settings.json`). Master reads it before the first dispatch of a session; a `stage-planner` reads it for its stage. Enforcement **procedural** — orchestrator judgment, NOT a blocking hook.
**Applies to:** Master (USER session) and stage planners (`role: stage-planner`, for their own stage only). Leaf workers and ordinary executor agents do not run this tree and start no agents.

> Rationale: `docs/architecture/rules-rationale/orchestration-routing.md`

---

## The rule — the parallelism axis (evaluate top to bottom; the first match wins)

This rule adds ONE decision axis — **the degree of parallelism**. It does **not** introduce a second
orchestrator and does **not** rewrite the dispatch logic.

**Preconditions** — these fire FIRST, beat everything below, and are owned elsewhere (do NOT rewrite them here):

- A task in critical-path zones — auth / finance / RBAC / wallets / transactions / Drizzle migrations
  / company-account (USDT) — → **FULL PIPELINE** (PR + full review set + **MANDATORY** `security-reviewer`,
  `contracts.md` §2.1 "Critical-path trigger zones"; never `light-track`). FULL PIPELINE is the PR/review
  track — orthogonal to how implementation inside that PR is decomposed in Decision 1 below.
- Trivial / reversible / docs — cosmetic / ≤30 LOC / 1 file without business logic and without a
  security surface → LIGHT-TRACK single-pass, Master himself (`light-track.md`). STOP —
  workflows/agents are not needed.
- **The model tier** (haiku / sonnet / opus + escalation triggers) is orthogonal to all of this:
  `model-routing.md`. Tier ≠ track.

If the task passed the preconditions and requires code / agent work — choose ONE:

### Decision 1 — single-pipeline vs swarm (depth 1) vs stages (depth 2) vs wave-fanout

Route every non-trivial task first with `node ~/.claude/hooks/jev.mjs route "<task>" [--files <owned files>]` (see `model-routing.md` §"The agent role and swarm flags"). **Default principle (owner rule 2026-12-12):** every **≥3-file or multi-layer** task across project roles (`coder`, `autotest`, `devops`, `ui-ux-designer`, `architect`) is decomposed into small, self-contained leaves so `jev route --files` can route strictly non-critical leaves in parallel to **weaker / free models** (`gemini-4-neon`, free OpenCode/OpenRouter `:free`/`-free` workers, or `haiku-5-5` where `model-routing.md` permits `haiku`), keeping frontier Claude models for planning and critical-logic leaves. Always dispatch strictly what `jev route` prints — **never downgrade a leaf to a cheaper model by hand**.

1. **STAGES / TASK PLANNER (depth 2 — `role: stage-planner`, DEFAULT for ≥3-file / multi-layer PRs, fix rounds, and epics):** use when a task is:
   - a **multi-stage epic** (≥2 independent PRs/stages), **OR**
   - a **single ≥3-file / multi-layer PR or task** (e.g. `packages/shared` + `apps/api` + `apps/web` + i18n + tests; a multi-spec AutoTest batch; a multi-file DevOps batch; or a multi-file UI batch — each stage staying within one `zone-of-write` envelope), **OR**
   - a **multi-file fix round** (≥3 files or >3 independent findings across layers — do **NOT** dump it into an existing monolithic `coder` via `t3_thread_send`!).
   - **Skip stage planner for 1–2 obvious leaves:** if a stage/task decomposes into only 1–2 obvious leaves, skip the Claude planning hop and dispatch directly as depth-1 leaves or `SINGLE-PIPELINE` (matching global `swarm` skill).
   - Master defines the stage/PR goal, disjoint owned paths, fixed cross-stage contracts, acceptance command, and on §2.1 critical paths one domain per PR + `## Concurrency design` (`contracts.md` §2.1, §2.3).
   - Route with `node ~/.claude/hooks/jev.mjs route "<stage spec>" --files <owned files> --stage` and dispatch via **`delegate_task(..., isolation: "worktree")`** — **NEVER** via Claude's native `Agent` tool (native `Agent` children cannot spawn sub-agents; T3 `delegate_task` children carry `mcp__t3-code__delegate_task`).
   - Task starts with `role: stage-planner`, then `brief`, then the stage spec, fixed contracts, and worker budget (`floor(6 / parallel_stages)`, global ceiling ≤3 parallel stages and ≤6 active leaf workers, staggered ≤3–4 simultaneous starts per wave). Full contract: `contracts.md` §2.4.
   - The stage planner splits its task into a tree of disjoint `Mode: swarm-leaf` workers, routes every leaf via `jev route --files`, runs independent leaves in parallel, integrates by SHA, and verifies the stage.
2. **SWARM (depth 1 — Master plans directly, leaf workers write):** `jev route` prints **`swarm: true`** (T2+ or ≥3 distinct `--files`, not planning or visual) and Master already holds the full design in context (or the task has 1–2 obvious leaves) and prefers to dispatch leaves directly rather than through a `stage-planner`.
   - Load the global `swarm` skill and follow `contracts.md` §2.4: write one short design note + disjoint leaf specs, route each leaf with `jev route "<leaf spec>" --files <owned files>`, and dispatch leaves in parallel via `delegate_task(..., isolation: "worktree")` with `Mode: swarm-leaf`.
   - If `swarm: true` fires on a single obvious 1–2 file edit you already see in full, record a one-line skip reason and run `SINGLE-PIPELINE`.
3. **Offloading non-critical leaves to weaker/free models (applies to BOTH depth 1 and depth 2 — explicit project-level override of the global `swarm` skill's whole-goal T3 leaf lock, owner rule 2026-12-12):**
   - **Per-leaf critical-path boundary (stays on Claude — NEVER offloaded to free/non-Claude or `haiku`):** ANY leaf whose **owned files OR behavior** implements, enforces, or asserts a §2.1 critical-path property — auth/sessions/JWT, RBAC guards, **UI role-gating or data masking**, **403/RBAC E2E or unit assertions**, money/ledger/split math **and its tests/mutants**, locks/transactions, Drizzle migrations, secrets, `.claude/hooks/**`, `.github/workflows/**`. **Name those properties explicitly in the leaf spec** so `jev.mjs`'s critical-word floor keeps them on Claude — **NEVER disguise or omit a critical property that the leaf touches or tests**.
   - **Strictly non-critical leaves (eligible for weaker/free routing via `jev route --files`, even inside a T3 PR/epic):** leaves touching zero §2.1 logic or assertions — e.g. Lingui `uk`/`en` catalog strings (still subject to mandatory `copy-reviewer` on the PR per §4.1), purely cosmetic/layout UI with no role-gating or business logic (routed by `jev` to `gemini-4-neon` for visual work), non-critical barrel/type wiring, mechanical renames, non-critical E2E selector updates, or in-zone doc updates (`docs/design/**` for designer, `docs/architecture/**` for architect). Keep each such leaf spec scoped strictly to its own contract (do not copy unrelated parent epic background), route with `jev route --files`, and dispatch **exactly what `jev route` prints** (respecting `model-routing.md`'s `haiku` FORBIDDEN list: never `haiku` on `*.spec.ts` with new logic or quality gates; if a leaf still routes T2 without the floor, cut once more or keep Claude — never downgrade by hand).
   - **Egress & free-model safety gate:** free third-party workers run ONLY on `:free` / `-free` routes (global rule 3c), only after `jev.mjs sendcheck` passes (`jev route` enforces this automatically), and leaf specs MUST NOT contain secrets, credentials, PII, candidate/user personal data, or production/seed financial records.
   - Planner verifies every leaf by its acceptance command; Master runs the full review set on the integrated PR (including mandatory `security-reviewer` on §2.1 PRs and `copy-reviewer` when Lingui catalogs change).
4. **WAVE-FANOUT (flat independent single-leaf task files):** Master's decomposition already yielded **≥3 independent single-leaf task files** that simultaneously have disjoint `zone-of-write` path sets and no `depends_on` → dispatch in waves of ≤ 3–4 simultaneous (`light-track.md` "Concurrency ceiling"), staggered, sweeping zombie ports.
5. **SINGLE-PIPELINE:** strictly 1–2 files / ≤3 findings in 1–2 files (including a small single-finding fix via `t3_thread_send`), sequential single-leaf work, or an explicit single-edit skip → ordinary sequential track (`coder` / role agent → review).

### Decision 2 — code-work vs read-only breadth-first audit & review offload

- **Read-only breadth-first audit** of ≥3 independent controller-modules exceeding one context window WITHOUT writing code (RBAC sweep, dead-code, security surface, "how X works across the whole repo") → **AUDIT-FANOUT** via `codebase-audit` (N × cheap/free explorers in waves of ≤ 3–4 → synthesis).
- **Review & QA offload:** offload mechanical checks to Jev first (`jev.image` for screenshots, `jev.check` for yes/no text checks, `jev.logfilter` for long logs, `jev.scope` for diff dimensions) and route simple/delta/copy/spec reviews via `jev route` scoped strictly to what that review inspects (never strip real security context from a `security-reviewer` brief).

### DEFAULT-DENY (against unjustified fan-out)

No branch above matched explicitly (no `--stage` multi-stage plan, no `swarm: true` leaf split, no ≥3 disjoint task files, no Decision 2 audit) → **SINGLE-PIPELINE / one agent**. Never spawn parallel agents "just in case".

### Middle path BEFORE any fan-out

An ambiguous-but-bounded single-leaf task → first the cheapest routed tier (`model-routing.md`), escalation only on a quality-gate failure. Removes 40–70% of cost without fan-out overhead.

## Coupling agents + swarm + workflows (integration model)

- **Master (USER session) is the sole owner** of the top-level pipeline: global plan, user approval, PR review sets, `review` / `tournament` skills, aggregate verdict, User Testing, and `merge-approved`.
- **Stage planners (`role: stage-planner`, depth 2)** own ONLY intra-stage decomposition, leaf routing/dispatch via `delegate_task`, leaf integration by commit SHA, and stage-level verification (`contracts.md` §2.4). They never spawn stage planners (max depth = 2), never alter cross-stage contracts, never run `review` / project reviewers, and never merge.
- **Leaf workers (`Mode: swarm-leaf`)** own ONLY their disjoint files and local leaf commit; they start no agents and open no PRs.
- **The Workflow tool / audit fan-out is a narrow instrument UNDER the orchestrator** — read-only audit /
  research. **We do NOT encode the dev pipeline in a JS workflow** (a second executable source of
  truth, desync).
- **The deterministic layer already in place and NOT touched:** `auto-merge-on-label.yml` (label →
  squash) + CI gates (`Flow Gate`, mutation gate, E2E).

## Dispatch isolation (the dispatcher's half of `agent-isolation.md` rules 1-3 and 10)

An error here is the **dispatcher's**, not the agent's.

- **Rule 1, write-agents.** `coder`, `autotest`, `devops`, `ui-ux-designer`, `manual-qa`, `legal`, `architect`,
  stage planners (`role: stage-planner`) and swarm leaf workers (`Mode: swarm-leaf`) are dispatched **only** with
  `isolation="worktree"`, or an explicit `cwd=` for native `Agent` when a specific existing directory is needed
  (the parameters are mutually exclusive).
- **Rule 2, read-only agents.** `code-reviewer`, `security-reviewer`, `copy-reviewer`, `Explore`, `Plan` and the
  `codebase-audit` fan-out need no worktree; the gate passes them silently. `pre:bash:cross-agent-blast`
  refuses a native reviewer, `Explore` or `Plan` that writes into your checkout by shell (`READONLY-WRITE`). No hook
  sees a `delegate_task` or non-Claude reviewer, or a program that writes files itself. The brief says: read with `gh pr diff` / `git show`, create nothing in the
  shared tree, run only in a checkout of your own. Run `git rev-parse HEAD; git status --porcelain` in the shared
  checkout before the dispatch and again after the report. A difference you did not make: save the diff, report it,
  and distrust that review. Undo it only when it is surely the reviewer's; it can be live work of the owner or
  another agent.
- **A reviewer that posts its review runs in the default permission mode.** In `plan` mode it cannot post to GitHub,
  and the verdict stays in its transcript.
- **Rule 3, no shared path in the prompt.** Never set the working directory as an absolute path like
  `/tmp/rev<PR>`: every reviewer of that PR would share it.
- **Rule 10, one agent per shared Playwright MCP browser.** Serialise the visual agents that use it.
- **MCP inside a subagent.** A hung MCP call is silence, and the watchdog ends the agent
  (`stream-watchdog.md`). Name the substitute in the brief (`gh` for GitHub, `Grep` for code search, `pnpm exec
eslint` for lint) and give the work that needs long MCP calls to an agent that pushes first.
- **The task file holds the requirements; a message only points to it.** Put a new or changed requirement into the
  task file, then send the path. An agent that restarts or loses its context reads the file again, not the chat.
- **Name the working tree when the task file lies outside it.** Write that the task file is for reading only and that
  the agent works in its own worktree. Otherwise the agent can `cd` to the task file's checkout and commit there.
- **Do not resume an agent whose worktree was removed.** Dispatch a new one: the resumed agent lands in the parent
  checkout.
- **`delegate_task` bypasses the dispatch hook.** Check its children by the `Worktree:` report line and by
  `git status --porcelain` on the parent checkout after each agent. `pre:edit-write:zone-of-write` refuses their
  edits to `apps/**` / `packages/**` in main.

## Enforcement and tracking

- **Procedural** (orchestrator judgment): routing is a DECISION, not a violation; no blocking hook.
- **Tracking — in the task file / Master's notes**: a non-standard track (`swarm` / `stages` / `wave-fanout` / `audit-fanout`) is marked with
  a `routing_decision` line — `{ track: "swarm" | "stages" | "wave-fanout" | "audit-fanout", reason }` (like an A1 decision
  per `autonomy-levels.md`). The standard track (light-track / single-pipeline) is not logged, so as
  not to make noise.

## Red lines (inherited by any swarm / stage planner / fan-out / workflow)

- `merge-approved` + labels — ONLY Master/owner on the owner's explicit "merge" (golden rule #1).
- `security-reviewer` is MANDATORY on the critical path — this tree STRENGTHENS it, does not bypass it.
- Write-agents, stage planners, and swarm leaf workers run with `isolation="worktree"` (`delegate_task` for stage planners and leaves; `Agent` or `delegate_task` for direct dispatches) + post-check `git -C <main> status` (recurring MAIN contamination).
- Concurrency: global in-flight ceiling across the swarm tree is ≤ 3 parallel stages and ≤ 6 active leaf workers total; stagger **simultaneous starts** to ≤ 3–4 per wave (`light-track.md` "Concurrency ceiling", to avoid 529 bursts); `DATABASE_URL=` (empty) when pushing feature branches.
- Integration stays inside the planner's own worktree (`git cherry-pick <sha>` / `git merge --no-ff <sha>`); never mutate or `git worktree remove` a child's worktree (`pre:bash:cross-agent-blast`).

## Related rules

- `.claude/agents/contracts.md` §2.4 — project-level Swarm and Stage-Planner contract (`Flow Gate`, leaf mode, integration, reporting).
- `.claude/rules/common/light-track.md` — "trivial → light-track" + the concurrency ceiling (we link, do not duplicate).
- `.claude/rules/common/model-routing.md` — the model tier (orthogonal axis), `jev route` (`swarm: true`, `--stage`), and escalation.
- `.claude/agents/contracts.md` §3 — dispatch matrices (WHICH agent); this rule — WHAT degree of parallelism.
- `.claude/skills/codebase-audit/SKILL.md` — the mechanics of the audit-fanout (Decision 2).
- `.claude/agents/workflow-registry.md` — a catalog of 10 read-only workflows + triggers + launch discipline.
