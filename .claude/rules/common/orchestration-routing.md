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
  / company-account (USDT) — → FULL PIPELINE + a **MANDATORY** security-reviewer (`contracts.md` §2.1
  "Critical-path trigger zones").
- Trivial / reversible / docs — cosmetic / ≤30 LOC / 1 file without business logic and without a
  security surface → LIGHT-TRACK single-pass, Master himself (`light-track.md`). STOP —
  workflows/agents are not needed.
- **The model tier** (haiku / sonnet / opus + escalation triggers) is orthogonal to all of this:
  `model-routing.md`. Tier ≠ track.

If the task passed the preconditions and requires code / agent work — choose ONE:

### Decision 1 — single-pipeline vs swarm (depth 1) vs stages (depth 2) vs wave-fanout

Route every non-trivial task first with `node ~/.claude/hooks/jev.mjs route "<task>" [--files <owned files>]` (see `model-routing.md` §"The agent role and swarm flags").

1. **STAGES (depth 2 — `role: stage-planner`):** the goal spans **≥2 multi-file stages/PRs** (for example, a multi-group epic or independent domain PRs where each stage itself touches ≥3 files or multiple layers such as `packages/shared` + `apps/api` + `apps/web` + tests).
   - Master writes the global plan (approved by the user in chat): per stage, disjoint owned paths, fixed cross-stage contracts, acceptance command, dependencies, and on §2.1 critical paths one domain per PR + `## Concurrency design` (`contracts.md` §2.1, §2.3).
   - A stage of 1–2 obvious leaves gets no stage planner: dispatch it directly as leaves or `SINGLE-PIPELINE`.
   - Every other stage is routed with `node ~/.claude/hooks/jev.mjs route "<stage spec>" --files <owned files> --stage` and dispatched via **`delegate_task(..., isolation: "worktree")`** — **NEVER** via Claude's native `Agent` tool (native `Agent` children cannot spawn sub-agents; T3 `delegate_task` children carry `mcp__t3-code__delegate_task`).
   - Task starts with `role: stage-planner`, then `brief`, then the stage spec, fixed contracts, and worker budget (`floor(6 / parallel_stages)`, global ceiling ≤3 parallel stages and ≤6 active leaf workers). Full contract: `contracts.md` §2.4.
2. **SWARM (depth 1 — planner decides, leaf workers write):** `jev route` prints **`swarm: true`** (T2+ or ≥3 distinct `--files`, not planning or visual) for implementation work Master or a stage planner would otherwise hand to one monolithic `coder`.
   - Load the global `swarm` skill and follow `contracts.md` §2.4: decide interfaces/names/data shapes once in a short design note, cut into disjoint leaf specs (owned files, exact contract, leaf acceptance command, what not to touch), route each leaf with `jev route "<leaf spec>" --files <owned files>`, and dispatch leaves via `delegate_task(..., isolation: "worktree")` with `Mode: swarm-leaf`.
   - On a T3 goal, every leaf stays on Claude (≥ Sonnet 5.5 high, never a free/non-Claude worker) and `security-reviewer` remains mandatory (`contracts.md` §2.1).
   - If `swarm: true` fires on a single obvious edit you already see in full, record a one-line skip reason and run `SINGLE-PIPELINE`.
3. **WAVE-FANOUT (flat independent task files):** Master's decomposition already yielded **≥3 independent single-leaf task files** that simultaneously have disjoint `zone-of-write` path sets and no `depends_on` → dispatch in waves of ≤ 3–4 simultaneous (`light-track.md` "Concurrency ceiling"), staggered, sweeping zombie ports.
4. **SINGLE-PIPELINE:** everything else (1–2 files, sequential dependency, or an explicit single-edit skip) → ordinary sequential Master track (`coder` → review).

### Decision 2 — code-work vs read-only breadth-first audit

If the task is a **survey / audit of ≥3 independent controller-modules, the material exceeds one
context window, WITHOUT writing code** (RBAC sweep, dead-code, security surface, "how X works across
the whole repo"):

→ **AUDIT-FANOUT** via the skill `codebase-audit` (N × haiku explore in waves of ≤ 3-4 → opus synth).
The engine — the Workflow tool OR `superpowers:dispatching-parallel-agents`.

### DEFAULT-DENY (against unjustified fan-out)

No branch above matched explicitly (no `--stage` multi-stage plan, no `swarm: true` leaf split, no ≥3 disjoint task files, no Decision 2 audit) → **SINGLE-PIPELINE / one agent**. Never spawn parallel agents "just in case".

### Middle path BEFORE any fan-out

An ambiguous-but-bounded single-leaf task → first the cheapest routed tier (`model-routing.md`), escalation only on a quality-gate failure. Removes 40–70% of cost without fan-out overhead.

## Coupling agents + swarm + workflows (integration model)

- **Master (USER session) is the sole owner** of the top-level pipeline: global plan, user approval, PR review sets, `second-opinion` / `council`, aggregate verdict, User Testing, and `merge-approved`.
- **Stage planners (`role: stage-planner`, depth 2)** own ONLY intra-stage decomposition, leaf routing/dispatch via `delegate_task`, leaf integration by commit SHA, and stage-level verification (`contracts.md` §2.4). They never spawn stage planners (max depth = 2), never alter cross-stage contracts, never run `second-opinion` / project reviewers, and never merge.
- **Leaf workers (`Mode: swarm-leaf`)** own ONLY their disjoint files and local leaf commit; they start no agents and open no PRs.
- **The Workflow tool / audit fan-out is a narrow instrument UNDER the orchestrator** — read-only audit /
  research. **We do NOT encode the dev pipeline in a JS workflow** (a second executable source of
  truth, desync).
- **The deterministic layer already in place and NOT touched:** `auto-merge-on-label.yml` (label →
  squash) + CI gates (`Flow Gate`, mutation gate, E2E).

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
