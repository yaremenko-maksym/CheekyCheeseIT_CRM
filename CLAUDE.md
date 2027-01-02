# CheekyCheeseIT CRM — Memory Bank (overview)

> **Compact overview for USER sessions.** Details are NOT duplicated here — see the pointer map.
> New facts about the project (phases, migrations, RBAC, business rules, gotchas) go into
> `.claude/agents/project-state.md` — that is the single source of truth. Put something here only
> if the pointer map or the top-level status changed.
> Revision: 2026-10-05 (dated status snapshot removed; status lives only in project-state.md).

## Project

CRM for recruiting workspaces (outsource/outstaffing company: AI, EdTech, E-Commerce).
**Goal:** maximum type safety, speed, professional UX.
**Language:** everything in the repo and all agent output is **English** (reports, dispatch prompts, PR titles/bodies, review comments, commit bodies, code comments, task files, `.claude/**`, `CLAUDE.md`, `CONTEXT.md`); Russian lives **only** in the owner↔Claude direct chat (personal, out-of-repo). Product i18n is separate and unchanged: `uk` default + `en` via Lingui. See `.claude/rules/common/russian-language.md`.

**This repository is public.** Keep exploitable gaps, personal data, production figures and server details out of
files, commits, PR and review text, and Actions logs. Give them to the owner in the chat.

- **Landing** — a separate app `apps/landing` (target domain `cheekycheese.tech`), with no links to the CRM
- **CRM** — `apps/web` (target `app.cheekycheese.tech`): a protected workspace at root `/` (the `/crm` route prefix was removed at the domain split on 2026-06-21), Google SSO only (manual OAuth, JWT HttpOnly cookie)
- 6 RBAC roles: `ADMIN | SENIOR | JUNIOR | HR | DROP | MANAGER`

## Pointer map (where the truth lives)

- **Project language** (domain glossary; a term from `_Avoid_` = a review finding) → `CONTEXT.md` (root)
- Phases and status, RBAC matrix, business rules, migrations, schemas, auth, tech gotchas → `.claude/agents/project-state.md`
- Cross-agent rules — entry point (TOC) → `.claude/RULES.md`
- Specific rules: MCP-first, git-policy, zone-of-write, language, skills triggers → `.claude/rules/common/*.md` (auto-loaded, except the path-scoped and on-demand ones listed in Session minimum)
- Long-lived records (backlog, ADR, lessons, issue and PR bodies) describe behaviour and symbols, never line numbers → `.claude/rules/common/doc-durability.md` (read it before writing an issue or PR body)
- **Why a rule says what it says** (incidents, precedents, rejected alternatives) → `docs/architecture/rules-rationale/<rule>.md` (NOT auto-loaded — read on demand)
- Light vs full development track → `.claude/rules/common/light-track.md`
- **How much human a decision needs** (A1 decide yourself / A2 accumulate / A3 stop) → `.claude/rules/common/autonomy-levels.md` + `.claude/skills/decision-frontier/`
- **Token economy (mandatory for ALL agents: terse narration, bounded reads, bulk output to a file, code-restraint ladder)** → `.claude/rules/common/token-economy.md` + skill `token-economy`
- What to do with context at a phase boundary (continue / clear / handoff / subagent / compact) → `.claude/rules/common/phase-boundaries.md`
- **Any product AI call** (new feature, plan, or change to what a model is asked) — first ask "can Jev answer this?" → `.claude/rules/common/jev-first.md`
- Actions only the owner can perform (and how to kill them) → `docs/runbooks/human-only.md`
- Deliberately rejected requests (so they are not reconsidered again) → `.out-of-scope/README.md`
- Claude Design UI gate + workflow → `.claude/rules/common/design-gate.md` + `.claude/skills/claude-design-workflow/`
- Workflow/fan-out vs agent vs light-track (degree of parallelism) + codebase-audit → `.claude/rules/common/orchestration-routing.md` + `.claude/skills/codebase-audit/`
- Agent system prompts (start — README) → `.claude/agents/<agent>.md`
- Cross-agent state machine → `.claude/agents/contracts.md`
- Active task files → `.claude/tasks/`
- ADRs, deliverables, RCA → `docs/architecture/`
- Business docs → `docs/business/`
- Legal contract drafts → `docs/legal/`
- Agent lessons → `.claude/agents/memory/<agent>/lessons.md`

## Stack (summary)

Turborepo + pnpm · **web:** React + Vite SPA (NOT TanStack Start) + TanStack Router/Query/Form +
Tailwind v4 + shadcn/ui + Framer Motion · **api:** NestJS 11 + Fastify + Drizzle ORM (PostgreSQL) ·
**validation:** Zod v4, all API through `.parse()`, types from `@crm/shared` ·
**tests:** Vitest (unit) + Playwright (E2E).

Exact versions, EXACT pins (the TanStack pair!) and forbidden overrides —
`.claude/rules/common/version-pins.md`. Do not bump anything outside that file.

## Monorepo structure

```
apps/web           # Vite SPA + TanStack Router (:3000), entry app/client.tsx
apps/api           # NestJS 11 + Fastify (:3001)
apps/landing       # Public landing site
apps/e2e           # Playwright E2E
packages/shared    # Zod schemas + types (Single Source of Truth)
packages/inference # AI model clients, registry, router (@crm/inference, used by apps/api)
```

## Commands

```bash
pnpm dev | build | typecheck | test            # all packages (turbo)
pnpm --filter @crm/web|@crm/api|@crm/e2e <cmd> # a single package
pnpm --filter @crm/api db:push | db:seed       # Drizzle: schema sync (push) / seed
docker-compose up -d                           # Postgres locally
```

## Multi-agent team

**Master (USER session) — the orchestrator.** Dispatches agents via the `Agent` tool or T3 Code `delegate_task`
(`isolation=worktree` for writers, stage planners, and swarm leaf workers) and owns the top-level pipeline.
There is no separate PM agent (removed 2026-10-05; details — `contracts.md`).

- Master (USER session) — orchestrator: global plan & decomposition (`.claude/tasks/`) → swarm / stage-planner / wave dispatch → monitoring → review sets & the `review` skill → aggregate verdict → label gating → User Testing; agent infrastructure; light track
- **Stage planner (`role: stage-planner`, depth 2)** — default dispatch via `delegate_task(..., isolation="worktree")` on **any** multi-file/multi-layer PR, feature, fix round (≥3 files / >3 independent findings), test, or infra batch (`jev route --stage`): splits its task into a tree of disjoint `Mode: swarm-leaf` workers, offloads non-critical leaves (UI, i18n, tests, mechanical edits) in parallel to weaker/free models, integrates leaf commits by SHA, and verifies the stage (`contracts.md` §2.4)
- Coder / AutoTest / DevOps — implementation / E2E specs / CI-CD, each in its own zone-of-write (monolithic PR mode or `Mode: swarm-leaf` inside a swarm)
- spec-reviewer — second review axis: diff ↔ task (uncovered AC / scope creep)
- code-reviewer + security-reviewer — review; security-reviewer is MANDATORY for auth/finance/RBAC
- copy-reviewer — review of client/candidate-facing text (multilingual)
- manual-qa / ui-ux-designer / legal / architect — visual QA on the real stack / design / legal / ADR (ad-hoc)

**Development flow:** Master decomposes a task → `jev route` (multi-file PR / fix round / epic → `jev route --stage` → depth-2 `stage-planner` via `delegate_task`, or depth-1 `Mode: swarm-leaf` workers offloading non-critical leaves to weaker/free models; 1–2 file tasks → direct role agent) → PR → review agents (all H/M/L findings are resolved: fixed on this PR, refuted with evidence, or decided by the owner; never deferred to a backlog or a follow-up —
`contracts.md` §4) →
ad-hoc manual-qa User Testing → an explicit "merge it" from USER →
label `merge-approved` (only Master/owner sets it) → CI squash-merge.
**Light track** (small edits without ceremony): `.claude/rules/common/light-track.md`.

## Status

Phases, current focus and open directions — **only** in `.claude/agents/project-state.md` §1. A dated
snapshot in an always-loaded file goes stale silently.

## Session minimum

Auto-loaded from `.claude/rules/common/` — here only a reminder that they exist: MCP-first ·
git-policy (no `--no-verify`, explicit `git add`, `ac_verified:`) · language-policy (English in repo +
agent output, Russian only owner-chat) · skills triggers · autonomy-levels (gather
facts yourself, decide the reversible yourself on the record). Loaded only when UI files are touched:
design-gate (any UI → designer-in-the-loop) · responsive-design (mobile/tablet/laptop/large — hard
gate) · design-fidelity-review (mockup↔localhost on all screens — gate before merge). Loaded only when
matching files are touched: version-pins (read it by hand before `pnpm add` or a bump through Bash) ·
doc-durability (read it by hand before an issue or PR body) · graphify (`.sql`/`.sh`/`.json`; read it by
hand before any `graphify` command) · hook-gates (`.claude/hooks/**`, hook registration, hook tests).

**Not auto-loaded: read the file in `.claude/rules/common/` when its trigger fires.**

- Master, before the first dispatch of a session (and any `stage-planner` at start): `model-routing.md` + `orchestration-routing.md` + `contracts.md` §2.4 (for swarm / stage-planner)
- Master, at the start of a session that dispatches or merges: red signals on `main` (`contracts.md` §4.4); right before each merge: merge skew (`contracts.md` §4.3)
- Any agent choosing a model tier: `model-routing.md`
- Master, before a direct edit: `light-track.md`
- Anyone writing, transferring or fixing review findings: `review-findings-transfer.md`
- Anyone reaching the end of a phase: `phase-boundaries.md`
- On macOS (zsh), before writing a shell check: `shell-zsh.md`
- Before any database or dev-server command (query, `db:push`, seed, migration, integration or E2E run):
  `live-db-access.md`. Never write to the live `crm_db` (`SELECT` is allowed), and set `DATABASE_URL` inline to a
  scratch database. The hook `pre:bash:live-db-guard` checks dev-server starts only
- Zone-of-write (each agent writes ONLY in its own zone; a cross-zone diff = `Verdict: BLOCK`): read
  `zone-of-write.md` before writing a file your task does not name, before dispatching or accepting a
  write-agent (Master — then verify the MAIN checkout is clean), and when reviewing a diff for zone
  violations

Beyond the rules: E2E locally before pushing code (docs-only diff is exempt — see light-track);
merging a PR — **only** on an explicit confirmation from USER in the chat.
