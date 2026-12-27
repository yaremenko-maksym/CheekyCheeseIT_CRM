# Codebase Gardener — weekly "cleanup + optimization" pass

**Status:** agreed with the owner (grilling 2026-10-04) · trawl done 2026-10-05 (proved ROI) ·
set up as a weekly scheduled task.

Goal: cleaner base → faster tests/CI → **cheaper and more precise agents, fewer tokens and less noise**. The process
is convergent: the first runs are large (they pay down accumulated debt), then it is light weekly hygiene.

This file is the single source of truth for the gardener. The weekly task reads and executes it.

---

## How it is triggered

- **Weekly** via the T3 scheduled task "CRM Уборщик" (Saturday 02:00 Kyiv). Its prompt is a thin
  pointer: "read this file and perform the weekly run". Everything the run does lives here; edit the
  prompt only to change the schedule or the pointer.
- **Mode — full auto** (owner decision, repeated 2026-12-15): green CI + clean automatic reviewers
  (security-reviewer on sensitive changes, code-reviewer, mutation-gate) → **auto-merge → auto-deploy**.
  This standing permission is the owner's explicit "merge" that `git-policy.md` requires, for
  gardener PRs only. Quality is held by the checks.
- **The run closes what it finds.** A finding or an open backlog item ends the run in exactly one
  state: merged fix, closed with evidence, or in the owner batch (Phase 3) / external list. "Filed to
  the backlog for a human" is not an end state unless the item needs the owner or the outside world.
- Per run — **all categories** (not rotation). Within: intake → audit → plan → loop → owner batch → report.

## Phase 0 — Intake (what is already owed)

The frontier of a run = new audit findings **plus** what earlier runs and sessions left open:

- open items in `.claude/tasks/BACKLOG-followups.md` (an item is open unless it carries a
  `**Status: CLOSED|OBSOLETE …**` line);
- open GitHub issues (`gh issue list --state open`);
- the "for the owner / next run" lines of the previous gardener report (the newest "CRM Уборщик" thread);
- exception and recheck dates that have passed (audit exceptions, `recheck` / `expires` dates in
  backlog items and issues).

Triage every intake item against fresh `origin/main` before work: **CLOSED** (evidence: symbol,
command output, merged PR) · **OBSOLETE** (removed or duplicate, with evidence) · **FIX** · **OWNER** ·
**EXTERNAL** (prod access, a device, a third party, wall-clock) · **BLOCKED** (zone of an open PR).
Breadth-first: ≈3–4 read-only triage children over disjoint backlog line ranges, each writing a TSV.
Done when every intake item has a bucket and evidence.

## Phase 1 — Audit (read-only, breadth-first)

Go through the categories, collect findings, add them to the frontier ranked by ROI/risk
(safe+high-ROI first). Measure the baseline numbers BEFORE (lines/files, dead exports, CI time,
bundle, number of `any`, size of agent files, files >800 lines).

> **Lesson from the 2026-10-05 trawl: audit estimates are overstated, verify with facts.** On the trawl, the "~1 MB of ECC garbage"
> turned out to be nonexistent (plugin cache outside the repo), the "~51 prod `any`" turned out to be one line.
> Confirm every target with `grep`/`du`/`ts-prune`/`knip` before an agent is dispatched against it.
> The same holds for the parallel Gemini audit: on 2026-12-12 half of the spot-checked findings were false.

Two fixed audit steps every run:

- **Parallel audit:** one read-only child on the newest Gemini Pro model in the catalog
  (`orchestrator_capabilities`, search "gemini"), over the same 14 categories, writing its findings to a
  file. Verify each finding before it enters the frontier.
- **CI and test speed:** take the 3 latest successful PR runs of `ci.yml`
  (`gh run list --workflow ci.yml --event pull_request --status success --limit 3`); measure each job
  and its steps ≥30 s, the critical-path job, the vitest `Duration … (transform, setup, import, tests,
environment)` line, the 10 slowest files, and the balance of shards. Look for fixed real-time waits
  (1/2/4/20 s, real `setTimeout` instead of fake timers), duplicate runs, extra build/install steps,
  unbalanced shards. Every target carries a measurement from a log. Compare per job, never wall time
  alone: PR wall time is runner-queue bound.

## Phase 2 — Loop (execution)

Work the frontier until it is empty of FIX items.

- **Group by zone, not by item.** One PR per coherent zone (a package area, the hooks, CI, the agent
  surface, a giant file's seam). Any ≥3-file or multi-layer group goes to a stage planner
  (`jev route --stage` → `delegate_task(isolation="worktree")`, `contracts.md` §2.4); a 1–2 file fix goes
  to a routed role agent. Parallelism ceiling ≈3–4 writers.
- **Critical zones** (auth, RBAC, money, migrations, prod data, `.claude/hooks/**`) keep a Claude
  writer and a mandatory security-reviewer. A known defect with one obvious fix there is fixed in the
  run; a fork there (two defensible behaviours) is A3 by `autonomy-levels.md` and goes to Phase 3.
- **Reviews:** code-reviewer on every PR, security-reviewer on critical zones, `second-opinion` per PR.
  Every H/M/L finding is fixed, refuted with evidence, or decided by the owner (`contracts.md` §4) — never dropped.
- **Merge on ready:** CI green + clean reviewers → merge (label `merge-approved`; a PR touching
  `.github/workflows/**` merges manually with `gh pr merge --squash`). Check CI yourself with
  `gh pr checks`; a red check is investigated in the same run, not left for next week.
  - **Every gardener PR, every run, without asking** (owner, 2026-12-26). The run merges each of its
    PRs itself the moment it is ready; it never hands a ready gardener PR to the owner and never asks
    "merge?". The run is not done while one of its PRs is open and fixable: a slow CI queue is
    waited out (end the turn; a child or check notification wakes it), not reported as pending.
  - **Ready** = `gh pr checks` all pass/skipping, `mergeStateStatus` `CLEAN`, current reviewer
    verdicts. A commit pushed after a review that changes a non-inert file the PR owns makes the
    verdict STALE for Flow Gate (`flow-gate.mjs`, verdict freshness): get a delta re-review on the
    new head before merging.
  - **Flow Gate lines** a gardener PR body carries when the step does not apply: `Skip-Spec-Review`
    (the runbook is the task, no acceptance criteria), `Skip-Copy-Review` (no visible string changed),
    `Skip-QA` / `Skip-Design-Review` (non-test `apps/web` / `apps/landing` change with no visual
    change), each with its reason. A real visible change gets the step, not a skip.
  - Cancel the queued runs of a superseded head so the queue serves the new one:
    `gh run list --commit <old-sha> --status queued --json databaseId`, then `gh run cancel <id>` each.
  - Adding `merge-approved` re-queues Flow Gate, and the auto-merge job can time out waiting for it
    under a busy runner queue (it then posts "Auto-merge did NOT complete" naming Flow Gate pending). Once
    `gh pr checks` shows Flow Gate pass, merge it yourself with `gh pr merge <N> --squash` (never `--admin`).
- **Backlog bookkeeping:** only the orchestrator edits `BACKLOG-followups.md`, in one PR per run
  (`git fetch` right before committing — numbering collides with parallel sessions). A closed item
  gets `**Status: CLOSED <date> by PR #N.**` (or `OBSOLETE <date>: <evidence>`) under its heading; a
  closed issue is closed with the PR link.
- Done when every FIX item is merged, and every remaining item is OWNER, EXTERNAL or BLOCKED.

## Phase 3 — Owner batch (only what only the owner can decide)

An item is OWNER only when it is A3 or a costly-to-redo A2 (`autonomy-levels.md`): money policy,
paid infrastructure, product behaviour, public text, legal, an irreversible or prod-data step. Facts
are never asked.

- An A3 item stops only its own branch (`autonomy-levels.md` "the subtree is blocked, not the
  session"). Its question waits for the batch, because `AskUserQuestion` blocks the whole session:
  finish every independent item first.
- Ask **once**, at the end, with `AskUserQuestion` (up to 4 questions per call, repeat calls for more):
  each question names the item, the context in one sentence, and puts the recommended answer first.
  Send a `PushNotification` first so the owner sees that the run is waiting.
- After the answers, implement them in the same run under the Phase 2 rules. An answer that needs a
  long build becomes the first frontier item of the next run, recorded in the backlog.
- EXTERNAL and BLOCKED items go into the report with what unblocks them; BLOCKED items are re-checked
  next run.

## Report (to the owner, in Russian)

Merged PRs (number, one line each); intake counts per bucket and what moved; owner answers applied;
EXTERNAL / BLOCKED list with the unblocking condition; BEFORE/AFTER measurements (incl. CI wall time
and the 3 slowest jobs); routing and `second-opinion` lines.

## Categories (what it does per run)

1. **Dead code:** unimported exports, unreachable code, commented-out code, unused
   deps/routes/env/flags, forgotten files/assets. Delete ONLY with proof of zero references
   (`grep`/`ts-prune`/`knip`) + green typecheck/tests. Doubt → keep.
2. **Dedup:** repeated utilities/helpers → one place. Merge ONLY behaviorally identical
   copies (compare bodies + edge-cases); diverged ones — keep, report.
3. **Refactor/file architecture:** splitting giants (>800 lines), module boundaries.
   **Giants are split by the gardener itself** (owner decision 2026-12-15, replaces "human-planned"):
   skill `decomposing-large-code`; characterization tests first; behaviour unchanged; one seam = one
   PR; security-reviewer when the file is in a critical zone. Generated or data files (snapshots,
   manifest definitions, `routeTree.gen.ts`) are measured but not split. Re-measure the list each run
   (`git ls-files` + `wc -l`, non-test `.ts/.tsx/.mjs` >800 lines).

   **Over 800 and whole on purpose** (assessed 2026-12-25; reopen one only when its reason stops being true):
   - `ledger-catalog.snapshot.ts`: generated data, a spec fails when it drifts.
   - `job-run-ledger.ts`: the only writer of the run ledger, enforced by `ownership/write-gate.spec.ts`;
     taking the reads out still leaves it over the limit.
   - `manifest.definitions.ts`: declarative source list, and the review gates name this path as a
     credentials file.
   - `schema/job-queue.ts`: table declarations under one header that states their access, append-only and
     retention contract.
   - `pending-settlement.service.ts`: one money flow (settle) that reads top to bottom.
   - `manager-cash-write.policy.ts`: one policy, the small rules of what a MANAGER may write in cash;
     the security review reads them together.
   - `api-errors/auth-users-projects.ts`: declarative error codes, params and texts.
   - `flow-gate.mjs` and `check-owner-approval.mjs`: merge gates that `flow-gate.yml` runs from a sparse
     checkout of `main`, each as one file without relative imports; a new module would also have to be added
     to that checkout list.
   - `check-pnpm-audit.mjs`: one gate, and more than a third of its lines are comments.
   - The scripts under `docs/design/screens/**/assets/src`: they draw the mockups and are not product code.

   **Wait for the redesign, then measure again:** `OverviewTab.tsx` (#1857 cuts it to a small file),
   `TransactionDetailDialog.tsx` (#1859 rewrites it and it stays over the limit), `integrations.index.tsx`
   (redesign wave 7, Admin; no PR open on 2026-12-25). If the redesign is dropped, split them.

   **To split:** `scripts/devops/mutation-gate.mjs` (go on with the seam that `lib/mutation-classify.mjs`
   began: pure parts to `scripts/devops/lib`, guard tests unchanged) and
   `apps/landing/scripts/prerender.mjs`. The landing script's build checks (the `assert…` functions) and
   sitemap/robots builders are pure, already exported and already tested; `main`, capture and the rate
   limiter stay. `prerender.mjs` keeps re-exporting them, so the specs do not change.

4. **Pattern consistency:** unified error-handling/DTO/hooks/naming; `CONTEXT.md` terms.
5. **Tests:** speedup + sharding (measure CI wall-clock), de-flake, coverage gaps on
   critical paths (the signal is surviving mutants).
6. **Typing/quality:** remove `any` (→ `unknown`+narrowing, not `any`), tighten types, lint;
   strictness ratchet.
7. **Dependencies/software:** patch/minor — auto, **STRICTLY within `version-pins.md`** (Node 22, Vite 6
   not 7, the TanStack Router EXACT pair, Lingui 5.9.5, the Fastify override, Zod v4, Drizzle ^0.45). Majors
   of pinned ones — per the rules of that file, not blindly. A bad bump → red CI → does not merge.
8. **Security:** `pnpm audit`/CVE, secret leaks, outdated auth/crypto, dep licenses.
9. **Performance:** eager bundle, lazy-load, dead CSS, assets (webp/avif), **N+1**,
   extra/missing DB indexes, and **algorithmic complexity (strict, owner decision
   2026-10-05):** super-linear `O(n²)+` (nested loops, `.find`/`.includes` in a loop → `Map`/`Set`),
   repeated scans, load-all-then-filter-in-JS (→ SQL), React render without `useMemo`. Always flag;
   severity by data growth (growing tables `transactions`/`users`/`job_postings` = blocker,
   bounded ones = a note "current→reachable class"). The rubric is `.claude/agents/code-reviewer.md`
   Step-3 "Efficiency".
10. **CI/build:** cache, duplicate/extra steps, parallel jobs, turbo tuning.
11. **Configs/assets/naming:** hygiene.
12. **Documentation + comments** — see the philosophy below.
13. **⭐ META — agent surface** (`.claude/rules`, `.claude/agents/*`, skills, `CLAUDE.md`,
    `CONTEXT.md`): keep **precise and thin**. Scope rules by paths (`paths:` frontmatter —
    honored for `rules/common`, verified on the trawl); remove dead docs; cut status snapshots.
    **Highest ROI — do it first** (on the trawl it gave ~30k tokens/session).
14. **TODO/FIXME triage:** resolve now; ask the owner when it needs a decision.

## Comment philosophy (owner decision)

**The code is read by an AGENT, not a human → we optimize comments for the agent; for people — `docs/`.**

- Remove: human prose, obvious restatements (`// increment i`), stale content, duplicated docs,
  **stale references to removed files** (a frequent finding after dead-code/dedup).
- Keep/add: the "why" (not the "what"), invariants, "intentional, do NOT fix" markers, gotcha/incident,
  blast-radius, coverage hints ("caught by test X"). Length is not a sin — **noise is a sin**. Valuable long
  agent notes are NOT to be removed.

## Safety (machine safeguards, NOT human gates)

- **Destructive/consolidating migrations** — only **expand-contract / parallel-change**:
  Deploy-1 create the new + backfill + verify (reversible, the old one stays in place); Deploy-2 (after
  verification in prod) drop the old one as a separate step. Deploy-1 is gardener work; the
  Deploy-2 drop is irreversible, so it is an OWNER item (Phase 3), never auto-merged.
- **DB snapshot before any `DROP`/destructive DDL.**
- Prod DDL only through `deploy.yml`. Volume data (Postgres) must not be touched destructively outside migrations.
- Sensitive changes (finance/RBAC/auth/crypto/migrations) → security-reviewer is MANDATORY before merge.

## Gates and CI pitfalls (lessons from the 2026-10-05 trawl)

- **Branch-protection required contexts — do not rename.** Exactly: `Typecheck · Lint · Unit
Tests`, `E2E Tests`, `Integration Tests (Postgres)`, `Mutation Gate`. A rename does NOT give
  a red CI — it silently hangs the merge for everyone. Split a job → keep an aggregator with the exact required name
  (`needs:` + `if: always()`), as done for `quality`/`mutation_summary`/`e2e_summary`.
- **Guard-test gate (FM-5):** a change to a security controller (`apps/api/src/**/*.controller.ts`) requires
  a backend 403 test OR the line `guard-test-na: <reason>` in the PR body. **The gate reads the body on the event
  `pull_request` [opened/synchronize/reopened], NOT on `edited`** — so adding `guard-test-na`
  by editing the body is not enough, a new event is needed: **close+reopen the PR** (or a new commit).
- **`gh run rerun` replays the OLD event payload** (the old PR body) — to read the new body you need a
  fresh run, not a rerun.
- **E2E misc/projects shards flake** under load — `gh run rerun <id> --failed`; but **two failures
  in a row = not a flake**, investigate.
- **Fresh worktree:** `pnpm install --frozen-lockfile` (otherwise the husky pre-commit fails with ENOENT); for
  web-typecheck, generate the gitignored `routeTree.gen.ts` via `pnpm --filter @crm/web build`.
- **Pushing feature branches:** `DATABASE_URL= git push` (integration specs graceful-skip, do not hit the live DB).
- **Merging a PR that touches `.github/workflows/**`:** a `GITHUB_TOKEN`without the`workflows`scope → the label-based auto-merge will not fire, merge manually with`gh pr merge --squash`.
- **On merge gates, check CI proactively** (`gh pr checks`/mss), do not wait for a notification passively.

## Measurement (trawl → weekly)

Measure BEFORE/AFTER: base size, dead exports/dupes, CI/test time, bundle, `any`/lint-warnings,
agent-file size. The 2026-10-05 trawl showed a steady win (−30k tokens/session from scoping
rules + removal of the PM surface −2560 lines + CI −220s) → set up as weekly.

## Do not conflict with active features

Start from `gh pr list --state open`: the zones of open PRs are BLOCKED for this run (rebase on them
next run, after they merge). Items in those zones are re-checked every run, not forgotten.

## Related

- `.claude/rules/common/version-pins.md` — pins (category #7).
- `.claude/rules/common/live-db-access.md` — DB access (read allowed, write not).
- `.claude/agents/code-reviewer.md` Step-3 — efficiency/complexity (strict).
- `.claude/rules/common/light-track.md` · `orchestration-routing.md` — track/parallelism.
