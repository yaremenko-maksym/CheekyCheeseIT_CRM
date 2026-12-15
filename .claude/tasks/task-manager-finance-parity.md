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

## Design tier: 3

Tier-3 conformance note (planner): only new options inside existing `Select` controls and one
existing scope control reused for a MANAGER; no new screen, layout or token. Owner standing
decision 2026-11-14: findings + default review only, no UI scoring before the redesign.

## Planner design (stage planner, binding for every leaf)

Names and shapes below are fixed. A leaf that needs a different one stops and reports.

- **D-ERR.** New 403 code `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` (no params). en fallback:
  "The paying or receiving party must be you or an active partner (ADMIN)." uk: "Стороною платежу
  може бути лише ви або активний партнер (ADMIN)." The old `FINANCE_MANAGER_CASH_PARTY_NOT_SELF`
  stays and stays in use for the cash handover sender (self-only, unchanged).
- **D-SQL.** `allowedCashPartySql(actorId: string, partyId: string | SQL): SQL<boolean>` in
  `manager-cash-write.policy.ts` = `EXISTS (SELECT 1 FROM users cp WHERE cp.id = <partyId> AND
(cp.id = <actorId> OR (cp.role = 'ADMIN' AND cp.archived_at IS NULL AND cp.admin_until IS NULL)))`.
  "Allowed party" everywhere means exactly this predicate.
- **D-ASSERT.** `assertCashPartyAllowed(conn, actorId: string, partyId: string): Promise<void>`:
  role-agnostic, runs `SELECT allowedCashPartySql(...)` on `conn` (pass the write transaction when
  one exists), throws 403 `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` when false.
  `assertManagerCashPartyAllowed(conn, user, partyId)`: returns at once unless `user.role ===
'MANAGER'`, else `assertCashPartyAllowed(conn, user.id, partyId)`. Plain read, no row lock (no new
  lock order). `assertManagerCashParty` (sync, self-only) stays for the handover.
- **D-SETTLE.** `assertManagerSettleRequest` keeps the ADMIN_PERSONAL requirement and the tx-date
  rule; it no longer checks the party. The settle service checks the party itself with
  `assertManagerCashPartyAllowed` and re-asserts it in its claim UPDATE (`allowedCashPartySql`).
- **D-PAYER.** Payer / recipient checks in salary pay, pending settle and payout confirm become:
  MANAGER actor: `assertManagerCashPartyAllowed` + the row must exist (self or allowed ADMIN);
  ADMIN actor: unchanged (`payer.role === 'ADMIN'`, existing error codes). This closes the latent
  `payer.role !== 'ADMIN' && actor.role !== 'MANAGER'` bypass.
- **D-CLAIM.** For a MANAGER, the salary pay claim UPDATE and the settle claim UPDATE carry
  `allowedCashPartySql(currentUser.id, payerId)` among their predicates. On 0 rows the failure
  explainer re-reads the party and throws 403 `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` when the party
  is the cause.
- **D-AUDIT.** A MANAGER salary pay writes its PAY audit entry inside the flip transaction (as the
  keepReceipt path already does), with `metadata.payingManagerId = currentUser.id` (the manager, also
  under impersonation), and skips the post-commit best-effort insert. Settle PAY entries get the same
  metadata key when the actor is a MANAGER.
- **D-READ.** `managerReadScope(managerId, formerPartner)` gains one OR branch: `type = 'SALARY' AND
period_month > LEGACY_LAST_PERIOD_MONTH AND EXISTS (SELECT 1 FROM transaction_audit_log pm WHERE
pm.target_id = transactions.id AND pm.action = 'PAY' AND pm.metadata->>'payingManagerId' =
<managerId>)`. Nothing else widens.
- **D-RECEIPT.** `isManagerOwnReceipt`: for a PAID pay-writes row,
  `linkWriterIsHim = row.senderId === managerId || (row.paidByHim === true &&
row.receiptAttachActorId === managerId)`, where `paidByHim` = `managerPaidRowSql(managerId)` (the
  row carries his in-tx PAY entry, `metadata.payingManagerId`). Amended after leaf F: the first
  form reversed the fix round 5 SO-1 pin (his older ATTACH vouching for a settle's identical
  receipt); the PAY-entry condition keeps SO-1 green.
- **D-EXP-SCHEMA.** `createExpenseSchema` gains `payerAdminId: z.string().uuid().optional()`; a
  refine rejects it with `fundingSource === 'COMPANY_ACCOUNT'` (issue path `['payerAdminId']`).
- **D-EXP.** Expense create: MANAGER may use `expenseScope` PROJECT, or MANAGER_SETTLEMENT only with
  `managerId === currentUser.id`; GENERAL and COMPANY_ACCOUNT stay 403 ADMIN-only. `senderId =
payerAdminId ?? currentUser.id`; a supplied `payerAdminId` is checked with
  `assertCashPartyAllowed(tx, currentUser.id, payerAdminId)` for every cash-writer role.
- **D-INCOME.** `createAdminIncome`: a MANAGER may name himself or an allowed ADMIN as receiver
  (the existing locked `resolveNamedIncomeReceiver` path; add the `admin_until IS NULL` +
  `archived_at IS NULL` rule for a MANAGER actor). COMPANY sentinel stays ADMIN-only.
  `declareUsdtProjectIncome` keeps its #1639 self-only receiver pin (reported conflict with D2).
- **D-PAYOUT.** `confirmPayout`: MANAGER recipient = self or allowed ADMIN (check inside the write
  transaction when one exists).
- **D-API.** `GET /api/finance/cash-parties`, `@Roles('ADMIN', 'MANAGER')`, returns
  `CashParty[] = { id: string(uuid), displayName: string }[]`: users with `role = 'ADMIN' AND
archived_at IS NULL AND admin_until IS NULL`, ordered by `displayName`. Shared schema
  `cashPartySchema` / `cashPartiesResponseSchema` in `packages/shared/src/schemas/finance/cash-parties.ts`.
- **D-WEB.** Party pickers for a MANAGER: "Me" (his own id) first, then the ADMINs from
  `/finance/cash-parties` (excluding himself). MANAGER_SETTLEMENT expense locks `managerId` to him.
  "Paid by" display keeps the existing masking (an ADMIN party shows as the company).

## Assumptions

- A1: new code `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` rather than re-wording `..._NOT_SELF`, since
  the handover keeps the self-only rule and its message.
- A1: "active ADMIN" = `role = 'ADMIN' AND archived_at IS NULL AND admin_until IS NULL`.
- A1: ADMIN actors keep their existing payer rules on old paths; the new expense `payerAdminId` field
  applies the allowed-party rule to every cash writer; a request without it is unchanged.
- A1: read-back of a null-snapshot junior salary he paid with an ADMIN payer goes through the PAY
  audit entry (`payingManagerId`), not a widened status/period scope.
- A1: "paid by" display keeps the existing counterparty masking.
- A1: `ConfirmPayoutDialog` reads its ADMIN list from `/finance/cash-parties` for every role
  instead of the hard-coded two partners (one code path for ADMIN and MANAGER).
- A1: `declareUsdtProjectIncome` keeps the #1639 self-only receiver pin (D2 conflict, reported).
- A1: `isManagerOwnReceipt` (D-RECEIPT) vouches for an ADMIN-paid row's receipt only through his
  in-tx PAY entry (`managerPaidRowSql`); flipping the fix round 5 SO-1 pin was rejected.

## Stage status (stage planner, 2026-12-15)

- Integrated: leaves E, W1, W2, F, S1, I1, I2, S2, C, X, T (+ planner fixes for D-RECEIPT, the roles
  sweep descriptions and the shared `/finance/cash-parties` E2E mock).
- Verified: manager cash integration specs on a scratch DB (9 files, 160 passed, 0 skipped); full
  typecheck and lint; `manager-cash-writes` and `phase8-payout-company` E2E on the production build;
  dialog vision capture at 320 / 768 / 1024 / 1440 (findings only; `ConfirmPayoutDialog` not
  captured, so AC10 is partial there). The 9 integration files that fail on an unseeded scratch DB
  pass on a CI-prepared one (db:push + db:seed + the `ci.yml` fixtures): 9 files, 156 passed.

## Open owner questions

- AC6 (money, not an A1): ADMIN-party rows move the ADMIN's holding and never the manager's
  (`computeHolding` keys on sender/receiver; pinned in `holding.spec.ts`). `getAdminBalance` has no
  SALARY bucket, so a salary a MANAGER pays from an ADMIN's account does not move that ADMIN's admin
  balance, the same as an ADMIN paying salary today. Should it? Not changed here.
- `declareUsdtProjectIncome` self-only receiver pin (#1639) vs D2.

## Out of scope

- Removing the company account (separate task, after this one merges).
- Changing salary receiver scope (D1).
