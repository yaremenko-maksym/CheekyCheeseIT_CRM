# Module: Finance

## Status: ✅ Implemented (PHASE 5)

## Financial flow

```
SENIOR (or the DROP of a drop-project) enters an income transaction (PENDING)
→ ADMIN validates (VALIDATED) or rejects (REJECTED + reason)
→ the SENIOR or DROP who declared it creates a payout request (the income becomes PENDING_PAYMENT)
→ SENIOR or DROP pays the company's share via the company account in USDT (Phase 8, smart contracts cancelled)
→ status PAID; the payer has kept their own share. On a drop-project the DROP pays everything except the drop share, and the company then owes the SENIOR their share (`SENIOR_PENDING_PAYOUT`)
```

The JUNIOR's salary is a separate fixed `SALARY` transaction. A project's MANAGER earns the snapshotted `managerSharePercent` of the profit left after the senior and drop shares, project expenses, junior salary and manager-settlement expenses (`managerEarnedSql`); the rest of the profit is the ADMIN's.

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
