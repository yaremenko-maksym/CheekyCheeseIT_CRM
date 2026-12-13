# Former partner history, junior salary pay, drop-project income — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A former partner (MANAGER with `admin_until`) reads his ADMIN-era rows read-only and sees the
legacy breakdown on `/stats`; any MANAGER pays a PENDING post-cutoff junior salary on his live projects;
a MANAGER declares income on his own USDT/drop project from the web dialog.

**Architecture:** One new read-only scope predicate and one read-only DTO projection, used only by the
two MANAGER read paths; every write path keeps its post-cutoff guards. The partner-account DTO gains a
breakdown built from the existing legacy read. Junior salary pay adds one narrow scope that every guard
of the pay path (early checks, facts loader, claim UPDATE, read-back) must accept. The web dialog stops
excluding USDT projects from a MANAGER's income pool and sends his own id as the receiver.

**Tech Stack:** NestJS 11 + Drizzle (Postgres), Zod v4 (`@crm/shared`), React + TanStack Query, Lingui
uk/en, Vitest (unit + `*.integration.spec.ts` on `crm_qa`).

**Spec:** `docs/superpowers/specs/2026-12-12-former-partner-history-design.md`

## Global Constraints

- Cutoff constant: `LEGACY_LAST_PERIOD_MONTH` (`'2026-11'`); never hardcode the month.
- Former partner = `users.role = 'MANAGER' AND users.admin_until IS NOT NULL`, read server-side from the
  actor's row, never from the request.
- No balance formula change: `legacy`, `earned`, `inHand` stay as in `partner-account.ts` / `holding.ts`.
- No prod data rewrite; no migration in this plan.
- **No MANAGER write on any pre-cutoff row**, former partner included (spec §5.3). Pre-cutoff junior
  salaries stay ADMIN-paid.
- New visible strings: uk + en Lingui catalogs (`packages/shared/src/i18n/locales`), no literals.
- UI: design gate Tier 2, four device classes (320/768/1024/1440), dark theme only.
- Critical zone: security-reviewer mandatory; RBAC proved by integration specs on `crm_qa`, never
  against `crm_db`. Push as `DATABASE_URL= git push`.

## Review Focus

1. The 25 % MANAGER (no `admin_until`) asks for a pre-cutoff row by id → 403, same as today (Task 1).
2. A former partner on a pre-cutoff row: no row action in the web (Pay, settle senior payout, edit,
   delete, attach), and every write endpoint answers 403 (Task 1).
3. A junior who **left** the project (`left_at` set), an archived project, or a row snapshotted to
   another manager → no Pay and `paySalary` refuses (Task 4).
4. After a MANAGER pays a junior row, the post-pay read-back and a later `GET /transactions/:id` return
   the row (it is now his sent cash), never a 403 after the commit (Task 4).
5. A MANAGER on a USDT project whose `manager_id` is someone else → not offered, and the API refuses
   with the existing scope error (Task 5).

---

### Task 1: Read scope and read-only projection for a former partner (G1, API)

**Files:**

- Modify: `apps/api/src/finance/manager-money-scope.util.ts` (add `managerReadScope`, `isFormerPartner`)
- Modify: `apps/api/src/finance/transactions.service.ts` (list `managerWhere`, its `managerMoneyScope` call)
- Modify: `apps/api/src/finance/transaction-read.util.ts` (`loadTransactionForViewer` MANAGER branch)
- Modify: `apps/api/src/finance/transaction-mapper.util.ts` (add `mapTxForFormerPartnerHistory`)
- Modify: shared transaction DTO schema (add optional `adminPeriod: boolean`)
- Test: `apps/api/src/finance/manager-money-scope.util.spec.ts`, `apps/api/src/finance/manager-money-read.rbac.integration.spec.ts`, `apps/api/src/finance/transaction-read.manager.unit.spec.ts`

**Interfaces:**

- Produces: `managerReadScope(managerId: string, formerPartner: boolean): SQL` — `managerMoneyScope(managerId)`
  when `formerPartner` is false; otherwise
  `or(managerMoneyScope(managerId), lte(transactions.periodMonth, LEGACY_LAST_PERIOD_MONTH))`.
- Produces: `isFormerPartner(db, userId: string): Promise<boolean>` (one select of `users.adminUntil`
  where `role = 'MANAGER'`).
- Produces: `mapTxForFormerPartnerHistory(tx: TxWithRelations, viewer: SessionUser)` — the `mapTx`
  projection a former ADMIN saw (parties, notes, `txHash`, receipt), plus `adminPeriod: true`. Used only
  when the viewer is a former partner and `tx.periodMonth <= LEGACY_LAST_PERIOD_MONTH`; every other
  MANAGER row keeps `mapTxForManager` (which sets `adminPeriod: false`).

- [ ] **Step 1: Unit test** `managerReadScope` with the existing `compileWhere` helper: `false` compiles to
      exactly the `managerMoneyScope` SQL; `true` adds `period_month <= $n` with param `'2026-11'` OR-ed to it.
- [ ] **Step 2: Integration tests**, seeding a pre-cutoff `ADMIN_TRANSFER` between the ADMIN and partner
      P (MANAGER, `admin_until` set) and a pre-cutoff PENDING SALARY to a junior:
  - `former partner lists and reads a pre-cutoff row with parties` → present, `adminPeriod === true`,
    `senderName` and `receiverName` non-null.
  - `manager without admin_until gets 403 on a pre-cutoff row` → 403 single read, absent from list.
  - `former partner cannot write a pre-cutoff row` → `paySalary`, edit, delete, receipt attach and
    senior-payout settle each answer 403 (existing guards; the test pins them).
- [ ] **Step 3: Run** `pnpm --filter @crm/api test -- manager-money transaction-read` → new tests FAIL.
- [ ] **Step 4: Implement.** `managerReadScope` only in the two read paths; resolve the flag once per
      request. Do not touch `loadManagerRowFacts`, `assertManagerRowInScope`, `managerClaimPredicates`,
      `managerReceiptWriteGuard` or any other write guard.
- [ ] **Step 5: Run** the same command → PASS, non-zero count.
- [ ] **Step 6: Commit** `feat(finance): former partner reads ADMIN-era rows read-only` with `ac_verified:`.

### Task 2: Legacy breakdown in the partner account (G2, API + shared)

**Files:**

- Modify: `packages/shared/src/schemas/finance/partner-accounts.ts` (`partnerAccountSchema`)
- Modify: `apps/api/src/finance/partner-account.ts` (`buildPartnerAccount`)
- Test: `apps/api/src/finance/partner-account.spec.ts`, `apps/api/src/finance/partner-accounts.rbac.integration.spec.ts`

**Interfaces:**

- Produces: `legacyBreakdown: { ownerHoldingUsd: number; partnerHoldingUsd: number; lateRowCount: number } | null`
  on `PartnerAccountDto`. Non-null only inside the existing `target.adminUntil !== null` branch when the
  owner resolved (the two `legacyHolding` reads ran). Refine: `legacyBreakdown !== null ⇒ legacy !== null`.

- [ ] **Step 1: Unit tests**: holdings owner 105 502.22 / partner 100 809.70 → `legacy.usd = 2346.26`,
      `legacyBreakdown = { ownerHoldingUsd: 105502.22, partnerHoldingUsd: 100809.7, lateRowCount: <seeded> }`;
      ambiguous owner (`resolveLegacyOwner` null) → `legacy === null`, `legacyBreakdown === null`;
      manager without `admin_until` → `legacy.usd === 0`, `legacyBreakdown === null`.
- [ ] **Step 2: Integration test**: the 25 % manager on the partner's `GET /partner-accounts/:userId` → 403 (pinned).
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement** from the values `legacyFigure` already gets.
      **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(finance): expose legacy breakdown on partner account`.

### Task 3: Web — earlier-period block, ADMIN-period badge, transfer label (G1/G2 UI)

**Files:**

- Modify: `apps/web/app/routes/_authenticated/stats/components/partner-accounts/ManagerStatsView.tsx`
- Create: `apps/web/app/routes/_authenticated/stats/components/partner-accounts/LegacyBreakdownCard.tsx`
- Modify: `apps/web/app/routes/_authenticated/finance/constants.ts` (`TYPE_LABEL_MESSAGES.ADMIN_TRANSFER`, shared by `TransactionsTable` and `TransactionDetailDialog`)
- Modify: the transaction row (`TransactionRow.tsx`): badge on `adminPeriod`; every row action, `canSettleSeniorPayout` included, off when `adminPeriod`
- Modify: `packages/shared/src/i18n/locales/{uk,en}` catalogs
- Test: colocated `*.test.tsx`
- Design: `docs/design/former-partner-history.md` (Tier 2 conformance note, ui-ux-designer)

**Interfaces:**

- Consumes: `legacyBreakdown` (Task 2), `adminPeriod` (Task 1).

- [ ] **Step 1: Design note** (ui-ux-designer, Tier 2): block under the balance card, badge style from
      existing status badges, four classes.
- [ ] **Step 2: Tests**: `LegacyBreakdownCard` shows owner / partner / half-difference / late-row count;
      hidden when `legacyBreakdown` is null and `legacy` non-null; shows the existing unknown-legacy state
      when `legacy` is null. Row: `adminPeriod` shows the badge and no action buttons. Label: `ADMIN_TRANSFER`
      reads "transfer between partners" (uk + en).
- [ ] **Step 3: Run** `pnpm --filter @crm/web test -- LegacyBreakdownCard TransactionRow` → FAIL.
      **Step 4: Implement** with existing `StatCard` / badge components and Lingui macros.
      **Step 5: Run** → PASS; `pnpm --filter @crm/web typecheck`.
- [ ] **Step 6: Commit** `feat(web): earlier-period block and ADMIN-period badge` with a `vision:` line.

### Task 4: MANAGER pays a post-cutoff junior salary on his live projects (G4)

**Files:**

- Modify: `apps/api/src/finance/manager-money-scope.util.ts` (add `managerJuniorSalaryScope`)
- Modify: `apps/api/src/finance/manager-cash-write.policy.ts` (`ManagerRowFacts`, `isManagerSalaryRow`, `loadManagerRowFacts`, `assertManagerRowInScope`, `assertManagerSalaryPayable`)
- Modify: `apps/api/src/finance/salary-payment.service.ts` (`paySalary` early guard and claim predicates)
- Modify: `apps/api/src/finance/transactions.service.ts` (list) and `apps/api/src/finance/transaction-read.util.ts` (single read)
- Modify: `apps/api/src/finance/transaction-mapper.util.ts` (Pay / receiver-name gating)
- Test: `apps/api/src/finance/manager-cash-write.policy.unit.spec.ts`, `apps/api/src/finance/salary-payment.manager.unit.spec.ts`, new `apps/api/src/finance/salary-payment.manager-junior.rbac.integration.spec.ts`

**Interfaces:**

- Produces: `managerJuniorSalaryScope(managerId: string): SQL` — all of: `type = 'SALARY'`,
  `status = 'PENDING'`, `deleted_at IS NULL`, `period_month > LEGACY_LAST_PERIOD_MONTH`,
  `manager_id IS NULL OR manager_id = managerId`, receiver role `JUNIOR` and not archived, receiver ≠
  manager, and `EXISTS` a `project_members` row of the receiver with `left_at IS NULL` on a project with
  `manager_id = managerId` and `archived_at IS NULL`; the row's own project, when set, not archived.
- Produces: `ManagerRowFacts.juniorOnHisProject: boolean`, computed in SQL by the same `EXISTS`.
- `isManagerSalaryRow` = existing snapshot rule **or** (`type === 'SALARY'` && `juniorOnHisProject` &&
  `managerId ∈ {null, manager}` && period > cutoff && receiver not archived && receiver ≠ manager &&
  (`projectId === null || projectArchivedAt === null`)).
- Every pay-path guard accepts `managerMoneyScope OR managerJuniorSalaryScope` for SALARY:
  `loadManagerRowFacts` WHERE, `assertManagerRowInScope` (SALARY branch), the claim UPDATE in `paySalary`
  (`managerClaimPredicates` / `managerReceiptWriteGuard` OR the junior scope), the list and the single
  read. After pay the row is PAID with `sender_id` = manager, so it stays readable through the existing
  party-cash branch — verify `MANAGER_PARTY_READ_TYPES` covers a SALARY he sent; if not, add
  `type = 'SALARY' AND sender_id = managerId` to the read scope only.

- [ ] **Step 1: Unit tests** (policy): junior on his project, snapshot null, period 2026-12, PENDING →
      payable; snapshot = another manager → not payable; period 2026-11 → not payable (any manager);
      `juniorOnHisProject=false` and snapshot null → not payable; PAID → not payable; row project archived →
      not payable.
- [ ] **Step 2: Integration tests**: MANAGER pays a PENDING junior SALARY (snapshot null) on his live
      project → 200, read-back returns the row, `manager_id` / `manager_share_percent` unchanged; junior with
      `left_at` set → 403; archived project → 403; another manager's junior → 403 and absent from list;
      PAID junior salary of his junior paid by the ADMIN → absent from his list; 2026-11 junior row → 403
      for the former partner too.
- [ ] **Step 3: Run** → FAIL. **Step 4: Implement.** Backdating window, receipt rules and
      `assertManagerCashParty` untouched. **Step 5: Run**
      `pnpm --filter @crm/api test -- salary-payment manager-cash-write manager-money` → PASS.
- [ ] **Step 6: Commit** `feat(finance): manager pays junior salary on his projects`.

### Task 5: MANAGER declares income on his own USDT / drop project (G5)

**Files:**

- Modify: `apps/web/app/routes/_authenticated/finance/components/dialogs/CreateTransactionDialog.tsx` (manager project pool, senior-preview flag)
- Modify: `apps/web/app/routes/_authenticated/finance/components/dialogs/create-transaction/useCreateTransactionMutation.ts` (USDT branch receiver)
- Modify: `ProjectSelectSection.tsx` (stale "USDT excluded" note)
- Test: colocated dialog / mutation tests; `apps/api/src/finance/usdt-income-obligations.integration.spec.ts`

**Interfaces:**

- Consumes: existing `declareUsdtProjectIncome` (no API change).

- [ ] **Step 1: API pin test**: `manager declares on his own USDT project with a drop` → `ADMIN_INCOME`
      receiver = manager, `senior_share_percent = 0`, `drop_share_percent = 5` (project override), exactly one
      `DROP_PENDING_PAYOUT`; fixture sets `manager_id` = manager and `senior_id` ≠ `manager_id` in a second
      case to pin which column the API scopes on. A USDT project with another `manager_id` → existing scope
      refusal. Expected to PASS already; if not, stop and report.
- [ ] **Step 2: Web tests**: for a MANAGER the ADMIN_INCOME pool lists his ACTIVE projects by the column
      the API scopes on (from Step 1), USDT included, and no other manager's project; the USDT branch sends
      `receiverId = user.id`; the obligation preview shows the drop cut and no bogus senior cut.
- [ ] **Step 3: Run** → web tests FAIL. **Step 4: Implement**: drop the `paymentType !== 'USDT'` filter for
      MANAGER, filter by the API's scope column and ACTIVE status, send his id as receiver, fix the senior
      preview flag and the stale comments. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `fix(web): manager can declare income on his USDT project`.

---

## Delivery

One PR, tasks in order 1 → 5 (Task 3 needs 1–2; Task 4 extends the read paths Task 1 touches). Reviews:
code-reviewer, security-reviewer (mandatory), spec-reviewer, copy-reviewer (new strings), ui-ux-designer
Mode B fidelity on four classes. Merge only on the owner's explicit "merge".
