# Task: finance follow-ups of PR #1689 (issues #1696 and #1697)

Base: `feat/remove-company-account-s2-api` @ `de335d5d38a63f0c1123bd3de6a7a26d3a36a786` (PR #1689, merged later, see A1-5).
Branch: `fix/finance-s2-followups`. Master opens the PR after #1689 merges.

## Goal

`confirmPayout` and the request settlement path leave the same state behind, and every low item of
#1697 that is not an owner decision is closed.

## Model: routed per leaf by `jev route`; money, RBAC, hash-claim and locking leaves stay on Claude (`high` at most)

## Design tier: 2

The only new surface is an ADMIN-only dialog on the existing `/finance` screen, built from existing
components. Spec: `docs/design/release-onchain-hash.md`. All other UI items are Tier 3 (label
spacing, wrapping, one date format, error text).

routing_decision: swarm (stage planner), disjoint leaves in three waves

## Out of scope (owner decisions)

- Verifying an income hash on-chain at entry (#1697). Decision brief in the stage report.
- The MANAGER create-versus-pay junior salary scope (#1697). Decision brief in the stage report.
- Repair of historical rows (#1696 query, #1687), the claim backfill (#1688, S3a), dropping company
  tables (S3a / S3b).
- A schema migration. `consumed_tx_hashes.purpose` is a plain `varchar(32)`, so the new purpose needs none.

## Acceptance criteria

#1696

1. A red integration test on Postgres 16 shows, before the fix, that after `confirmPayout` the bundled
   `SENIOR_INCOME` and `DROP_INCOME` rows stay `PENDING_PAYMENT`, and it confirms or refutes that the
   drop-project obligations are missing. Fixtures come from the real services (`createPayoutRequest`).
2. After the fix the state that `confirmPayout` leaves equals the state that `manualConfirmPayout`
   leaves, for a senior project and for a drop project: transactions of the request, pending
   obligations with their visible rows, the request, the hash claim, audit actions and the invoice.
   Only the differences listed under "Allowed differences" remain, and the test names each of them.
3. Both paths call the same settlement code. No statement is copied.
4. Existing guarantees hold: one credit, the hash claim, the lock order, `withDeadlockRetry`, an
   idempotent repeat. Two racing confirmations (same path, and one of each path) create one credit and
   one set of obligations. A concurrency test proves it on Postgres.
5. A `PAYOUT` row without a request still confirms, and the shared request steps do nothing for it.

#1697

6. An ADMIN can look up a transaction hash, see which record holds it (also when that record is
   deleted, or when its receipt was edited), and release it with a reason. No other role sees the
   control, and the endpoints answer 403 to every other role on a real database.
7. When a hash belongs to a deleted record, the refusal says so to an ADMIN. Every other role gets the
   generic refusal, and a test proves that for MANAGER.
8. `paySalary` claims its hash in the same transaction as the status change. A hash that another live
   settlement holds is refused, and a refused or rolled back payment leaves no claim. Salary edit,
   delete and restore keep the claim consistent.
9. `extractOnChainTxHash` refuses a hex run longer than 64 characters and still reads a link with a
   trailing `/`, `?` or `#`. No write boundary turns a malformed hash into "no transfer".
10. Every web form with a transaction hash checks its format before it sends. The simulated payment
    in dev and the optional hash of a manual confirmation still work.
11. Transfer not found, not mined yet, reverted, and verifier unavailable each have their own code and
    text. Recipient mismatch is reported only for a real mismatch.
12. After a refusal the next payout dialog opens without the previous error.
13. The SENIOR refusal panel does not mention manual confirmation. The ADMIN panel still does.
14. The long on-chain labels take at most two lines in the From / To column of the finance table.
15. "Open in Etherscan" opens the right transaction for a pasted full link.
16. The "Amount" label does not touch its value in the payout confirmation dialog.
17. The finance pages show one date format, with a four-digit year. The calendar day does not move.
18. `describeReferent` reports a deleted record as deleted and not settled.
19. The reclaim-after-release warning is logged once, after the commit.
20. The share preview in "New transaction" is fully localized in uk and en.
21. `/documents` at 320 px shows the file name, the status badge does not cover the details, and the
    delete button is inside the card.
22. A refused restore of an income has its own code and text.
23. Closing a toast does not close the dialog under it or drop the typed text, in every finance dialog.
24. Verify only: the refused-restore toast and the `en` catalog drift test (#1689).

#1709

26. The deposit check calls `https://api.etherscan.io/v2/api` with `chainid=1` and never asks for
    `eth_getLogs`. The USDT transfers come from the receipt of the transaction.
27. A log counts only when its `address` is the USDT contract, it has exactly three topics, the first is
    the Transfer topic, and the recipient is the wallet that was asked about. A Transfer of another
    contract with the right wallet and amount credits nothing. Several USDT logs in one transaction
    are summed. Tested on a real, trimmed mainnet receipt and on made-up ones.
28. Absent or malformed `logs`, a log marked `removed`, a log of another transaction, and a receipt that
    does not belong to the transaction are "verifier unavailable", never "no transfer".
29. The exact minor-unit amount, payer reporting, confirmations, `notBefore` and the not-found, pending
    and reverted answers do not change.
30. `ETHERSCAN_API_KEY` reaches the API: the deploy workflow writes it to `.env.production` only when
    the secret exists and warns when it does not, the environment schema declares it, and ConfigService
    returns it. Neither the key nor a URL that holds it reaches a log or an error.
31. Without a key in production a payout payment answers 503 `FINANCE_TX_VERIFIER_UNAVAILABLE`, claims
    no hash and writes nothing. The same hash settles later. Tested on Postgres with the real service.
32. When the verifier is unavailable, the refusal panel does not say the hash is wrong and does not ask
    to check it. The ADMIN panel still offers manual confirmation.

#1697, the two layout items left over

33. QA-MED-4: a refused "Create payout" shows its reason without scrolling at 320x568, 375x667, 768x1024
    and 1440x900, and a screen reader announces it. An E2E asserts the viewport, not only the DOM.
34. QA-LOW-11: the drop cabinet has the same outer padding as the other `/finance` views at 320, 375,
    768, 1280 and 1440 px.

PR #1715, fix round 1

35. A rate-limited Etherscan call (HTTP 429, or a string `result` or `message` that says rate limit) is
    repeated once after 1.1 s, at most once per check. A second refusal is "verifier unavailable". No
    other failure is repeated. No transaction and no row lock is open during the wait.
36. A press outside a dialog whose target is not an element (document, window, text node, null) does not
    throw. A press on the text of a toast still keeps the dialog open.
37. A confirmed payout refreshes the payout request list, every open payout request, and the pending
    obligations.
38. In "Edit transaction" and "Edit income" a malformed transaction link does not disable the save
    button. A click shows the reason under the field, announces it, and sends nothing. An E2E asserts
    the viewport at 320x568, 375x667, 768x1024 and 1440x900.
39. `RECEIPT_DROPPED_ONCHAIN_HASH` is journalled when the replaced or removed link named a transfer
    the row still holds, whether the hash is recorded on the row or stands only in the link.
    Replacing a file, or a link without a hash, journals nothing. A new link that names ANOTHER
    transfer journals it whenever the row still holds the old one.

PR #1715, fix round 2

40. The receipt error scrolls into view only after a press on the submit button, only when the receipt is
    what blocks the submit, and on every such press. Leaving the link field never scrolls. This holds in
    every form that uses `ReceiptInput`.
41. An Etherscan answer that says "rate limit" in `message` with an empty `result` is "verifier
    unavailable", never "not found" or "pending", also when the one repeat is already spent.
42. A link field refuses bare hashes and malformed transaction links locally and asks for the full transaction link, in uk and en. No raw
    server text is shown. Hash fields still accept a bare hash.
43. The refusal panel does not ask to check the hash when the hash is right: not in a block yet, too few
    confirmations, or reverted. An ADMIN still sees the hint about manual confirmation.
44. Two clicks in one tick on the release button in "Check a hash", or on "Confirm" in the payout
    confirmation dialog, send one request. A later click works after a refusal.

Gates

25. Unit, integration, finance E2E, typecheck, ESLint, `i18n:extract` with 0 missing, and the mutation
    gate with 0 survivors against the base, on Node 22.

## Contract names (fixed for all leaves)

New API error codes (HTTP 400 unless stated), explicit ids `api-error.<CODE>`:

- `FINANCE_TX_NOT_FOUND_ONCHAIN`
  - uk: `Транзакцію з таким хешем не знайдено в мережі. Перевірте хеш або спробуйте за кілька хвилин`
  - en: `No transaction with this hash was found on the network. Check the hash or try again in a few minutes`
- `FINANCE_TX_PENDING_ONCHAIN`
  - uk: `Транзакція ще не потрапила в блок. Спробуйте за кілька хвилин`
  - en: `The transaction is not in a block yet. Try again in a few minutes`
- `FINANCE_TX_REVERTED_ONCHAIN`
  - uk: `Мережа відхилила цю транзакцію, тому кошти не переказано. Потрібен новий переказ`
  - en: `The network reverted this transaction, so no funds were transferred. A new transfer is needed`
- `FINANCE_TX_VERIFIER_UNAVAILABLE` (HTTP 503)
  - uk: `Сервіс перевірки транзакцій тимчасово недоступний. Спробуйте пізніше`
  - en: `The transaction verification service is temporarily unavailable. Try again later`
- `FINANCE_TX_HASH_HELD_BY_DELETED`
  - uk: `Цей хеш закріплено за видаленим записом. Його можна звільнити у вікні «Перевірити хеш»`
  - en: `This hash belongs to a deleted record. You can release it in the "Check a hash" window`
- `FINANCE_RESTORE_TX_HASH_ALREADY_CONSUMED`
  - uk: `Відновити запис не можна: хеш його транзакції вже записано для іншої виплати чи доходу`
  - en: `This record can't be restored: its transaction hash is already recorded for another payment or income`

Other names:

- `DepositVerification.failure?: 'NOT_FOUND' | 'PENDING' | 'REVERTED' | 'UNAVAILABLE'`. Absent on a
  mined, successful transfer.
- New claim purpose: `SALARY`, `referenceId` = the salary transaction id.
- The window from criterion 6 is called `Перевірити хеш` / `Check a hash`.

## File ownership

Finance API paths are in `apps/api/src/finance`, finance web paths in
`apps/web/app/routes/_authenticated/finance`.

| Leaf                        | Wave | Owns                                                                                                                                                                                                                                            |
| --------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A payout settlement         | 1    | `payout-confirmation.service.ts`, `payout-settlement.service.ts`, `payout-settlement-drop.util.ts`, new `payout-settlement-steps.util.ts`, the API specs of these                                                                                |
| B shared contract, verifier | 1    | `packages/shared/src/schemas/finance/validation.ts`, `packages/shared/src/schemas/api-errors/finance-invoices/*`, the `api-error.*` ids in both `messages.po`, `etherscan.service.ts`, `__test-helpers__/etherscan-fake.ts`, their specs         |
| C finance display           | 1    | `components/finance/ConfirmPayoutDialog.tsx`, `FromTo.tsx`, `create-transaction/shared.tsx`, `ObligationPreviewBanner.tsx`, `utils/tx-date.ts`, `ValidateDialog.tsx`, `packages/shared/src/i18n/format.ts`, their tests                          |
| D documents and toast       | 1    | `documents/components/*`, the shared dialog and sheet primitives in `components/ui`, their tests                                                                                                                                                |
| E API hash claims           | 2    | `onchain-claim.service.ts`, `onchain-tx.ts`, `salary-payment.service.ts`, `transaction-trash.service.ts`, `admin-income.service.ts`, `income-receipt.service.ts`, the admin-edit service, then the verifier codes in the payout services, specs |
| F web hash forms            | 2    | `usePayoutPaymentForm.ts`, `PayoutPaymentForm.tsx`, `PayoutDetailDialog.tsx`, `CompanySharePayoutModal.tsx`, `PaySalaryDialog.tsx`, `ConfirmPayoutDialog.tsx`, every other finance form with a hash, their tests                                |
| G release window            | 3    | a new dialog in `components/dialogs/`, `index.tsx`, `api.ts`, its tests and E2E spec                                                                                                                                                            |
| Planner                     | all  | this file, `docs/design/release-onchain-hash.md`, `i18n:extract` and both `messages.po` after each wave, fixes to existing E2E specs                                                                                                            |

## Allowed differences between the two payout paths

| Field                             | `confirmPayout`                                                                                                  | `manualConfirmPayout` / `payPayoutRequest`                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| receiver of `PAYOUT_CONFIRMED`    | the recipient the operator chose                                                                                 | the sole ADMIN                                                                                  |
| method marker (`senderLabel`)     | `PAYOUT_METHOD:<CRYPTO or CASH>`                                                                                 | the marker of its own method                                                                    |
| hash without an on-chain transfer | `null`                                                                                                           | a generated `0xMANUAL…` marker                                                                  |
| actor                             | ADMIN, or the MANAGER of the payout                                                                              | ADMIN, or the payer                                                                             |
| reviewer stamp on the `PAYOUT`    | `validatedBy` and `validatedAt`: one person reviews one row                                                      | not set: the request is settled, no row is reviewed; `PAYOUT_SETTLED` names the actor           |
| date when the operator gives none | today, with the old and the new date in the `PAYOUT_SETTLED` metadata                                            | the `PAYOUT` row keeps its date, so there is no change to record                                |
| note                              | always present; names the real operator under impersonation, then the method                                     | `manualConfirmPayout` writes the same sentence with the session user; `payPayoutRequest`: none |

The last three rows existed on the base and follow from the date policy and the contract of each
path. The fix keeps them.
Any other difference is a defect or must be added here with a reason.

## Concurrency design

**Lock order.** Not changed for the rows both paths already lock. `confirmPayout` locks the `PAYOUT`
row, then its `payout_requests` row. The request path locks the request, then the `PAYOUT` row. The
two orders are opposite, as on the base, so a mixed race can deadlock. Postgres aborts one
transaction, and `withDeadlockRetry` runs it again (3 attempts, then 409
`FINANCE_ROW_STATE_CHANGED_WHILE_EDITING`). New edges in `confirmPayout`, all after both claims: the
bundled income rows, then the rows that `applyDropProjectPayout` writes. For a drop project that step
also takes `FOR SHARE` on the `users` row of the sole ADMIN (`resolveSoleAdmin`), because the ADMIN is
the debtor of the obligations. The request path takes them in the same order, also after its claims.
The sole ADMIN lookup runs for a drop project only, so `confirmPayout` can now answer
`FINANCE_SOLE_ADMIN_REQUIRED` there.

**Guaranteed under lock.**

- The guarded `PENDING` to `PAID` update of `payout_requests` decides who books obligations. Only the
  transaction whose update returned exactly one row runs the shared steps, with the amounts of that
  returned row. The loser re-reads a PAID request and books nothing.
- The income rows become PAID before the obligations are written. The new obligation rows carry the
  same `payout_request_id`, so the other order would mark them PAID.
- `paySalary` claims the hash and changes the status in one transaction. The partial unique index on
  active claims decides a race; `23505` maps to `FINANCE_TX_HASH_ALREADY_CONSUMED`.

**Accepted best-effort** (issue #1721).

- CD-1. The receipt invoice is created after the commit, as in the request path. A failure is logged
  and the invoice can be created by hand. Same contract as on the base; no new backlog item.

**Helper.** `withDeadlockRetry`. The closure has no side effect outside the transaction: logging,
notifications and the invoice run after the commit.

## Assumptions

- A1-1. Finance dates use the four-digit year, because most finance dialogs already do.
- A1-2. The release window looks a hash up by value. This also covers an edited receipt, whose old
  hash no longer appears on the row.
- A1-3. The refusal that names a deleted record is for ADMIN only. Every other role keeps the generic
  code, so it does not learn that a deleted record exists.
- A1-4 (for Master). A `PENDING_PAYMENT` payout whose request is no longer PENDING is refused by
  `confirmPayout` with `FINANCE_PAYOUT_NOT_PENDING_PAYMENT`, and nothing is written. Before, the
  payout was confirmed and the request update silently matched no row. Evidence (leaf A): implemented;
  no legitimate flow needs the old behaviour. `payout_request_status` has only PENDING and PAID, so a
  request cannot be cancelled. Two writers set PAID: the request path, which flips the `PAYOUT` row in
  the same transaction, and `confirmPayout`, which claims the `PAYOUT` row first in the same
  transaction. Only `createPayoutRequest` writes a `PENDING_PAYMENT` `PAYOUT`. A `PAYOUT` row and the
  linked incomes cannot be edited or deleted. So current code cannot leave this pair of statuses. Only
  a manual data edit or an old release can, and production has no such row: the payout requests there
  were counted read-only on 2026-12-19, and there are 0 of them. The wallet lock counts PENDING requests
  only, so the refusal blocks nothing else.
- A1-5 (for Master). PR #1689 was squash-merged while this stage was running (final head `a0ca545ce`,
  squash `40b805eb3`). A direct merge of `main` gave 36 conflicts, because the squash shares no history
  with the stacked commits. The branch was synced without a force push: merge `a0ca545ce`, record
  `40b805eb3` with `-s ours` (both trees are identical), then merge `origin/main` `901831c6f`. No step
  had conflicts. The mutation gate therefore uses `901831c6f` as its base: it contains #1689, so only
  lines of this stage are mutated.
- A1-6. One malformed, `removed` or foreign log makes the whole receipt "verifier unavailable". The log
  is not skipped: skipping would lower the sum and could turn a broken answer into "wrong amount".
- A1-7. The receipt must name the same transaction hash and block as the transaction itself. Both come
  from one provider, so a mismatch means a broken or mixed answer.
- A1-8. `ETHERSCAN_API_KEY` follows the other optional credentials: an empty value counts as absent, and
  a value shorter than 8 characters stops the API at start. The deploy writes the line only for a
  non-empty secret.
- A1-9. `SubmitErrorBanner` is reused as it is, with its existing element id.
- A1-10. `deploy.yml` belongs to DevOps. The dispatcher allowed this edit for AC 30 only.
- A1-11. One repeat per check, not one per call. A single check cannot exceed the limit twice after a
  1.1 s pause, and the bound is easy to prove: five calls of 10 s at most plus 1.1 s is 51.1 s, under the
  60 s `proxy_read_timeout` of nginx. The 10 s limit now covers reading the body too.
- A1-12. `role="alert"` is in the shared `ReceiptInput`, so every form that uses it announces the error.
  The error does not scroll by itself. The submit handler of each form brings it into view (AC 40).
- A1-13. "Create transaction" checks several fields at once. The receipt is the last of them, so the form
  scrolls to the receipt error only when no other field is wrong. The other forms check the link alone or
  stop at an earlier wrong field: the two edit dialogs report a wrong amount before they check the link.
  "Attach receipt" also scrolls when the server refuses the receipt, because that error uses the same place.
- A1-14. AC 43 also covers `FINANCE_TX_NOT_CONFIRMED_ONCHAIN` (too few confirmations). The review named
  only the pending and reverted answers, but this hash is right too.
- A1-15. A link field refuses a bare hash and a malformed transaction link locally. Any other text that is
  not a link still goes to the server, as before.
- Merge check for #1712 and #1716 (no task file change needed there). The Etherscan check runs before the
  settlement transaction opens, so a retry after a deadlock never repeats the call. Each settlement step
  is one whole transaction inside `withDeadlockRetry`: a repeat starts from a rolled-back state, and
  invoices, logs and the audit run once, after the commit. The project row lock of #1712 does not
  conflict with the foreign key locks that settlement takes.

## Known limits

- Rate limit. One check makes 3 calls in a row (transaction, receipt, head block), or 4 when the
  payment date is checked too. Etherscan documents 3 calls per second for the free plan. The first
  refused call of a check is repeated after 1.1 s. A second refusal in the same check fails closed: the
  user gets "verifier unavailable" and can try again, and nothing is written. Checks are not queued, so
  several payments confirmed at the same second can still meet the limit.
- The live call with a real key is not tested here. The dispatcher checks it after the deploy.
