# Former partner history, junior salary pay, drop-project income — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A former partner (MANAGER with `admin_until`) reads his ADMIN-era rows read-only and sees the
legacy breakdown on `/stats`; any MANAGER pays a PENDING junior salary on his live projects; a MANAGER
declares income on his own USDT/drop project from the web dialog.

**Architecture:** One new read-only scope predicate used only by the two MANAGER read paths; write paths
keep `managerMoneyScope`. The partner-account DTO gains a breakdown built from the existing legacy read.
The salary pay predicate gains a junior-membership branch with its own SQL scope. The web dialog stops
excluding USDT projects from a MANAGER's income pool; the backend path already exists.

**Tech Stack:** NestJS 11 + Drizzle (Postgres), Zod v4 (`@crm/shared`), React + TanStack Query, Lingui
uk/en, Vitest (unit + `*.integration.spec.ts` on `crm_qa`).

**Spec:** `docs/superpowers/specs/2026-12-12-former-partner-history-design.md`

## Global Constraints

- Cutoff constant: `LEGACY_LAST_PERIOD_MONTH` (`'2026-11'`); never hardcode the month.
- Former partner = `users.role = 'MANAGER' AND users.admin_until IS NOT NULL`, read server-side from the
  actor's row, never from the request.
- No balance formula change: `legacy`, `earned`, `inHand` stay as in `partner-account.ts` / `holding.ts`.
- No prod data rewrite; no migration in this plan.
- No write by a MANAGER on a pre-cutoff row, except G4 pay by a former partner (spec §5.3).
- New visible strings: uk + en Lingui catalogs (`packages/shared/src/i18n/locales`), no literals.
- UI: design gate Tier 2, four device classes (320/768/1024/1440), dark theme only.
- Critical zone: security-reviewer mandatory; RBAC proved by integration specs on `crm_qa`, never
  against `crm_db`. Push as `DATABASE_URL= git push`.

## Review Focus

1. The 25 % MANAGER (no `admin_until`) asks for a pre-cutoff row by id → 403, same as today (Task 1).
2. A former partner opens a pre-cutoff row: no Pay / Edit / Delete / Attach affordance in the DTO, and
   each write endpoint answers 403 on it (Task 1).
3. A junior who **left** the project (`project_members.left_at` set) or a project that is archived → the
   MANAGER sees no Pay and `paySalary` refuses (Task 4).
4. `legacy` is `null` (rate read failed, `legacyError` set) → the breakdown block shows the error state,
   not zeros (Tasks 2–3).
5. A MANAGER declaring on a USDT project he is not the senior of → the project is not offered, and the
   API refuses with the existing scope error (Task 5).

---

### Task 1: Read scope for a former partner (G1, API)

**Files:**
- Modify: `apps/api/src/finance/manager-money-scope.util.ts` (add `managerReadScope`)
- Modify: `apps/api/src/finance/transactions.service.ts` (list `managerWhere`, the `managerMoneyScope` call there)
- Modify: `apps/api/src/finance/transaction-read.util.ts` (`loadTransactionForViewer` MANAGER branch)
- Modify: `apps/api/src/finance/transaction-mapper.util.ts` (`mapTxForManager`: pre-cutoff rows are read-only)
- Test: `apps/api/src/finance/manager-money-scope.util.spec.ts`, `apps/api/src/finance/manager-money-read.rbac.integration.spec.ts`

**Interfaces:**
- Produces: `managerReadScope(managerId: string, formerPartner: boolean): SQL` — returns
  `managerMoneyScope(managerId)` when `formerPartner` is false; otherwise
  `or(managerMoneyScope(managerId), lte(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH))`.
- Produces: `isFormerPartner(db, userId: string): Promise<boolean>` in the same file (one `select` of
  `users.adminUntil` where `role = 'MANAGER'`).
- Produces on the DTO: `adminPeriod: boolean` (true when `periodMonth <= LEGACY_LAST_PERIOD_MONTH`) on
  rows mapped for a MANAGER. Add the field to the shared transaction DTO schema as optional.

- [ ] **Step 1: Unit test** `managerReadScope` in `manager-money-scope.util.spec.ts` with the existing
  `compileWhere` helper: `formerPartner=false` compiles to exactly the `managerMoneyScope` SQL;
  `formerPartner=true` contains `period_month <= $n` with param `'2026-11'` OR-ed with it.
- [ ] **Step 2: Integration tests** in `manager-money-read.rbac.integration.spec.ts`, seeding a
  pre-cutoff `ADMIN_TRANSFER` between the ADMIN and partner P (MANAGER, `admin_until` set) and the same
  for manager M (no `admin_until`):
  - `former partner lists and reads a pre-cutoff row` → row present, `adminPeriod === true`.
  - `manager without admin_until gets 403 on a pre-cutoff row` → 403 on single read, absent from list.
  - `former partner cannot write a pre-cutoff row` → `paySalary`, edit, delete and receipt attach on a
    pre-cutoff SALARY with no snapshot each answer 403.
- [ ] **Step 3: Run** `pnpm --filter @crm/api test -- manager-money` → new tests FAIL.
- [ ] **Step 4: Implement.** Use `managerReadScope` only in the two read paths; resolve the flag once per
  request with `isFormerPartner`. In `mapTxForManager` set `adminPeriod` and force every action flag the
  mapper computes (Pay button / receiver name gating) off for pre-cutoff rows. Do not touch
  `loadManagerRowFacts` or any `manager-cash-write.policy.ts` caller.
- [ ] **Step 5: Run** `pnpm --filter @crm/api test -- manager-money transaction-read` → PASS, non-zero count.
- [ ] **Step 6: Commit** `feat(finance): former partner reads ADMIN-era rows read-only` with `ac_verified:`.

### Task 2: Legacy breakdown in the partner account (G2, API + shared)

**Files:**
- Modify: `packages/shared/src/schemas/finance/partner-accounts.ts` (`partnerAccountSchema`)
- Modify: `apps/api/src/finance/partner-account.ts` (`buildPartnerAccount`)
- Test: `apps/api/src/finance/partner-account.spec.ts`, `apps/api/src/finance/partner-accounts.rbac.integration.spec.ts`

**Interfaces:**
- Produces: `legacyBreakdown: { ownerHoldingUsd: number; partnerHoldingUsd: number; lateRowCount: number } | null`
  on `PartnerAccountDto`. `null` exactly when `legacy` is `null`; the figure itself stays `legacy`.

- [ ] **Step 1: Unit test** in `partner-account.spec.ts`: with owner HOLDING 105 502.22 and partner
  HOLDING 100 809.70 the DTO has `legacy = 2346.26` and
  `legacyBreakdown = { ownerHoldingUsd: 105502.22, partnerHoldingUsd: 100809.7, lateRowCount: <seeded> }`;
  when the legacy read throws, `legacy === null`, `legacyError` set, `legacyBreakdown === null`.
- [ ] **Step 2: Integration test**: the 25 % manager requesting the partner's `GET /partner-accounts/:userId` → 403 (unchanged guard, pinned).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement** from the values `legacyFigure` already receives; add the
  schema field with a refine that it is null iff `legacy` is null. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(finance): expose legacy breakdown on partner account`.

### Task 3: Web — earlier-period block, ADMIN-period badge, transfer label (G1/G2 UI)

**Files:**
- Modify: `apps/web/app/routes/_authenticated/stats/components/partner-accounts/ManagerStatsView.tsx`
- Create: `apps/web/app/routes/_authenticated/stats/components/partner-accounts/LegacyBreakdownCard.tsx`
- Modify: the transaction list row/badge component in `apps/web/app/routes/_authenticated/finance/components/` that renders the type label (find with `ast-grep` on `ADMIN_TRANSFER`)
- Modify: `packages/shared/src/i18n/locales/{uk,en}` catalogs
- Test: colocated `*.test.tsx` next to each changed component
- Design: `docs/design/former-partner-history.md` (Tier 2 conformance note, ui-ux-designer)

**Interfaces:**
- Consumes: `legacyBreakdown` (Task 2), `adminPeriod` (Task 1).

- [ ] **Step 1: Design note** (ui-ux-designer, Tier 2): block placement under the balance card, badge
  style from existing status badges, four classes.
- [ ] **Step 2: Tests**: `LegacyBreakdownCard` renders owner / partner / half-difference / late-row count
  from a fixture; renders the error state when `legacyBreakdown` is null and `legacyError` set; hidden
  when the account has no `admin_until`. Row test: `adminPeriod` shows the badge; `ADMIN_TRANSFER`
  shows the "transfer between partners" label.
- [ ] **Step 3: Run** `pnpm --filter @crm/web test -- LegacyBreakdownCard` → FAIL. **Step 4: Implement**
  with existing `StatCard`/badge components and Lingui macros. **Step 5: Run** → PASS; typecheck.
- [ ] **Step 6: Commit** `feat(web): earlier-period block and ADMIN-period badge` with a `vision:` line.

### Task 4: MANAGER pays a junior salary on his live projects (G4)

**Files:**
- Modify: `apps/api/src/finance/manager-cash-write.policy.ts` (`ManagerRowFacts`, `isManagerSalaryRow`, `loadManagerRowFacts`)
- Modify: `apps/api/src/finance/manager-money-scope.util.ts` (add `managerJuniorSalaryScope`)
- Modify: `apps/api/src/finance/transaction-mapper.util.ts` (receiver name / Pay gating uses the new facts)
- Test: `apps/api/src/finance/manager-cash-write.policy.unit.spec.ts`, `apps/api/src/finance/salary-payment.manager.unit.spec.ts`, new `apps/api/src/finance/salary-payment.manager-junior.rbac.integration.spec.ts`

**Interfaces:**
- Produces: `managerJuniorSalaryScope(managerId: string, formerPartner: boolean): SQL` — `type = 'SALARY'`,
  receiver role `JUNIOR`, receiver in `project_members` (`left_at IS NULL`) of a non-archived project with
  `projects.manager_id = managerId`; plus `period_month > LEGACY_LAST_PERIOD_MONTH` unless `formerPartner`.
- Produces: `ManagerRowFacts.juniorOnHisProject: boolean`, `ManagerRowFacts.formerPartner: boolean`.
- `isManagerSalaryRow` becomes: existing snapshot rule **or** (`type === 'SALARY'` && `juniorOnHisProject`
  && receiver not archived && receiver ≠ manager && (`periodMonth > LEGACY_LAST_PERIOD_MONTH` || `formerPartner`)).
- `loadManagerRowFacts` WHERE: `or(managerMoneyScope(managerId), managerJuniorSalaryScope(...))`; the list
  read in Task 1 also ORs this scope so the row and its Pay button are visible.

- [ ] **Step 1: Unit tests** in `manager-cash-write.policy.unit.spec.ts`: junior on his project, no
  snapshot, period 2026-12 → payable; same with period 2026-11 → payable only when `formerPartner`;
  `juniorOnHisProject=false` and no snapshot → not payable; PAID → not payable.
- [ ] **Step 2: Integration tests**: MANAGER pays a PENDING junior SALARY (no snapshot) on his live project
  → 200, `manager_id` / `manager_share_percent` unchanged after pay; junior with `left_at` set → 403;
  archived project → 403; another manager's junior → 403; former partner pays a 2026-11 junior row →
  200 and the row then counts in his legacy HOLDING; non-former manager on a 2026-11 row → 403.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** Backdating window, receipt rules and
  `assertManagerCashParty` are untouched. **Step 5: Run** `pnpm --filter @crm/api test -- salary-payment manager-cash-write` → PASS.
- [ ] **Step 6: Commit** `feat(finance): manager pays junior salary on his projects`.

### Task 5: MANAGER declares income on his own USDT / drop project (G5)

**Files:**
- Modify: `apps/web/app/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog.tsx` (manager project pool)
- Test: the dialog's colocated test; `apps/api/src/finance/usdt-income-obligations.integration.spec.ts`

**Interfaces:**
- Consumes: existing `declareUsdtProjectIncome` (no API change).

- [ ] **Step 1: API pin test** in `usdt-income-obligations.integration.spec.ts`:
  `manager declares on his own USDT project with a drop` → `ADMIN_INCOME` receiver = manager,
  `senior_share_percent = 0`, `drop_share_percent = 5` (project override), exactly one
  `DROP_PENDING_PAYOUT` to the drop; same request on a USDT project whose `senior_id` is someone else → the
  existing scope refusal. Expected to PASS already (it pins behaviour); if it fails, stop and report.
- [ ] **Step 2: Web test**: for a MANAGER the ADMIN_INCOME pool contains his USDT project
  (`seniorId === user.id`) and not a USDT project of another senior; choosing it routes to the USDT
  declaration form.
- [ ] **Step 3: Run** → web test FAILS. **Step 4: Implement**: the MANAGER pool is
  `adminOwnProjects` without the `paymentType !== 'USDT'` filter; update the comment that says the manager
  pool excludes USDT. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `fix(web): manager can declare income on his USDT project`.

---

## Delivery

One PR, tasks in order 1 → 5 (Task 3 needs 1–2; Task 4 extends Task 1's list scope). Reviews:
code-reviewer, security-reviewer (mandatory), spec-reviewer, copy-reviewer (new strings), ui-ux-designer
Mode B fidelity on four classes. Merge only on the owner's explicit "merge".
