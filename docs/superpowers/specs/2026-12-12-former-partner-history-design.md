# Former partner: ADMIN-era history, salary pay, drop-project income — design

Status: draft for owner approval (2026-12-12). Extends `2026-11-27-manager-role-design.md`.

## 1. Intent

Kostya was an ADMIN partner until 2026-11-30 (`users.admin_until`) and is a MANAGER since 2026-12-01.
The owner wants three things back that the role change took away:

1. Kostya sees the transaction history of the period when he was an ADMIN, and his stats include it.
2. A manager pays junior salaries.
3. Kostya declares the client income of GamingTec himself, as he did before (Aug–Nov 2026 rows were
   created by him).

## 2. Goals

- G1. A **former partner** (a MANAGER with `admin_until` set) reads every transaction with
  `period_month <= LEGACY_LAST_PERIOD_MONTH`, read-only, in the same list he uses today.
- G2. His `/stats` shows the earlier period: the legacy figure **with its breakdown** (owner HOLDING,
  his HOLDING, half the difference, late rows), next to the current balance.
- G3. ~~Project figures with pre-cutoff history~~ — dropped, see §5.2.
- G4. A MANAGER pays a PENDING post-cutoff JUNIOR salary when the junior is an active member of at least
  one of his live projects and the row's snapshot is null or his.
- G5. On a manager-owned project with a drop (GamingTec), the manager declares income; the income row
  snapshots the drop share and books the drop IOU, so the company take is `gross × (1 − drop%)`.

## 3. Non-goals / anti-goals

- **No change to any balance.** The pre-cutoff period stays the 50/50 partnership: legacy figure
  `(HOLDING(owner) − HOLDING(Kostya)) / 2` (owner decision 2026-12-12, option A). Old rows are never
  re-read through the manager profit layer.
- **No rewrite of prod rows.** Old `ADMIN_TRANSFER` / `ADMIN_INCOME` rows keep their types (author's
  call, see §6). The legacy figure reads exactly these types.
- No write access to pre-cutoff rows for a manager (read-only archive).
- Nothing changes for a manager without `admin_until` (the 25 % manager): no legacy history.
- Anti-goal: a manager's pay of a pre-cutoff salary landing in no figure. A pre-cutoff row a
  non-former-partner pays would leave his `in hand` untouched (period ≤ 2026-11) — money lost.

## 4. Current state (facts, prod `a5b3914`)

- `managerMoneyScope` (`finance/manager-money-scope.util.ts`) ANDs every manager money read with
  `period_month > LEGACY_LAST_PERIOD_MONTH`, so his ADMIN-era rows are hidden by construction.
- `ManagerStatsView` shows one balance card; the legacy figure is inside `balance`, not shown.
- `assertManagerSalaryPayable` → `isManagerSalaryRow`: a manager pays only SALARY rows whose
  `manager_id` snapshot is him and whose period is after the cutoff. The November junior salary
  (26 437 UAH, PENDING, no snapshot) is payable by ADMIN only.
- `admin-income.service.ts` refuses ADMIN_INCOME on any project with a drop
  (`FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN`, PR 5b): that path books no drop cut. GamingTec has a
  drop and `senior_id = manager_id = Kostya`; before the cutoff Kostya booked its income as
  `ADMIN_INCOME` (receiver Kostya) and the drop share as separate `PAYOUT_DROP` rows.

## 5. Design

### 5.1 History read (G1)

- A new read-only predicate `managerReadScope(managerId, formerPartner)` = `managerMoneyScope(managerId)`
  OR, only when the manager is a former partner, `period_month <= LEGACY_LAST_PERIOD_MONTH` (all rows,
  any type, any party — everything he saw as an ADMIN). Only the list and single-row reads use it;
  `managerMoneyScope` itself is unchanged because write paths share it. The flag is read server-side from `users.admin_until IS NOT NULL` of the actor, never from
  the request.
- A pre-cutoff row is shown with its parties, notes and receipt as he saw them as an ADMIN (not the
  masked MANAGER projection), and with no action affordance.
- Late rows (period ≤ 2026-11, booked or dated from 2026-12-01) are included: they move his legacy
  figure, so he must see them.
- Every write path keeps its own post-cutoff guard; tests prove a former partner cannot pay, edit,
  delete or attach to a pre-cutoff row through any manager write.
- The web list marks pre-cutoff rows with an "ADMIN period" badge and labels `ADMIN_TRANSFER` as a
  transfer between partners.

### 5.2 Stats (G2, G3)

- `PartnerAccountDto` adds a `legacyBreakdown` (owner HOLDING, partner HOLDING, figure, late-row count)
  for the former partner's own account and for ADMIN. Figures come from the existing
  `computeLegacyHolding` read; no new formula.
- `ManagerStatsView` adds an "Earlier period (until 30.11)" block under the balance card.
- G3 is dropped for now (author's call): no project net-profit surface exists for a manager today
  (`readProjectNetProfit` has no caller), so there is nothing to extend; his pre-cutoff project rows
  are visible through G1.

### 5.3 Junior salary pay (G4)

A MANAGER may pay a PENDING SALARY row when all hold:

- receiver role is `JUNIOR`, and the junior is an active member (`project_members.left_at IS NULL`) of
  at least one live project whose `manager_id` is this manager;
- the row's manager snapshot is null or is this manager (never another manager's row);
- period after the cutoff;
- the existing checks (backdating window, receipt rules, self-pay, pay-from-own-pocket) stay.

Pre-cutoff junior salaries stay ADMIN-paid (author's call after review, 2026-12-12): whoever of the two
partners pays one, the legacy figure `(owner − partner) / 2` splits it in half, so the money is right
either way, and no MANAGER write ever reaches a pre-cutoff row.

The row's manager snapshot (profit attribution) is not changed by who pays.

### 5.4 Drop-project income (G5)

Root cause (found 2026-12-12): GamingTec is a `USDT` project, and Kostya declared its income
Aug–Nov through `declareUsdtProjectIncome` (etherscan receipts). That API path already accepts a
MANAGER (receiver pinned to himself) and books the drop IOU through `bookCompanyObligations`. The web
dialog hides it: a MANAGER's ADMIN_INCOME project pool drops every USDT project
(`CreateTransactionDialog.tsx`, `adminOwnProjects.filter((p) => p.paymentType !== 'USDT')`).

Fix: a MANAGER's pool is his own projects including USDT ones; a USDT project routes to the USDT
declaration (explorer receipt), as for an ADMIN. An integration test pins the API result on a
manager-owned USDT project with a drop: `ADMIN_INCOME` receiver = manager,
`senior_share_percent = 0`, `drop_share_percent` = the resolved drop share, one
`DROP_PENDING_PAYOUT` to the drop. The refusal in `createAdminIncome` for drop projects stays.

## 6. Approaches

- **A — read-only archive + legacy breakdown (chosen by the owner).** Balances unchanged; small
  read-scope change.
- B — re-run the old period through the manager profit layer. Rejected: changes the agreed 50/50
  split (he would get 50 % of his 4 projects only).
- Re-typing old rows into new types (owner's first idea): author's call **not** to do it. It rewrites
  ~30 prod money rows that the legacy figure reads, for a result labels give for free. The owner can
  overrule; then it becomes a separate, audited data migration.

## 7. Constraints

Critical zone (finance + RBAC): security-reviewer mandatory; integration tests on `crm_qa` assert the
403/404 for every write on pre-cutoff rows and for the 25 % manager's history read. UI: design gate
Tier 2 for the stats block and the badge, four device classes.

## 8. Resolved owner question

GamingTec drop payments Aug–Nov 2026 were created by Kostya with the sender set to the owner. Owner
answer 2026-12-12: the owner paid the drop; the client money came to Kostya (booked as `ADMIN_INCOME`,
receiver Kostya). The rows are correct; no data fix. From 2026-12 the drop IOU (§5.4) may be settled
by the owner (ADMIN) or by Kostya, whoever pays.

## 9. Left to the builder

PR split, exact DTO field names, badge copy (uk/en via Lingui), and which project-figure surfaces
exist for a manager today.
