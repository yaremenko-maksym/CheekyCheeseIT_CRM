# Task: remove Company Account from the CRM, "to zero" (plan)

Owner goal 2026-12-15. Base: `origin/main` @ `4c3341a13`. Plan only: no product code changes in this branch.

**Binding owner decisions (do not re-ask):**

- OD-1. Remove Company Account everywhere: the shared USDT wallet, its derived balance, deposits,
  dividends, the `/admin/wallet` page, the `COMPANY_ACCOUNT` funding source.
- OD-2. Remove the "company owes" debtor as well. Wherever the company is the debtor of an IOU /
  obligation, the debtor becomes **the single ADMIN** ("Админ будет один").
- OD-3. Physical removal: DROP the table, columns and enum values with a **fail-loud** migration
  (refuses when a precondition fails, never silently loses data). Prod DDL ships only through the
  deploy pipeline (`deploy.yml` + `scripts/devops/deploy-stack-on-vps.sh`).
- OD-4. MANAGER finance parity (#1640) stays; only its `COMPANY_ACCOUNT` paths go.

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
re-attributed data. `2026-07-27_consumed_tx_hashes.sql`: its `COMPANY_DEPOSIT` / `COMPANY_ACCOUNT`
backfill selects 0 rows, `ON CONFLICT DO NOTHING`. `2026-12-06_retained_iou_close.sql`: returns on its
run marker (see S3a precondition P0 for why the marker must already be set). Both break **only** at
S3b (an enum literal that no longer exists is rejected when the statement is planned, even with zero
rows), so their edits belong to S3b, not S3a.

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
  `assertReadyToOffer`. See decision Q3.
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
SELECT type, count(*) FROM transactions
WHERE (sender_label = 'COMPANY' OR receiver_label = 'COMPANY')
  AND type::text NOT IN ('COMPANY_DEPOSIT','DIVIDEND_TO_ADMIN') AND funding_source IS DISTINCT FROM 'COMPANY_ACCOUNT'
GROUP BY 1 ORDER BY 1;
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
-- Q-I derived company balance B (the money question): ONE USDT figure. Every term of
--   computeCompanyAccountBalanceFromLedger is guarded currency='USDT' (the reverted-settle term:
--   settled_currency='USDT'), there is no conversion, and the function throws on an off-currency
--   company row. Run it via a read-only node one-off, or the SQL equivalent the S3a planner derives
--   from company-account-balance.ts (it must equal the function on a seeded crm_qa copy). Also report
--   B split at the legacy cutoff: period_month <= '2026-11' vs >= '2026-12' (needed for Q7).
-- Q-J company rows the migration cannot map (each must be 0, else P2/P6/P7 refuse → Q4)
SELECT 'off_currency' AS kind, count(*) FROM transactions
WHERE funding_source = 'COMPANY_ACCOUNT' AND currency <> 'USDT'
UNION ALL
SELECT 'reverted_settled', count(*) FROM transactions
WHERE funding_source = 'COMPANY_ACCOUNT' AND type::text IN ('SENIOR_PENDING_PAYOUT','DROP_PENDING_PAYOUT')
  AND status::text = 'PENDING_PAYMENT' AND settled_amount IS NOT NULL AND settled_amount <> 0
UNION ALL
SELECT 'would_self_transfer', count(*) FROM transactions t
WHERE t.funding_source = 'COMPANY_ACCOUNT'
  AND EXISTS (SELECT 1 FROM users u WHERE u.role = 'ADMIN' AND u.archived_at IS NULL
              AND (u.id = t.receiver_id AND t.sender_id IS NULL OR u.id = t.sender_id AND t.type::text = 'ADMIN_INCOME'))
UNION ALL
SELECT 'payout_not_paid_or_trashed', count(*) FROM transactions
WHERE funding_source = 'COMPANY_ACCOUNT' AND type::text = 'PAYOUT' AND (status <> 'PAID' OR deleted_at IS NOT NULL)
UNION ALL
SELECT 'payout_already_confirmed', count(*) FROM transactions p
WHERE p.funding_source = 'COMPANY_ACCOUNT' AND p.type::text = 'PAYOUT' AND p.payout_request_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM transactions c WHERE c.type::text = 'PAYOUT_CONFIRMED'
              AND c.payout_request_id = p.payout_request_id);
-- Q-K size of the S3b table rewrite (sets the lock window, F10)
SELECT count(*) AS tx_rows, pg_size_pretty(pg_total_relation_size('transactions')) AS tx_size,
       (SELECT count(*) FROM pending_obligations) AS po_rows FROM transactions;
-- Q-L retained IOU close has already run on this database (S3a precondition P0)
SELECT obj_description('_retained_iou_close_backup_20261206'::regclass, 'pg_class') IS NOT NULL AS retained_close_ran;
```

Q-B, Q-D and Q-J compare `type::text` so they still parse after S3b. These exact queries also become the
**fail-loud preconditions** of the stage-3 migration (§3.3). Q-J, Q-K and Q-L were added after the
plan review (§6). **Q-I is measured only after S2 is live**
(S2 stops every company write); a number taken earlier goes stale on the next company-funded payout
and trips P4.

## 3. Migration design

### 3.1 Principle

The company stops being a party. Every place the company is a **party** (sender, receiver, debtor,
funding source) is re-attributed to **the single ADMIN** (call it `A`, resolved inside the migration as
the only `users` row with `role = 'ADMIN' AND archived_at IS NULL`). Rows whose only meaning is
"money moved between the company and an admin" (dividends) or "money arrived on the company wallet"
(deposits) cannot be re-attributed meaningfully; the migration requires them to be absent (§3.3) and
refuses otherwise.

### 3.2 Options for existing history

| Option | What happens to company rows | Pros | Cons |
| ------ | ---------------------------- | ---- | ---- |
| **A. Re-attribute to `A` + before-image archive** | company party → `A`; `COMPANY_ACCOUNT` → `ADMIN_PERSONAL` (outflow) / `NULL` (inflow); IOU debtor `COMPANY` → `ADMIN` + `debtor_user_id = A`; balancing rows where re-attribution alone does not reach HOLDING (§3.3 R2b, Q7); before-images copied to `_company_account_removed_<yyyymmdd>` tables first | one model, code has zero company arms, enum values can go (OD-3), totals preserved (company balance becomes `A`'s holding) | `A`'s holding moves by the company balance `B` (Q1); the former partner's legacy figure may move (Q7); one-off data rewrite in a critical zone |
| B. Keep as historical enum values / labels | rows untouched, code renders "legacy company" | no data rewrite | contradicts OD-1/OD-3 (enum values stay, read code keeps company arms forever) |
| C. Move company rows to an archive table and delete them from `transactions` | ledger loses rows | simple reads | breaks holdings / payout cascades that reference the rows (FK `pending_obligations.source_transaction_id ON DELETE RESTRICT`), deletes money history |

**Recommendation: A.** It is the only option that satisfies OD-1..OD-3 together. Precedent for the
before-image table: `_settle_phantom_backup_20260715` (`2026-07-15_settle_phantom_cleanup.sql`).

### 3.3 Re-attribution rules (stage S3a, one SQL file, explicit `BEGIN … COMMIT`)

**Re-apply on every deploy (deploy has no registry, §1.2).** The file's first statement is an
"already applied" short-circuit: if the archive table `_company_account_removed_<yyyymmdd>` exists
**and** the post-assertions below already hold, it `RAISE NOTICE`s and skips everything, preconditions
included. Without it P4 fails on the second deploy (the company balance is then 0, not the constant).
Every comparison against a doomed literal is written `debtor_type::text = 'COMPANY'`,
`type::text IN (…)` (`funding_source` and the labels are varchar), so the file still parses after
the S3b enum swap; S3b additionally **unwires and deletes** this file (§3.4 step 6).

Fail-loud preconditions (each a `DO $$ … RAISE EXCEPTION … $$` before any write, first run only):

1. P1 exactly one active ADMIN (Q-H `active_admins = 1`), and that ADMIN has a USDT wallet if Q2 = (a).
2. P2 zero rows of `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN`, `DIVIDEND_TAX` (Q-B empty) — prod had 0
   on 2026-10-03; if any exist, the file refuses and Q4 fires.
3. P3 zero `PENDING` company payout requests waiting for on-chain confirmation to the company wallet
   (Q-G, status `PENDING`) — S2 already routes new requests to `A`'s wallet.
4. P4 the derived company balance per currency equals the owner-confirmed constant written into the
   file (Q1 / Q-I); a mismatch refuses (money moved since measurement).
5. P5 row counts captured into the archive equal the counts about to be updated (asserted after copy).

Writes (each keyed on the old value, so a re-run on the next deploy updates 0 rows):

- R1 `pending_obligations`: `debtor_type 'COMPANY'` → `'ADMIN'`, `debtor_user_id = A` (all statuses —
  required anyway for the enum swap in S3b). Visible IOU rows with `sender_label = 'COMPANY'` →
  `sender_id = A`, `sender_label = NULL`.
- R2 `transactions.funding_source = 'COMPANY_ACCOUNT'`: company-as-sender rows (SALARY, EXPENSE,
  settle closes `SENIOR_INCOME` / `PAYOUT_DROP`, any other outflow term of
  `computeCompanyAccountBalanceFromLedger`) → `funding_source = 'ADMIN_PERSONAL'`, `sender_id = A`,
  `sender_label = NULL`; company-as-receiver rows (`ADMIN_INCOME` into the company, `PAYOUT` credited
  to the company) → `funding_source = NULL`, `receiver_id = A`, `receiver_label = NULL`. The S3a
  planner derives the exact per-type split **from the balance function's terms** and proves it with
  a unit test that the post-migration `A` holding = pre-migration `A` holding + `B`.
- R3 remaining `sender_label` / `receiver_label = 'COMPANY'` rows (Q-D) → party `A`, label `NULL`.
- R4 `consumed_tx_hashes` rows with `purpose = 'COMPANY_DEPOSIT'`: **kept unchanged** — they still
  block a hash from being reused by a payout (security property; `purpose` is varchar, not an enum).
- `company_account` row → copied to `_company_account_removed_<yyyymmdd>` (wallet, threshold,
  requisites); not dropped in S3a.

Post-assertions: 0 rows with `debtor_type::text = 'COMPANY'`, 0 with `funding_source = 'COMPANY_ACCOUNT'`,
0 with a `'COMPANY'` label; **every holding / balance other than `A`'s is identical before and after**
(captured into a temp table before the writes, compared after); `A`'s moves by exactly `B`; else
`RAISE` (transaction rolls back).

**Visibility after re-attribution (checked, `isInternalCompanySide` in `finance-predicates.util.ts`).**
Non-privileged viewers see a side masked as "internal" when it is the company label, a
`COMPANY_ACCOUNT` row with a NULL side, **or** a live side whose user has role `ADMIN`
(`isAdminPartner`). A re-attributed row (`sender_id` / `receiver_id = A`, label NULL) therefore stays
masked through the `isAdminPartner` arm; nothing new is revealed to SENIOR, DROP or JUNIOR. MANAGER
parity (#1640) is unchanged: whatever a MANAGER saw for an `ADMIN_PERSONAL` row he now sees for the
re-attributed rows. This is asserted, not assumed: S3a AC (5).

### 3.4 Physical removal (stage S3b, its own deploy after S3a is verified on prod)

One SQL file, explicit `BEGIN … COMMIT` (deploy runs `psql` without `-1`), idempotent by guard
(`IF EXISTS (SELECT 1 FROM pg_enum … 'COMPANY_DEPOSIT')`):

1. Inside the `pg_enum` guard only (so a second run, after the swap, never evaluates it): re-assert
   the S3a post-assertions with `::text` comparisons (fail loud if anything wrote company data in
   between).
2. `DROP INDEX IF EXISTS uq_transactions_company_deposit_tx_hash, uq_transactions_dividend_idempotency_key, uq_transactions_company_deposit_idempotency_key`.
3. Enum swap for `transaction_type` (only column: `transactions.type`): rename old type, create the
   new one without `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN`, `DIVIDEND_TAX`, `ALTER COLUMN … TYPE … USING type::text::transaction_type`, drop old type. Every other partial index whose predicate compares
   `type` to a literal must be dropped and re-created around the swap — enumerate at run time from
   `pg_indexes WHERE tablename = 'transactions' AND indexdef ILIKE '%type%'` and assert the list
   equals the one hard-coded in the file.
4. Same swap for `pending_obligation_debtor_type` without `COMPANY`.
5. `DROP TABLE company_account` (the archive copy from S3a stays, see Q5).
6. Same PR edits every re-applied file of §1.2 so the next deploy does not error: drop the company
   statements from `2026-07-04_…`, `2026-07-27_consumed_tx_hashes.sql`, `2026-08-12_…`, `2026-10-18_db_grants.sql`,
   `2026-10-18_db_privileges_check.sql`, `2026-12-06_retained_iou_close.sql` (→ `debtor_type = 'ADMIN'` or unwire;
   it is a one-time data fix), `2026-12-07_finance_create_idempotency.sql`; **unwire and delete**
   `2026-06-29_company_account_requisites_markdown.sql`, `2026-10-03_company_account_label_code.sql` and
   the S3a re-attribution file itself
   (copy list, hard-required list, `deploy-stack-on-vps.sh` steps, `deployment.md` §9,
   `check-prod-ddl-wiring.py` mirror stays green).
7. Drizzle schema: remove `companyAccount`, enum members, indexes; `schema-ddl-coverage.spec.ts`.

### 3.5 Rollback story (state it in each PR body)

- **No code-only rollback past S3b.** An image rollback to a pre-S3b commit runs old code against a
  missing table / enum values. S3b adds its SQL file to the `deploy.yml` hard-required list, so the
  existing "Verify rollback target commit has all hard-required files" step refuses such a rollback
  by construction (the floor moves; update `deployment.md` §9).
- **Rollback past S3a** (data) = forward fix: restore the before-images from
  `_company_account_removed_<yyyymmdd>` with a reviewed SQL file through the same pipeline. Last
  resort: the nightly `pg-backup.sh` dump. Before each of S3a / S3b the owner runs an on-demand
  backup and the deploy's backup-freshness step must be green (human-only item).
- S1 / S2 are ordinary code PRs: image rollback works until S3a (S2 keeps reading both company and
  `ADMIN` debtor rows, so rolling S2 back after S3a would hide nothing but would re-enable company
  writes — S3a's preconditions then refuse on the next deploy, which is the intended alarm).

---

## 4. Decision brief

```
🟠 Decisions from you — 6 pcs · task-remove-company-account · plan branch docs/remove-company-account-plan (no PR)
Everything else in the plan is done; S1 (web removal) can start without these answers.
Blocked on answers: S2 (Q2, Q3), S3a (Q1, Q4), S3b (Q5). Q6 blocks nothing.

❓ 1 — Does the company balance become the admin's money?
   Today the CRM derives a "company balance" (money that reached the company wallet minus salaries,
   expenses, IOU settlements and dividends paid from it). Removing the company means that money
   has to belong to someone. Prod not measured (needs your read-only grant); measured after S2 stops company writes (Q-I).
➡️ I recommend: yes — the single ADMIN's personal holding absorbs it; the migration writes your
   confirmed figure into the file and refuses if the live number differs at deploy time.
🔒 Irreversible (money moves between ledgers). Without an answer S3a does not start.

❓ 2 — Where do seniors/drops send the company share of a payout?
   Today a payout request's recipient is the company USDT wallet and Etherscan checks that the
   transfer reached it. With no company wallet there is no recipient.
➡️ I recommend: the ADMIN's personal USDT wallet (already mandatory for ADMIN), still verified
   on-chain, booked like today's "sent to admin USDT" manual method — keeps verification, no new field.
🔒 Irreversible for money in flight (changes where real transfers go). Without an answer S2 does not start.

❓ 3 — What happens to the company requisites in contracts?
   The company-account record also stores "company requisites" text that is appended as
   "## Реквизиты компании" to every generated contract. Signed contracts keep their own copy.
   (If query Q-A shows the text is empty on prod, this question disappears: just drop it.)
➡️ I recommend: copy the text once into every contract template body, then drop the field —
   templates are already ADMIN-editable, no new table.
🔒 Irreversible (legal text in contracts). Without an answer the contracts part of S2 waits.

❓ 4 — Old deposit / dividend rows, if any exist at deploy time
   On 2026-10-03 prod had 0 deposits and 0 dividends. They cannot be re-attributed (a dividend is
   "company → admin", meaningless with no company). The migration refuses if any appear.
➡️ I recommend: keep the refusal; if it fires, I bring you the rows (aggregates) for a per-row call.
🔒 Irreversible (deletes or rewrites money history). Fires only if Q-B finds rows.

❓ 5 — Keep the before-image backup tables after the DROP?
   S3a copies every rewritten row and the company record into `_company_account_removed_<date>`
   tables, so a mistake can be undone without the nightly dump. "To zero" means they go eventually.
➡️ I recommend: keep them 30 days after S3b, then drop them in a small follow-up PR.
🔓 Reversible · ⏱ silence until 2026-12-30 → I take the recommendation, record it in
   "Assumptions", rollback = one SQL file.

❓ 6 — "Owes the company" on partner accounts — in scope?
   The manager / partner-account screens (#1640) say "Owes the company" / «Борг перед компанією».
   That is the partner-account debt, not the company wallet.
➡️ I recommend: out of scope; keep the wording. A separate follow-up if you want "Owes the admin".
🔓 Reversible · ⏱ silence until 2026-12-23 → I take the recommendation, record it,
   rollback = one copy PR.
```

(Q4 fires only if Q-B finds rows; Q6 blocks nothing.)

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

Needs Q2, Q3. Delete the company-account controller/service/mapper and the deposit/dividend
endpoints; Zod narrows `salaryFundingSourceSchema`, `manualPayoutMethodSchema`, settle funding to
`ADMIN_PERSONAL` / `ADMIN_USDT`; `bookCompanyObligations` books `debtor_type 'ADMIN'` with
`debtor_user_id = A`; `settleByCompany*` → settle-by-admin (keep route name or rename + web in S1
follow-up — planner's A1); payout recipient = `A`'s USDT wallet (Q2) with confirmation threshold
moved to config; contracts read requisites per Q3; error codes and messages for removed paths go;
`guard-test-gate.yml` allowlist entry removed (DevOps leaf, cross-zone recorded in the stage file).
**In-flight payouts (checked):** `payout-settlement.service` verifies a settlement on-chain against
the **current** `companyAccount.walletAddress` / `confirmationThreshold`, not against the request's
stored `payout_requests.contract_address`. Switching the recipient (Q2) would make every request
created before S2 fail verification. S2 therefore verifies each request against **its own stored
`contract_address`** (new requests store `A`'s wallet). This follows from Q2 (the recipient is the
wallet the request was issued with); it is not a separate decision. Any other handling of in-flight
requests (e.g. refusing them) is a money change and goes back to the owner, not to the planner.
Precondition at deploy (owner / granted session): Q-B `COMPANY_DEPOSIT` with status `PENDING` = 0.
After S2 is live: measure Q-I (§2.2) and give the owner the figure for Q1.
AC: (1) no endpoint writes company data; (2) RBAC integration specs (real DB, 403) for the changed
settle and payout routes; (3) money tests: settle, payout, salary, expense, admin income unchanged for
`ADMIN_PERSONAL`; (4) historical company rows still listed and counted (C1); (5) a payout request
created before S2 (stored company wallet) verifies against that stored wallet, and one created after
S2 verifies against `A`'s wallet — a test for each side of the switch. Verify: `pnpm --filter
@crm/api typecheck test` + integration on `crm_qa`, `pnpm --filter @crm/shared test`, E2E payout specs,
mutation gate on changed money files.

### S3a — Data re-attribution (Coder zone + DevOps wiring leaf, critical, A3-gated by Q1/Q4)

§3.3. One idempotent SQL file wired into `deploy-stack-on-vps.sh` + `deploy.yml` lists; code drops
the transition arms (company debtor reads, `COMPANY_ACCOUNT` balance terms, `isInternalCompanySide`
`'COMPANY'` label arm, `computeCompanyAccountBalance*`). The before-image tables.
Removing the arms in the same PR is safe by deploy order (§1.2): a refused S3a file aborts the deploy
before the image swap, so the new image never runs on unmigrated data; on success the S2 image serves
the migrated rows for the seconds before the swap, which C1 covers.
AC: (1) preconditions P1–P5 each have a red test on `crm_qa` (seeded violation → `RAISE`); (2) a
second run hits the "already applied" short-circuit and updates 0 rows (P4 not re-evaluated); (3)
holding invariant test (`A` + `B`, every other balance unchanged); (4) Q-A…Q-H re-run on prod after
deploy show zero company rows (owner / granted session); (5) masking test: for one re-attributed
row of each rewritten type, `mapTx` output for SENIOR, DROP, JUNIOR and MANAGER viewers is identical
before and after the migration; (6) no runtime code path compares a column to `COMPANY_DEPOSIT`,
`DIVIDEND_TO_ADMIN`, `DIVIDEND_TAX` or debtor `COMPANY` any more (grep in `apps/api/src` = 0 outside
specs), so S3b is schema-only. Verify: run the file twice on a `crm_qa` copy
seeded with company rows; integration specs; owner on-demand backup before merge.

### S3b — Physical DROP (Coder + DevOps zones, critical)

§3.4 and §3.5. Merge only after S3a's post-deploy check is green on prod.
AC: (1) the file refuses on a DB that still has company rows; (2) enum swap + index rebuild run
twice on `crm_qa` copy (second run no-op); (3) every §1.2 file re-applies cleanly after the DROP
(full `deploy-stack-on-vps.sh` DDL sequence on a scratch DB); (4) `check-prod-ddl-wiring.py` green,
rollback floor moved; (5) `git grep` for `companyAccount|COMPANY_ACCOUNT|COMPANY_DEPOSIT|DIVIDEND_TO_ADMIN` in `apps/` + `packages/` = 0.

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
  this is the only line to revisit before S2.
- Follows from OD-1 + Q1: R2's split (outflow → `ADMIN_PERSONAL` from `A`, inflow → `NULL` to `A`) is
  the mechanical encoding of "the company balance becomes `A`'s holding"; the invariant test proves
  it moves `A` by exactly `B` and nothing else. If Q1 is answered "no", R2 is redesigned.
- Follows from OD-1 (security property kept, not a new rule): `consumed_tx_hashes` keeps its
  `COMPANY_DEPOSIT`-purpose rows (hash-reuse protection).
- A1 (non-critical): `TOV_INCOME` and debtor `TOV` are the corporate bank-account concept, not Company
  Account — out of scope (dead-enum cleanup follow-up). · reversible, rollback: none needed
- A1 (non-critical): `job-sourcing` / `vacancies` hits are comment-only precedents, reworded in S4. · reversible
- Fact, not a decision: prod measurements are deploy-time checks run by the owner or an agent with an
  owner-granted read-only session (`human-only.md` §10); this plan contains no prod numbers newer than
  2026-10-03. The local `crm_db` numbers in §2.1 come from a stale dev copy.
