# Task: MANAGER finance parity in his scope (payer/receiver may be an ADMIN)

Owner request 2026-12-15: a MANAGER pays salaries to his people and may record that the salary was
paid by the owner (an ADMIN, "cheekycheeseit"); a MANAGER declares finance like an ADMIN, inside his scope.

Critical zone (finance + RBAC, `contracts.md` §2.1): security-reviewer mandatory.

## Owner decisions (2026-12-15, chat)

- D1 Salary scope unchanged: rows with his own post-cutoff manager snapshot + post-cutoff JUNIOR
  salaries in `managerJuniorSalaryScope`. No new receivers.
  **Superseded 2026-12-20** by `task-manager-any-employee-salary.md`: he creates and pays the salary
  of any active JUNIOR or HR except himself.
- D2 Payer/receiver party: a MANAGER may name **himself or any ADMIN** as the personal-account party.
  Written as `ADMIN_PERSONAL`, `senderId` / `receiverId` = that ADMIN; the ADMIN's holding moves.
- D3 "Like an ADMIN, in his scope": lift the party-is-self rule on every manager cash write path
  (salary pay, admin income declare + update, expense sender, pending settle `payerAdminId`, payout
  confirmation recipient). Rows stay inside his scope (his projects / his snapshot).
- D4 Expenses: PROJECT (as today) + **MANAGER_SETTLEMENT only with `managerId` = himself**.
  GENERAL stays ADMIN-only.
- D5 Stay ADMIN-only: `COMPANY_ACCOUNT` funding/receiver (whole company account will be removed in a
  separate task), validate, admin-edit, delete/restore, manual-confirm, salary-month backfill.
- ~~Keep the #1639 USDT-project receiver pin~~ — superseded by owner decision 2026-12-15 (fix round 1):
  the USDT project income receiver of a MANAGER may be himself or an allowed ADMIN.
- Owner decision 2026-12-15 (fix round 1, SP-5): the project has a single ADMIN. The expense
  `payerAdminId` is MANAGER-only; an ADMIN actor always sends from himself (BIZ-06 kept).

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

- Salary pay and pending settle keep their compare-and-set claim (one UPDATE with the scope
  predicate) and re-assert the party in that UPDATE (`allowedCashPartySql`), so an ADMIN archived /
  demoted between check and write is refused. Income reads the named receiver `FOR SHARE`.
- **MFP-CONC-1 (accepted best-effort, backlog 538):** payout confirmation and the expense with a named
  payer read the party with a plain READ COMMITTED read on the write transaction, no lock and no
  predicate on the insert. An ADMIN demoted / archived after that read and before commit is still
  named on the row. Impact none (the money moved while he was a partner); accepted then under the
  2026-12-01 stop rule (SR-L-1 / CR-L-3, PR #1640), repealed 2026-12-27: now ordinary open work.
- No new lock order. Lock-order LOW/MED findings are fixed like any other (owner decision 2026-12-27 replaces the
  2026-12-02 backlog rule).

## Design tier: 3

Tier-3 conformance note (planner): only new options inside existing `Select` controls and one
existing scope control reused for a MANAGER; no new screen, layout or token. Owner standing
decision 2026-11-14: findings + default review only, no UI scoring before the redesign.

## Planner design (stage planner, binding for every leaf)

Names and shapes below are fixed. A leaf that needs a different one stops and reports.

- **D-ERR.** New 403 code `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` (no params). en (fix round 1):
  "The payer or recipient must be you or an active partner (ADMIN)." uk: "Платником або
  отримувачем можете бути лише ви або активний партнер (ADMIN)." The old
  `FINANCE_MANAGER_CASH_PARTY_NOT_SELF` stays and stays in use for the cash handover sender
  (self-only, unchanged). Fix round 1: new 403 code `FINANCE_EXPENSE_PAYER_MUST_BE_SELF` (no params)
  for an ADMIN expense naming another payer; en "A partner (ADMIN) records only expenses paid from
  their own account." uk "Партнер (ADMIN) записує лише витрати, оплачені з власного рахунку."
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
payerAdminId ?? currentUser.id`. MANAGER: a supplied `payerAdminId` is checked with
  `assertCashPartyAllowed(tx, currentUser.id, payerAdminId)`. ADMIN (fix round 1, SP-5): a
  `payerAdminId` other than his own id is 403 `FINANCE_EXPENSE_PAYER_MUST_BE_SELF`, among the
  pre-replay checks. The replay compares `senderId` (`isCompanyFunded ? null : payerAdminId ??
currentUser.id`): same key, other payer -> 409 `INTENT_MISMATCH`.
- **D-INCOME.** `createAdminIncome`: a MANAGER may name himself or an allowed ADMIN as receiver
  (the existing locked `resolveNamedIncomeReceiver` path; add the `admin_until IS NULL` +
  `archived_at IS NULL` rule for a MANAGER actor). COMPANY sentinel stays ADMIN-only.
  Fix round 1 (owner decision 2026-12-15): `declareUsdtProjectIncome` drops the #1639 self-only
  pin. A MANAGER naming himself takes the self path (no named check); naming anyone else goes
  through `checkNamedIncomeReceiver` (MANAGER branch: active non-former ADMIN, else 403
  `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED`) and the locked `resolveNamedIncomeReceiver` re-check,
  as in `createAdminIncome`. Its replay compares the receiver: submitted `receiverId` (COMPANY
  sentinel -> the caller) and `fundingSource` (COMPANY sentinel -> `COMPANY_ACCOUNT`, else null)
  against the row; a mismatch is 409 `INTENT_MISMATCH` for every actor. Other fields keep the
  BIZ-19 silent replay.
- **D-PAYOUT.** `confirmPayout`: MANAGER recipient = self or allowed ADMIN. Fix round 1: for a
  MANAGER the party check runs before the recipient existence lookup (unknown id -> 403
  `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED`, not 400), and again inside the write transaction.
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
- Owner decision 2026-12-15: ADMIN actors keep their existing payer rules; the expense
  `payerAdminId` is MANAGER-only (an ADMIN naming anyone but himself -> 403); a request without it is
  unchanged.
- A1 (fix round 1): the ADMIN refusal gets its own code `FINANCE_EXPENSE_PAYER_MUST_BE_SELF`; the
  NOT_ALLOWED text ("you or an active partner") would be false for an ADMIN.
- A1 (fix round 1): the MANAGER USDT receiver check reuses the locked `namedIncomeReceiver` path
  (same predicate as `allowedCashPartySql`, read `FOR SHARE`) instead of a separate
  `assertCashPartyAllowed` call.
- A1 (fix round 1): the USDT income replay compares only the party (receiver + fundingSource); this
  changes the BIZ-19 silent replay for ADMIN too, for that field only.
- A1: read-back of a null-snapshot junior salary he paid with an ADMIN payer goes through the PAY
  audit entry (`payingManagerId`), not a widened status/period scope.
- A1: "paid by" display keeps the existing counterparty masking.
- A1: `ConfirmPayoutDialog` reads its ADMIN list from `/finance/cash-parties` for every role
  instead of the hard-coded two partners (one code path for ADMIN and MANAGER).
- Owner decision 2026-12-15: `declareUsdtProjectIncome` drops the #1639 self-only receiver pin.
- A1: `isManagerOwnReceipt` (D-RECEIPT) vouches for an ADMIN-paid row's receipt only through his
  in-tx PAY entry (`managerPaidRowSql`); flipping the fix round 5 SO-1 pin was rejected.

## Stage status (stage planner, 2026-12-15)

- Integrated: leaves E, W1, W2, F, S1, I1, I2, S2, C, X, T (+ planner fixes for D-RECEIPT, the roles
  sweep descriptions and the shared `/finance/cash-parties` E2E mock).
- Verified: manager cash integration specs on a scratch DB (9 files, 160 passed, 0 skipped); full
  typecheck and lint; `manager-cash-writes` and `phase8-payout-company` E2E on the production build;
  dialog vision capture at 320 / 768 / 1024 / 1440 (findings only; `ConfirmPayoutDialog` was
  captured in fix round 1, item 9). The 9 integration files that fail on an unseeded scratch DB
  pass on a CI-prepared one (db:push + db:seed + the `ci.yml` fixtures): 9 files, 156 passed.

## Open owner questions

- AC6 (money, not an A1): ADMIN-party rows move the ADMIN's holding and never the manager's
  (`computeHolding` keys on sender/receiver; pinned in `holding.spec.ts`). `getAdminBalance` has no
  SALARY bucket, so a salary a MANAGER pays from an ADMIN's account does not move that ADMIN's admin
  balance, the same as an ADMIN paying salary today. Answered 2026-12-15: accepted as is.
- ~~`declareUsdtProjectIncome` self-only receiver pin (#1639) vs D2~~ — answered 2026-12-15: pin removed.

## Out of scope

- Removing the company account (separate task, after this one merges).
- Changing salary receiver scope (D1). Done later, see the note on D1.

## Fix round 1 (PR #1640 reviews 6346944229 / 6346948017 / 6347079023, 2026-12-15)

Owner decisions 2026-12-15 (chat, via Master): SP-5 `payerAdminId` is MANAGER-only; D2 override:
the USDT project income receiver may be an allowed ADMIN.

1. CR-H-1: both mutation gates green. Shared: kill `cashPartySchema` -> `z.object({})` and the
   `income.ts` refine `code` / `message` survivors. API: kill the six survivors
   (`admin-income.service.ts` MANAGER branch, `manager-cash-write.policy.ts` `managerPaidRowSql`,
   `pending-settlement.service.ts` `payer !== undefined`, `salary-payment.service.ts` `senderId !== null`
   and the D-CLAIM `{ actorId, partyId }` args, `transaction-entry.service.ts` MANAGER_SETTLEMENT
   branch) with unit cases, or remove a genuinely redundant condition with a written reason. Report
   the JSON report scores of the shared, API and web gates.
2. SR-M-1 / CR-M-1: `senderId` joins `SubmittedTransaction` and `UUID_COLUMNS`
   (`transaction-create-replay.ts`); the expense replay passes
   `senderId: isCompanyFunded ? null : (data.payerAdminId ?? currentUser.id)`. Same key, other payer
   -> 409 `INTENT_MISMATCH` (unit test). Audit the other replay paths that take a client-chosen party
   (salary pay, income, settle, payout confirm); fix any gap the same way, with a test.
3. SP-5 (owner decision 2026-12-15): `payerAdminId` on an expense is MANAGER-only. An ADMIN actor
   always sends from himself (BIZ-06): an ADMIN passing a `payerAdminId` other than his own id -> 403
   (refusal, consistent with `createAdminTransfer`). Tests for both actors. The A1 line is replaced.
4. D2 override (owner decision 2026-12-15): the #1639 self-pin on the MANAGER USDT project income
   receiver is removed. Receiver = himself or an allowed ADMIN via `assertCashPartyAllowed`, like other
   income. Shared schema + API + web picker + unit and integration tests (allowed ADMIN ok; another
   MANAGER / archived ADMIN / former partner / SENIOR -> 403).
5. Payout confirm: a MANAGER naming an unknown recipient gets 403
   `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` (party check before the existence lookup), not 400
   `FINANCE_RECIPIENT_ADMIN_NOT_FOUND`. ADMIN behaviour unchanged. Test.
6. SP-1 / CR-M-2: `REFUSED_PARTIES` in `manager-finance-parity.rbac.integration.spec.ts` gains
   another MANAGER and one of JUNIOR / HR / DROP, across all integration paths.
7. SP-2: the salary-pay integration case asserts the ADMIN's holding moved and the manager's did not.
   SP-4: the paid row is read back through `getSalaryParts` as the MANAGER and is visible.
8. CR-L-2: `ConfirmPayoutDialog` shows an inline error with retry (Lingui uk + en) when
   `GET /finance/cash-parties` fails or returns nothing. Unit test.
9. SP-3 / AC10: vision check of `ConfirmPayoutDialog` and the `CreateTransactionDialog` payer field at
   320 / 768 / 1024 / 1440; screenshots attached to the PR.
10. Copy: uk msgstr of the NOT_ALLOWED message keeps "or receiving" («Платником або отримувачем можете
    бути лише ви або активний партнер (ADMIN).»); en "Paid by" -> "Who paid"; en "Expense from a
    project or without one"; en "The payer or recipient must be you or an active partner (ADMIN)."
11. SR-L-1 / CR-L-3: the concurrency-window entry gets an id and a backlog item; the task file's
    Concurrency design matches it. CR-L-1: backlog item to decompose `salary-payment.service.ts`,
    `CreateTransactionDialog.tsx`, `transactions.service.ts`.
12. One PR comment answering SP-1..6, SR-M-1, SR-L-1, CR-H-1, CR-M-1/2, CR-L-1/2/3. SP-6: accepted,
    consistent with the single-ADMIN decision.

Verification: typecheck, lint, unit (api/web/shared) with non-zero counts; the full API integration
suite on a CI-prepared scratch DB; finance E2E locally; mutation gate report scores.

### Fix round 1 status (2026-12-15)

Items 2-12 done; item 1 done for the shared and API gates, the web gate awaits CI.

- Item 1: un-narrowed `mutation-gate --changed` locally: `@crm/shared` 24 killed / 0 survived
  (score 100), `@crm/api` 220 killed / 0 survived (score 100). `@crm/web`: the CI run on the
  previous head reported 14 survived + 2 no-coverage; leaf G adds unit cases for all 16 (each
  hand-applied mutant turns a test red) and makes `ExpenseScopeFields` `setPayerId` required. The
  local web gate cannot finish its dry run under the machine load, so the web score is read from
  the CI `Mutation Gate (@crm/web)` check on this head.
- Item 2: expense replay compares `senderId`; the other client-chosen-party replay paths audited
  (USDT income replay now compares receiver and funding source; salary pay, settle and payout
  confirm are claim-based compare-and-set updates, so a replay cannot change the party).
- Items 3-5: owner decisions SP-5 and D2 implemented; payout confirm checks the MANAGER party
  before the recipient existence lookup.
- Items 6-7: parity integration spec refuses another MANAGER and a JUNIOR / HR / DROP party,
  asserts the ADMIN holding moved, and reads the paid row back through `getSalaryParts`.
- Item 8: `ConfirmPayoutDialog` inline error with retry and empty state, unit-tested.
- Item 9: vision at 320 / 768 / 1024 / 1440, screenshots linked in the PR.
- Items 10-11: copy fixes compiled; backlog 538 (MFP-CONC-1) and 539 (decomposition).
- Item 12: one PR comment answers every finding.
- ~~Open owner question (A2): a MANAGER has no web entry point to `ConfirmPayoutDialog`~~ —
  answered 2026-12-15: the MANAGER gets the confirm-payout button (Add-on below).

## Add-on (owner 2026-12-15): MANAGER confirm-payout button

Owner decision 2026-12-15: the MANAGER gets the confirm-payout button.

1. The confirm-payout button is visible to a MANAGER on PAYOUT rows he can confirm per the server's
   rule (the same scope predicate `payout-confirmation.service.ts` applies, never wider). If the row
   data in the web cannot tell scope, the button shows on rows the MANAGER already sees in his
   finance list and the API 403 is the guard; the PR body states it. Hidden for SENIOR / JUNIOR /
   HR / DROP as today.
2. In the dialog the MANAGER's recipient picker offers himself + active ADMINs from
   `GET /finance/cash-parties` (the path the ADMIN dialog already uses; the fix round 1 error/retry
   state applies).
3. A 403 from the API shows the existing error toast/text (Lingui uk + en only if a new string is
   needed).
4. Tests: unit (button visibility per role; MANAGER picker contents) + one E2E against the real API
   (MANAGER confirms a PAYOUT in his scope, recipient = self). API 403 coverage stays as is.
5. Vision at 320 / 768 / 1024 / 1440 of the MANAGER row button + dialog; JPEGs on an assets branch,
   linked in the PR body.
6. PR body: the open A2 question removed; "owner decision 2026-12-15: MANAGER gets the
   confirm-payout button" added.

Add-on status (2026-12-15): implemented. AC1 uses the fallback (the masked MANAGER row has no
snapshot/period, so the button follows his read scope and the API 403 decides the write scope);
AC2/AC3 needed no dialog change (the MANAGER picker and the error toast already existed).

## Fix round 2 (PR #1640 reviews 6360787095 / 6360844656 / 6360748810 + second opinion, 2026-12-15)

1. SO2-1: self-compare of uuids is case-sensitive. Zod `.uuid()` accepts upper case; the self
   checks in `TransactionEntryService` (managerId compare, payer-defaults-to-self compare) and
   `AdminIncomeService` (`receiverId` vs the current user, both entry points) compare raw strings.
   Compare lower-cased with the helper the USDT replay code uses (or normalise at those sites).
   Unit tests: an upper-case own id takes the self path on each site.
2. SO2-2: the settle PAY `transactionAuditLog` entry for a MANAGER actor is written after commit
   in a best-effort try/catch when `managerReceipt.keep` is false. His paid-row visibility
   (`managerPaidRowSql` / D-RECEIPT) depends on it. Write it inside `settleObligationInTx` for
   MANAGER actors (as salary pay does); the ADMIN path may stay. Tests: the entry commits with the
   flip for a MANAGER; an audit-insert failure rolls the MANAGER settle back.
3. CR2-M-1: `apps/e2e/tests/senior-confirm-payout.spec.ts` drops serial mode; the ADMIN test finds
   its own row deterministically (filter to its project or payout id), not page 1 of the global
   list. Run the file with parallel workers locally at least 3 times; update the comment.
4. Security notes: fix the stale comments in `payout-confirmation.service.ts` (the recipient is now
   checked before the lookup); the USDT income integration test asserts the MANAGER's holding is
   unchanged; backlog item 530 names both USDT-replay checks of the shared helper (deleted row,
   project scope).
5. SP2-2: drop the stale "ConfirmPayoutDialog not captured" lines from the PR body Verification
   section and from `## Stage status`.
6. Optional, only if trivial: the method-grid mutation-kill unit test asserts behaviour/role, not
   Tailwind class names, without reopening a survivor.

### Fix round 2 status

1. SO2-1 done (`6a4e6d56c`): the request-side id is lower-cased at every self-compare, in
   `TransactionEntryService` (MANAGER_SETTLEMENT `managerId`, ADMIN `payerAdminId`),
   `AdminIncomeService` (`createAdminIncome`, `declareUsdtProjectIncome`) and
   `assertManagerCashParty` (same defect class, fails closed). Unit tests: an upper-case own id
   takes the self path at each site.
2. SO2-2 done (`6a4e6d56c`): `settleObligationInTx` writes a MANAGER's PAY entry inside the settle
   transaction; the post-commit insert runs for an ADMIN only. Unit tests: the entry is written
   in the transaction, never post-commit, and a failing insert rejects the settle.
3. CR2-M-1 done (`d3cbedcc3`): serial mode removed; the ADMIN test searches the table for its own
   project. Run ×3 with `--workers=3`: 2/2 passed each time.
4. Security notes done (`6a4e6d56c`): `payout-confirmation.service.ts` comments, MANAGER holding
   unchanged in the USDT income integration test, backlog 530 names the deleted-row and
   project-scope replay checks.
5. SP2-2 done: the PR body line is replaced; `## Stage status` was fixed in `6a4e6d56c`.
6. Skipped: the dialog chooses the grid by class (`cn('grid gap-2', isManager ? 'grid-cols-2' :
   'grid-cols-3')`), so only a class assertion kills the className-literal mutants; a
   behaviour assertion would reopen the survivor.

## Fix round 3 (PR #1640 security SR3, second opinion, manual QA, 2026-12-16)

All LOW; every item is fixed in this round.

1. SR3 LOW-1 (+ second opinion): a MANAGER naming himself as `managerId` in upper case on a
   `MANAGER_SETTLEMENT` expense passes the self check, but `resolveExpenseAttribution` returns the
   supplied-case id and `canWriteBatchCash` compares it strictly to the lower-case session id, so
   the write answers 403. Fix at the root: `TransactionEntryService.createExpense` lower-cases
   `managerId` and `payerAdminId` once on entry, so the self checks, attribution, policy checks and
   replay intent all see one value. Test: the real attribution path with an upper-case own id
   answers 201 (not a mocked attribution).
2. SR3 LOW-2: an ADMIN replay with an upper-case `payerAdminId` compares the raw id with the stored
   lower-case `senderId` and answers 409 `INTENT_MISMATCH` instead of replaying. Item 1 fixes it.
   Test: the replay returns the original id.
3. Second opinion: `TransactionsService.findAll` compares `filters.partyUserId` with the session id
   case-sensitively (fails closed). Lower-case `partyUserId` once before both uses. Unit test.
4. MQA-2: the MANAGER party picker (`useManagerPartyOptions`) in PaySalaryDialog,
   SettleSeniorPayoutDialog (both through `FundingSourceFields`) and CreateTransactionDialog
   silently offers only "Я" when `/finance/cash-parties` fails. Surface the error with a retry,
   reusing ConfirmPayoutDialog's alert (extracted as `CashPartiesLoadError`). Unit test per dialog;
   Lingui uk + en.
5. QA nit: ConfirmPayoutDialog's recipient placeholder «— оберіть адміна —» reads oddly for a
   MANAGER whose list starts with "Я": role-neutral «— оберіть отримувача —» / "— choose the
   recipient —", uk + en catalogs.
6. Backlog: MQA-1 (ADMIN payer shown as a null sender to a MANAGER), MQA-3 (settle date defaults to
   an old source date and answers 400 `FINANCE_TX_DATE_TOO_OLD` for a MANAGER), MQA-4 (ADMIN
   pay/settle dialogs list a former partner from `/users`).

### Fix round 3 assumptions (A1)

- Item 5: one role-neutral placeholder for every role instead of a per-role string: the label is
  «Кому надійшла оплата», so "recipient" fits an ADMIN and a MANAGER alike, and the picker is a
  recipient picker (not a payer picker, as the review example suggested).
- Item 4: payer pickers use their own message («Не вдалося завантажити список платників.»); the
  recipient picker keeps «Не вдалося завантажити список отримувачів.». One shared presentational
  component, two messages.
- Item 4: each consumer calls `useCashParties` beside `useManagerPartyOptions` (same query key, one
  request), as ConfirmPayoutDialog does; `useManagerPartyOptions` keeps its return type.

### Fix round 3 status

| Item | Commit | Test |
| ---- | ------ | ---- |
| 1 | 0c43885fb, 2288909ce | unit `SR3 LOW-1: a MANAGER naming himself in upper case books his settlement through the real attribution`; integration `fix round 3: upper-case own ids — MANAGER settlement is 201, ADMIN payer retry replays` |
| 2 | 0c43885fb, 2288909ce | unit `SR3 LOW-2: an ADMIN retry with his own id in upper case as payer replays, not 409`; the same integration case. The replay already compared lower-cased uuid columns (`isSameSubmission`), so this is a regression test; the root fix of item 1 also normalises the id before the self check |
| 3 | 0c43885fb, 23edde720 | unit `a MANAGER partyUserId filter on himself in upper case is still himself (whole scope, his rows)`, `a MANAGER partyUserId filter on another user in upper case binds the lower-case id`. The `isManager` gate stays (defence in depth); its one equivalent mutant (`&&` to `\|\|`) is suppressed with a written reason |
| 4 | 43dcb7a1e | FundingSourceFields `MANAGER: a failed list shows the payers error, a retry refetches and clears it` + `ADMIN: no payers error — the cash parties are never queried`; PaySalaryDialog.manager and SettleSeniorPayoutDialog.manager `shows the load error, retries, and clears it once the list loads`; CreateTransactionDialog.manager-expense `EXPENSE payer: shows the load error, retries, and clears it once the list loads` + `ADMIN_INCOME receiver: shows the recipients load error, retries, and clears it` |
| 5 | 43dcb7a1e | ConfirmPayoutDialog `MANAGER: himself first, then the ADMINs; no company account method` (asserts «— оберіть отримувача —») |
| 6 | d68dfe3b8 | backlog §540 (MQA-1), §541 (MQA-3), §542 (MQA-4) |

Scope note: `AdminIncomeReceiverField` (the MANAGER ADMIN_INCOME receiver picker, also fed by
`useManagerPartyOptions`) got the same error + retry; it was not in the item list but is the same
defect. Mutation (scoped to the two api files): transaction-entry.service.ts 49 killed / 0 survived;
transactions.service.ts 18 killed / 0 survived / 1 ignored (the equivalent mutant above).

## Fix round 4 (PR #1640 `Mutation Gate (@crm/web)` run 49688683583 on 30627b894, 2026-12-16)

Six surviving mutants in changed web code (budget 0). No behaviour change.

1. `AdminIncomeReceiverField` — default `managerPartiesLoadFailed = false` (mutant `true` survived):
   the default is removed. The prop is read only as a truthiness guard (`managerPartiesLoadFailed && onRetryManagerParties`),
   so `undefined` behaves exactly like `false`.
2. `ExpenseScopeFields` — the same default, removed for the same reason; its single caller always passes the prop.
3. `FundingSourceFields` — `useManagerPartyOptions(enabled && !!selfPayer)` and `useCashParties(enabled && !!selfPayer)`
   (mutants `false`, `enabled && !selfPayer`, `false`) were equivalent: both hooks observe `CASH_PARTIES_QUERY_KEY`,
   so disabling one left the other fetching and the disabled one read the shared cache. The condition is hoisted into
   one `partiesEnabled` passed to both, so a mutant of it disables or enables both and the existing tests see it.

### AC

1. The scoped mutation gate on the three files reports 0 survived.
2. Web unit tests, typecheck, lint and prettier pass.

### Assumptions

- A1: `AdminIncomeReceiverField`'s caller omits `managerPartiesLoadFailed` for non-managers (conditional spread),
  so "every caller passes it" is not literally true; removing the default is still behaviour-neutral because the
  only read is a truthiness `&&`.

### Verification

- Mutation gate, scoped to the three files (`MUTATION_ONLY_FILES`, `--changed`): 85 mutants — killed 85, survived 0,
  no-coverage 0, ignored 0 (AdminIncomeReceiverField 26, ExpenseScopeFields 44, FundingSourceFields 15). The hoisted
  `enabled && !!selfPayer` expression yields 5 mutants, all killed.
- Web unit tests (Node 22.23.4): 602 files, 10273 passed. Typecheck, eslint and prettier clean.
