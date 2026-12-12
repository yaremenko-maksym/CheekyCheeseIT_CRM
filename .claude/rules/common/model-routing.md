# Rule: Model routing — the minimally sufficient model

**Status:** On-demand (not auto-loaded: listed in `claudeMdExcludes`, `.claude/settings.json`). Master reads it before the first dispatch of a session; any other agent reads it before choosing a model tier.
**Applies to:** Master (dispatch via `Agent()`), all agents, USER sessions

> Rationale: `docs/architecture/rules-rationale/model-routing.md`

---

## Principle

Each task is done by **the cheapest model whose capacity is guaranteed to close it precisely**.

**The minimally sufficient model is the DEFAULT, not an exception.** The cheapest tier that is
**guaranteed** to suffice is tried **FIRST**. A higher tier only when (a) the task is knowingly
judgment-heavy / critical (money, RBAC, security, migrations, cross-zone contracts, architecture)
**or** (b) the lower tier failed. New and strong model versions — for the complex or after the
weaker one failed, **not by default**.

## Static assignment (fixed in the agents' frontmatter)

- **opus** — `architect`, `legal` — Judgment-heavy ADR / legal analysis. Orchestration is Master's (tier via `/model`)
- **sonnet** — `coder`, `autotest`, `code-reviewer`, `spec-reviewer`, `security-reviewer`, `copy-reviewer`, `manual-qa`, `ui-ux-designer`, `devops` — The workhorse: code, tests, review, QA
- **haiku** — no permanent agents; a pointed `model="haiku"` override — simple mechanics, reconnaissance, mechanical verification
- **fable** — **NEVER for agents** (and in general not without dire need) — The most expensive

Do NOT change the agents' frontmatter `model:` without updating this table (single source).

**The static `model:` is a CEILING by default, not an assignment to a task.** `model: sonnet` on
`coder` means "do not go above sonnet without a reason", not "all coding goes on sonnet". Master
**MUST** pass `model=` (and effort, where the harness permits) into `Agent()` per the concrete task
by the table below, dropping to `haiku` on mechanics. Dispatching a coder without `model=` on a task
falling under the haiku row is overpayment and a finding at acceptance.

## Task type → tier (coder and edit executors)

- **Mechanics:** string / literal replacement; `i18n:extract` catalog sync; rebase / merge without semantics; editing comments and docs; configs without a runtime effect; test-only edits without new logic; finishing off surviving mutants by a ready list; moving by a map (rename / moving imports) — **haiku** + effort low
- An ordinary feature / logic within a single module — **sonnet** + medium
- Cross-zone contracts (api ↔ web ↔ shared); finance / RBAC / security / money; Drizzle migrations and prod data; architecture. **Or** a fix task after a lower tier failed — **opus** + high

The haiku limits from "Downgrade" below apply here too: an automatic gate (typecheck + tests) is
needed, zero business logic, nothing from critical-path zones. "Test-only edits" means edits to
existing specs without new logic (AutoTest zone); writing new specs — sonnet.

**Effort** — a second axis to the tier: **low** — mechanics; **medium** — the default, ordinary
logic; **high** — hard / critical. Passed into `Agent()` where the harness supports it; where it
does not, the effect is achieved by choosing the tier — do not invent a separate parameter.

## Reviewers — the minimal tier, NOT the top model

- `copy-reviewer` — **haiku** for a simple catalog (uk/en error strings); **sonnet** for bulky/nuanced text. NOT opus
- `code-reviewer` / `spec-reviewer` — **haiku** for text-only / mechanical diffs; **sonnet** for diffs with real logic
- `security-reviewer` — **haiku** for text-only/low-logic migrations (checklist); **sonnet**/**opus** only for a really risky surface (new auth logic, money movement, crypto contracts)
- **Mechanical re-check** of one closed finding — **haiku** — a reconciliation of a fact, not judgment

- **Authoring vs review:** generating a quality bilingual catalog — `sonnet`. **Review/verification**
  (checking against the list that there are no Russianisms) is mechanics, carried by `haiku`.
- Haiku in the re-check row reconciles **the execution of a concrete item**; it does not issue the
  `APPROVE` / `BLOCK` verdict on a PR — that stays with the reviewers above (the haiku ban on
  quality gates is preserved).

## Model versions — the lower ones by default

**For agents use the lower versions: Opus 4.8 / Sonnet 4.6 / Haiku 4.5. Sonnet 5+, Opus 5+, Fable —
ONLY for really complex tasks, not by default.**

The tier aliases resolve to the **newest** version (5.x). Two levers: the **tier** (`Agent(model=)`: minimal sufficient, never fable) and the **minor version** (set by the Claude Code config, not by a dispatch parameter) — keep the default on 4.x.

## Dynamic overrides — Master passes `model=` into `Agent()`

### Escalation ladder: haiku → sonnet → opus

- **haiku → sonnet** when: the agent is stuck / looped on mechanics, the auto-gate does not pass on the second attempt
- **sonnet → opus** when: `review_rounds` reaches 2 (`contracts.md` §4) or a failed run (see below)
- **straight to opus** when: a knowingly critical-path zone (money / RBAC / security / migrations / a cross-zone contract / architecture) — without trying the lower one

### Escalation → `opus`

- `review_rounds == 2` (`contracts.md` §4: a second head with a blocking code / security / spec verdict) — Fix-task re-dispatch Coder with `model="opus"`
- Task file: a Drizzle migration + a cross-module refactor / finance calculation logic / company-account — Straight to `## Model: opus` in the task file
- Flaky Mode 4: sonnet-AutoTest did not find the root cause on the first pass — Re-dispatch with `model="opus"`
- An agent cut off / got lost twice on the same multi-step task — Re-dispatch with the top tier + a reduced scope

### Downgrade → `haiku` (only with an automatic verifying gate)

Allowed:

- Read-only reconnaissance / search over the codebase (Explore-style fan-out, collecting lists of files/occurrences)
- Triage of CI logs, summarizing long run outputs for Master
- Mechanical batches by an exact list (rename by a map, moving imports, uniform edits) — ONLY with an auto-gate present (typecheck + tests) and zero business logic
- Merge `origin/main` into a PR branch with additive conflicts (`.po`, barrels) + worktree/port cleanup — under the same auto-gates

FORBIDDEN for haiku: quality gates (code/security review, manual-qa, designer), business logic,
migrations, `*.spec.ts` **with new logic**, everything in critical-path zones.

## The agent role and swarm flags — jev picks them with the model

`node ~/.claude/hooks/jev.mjs route "<task>" [--files a,b] [--stage]` decides the model, the role, and
whether the task should be swarmed. In this repo it also prints `agent` (one of the `.claude/agents/*.md`
with frontmatter), `swarm` (`true` at T2+ or ≥3 distinct `--files`, excluding planning/visual), and a note
on how to pass them.
When the global routing (jev) and the tiers above disagree, jev wins for the role and for anything above a floor; it never lowers one. The floors still hold: nothing from the haiku FORBIDDEN list (Downgrade above) goes to haiku, and opus + high for critical-path zones (money, RBAC, security, migrations, cross-zone contracts, architecture, `.claude/hooks/**`).

- **`swarm: true`** (without `--stage`): load the global `swarm` skill (`orchestration-routing.md` Decision 1, `contracts.md` §2.4). Write the design note and disjoint leaf specs, then route each leaf individually with `--files <owned files>`. A leaf still landing T2+ without `jev.mjs`'s critical-word floor (the local T3 regex on auth/money/RBAC/migrations/secrets words) is sharpened or cut once more along a seam. **Project-level override of global `swarm` skill's whole-goal T3 leaf lock (owner rule 2026-12-12):** this repo applies the T3 floor **per leaf**, not blanket-wide across unrelated leaves. Any leaf whose owned files or behavior implements, enforces, or asserts a §2.1 critical-path property (auth, RBAC guards, UI role-gating/masking, 403/RBAC tests, money/ledger/split math and its tests/mutants, locks/transactions, Drizzle migrations, secrets, `.claude/hooks/**`, `.github/workflows/**`) **MUST name that property explicitly in its spec and keep the Claude `opus + high` floor** (never free/non-Claude, never `haiku`). Strictly non-critical leaves — even inside a T3 PR/epic (Lingui `uk`/`en` catalogs, purely cosmetic UI without role-gating/business logic, non-critical wiring/renames/selector updates) — are written as clean, self-contained contracts (without copying unrelated parent epic background, and with zero secrets/PII/seed data so `jev.mjs sendcheck` passes) and dispatched **strictly as `jev route --files` prints** (`gemini-4-neon`, `:free`/`-free` OpenCode/OpenRouter workers, or `haiku-5-5` only on mechanical tasks outside the `haiku` FORBIDDEN list above — never downgraded by hand). Planner verifies every leaf by acceptance command; Master runs the full review set (mandatory `security-reviewer` on §2.1 PRs, `copy-reviewer` on Lingui catalogs).
- **`--stage`** (project-level extension of global `swarm` Stages, owner rule 2026-12-12): used both for stages of an approved multi-PR global plan AND as the default for any single ≥3-file / multi-layer PR, test/infra batch, or multi-file fix round (skip `--stage` when a task has only 1–2 obvious leaves). Routes to a Claude stage planner (`agent: null`, `stage: true`, `swarm: true`) via `delegate_task(..., isolation: "worktree")` — never native Claude `Agent`, because native `Agent` children cannot spawn leaf workers. Start `task` with `role: stage-planner`, then `brief`, then the stage spec + fixed contracts + worker budget.

| Dispatch path                     | How the role and mode reach the child                                                                                                                |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Agent` (Claude, native)          | `subagent_type: "<agent>"`: the harness loads the file as the system prompt and its `tools:` list (cannot spawn sub-agents)                          |
| `delegate_task` (direct role)     | first line of `task` is the `brief` jev prints (project docs + role file + their rules). Write roles get `isolation: "worktree"`                     |
| `delegate_task` (stage planner)   | first line `role: stage-planner`, second line `brief`, `role: "implementation"`, `isolation: "worktree"`; spawns leaf workers via `delegate_task`    |
| `delegate_task` (swarm leaf)      | `brief` + `Mode: swarm-leaf` (`contracts.md` §2.4), `isolation: "worktree"`, commits locally without push/PR/sub-agents                              |
| second-opinion panel reviewer     | none: panel reviewers stay generic and read-only (they never post a PR review)                                                                       |

`brief` gives a `delegate_task` child the role prompt and the project context, not the `tools:` allowlist. jev prints `brief` with no role too (including for `--stage`): every `delegate_task` in this repo starts with it (after `role: stage-planner` for a stage planner). Zone-of-write
still holds: the pre-edit hook judges the path and the worktree, not the role. `agent: null` on a non-stage route means
Jev was unsure: pick a role by hand only when the task clearly is one role's job.

**How we know it is violated:** a `delegate_task` for implementation, test, QA, design or a project
review without `brief` on its first line (or second line after `role: stage-planner`); an `Agent` dispatch with
`subagent_type: general-purpose` when jev printed an `agent` for the task; a ≥3-file / multi-layer implementation task dispatched as one monolithic `coder` after `jev route` printed `swarm: true` without a one-line skip reason; piling a multi-file fix round (≥3 files or >3 independent findings across layers) onto an existing monolithic `coder` via `t3_thread_send` instead of splitting into leaves / `stage-planner`; disguising/omitting a real §2.1 critical-path property to evade `jev`'s floor, or hand-downgrading a leaf below what `jev route` printed; or a `stage-planner` dispatched via native `Agent` instead of `delegate_task`.

## Accounting (otherwise the policy is not verifiable)

1. Every task file carries a `## Model:` field — the tier per "Task type → tier" (`opus` additionally
   needs one line of rationale per the escalation triggers). The field absent → `sonnet` as the
   ceiling, but Master still reconciles the task type against the table before dispatch.
2. Master records the chosen tier in that field **and** in the dispatch prompt.
3. Dispatch without `model=` → Master adds the parameter itself per this rule.

## USER main session

Tier by `/model`: Fable 5 — audits, architecture; Opus 4.8 — orchestration and loop mode; Sonnet 4.6 — light track. (Detail: rationale file.)

## The orchestrator's token diet

Cost = turns × context size. Loop/orchestration day — Opus; Fable only for audit/architecture/complex debug. CI/deploy monitors emit only terminal events (result + head + `mergeStateStatus`); a non-terminal event gets no text turn. A single-coder fix round is limited to 1–2 files / ≤ 3 findings (≥3 files or >3 independent findings across layers → `role: stage-planner` or depth-1 swarm leaves, never >10 findings on one coder). Agent mechanics — haiku. Delta review rounds — copy-reviewer on the delta, `model="sonnet"`; the first copy round and any security round — Opus. Keep the orchestrator's memory index compact (closed projects older than a quarter go to an archive file).

## How we know it is violated

Checked by eye over the transcript — no gate. Violations: an orchestrator turn that only says "waiting for …" after a monitor event; a monitor that echoes on every check; a fix task with `(N)` > 12 without splitting; a loop-mode session on Fable.

## Related rules

- `.claude/rules/common/light-track.md` — the master session's light track.
- `.claude/agents/contracts.md` §2 (task file -> agent) and §3.x (dispatch decisions); this rule — with which tier.
