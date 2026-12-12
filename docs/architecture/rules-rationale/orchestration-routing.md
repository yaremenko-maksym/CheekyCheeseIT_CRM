# Rationale: orchestration-routing

Rationale layer for `.claude/rules/common/orchestration-routing.md`. Not auto-loaded — read on demand.

**Source:** USER request 2026-06-22 (use agents AND workflows together; the orchestrator decides
rationally) + an audit of the agent architecture (workflow `agent-architecture-audit`) +
best-practices reconnaissance (Anthropic multi-agent research, Augment Code overkill rubric, Anthropic
cookbook).

---

## The measured cost of over-spawning

The numbers that set the default to DEFAULT-DENY rather than "parallelize when you can":

- **Multi-agent ≈ 15× the chat tokens** (Anthropic, "How we built our multi-agent research system").
- **~64% of tasks: a single agent ≥ multi-agent at equal context.** I.e. for roughly two thirds of
  tasks the fan-out buys nothing and costs 15×.
- **Coding specifically is mostly not parallelizable** — "most coding tasks involve fewer truly
  parallelizable tasks than research" (same source). That is why Decision 1 routes most tasks to
  SINGLE-PIPELINE and the exception needs an artifact to justify it.
- Effort scaling from the same source: 1 agent / 2-4 agents / 10+ agents as three distinct regimes.

## Why the anchor is an artifact and not a judgment

Augment Code's "When Multi-Agent AI Is Overkill" supplies a five-gate independence rubric
(independent? disjoint files? specifiable without another's in-flight output? no sequential deps?
review bandwidth?) and the "≥3 independent modules before parallel" threshold.

We kept the threshold but **moved the decision onto an artifact** — the ≥3 task files with disjoint
`zone-of-write` path sets and no `depends_on`. The five questions survive only as a tie-breaker hint.
Reason: a rubric answered from intuition at dispatch time is answered optimistically, and the cost of
being wrong is the 15× above. A task-file set is something that either exists or does not.

## Why the dev pipeline is not encoded as a workflow

The Workflow tool could express the dev pipeline. It is deliberately not used for it, because Master
(the USER session) already owns that pipeline end to end: decomposition, dispatch, monitoring,
aggregate verdict, User Testing, merge-gating. Encoding it a second time in JS would create **a
second executable source of truth** and the two would desync — the same defect class this rules
corpus keeps finding in prose (two descriptions of one zone, two reviewer tier tables).

The audit-fanout (Decision 2) is the one case with genuinely new value, because there the logic
really is predicate-based and read-only: no merge gate, no review bandwidth, no ordering.

## Why enforcement is procedural

Modeled on `design-gate.md`: routing is a **decision**, not a violation. A blocking hook would have to
decide, at `Agent()` time, whether a fan-out is justified — and it cannot see the task files' content
or their dependency structure. It would therefore give false negatives on legitimate edge cases, and
by the argument in `docs/architecture/rules-rationale/agent-isolation.md` §"The cost of a false
positive", a flaky gate next to battle-tested ones costs trust in the whole hook infra.

The `routing_decision` line in the task file is the observability substitute, and it is deliberately
asymmetric: only the **non-standard** track is logged. Logging the standard track would produce a line
on every task and therefore be ignored.

The startup-burst threshold (≥5 `Agent()` in one message → 529 / CPU starvation) stayed procedural for
the same reason; a non-blocking hook nudge was considered and left as a possible follow-up, explicitly
out of scope of the rule.

## Provenance of the audit itself

The rule was produced by the `agent-architecture-audit` workflow on 2026-06-22, whose design went
through an adversarial critique returning NEEDS_REVISION; the must-fixes from that critique are
incorporated. The audit is itself a live precedent for Decision 2 — it was a read-only breadth-first
survey exceeding one context window.

## Why swarm (depth 1) and stage planners (depth 2) were added (2026-12-11)

Before 2026-12-11 the rule only recognized monolithic `SINGLE-PIPELINE`, flat `WAVE-FANOUT` of monolithic
coders, and read-only `AUDIT-FANOUT`, and `contracts.md` stated that a sub-agent could not spawn agents.
That premise held for Claude Code's native `Agent` tool (which strips `Agent` from child sessions), but
does **not** hold for T3 Code's `delegate_task`: verified against child session tool deltas, a T3
`delegate_task` child receives `mcp__t3-code__delegate_task`, `orchestrator_capabilities`, `task_status`,
and `task_cancel`.

Measured consequence (`~/.claude/state/jev-log.jsonl`, 2026-12-09 to 2026-12-11): out of 175 `jev route`
calls, `swarm: true` fired 84 times and `--stage` was used **0 times**. Even after loading the global
`swarm` skill on a 6-group feature epic (issue #1615), Master dispatched all 6 multi-file groups as
monolithic `coder` agents on Opus 5.5 high with *"Start no agents"* because:

1. `orchestration-routing.md` defaulted to monolithic `SINGLE-PIPELINE` / flat `WAVE-FANOUT` and said
   executor agents never run the tree;
2. `contracts.md` and `model-routing.md` had no `stage-planner` (`jev route --stage`) or `Mode: swarm-leaf`
   contract;
3. `coder.md` forced every `coder` into full PR/push/E2E ownership, fighting leaf-worker execution;
4. `pre:bash:cross-agent-blast` refuses mutating or removing a sibling/child worktree path, so stage
   planners need an explicit contract to integrate leaf commits by SHA (`git cherry-pick` / `git merge`)
   inside their own worktree.

No hook was weakened: `pre:edit-write:zone-of-write` already allows edits inside any linked git worktree
(T3 or `.claude/worktrees/`), `pre:bash:coder-push-gate` / `prettier-gate` / `mutation-gate` run only on
`git push` (owned by the stage planner or Master, never per leaf), and `pre:bash:cross-agent-blast`
permits SHA-based integration inside the planner's own worktree.

## Why `stage-planner` became the default for single multi-file PRs and fix rounds, and why non-critical leaves offload to weaker/free models (2026-12-12)

After PR #1624 merged, live thread inspection (`Restore MANAGER Role Planned Grants`, 2026-12-12) showed
two remaining gaps:

1. Gating `role: stage-planner` to *"≥2 multi-file stages/PRs"* meant a single multi-file PR or a
   multi-file fix round still went to one monolithic `coder` (often via `t3_thread_send`, bypassing
   `jev route` and swarm altogether), so sub-agents never decomposed their work into a parallel leaf tree.
2. Keeping every leaf of a T3 PR on Claude ≥ Sonnet 5.5 high — and pasting parent epic keywords (`RBAC`,
   `finance`, `migration`) into unrelated UI/i18n/test leaf prompts — kept 60–80% of tokens on Opus 5.5
   even when the leaf itself touched no auth/money/RBAC/migration logic.

Owner direction (2026-12-12): every project agent must decompose ≥3-file / multi-layer work and offload
strictly non-critical leaves to weaker/free models. This explicitly overrides the global `swarm` skill's
whole-goal T3 leaf lock for this repository in favor of a **per-leaf critical-path boundary**: any leaf
implementing or asserting a §2.1 property (auth, RBAC guards, UI role-gating/masking, 403/RBAC tests,
money/ledger/split math & its tests/mutants, locks/transactions, migrations, secrets, hooks) explicitly
names that property and stays on Claude, and mandatory `security-reviewer` / `copy-reviewer` on the
integrated PR are unchanged. Strictly non-critical leaves (Lingui `uk`/`en` catalogs, purely cosmetic UI,
non-critical wiring/renames/selectors, in-zone docs) route via `jev route --files` (never hand-downgraded,
`sendcheck` + `:free`/`-free` egress gates enforced). `role: stage-planner` is now the default for any
≥3-file / multi-layer PR, test/infra batch, or multi-file fix round (skipping `stage-planner` for 1–2
obvious leaves).

## Sources

- USER request 2026-06-22: agents + workflows together + a rational launch decision.
- USER request 2026-12-11: enable swarm and depth-2 stage-planner → leaf worker orchestration in this repo.
- USER request 2026-12-12: default stage-planner decomposition across project roles and offload non-critical leaves to weaker/free models.
- Anthropic "How we built our multi-agent research system" (~15× tokens vs chat; coding mostly not parallelizable; effort-scaling 1 / 2-4 / 10+).
- Augment Code "When Multi-Agent AI Is Overkill" (5-gate independence; ≥3 independent modules before parallel).
- Anthropic cookbook "orchestrator-workers" (orchestrator-worker vs fan-out vs routing).
- Audit of the agent architecture 2026-06-22 (workflow `agent-architecture-audit`).

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

A helper heuristic if on the edge: independent? disjoint files? specifiable without another's
in-flight output? no sequential deps? is there review bandwidth? Mostly "no" → single-pipeline. **The
artifact decides (task files); the questions are only a hint.**

---

- **Procedural** (orchestrator judgment), modeled on `design-gate.md`: routing is a DECISION, not a
  violation; a blocking hook would give a false negative on legitimate edge cases.

## Moved from the rule 2026-10-31

Narrative blocks removed verbatim from the always-on rule to cut per-request bytes. Nothing normative was removed.

- Startup-burst guard (≥5 `Agent()` in one message → 529 / CPU starvation) — procedural (the end of
  Decision 1: waves of ≤ 3-4).
