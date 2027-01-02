# E2E Coverage Map

Audit produced by `task-autotest-business-logic-coverage` after Phase 4 +
Refactor (drop pays company, ТОВ removed) + Team senior-share override +
Aggregate invoice + Public verify endpoint.

Format per row: **Business area** — _existing spec(s) that cover it_ →
**Status** (✅ covered / ⚠️ partial / ❌ gap → spec to add).

## A. Drop role end-to-end

| Sub-area                                                                                                                         | Spec                                                                                                                                  | Status |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Create DROP via unified UserDialog                                                                                               | `drop-create.spec.ts`                                                                                                                 | ✅     |
| Create DROP — duplicate email                                                                                                    | `drop-duplicate-email.spec.ts`                                                                                                        | ✅     |
| Multi-HR drop create                                                                                                             | `drop-multi-hr.spec.ts`                                                                                                               | ✅     |
| Sidebar / route visibility (AC8)                                                                                                 | `drop-rbac.spec.ts`                                                                                                                   | ✅     |
| Route guards (direct URL hits)                                                                                                   | `drop-route-guards.spec.ts`                                                                                                           | ✅     |
| Backend RBAC on /transactions, /finance/summary, /payout-requests                                                                | `drop-backend-rbac-api.spec.ts`                                                                                                       | ✅     |
| Drop archive (cascade)                                                                                                           | `drop-archive-cascade.spec.ts`, `drop-archive-real.spec.ts`, `drop-archive-user-real.spec.ts`, `drop-archive-impact-contract.spec.ts` | ✅     |
| DROP submits DROP_INCOME from /crm/profile                                                                                       | `drop-income-ui.spec.ts`                                                                                                              | ✅     |
| Drop-project create via UI                                                                                                       | `drop-project-create.spec.ts`                                                                                                         | ✅     |
| End-to-end smoke (ADMIN creates drop-team → DROP logs in → posts income → ADMIN validates → DROP pays → ADMIN settles → archive) | `drop-role-end-to-end.spec.ts` (real)                                                                                                 | ✅     |

## B. Phase 2 payout cascade

| Sub-area                                                       | Spec                                                                                                                         | Status |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------ |
| Drop distribution math ($1000 → 950 / 50, no admin split)      | `drop-distribution.spec.ts`                                                                                                  | ✅     |
| Drop distribution edge cases                                   | `drop-distribution-edge.spec.ts`                                                                                             | ✅     |
| Phase 2 cascade still works post-Phase 3                       | `phase2-auto-distribution-regression.spec.ts`                                                                                | ✅     |
| Payout cascade writes no PAYOUT_ADMIN rows                     | `payout-admin-projectid-regression.spec.ts`, `senior-project-distribution-regression.spec.ts`                                | ✅     |
| SENIOR_INCOME → PAID → exactly 1 aggregated invoice per PAYOUT | `invoice-aggregate.spec.ts` (the count); `payout-auto-cascade-invoice.spec.ts` (one PAYOUT and its linked invoice; no count) | ✅     |

## C. Phase 3 manual confirmPayout

| Sub-area                                                                                                                                | Spec                                   | Status |
| --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------ |
| ADMIN confirms drop PAYOUT happy path                                                                                                   | `drop-confirm-payout.spec.ts`          | ✅     |
| ADMIN confirms senior PAYOUT happy path                                                                                                 | `senior-confirm-payout.spec.ts`        | ✅     |
| RBAC matrix on confirm-payout                                                                                                           | `drop-confirm-payout-rbac.spec.ts`     | ✅     |
| Edge cases (already paid / wrong type / invalid recipient)                                                                              | `drop-confirm-payout-edges.spec.ts`    | ✅     |
| **`method=CASH` vs `method=CRYPTO` radio behavior + persisted method in the confirmation note (no `payment_method` column) and txHash** | `payout-manual-confirm-method.spec.ts` | ✅     |

## D, E. Phase 4 cash and crypto channels

Removed from the product: no endpoint or screen pays a drop income through a separate cash or crypto
channel, and no code writes `ADMIN_INCOME_CASH` or `ADMIN_INCOME_CRYPTO`. Nothing to cover.

## F. Phase 4-C Pending settlement (debtor=ADMIN)

| Sub-area                                                                          | Spec                                                                   | Status |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------ |
| GET /api/pending-settlements/senior + /admin RBAC + shape                         | `pending-settlement.spec.ts`, `rbac-matrix-smoke.spec.ts`              | ✅     |
| ADMIN settles the ADMIN-debtor obligation → source row becomes PAID SENIOR_INCOME | `pending-settlement.spec.ts` (the invoice it triggers is not asserted) | ✅     |
| DROP cannot see senior debts (RBAC)                                               | same                                                                   | ✅     |

## G. Team senior-share override

| Sub-area                                                          | Spec                                                                              | Status |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------ |
| Project override (UI + snapshot in tx)                            | `projects-senior-share-override.spec.ts`                                          | ✅     |
| Project override boundary + clamp + null logic                    | same                                                                              | ✅     |
| **Team-level override** (precedence: project > team > user)       | `team-share-override.spec.ts`                                                     | ✅     |
| Source badge on SENIOR_INCOME row (PROJECT / TEAM / USER_DEFAULT) | same (stored source); the badge: unit test `TransactionRow.share-source.test.tsx` | ✅     |

## H. Aggregate invoice

| Sub-area                                                                                                                                | Spec                                                                                     | Status |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------ |
| Single-project SENIOR_INCOME → 1 invoice generated                                                                                      | `invoice-aggregate.spec.ts`                                                              | ✅     |
| Multi-project PAYOUT: one payout request over two incomes → 1 PAYOUT, **1** aggregate invoice (not N); two payout requests → 2 invoices | same                                                                                     | ✅     |
| Listed amount of an aggregate invoice = payable of the payout                                                                           | same (the income sum in the document: `invoice-signature-integrity.integration.spec.ts`) | ✅     |

## I. Invoice signing flow

| Sub-area                                                                                                        | Spec                                                                              | Status        |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------- |
| Notification → InvoiceDetailDialog → sign                                                                       | `invoices-signing-flow.spec.ts` (mock-based, PR #56)                              | ⚠️ mock-based |
| Counterparty signs on the real backend → SIGNED, 2 signatures; another SENIOR gets 403 INVOICE_NOT_COUNTERPARTY | `invoice-signing-real.spec.ts` (the re-rendered PDF is not asserted)              | ✅            |
| Hash mismatch on stale PDF → 409                                                                                | unit test `invoices.service.spec.ts` only (an E2E run cannot change a stored PDF) | ⚠️ unit only  |

## J. Public verify endpoint

| Sub-area                                             | Spec                                         | Status        |
| ---------------------------------------------------- | -------------------------------------------- | ------------- |
| /invoice/v/:txId UI states (success / pending / 404) | `invoices-signing-flow.spec.ts` C7-C9 (mock) | ⚠️ mock-based |
| GET /api/invoices/verify/:id without auth (real)     | `invoice-public-verify.spec.ts`              | ✅            |
| Private fields stripped from response                | same                                         | ✅            |
| 404 → error                                          | same                                         | ✅            |
| /contract/v/:id UI states, uk and en, five widths    | `contract-public-verify.spec.ts` (mock, axe) | ⚠️ mock-based |
| GET /api/contracts/verify/:id, real DB, in apps/api  | `contract-verify.realdb.integration.spec.ts` | ✅            |

## K. RBAC matrix smoke

| Sub-area                                                                                                                                                                             | Spec                        | Status |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | ------ |
| `/api/balances/admin/:id` — ADMIN 200; SENIOR, JUNIOR, HR, DROP, MANAGER 403                                                                                                         | `rbac-matrix-smoke.spec.ts` | ✅     |
| `/api/pending-settlements/admin` — ADMIN 200; SENIOR, JUNIOR, HR, DROP, MANAGER 403                                                                                                  | same                        | ✅     |
| `/api/pending-settlements/by-source-transaction/:sourceTransactionId/settle-admin` — ADMIN 201 (real settle); MANAGER 403 from the scope check; DROP, SENIOR, JUNIOR, HR 403 by role | same                        | ✅     |

## L. Admin company details

| Sub-area                                                                        | Spec                            | Status |
| ------------------------------------------------------------------------------- | ------------------------------- | ------ |
| ADMIN edits the details → template editor and rendered preview show them (real) | `admin-company-details.spec.ts` | ✅     |
| `GET` / `PUT /api/company-details` RBAC, SENIOR → 403 (real)                    | same                            | ✅     |

## M. Every shell destination of every role

| Sub-area                                                                                                                                                                            | Spec                                  | Status        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------- |
| axe (WCAG 2.0–2.2 A and AA) on every page the shell offers each role, at 1440, and each page once at 375; known violations are pinned in `a11y-baseline.json`, any difference fails | `a11y-pages.spec.ts` (mock, Chromium) | ✅            |
| iPhone (WebKit): every shell destination of each role opens with its content, without sideways scroll or an uncaught error                                                          | `role-flows-phone.spec.ts` (mock)     | ✅            |
| iPhone (WebKit): the main write of each role — ADMIN expense, MANAGER salary payment, SENIOR and DROP payout, HR job submission, JUNIOR invoice signature                           | same                                  | ⚠️ mock-based |

The pages come from `fixtures/shell-destinations.ts`, checked against the menu that the app renders. The axe spec also walks five pages that no shell menu entry points at (`UNLINKED` in `tests/a11y-pages.spec.ts`), as ADMIN, at 1440 and 375: `/admin/integrations`, `/admin/login-as`, `/interviews/unmatched`, `/profile/$userId` (a SENIOR's) and `/projects/$projectId`. After an accessibility fix, rewrite the baseline with `pnpm --filter @crm/e2e a11y:baseline` (it refuses to run in CI). The command refuses to raise a count or add a rule unless it gets `--allow-growth`; no check stops that flag or an edit by hand, so the reader of the diff looks for numbers that went up.

Page routes that the axe spec does not open are listed with their reasons in `NOT_WALKED` in `tests/a11y-pages.spec.ts`. A test there reads the generated route tree and fails for a page route that is neither walked nor listed.

---

## N. Screenshot comparison

`tests/visual-pages.spec.ts` compares six pages at 1440 and 375 with committed images (CI leg `misc`, mocked API). The images are made by the CI browser, so outside CI the spec skips on a system that is not Linux; in CI it always runs.

After a deliberate UI change the leg fails and uploads the new pictures. Copy them over the old ones with the run id of that leg. Take only a run of your own branch, then look at each picture and check `git status` before you commit:

```bash
d=$(mktemp -d) && gh run download <run-id> -n visual-baselines-misc -D "$d" && cp "$d"/*.png apps/e2e/tests/visual-pages.spec.ts-snapshots/
```

---
