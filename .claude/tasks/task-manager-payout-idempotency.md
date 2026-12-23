# Task G: a manager payout cannot be booked twice, and every money create is proven against replay

## Branch: fix/audit-g-manager-payout-idempotency

## Agent: coder

## Design tier: n/a (no visual change: the web edit only adds a request field)

## Spec

G1. `POST /transactions/manager-payout` takes a required idempotency key like its siblings (backlog 529). A replay returns the first row. The same key with another body answers `FINANCE_CREATE_IDEMPOTENCY_CONFLICT`.

G2. One table-driven integration spec covers every endpoint that creates a money row: the same request twice in sequence, and twice in parallel, gives one row. A money-creating endpoint missing from the table fails the spec.

## Acceptance criteria

1. G1 — the manager-payout create is idempotent by a required key (replay, conflict, other caller, deleted row), backed by a partial unique index wired into the deploy; the web dialog sends one key per submission intent.
2. G2 — a table-driven integration spec over every mutating route of the real app proves one row for a sequential and a parallel double request of each money create; a mutating route that is neither a case nor an exclusion with a reason fails it.

## Concurrency design

- Lock order: unchanged. `createManagerPayout` reads the replay first, with no lock; then, inside the transaction, it takes the receiver row (`FOR SHARE`), checks it and inserts.
- Guaranteed: one live or deleted `MANAGER_PAYOUT` row per idempotency key — enforced by a new partial unique index `uq_transactions_manager_payout_idempotency_key` (`type = 'MANAGER_PAYOUT' AND idempotency_key IS NOT NULL`), in the Drizzle schema and in a manual DDL file wired into the deploy like `2026-12-07_finance_create_idempotency.sql`. The read before the write is only the fast path.
- Guaranteed under lock: the receiver is an active MANAGER when the row is written — the existing `FOR SHARE` read and its checks, inside the transaction and after the replay read, not moved. A replay writes nothing, so it does not re-check the receiver.
- Accepted best-effort: none.
- Helper: `findTransactionCreateReplay` with the type `MANAGER_PAYOUT`. The service calls it after the checks that run before the transaction (the caller's role, the mandatory receipt, the legacy period, the receipt's ownership) and before the transaction, so the receiver checks inside the transaction run after it; and again when the insert fails on the key index or on `uq_transactions_receipt_document_id`; a replay sends no second notification. The compared fields are the submitted ones: amount, currency, receiver, receipt fields, notes, date. A key of another caller answers 403, a deleted row 409 `DELETED`, other data 409 `INTENT_MISMATCH`.
- Rollout: the DDL is applied before the API swap. The key is required in the schema, as in the sibling creates, so a browser tab opened before the deploy gets a validation error, not a duplicate payout.

## Pattern and pointers

Shape of commit 371ee8fd6 (#1633): `createExpense` in `apps/api/src/finance/transaction-entry.service.ts` and `apps/api/src/finance/transaction-create-replay.ts`. No second mechanism.

- `packages/shared/src/schemas/finance/income.ts` (`createManagerPayoutSchema`) and its tests
- `apps/api/src/database/schema/transactions.ts` and a new file in `apps/api/drizzle/manual/` with the short lock-attempt pattern (#1763)
- DDL wiring as `scripts/devops/check-prod-ddl-wiring.py` demands: `.github/workflows/deploy.yml`, `scripts/devops/deploy-stack-on-vps.sh`, `check-prod-ddl-wiring.py`, `docs/runbooks/deployment.md`, `apps/api/src/database/manual-index-lock-wait.integration.spec.ts` (authorised by Master for this task; nothing else in `.github/` or `scripts/`)
- web: `useCreateTransactionMutation.ts`, `finance/api.ts`, the create dialog — one key per submission intent, renewed after success or a conflict, as the sibling forms do. No visible text change.
- every caller, fixture and E2E mock or spec that posts manager-payout

## Seams under test

- G1: the HTTP route over the real app and a real DB (`bootManagerDenyApp`), plus unit doubles of `TransactionEntryService.createManagerPayout` for the mutation gate.
- G2: the HTTP routes of the real app; the route universe is the harness's `routes` list.

## Assumptions

- A1: the replay read runs after the receipt-bindable check and before the write transaction; the receiver `FOR SHARE` read stays inside the transaction (Concurrency design).
- A1: the web keeps the manager-payout key in the dialog's `createKeys` ref (the #1633 mechanism), so a key survives a close while its attempt is unanswered, exactly like EXPENSE / ADMIN_INCOME.
- A1: G2 discovers routes through the existing `bootManagerDenyApp().routes` walker (open PR #1777 has not merged, so its helper is not reused).
- A1: a "money row" is a row in `transactions`; G2 compares the set of rows a double request leaves with the set one request leaves, because some creates write several rows.
- A1: the DDL wiring edits in `.github/workflows/deploy.yml` and `scripts/devops/*` are the zone exception Master authorised for this task; nothing else outside `apps/**` / `packages/**` / `docs/runbooks/deployment.md` is touched.
- A1: the manager-payout replay cases live in the existing #1633 table spec (`transactions.create.rbac.integration.spec.ts`), with one extra race whose overlap is forced by holding the receiver row `FOR UPDATE`, because the receiver `FOR SHARE` read is the first lock the create takes.
- A1: G2 forces the parallel overlap by holding `LOCK TABLE transactions IN SHARE MODE` on a test connection (reads pass, inserts wait) until both requests wait on a lock, the same for every case.
- A1: writers with no HTTP route (the monthly salary cron, a company deposit) are outside an endpoint spec; G2 covers the HTTP routes that reach the same writers (`salary-month-backfill` reaches `createMonthlySalaries`).
- A1: G2 removes the salary backfill's rows by month (a year no seed or other spec uses), because the backfill marks every active HR / JUNIOR in the database, not only the spec's own users.
- A1 (fix round 1): every excluded controller pins its current non-GET handlers in G2, so a handler added later fails the spec until it becomes a case or is pinned with a reason. The five finance controllers name a reason per handler.
- A1 (fix round 1): G2 asserts the exact status of every answer. A keyed create replays its first answer (201, 201). A repeated state change (confirm, pay, request) is refused with 400 once the first one has run.
- A1 (fix round 1): G2's parallel wait counts only the sessions the holder blocks, directly or through a chain of `pg_blocking_pids`, so an unrelated lock waiter cannot release the holder early.
- A1 (fix round 1): after the merge with main, the runbook row for this file is 62i (62h went to #1782), and the apply step runs after #1782's step and before the container swap.
