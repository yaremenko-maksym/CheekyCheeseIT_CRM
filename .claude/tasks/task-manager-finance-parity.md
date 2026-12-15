# Task: MANAGER finance parity in his scope (payer/receiver may be an ADMIN)

Owner request 2026-12-15: a MANAGER pays salaries to his people and may record that the salary was
paid by the owner (an ADMIN, "cheekycheeseit"); a MANAGER declares finance like an ADMIN, inside his scope.

Critical zone (finance + RBAC, `contracts.md` §2.1): security-reviewer mandatory.

## Owner decisions (2026-12-15, chat)

- D1 Salary scope unchanged: rows with his own post-cutoff manager snapshot + post-cutoff JUNIOR
  salaries in `managerJuniorSalaryScope`. No new receivers.
- D2 Payer/receiver party: a MANAGER may name **himself or any ADMIN** as the personal-account party.
  Written as `ADMIN_PERSONAL`, `senderId` / `receiverId` = that ADMIN; the ADMIN's holding moves.
- D3 "Like an ADMIN, in his scope": lift the party-is-self rule on every manager cash write path
  (salary pay, admin income declare + update, expense sender, pending settle `payerAdminId`, payout
  confirmation recipient). Rows stay inside his scope (his projects / his snapshot).
- D4 Expenses: PROJECT (as today) + **MANAGER_SETTLEMENT only with `managerId` = himself**.
  GENERAL stays ADMIN-only.
- D5 Stay ADMIN-only: `COMPANY_ACCOUNT` funding/receiver (whole company account will be removed in a
  separate task), validate, admin-edit, delete/restore, manual-confirm, salary-month backfill.
- Keep the #1639 USDT-project receiver pin unless it conflicts with D2 (then report, do not change).

## Acceptance criteria

1. `assertManagerCashParty` semantics replaced **per call site** (not silently inside the shared
   function for all): allowed party = the MANAGER himself, or a user with `role = 'ADMIN'` that is
   active (not archived) and is NOT a former partner (`users.admin_until IS NULL`). Anything else ->
   403 `FINANCE_MANAGER_CASH_PARTY_NOT_SELF` (or a new, clearer code with uk + en text — planner A1).
   Call sites: `salary-payment.service.ts` (paySalary), `admin-income.service.ts` (declare + update),
   `transaction-entry.service.ts` (expense senderId), `manager-cash-write.policy.ts`
   (`assertManagerSettleRequest`), `payout-confirmation.service.ts` (recipientAdminId).
2. Latent bypass closed: every `payer.role !== 'ADMIN' && actor.role !== 'MANAGER'` style check
   (salary-payment.service.ts paySalary, pending-settlement.service.ts settle, and any sibling) becomes
   "payer is the actor himself, or an active non-former-partner ADMIN". A MANAGER naming a SENIOR /
   JUNIOR / HR / DROP / another MANAGER as payer -> refused, row + journal unchanged.
3. Expense: MANAGER may book `expenseScope = 'MANAGER_SETTLEMENT'` only with `managerId === himself`;
   GENERAL and `COMPANY_ACCOUNT` funding still 403 `FINANCE_MANAGER_CASH_ADMIN_ONLY`.
4. Receipt: when a MANAGER pays with an ADMIN as payer, the mandatory-receipt rule applies exactly as
   for an ADMIN pay (the `managerPayKeepsReceipt` exception stays only for its existing case).
5. Read-back: a row he paid/declared with an ADMIN party stays visible in his transactions list, the
   single read, and `getSalaryParts` (the duplicate-part warning must not go blind — I2 double-pay risk
   from #1639). Fix `managerReadScope` / related predicates if they key on `sender = him`.
6. Balances: an ADMIN-paid row debits the ADMIN's holding / partner account and does NOT credit the
   manager as having fronted cash. Verify every balance / partner-account / manager-balance formula that
   keys on `senderId` / `receiverId`; add unit cases.
7. Audit: the audit log / `createdBy` records the MANAGER as actor when the party is an ADMIN.
8. Web: manager dialogs (PaySalaryDialog, income declare, expense, settle, payout confirmation) show a
   payer/receiver picker: "Me" + active ADMIN list (id + displayName only). If the ADMIN list endpoint is
   not readable by MANAGER, expose a minimal one (id + displayName, active non-former-partner ADMINs).
   MANAGER_SETTLEMENT scope option appears for a MANAGER, prefilled/locked to himself. uk + en via Lingui.
   What a MANAGER sees as the party on his own row ("paid by <ADMIN>") — planner A1, record it.
9. Tests:
   - Unit tests for every changed guard and balance formula.
   - Integration RBAC specs on a **scratch DB, executed** (inline `DATABASE_URL=...crm_qa_<name>`,
     non-zero case count in the report; "written, not run" is NOT acceptable here). Allowed cases:
     MANAGER pays his junior salary with ADMIN payer (read-back + ADMIN holding moved); income declare
     with ADMIN receiver; expense with ADMIN sender; MANAGER_SETTLEMENT on himself; settle with ADMIN payer.
     Denials, each asserting row + journal unchanged: non-ADMIN payer, archived ADMIN, former partner
     (`admin_until` set), another MANAGER as party, MANAGER_SETTLEMENT for another manager, GENERAL,
     COMPANY_ACCOUNT, salary row outside his scope.
   - E2E (`apps/e2e`) for the manager pay-salary-with-ADMIN-payer golden path, run locally.
10. `pnpm typecheck && pnpm lint && pnpm test` green; Playwright vision check of changed dialogs at
    320 / 768 / 1024 / 1440.

## Concurrency design

- Salary pay keeps its compare-and-set claim (PENDING -> PAID in one UPDATE with the scope predicate);
  the payer validation (role/active/admin_until) is read **inside the same transaction** that writes, or
  re-asserted in the UPDATE predicate, so an ADMIN archived/demoted between check and write is refused.
- No new lock order. Lock-order LOW/MED findings without data loss -> backlog (owner rule 2026-12-02).

## Assumptions

(planner adds A1 lines here and in the PR body)

## Out of scope

- Removing the company account (separate task, after this one merges).
- Changing salary receiver scope (D1).
