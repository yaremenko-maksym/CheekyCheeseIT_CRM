# Module: Finance

## Status: ✅ Implemented (PHASE 5)

## Financial flow

```
SENIOR (or the DROP of a drop-project) enters an income transaction (PENDING)
→ ADMIN validates (VALIDATED) or rejects (REJECTED + reason)
→ the SENIOR or DROP who declared it creates a payout request (the income becomes PENDING_PAYMENT)
→ SENIOR or DROP sends the company's share in USDT to the personal wallet of the single ADMIN (`resolveSoleAdmin`); Etherscan verifies the transfer
→ status PAID; the payer has kept their own share. On a drop-project the DROP pays everything except the drop share, and the company then owes the SENIOR their share (`SENIOR_PENDING_PAYOUT`)
```

The JUNIOR's salary is a separate fixed `SALARY` transaction. A project's MANAGER earns the snapshotted `managerSharePercent` of the profit left after the senior and drop shares, project expenses, junior salary and manager-settlement expenses (`managerEarnedSql`); the rest of the profit is the ADMIN's.

There is no shared company account. Old `COMPANY_DEPOSIT` and `DIVIDEND_TO_ADMIN` rows stay readable, and nothing writes new ones.

## Rules that are easy to get wrong

- **A kept share is never paid again.** The payer of a drop-project income keeps their own share before the transfer, yet the payout still books an obligation for it. That row has `fundingSource = 'RETAINED'` and is bookkeeping only. Paying it is refused (`FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE`), because the person would get the share twice.
- **A manager-owned project has no senior share.** When the project's SENIOR is also its MANAGER, the senior percent is 0 and a change of it is refused. The manager earns from the profit.
- **The 40 % senior share is for new seniors only.** The create form fills in 40. Existing seniors keep their percent, and the database column defaults to 26. Changing the share of an existing person is an owner decision.
- **The income receiver is limited.** An ADMIN may name any active ADMIN or the project's own active MANAGER. A MANAGER may name themselves or an active ADMIN.
- **An archived SENIOR or DROP who is still named in a project keeps the share.** The company still books their cut from the project's income and still pays what it owes them (owner, 2027-01-01). Only a new income with the archived person as its receiver is refused (`FINANCE_INCOME_RECEIVER_ARCHIVED`).
- **A stored receipt may be removed without a replacement** (owner, 2027-01-01). An ADMIN does it by editing the transaction, and the transaction journal names the removed receipt. An edit that omits the receipt fields leaves the receipt as it is.
- **Only an ADMIN sees who stands behind the company.** For every other role the API returns `CheekyCheeseIT` with no id or name on the company side of a transaction (`mapTx`). A new endpoint that returns transactions must use the same mapper.

## RBAC

| Role    | Access                                                                                                                                                                                                                                                                                       |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADMIN   | All transactions, all reports, validation, edit, delete and restore                                                                                                                                                                                                                          |
| SENIOR  | Only their own transactions and balance; declares income, creates and pays payout requests                                                                                                                                                                                                   |
| DROP    | Only their own transactions; declares income on drop-projects, creates and pays payout requests                                                                                                                                                                                              |
| HR      | Their own salary payouts                                                                                                                                                                                                                                                                     |
| JUNIOR  | Only the payments they receive                                                                                                                                                                                                                                                               |
| MANAGER | The rows `managerReadScope` admits; creates admin income and expenses and confirms payouts in a narrower write scope (`managerMoneyScope`, live projects only); creates and pays the salary of any active JUNIOR or HR except themselves (`managerPayableSalaryScope`). No income validation |

## Entities

- **transactions** — every money row, told apart by `type`: income, expenses, salaries, payouts. Income: PENDING → VALIDATED → PENDING_PAYMENT → PAID / REJECTED. Expenses and salaries are written by ADMIN and MANAGER
- **payout_requests** — a SENIOR's or DROP's payment of the company's share, which groups validated income (PENDING → PAID)
- **invoice_signatures** — the signatures of the invoice built from a transaction (PENDING → SIGNED)

## Additional services

- **NBU rates** — a daily cron, currency rates from the NBU API
- **Etherscan** — verification of crypto transactions by hash (read-only)
- **PDF invoice** — generation via pdf-lib

## Endpoints (key)

```
POST   /api/transactions/senior-income      → declare income (SENIOR)
POST   /api/transactions/drop-income        → declare income (DROP)
PATCH  /api/transactions/:id/validate       → validate or reject, by `action` (ADMIN)
POST   /api/payout-requests                 → create a payout request (SENIOR, DROP)
PATCH  /api/payout-requests/:id/pay         → pay it (SENIOR, DROP)
PATCH  /api/transactions/:id/pay            → pay a salary (ADMIN, MANAGER)
GET    /api/invoices                        → invoice list (RBAC filtered)
GET    /api/invoices/:transactionId         → invoice of a transaction
POST   /api/invoices/:transactionId/sign    → sign the invoice
```
