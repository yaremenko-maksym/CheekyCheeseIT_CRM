# ADR 2026-06-16 — Agent infrastructure: dispatch discipline, skill triggers, failure audit

**Status:** Accepted
**Type:** Architecture / Process hardening
**Author:** Master session
**Scope:** `.claude/agents/**`, `.claude/skills/**`, `.claude/rules/common/**`, `docs/architecture/**` (docs-only; no production code)

---

## Context

The agent infrastructure of this repository was written by hand, one incident at a time. In June 2026 three
parts of it had gaps:

| Part                        | Gap                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pm.md`                     | No rule on what a dispatch prompt must contain, although a dispatched agent cannot see the session that dispatched it   |
| `.claude/skills/*/SKILL.md` | The frontmatter had only `name` and `description`, so the phrases that should load a skill lived only in the rule table |
| `.claude/agents/**`         | Redirect stubs and finished plans stood beside the live prompts                                                         |

This ADR records the decisions that close these gaps (D1–D3) and an audit of our recurring failures (FM-1..FM-7).

---

## Decision (D1–D3)

### D1 — `pm.md`: coordinator discipline

Added the section **"Coordinator discipline (dispatch synthesis)"** (after "Mandatory skill invocation"),
with 5 principles:

1. **Synthesis is PM's main work, it cannot be delegated.** A hard ban on phrasings like
   "figure it out from the research results" / "based on the agent's findings". PM reads the research
   agent's findings itself and writes a spec with concrete paths + line numbers. An anti-pattern vs good example
   on our paths (`apps/api/src/finance/finance.controller.ts`).
2. **A purpose-statement** in every dispatch prompt, so the agent knows how deep to go.
3. Explicit phases **Research(∥) -> Synthesis(PM) -> Implementation -> Verification**, taking into account our
   real concurrency ceiling ≈3-4 (see failure-mode FM-1 below).
4. **The Verifier looks with fresh eyes** — a separate fresh agent, which does not share the assumptions of the one
   that wrote the code.
5. **Self-contained dispatch prompts** — the agent does not see the conversation with USER. The Claude Code
   sub-agents documentation says the same: a subagent starts with a fresh context window and works from the
   delegation message.

**Harness limitation, explicitly recorded:** continuation of workers via `SendMessage` in our
CLI harness was UNAVAILABLE when this ADR was written. So it has no rule for "continue an agent or spawn a new
one": every dispatch was a fresh spawn, and its prompt had to carry everything the agent needs.

### D2 — `.claude/skills/*/SKILL.md`: trigger frontmatter

All 12 skills had `when_to_use:` added to their frontmatter (our format: "Use when… Examples: '<trigger>'") +
`allowed-tools:` (minimal permission patterns). Both are documented frontmatter fields of Claude Code skills:
`when_to_use` holds trigger phrases and is appended to `description` in the listing the model chooses from.
The triggers are extracted from the existing `description` + the `skills-invocation.md` table (the source
of truth). Along the way: two `description:` fields with colons (`code-review-discipline`, `playwright-patterns`)
were quoted — they previously broke strict YAML parsing.

**Decision on per-step success criteria:** they help in a **linear step-by-step** workflow. All our 12 skills are
**pattern catalogs / cookbooks** (independent recipes "pattern 1, pattern 2…"), not sequential processes where the
model needs a signal "when to move to the next step". Success criteria on independent recipes would only make each
skill longer. Therefore the body of the skills was not touched — only the frontmatter. If a truly linear workflow skill appears later — it will get per-step criteria.

### D3 — cleanup deprecated/stale

- `architecture-v2.md`, `architect-audit.md`, `CHANGES.md` -> `docs/architecture/archive/`
  (with ARCHIVED banners; the work is done, the ECC migration is complete).
- Removed **6 thin redirect stubs** (`CLAUDE-pm/coder/reviewer/autotest/devops/tools.md`, 8–12 lines
  each, with DEPRECATED 2026-06-02 banners). The content has long lived in `pm.md`/`coder.md`/`code-reviewer.md`
  - `security-reviewer.md`/`autotest.md`/`devops.md` + `project-state.md`/`RULES.md`. Live links
    updated in `README.md`, `architect.md`, `project-state.md`.
- **Preserved:** `CLAUDE-legal.md` (135 lines of ACTIVE operational notes — durations / knowledge base
  structure, read from `legal.md` + `pm-snippets.md` 6×; this is NOT a stub) and `reviewer.md` (deprecated
  shim, removal — a Phase 6 follow-up).
- There are no dangling links in live files (`.claude/agents/*.md` except archive, `.claude/rules/**`,
  the root `CLAUDE.md`) (grep-check in the PR).

---

## Audit — recurring failure modes + countermeasures

An audit of our recurring classes of incidents. For each: **symptom ->
root cause -> existing countermeasure -> proposed improvement**.

### FM-1. Over-parallelism -> 529-burst / CPU-starvation

- **Symptom:** dispatching 5+ agents in one message -> some get `API Error: 529 Overloaded` and
  die at startup (0 tool_uses); heavy Coders + a live UT stack -> load up to 47 -> pre-push timeout-flakes
  (`phone-input.test.tsx` 6s->88-309s, `compression.service.spec.ts` 60000ms) — NOT code, resource.
- **Root cause:** the simultaneous startup burst of the first API calls exceeds the rate limit of the
  machine+API combination; each Coder boots its own vite+api stack + runs full Vitest.
- **Existing countermeasure:** none recorded in the rules.
- **Improvement:** an explicit **concurrency ceiling ≈3-4** recorded in `pm.md` (Coordinator section) +
  `light-track.md` (new item "Parallel dispatch"): dispatch in waves of 2-3, stagger, restart
  the 529-killed ones (they did 0 work), before push — sweep zombie dev-ports
  (`for p in 3010 3011 …; do lsof -ti tcp:$p; done` -> kill, preserving live :3000/:3001).

### FM-2. MAIN-contamination from worktree agents

- **Symptom:** a Coder in `isolation=worktree` on the FIRST Write writes into the MAIN repo by an absolute path;
  the RBAC agent switched the user's :3000 stack to a feature branch. ~5× per session (caught only because
  PM checked).
- **Root cause:** the agent copies main-repo absolute paths from the codegraph output / from the instruction
  "read the task-file at /Users/.../CheekyCheeseIT_CRM/..."; the hook `block-production-edits.sh` does NOT catch
  a worktree agent writing into the main-repo `apps/**` (infra-gap).
- **Existing countermeasure:** `block-production-edits.sh` (only from the Coder's main checkout); a manual
  PM check.
- **Improvement:** a MANDATORY checklist added to `zone-of-write.md` "verify MAIN is clean after each
  Coder": `git -C <main-repo> status --porcelain apps/ packages/` after each finished Coder;
  in the Coder's dispatch prompt — an explicit block "ALL Edit/Write INSIDE the worktree, check `git -C <worktree>
status` after the first edit". Tightening the hook for the worktree case — a separate follow-up.

### FM-3. Flaky-E2E masking via retries

- **Symptom:** Playwright E2E intermittently reddens CI, blocks merge, unrelated to the change;
  `retries:2` in CI masks flakes (a green re-run hides the instability).
- **Root cause:** different classes — (a) a click->`toHaveURL` race in a hover-reveal opacity-transition;
  (b) a **dev/prod build difference**: the spec clicked a dev-only testid, tree-shaken out of the prod build
  (`import.meta.env.DEV===false`) -> a click on a missing element; (c) integration concurrency
  (see FM-4).
- **Existing countermeasure:** the zero-flaky policy, known flakes fixed #163/#216; pre-push
  runs tests locally.
- **Improvement:** a rule in the `playwright-patterns` SKILL (now with `when_to_use` auto-invocation) — fix,
  not mask: verify the fix ~10× locally; a CI-only fail => suspect a dev/prod build
  difference, not only timing; guard a dev-only testid via `if (await el.isVisible())`. A "green
  re-run" is acceptable as proof ONLY when the change causally cannot touch the failing test — not as
  a habit.

### FM-4. Integration-test concurrency flake (shared CI-postgres)

- **Symptom:** `*.integration.spec.ts` intermittently reddens CI; vitest by default parallelizes FILES
  in forks against ONE shared CI-postgres; specs measuring GLOBAL deltas (an aggregate without a WHERE scope)
  break from inserts of neighboring specs in the baseline->assert window.
- **Root cause:** globally-scoped asserts + parallel forks + one DB; vitest 4.1.8 removed
  `test.poolOptions` -> the old `poolOptions.forks.maxForks` became a silent no-op. Fixed in #216.
- **Existing countermeasure:** `fileParallelism:false` ONLY for the integration run (detected by argv
  `integration.spec`); unit remains parallel.
- **Improvement:** an invariant in the ADR (and a candidate for a `testing` rule): integration specs sharing a DB
  run SERIALLY or scope their asserts to their own uniquely-marked rows (not global deltas).
  Without DATABASE_URL — graceful-skip (see FM-6).

### FM-5. Mocked-E2E misses global guards (data-leaks)

- **Symptom:** a mocked Playwright E2E is green, but the real backend returns 403/200 differently; RECURRED 3×
  (the last 2026-06-09: #157 `getProfile` identity-leak to a SENIOR, #158 `getSummary` finance-leak
  to any logged-in user — real OWASP A01 holes, were also on main).
- **Root cause:** the mock returns what the developer EXPECTS, not what the backend really returns;
  front-only gating (`enabled: isAdmin` = UX, not security) is masked by a self-fulfilling mock; reviewers
  look at controller-level authz, not global-guard interaction.
- **Existing countermeasure:** security-reviewer is mandatory for auth/finance/RBAC; mandatory Manual QA on
  the live stack.
- **Improvement:** strengthen as an invariant (already in `skills-invocation.md` security trigger + `pm.md` Legal
  heuristic): for finance/RBAC/auth paths the security review MUST require a **real backend guard test**
  (a caller without permissions -> 403), NOT a mocked-frontend E2E. "An E2E mocks the endpoint" on a security path =
  a red flag. Read a green mocked-E2E on such paths as "the guard is not verified".

### FM-6. "completed" != done (agent cutoff)

- **Symptom:** a background agent reported "completed", but `<result>` = a mid-execution line; tests written
  but not committed, only `wip:` without a final `ac_verified:`, the PR not opened, sometimes worked in MAIN.
- **Root cause:** turn/session/usage limits cut the agent off mid-flight; SendMessage continuation
  is unavailable (always a fresh spawn).
- **Existing countermeasure:** wip-push every 2 files / 5 min (git-policy); RULES §4 recovery checklist;
  the `dev-flow-resilience` skill (sentinel/intent markers).
- **Improvement:** a verify checklist before "done" recorded as mandatory (RULES §4.2 + `pm.md`
  Coordinator §4 fresh-eyes verifier): `git -C <wt> status --short` (untracked `*.spec.ts`?),
  `git log --oneline origin/main..<branch>` (a final non-`wip:` with `ac_verified:`?), `gh pr list`,
  `git worktree list` (MAIN not on a feature branch?). If not — finalize it yourself or re-dispatch
  a fresh agent into the ready worktree. `dev-flow-resilience` is now auto-invocable via `when_to_use`.

### FM-7. Stacked-PR rebase after squash-merge

- **Symptom:** a squash-merge of the base branch **CLOSES** (does not retarget) the stacked PRs (#200/#201 ->
  CLOSED when #198 merged); a branch rebased onto main BEFORE the sibling merged drags its stale files -> red CI.
- **Root cause:** GitHub does not retarget a PR on deletion of the base branch; `git rebase origin/main`
  on the stack replays the squashed-away base commits -> conflict.
- **Existing countermeasure:** the recipe in `.claude/skills/resolving-merge-conflicts/SKILL.md`.
- **Improvement:** an invariant in the ADR (a candidate for a git-policy follow-up): recovery of a stacked branch —
  `git rebase --onto origin/main <old-base-SHA> <branch>` (replay only its own commits), push with
  `--force-with-lease`, `gh pr create --base main`. Before merging a reconciled stack — rebase
  each branch onto the CURRENT main (so the fix of the merged sibling is included).

---

## Targeted rule edits (back-referenced to this ADR)

1. **`.claude/rules/common/light-track.md`** — a new item "Parallel dispatch (concurrency ceiling)":
   ≈3-4 simultaneous starts, waves of 2-3, zombie-port sweep, `DATABASE_URL= git push` (FM-1, FM-6, FM-7).
2. **`.claude/rules/common/zone-of-write.md`** — a MANDATORY item "Verify MAIN is clean after each
   Coder" (`git -C <main-repo> status --porcelain apps/ packages/`) + an explicit worktree block in the dispatch prompt (FM-2).
3. **`.claude/rules/common/git-policy.md`** — an item about `DATABASE_URL= git push` for feature branches
   (data-safety: integration specs graceful-skip, do not hit live crm_db) (FM-6/FM-7 data-safety).

(The minimum per success-criteria D4 — 2 pinpoint edits; 3 done.)

---

## Consequences

- PM gets an explicit coordinator mental model (synthesis discipline) on top of the existing Modes 1–5.
- All 12 skills are auto-invocable via `when_to_use` (previously only-`name`/`description`).
- The agent folder is cleaner: -6 stale stubs, -3 historical docs (to archive), no dangling links.
- Recurring failure modes are documented with countermeasures -> the rules are pinpoint-strengthened.

## Follow-ups

1. **Remove the `reviewer.md` shim** (Phase 6 follow-up) — after all live docs stop referencing it
   as the "deprecated shim until Phase 6" (`pm.md`, `code-reviewer.md`, `RULES.md`). For now it is kept.
2. **Tighten `block-production-edits.sh`** for the worktree case (an agent from a worktree writes into the main-repo
   `apps/**`) — the current infra-gap (FM-2).
3. **Sequential pre-push package runs** (`infra/prepush-cpu-resilience`) — remove the parallel `@crm/*` test
   from `.husky/pre-push`, reduces CPU-starvation timeout-flakes (FM-1).
4. **A candidate `testing` rule** for the integration-DB invariant (serially / uniquely-marked rows) (FM-4).
5. **Move the stacked-PR recovery recipe** into git-policy at the next update (FM-7).

## Sources

- Our own sessions: the incidents and PRs named in the FM entries.
- Claude Code documentation: skills frontmatter (`https://code.claude.com/docs/en/skills`), subagent context
  (`https://code.claude.com/docs/en/sub-agents`). Checked 2027-01-02.
