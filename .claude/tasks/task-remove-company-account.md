# Task: remove Company Account from the CRM, "to zero" (plan)

Owner goal 2026-12-15. Base: `origin/main` @ `4c3341a13`; round 2 re-checked against `0a5b710cf`, round 3 against `0aa478d38`. Plan only: no product code changes in this branch.

**Binding owner decisions (do not re-ask):**

- OD-1. Remove Company Account everywhere: the shared USDT wallet, its derived balance, deposits,
  dividends, the `/admin/wallet` page, the `COMPANY_ACCOUNT` funding source.
- OD-2. Remove the "company owes" debtor as well. Wherever the company is the debtor of an IOU /
  obligation, the debtor becomes **the single ADMIN** ("Админ будет один").
- OD-3. Physical removal: DROP the table, columns and enum values with a **fail-loud** migration
  (refuses when a precondition fails, never silently loses data). Prod DDL ships only through the
  deploy pipeline (`deploy.yml` + `scripts/devops/deploy-stack-on-vps.sh`).
- OD-4. MANAGER finance parity (#1640) stays; only its `COMPANY_ACCOUNT` paths go.

**Owner answers to the decision brief (2026-12-16, binding, not A1 calls):**

- OD-5 (was Q1). **Write the company balance off to zero.** The derived company balance `B` is not
  transferred to the admin. It disappears from the books. Every holding (ADMIN, MANAGER, SENIOR, DROP,
  any user) and the former partner's partner-account figure are identical before and after S3a.
- OD-6 (was Q2). Payouts go to the single ADMIN's personal USDT wallet, still verified on-chain, and
  are credited to `A`'s holding.
- OD-7 (was Q3). **Just delete the company requisites.** New contracts get no requisites block. Signed
  contracts keep their own copy. No copy into templates.
- OD-8 (was Q7). Dropped by the owner ("there is nothing there, the question is meaningless"); with
  OD-5 it is moot: no holding moves, so the former partner's legacy figure cannot move.
- Q4, Q5, Q6: the owner kept the recommendations. They are recorded under "Assumptions" (Q4: refuse
  on unexpected rows; Q5: keep the archive 30 days after S3b; Q6: "Owes the company" wording out of
  scope). The Q5 / Q6 silence deadlines stand (§4).

Glossary (`CONTEXT.md`): **Company account** = shared USDT wallet, `COMPANY_DEPOSIT` verified via
Etherscan. **Dividend** = `DIVIDEND_TO_ADMIN` (company account → admin balance) + `DIVIDEND_TAX`.
**Company IOU** = `pending_obligations.debtor_type = 'COMPANY'` (paired visible row
`SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT`, `sender_label = 'COMPANY'`).

---

## 1. Inventory

### 1.0 How it was generated (re-run before each stage)

```bash
# base set (task brief) — 362 files @ 4c3341a13
git grep -il 'company.\?account\|companyAccount\|COMPANY_ACCOUNT'
# synonym union — 504 files @ 4c3341a13 (base + 142 delta)
git grep -il -E 'company.?account|companyAccount|COMPANY_ACCOUNT|COMPANY_DEPOSIT|companyDeposit|dividend|settleByCompany|settle-company|isInternalCompanySide|computeCompanyAccountBalance|requisites_?markdown|requisitesMarkdown|company.?wallet|company.?balance|treasury|fundingSource|funding_source|admin/wallet|debtor_?type'
```

The union over-matches on purpose: `fundingSource` also carries the surviving values
`ADMIN_PERSONAL` and `RETAINED` (#1594), `debtor_type` also carries `ADMIN`/`DROP`/`TOV`, and
`treasury` / `dividend` hit unrelated text (legal knowledge, `hr-accounting-methods.ts`, design
bundles). Each stage planner filters its own slice by symbol, not by this regex.

| Layer                                  | base (362) | union (504) | of union: tests |
| -------------------------------------- | ---------- | ----------- | --------------- |
| `apps/api/src/finance`                 | 138        | 194         | 142             |
| `apps/api/src/contracts`               | 12         | 14          | 7               |
| `apps/api/src/database` (schema, seed) | 13         | 20          | 10              |
| `apps/api/src` other                   | 15         | 19          | 6               |
| `apps/api/drizzle` (manual SQL)        | 11         | 21          | 0               |
| `apps/web/app`                         | 58         | 78          | 42              |
| `apps/e2e`                             | 24         | 36          | 35              |
| `packages/shared/src/schemas`          | 27         | 31          | 13              |
| `packages/shared/src/i18n` (en, uk)    | 2          | 2           | 0               |
| `docs/**`                              | 36         | 50          | 0               |
| `.claude/**`                           | 15         | 27          | 0               |
| `.github/**`                           | 3          | 3           | 0               |
| `scripts/**`                           | 6          | 6           | 1               |
| `CONTEXT.md`, `apps/api/eslint.config.mjs` | 2      | 2           | 0               |

Symbol fan-out (files in `apps/` + `packages/`, catalogs excluded): `fundingSource` 159,
`'COMPANY'` 125, `etherscan` 128 (most stay — payout path), `settleByCompany` 97, `COMPANY_DEPOSIT` 67,
`DIVIDEND_TO_ADMIN` 48, `computeCompanyAccountBalanceFromLedger` 42, `debtorType` 37,
`COMPANY_ACCOUNT_RECEIVER` 26, `requisitesMarkdown` 21, `COMPANY_ACCOUNT_LABEL` 18,
`DIVIDEND_TAX` 10, `isInternalCompanySide` 4, `admin/wallet` 5.

### 1.1 DB schema (`apps/api/src/database/schema/*`)

- Table `company_account` (`companyAccount` in `schema/finance.ts`): `wallet_address`,
  `confirmation_threshold` (default 12), `requisites_markdown`, `updated_by`, `updated_at`. Single row.
  No manual SQL file creates it (it came from the squashed baseline); `2026-06-29_company_account_requisites_markdown.sql` only `ALTER`s it.
- Enum `transaction_type` (`schema/enums.ts`): values `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN`,
  `DIVIDEND_TAX` (the last is never emitted by code — only listed in `admin-summary.service.ts`,
  `profit-layer.ts`, web `constants.ts` / `FromTo.tsx`).
- Enum `pending_obligation_debtor_type`: value `COMPANY` (target of OD-2). `ADMIN` already exists
  ("an admin owes the senior personally (reserved)") with `debtor_user_id`.
- `transactions.funding_source varchar(16)`: values `COMPANY_ACCOUNT` (goes), `ADMIN_PERSONAL`,
  `RETAINED` (stay) — so the **column stays**; only the value goes.
- `transactions.sender_label` / `receiver_label` = `'COMPANY'` (`COMPANY_ACCOUNT_LABEL`) on company-side rows.
- Partial unique indexes keyed on the doomed enum values: `uq_transactions_company_deposit_tx_hash`,
  `uq_transactions_dividend_idempotency_key`, `uq_transactions_company_deposit_idempotency_key`.
- `consumed_tx_hashes.purpose = 'COMPANY_DEPOSIT'` rows (the table itself **stays**: payout path
  `PAYOUT` purpose uses it).
- `payout_requests.contract_address` = company wallet address (recipient of the senior/drop payout).
- `schema-ddl-coverage.spec.ts` (`company_account` entry), `privileges/privilege-classes.ts`,
  `pg-errors.ts`, seed: `seed.ts`, `seed/finance.ts`, `seed/users.ts`.

### 1.2 Manual SQL re-applied on every deploy (OD-3 hazard)

`deploy-stack-on-vps.sh` runs each wired file with `psql -v ON_ERROR_STOP=1` on **every** deploy (no
applied-migrations registry). About half of the calls also pass `--single-transaction` (the recent
data-fix files do); the rest rely on the file's own transaction control. After the DROP, these wired
files would error or re-create dropped objects and **must be edited / unwired in the same PR as the
DROP**. "Wired" = referenced by a `deploy-stack-on-vps.sh` step **and** the `deploy.yml` copy list
(counts re-measured @ `4c3341a13`: `git grep -c <file>` per script):

| File (`apps/api/drizzle/manual/`)                    | Refs sh / yml | Breaks after DROP because                                                       |
| ---------------------------------------------------- | ------------- | ------------------------------------------------------------------------------- |
| `2026-06-29_company_account_requisites_markdown.sql` | 2 / 5         | `ALTER TABLE company_account` → relation does not exist                         |
| `2026-07-04_audit_hardening_constraints.sql`         | 2 / 4         | `CREATE UNIQUE INDEX IF NOT EXISTS … WHERE type = 'DIVIDEND_TO_ADMIN'` → invalid enum literal |
| `2026-07-27_consumed_tx_hashes.sql`                  | 3 / 5         | backfill reads `type = 'COMPANY_DEPOSIT'`, `funding_source = 'COMPANY_ACCOUNT'` |
| `2026-10-03_company_account_label_code.sql`          | 2 / 4         | writes `'COMPANY'` labels (harmless after rewrite, but obsolete)                |
| `2026-10-18_db_grants.sql` (GENERATED)               | 2 / 8         | `GRANT … ON public.company_account` → relation does not exist                   |
| `2026-10-18_db_privileges_check.sql` (GENERATED)     | 4 / 4         | expects `company_account` in class A → fail-loud check fails                    |
| `2026-12-06_retained_iou_close.sql`                  | 3 / 4         | compares `debtor_type = 'COMPANY'` without `::text`; the comparison is planned even on its "already applied" path |
| `2026-12-07_finance_create_idempotency.sql`          | 2 / 4         | index `WHERE type = 'COMPANY_DEPOSIT'` → invalid enum literal                   |

The two GENERATED files are never edited by hand: their source is
`apps/api/src/database/privileges/privilege-classes.ts`, regenerated with
`pnpm --filter @crm/api db:privileges:generate` (both files' headers say so).

**Not wired (history only, no edit required):** `2026-08-12_admin_income_drop_backfill_apply.sql`
(deliberately unwired: listed in `KNOWN_NOT_WIRED` in `check-prod-ddl-wiring.py`; its single hit in
each deploy script is a comment explaining that), `2026-07-15_settle_phantom_cleanup*.sql`,
`2026-07-27_drop_share_pending_parity_backfill.sql` (its only `deploy.yml` hit is a comment),
`manual-private/2026-12-06_retained_iou_listing.sql`. Other wired files that match the §1.0 regex
(`2026-07-27_drop_cascade_origin_marker.sql`, `2026-08-12_drop_obligation_company_name_snapshot.sql`,
`2026-08-19_senior_drop_income_idempotency_index.sql`) mention company terms only in comments;
`2026-08-07_job_sourcing.sql` has an unrelated `job_exclusion_kind` value `'COMPANY'`. None needs an edit.

**After S3a, before S3b (checked):** none of the wired files re-inserts a company row or raises on
neutralised data. `2026-07-27_consumed_tx_hashes.sql`: its `COMPANY_DEPOSIT` / `COMPANY_ACCOUNT`
backfill selects 0 rows, `ON CONFLICT DO NOTHING`. `2026-12-06_retained_iou_close.sql`: returns on its
run marker (see S3a precondition P0 for why the marker must already be set). S3a still unwires it,
because its input (`debtor_type = 'COMPANY'` rows) is gone and it runs post-swap (§3.3 "Wiring"). Both
break **only** at S3b (an enum literal that no longer exists is rejected when the statement is
planned, even with zero rows), so the consumed-hashes edit belongs to S3b, not S3a.

**Deploy order (checked, `deploy-stack-on-vps.sh`).** The script runs under `set -euo pipefail`. Most
SQL steps run **before** `up -d --remove-orphans` (Step 3) swaps the images, but **not all**: the
multipart-salary activate file, the `drop_cascade_origin` marker SECOND PASS (Step 3.5), the one-time
retained IOU close, the one-time cash-manager snapshot backfill and the second privileges check run
**after** the swap (the comment above the database-privilege-grants block lists them). A refused
pre-swap file aborts the deploy with the old image still serving; a refused post-swap file fails the
deploy with the **new** image already serving. Between a successful pre-swap step and the swap, the
**previous** image serves the migrated data for a short time (hence contract C1 in §5). The block
comment above the grants step also fixes an invariant the new files must keep: **every file that
creates a table, view or sequence is applied before `2026-10-18_db_grants.sql`.**
Exact placement of the new files: S3a §3.3 "Wiring", S3b §3.4 "Wiring".
Wiring mirrors that change together (DevOps zone): `.github/workflows/deploy.yml` (copy-compose
`source:` list, hard-required rollback list), `scripts/devops/deploy-stack-on-vps.sh`,
`docs/runbooks/deployment.md` §9, `scripts/devops/check-prod-ddl-wiring.py` (mirror invariant).

### 1.3 Shared (`packages/shared/src/schemas/`)

- `finance/company-account.ts` (whole file): `companyAccountSchema`, `updateWalletSchema`,
  `updateRequisitesSchema`, `COMPANY_REQUISITES_MAX`, `createCompanyDepositSchema`,
  `companyDepositStatusSchema`, `companyDepositSchema`, `depositStatusSchema`, `createDividendSchema`.
- `finance/enums.ts`: `COMPANY_ACCOUNT_LABEL`, `salaryFundingSourceSchema`
  (`['COMPANY_ACCOUNT','ADMIN_PERSONAL']`), `COMPANY_ACCOUNT_RECEIVER`, `manualPayoutMethodSchema`
  (`COMPANY_ACCOUNT` member), transaction-type enum members.
- `finance/income.ts`, `payout.ts` (settle-company funding refine), `transaction.ts`, `validation.ts`,
  `admin.ts`, `edit-cascade/types.ts`, `finance.ts` barrel, `zod-errors.ts` (`REQUISITES_TOO_LONG`).
- Error codes `api-errors/finance-invoices/{codes,fallback-en,messages,params}.ts` (company-account /
  deposit / dividend / wallet-not-configured codes).
- Specs: `finance.company-account-label.spec.ts` (whole), `finance.spec.ts`, `finance/*.spec.ts`,
  `createAdminIncomeSchema.spec.ts`, `edit-cascade.spec.ts`, `finance.zod-error-codes.spec.ts`,
  `zod-errors.spec.ts`, `finance.money-floor.spec.ts`, `finance.receipts.spec.ts`,
  `finance.salary-pay-amount.spec.ts`.
- i18n: `i18n/locales/{en,uk}/messages.po` — ~65 msgids each about company account / dividend /
  deposit / wallet (`git grep -c -i 'company account\|рахун.* компан\|дивіденд\|dividend'`).

### 1.4 API (`apps/api/src/`)

- **Whole files to delete:** `finance/company-account.controller.ts` (`/company-account`: `GET`,
  `PATCH wallet`, `PATCH requisites`, `POST deposits` SENIOR/DROP, `GET deposits/:id/status`,
  `POST dividends`), `finance/company-account.service.ts` (`getAccount`, `updateWallet`,
  `updateRequisites`, `submitDeposit`, `getDepositStatus`, `createDividend`),
  `finance/company-account-balance.ts` (`lockCompanyAccount`, `computeCompanyAccountBalanceFromLedger`,
  `computeCompanyAccountBalanceForDisplay`, `CompanyAccountOffCurrencyError`,
  `COMPANY_ACCOUNT_FUNDING_SOURCE`), `finance/company-account-mapper.util.ts` (`toDepositDto`), their
  specs (`company-account*.spec.ts`, incl. `company-account.rbac.integration.spec.ts`).
- **Rewrite (company debtor → ADMIN, OD-2):** `finance/company-obligations.util.ts`
  (`bookCompanyObligations`), `finance/pending-settlement.service.ts` (`listCompanyObligations`,
  `settleByCompany`, `settleByCompanySourceTransaction`; the `COMPANY_ACCOUNT` funding branch goes,
  `ADMIN_PERSONAL` branch stays), `pending-settlement-tx.util.ts` (`debitsCompanyAccount`,
  `lockCompanyAccount` use), `pending-settlement.controller.ts` (`GET company`,
  `POST by-source-transaction/:id/settle-company` ADMIN+MANAGER), `pending-settlement-read.util.ts`,
  `pending-settlement-arithmetic.util.ts`, `retained-share.util.ts` (`const COMPANY`),
  `drop-distribution.util.ts`, `edit-cascade*.ts`.
- **Rewrite (payout recipient = company wallet):** `payout-request.service.ts`
  (`createPayoutRequest` reads `companyAccount.walletAddress` as `contractAddress`),
  `payout-settlement.service.ts` (`PAYOUT_TO_COMPANY_ACCOUNT`, on-chain verify against the company
  wallet + `confirmationThreshold`, `manualConfirmPayout` `COMPANY_ACCOUNT` method),
  `payout-confirmation.service.ts`, `onchain-claim.service.ts` (`creditsCompanyAccount`),
  `onchain-tx.ts`, `etherscan.service.ts` (`verifyDeposit` stays for payouts; deposit wording goes).
- **Remove `COMPANY_ACCOUNT` funding paths:** `salary.service.ts`, `salary-payment.service.ts`,
  `transaction-entry.service.ts` (`createExpense` `assertAdminOnlyCash` on `COMPANY_ACCOUNT`),
  `admin-income.service.ts` (company receiver), `admin-edit.service.ts`, `admin-edit-tx-date.helper.ts`,
  `manager-cash-write.policy.ts`, `transactions.service.ts` / `transactions.controller.ts`
  (`isInternalCompanySide` masking sentinel), `transaction-visibility.util.ts`,
  `transaction-trash.service.ts`, `finance-predicates.util.ts`.
- **Balance / summary reads:** `balance.service.ts` (`dividends`), `summary.service.ts`, `holding.ts`,
  `income-compliance.util.ts`, `profit-layer.ts`, `admin/admin-summary.service.ts`
  (+ `admin-summary.integration.spec.ts`).
- **Contracts (requisites):** `contracts/contract-templates.controller.ts`,
  `employee-contracts.controller.ts`, `employee-contracts.service.ts`,
  `onboarding-contract.controller.ts`, `signed-contracts.service.ts` all read
  `companyAccount.requisitesMarkdown` → `contract-rendering.ts` `appendCompanyRequisitesSection`
  (`## Реквизиты компании` appended to every contract snapshot), `contract-ready-check.ts`
  `assertReadyToOffer`. Decided by OD-7: S2 deletes the section and the requirement.
- **Other:** `finance/finance.module.ts` (providers), `config/throttle-decorators.ts` (deposit
  status polling throttle), `zod-exception.filter.ts` (+spec), `scripts/migrate-former-partner.runner.ts`
  (+ integration spec; `BALANCE_CHANGED` guard on company balance), `accountant-retirement.roles-matrix.unit.spec.ts`,
  `__test-helpers__/off-currency-fixture.ts`, `apps/api/eslint.config.mjs` (rule allowing
  `computeCompanyAccountBalanceForDisplay` only in `CompanyAccountService`).
- **False positives (exclude, verified):** `job-sourcing/job-sourcing.controller.ts` and
  `vacancies/*` only mention `CompanyAccountController` in a comment as a pattern precedent — reword
  the comment, no behaviour.
- Tests: ~165 test files in `apps/api/src` (most are finance specs that set up a company wallet or
  assert `COMPANY` debtor rows); each stage owns the specs of the code it changes.

### 1.5 Web (`apps/web/app/`)

- Route `routes/_authenticated/admin/wallet.index.tsx` (`/admin/wallet`) + `ChangeWalletAddressDialog.tsx`
  + `__tests__/wallet.index.test.tsx`; tab link `data-testid="admin-templates-tab-wallet"` in
  `admin/route.tsx`; `routeTree.gen.ts` regenerates.
- Stats: `stats/components/CompanyAccountCard.tsx`, `stats.tsx`, `IncomeComplianceSection.tsx`,
  `partner-accounts/ManagerStatsView.tsx`, `stats/__tests__/*`, `stats.test.tsx`, `routes/_authenticated/index.tsx`.
- Finance dialogs: `dialogs/FundingSourceFields.tsx`, `create-transaction/renderFundingSourceToggle.tsx`,
  `create-transaction/DividendFields.tsx`, `create-transaction/AdminIncomeReceiverField.tsx`,
  `create-transaction/shared.tsx`, `create-transaction/useCreateTransactionMutation.ts`,
  `CreateTransactionDialog.tsx`, `PaySalaryDialog.tsx`, `SettleSeniorPayoutDialog.tsx`,
  `PayoutPaymentForm.tsx`, `AdminEditTransactionDialog.tsx`, `hooks/usePayoutPaymentForm.ts`,
  `components/finance/ConfirmPayoutDialog.tsx` (`COMPANY_ACCOUNT` manual method), ~20 dialog tests.
- Rows / labels: `transaction-row/FromTo.tsx`, `components/counterparty-label.ts`, `TransactionRow.tsx`,
  `TransactionsTable.tsx`, `ActiveTransactionsTable.tsx`, `finance/constants.ts` (type labels),
  `finance/api.ts` (company-account client), `cascade-preview.spec.ts`.
- Profile: `user-profile/tabs/FinanceTab.tsx` (+3 tests), `components/ui/amount-currency-input.tsx`.
- Nav: no sidebar item; entry is the admin tab link above (`project-state.md` §3.1 to update).

### 1.6 E2E (`apps/e2e/tests/`)

- Delete: `phase8-payout-company.spec.ts`, `fixtures/api-helpers/company-account.ts`,
  `finance-funding-source.spec.ts` (company half).
- Edit: `drop-*.spec.ts` (9 files: confirm-payout, distribution, junior-unlock, payout-currency,
  share-usdt-income, backend-rbac-api), `senior-confirm-payout.spec.ts`, `finance.spec.ts`,
  `finance-admin-edit-tx-date.spec.ts`, `manager-cash-writes.spec.ts`, `partner-accounts.spec.ts`,
  `payout-admin-projectid-regression.spec.ts`, `phase2-auto-distribution-regression.spec.ts`,
  `senior-project-distribution-regression.spec.ts`, `transaction-receipts.spec.ts`, `fixtures.ts`,
  `fixtures/api-helpers/contract.ts`, `fixtures/mock-routes-finance.ts` (most set up a company wallet
  so a payout request can be created).

### 1.7 Gates, CI, scripts

- `.github/CODEOWNERS` (web finance comment), `.github/workflows/guard-test-gate.yml`
  (company-account controller allowlist → `company-account.rbac.integration.spec.ts`),
  `.github/workflows/deploy.yml` (§1.2).
- `scripts/devops/owner-verdict-zones.json` (`apps/api/src/**/*company-account*` zone),
  `scripts/devops/check-owner-approval.mjs`, `scripts/architect/flow-gate.mjs` (+ test;
  `CRITICAL_PATH_GLOBS`), `scripts/devops/deploy-stack-on-vps.sh`,
  `scripts/devops/drop-share-pending-parity-backfill-runbook.md`.
- Keep the critical-path globs for `wallets / transactions` — only the company-account glob goes.

### 1.8 Docs, rules, agents

- `CONTEXT.md`: terms **Company account**, **Dividend** (+ mentions in Partner account / IOU terms).
- `.claude/agents/project-state.md` §1 PHASE 8 line, §1.1, §4.4, §5.1, §3.1;
  `.claude/agents/contracts.md` §2.1 ("company-account (USDT)"), `.claude/agents/security-reviewer.md`
  (description "USDT company-account"), `.claude/skills/security-review/SKILL.md`,
  `.claude/rules/common/{model-routing,orchestration-routing,skills-invocation}.md` (trigger text
  "company-account").
- Historical (do not rewrite, add a "superseded" note only): `docs/business/2026-06-17-company-account-spec.md`,
  ADRs under `docs/architecture/` (9 files), `docs/superpowers/**` plans/specs, closed task files
  `task-salary-company-account.md`, `task-payout-company-wallet.md`.
- Live docs to edit: `docs/business/modules/finance.md`, `docs/runbooks/deployment.md`,
  `docs/design/screens/{stats,finance-list,transaction-sheet}/*.md`, `docs/i18n/context-glossary-journal.md`.
- Ignore: generated design bundles `docs/design/assets/**/_ds_bundle.js`.

---

## 2. Data

### 2.1 What was measured

- **Local `crm_db` (2026-12-16): measured, but a stale dev copy — not evidence about prod.** It lives
  in the Homebrew `postgresql@15` cluster (started for the probe, stopped after; `postgresql@16` holds
  only `crm_qa` + scratch DBs). Session `default_transaction_read_only=on`, `current_database() =
  crm_db`, `users` non-empty. The newest of its 43 `transactions` rows is dated 2026-05-05, i.e.
  before the company-account feature existed in practice, so its zeros say nothing about prod:

  | Query | Result                                                                           |
  | ----- | -------------------------------------------------------------------------------- |
  | Q-A   | 1 row, wallet not set, requisites empty, threshold 12                            |
  | Q-B   | 0 rows (`COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN`, `DIVIDEND_TAX`)                  |
  | Q-C   | 0 `COMPANY_ACCOUNT` rows (all 43 rows have `funding_source` NULL)                |
  | Q-D   | 0 rows                                                                           |
  | Q-E   | 0 company IOUs (the table is empty)                                              |
  | Q-F   | 0 consumed hashes                                                                |
  | Q-G   | 0 (no payout requests at all)                                                    |
  | Q-H   | 2 active ADMINs, both with a USDT wallet — P1 would refuse here (prod: see below) |

  The column names used in §2.2 were confirmed against this live catalog (`information_schema.columns`).
  Q-H on prod is expected to be 1 after #1640 ("single ADMIN"), which is exactly what P1 asserts.
  (Q-I was retired by OD-5; Q-M was added in round 2.)
- **Prod: not measured.** `docs/runbooks/human-only.md` §10 / §12: agents have no SSH; read-only prod
  access needs an owner grant in chat for that session.
- **Historical prod fact (dated, not current):** `2026-10-03_company_account_label_code.sql` header —
  prod read-only measurement before that PR: 0 `COMPANY_DEPOSIT` rows, 0 `DIVIDEND_TO_ADMIN` rows, 0
  prose labels. Company-funded SALARY/EXPENSE, payout credits and company IOUs were **not** counted then.

### 2.2 Queries to run (owner, or agent with a granted session), aggregates only

Session: `PGOPTIONS='-c default_transaction_read_only=on'`; first `SELECT current_database(), version();`.

```sql
-- Q-A company_account row(s) + config (no wallet value printed)
SELECT count(*) AS rows, count(wallet_address) AS wallets_set,
       count(requisites_markdown) FILTER (WHERE btrim(requisites_markdown) <> '') AS requisites_set,
       min(confirmation_threshold), max(confirmation_threshold)
FROM company_account;
-- Q-B company-typed transactions by type / status / currency
SELECT type, status, currency, count(*), sum(amount)
FROM transactions WHERE type::text IN ('COMPANY_DEPOSIT','DIVIDEND_TO_ADMIN','DIVIDEND_TAX')
GROUP BY 1,2,3 ORDER BY 1,2,3;
-- Q-C funding_source = COMPANY_ACCOUNT by type / status / currency / soft-deleted
SELECT type, status, currency, (deleted_at IS NOT NULL) AS trashed, count(*), sum(amount)
FROM transactions WHERE funding_source = 'COMPANY_ACCOUNT' GROUP BY 1,2,3,4 ORDER BY 1,2,3,4;
-- Q-D company label rows not covered by Q-B/Q-C
SELECT type, status, funding_source, deleted_at IS NOT NULL AS trashed, count(*) FROM transactions
WHERE (sender_label = 'COMPANY' OR receiver_label = 'COMPANY')
  AND type::text NOT IN ('COMPANY_DEPOSIT','DIVIDEND_TO_ADMIN') AND funding_source IS DISTINCT FROM 'COMPANY_ACCOUNT'
GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4;
-- Q-E company IOUs by status / currency
SELECT status, currency, count(*), sum(amount) FROM pending_obligations
WHERE debtor_type::text = 'COMPANY' GROUP BY 1,2 ORDER BY 1,2;
-- Q-F consumed hashes by purpose (active vs released)
SELECT purpose, (released_at IS NULL) AS active, count(*) FROM consumed_tx_hashes GROUP BY 1,2;
-- Q-G payout requests whose recipient is the company wallet, by status
SELECT pr.status, count(*) FROM payout_requests pr, company_account ca
WHERE lower(pr.contract_address) = lower(ca.wallet_address) GROUP BY 1;
-- Q-H the single-ADMIN precondition
SELECT count(*) FILTER (WHERE archived_at IS NULL) AS active_admins,
       count(*) FILTER (WHERE archived_at IS NULL AND wallet_usdt_erc20 IS NOT NULL) AS with_usdt
FROM users WHERE role = 'ADMIN';
-- Q-I (retired 2026-12-16, OD-5): the derived company balance B is written off, so no figure is
--   carried into the migration. B stays recomputable from the S3a before-image archive (§3.3).
-- Q-J company rows the migration refuses on (each must be 0, else P6/P7 refuse → Q4 assumption)
SELECT 'off_currency' AS kind, count(*) FROM transactions
WHERE funding_source = 'COMPANY_ACCOUNT' AND currency <> 'USDT'
UNION ALL
SELECT 'reverted_settled', count(*) FROM transactions      -- any settled_currency, NULL included (G2)
WHERE funding_source = 'COMPANY_ACCOUNT' AND type::text IN ('SENIOR_PENDING_PAYOUT','DROP_PENDING_PAYOUT')
  AND status::text = 'PENDING_PAYMENT'
  AND settled_amount IS NOT NULL AND settled_amount <> 0
UNION ALL
SELECT 'type_outside_known_set', count(*) FROM transactions
WHERE funding_source = 'COMPANY_ACCOUNT'
  AND type::text NOT IN ('PAYOUT','ADMIN_INCOME','SALARY','EXPENSE','SENIOR_INCOME','PAYOUT_DROP','MANAGER_PAYOUT',
                         'SENIOR_PENDING_PAYOUT','DROP_PENDING_PAYOUT');
-- Q-M (S2 deploy precondition, round 3 H4) every PENDING payout request. Before S2 every request
--   stores the company wallet current at its creation (`payout-request.service.ts`, contractAddress =
--   companyAccount.walletAddress), so a former company wallet would slip past a compare with the
--   current one; counting all PENDING requests catches both. `payout_request_status` is only
--   PENDING | PAID, so the owner clears them by paying (on-chain or `manualConfirmPayout`), there is
--   no reject status.
SELECT count(*) AS pending_requests,
       (SELECT count(*) FROM users u, company_account ca
         WHERE u.role = 'ADMIN' AND u.archived_at IS NULL
           AND lower(u.wallet_usdt_erc20) = lower(ca.wallet_address)) AS admin_wallet_is_company_wallet
FROM payout_requests WHERE status = 'PENDING';
-- Q-N (S2 precondition for the unique index, round 3 H8) payout requests with more than one
--   PAYOUT_CONFIRMED row. Must be 0; the PAYOUT family is untrashable, so trashed rows count too.
SELECT count(*) FROM (
  SELECT payout_request_id FROM transactions
  WHERE type::text = 'PAYOUT_CONFIRMED' AND payout_request_id IS NOT NULL
  GROUP BY 1 HAVING count(*) > 1) d;
-- Q-O (S3a precondition P12, round 3 H5) sides that a company arm of `isInternalCompanySide` masks
--   today and that S3a would leave unmasked: a 'COMPANY' label on a side whose user is not an ADMIN,
--   or a NULL-id side of a company-funded row whose label survives S3a, other than the two shapes
--   §3.3 "Visibility" handles. Each row must be 0 (P12).
WITH s AS (
  SELECT type::text AS type, 'sender' AS side, sender_id AS uid, sender_label AS label, funding_source AS fs
  FROM transactions
  UNION ALL
  SELECT type::text, 'receiver', receiver_id, receiver_label, funding_source FROM transactions)
SELECT s.type, s.side, coalesce(u.role::text, '-') AS role, count(*)
FROM s LEFT JOIN users u ON u.id = s.uid
WHERE (s.label = 'COMPANY' AND s.uid IS NOT NULL AND u.role::text IS DISTINCT FROM 'ADMIN')
   OR (s.fs = 'COMPANY_ACCOUNT' AND s.uid IS NULL AND s.label IS NOT NULL AND s.label <> 'COMPANY'
       AND NOT (s.type = 'ADMIN_INCOME' AND s.side = 'sender')
       AND NOT (s.type = 'PAYOUT' AND s.side = 'receiver' AND s.label = 'CheekyCheeseIT'))
GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
-- Q-P (S3b, round 3 H1) every column of any relation typed with a doomed enum (or its array type).
--   Expected: transactions.type, pending_obligations.debtor_type, and the optional class E backups
--   `_settle_phantom_backup_20260715.type` / `_drop_share_pending_parity_backup_20260727.type`
--   (`LIKE transactions INCLUDING ALL`) where present. Anything else is an unknown member (§3.4 step 2).
SELECT c.relname, c.relkind, a.attname, t.typname
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_type t ON t.oid = a.atttypid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
  AND t.typname IN ('transaction_type', '_transaction_type',
                    'pending_obligation_debtor_type', '_pending_obligation_debtor_type')
ORDER BY 1, 3;
-- Q-K size of the S3b table rewrite (sets the lock window, F10)
SELECT count(*) AS tx_rows, pg_size_pretty(pg_total_relation_size('transactions')) AS tx_size,
       (SELECT count(*) FROM pending_obligations) AS po_rows FROM transactions;
-- Q-L retained IOU close has already run on this database (S3a precondition P0)
SELECT obj_description('_retained_iou_close_backup_20261206'::regclass, 'pg_class') IS NOT NULL AS retained_close_ran;
```

Q-B, Q-D and Q-J compare `type::text` so they still parse after S3b. These exact queries also become the
**fail-loud preconditions** of the stage-3 migration (§3.3). Q-J, Q-K and Q-L were added after the
plan review (§6); Q-J was cut down and Q-M added in round 2 (OD-5, G2). Round 3 widened Q-M to every
`PENDING` request and added Q-N, Q-O and Q-P. Both Q-M columns and Q-N must be 0 before S2 deploys
(§5 S2; the S2 guard file asserts them). With OD-5 no balance figure has to be measured or confirmed
by the owner.

## 3. Migration design

### 3.1 Principle

The company stops being a party, and its balance is **written off** (OD-5). Two targets, two rules:

- **Obligations.** `debtor_type 'COMPANY'` becomes `'ADMIN'` with `debtor_user_id = A` (OD-2). `A` is
  resolved inside the migration as the only `users` row with `role = 'ADMIN' AND archived_at IS NULL`.
- **Ledger rows.** The company side of a row becomes an **empty side**: NULL id, NULL label, NULL
  `funding_source`. No company row gains a user party.

**Core invariant: S3a never writes a non-NULL value into `sender_id`, `receiver_id` or `recipient_id`.**
It only clears company references. `debitsHolding` (`holding.ts`) reads only `sender_id`.
`creditsHolding` reads `receiver_id`, `type` and, for `ADMIN_INCOME` only, `funding_source`. So the
only arm through which a holding could move is the `ADMIN_INCOME` one, and R2b closes it by clearing
that row's receiver. Every holding is unchanged by construction, and the in-transaction
post-assertion proves it on the data.

Rows whose only meaning is "money moved between the company and an admin" (dividends) or "money
arrived on the company wallet" (deposits) cannot be neutralised: S3b drops their enum values, and
`DIVIDEND_TO_ADMIN` feeds the dividends bucket of `BalanceService.getAdminBalance`. The migration
requires them to be absent (P2) and refuses otherwise.

**No write-off ledger entry is needed (checked).** No surviving report reads `B`. The only callers of
`computeCompanyAccountBalance*` are the stats card, the company funding gates in
`salary-payment.service.ts`, `transaction-entry.service.ts` and `pending-settlement-tx.util.ts` (all
removed with the company), and the `BALANCE_CHANGED` guard of `migrate-former-partner.runner.ts`
(removed in S3a). Profit (`profit-layer.ts`) classifies rows by type and receiver role, and company
rows keep both, so profit history is unchanged. `B` simply has no holder after S3a, which is what OD-5
asks for. No new owner question follows.

**Follows from OD-2 + OD-5 (line to revisit):** open company IOUs become `A`'s debts while the cash
that would have paid them (`B`) is written off, so `A` settles them from his own holding
(settle-by-admin, `ADMIN_PERSONAL`). If the owner meant open company IOUs to be written off as well,
revisit this before S2.

### 3.2 Options for existing history

| Option | What happens to company rows | Pros | Cons |
| ------ | ---------------------------- | ---- | ---- |
| **A. Neutralise the company side + before-image archive** | company label / funding → NULL; company `ADMIN_INCOME` receiver → NULL (the booker stays in `created_by`); IOU debtor `COMPANY` → `ADMIN` + `debtor_user_id = A`; before-images copied to `_company_account_removed_<yyyymmdd>` tables first | no holding moves by construction (OD-5); no new row kind, no inserted rows; code has zero company arms; enum values can go (OD-3) | `B` leaves the books (wanted, OD-5); one-off data rewrite in a critical zone |
| B. Keep as historical enum values / labels | rows untouched, code renders "legacy company" | no data rewrite | contradicts OD-1/OD-3 (enum values stay, read code keeps company arms forever) |
| C. Move company rows to an archive table and delete them from `transactions` | ledger loses rows | simple reads | breaks payout cascades and IOUs that reference the rows (FK `pending_obligations.source_transaction_id ON DELETE RESTRICT`), deletes money history, moves profit |

**Recommendation: A.** It is the only option that satisfies OD-1..OD-3 and OD-5 together. Precedent
for the before-image table: `_settle_phantom_backup_20260715` (`2026-07-15_settle_phantom_cleanup.sql`).

### 3.3 Neutralisation rules (stage S3a)

**Wiring (F4, F7).** Two new files, both run **pre-swap** (before Step 3 `up -d --remove-orphans`),
so a refusal aborts the deploy while the S2 image still serves:

1. `<yyyymmdd>_company_account_removed_backup.sql` creates the empty before-image tables
   `_company_account_removed_<yyyymmdd>_tx`, `_po` and `_ca` (`CREATE TABLE IF NOT EXISTS`, no data,
   no comment). It is wired with the other relation-creating files, **before
   `2026-10-18_db_grants.sql`** (the invariant in the comment above the grants block). The three
   tables go into class E of `apps/api/src/database/privileges/privilege-classes.ts` plus a
   `MANUAL_DDL_RELATIONS` entry; `pnpm --filter @crm/api db:privileges:generate` regenerates
   `db_grants` and `db_privileges_check` (GENERATED files, never hand-edited). Precedent:
   `_retained_iou_close_backup_20261206`. The date literal is fixed when the file is written.
   **Column types (round 3 H2).** An explicit column list, never `LIKE … INCLUDING ALL`, and every
   enum-typed source column stored as `text`. No index, CHECK, default or FK is copied, so nothing in
   the archive depends on `transaction_type` or `pending_obligation_debtor_type` and S3b's enum swap
   never sees it. The columns cover what P5, the post-assertions, the §3.5 restore and the "`B` stays
   recomputable" claim read (`<d>` = the date literal):

   ```sql
   CREATE TABLE IF NOT EXISTS public._company_account_removed_<d>_tx (
     id uuid PRIMARY KEY,               -- transactions.id
     type text NOT NULL,                -- transaction_type   → text
     status text NOT NULL,              -- transaction_status → text
     amount numeric(20, 6) NOT NULL,
     currency text NOT NULL,            -- currency enum      → text
     settled_amount numeric(20, 6),
     settled_currency text,
     sender_id uuid, sender_label text,
     receiver_id uuid, receiver_label text,
     recipient_id uuid,
     funding_source text,
     project_id uuid, payout_request_id uuid,
     period_month text, tx_date timestamptz, deleted_at timestamptz,
     created_by uuid,
     archived_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE IF NOT EXISTS public._company_account_removed_<d>_po (
     id uuid PRIMARY KEY,               -- pending_obligations.id
     debtor_type text NOT NULL,         -- pending_obligation_debtor_type → text
     debtor_user_id uuid,
     status text NOT NULL,              -- obligation status  → text
     amount numeric(20, 6) NOT NULL,
     currency text NOT NULL,
     source_transaction_id uuid,
     archived_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE IF NOT EXISTS public._company_account_removed_<d>_ca (
     id uuid PRIMARY KEY,               -- company_account.id
     wallet_address text, confirmation_threshold integer, requisites_markdown text,
     updated_by uuid, updated_at timestamptz,
     archived_at timestamptz NOT NULL DEFAULT now());
   ```

   The uuid columns carry no FK, so a later user deletion cannot null them. The copy in the data file
   casts on insert (`type::text`, `status::text`, `currency::text`, `debtor_type::text`). The planner
   reconciles the column list with `information_schema.columns` on `crm_qa` and adds any column a
   restore needs; the "explicit list, every enum column `text`" rule is fixed. S3b step 2's catalog
   check (§3.4) proves the archive holds no column of a doomed type.
2. `<yyyymmdd>_company_account_neutralise.sql` holds the data rewrite. It is wired right after
   file 1, still pre-swap, as `psql -v ON_ERROR_STOP=1 --single-transaction` (58 of the 118 psql
   calls in `deploy-stack-on-vps.sh` already use it), so the file has **no** `BEGIN` / `COMMIT`.
   Lock timeout: the file starts with `SET LOCAL lock_timeout = '5s'`, as
   `2026-12-06_retained_iou_close_backup.sql` does (the data file `2026-12-06_retained_iou_close.sql`
   gets the same effect with `PERFORM set_config('lock_timeout', '5s', true)` inside its `DO` block).
   Rollback: the skip is **not** in SQL. Its `deploy-stack-on-vps.sh` step is wrapped in the same
   `if [ "$DEPLOY_IS_ROLLBACK" = "true" ]` block that the script puts around the retained IOU close
   step (notice line + summary line, file not applied).

The same PR **unwires `2026-12-06_retained_iou_close.sql`** (moved to `KNOWN_NOT_WIRED` in
`check-prod-ddl-wiring.py`). That file runs post-swap and reads `debtor_type = 'COMPANY'` rows; S3a
removes them. P0 below proves it has already run, so no close is lost.

**Run state (F5).** The run marker is durable state, not a recomputed delta: the comment on
`_company_account_removed_<yyyymmdd>_tx` (`obj_description(..., 'pg_class')`, the retained-close
precedent). The data file sets it as its **last statement**, inside the same transaction, after the
post-assertions. A failed run therefore leaves no marker. The file's first block reads the marker
and the company-row count (debtor `COMPANY`, `funding_source = 'COMPANY_ACCOUNT'`, a `'COMPANY'` label,
`sender_label = 'PAYOUT_METHOD:COMPANY_ACCOUNT'`, the Q-B types; trashed rows included):

| Marker | Company rows | Action |
| ------ | ------------ | ------ |
| set | 0 | `RAISE NOTICE` and skip everything, preconditions included |
| set | > 0 | `RAISE EXCEPTION`: something wrote company data after S3a (S2 must make this impossible) |
| absent | 0 | set the marker, `RAISE NOTICE 'nothing to migrate'`, skip (a fresh or scratch DB) |
| absent | > 0 | first run: preconditions, writes, post-assertions, marker |

Every comparison against a doomed literal is written `debtor_type::text = 'COMPANY'` or
`type::text IN (…)` (`funding_source` and the labels are varchar). The file then still parses after
the S3b enum swap; S3b also unwires and deletes it (§3.4).

**Preconditions** (first run only, each a `DO $$ … RAISE EXCEPTION … $$` before any write; counts
only in the message, never row values — the deploy summary is public):

- P0 the retained IOU close has run (Q-L, marker on `_retained_iou_close_backup_20261206`).
- P1 exactly one active ADMIN (Q-H `active_admins = 1`). Its `users` row is locked `FOR UPDATE`
  first, in the live API's lock order (`lockUserRowFirst`). Needed for the R1 debtor.
- P2 zero `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN` and `DIVIDEND_TAX` rows, any status, trashed rows
  included (Q-B). Prod had 0 on 2026-10-03. Such a row cannot be neutralised (§3.1) → refuse → Q4.
- P3 no `PENDING` payout request names the company wallet (`lower(contract_address) =
  lower(company_account.wallet_address)`). The S2 guard file already refused any `PENDING` request at
  all (Q-M, round 3 H4), so the only request P3 can find is one the S2-era old image created in the
  seconds before the swap. Such a request cannot settle on-chain after S2 (runtime refusal, §5 S2), so
  it stays `PENDING` and P3 sends it to the owner. Comparing with the current company wallet is enough
  here: S2 removes the endpoint that updated the COMPANY wallet, so that address is frozen, and a request
  the old image creates after the S2 guard can only store it. Requests the S2 API creates store `A`'s
  personal wallet, and that wallet cannot change while any request is `PENDING` (fix round 1, F3).
  Re-checked because a payment that lands on the company wallet must not be credited to `A` (the
  wallet is written off, OD-5).
- P5 the before-image row counts equal the counts about to be updated (asserted after the copy).
- P6 Q-J `off_currency = 0` and `type_outside_known_set = 0`. Neutralising such a row would move no
  holding (core invariant), but it is evidence of a company write path this plan never analysed —
  the same refusal-to-assume as `assertNoOffCurrencyCompanyRows`. Any row → refuse → Q4.
- P7 Q-J `reverted_settled = 0`, **whatever its `settled_currency`, NULL included** (round 2, G2:
  `assertNoOffCurrencyCompanyRows` refuses a `PENDING_PAYMENT` company IOU with a non-zero
  `settled_amount` whose `settled_currency` is NULL or not USDT, and the round-1 query only counted
  `settled_currency = 'USDT'`). Such a row is a reopened IOU whose settled part was paid from the
  company. After R1 its debtor is `A`, and settle-by-admin would pay only the remainder, so the
  company-paid part would silently stay "settled" with no source. That is a per-row money call →
  refuse → Q4.
- P12 Q-O returns no row (round 3 H5): no side that a company arm masks today would lose its mask.
  Two shapes are refused: a `'COMPANY'` label on a side whose id is a user who is not an ADMIN today
  (for example the former partner, now MANAGER: NULLing the label would show his name to non-ADMIN
  viewers), and a NULL-id side of a company-funded row whose label survives S3a, other than the two
  shapes §3.3 "Visibility" handles. Clearing that id instead is not an option: `debitsHolding` reads
  `sender_id`, and the core invariant forbids moving a holding. Any row → refuse → Q4 (per-row call).
  A `'COMPANY'` label on an ADMIN's side is not refused: `isAdminPartner` keeps masking it.

Retired in round 2 (OD-5): P4 (balance equals a confirmed constant — nothing is transferred), P8
(self-transfer guard — no sender becomes `A`), P9 (PAYOUT state guards for the inserted companion —
nothing is inserted), P10 (PAID label row not company-funded — R3 sets no party, G3), P11 (PAYOUT
sender role — no companion row).

**Status, soft delete, currency (F2).** Every company row is rewritten, whatever its status and
whether it is trashed. Because no party is written, a trashed row restored later moves exactly the
holdings it would have moved before S3a. A former company row that is still unpaid (an open IOU, a
`PENDING` row) is paid after S3a like any other row: from `A`'s holding through the
`ADMIN_PERSONAL` path. That is the same consequence as the open IOUs in §3.1 (OD-2 + OD-5). Currency is closed by
P6. The holding invariant below is stated over `PAID`, non-trashed rows, which is what `HOLDING`
reads.

**Writes** (each keyed on the old value; no row is inserted):

- R1 `pending_obligations`: `debtor_type 'COMPANY'` → `'ADMIN'`, `debtor_user_id = A`, all statuses
  (the S3b enum swap needs this anyway). `HOLDING` does not read this table. The visible IOU rows
  (`SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT`, written by `bookCompanyObligations` with
  `sender_id = NULL`, `sender_label = 'COMPANY'`; a company-settled one carries the company funding
  marker) → `sender_label = NULL`, a company `funding_source` → `NULL`, `sender_id` stays NULL.
  `RETAINED` closes keep `funding_source = 'RETAINED'`. NULL rather than `ADMIN_PERSONAL`: that marker
  says "`A` paid it personally", which is false for a company-paid settle. The debtor stays readable
  through the obligation (`debtor_user_id = A`).
- R2a company-funded outflows (`SALARY`, `EXPENSE`, `SENIOR_INCOME`, `PAYOUT_DROP`, `MANAGER_PAYOUT`
  with `funding_source = 'COMPANY_ACCOUNT'`; stamped today with `sender_id = NULL`, label
  `'COMPANY'`): `sender_label = NULL`, `funding_source = NULL`. `sender_id` and the receiver are not
  touched. No holding moves: there is no sender to debit, and a receiver's credit depends only on the
  type (a company-funded `MANAGER_PAYOUT` credits its manager before and after).
- R2b `ADMIN_INCOME` into the company pool (today `receiver_id` = the ADMIN who booked it,
  `funding_source = 'COMPANY_ACCOUNT'`, `sender_label` = the client's company name,
  `created_by` = the booker; `AdminIncomeService`): `receiver_id = NULL`, `recipient_id = NULL`,
  `receiver_label = NULL`, `funding_source = NULL`. The sender label (client name) stays. Why the
  receiver goes: `creditsHolding` credits `ADMIN_INCOME` to its receiver unless the funding is
  `COMPANY_ACCOUNT`, and the `getAdminBalance` income bucket reads `recipient_id ?? receiver_id` with
  the same exclusion. Clearing only the funding would credit the booker — possibly the former partner,
  whose partner-account figure would then move. Profit and manager earned classify `ADMIN_INCOME` by
  type and project (`profit-layer.ts` `ADMIN_INCOME: 'PROFIT_INCOME'`, `managerEarnedSql` by
  `manager_id`), so they do not move. Other receiver readers, checked in round 2: income compliance
  (`income-compliance.util.ts`) keys `ADMIN_INCOME` evidence by project and type, not by receiver;
  `getTotalEarned` counts no plain `ADMIN_INCOME` for an ADMIN (only `ADMIN_INCOME_CASH` /
  `ADMIN_INCOME_CRYPTO`); `managerMoneyScope` reads `ADMIN_INCOME` only through the `manager_id`
  snapshot branch (it is a profit type, not a `CASH` party type), and the former partner's
  `managerReadScope` legacy branch is by period. None moves. The S3a planner still checks
  `admin-edit.service.ts`, web `FromTo` and `migrate-former-partner.runner.ts` and records the result
  in the stage file.
- R2c `PAYOUT` credited to the company (`sender_id` = the requester, `receiver_id = NULL`,
  `receiver_label = 'CheekyCheeseIT'`, `funding_source = 'COMPANY_ACCOUNT'` set by
  `applyPayoutPaidCascade`): `funding_source = NULL` only. That is exactly the shape the manual
  `ADMIN_USDT` / `CASH` methods leave today. The requester is debited once before and after; `PAYOUT`
  credits nobody. A company `PAYOUT` that was also confirmed through `confirmPayout` keeps its
  `PAYOUT_CONFIRMED` row unchanged.
- R3 remaining `sender_label` / `receiver_label = 'COMPANY'` rows (Q-D) → label `NULL`. **No party is
  set**, whatever the status or type (round 2, G3), so no row starts debiting or crediting anyone.
- R3b `PAYOUT_CONFIRMED` rows that `confirmPayout` wrote with the company method carry
  `sender_label = 'PAYOUT_METHOD:COMPANY_ACCOUNT'` (`confirmPayout` stores `PAYOUT_METHOD:<method>`,
  and `manualPayoutMethodSchema` allows `COMPANY_ACCOUNT` today) → label `NULL`. Their parties and
  funding are not touched. The code only writes this marker and never parses it, so nothing reads
  the method back after S2 narrows the schema.
- R4 `consumed_tx_hashes` rows with `purpose = 'COMPANY_DEPOSIT'` are **kept unchanged**. They still
  stop a hash from being reused by a payout (a security property; `purpose` is varchar, not an enum).
- The `company_account` row is copied to `_company_account_removed_<yyyymmdd>_ca` (wallet,
  threshold, requisites). It is not dropped in S3a, and no runtime code reads the table after S3a
  (S3a AC 6).

**No `B` audit figure.** The file neither stores nor prints `B` (the deploy summary is public). The
`_tx` archive holds the before-image of every row that `B` summed, so `B` stays recomputable from the
archive with the old formula for as long as the archive lives (Q5 assumption: 30 days after S3b).

**Holding invariant and post-assertions (F1, OD-5).** Before the writes, the file captures into a
temp table, for **every** user (any role, archived included), per currency and `period_month`, the
raw sums of the rows `creditsHolding` and `debitsHolding` select over `PAID`, non-trashed rows
(holding.ts's sets, written in SQL; raw sums, so no exchange rate enters), plus the three
`getAdminBalance` buckets (income, dividends, expenses) per user. After the writes, still inside the
transaction, it asserts:

- every captured sum is identical (so every holding, legacy and in hand, and every admin balance is
  unchanged; the partner-account figure is a function of those holdings and of `managerEarnedSql`,
  whose inputs S3a does not touch);
- zero rows with `debtor_type::text = 'COMPANY'`, zero with `funding_source = 'COMPANY_ACCOUNT'`, zero
  with a `'COMPANY'` label, zero with `sender_label = 'PAYOUT_METHOD:COMPANY_ACCOUNT'`;
- for every archived row, each of `sender_id`, `receiver_id`, `recipient_id` is NULL or equal to its
  before-image (the core invariant, on the data);
- the number of rewritten rows equals the before-image counts, and `count(*)` of `transactions` is
  unchanged (nothing inserted).

Any failure → `RAISE`, the transaction rolls back, and no marker is set. Then the marker comment.

**What changes, by reader.** Holdings, `getAdminBalance`, partner accounts, profit, manager earned
and income compliance: nothing (above). The readers that branch on `COMPANY_ACCOUNT` or the
`'COMPANY'` label lose those arms in the same PR: `holding.ts`, `balance.service.ts`,
`finance-predicates.util.ts`, `pending-settlement-*.ts`, `edit-cascade-apply.util.ts`,
`admin-edit-tx-date.helper.ts`, `onchain-claim.service.ts`, `onchain-tx.ts`. Visible effects:

- company labels render as the house name instead of the company-account alias (below);
- open former-company IOUs list `A` as debtor (OD-2, §3.1);
- **follows from OD-1 (line to revisit):** a former company row loses the company date lock
  (`isTxDateLocked`, `txDateSnapshotPredicates`) and the company arm of the `needsReconfirm` guard.
  It keeps every other freeze: `tx_hash`, `settled_amount`, the PAID money-field rule in
  `AdminEditService`, and the untouchable `PAYOUT` family. From then on it behaves like a NULL-funded
  row of its type. A date move on it moves no holding except a credit-type receiver's period split,
  the same freedom an `ADMIN_PERSONAL` row of that type has today.

**Visibility after neutralisation (`isInternalCompanySide`, `mapTx`).** Today a side is masked as
"internal" for every non-ADMIN viewer (MANAGER included: `mapTx` treats only ADMIN as privileged) when
it is the company label, a `COMPANY_ACCOUNT` row with a NULL side, a live ADMIN user, or an orphaned
`ADMIN_PERSONAL` payer. S3a renames the predicate to `isInternalHouseSide` (round 3 H9; the S3b grep
counts the old name) and replaces its two company arms with two shape arms that hold no company
literal:

1. **An empty side: NULL id and NULL label.** That covers the outflow and IOU sender sides (R1, R2a,
   R3) and the `ADMIN_INCOME` receiver side (R2b). It also masks any other empty side, which only
   masks more: an empty side carries no identity, and masking renders the house name instead of
   nothing.
2. **The sender side of an `ADMIN_INCOME` whose receiver side is empty** (round 3 H5, second shape).
   A company `ADMIN_INCOME` is booked with `sender_id = NULL` and `sender_label` = the client's
   company name (`admin-income.service.ts`, both insert sites), and today the
   "`COMPANY_ACCOUNT` funding with a NULL side" arm masks that client name for non-ADMIN viewers.
   After R2b its funding is NULL, so without this arm the client name would appear. An ordinary
   `ADMIN_INCOME` always has a receiver, and S2 removes company-pool booking, so this shape matches
   exactly the former company rows. The mapper passes the row type and the other side's id and label.

The `PAYOUT` receiver side keeps the label `'CheekyCheeseIT'`, the house name, so it renders the same
text before and after. Every other side that a company arm masks today and that neither arm covers
after S3a is refused by P12 (Q-O): a `'COMPANY'` label on a non-ADMIN user's side, or another
NULL-id side of a company-funded row with a surviving label. In the ADMIN view, web `FromTo` renders
an empty side as the house name. This is asserted, not assumed: S3a AC 5.

One visible exception, checked in round 2: a company `ADMIN_INCOME` booked by a user who is not an
ADMIN today (the former partner, now MANAGER) names that user as receiver. `isInternalCompanySide`
does not mask that side (it has an id, and the role is not ADMIN), so a MANAGER who can read the row
sees the user's name before S3a and the house name after it. That masks more, never less. The booker
stays in `created_by`.

### 3.4 Physical removal (stage S3b, its own deploy after S3a is verified on prod)

**Wiring.** One file, `<yyyymmdd>_company_account_drop.sql`. It is wired pre-swap and **before
`2026-10-18_db_grants.sql`**, so the grants re-apply to the view it re-creates in the same deploy. It
runs as `psql -v ON_ERROR_STOP=1 --single-transaction` (no `BEGIN` / `COMMIT` in the file). Everything
below runs only inside the guard `IF EXISTS (SELECT 1 FROM pg_enum … 'COMPANY_DEPOSIT')`, so the second
run, after the swap, does nothing. (The earlier claim "deploy runs `psql` without `-1`" was wrong;
see §6.)

**Lock window (F10).** `SET LOCAL lock_timeout = '5s'` and `SET LOCAL statement_timeout` sized from
Q-K. The column type change rewrites `transactions` and `pending_obligations` under
`ACCESS EXCLUSIVE`, and `CREATE INDEX CONCURRENTLY` is not allowed in a transaction, so the old image
cannot read either table for the measured window. If the lock is not granted within 5 s, the file
refuses, the deploy aborts before the swap, the old image keeps serving, and the next deploy retries.
Q-K is measured right before merge, and the owner picks a quiet hour.

Steps:

1. Re-assert the S3a post-assertions with `::text` comparisons, and assert that the S3a marker is set.
   Fail loud if anything wrote company data in between.
2. **Dependency set (F3).** Read from the catalog (`pg_depend`, `pg_constraint`, `pg_index`,
   `pg_trigger`, `pg_rewrite`, `pg_attrdef`, `pg_proc` source text) every object that depends on
   `transactions.type`, `pending_obligations.debtor_type` or either enum type, and assert that it
   equals the list hard-coded in the file. Known members today:
   - the view `non_deleted_transactions` (`SELECT * FROM transactions WHERE deleted_at IS NULL`;
     re-created in six files, latest `2026-12-06_expense_attribution.sql`; granted in
     `2026-10-18_db_grants.sql`). A view blocks `ALTER COLUMN TYPE`.
   - `ck_transactions_manual_salary_idempotency_key` (`type <> 'SALARY' OR …`, `NOT VALID`) and any
     other CHECK whose expression compares the column to a literal. The stored expression holds the
     literal typed to the column's enum (`'SALARY'::transaction_type`). After the rename that type is
     the old one, and `ALTER COLUMN … TYPE` re-parses every dependent expression against the new
     column type, so the comparison has no operator and the rewrite fails. `NOT VALID` changes
     nothing here: it only means the CHECK is re-created `NOT VALID`. The label `'SALARY'` surviving
     the swap does not help either; the cast target is the problem. Precedent: step 3 of
     `2026-11-28_role_type_drop_accountant.sql` refuses when an index or default names `::role`,
     because "the column rewrite could not rebuild it on the new type". Round 2 (G4) disputed this;
     it stands, see §6. Not run empirically in round 2; S3b AC 2 proves it on `crm_qa`.
   - every partial or expression index that compares `type` to a literal, plus the three company
     indexes (`uq_transactions_company_deposit_tx_hash`,
     `uq_transactions_dividend_idempotency_key`, `uq_transactions_company_deposit_idempotency_key`).
   - the trigger `trg_transactions_salary_creation_intent_immutable` is `BEFORE UPDATE OF
     salary_creation_intent` and does not depend on `type`. The catalog check confirms it stays out.
   - the S2 partial unique index `uq_transactions_payout_confirmed_per_request` (`WHERE type =
     'PAYOUT_CONFIRMED' …`, round 3 H8): its predicate holds a literal of the old type, so it is
     dropped and re-created like the other partial indexes.
   - **Columns of other relations (round 3 H1).** The set also holds every column whose type is
     either enum or its array type, read from `pg_attribute` (Q-P), the same way step 1 of
     `2026-11-28_role_type_drop_accountant.sql` finds the `role` columns. Required members:
     `transactions.type`, `pending_obligations.debtor_type`. Optional members, present only where
     their data-fix file ran (`MANUAL_DDL_RELATIONS` says prod did not carry the 07-27 table on
     2026-10-18): `_settle_phantom_backup_20260715.type` (`2026-07-15_settle_phantom_cleanup.sql`
     and `…_auto.sql`) and `_drop_share_pending_parity_backup_20260727.type`
     (`2026-07-27_drop_share_pending_parity_backfill.sql`). Both are `LIKE transactions INCLUDING
     ALL`, never dropped (their `DROP TABLE` lines are comments), so each has a `transaction_type`
     column and copies of the `transactions` indexes and CHECKs from its creation day, including
     partial indexes with enum literals. Any other column, for example in the hand-made
     `salary_month_shift_backup`, is an unknown member → refuse. The S3a archive tables are never
     members (all `text`, H2), and the check proves it.
3. Capture the view's ACL (`pg_class.relacl`), then drop the view, the CHECKs and the indexes of the
   set, and the three company indexes.
3b. **Backup tables to `text` (round 3 H1).** For each optional backup that exists
   (`to_regclass(...) IS NOT NULL`): drop every index and CHECK on it that references its `type`
   column, enumerated from the catalog (a backup needs no index or CHECK; a predicate typed to the
   old enum would block the type change), then `ALTER TABLE … ALTER COLUMN type TYPE text USING
   type::text`. The rows stay byte-for-byte readable, nothing is deleted, and the table drops out of
   the dependency set. Dropping the backups instead would delete finance data, an owner call
   (`live-db-access.md`); converting needs none, so it is the default and no question is raised.
4. Enum swap for `transaction_type`: rename the old type, create the new one without
   `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN` and `DIVIDEND_TAX`, run
   `ALTER COLUMN type TYPE transaction_type USING type::text::transaction_type`, then drop the old
   type.
5. The same swap for `pending_obligation_debtor_type` without `COMPANY`.
6. Re-create the view from its latest definition, restore its ACL dynamically from step 3, and
   re-create the CHECKs (`NOT VALID` where they were) and the non-company indexes. Assert that the
   dependency set equals the step 2 list minus the dropped company indexes and minus the backup
   columns converted in step 3b (Q-P then returns only `transactions.type` and
   `pending_obligations.debtor_type`).
7. `DROP TABLE company_account`. The before-image copy from S3a stays (Q5).

Same PR, so the next deploy re-applies cleanly:

- Remove `company_account` from class A of `privilege-classes.ts` and regenerate `db_grants` /
  `db_privileges_check`. The archive tables stay in class E until Q5 drops them, and their backup
  file stays wired: on a fresh database, the privileges check needs them to exist.
- Drop the company statements from the re-applied files `2026-07-04_…`,
  `2026-07-27_consumed_tx_hashes.sql` and `2026-12-07_finance_create_idempotency.sql`, and from any
  other wired file that `git grep -i -E 'COMPANY_DEPOSIT|DIVIDEND_|company_account|''COMPANY'''` finds
  in `apps/api/drizzle/manual/`. `2026-08-12_…` is not wired (`KNOWN_NOT_WIRED`); edit it only for
  hygiene. That grep also finds the `company_account` comparison in the S2 guard file
  (`<yyyymmdd>_payout_wallet_switch_guard.sql`, §5 S2 gate 1): delete it there (the file has long
  since set its marker), keeping the index statement.
- The two optional backup tables keep their rows, now with a `text` `type` column (step 3b). They
  stay in class E and in `MANUAL_DDL_RELATIONS`. Their `why` text records the conversion.
- Unwire and delete `2026-06-29_company_account_requisites_markdown.sql`,
  `2026-10-03_company_account_label_code.sql` and the S3a data file. That means the copy list, the
  hard-required list, the `deploy-stack-on-vps.sh` steps and `deployment.md` §9, with the
  `check-prod-ddl-wiring.py` mirror kept green. `2026-12-06_retained_iou_close.sql` was already
  unwired in S3a. Delete it here.
- Drizzle schema: remove `companyAccount`, the enum members and the indexes; update
  `schema-ddl-coverage.spec.ts`.

### 3.5 Rollback story (state it in each PR body)

- **No code-only rollback past S3b.** An image rollback to a pre-S3b commit runs old code against a
  missing table / enum values. S3b adds its SQL file to the `deploy.yml` hard-required list, so the
  existing "Verify rollback target commit has all hard-required files" step refuses such a rollback
  by construction (the floor moves; update `deployment.md` §9).
- **Rollback past S3a** (data) = forward fix: restore the before-images from
  `_company_account_removed_<yyyymmdd>_tx` / `_po` / `_ca` with a reviewed SQL file (S3a inserts no
  rows, so nothing has to be deleted) through the same pipeline. Last
  resort: the nightly `pg-backup.sh` dump. Before each of S3a / S3b the owner runs an on-demand
  backup and the deploy's backup-freshness step must be green (human-only item).
- S1 / S2 are ordinary code PRs: image rollback works until S3a (S2 keeps reading both company and
  `ADMIN` debtor rows, so rolling S2 back after S3a would hide nothing but would re-enable company
  writes — the next forward deploy then finds "marker set, company rows present" and raises, which
  is the intended alarm). A rollback deploy skips the S3a file (its `deploy-stack-on-vps.sh` step sits in a
  `DEPLOY_IS_ROLLBACK` shell guard, §3.3).

---

## 4. Decision brief

The owner answered the round-1 brief on 2026-12-16 (OD-5..OD-8 in the header). **No owner question is
open.** What is left of the brief:

- Q4 (refuse on unexpected rows), Q5 (keep the before-image tables 30 days after S3b) and Q6
  ("Owes the company" on partner accounts is out of scope) are recorded as Assumptions with their
  recommended answers. The silence deadlines still stand: the owner can override Q5 until
  2026-12-30 18:00 Kyiv and Q6 until 2026-12-23 18:00 Kyiv. After that the Assumption is final.
- Q4 fires only if a P2 / P6 / P7 / P12 refusal fires at deploy time (or the S2 guard finds a duplicate
  `PAYOUT_CONFIRMED` pair, Q-N). It then comes back as a per-row
  decision (aggregates only), not as a new design question.
- Two consequences of the owner's answers are recorded as "follows from" lines, not as questions:
  open company IOUs become the admin's debts while the company cash is written off (§3.1, OD-2 +
  OD-5), and former company rows lose the company date lock (§3.3, OD-1). Each names the line to
  revisit if the owner meant otherwise.
- The write-off needs no ledger entry (§3.1: no surviving report reads `B`), so no new question was
  raised for it.

The round-1 brief text is kept in git history (`0a9506fbd`), not here, so the brief holds no answered
question.

---

## 5. Stage plan

Each stage = one PR, one deploy, dispatched to a `role: stage-planner` (`contracts.md` §2.4) with this
file as the spec. Order is strict: S1 → S2 → S3a → S3b → S4. All of S1–S3b are **critical-path**
(`contracts.md` §2.1: finance, RBAC/masking, wallets/company-account, Drizzle migrations) →
`security-reviewer` mandatory, per-leaf critical boundary applies (money/RBAC/migration leaves stay on
Claude; i18n catalog and cosmetic leaves may offload).

Fixed cross-stage contracts:

- C1 Until S3a ships, read paths accept **both** `debtor_type 'COMPANY'` and `'ADMIN'` and still count
  historical `COMPANY_ACCOUNT` rows; only writes change in S1/S2.
- C2 `etherscan.service` `verifyDeposit` and `consumed_tx_hashes` stay (payout path); only
  company-deposit callers go.
- C3 MANAGER parity (#1640): `ADMIN_PERSONAL` paths and manager settle-by-snapshot stay unchanged.
- C4 Every stage re-runs §1.0 and lists the remaining hits in its PR body; the count must fall.

### S1 — Web: remove company UI (Coder zone, critical: finance UI / role-gating)

Scope: §1.5 + web i18n msgids (§1.3 catalogs, only strings that become unused) + web E2E that only
drive removed UI. Remove `/admin/wallet` route, its tab link and dialog; `CompanyAccountCard`; funding
toggle (`FundingSourceFields`, `renderFundingSourceToggle` → `ADMIN_PERSONAL` only); `DividendFields`;
`COMPANY_ACCOUNT` option in `ConfirmPayoutDialog`, `PaySalaryDialog`, `SettleSeniorPayoutDialog`,
`AdminIncomeReceiverField`; company client calls in `finance/api.ts`. `FromTo` / `counterparty-label`
keep rendering historical `'COMPANY'` rows until S3a (C1).
AC: (1) no web route / component / API call for company account, deposits, dividends; (2) every
funding-carrying form sends an **explicit** `fundingSource: 'ADMIN_PERSONAL'` (or `ADMIN_USDT` / `CASH`
method), never omits it — `paySalaryFieldsSchema.fundingSource` is required today (the `enums.ts`
comment claiming an absent SALARY source defaults to `COMPANY_ACCOUNT` is stale; S2 deletes it), and a
unit test per dialog asserts the sent body; (3) unit + E2E green, removed specs listed; (4) design-gate / responsive rules
followed for the touched dialogs. Verify: `pnpm --filter @crm/web typecheck test`, E2E finance specs,
manual-qa pass on finance dialogs as ADMIN and MANAGER.

### S2 — API + shared: stop company writes (Coder zone + one DevOps leaf, critical)

Decided by OD-6 (recipient) and OD-7 (requisites). Delete the company-account controller/service/mapper and the deposit/dividend
endpoints; Zod narrows `salaryFundingSourceSchema`, `manualPayoutMethodSchema`, settle funding to
`ADMIN_PERSONAL` / `ADMIN_USDT`; `bookCompanyObligations` books `debtor_type 'ADMIN'` with
`debtor_user_id = A` and is **renamed** (`bookAdminObligations`, with `company-obligations.util.ts`;
round 3 H9, the S3b grep counts the old name); `settleByCompany*` → settle-by-admin, **renamed** in API, route and web (the
S3b grep in AC 5 counts the old name, so keeping it is not an option); payout recipient = `A`'s personal USDT wallet (OD-6) with confirmation threshold
moved to config; contracts stop appending company requisites (OD-7): `appendCompanyRequisitesSection`
and its requisites read go, the contract-ready check stops requiring them, new contracts carry no
requisites block, and signed contracts keep their stored copy (nothing copied into templates); error codes and messages for removed paths go;
`guard-test-gate.yml` allowlist entry removed (DevOps leaf, cross-zone recorded in the stage file).
**In-flight payouts (checked; rewritten in round 3, H4).** Today `payPayoutRequest`
(`payout-settlement.service.ts`) verifies a settlement on-chain against the **current**
`companyAccount.walletAddress` / `confirmationThreshold`, not against the request's stored
`payout_requests.contract_address`, and every request created before S2 stores a company wallet
(`payout-request.service.ts`). Under OD-5 a payment that lands on the company wallet must not credit
`A` (that wallet is written off). Three gates keep "no company-wallet request is ever settled
on-chain after S2":

1. **Deploy gate (automated).** S2 ships one SQL file, `<yyyymmdd>_payout_wallet_switch_guard.sql`,
   wired pre-swap as `psql -v ON_ERROR_STOP=1 --single-transaction`, everything inside one `DO`
   block. On its first run (no marker) it refuses when Q-M's `pending_requests` > 0 (the owner first
   pays every `PENDING` request: `payout_request_status` has no reject value), when
   `admin_wallet_is_company_wallet` > 0 (then gate 2 could not tell the two wallets apart), when
   Q-N > 0 (H8), or when `company_funded_partial_obligations` > 0 (fix round 1, F4: a `PENDING`
   obligation whose source row was already partly settled from the company account; S2 writes only
   `ADMIN_PERSONAL`, so nothing could close it). The fourth check matches
   `funding_source = 'COMPANY_ACCOUNT'` only. A partly settled source row with a NULL sender and
   no `COMPANY_ACCOUNT` marker is not counted: it passes the guard, and a later settle fails closed (refused, no
   money moves). It then creates the H8 index and sets its run marker, a comment on that index. Later
   runs see the marker and skip, so a legitimate `PENDING` request never blocks a deploy. The
   `company_account` read sits inside the skipped block (PL/pgSQL plans a statement only when it
   runs), and S3b deletes that read (§3.4 "Same PR"). DevOps leaf: the copy list, the
   `deploy-stack-on-vps.sh` step and `check-prod-ddl-wiring.py`. Not the hard-required list: that
   would move the rollback floor to S2, and §3.5 keeps S1 / S2 image-rollbackable until S3a. If the
   mirror check demands it, the planner records why in the stage file.
2. **Runtime refusal, on-chain path.** `payPayoutRequest` is the only path that credits without a
   human. After S2 it settles a request only when the stored `contract_address` equals `A`'s current
   USDT wallet (`resolveSoleAdmin`, lowercase compare). Otherwise it throws `409
   FINANCE_PAYOUT_WALLET_NOT_CURRENT` (new code, `uk` + `en`), writes nothing, and the request stays
   `PENDING`. That catches a request the old image created between the gate-1 check and the swap,
   and a request issued before `A` changed wallets (today's behaviour for the company wallet is the
   same: verification uses the current wallet). The check is a positive match, so it reads no
   `company_account` row and survives S3a and S3b. Verification then runs against that wallet with
   the threshold from config.
3. **S3a P3** re-checks the database before the data rewrite (§3.3).

The manual paths keep no wallet rule. `manualConfirmPayout` (ADMIN only, `@Roles('ADMIN')` plus a
service check) and `confirmPayout` are a person with finance authority stating where the money
landed, and the method marker records it. A transfer to the wallet plays no part in them. A
race-window request whose sender really paid the company wallet therefore reaches the owner (P3, or
`A` himself declining the manual confirm), never an automatic credit.
This replaces the round-2 rule "verify each request against its stored `contract_address`". That
rule existed only for in-flight pre-S2 requests, and the owner-accepted Q-M = 0 precondition leaves
none, so refusing the race-window ones enforces OD-5 + Q-M. It adds no money decision.

**Transfer must postdate the request (round 3 H3, security property).** `verifyDeposit`
(`etherscan.service.ts`) checks the recipient, the exact amount (in `payPayoutRequest`) and the
confirmations. It does not check when the transfer happened, and the consumed-hash registry only
stops reuse. The company wallet received only company traffic. `A`'s personal wallet is in general
use, and its history is public, so a requester could submit an old, unconsumed transfer of exactly
the payable amount (say, `A` moving his own funds) and settle the payout without paying. S2 adds
the check: `verifyDeposit` takes a `notBefore` instant (the request's `created_at`), fetches the
block of the crediting log (`eth_getBlockByNumber`, Etherscan proxy module, `timestamp`), and refuses
with `FINANCE_PAYOUT_TX_BEFORE_REQUEST` when the block timestamp is earlier. It fails closed: an
unreadable or missing timestamp refuses, like the other verification steps. The keyless dev/test
branch is untouched (production already refuses there). The exit for an honest transfer sent before
the request was created is `manualConfirmPayout` by `A`. Residual risk, stated in the PR body: a
third party's later transfer of exactly the payable amount to `A`'s wallet still passes. The sender
address stays audit data, not a gate: the `etherscan.service.ts` comment explains that staff
withdraw straight from exchanges.
**Resolver for `A` (F8).** One function, `resolveSoleAdmin(tx)` in `apps/api/src/finance/`, used by
every write that books `A`: IOU debtor, settle-by-admin, payout recipient. It reuses the predicate of
`activeAdminIds` (`apps/api/src/job-sourcing/health/active-admins.ts`: role `ADMIN`, not archived),
moved to `apps/api/src/common/` so job sourcing and finance share one definition. Inside the write
transaction it locks the matching `users` rows `FOR UPDATE` (the `lockUserRowFirst` order). If the
count is not exactly 1, it throws `409 FINANCE_SOLE_ADMIN_REQUIRED` (new code in
`packages/shared/src/schemas/api-errors/`, `uk` + `en` messages). A payout whose `A` has no USDT
wallet throws the existing wallet-not-set error. It never falls back to "the first admin". The seed
has two ADMINs (`apps/api/src/database/seed/users.data.ts`), so the seed and the E2E fixtures that
rely on two ADMINs are in S2 scope: one becomes MANAGER, as on prod after #1640.
**Payouts after S2 debit the requester once and credit one recipient once (OD-6, round 2 G1, round 3 H6).** Today the
request path (`createPayoutRequest`) inserts a `PAYOUT` with `sender_id` = the requester and
`receiver_id = NULL`; `applyPayoutPaidCascade` flips it to `PAID` and inserts no credit row, so a
manual `ADMIN_USDT` / `CASH` payout raises nobody's `HOLDING` (`creditsHolding` has no `PAYOUT` arm).
`confirmPayout` inserts a `PAYOUT_CONFIRMED` that copies the requester into `sender_id`; together with
the `PAYOUT` row that debits the requester twice (pre-existing). S2:

1. **Who is credited (round 3 H6).** The credit is a `PAYOUT_CONFIRMED` with `sender_id = NULL`,
   `sender_label = 'PAYOUT_METHOD:<method>'` and the payout amount. Its receiver depends on the
   entry point:
   - The cascade (`applyPayoutPaidCascade`, reached from `payPayoutRequest` on-chain and from
     `manualConfirmPayout`, which is ADMIN only) credits `A` (`receiver_id = recipient_id = A`,
     `resolveSoleAdmin`). On-chain the money is in `A`'s wallet, and the manual actor is `A`.
   - `confirmPayout` (`payout-confirmation.service.ts`) credits **the recipient the actor chose**, as
     today. An ADMIN actor must pick an active ADMIN, which under P1 / `resolveSoleAdmin` is `A`. A
     MANAGER may pick himself or an active ADMIN (`assertManagerCashPartyAllowed`, D-PAYER). This
     keeps the owner's MANAGER finance parity (OD-4, C3: the MANAGER has the confirm-payout button).
     The web dialog preselects `A`. Forcing the credit to `A` here would be a money change to
     parity; the plan does not make it.
2. `confirmPayout` stops copying the requester: its row gets `sender_id = NULL` and the same label.
3. **One credit row per request, and where the cascade inserts it (round 3 H7).** The two manual
   claims already exclude each other. If `confirmPayout` runs first, it flips the request
   `PENDING → PAID`, and the cascade then refuses at its own conditional claim
   (`FINANCE_PAYOUT_REQUEST_ALREADY_PAID`). If the cascade runs first, the `PAYOUT` row is `PAID`, and
   `confirmPayout` refuses on its `PENDING_PAYMENT` guard (`FINANCE_PAYOUT_NOT_PENDING_PAYMENT`). Inside
   the cascade, the bulk `UPDATE … WHERE payout_request_id = :id` ("Mark linked SENIOR_INCOME", no type
   filter) flips the `PAYOUT` row before the targeted `PENDING_PAYMENT → PAID` update. That update
   therefore returns 0 rows, and the "already-`PAID`" fallback is the **normal** path, not a race
   branch. The credit insert goes **after the two branches join on `payoutRow`**, at one insert site
   (an insert in the first branch only would never run). It reads the `PAYOUT` row and copies
   `amount`, `currency`, `project_id`, `payout_request_id`, `period_month` and the manager snapshot
   (`incomeManagerSnapshot`, as `confirmPayout` does), `tx_hash`, and the `tx_date` the cascade just
   stamped (`paymentTxDate`, or the row's existing date).
4. **Database backstop (round 3 H8).** The partial unique index `uq_transactions_payout_confirmed_per_request`
   on `transactions (payout_request_id) WHERE type = 'PAYOUT_CONFIRMED' AND payout_request_id IS NOT
   NULL` is created by the S2 guard file (gate 1 above) after it asserts Q-N = 0. A duplicate
   found there is a pre-existing double credit, a per-row money call, so the file refuses and the
   rows go to the owner as aggregates (Q4 rule). It does not fall back to a weaker check. The
   index is declared in the Drizzle schema and `schema-ddl-coverage.spec.ts`. Error mapping: both insert
   sites map a `23505` on this constraint (`uniqueViolationConstraint`, as the cascade already does
   for `uq_payout_requests_txhash_paid`) to the error their claim raises
   (`FINANCE_PAYOUT_REQUEST_ALREADY_PAID` in the cascade, `FINANCE_PAYOUT_NOT_PENDING_PAYMENT` in
   `confirmPayout`), never to a 500.
5. The requester's only debit stays the `PAYOUT` row. Web `FromTo` renders the payer of such a row
   through its payout request, not the raw marker label.

The planner checks the other readers of `PAYOUT_CONFIRMED.sender_id` (`migrate-former-partner.runner.ts`,
`managerMoneyScope`, `transaction-visibility.util.ts`) and records the result. Historical double-debit
pairs are pre-existing and outside this plan: S2 files a follow-up issue (risk: a SENIOR later promoted
to MANAGER brings the double debit into a holding that is read).
Preconditions at deploy: Q-B `COMPANY_DEPOSIT` with status `PENDING` = 0 (owner / granted session).
Both Q-M columns = 0 and Q-N = 0, measured by the owner before merge and asserted by the S2 guard
file at deploy (gate 1).
AC: (1) no endpoint writes company data; (2) RBAC integration specs (real DB, 403) for the changed
settle and payout routes; (3) money tests: settle, payout, salary, expense, admin income unchanged for
`ADMIN_PERSONAL`; (4) historical company rows still listed and counted (C1); (5) on-chain wallet
gate (H4): a request whose stored `contract_address` is a company wallet, and one storing a former
wallet of `A`, are refused by `payPayoutRequest` with `409 FINANCE_PAYOUT_WALLET_NOT_CURRENT` (nothing
written, request still `PENDING`); a request storing `A`'s current wallet verifies against it; the
guard file refuses on a seeded `PENDING` request, on `A`'s wallet equal to the company wallet and on a
seeded duplicate `PAYOUT_CONFIRMED` pair, and a second run with the marker set skips even with a
`PENDING` request present; (6) `resolveSoleAdmin`: one
test each for 0, 1 and 2 active ADMINs (0 and 2 → `409 FINANCE_SOLE_ADMIN_REQUIRED`, no row written)
and one for a missing USDT wallet on payout; (7) per entry point — on-chain pay, `manualConfirmPayout`
with each method, `confirmPayout` by an ADMIN, and `confirmPayout` by a MANAGER who picks himself —
the requester's `HOLDING` falls by the payout amount exactly once, the credited recipient's (`A`, or
that MANAGER) rises by it exactly once, no other holding moves, and exactly one `PAYOUT_CONFIRMED`
exists for the request, carrying the `PAYOUT`'s `period_month`, manager snapshot, `project_id` and
`tx_date`; the second call in each order (`confirmPayout` then the cascade, the cascade then
`confirmPayout`) is refused with the claim error and writes nothing; a forced `23505` on
`uq_transactions_payout_confirmed_per_request` maps to that claim error at both insert sites; (8) a
generated contract has no requisites block and the contract-ready check passes without company
requisites; (9) transfer age (H3): a verified transfer whose block timestamp is before the request's
`created_at` is refused with `FINANCE_PAYOUT_TX_BEFORE_REQUEST`, one at or after it passes, and an
unreadable timestamp refuses (fail closed). Verify: `pnpm --filter
@crm/api typecheck test` + integration on `crm_qa`, `pnpm --filter @crm/shared test`, E2E payout specs,
mutation gate on changed money files.

### S3a — Data neutralisation (Coder zone + DevOps wiring leaf, critical; back to the owner only if a P2 / P3 / P6 / P7 / P12 refusal fires, Q4)

§3.3. Two SQL files (before-image tables, then the data rewrite) wired pre-swap as §3.3 "Wiring"
says. The archive tables go into class E with regenerated privilege files, and
`2026-12-06_retained_iou_close.sql` is unwired. The code drops the transition arms in the same PR:
company debtor reads, `COMPANY_ACCOUNT` branches in the readers listed in §3.3, the two company arms
of `isInternalCompanySide` (the predicate is renamed `isInternalHouseSide` and gets the two shape arms
of §3.3 "Visibility"; round 3 H9), `computeCompanyAccountBalance*`, and every runtime read of the
`company_account` table. The `payPayoutRequest` wallet gate stays: it reads no `company_account` row
(§5 S2 gate 2). That is safe by deploy order (§1.2): the data file runs pre-swap, so a
refusal aborts the deploy before the new image starts, and the new image never runs on unmigrated
data. On success, the S2 image serves the migrated rows for the seconds before the swap, which C1
covers.
AC: (1) each of P0–P3, P5–P7 and P12 has a red test on `crm_qa` (seeded violation → `RAISE`, nothing
written, no marker); P7 has one case with `settled_currency` NULL and one with a non-USDT value (G2);
(2) the four run states of §3.3 each have a test: a second run on migrated data skips (0 rows
updated, preconditions not evaluated); a seeded company row after the marker raises; a DB with no
company rows skips and sets the marker; (3) write-off invariant test on a seeded `crm_qa`: the
fixture has company rows in both periods, an `ADMIN_INCOME` company row booked by the other admin
(the former partner), a trashed company row, a company `PAYOUT`, a company-funded `MANAGER_PAYOUT`,
a `'COMPANY'`-label row of each Q-D shape, and open and settled company IOUs. After the run every
user's `HOLDING` (legacy and in hand), every `getAdminBalance` bucket and the former partner's
partner-account balance are identical to before; profit (`profit-layer.ts`), `getTotalEarned` and
income compliance are unchanged for every user; `count(*)` of `transactions` is unchanged; no
`sender_id` / `receiver_id` / `recipient_id` gained a non-NULL value it did not have; (4) Q-A…Q-J
re-run on prod after the deploy show zero company rows (owner / granted session); (5) masking test:
for one neutralised row of each rewritten type (R1 IOU row, R2a outflow, R2b `ADMIN_INCOME`, R2c
`PAYOUT`, R3 label row), `mapTx` output for SENIOR, DROP, JUNIOR and MANAGER viewers is identical
before and after the migration, except the §3.3 "Visibility" exception (an `ADMIN_INCOME` booked by
the former partner turns from his name to the house name, tested as such), and the ADMIN view
renders the empty side as the house name. The R2b case asserts both sides: the client-name sender
side stays masked through shape arm 2, and the receiver side through shape arm 1 (H5). Two more
fixtures: a `'COMPANY'`-labelled side carrying an ADMIN's id is masked before and after
(`isAdminPartner`), and one carrying a MANAGER's id makes P12 refuse (AC 1). An ordinary
`ADMIN_INCOME` (with a receiver) renders its client name before and after, so arm 2 does not over-mask; (6) no
runtime code path compares a column to `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN`, `DIVIDEND_TAX` or debtor
`COMPANY`, and none reads the `company_account` table (grep in `apps/api/src` = 0 outside specs), so
S3b is schema-only.
Verify: run the deploy's SQL sequence twice on a `crm_qa` copy seeded with company rows; integration
specs; owner on-demand backup before merge.

### S3b — Physical DROP (Coder + DevOps zones, critical)

§3.4 and §3.5. Merge only after S3a's post-deploy check is green on prod, and after Q-K is measured.
AC: (1) the file refuses on a DB that still has company rows or has no S3a marker; (2) the dependency
set assertion (§3.4 step 2) refuses when an extra dependent object is seeded, and the enum swap with
the view / CHECK / index re-create runs twice on a `crm_qa` copy (second run a no-op), once with
both optional backup tables present (created by their data-fix files, so they carry the copied
indexes and CHECKs) and once with them absent; with them present, step 3b leaves their row counts
unchanged and their `type` column `text`, and Q-P afterwards lists only `transactions.type` and
`pending_obligations.debtor_type`; a seeded extra table with a `transaction_type` column makes step 2
refuse; the view's
grants are identical before and after; (3) every §1.2 file re-applies cleanly after the DROP (the full
`deploy-stack-on-vps.sh` DDL sequence on a scratch DB, including both privileges checks); (4)
`check-prod-ddl-wiring.py` green, `company_account` gone from `privilege-classes.ts`, rollback floor
moved; (5) a lock-timeout test: with a concurrent transaction holding a lock on `transactions`, the
file refuses within `lock_timeout` and leaves the schema unchanged; (6) this command prints nothing
outside the allowlist in the PR body (the before-image table names, the `consumed_tx_hashes`
`purpose` value, `job_exclusion_kind` `'COMPANY'`, the Q6 partner-account wording):

```bash
git grep -n -i -E 'company.?account|COMPANY_DEPOSIT|DIVIDEND_TO_ADMIN|DIVIDEND_TAX|computeCompanyAccountBalance|settleByCompany|bookCompanyObligations|isInternalCompanySide' -- apps/ packages/
git grep -n -E "'COMPANY'" -- apps/ packages/
```

### S4 — Docs, rules, gates (Architect zone; DevOps leaf for gate files; not critical)

§1.7 and §1.8: `CONTEXT.md` (remove **Company account**, **Dividend**; IOU wording "the admin owes"),
`project-state.md` (§1 PHASE 8 → "removed 2026-12 (task-remove-company-account)", §1.1, §4.4, §5.1,
§3.1), `contracts.md` §2.1 wording, `security-reviewer.md`, `security-review` skill, routing rule
trigger texts, `owner-verdict-zones.json`, `flow-gate.mjs` globs (+ test), CODEOWNERS comment,
"superseded" notes on historical specs/ADRs (no rewrite). Can run in parallel with S3b review.
AC: §1.0 base command returns only the allowlisted historical files listed in the PR body.

---

## Assumptions

Money / RBAC items below are **not** A1 calls (`autonomy-levels.md`: no A1 in critical zones); each is
either a direct consequence of a binding owner decision (cited) or is in the decision brief.

- Follows from OD-1: `DIVIDEND_TAX` goes with dividends (the glossary ties it to the company account;
  code never emits it). P2 refuses if any row exists, which routes it to Q4.
- Follows from OD-2 ("the debtor becomes the single ADMIN", literal): IOUs of manager-scope projects
  also get debtor `A`; the manager keeps settle-by-snapshot (OD-4, C3). If the owner meant otherwise,
  revisit this line before S2.
- Follows from OD-1 + OD-5: S3a neutralises company sides (labels, funding and the company
  `ADMIN_INCOME` receiver go to NULL) and writes no party, so every holding and the partner-account
  figure stay identical and `B` is written off. The in-transaction post-assertion proves it (§3.3).
- Follows from OD-2 + OD-5: open company IOUs become `A`'s debts while the company cash is written
  off, so `A` settles them from his own holding (§3.1). If the owner meant open company IOUs to be
  written off as well, revisit this before S2.
- Follows from OD-1: former company rows lose the company date lock and the company arm of the
  `needsReconfirm` guard, and keep every other freeze (§3.3 "What changes, by reader").
- Follows from OD-6 + round 2 G1: the payout credit is a `PAYOUT_CONFIRMED` with an empty sender,
  at most one per request (§5 S2).
- Follows from OD-4 / C3 + OD-6 (round 3 H6): the cascade (on-chain, `manualConfirmPayout`) credits
  `A`; `confirmPayout` credits the recipient its actor chose (`A` by default; a MANAGER may pick
  himself, as today), so MANAGER parity is kept. If the owner wants every payout credit forced to
  `A`, revisit this line before S2.
- Follows from OD-5 + the owner-accepted Q-M = 0 precondition (round 3 H4): after S2 the on-chain
  path settles only requests whose stored wallet is `A`'s current wallet. The others stay `PENDING`
  and are paid manually or go to the owner (P3). Nothing is credited or moved by the refusal.
- Follows from OD-6 "still verified on-chain" (round 3 H3, security property, not a new rule): an
  on-chain settlement must use a transfer mined at or after the request's `created_at`.
- Follows from OD-3 (round 3 H1): the two `LIKE transactions` backup tables are converted to a
  `text` `type` column in S3b, not dropped. Their rows survive. Dropping them would be a data
  deletion for the owner, and nothing requires it.
- Q4 (owner left the recommendation, 2026-12-16): S3a refuses on unexpected rows (P2, P6, P7, P12); if a
  refusal fires, the rows come back to the owner as aggregates for a per-row call.
- Q5 (recommendation recorded; owner can override until 2026-12-30 18:00 Kyiv): the before-image
  tables stay 30 days after S3b, then a small follow-up PR drops them. · reversible, rollback = one SQL file
- Q6 (recommendation recorded; owner can override until 2026-12-23 18:00 Kyiv): "Owes the company" on
  partner accounts is out of scope; the wording stays. · reversible, rollback = one copy PR
- Follows from F5 (review): the S3a run state is the archive-table comment marker, set as the last
  statement of the data transaction (§3.3 "Run state"), not a recomputed balance.
- Follows from OD-1 (security property kept, not a new rule): `consumed_tx_hashes` keeps its
  `COMPANY_DEPOSIT`-purpose rows (hash-reuse protection).
- A1 (non-critical): `TOV_INCOME` and debtor `TOV` are the corporate bank-account concept, not Company
  Account — out of scope (dead-enum cleanup follow-up). · reversible, rollback: none needed
- A1 (non-critical): `job-sourcing` / `vacancies` hits are comment-only precedents, reworded in S4. · reversible
- A1 (non-critical, deploy plumbing): S3a unwires `2026-12-06_retained_iou_close.sql` rather than
  editing it, because P0 proves it already ran and its input disappears. · reversible, rollback = re-wire one step
- Fact, not a decision: prod measurements are deploy-time checks run by the owner or an agent with an
  owner-granted read-only session (`human-only.md` §10); this plan contains no prod numbers newer than
  2026-10-03. The local `crm_db` numbers in §2.1 come from a stale dev copy.
- Fix round 2, copy (A1): the `uk` hint under the admin income receiver says that the obligation appears for
  the admin, because the system books it and the admin owes it.
- Fix round 2, web (A1): an error without an API code shows the shared readable network message, as in the
  sibling finance dialogs; the generic dialog text is the last fallback.
- Follows from the round 2 brief (QA-LOW-3: no active claim means claim it): restoring a personal
  `ADMIN_INCOME` booked before OD-HASH claims its hash at that moment. The general backfill stays in #1688.

---

## 6. Review log

Round 2 is at the end of this section. Round 1 is kept as written; where OD-5 made a round-1 fix moot
(R2d, P4, P8–P11, Q7), round 2 says so.

Plan review round 1 (2026-12-16, three reviewers, findings F1–F11, relayed by the orchestrator).
Each finding was checked against `origin/main` (4c3341a13) before the plan changed.

| ID | Sev | Verdict | Where fixed | Evidence |
| -- | --- | ------- | ----------- | -------- |
| F1 | HIGH | confirmed, fixed | §3.3 R2a–R2d, money invariant, P6/P7; §4 Q7 | `creditsHolding` (`holding.ts`) credits no `PAYOUT` and skips company `ADMIN_INCOME`; `B`'s reverted-settle term reads `PENDING_PAYMENT` rows, which `HOLDING` never reads. Re-attribution alone moves `A` by `B − ΣPAYOUT`. New: balancing rows (R2d), invariant per period, the former-partner consequence (`legacyFigure`, `partner-account.ts`) raised as Q7 |
| F2 | MED | confirmed, fixed | §3.3 "Status, soft delete, currency", P6, P9 | all company rows rewritten whatever their status or trash state; currency closed by P6 (mirrors `assertNoOffCurrencyCompanyRows`); PAYOUT family untrashable (`transaction-trash.service.ts`) and still asserted |
| F3 | HIGH | confirmed, fixed | §3.4 steps 2–6, S3b AC 2 | view `non_deleted_transactions` (latest `2026-12-06_expense_attribution.sql`, granted in `2026-10-18_db_grants.sql`) blocks `ALTER COLUMN TYPE`; `ck_transactions_manual_salary_idempotency_key` casts a literal to the old type. Catalog-derived dependency set asserted, dropped and re-created with the ACL restored; the file sits before the grants |
| F4 | HIGH | confirmed, fixed | §1.2 "Deploy order", §3.3 "Wiring", §3.4 "Wiring" | retained close, multipart activate, drop-cascade second pass, cash-manager backfill and the second privileges check run post-swap (`deploy-stack-on-vps.sh`). New files are placed pre-swap and before `db_grants`; retained close is unwired by S3a after P0 proves it ran |
| F5 | HIGH | confirmed, fixed | §3.3 "Run state" | the short-circuit now keys on the archive-table comment marker (four states), set last inside the data transaction |
| F6 | MED | confirmed, fixed | §1.2 table and "Not wired" | `2026-08-12_admin_income_drop_backfill_apply.sql` is in `KNOWN_NOT_WIRED` (`check-prod-ddl-wiring.py`); retained close is 3 / 4 |
| F7 | HIGH | confirmed, fixed | §3.3 "Wiring" item 1, §3.4 "Same PR", S3b AC 4 | archive tables in class E + `MANUAL_DDL_RELATIONS` of `privilege-classes.ts` with regeneration; `company_account` removed from class A in S3b |
| F8 | MED | confirmed, fixed | §5 S2 "Resolver for `A`", S2 AC 6 | `resolveSoleAdmin(tx)` on the `activeAdminIds` predicate, row lock, `409 FINANCE_SOLE_ADMIN_REQUIRED`, no fallback; the seed has two ADMINs (`users.data.ts`), so seed and fixtures join S2 |
| F9 | LOW | confirmed, fixed | §5 S3b AC 6 | case-insensitive grep with the function names and a separate debtor-literal grep against an allowlist; `settleByCompany` rename made mandatory in S2 |
| F10 | MED | confirmed, fixed | §3.4 "Lock window", S3b AC 5, §2.2 Q-K | `lock_timeout` 5 s + `statement_timeout` from Q-K; a refusal aborts before the swap and the next deploy retries |
| F11 | LOW | confirmed, fixed | §2.2 Q-I, §3.3 P4, §4 Q1 | every term of `computeCompanyAccountBalanceFromLedger` is USDT-only, no conversion: `B` is one USDT figure (split only by period for Q7) |

Also corrected while fact-checking (not raised by the reviewers):

- §3.4 used to say "deploy runs `psql` without `-1`". 58 of the 118 psql calls use
  `--single-transaction`; the new files use it and carry no `BEGIN` / `COMMIT`.
- A company `ADMIN_INCOME` row's receiver is the user who booked it (`admin-income.service.ts`), so
  R2b overwrites the receiver for rows booked by the other admin too.
- Q-D now reports status, funding and trash state, and P10 refuses on a `PAID` company-labelled row
  that the company did not fund: re-attributing it would move `A` by an amount `B` never counted.
- P8 guards `ck_transactions_sender_ne_receiver` for outflows whose receiver is already `A`.
- Company IOU rows (`bookCompanyObligations`) carry `sender_id = NULL` with the `'COMPANY'` label,
  and the retained IOU close set many of them `PAID` (`funding_source = 'RETAINED'`). Giving them a
  sender would debit `A` twice. R1 now keeps their sender NULL; P10 excludes IOU types.
- The request-path payout cascade (`applyPayoutPaidCascade`) books the manual `ADMIN_USDT` / `CASH`
  methods with no holding credit. Q2's "book like the `ADMIN_USDT` method" would make post-S2 payouts
  vanish from every balance; S2 now credits `A` (S2 AC 7).
- P11: the companion row debits the PAYOUT's sender, so a company PAYOUT sent by an `ADMIN` /
  `MANAGER` would break the invariant; Q-J counts it at measurement time.

### Round 2 (2026-12-16) — owner answers + findings G1–G5

The owner answered the round-1 brief (OD-5..OD-8). OD-5 (write-off) replaced the re-attribution
design: §3.1–§3.3 now neutralise company sides and write no party, R2d and its companion rows are
gone, and P4 and P8–P11 are retired (§3.3). Each finding was checked against `origin/main`
(0a5b710cf).

| # | Sev | Verdict | Where | Evidence and change |
| - | --- | ------- | ----- | ------------------- |
| G1 | HIGH | confirmed, fixed | §5 S2 "Payouts after S2", S2 AC 7 | `confirmPayout` (`payout-confirmation.service.ts`) inserts its `PAYOUT_CONFIRMED` with `senderId` copied from the `PAYOUT` row, and `debitsHolding` (`holding.ts`) debits any row whose sender is the user, so the requester is debited by both rows. S2 now credits `A` with a `PAYOUT_CONFIRMED` whose sender is empty, stops `confirmPayout` copying the sender, allows one such row per request (the cascade's already-`PAID` branch included), and AC 7 checks each entry point: requester debited once, `A` credited once. Historical pairs: pre-existing, follow-up issue |
| G2 | MED | confirmed, fixed | §2.2 Q-J `reverted_settled`, P7, S3a AC 1 | the second branch of `assertNoOffCurrencyCompanyRows` (`company-account-balance.ts`) catches `PENDING_PAYMENT` company IOUs with a non-zero `settled_amount` and `settled_currency` NULL or not USDT; Q-J only counted USDT. Q-J and P7 now count any `settled_currency`, NULL included, and AC 1 tests both cases |
| G3 | LOW | confirmed, fixed | §3.3 R3 | R3 used to give label rows party `A`, which could make `A` a sender. R3 now only NULLs the label, and the core invariant (no non-NULL party is written) is asserted on the data. P10 retired |
| G4 | MED | refuted | §3.4 step 2 | the stored CHECK expression holds the literal typed to the enum (`'SALARY'::transaction_type`); after the rename that is the old type, and `ALTER COLUMN … TYPE` re-parses dependent expressions against the new column type, so the comparison has no operator and the rewrite fails. `NOT VALID` only governs how the CHECK is re-created. Repo precedent: step 3 of `2026-11-28_role_type_drop_accountant.sql` refuses on an index or default naming `::role` because the rewrite "could not rebuild it on the new type". Drop and re-create stays; wording clarified. Not run empirically in round 2 (a scratch-cluster probe was refused by a safety hook); S3b AC 2 proves it on `crm_qa` |
| G5 | LOW | confirmed, fixed | §3.3 "Wiring" item 2, §3.5 | `2026-12-06_retained_iou_close.sql` sets the timeout with `set_config('lock_timeout', '5s', true)` inside its `DO` block; `SET LOCAL lock_timeout = '5s'` is in `2026-12-06_retained_iou_close_backup.sql`. Neither SQL file reads `DEPLOY_IS_ROLLBACK`: the rollback skip is an `if [ "$DEPLOY_IS_ROLLBACK" = "true" ]` shell block around the step in `deploy-stack-on-vps.sh`. The plan now cites both correctly and gives the new step its own shell guard |

Also corrected while checking round 2 (not raised by the reviewers):

- `confirmPayout` with the company method writes `sender_label = 'PAYOUT_METHOD:COMPANY_ACCOUNT'`.
  That company reference was missing from the run-state count and the zero-reference assertion; R3b
  now clears it.
- The R2b receiver readers named "for the planner" in the first draft were checked instead (income
  compliance, `getTotalEarned`, `managerMoneyScope` / `managerReadScope`): none moves. Masking does
  change for one shape, an `ADMIN_INCOME` booked by the former partner, toward more masking (§3.3
  "Visibility", S3a AC 5).
- "A `PENDING` row confirmed later moves the same holdings" was true only for trash restores. An
  unpaid former company row is paid from `A`'s holding after S3a; the sentence now says so.

Also changed in round 2 (owner answers, not findings): Q-I retired and Q-M added (§2.2); S2 deploys
only when Q-M = 0; the requisites are deleted, not copied into templates (OD-7); §4 holds no open
question.

### Round 3 (2026-12-16) — findings H1–H9

Each finding was checked against `origin/main` (`0aa478d38`) before the plan changed. The local
Postgres was not running and no prod session was granted, so no catalog was queried this round: the
H1 evidence is the repository (grep of `apps/api/drizzle/manual/` and `privilege-classes.ts`), and
Q-P / S3b AC 2 prove it on `crm_qa` and on prod at deploy time.

| # | Sev | Verdict | Where | Evidence and change |
| - | --- | ------- | ----- | ------------------- |
| H1 | HIGH | confirmed, fixed | §2.2 Q-P, §3.4 step 2 (columns), step 3b, step 6, "Same PR", S3b AC 2, Assumptions | `2026-07-15_settle_phantom_cleanup.sql` and `…_auto.sql` create `_settle_phantom_backup_20260715 (LIKE transactions INCLUDING ALL)`; `2026-07-27_drop_share_pending_parity_backfill.sql` creates `_drop_share_pending_parity_backup_20260727` the same way; every `DROP TABLE` for them is a comment. Both are class E, optional (`MANUAL_DDL_RELATIONS`, `privilege-classes.ts`). `INCLUDING ALL` also copies indexes and CHECKs with enum literals. Step 2 now derives every column of either enum type from `pg_attribute` (required + optional members, unknown → refuse, e.g. the hand-made `salary_month_shift_backup`); step 3b drops the copied indexes / CHECKs and converts the backup `type` columns to `text`. No `LIKE pending_obligations` exists. Converting, not dropping: no owner question |
| H2 | MED | confirmed, fixed | §3.3 "Wiring" item 1 | the archive DDL is now explicit: no `LIKE`, every enum column `text`, no index / CHECK / FK, columns cover P5, the post-assertions, the §3.5 restore and `B` recomputation |
| H3 | MED | confirmed, fixed | §5 S2 "Transfer must postdate the request", S2 AC 9, Assumptions | `verifyDeposit` / `verifyDepositDirect` (`etherscan.service.ts`) check recipient and confirmations; `payPayoutRequest` adds the exact amount and the consumed-hash registry; nothing compares the transfer time with the request. S2 adds a block-timestamp ≥ `created_at` check, fail closed; exit `manualConfirmPayout`; residual third-party risk stated |
| H4 | MED | confirmed, fixed | §2.2 Q-M, §3.3 P3, §5 S2 "In-flight payouts" gates 1–3, S2 AC 5, Assumptions | the only S2 precondition was a manual Q-M; the old image keeps creating company-wallet requests until the swap (`payout-request.service.ts` stores `companyAccount.walletAddress`). New: a pre-swap guard file (all `PENDING` requests = 0, `A`'s wallet ≠ company wallet, Q-N = 0, marker), and `payPayoutRequest` refuses a request whose stored wallet is not `A`'s current one (positive match, no `company_account` read). This replaces the round-2 "verify against the stored address" rule. Q-M widened to every `PENDING` request: former company wallets would slip past the old compare, and `payout_request_status` has no reject value (`schema/enums.ts`), so "pays or rejects" was wrong |
| H5 | MED | confirmed, fixed (two shapes) | §2.2 Q-O, §3.3 P12, §3.3 "Visibility", S3a AC 1 / AC 5 | `isInternalCompanySide` (`finance-predicates.util.ts`) masks a `'COMPANY'` label whatever the id, so NULLing it unmasks a non-ADMIN id (refused by P12). Second shape found while checking: a company `ADMIN_INCOME` has `sender_id = NULL`, `sender_label` = client name (`admin-income.service.ts`), masked today by the `COMPANY_ACCOUNT` + NULL-side arm; after R2b it would unmask. New shape arm 2 (sender of an `ADMIN_INCOME` with an empty receiver) keeps it masked. Any other lost mask → P12 refuses |
| H6 | MED | confirmed, fixed | §5 S2 "Payouts after S2" item 1, S2 AC 7, Assumptions | `confirmPayout` (`payout-confirmation.service.ts`) credits `recipientAdminId`; a MANAGER may pick himself (`assertManagerCashPartyAllowed`, D-PAYER). Post-S2 it keeps crediting the chosen recipient (parity, C3); the cascade credits `A` (`manualConfirmPayout` is `@Roles('ADMIN')`) |
| H7 | LOW | confirmed, fixed | §5 S2 item 3, S2 AC 7 | in `applyPayoutPaidCascade` (`payout-settlement.service.ts`) the bulk `UPDATE … WHERE payout_request_id` (no type filter) flips the `PAYOUT` first, so the "already-`PAID`" fallback is the normal path. The insert now sits after the branches join and copies amount, currency, project, request, `period_month`, manager snapshot, `tx_hash`, `tx_date`. Also corrected: "the cascade after `confirmPayout`" and "`confirmPayout` after the cascade" cannot both write; each second call is refused by its claim |
| H8 | LOW | confirmed, fixed | §2.2 Q-N, §5 S2 item 4, gate 1, §3.4 step 2, S2 AC 5 / AC 7 | index `uq_transactions_payout_confirmed_per_request` created by the S2 guard file only after Q-N = 0 (a duplicate refuses → owner); a `23505` maps to each path's claim error via `uniqueViolationConstraint` (the cascade's existing pattern); the index joins the S3b dependency set (type literal in its predicate) |
| H9 | LOW | confirmed, fixed | §5 S2 (rename `bookCompanyObligations` → `bookAdminObligations`), §3.3 "Visibility" + S3a (rename `isInternalCompanySide` → `isInternalHouseSide`) | the S3b AC 6 grep counted both names, and no stage renamed them |


---

## S2 stage plan (stage planner, 2026-12-16)

This file is the S2 task file. The S2 stage planner works from `origin/main` @ `cf74871b7` (S1 merged as #1677).

**Cross-zone scope (recorded per `contracts.md` §2.4 item 2):** one DevOps leaf edits `.github/workflows/deploy.yml`, `.github/workflows/guard-test-gate.yml`, `scripts/devops/deploy-stack-on-vps.sh`, `scripts/devops/check-prod-ddl-wiring.py` and `docs/runbooks/deployment.md` (guard-file wiring, gate 1, and the removed controller allowlist entry). Everything else is Coder zone.

### S2 design note

Spec: `.claude/tasks/task-remove-company-account.md` in the stage branch (§5 "S2", §1.4, §3.5, Assumptions,
review log rounds 2–3). Base: origin/main @ cf74871b7 (S1 merged). S2 stops company WRITES; tables, columns
and enum values stay (physical DROP is S3b). Read paths keep accepting historical company rows (C1).
MANAGER finance parity (#1640) stays (C3): `ADMIN_PERSONAL` paths and manager settle-by-snapshot unchanged.

#### Fixed names and shapes (no leaf may redefine)

D1 Error codes (packages/shared/src/schemas/api-errors/finance-invoices/{codes,fallback-en,messages,params}.ts),
   all HTTP 409, no params:
   - `FINANCE_SOLE_ADMIN_REQUIRED` — en "Exactly one active admin is required for this operation";
     uk "Для цієї операції потрібен рівно один активний адміністратор".
   - `FINANCE_PAYOUT_WALLET_NOT_CURRENT` — en "The payout request was issued to a wallet that is no longer
     the admin's current wallet; confirm it manually"; uk "Заявку видано на гаманець, який більше не є
     поточним гаманцем адміністратора; підтвердьте її вручну".
   - `FINANCE_PAYOUT_TX_BEFORE_REQUEST` — en "The transfer was made before the payout request was created";
     uk "Переказ здійснено раніше, ніж створено заявку на виплату".
   Leaves never edit `packages/shared/src/i18n/locales/**/messages.po`; only leaf L-H runs `i18n:extract`.
D2 `apps/api/src/common/active-admins.ts`: `activeAdminWhere()` (drizzle `and(eq(users.role,'ADMIN'),
   isNull(users.archivedAt))`) + `activeAdminIds(q)` moved here from `job-sourcing/health/active-admins.ts`
   (job-sourcing imports updated; old file deleted).
D3 `apps/api/src/finance/sole-admin.ts`:
   `export async function resolveSoleAdmin(tx: DrizzleTx): Promise<{ id: string; walletUsdtErc20: string | null }>`
   — selects users matching `activeAdminWhere()` ordered by id with `.for('share')` (row lock FOR SHARE, see
   "Concurrency design"); length !== 1 → throw
   `apiError(code, HttpStatus.CONFLICT)` (an `HttpException` with status 409) and code `FINANCE_SOLE_ADMIN_REQUIRED`.
   Never falls back. A payout path whose admin has a null wallet throws `FINANCE_ADMIN_WALLET_NOT_SET`
   (revised 2026-12-16: the only existing wallet-not-set code is `FINANCE_COMPANY_WALLET_NOT_CONFIGURED`,
   which names the company; leaf L-A adds the new code, no params, HTTP 400 — the same status the old
   wallet-not-configured code used, so web handling is unchanged).
D4 Config: env `PAYOUT_CONFIRMATION_THRESHOLD`, integer 1..200, default 12, parsed in `apps/api/src/config/env.ts`
   the way neighbouring numeric envs are; read only by the on-chain payout path.
D5 Index `uq_transactions_payout_confirmed_per_request` on `transactions (payout_request_id)
   WHERE type = 'PAYOUT_CONFIRMED' AND payout_request_id IS NOT NULL` — declared in the Drizzle schema,
   listed in `schema-ddl-coverage.spec.ts`, CREATED only by the guard file
   `apps/api/drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql` (plan §5 S2 gate 1). Its run marker
   is `COMMENT ON INDEX uq_transactions_payout_confirmed_per_request IS 's2-payout-wallet-switch-guard:applied'`.
D6 Renames (S3b grep counts old names):
   - `bookCompanyObligations` → `bookAdminObligations`; file `finance/company-obligations.util.ts` →
     `finance/admin-obligations.util.ts`.
   - `PendingSettlementService.settleByCompany` → `settleByAdmin`; `settleByCompanySourceTransaction` →
     `settleByAdminSourceTransaction`; `listCompanyObligations` → `listAdminObligations`.
   - Routes: `GET /pending-settlements/company` → `GET /pending-settlements/admin` (ADMIN only, lists open
     obligations with debtor `COMPANY` OR `ADMIN`, C1); `POST /pending-settlements/by-source-transaction/:id/settle-company`
     → `.../settle-admin` (ADMIN + MANAGER, same body schemas). No alias for the old paths.
   - Web `finance/api.ts` client function and its callers follow the route rename.
D7 New company IOUs (bookAdminObligations): `debtor_type = 'ADMIN'`, `debtor_user_id = resolveSoleAdmin(tx).id`.
   Paired visible pending row (`SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT`, status PENDING_PAYMENT):
   `sender_id = NULL`, `sender_label = NULL`, `funding_source = NULL` — exactly the shape S3a R1 leaves on
   historical IOU rows (plan §3.3 R1: a sender would debit A twice). Never `'COMPANY'` / `COMPANY_ACCOUNT`.
   Code that recognised an IOU row by `sender_label = 'COMPANY'` must recognise it by type + obligation
   (keep accepting the old label for history, C1).
   Settle-by-admin sets `funding_source = 'ADMIN_PERSONAL'` on every row it flips/creates (drop IOU included —
   QA saw `PAYOUT_DROP` with NULL funding).
D8 Zod narrowing (shared): `salaryFundingSourceSchema` = `['ADMIN_PERSONAL']`; `manualPayoutMethodSchema`
   loses `COMPANY_ACCOUNT`; settle funding schemas accept only `ADMIN_PERSONAL`. Readers of historical rows
   keep `COMPANY_ACCOUNT` / `'COMPANY'` literals where they render or count history (C1).
   `packages/shared/src/schemas/finance/enums.ts` is split by block (revised 2026-12-16, so each narrowing
   lands with the code that stops using the removed value and typecheck stays green per leaf): leaf L-A owns
   the `manualPayoutMethodSchema` block, leaf L-C owns the `salaryFundingSourceSchema` block (and deletes the
   stale "absent SALARY source defaults to COMPANY_ACCOUNT" comment). L-C also owns the settle-body section of
   `packages/shared/src/schemas/finance/payout.ts`. `COMPANY_ACCOUNT_LABEL`, `COMPANY_ACCOUNT_RECEIVER` and the
   transaction-type enum members stay (C1, history).
D9 Payout money flow = plan §5 S2 "Payouts after S2" items 1–5 and "In-flight payouts" gate 2 and
   "Transfer must postdate the request", verbatim.
D10 Seed: the second ADMIN in `apps/api/src/database/seed/users.data.ts` becomes MANAGER; the sole ADMIN has a
   USDT ERC-20 wallet. Seed no longer writes `company_account.wallet_address`.

#### Scratch DB (every DB leaf)
pg16 at localhost:5432 (Homebrew; holds only crm_qa* scratch DBs — NEVER crm_db). Make your own:
`createdb -h localhost -U crm_user crm_qa_s2_<leaf>` then `DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_s2_<leaf> pnpm --filter @crm/api db:push`
(and seed if the leaf needs it). First statement on any DB: `SELECT current_database(), version();`.
DATABASE_URL always inline, never exported. Node 22 (`scripts/devops/ensure-node.sh` if present).

D11 Test convention for `resolveSoleAdmin`: integration files run serially (`fileParallelism: false`) on one DB
   and ~135 specs insert their own ADMIN users. Foundation provides
   `apps/api/src/finance/__test-helpers__/sole-admin-fixture.ts`:
   `export async function isolateSoleAdmin(db: Db, adminId: string): Promise<() => Promise<void>>` — sets
   `archived_at = now()` on every OTHER active ADMIN, returns `restore()` that clears `archived_at` on exactly
   those ids. Specs whose code path reaches `resolveSoleAdmin` call it in `beforeEach` (or around the test)
   and `restore()` in `afterEach`. Unit specs stub the resolver module instead.

## Concurrency design
- `resolveSoleAdmin` locks the sole ADMIN's `users` row `FOR SHARE`, not `FOR UPDATE` (plan text said
  FOR UPDATE "in the lockUserRowFirst order"). Reason: `common/lock-order.ts` — a transaction that already
  holds `FOR KEY SHARE` on a user (explicit `lockUserRowFirst`, or implicitly through an FK insert that
  references A, e.g. an `ADMIN_INCOME` receiver) and then upgrades to `FOR UPDATE` deadlocks against a twin.
  `FOR SHARE` is compatible with `FOR KEY SHARE` and with itself (no upgrade cycle among S2 writes), and it
  still conflicts with every `UPDATE` of A's row (role change, archive, wallet change), which is the
  check-then-write race that matters: A cannot be demoted, archived or change wallet between the resolve and
  the commit. Promotion of a SECOND user to ADMIN is not blocked by either lock mode; it is an owner action
  and the next write then refuses with `FINANCE_SOLE_ADMIN_REQUIRED`.
- Call order: inside the write transaction, `resolveSoleAdmin` runs before the transaction takes any
  `FOR UPDATE` / `FOR NO KEY UPDATE` lock on A's row (none of the S2 paths does) and before the manager write
  lock; elsewhere it may run after FK inserts that reference A (FOR SHARE after FOR KEY SHARE is not an
  upgrade conflict).
- Payout claims: unchanged conditional claims (`PENDING → PAID` on the request, `PENDING_PAYMENT → PAID` on the
  PAYOUT row) plus the DB backstop `uq_transactions_payout_confirmed_per_request`; a `23505` on it maps to the
  path's claim error (plan §5 S2 item 4).
- **Lock order of the two confirmation paths (fix round 2, SR-M-2).** `confirmPayout` locks the PAYOUT row,
  then the payout request. The cascade (`payPayoutRequest` / `manualConfirmPayout`, through
  `applyPayoutPaidCascade`) locks the payout request, then the PAYOUT row. The orders are opposite, so
  Postgres can end one of two concurrent confirmations with `40P01`. The order is not unified: each path
  needs its first row to decide whether it may go on.
- **Retry.** Both transactions run inside `withDeadlockRetry` (3 attempts). A retry starts a new transaction
  and reads everything again; the Etherscan call stays outside, so it is not repeated. The second attempt
  then loses the conditional claim and returns the path's normal refusal. When all attempts deadlock the caller
  gets `409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING`, never a 500.
- **Unique indexes decide, reads only explain.** `uq_consumed_tx_hashes_active_tx_hash` (one active claim per
  hash) and `uq_transactions_payout_confirmed_per_request` (one credit per request). A read before the insert
  gives the clear message; the index catches the race, and its `23505` maps to the same 400 / claim error.
- **Restore of a personal `ADMIN_INCOME` (fix round 2, QA-LOW-3).** `restoreTransactionRow` claims the stored
  hash again in the restore transaction, after its conditional UPDATE of the row. Its own active claim passes;
  another record's active claim, or a lost race on the index, gives `400 FINANCE_TX_HASH_ALREADY_CONSUMED`
  and rolls the restore back.
- **ADMIN wallet change (fix round 1, F3).** The admin user update (when it sets the USDT wallet) and
  `updateRequisites` read the target's `users` row `FOR NO KEY UPDATE`, update it, then check for `PENDING`
  payout requests. If the target is an ADMIN, the address changes and any request is `PENDING`, the write rolls
  back with `409 FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT`. This lock conflicts with the `FOR SHARE` lock of
  `resolveSoleAdmin`, so a wallet change and a new payout request cannot cross.

## S2 revisions after the design note (2026-12-16)
- Payout credit label vocabulary: on-chain pay writes `PAYOUT_METHOD:CRYPTO` (existing value); manual confirm
  writes `PAYOUT_METHOD:CASH` or `PAYOUT_METHOD:ADMIN_USDT`. Nothing in web parses the label.
- The tx-hash reuse guard (`consumed_tx_hashes`) runs for every manual method that carries a real tx hash,
  not only the former `COMPANY_ACCOUNT` method (C2).
- Settle by an ADMIN actor defaults the payer to the sole ADMIN A (`resolveSoleAdmin`); a MANAGER actor keeps
  the #1640 snapshot path (C3).
- Catalogs: the planner runs `pnpm i18n:extract` (and fills the `en` strings from `fallback-en.ts`) at each
  integration point; leaves never edit `.po` files.
- Leaf L-R (pure rename of D6 names, no behaviour change) runs in wave 1 next to L0, so wave-2 leaves start on
  the new names.

- Guard wiring (L-G2): an unconditional copy step would trip the mirror check (`Preflight missing unconditional
  scp files`) and force the file into the hard-required list, which moves the rollback floor to S2. The copy is
  therefore an existence check plus a conditional scp step, as for the older optional DDL files; the file is in
  `PINNED_SINGLE_TX_FILES` and outside the hard-required list.
- Guard step behaviour: the deploy script always comes from `main`. Forward deploy with the file missing fails
  closed; rollback deploy with the file missing skips with a notice; with the file present the guard always runs.
  Output is `VERBOSITY=terse` (a failed unique-index build would print a payout request id into the public log),
  so the runbook carries the steps to clear a refusal.
- Known rollback gap (runbook "payout wallet-switch guard" section): if the first S2 deploy is refused, no marker
  is set, and the VPS keeps the copied file; a later deploy of a pre-S2 commit runs the leftover file and is
  refused too. Clear the counts, or remove the file on the VPS. Closing it needs the hard-required list or new
  job plumbing (out of S2 scope).

## S2 open decisions and follow-ups found by leaves

- **A2 (money, owner/Master): a reopened legacy company-funded settlement.** A settlement row paid
  from the company account before S2 can be reopened by a later income edit (its amount grows).
  S2 refuses to top it up with `FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH`, because the only
  funding source it may now write is `ADMIN_PERSONAL`, and no API path closes the gap. This fails
  closed (no money moves). Recommendation: leave it closed in S2 and let S3a's write-off close the
  remaining gap, since the S2 to S3a window is short. Alternative: allow an `ADMIN_PERSONAL` top-up on
  a legacy company row (mixed funding on one settlement).
- Follow-up (S3a): the admin-edit `FINANCE_ROW_AMOUNT_MISMATCH` guard checks only the
  company-account marker; it should also cover the new payout label vocabulary.
- Follow-up (S3a): `isInternalCompanySide` masks an `ADMIN_PERSONAL` payer row that has lost its
  company pair.
- Done in L-D: the IOU note text reads `(debtor=ADMIN)` and the default prefix `Admin owes`.
- **Decided (OD-HASH, 2026-12-17; replaces the residual risk once named here).** A personal `ADMIN_INCOME`
  that cites an on-chain hash claims it in `consumed_tx_hashes`, so one transfer cannot be both admin income
  and a payout. See "Fix round 1" below. Two questions stay open: rows booked before OD-HASH have no
  claim until a backfill (a restore claims it, fix round 2), and an income claim is not verified on-chain,
  so a wrongly declared third-party transfer blocks its hash until an ADMIN releases it.
- Planner decision (A1, follows OD-2 / OD-6): the obligations caption under the admin-obligations
  heading reads `Адміністратор винен ці суми — вони не входять до виплати вище` / `The admin owes
  these amounts — they are not part of the payout above`. L-H's contract omitted it.
- Assumption (A1): plan §5 S2 item 5 said the payout row shows the payer "through its payout
  request". The transaction DTO carries no requester name, so `FromTo` shows the payout method
  (`PAYOUT_METHOD:*` label) as the sender of a `PAYOUT_CONFIRMED` row with no sender id. Rows with a
  sender id render as before.
- Planner repair after L-D: four integration specs dropped `CompanyAccountService`; the two
  `createDividend` cases in `archived-money-paths.realdb` were deleted with the dividend path.
- **Readers of `PAYOUT_CONFIRMED.sender_id` (planner check, plan §5 S2).** S2 writes `sender_id =
  NULL` with `sender_label = 'PAYOUT_METHOD:<method>'` at both insert sites
  (`payout-confirmation.service.ts`, `payout-settlement.service.ts`). `managerMoneyScope` matches a
  manager as sender or receiver: a NULL sender matches nobody, and a MANAGER who picks himself in
  `confirmPayout` is the receiver, so the credit stays in his scope (C3). `migrate-former-partner.runner`
  selects these rows by `payout_request_id`, not by sender. `assertTransactionReadAccess` never shows a
  `PAYOUT_CONFIRMED` row to SENIOR or DROP, so dropping the requester as sender hides nothing new.
  Effect on holdings: the requester is no longer debited a second time for new rows; historical
  double-debit pairs stay and go to a follow-up issue.
- Comment sweep after L-D: the `pending_obligation_debtor_type` enum comments name `ADMIN` as the debtor of
  every new obligation and `COMPANY` as historical; the edit-cascade note-prefix comment names
  `Admin owes`.

## S2 leaf ledger
| Leaf | Scope | Routing | Commit |
| ---- | ----- | ------- | ------ |
| L0 | foundation: D1 codes, D2, D3, D4, D11 | T3 -> claude-opus-5-5 high [coder] | leaf 9b5aed835 → stage b652645dd (+ catalogs 9eef8643d) |
| L-R | D6 renames | T3 -> claude-opus-5-5 high [coder] | leaf 503931e69 → stage 3c442162c |
| L-A | payout to ADMIN wallet, gates 2 + H3 | T3 -> claude-opus-5-5 high [coder] | leaf 3f22027fa → stage 09d115cab (+ catalogs c1e971892) |
| L-B | obligations booked to ADMIN, settle | T3 -> claude-opus-5-5 high [coder] | leaf c233778bc → stage 3888fa482 (leaf commit 79eb85859 dropped: it overlapped L-A; its two `payout-settle.unit` expectation changes were re-applied by the planner) |
| L-C | funding writes + shared narrowing | T3 -> claude-opus-5-5 high [coder] | leaf 95f95511d → stage b0a749d67 |
| L-E | contracts: drop company requisites | T2 -> claude-opus-5-5 medium [coder] | leaf 4dfb1b9fe → stage a82cc7aa5 |
| L-G1 | guard SQL + Drizzle index | T3 -> claude-opus-5-5 high [coder] | leaf fb5f508b6 → stage e2d7b4d0f |
| L-G2 | deploy wiring of the guard (DevOps) | T2 -> claude-opus-5-5 high [devops] | leaf 804506402 → stage 8d07ca659 |
| L-D | removal sweep (controller, service, shared schema, dead codes) | T3 -> claude-opus-5-5 high [coder] | leaf 16c109e81 → stage bcbbd8081 (spec repair 7f5aff59e) |
| L-H | web copy | T3 -> claude-opus-5-5 high [coder] | leaf 94251fb48 → stage 13a219537 (caption 72210f041, catalogs cc3d4f086) |
| L-B2 | six integration specs after L-A/L-B | T3 -> claude-opus-5-5 high [coder] | leaf 69bf9d2cd → stage 4810acd36 |
| L-F | seed + E2E | T3 -> claude-opus-5-5 high [coder] | leaf 047cb371f → stage 5fcaadba3 (CI shard file list b653b7c03) |

Integration: origin/main 3c516f3ed merged into the branch (665f9936d), no conflicts.

## S2 verification at the merged head
- `pnpm typecheck` (all packages): exit 0, no `error TS`. `pnpm lint`: exit 0.
- Integration on a fresh seeded scratch database: 361 of 361 files, 4967 passed, 5 skipped.
- Mutation gate (`MUTATION_BASE_REF=origin/main --changed`, local budget raised to 6000 s): 440 mutants,
  killed 377, survived 0, tool-failure 2, no-coverage 43 (all flagged as likely integration-only), PASS.
  The default 900 s budget ran out before any package finished; CI uses its per-package budget.
- E2E (leaf L-F, fresh seed): the finance and payout set 366 passed, 0 failed. The full suite had 12
  failures outside finance (job queue, tailored resume, shell, pending, notification settings, profile,
  team) with no baseline taken.
- Section 1.0 counts at the head: base 325 (337 at the S1 squash), synonym union 436 (478).

## Fix round 1 (2026-12-17)

Review findings on PR #1689. Commits per finding: the PR body.

- **OD-HASH (owner).** The on-chain hash is claimed in `consumed_tx_hashes` on both paths: a personal
  `ADMIN_INCOME` that cites a hash (both admin-income writers), and a manual `confirmPayout` with method
  `CRYPTO`, which also writes `payout_requests.tx_hash`. A reused hash keeps the existing **400** codes
  (`FINANCE_TX_HASH_ALREADY_CONSUMED`, `FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT`), not 409 (A1).
- **OD-PAYER (owner).** The payer label of an IOU stays "CheekyCheeseIT" in `FromTo`.
- **F3.** An ADMIN's USDT wallet cannot change while any payout request is `PENDING`: `409
  FINANCE_ADMIN_WALLET_LOCKED_PENDING_PAYOUT`. `updateRequisites` reads the user row `FOR NO KEY UPDATE`, which
  conflicts with the `FOR SHARE` lock of `resolveSoleAdmin`.
- **F4.** The wallet-switch guard has a fourth refusal, `company_funded_partial_obligations` (plan §5 S2 gate 1).
- **F5.** `settleByAdmin` refuses an archived explicit ADMIN payer: `400 FINANCE_PAYER_ADMIN_ARCHIVED`.
- **F6.** A transfer that is not in a block yet reads as pending (`FINANCE_TX_NOT_CONFIRMED_ONCHAIN`), not as a
  recipient mismatch.

## Fix round 2 (2026-12-19)

- **SR-M-2.** Both payout confirmation transactions run inside `withDeadlockRetry` ("Concurrency design").
- **QA-LOW-3.** Restoring a personal `ADMIN_INCOME` claims its hash again or is refused ("Concurrency design").
  Other row types restore as before.
- **QA-LOW-2.** `PATCH /transactions/:id/pay` refuses an archived ADMIN as `payerAdminId` for an ADMIN actor,
  with the code of F5. MANAGER behaviour is unchanged.
- **COPY-H-2 / SPEC-M-1.** The `uk` catalog is in step with the api-error source texts, and a shared test fails
  when they differ. `lingui extract` never overwrites an existing `msgstr` of an explicit id, so a changed source
  text needs a hand edit of the `.po`.
- **QA-LOW-1.** The confirm-payout dialog shows the translated error, not the raw English API message.
- **Deferred, filed by Master:** QA-MED-2 (which income rows and obligations `confirmPayout` updates;
  pre-existing, own issue and PR) and QA-LOW-4 to QA-LOW-7 (follow-up issue).
- **Mutation gate on a branch whose head is a merge of `main`.** The gate then takes the first parent as its
  diff base and checks `main`'s lines, not this branch's. Set `MUTATION_BASE_SHA` to the `origin/main` commit.
- Section 1.0 counts: base 325, synonym union 436, both unchanged by this round. The merged `main`
  (`d4d596bde`) has 337 and 478.

## Fix round 3 (2026-12-19)

- QA-MED-3, CR-L-1 and SPEC-L-4 are fixed; the web, test and docs changes touch no API production code.
