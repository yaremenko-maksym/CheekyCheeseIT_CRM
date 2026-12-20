# Task: a MANAGER creates and pays the salary of any JUNIOR or HR

Critical zone (finance + RBAC, `contracts.md` §2.1): security-reviewer mandatory.

## Owner decisions (2026-12-20, chat)

- D1. A MANAGER may pay the salary of any employee (HR, JUNIOR), also a JUNIOR with no project.
  Supersedes D1 "No new receivers" of `task-manager-finance-parity.md` and answers owner decision 2
  of issue #1721.
- D2. He may also **create** that salary. The monthly accrual covers only juniors with an active
  project membership, so a junior without a project has no row to pay until someone records one.

## Assumptions (A1, on the record)

- A1. "Any" includes a junior whose month carries another manager's snapshot. The row keeps that
  snapshot: profit attribution never follows the payer. The payer is recorded as fronting the cash.
- A2. "Employee" = active JUNIOR and HR. SENIOR and DROP are contractors: no new right. The existing
  right on rows with his own snapshot (D-PAY-SCOPE) is unchanged, whatever the receiver's role.
- A3. Unchanged refusals: himself, ADMIN receiver, archived receiver, deleted row, a row or salary
  month up to `LEGACY_LAST_PERIOD_MONTH`, a row of an archived project.
- A4. Reading stays narrow: the new read branch covers only PENDING, not deleted, post-cutoff rows he
  may pay. Salaries other people paid do not become visible in his list. The only new fact about them
  is the one in AC 5.

Added during implementation:

- A5. On a salary row of a project that is not his, a MANAGER does not see the project: the row he
  reads has no project name or id, his list cannot be filtered by it, and the receipt upload check
  answers the same way.
- A6. AC 5 is decided by the receiver and the month, not per row: if he may record a salary for that
  pair, he sees all its parts. They keep the date and the origin, which the warning shows. Notes are
  null.
- A7. The recipients read is its own route, `GET /finance/salary-recipients`. The web asks it for a
  MANAGER only; the ADMIN form still reads `/users`.
- A8. When the receiver leaves the rule between the gate and the claim, the answer is a state error,
  not the scope 403: archived → `FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED`, other role →
  `FINANCE_ROW_STATE_CHANGED_WHILE_EDITING` (both 400). Nothing is written.
- A9. A receipt another person put on the row stays there unseen when he pays without one. If he sends
  his own instead, the answer is 409 `FINANCE_MANAGER_RECEIPT_CHANGED`, as before.

## Acceptance criteria

1. **Pay.** `paySalary` accepts a MANAGER on every PENDING post-cutoff SALARY whose receiver is an
   active JUNIOR or HR other than himself: no snapshot, his snapshot, or another manager's. The gate
   and the claim UPDATE use the same predicate. Today a null snapshot goes to
   `managerJuniorSalaryScope` and any other one to `managerClaimPredicates`; widening only
   `isManagerSalaryRow` leaves the claim wrong.
2. **One rule.** The SQL scope (`managerJuniorSalaryScope`, rename it to fit) and the row predicate
   (`isManagerSalaryRow`) say the same thing. Check each consumer: `assertManagerSalaryPayable`,
   `isManagerSalaryPayable`, the receiver-name mask in `transaction-mapper.util.ts`, the receipt
   bind / keep gates, `loadManagerRowFacts`, `managerReceiptWriteGuard`, `managerReadScope`. The
   receiver fact that replaces `juniorOnHisProject` still fails closed when it is unread. Remove the
   old fact if nothing uses it. A paid row he did not pay gains no name, receipt or notes.
3. **Create.** `createSalary` accepts a MANAGER for any active JUNIOR or HR other than himself and a
   post-cutoff `salaryMonth`. Change the two checks in `createSalary` only, never the shared
   `assertManagerCashScope`. Outside the rule the answer is one scope 403, before the not-found /
   role / archived answers, so nothing leaks about other people. The rule is re-checked inside the
   write transaction. Attribution, idempotency and the month marker stay as they are.
4. **Recipients.** The web salary form lists every active JUNIOR and HR for a MANAGER. Do not widen
   `/users` or `getManagerScope`: reuse a suitable minimal read if one exists, else add one (id,
   display name, role) for ADMIN and MANAGER. A failed load shows an error with a retry, as the
   MANAGER party picker does. No salary amounts or contacts in it.
5. **No blind double pay.** `getSalaryParts` reads through `managerReadScope`, so a part another
   person already paid for the same receiver and month would be invisible and the duplicate warning
   silent. For a receiver he may pay, a MANAGER sees that month's parts with what the warning needs
   (amount, currency, status), no notes, payer or receipt. For any other receiver nothing changes.
6. **Web.** The Pay button shows on exactly the rows the server lets him pay. New or changed text in
   uk + en via Lingui.
7. **Balances.** Paying another manager's junior debits the payer (himself or the chosen ADMIN) and
   leaves the snapshot manager's profit share as if an ADMIN had paid. Prove it with a test.
8. **Tests.** Unit for every changed predicate. Integration RBAC specs executed on a scratch DB
   (`DATABASE_URL` inline, non-zero case count in the report):
   - allowed, create and pay: HR; junior without a project; junior with another manager's snapshot;
     his own junior (regression);
   - refused, row and journal unchanged: SENIOR and DROP without his snapshot, ADMIN, himself,
     archived receiver, pre-cutoff, archived project, already PAID; every other role still 403;
   - race: the receiver is archived, and separately changes role, between the gate and the claim;
   - AC 4 fields and roles; AC 5 seen and unseen parts.
   One E2E on the production build: a MANAGER creates and pays the salary of a junior with no project.
9. **Docs.** `project-state.md` MANAGER row; a "superseded" note on D1 of
   `task-manager-finance-parity.md`; code comments that state the old rule.

## Concurrency design

- Lock order: no new lock. `createSalary` inserts the month marker, then the salary row; `paySalary`
  updates one `transactions` row.
- Guaranteed without a lock on the receiver:
  - **Pay**: the claim is one conditional `UPDATE` whose `WHERE` holds `managerPayableSalaryScope`, the
    payer check and the source-field snapshot (the salary date too, and the copied note, whether the
    request omits it or sends null). A change committed before the claim makes it match no row. A note the payer types
    replaces the old one (existing behaviour, not changed here). Two payments of one row: the second
    waits for the row and then matches nothing.
  - **Create**: `assertManagerSalaryReceiver` runs again inside the write transaction. A change
    committed before that read refuses the create and rolls the month marker back.
  - An archive or a role change that commits after the read or the claim gives the same state as
    "salary first, then the change", which is a permitted order: neither write refuses or changes
    anything because of a salary row (the archive only lists pending rows as a warning before it
    runs). So no invariant is broken and the receiver row is not locked. The leftover PENDING row is
    then refused by `paySalary`.
- Accepted best-effort: none.
- Helper: `managerPayableSalaryScope` (pay) and `assertManagerSalaryReceiver` (create).

## Out of scope

Who the monthly accrual covers; the ADMIN flow; salaries up to the cutoff; other items of #1721.
