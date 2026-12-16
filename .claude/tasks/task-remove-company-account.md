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
  AND status::text = 'PENDING_PAYMENT' AND settled_currency = 'USDT'
  AND settled_amount IS NOT NULL AND settled_amount <> 0
UNION ALL
SELECT 'would_self_transfer', count(*) FROM transactions t
WHERE t.funding_source = 'COMPANY_ACCOUNT'
  AND t.type::text IN ('SALARY','EXPENSE','SENIOR_INCOME','PAYOUT_DROP','MANAGER_PAYOUT')  -- R2a: sender becomes A
  AND t.sender_id IS NULL
  AND t.receiver_id IN (SELECT u.id FROM users u WHERE u.role = 'ADMIN' AND u.archived_at IS NULL)
UNION ALL
SELECT 'type_outside_b_terms', count(*) FROM transactions
WHERE funding_source = 'COMPANY_ACCOUNT'
  AND type::text NOT IN ('PAYOUT','ADMIN_INCOME','SALARY','EXPENSE','SENIOR_INCOME','PAYOUT_DROP','MANAGER_PAYOUT',
                         'SENIOR_PENDING_PAYOUT','DROP_PENDING_PAYOUT')
UNION ALL
SELECT 'paid_label_row_not_company_funded', count(*) FROM transactions
WHERE (sender_label = 'COMPANY' OR receiver_label = 'COMPANY') AND status::text = 'PAID'
  AND funding_source IS DISTINCT FROM 'COMPANY_ACCOUNT'
  AND type::text NOT IN ('SENIOR_PENDING_PAYOUT','DROP_PENDING_PAYOUT')  -- IOU rows keep sender NULL (R1), e.g. RETAINED closes
UNION ALL
SELECT 'payout_sender_is_admin_or_manager', count(*) FROM transactions t JOIN users u ON u.id = t.sender_id
WHERE t.funding_source = 'COMPANY_ACCOUNT' AND t.type::text = 'PAYOUT' AND u.role IN ('ADMIN', 'MANAGER')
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

### 3.3 Re-attribution rules (stage S3a)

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
2. `<yyyymmdd>_company_account_reattribute.sql` holds the data rewrite. It is wired right after
   file 1, still pre-swap, as `psql -v ON_ERROR_STOP=1 --single-transaction` (58 of the 118 psql
   calls in `deploy-stack-on-vps.sh` already use it), so the file has **no** `BEGIN` / `COMMIT`. It
   starts with `SET LOCAL lock_timeout = '5s'` and is skipped on a rollback deploy
   (`DEPLOY_IS_ROLLBACK`), both copied from `2026-12-06_retained_iou_close.sql`.

The same PR **unwires `2026-12-06_retained_iou_close.sql`** (moved to `KNOWN_NOT_WIRED` in
`check-prod-ddl-wiring.py`). That file runs post-swap and reads `debtor_type = 'COMPANY'` rows; S3a
removes them. P0 below proves it has already run, so no close is lost.

**Run state (F5).** The run marker is durable state, not a recomputed delta: the comment on
`_company_account_removed_<yyyymmdd>_tx` (`obj_description(..., 'pg_class')`, the retained-close
precedent). The data file sets it as its **last statement**, inside the same transaction, after the
post-assertions. A failed run therefore leaves no marker. The file's first block reads the marker
and the company-row count (debtor `COMPANY`, `funding_source = 'COMPANY_ACCOUNT'`, a `'COMPANY'` label,
the Q-B types; trashed rows included):

| Marker | Company rows | Action |
| ------ | ------------ | ------ |
| set | 0 | `RAISE NOTICE` and skip everything, preconditions included |
| set | > 0 | `RAISE EXCEPTION`: something wrote company data after S3a (S2 must make this impossible) |
| absent | 0 | set the marker, `RAISE NOTICE 'nothing to migrate'`, skip (a fresh or scratch DB; with no company rows `B` is 0) |
| absent | > 0 | first run: preconditions, writes, post-assertions, marker |

Every comparison against a doomed literal is written `debtor_type::text = 'COMPANY'` or
`type::text IN (…)` (`funding_source` and the labels are varchar). The file then still parses after
the S3b enum swap; S3b also unwires and deletes it (§3.4).

**Preconditions** (first run only, each a `DO $$ … RAISE EXCEPTION … $$` before any write):

- P0 the retained IOU close has run (Q-L, marker on `_retained_iou_close_backup_20261206`).
- P1 exactly one active ADMIN (Q-H `active_admins = 1`). Its `users` row is locked `FOR UPDATE`
  first, in the live API's lock order (`lockUserRowFirst`).
- P2 zero `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN` and `DIVIDEND_TAX` rows, any status, trashed rows
  included (Q-B). Prod had 0 on 2026-10-03. Any row → refuse → Q4.
- P3 zero `PENDING` payout requests whose recipient is the company wallet (Q-G).
- P4 the company balance, computed in SQL exactly as `computeCompanyAccountBalanceFromLedger` (all 10
  terms, all USDT, Q-I), equals the two owner-confirmed constants in the file: `B_legacy`
  (`period_month <= '2026-11'`) and `B_inhand` (`>= '2026-12'`). `period_month` is `NOT NULL`, so the
  two parts sum to `B`. A mismatch refuses (money moved since the measurement).
- P5 the before-image row counts equal the counts about to be updated (asserted after the copy).
- P6 Q-J `off_currency = 0` and `type_outside_b_terms = 0`: every company row is USDT (the same rule
  as `assertNoOffCurrencyCompanyRows`) and of a type that `B` counts. `HOLDING` debits **any** row a
  user sends, so an unexpected type would move `A` by an amount `B` never had.
- P7 Q-J `reverted_settled = 0`. `B`'s ninth term subtracts the settled part of reopened IOUs
  (`PENDING_PAYMENT` rows). `HOLDING` reads `PAID` rows only, so that term has no counterpart in
  `A`'s holding. Any row → refuse → Q4.
- P8 Q-J `would_self_transfer = 0`. An outflow whose receiver is already `A` would break
  `ck_transactions_sender_ne_receiver` once its sender becomes `A`.
- P9 Q-J `payout_not_paid_or_trashed = 0` and `payout_already_confirmed = 0`. The PAYOUT family
  cannot be edited or trashed today (`transaction-trash.service.ts`, `edit-cascade.service.ts`,
  `admin-edit.service.ts` all refuse `PAYOUT` / `PAYOUT_ADMIN` / `PAYOUT_CONFIRMED`). This proves it
  for the data.
- P10 Q-J `paid_label_row_not_company_funded = 0` (IOU types excluded, see R1). R3 would set a party
  `A` on such a row, and a `PAID` row would then move `A`'s holding by an amount `B` never counted. Any
  row → refuse → Q4.
- P11 Q-J `payout_sender_is_admin_or_manager = 0`. The R2d companion row debits the PAYOUT's sender
  (the live-path shape), which for an `ADMIN` / `MANAGER` sender would move a holding the invariant
  pins. Any row → refuse → Q4.

**Status, soft delete, currency (F2).** Every company row is rewritten, whatever its status and
whether it is trashed. A trashed row that is later restored, or a `PENDING` row that is later
confirmed, would have moved `B`; after the rewrite it moves `A` by the same amount, because each
rewritten type is a `HOLDING` term with the same sign. Currency is closed by P6: there is no non-USDT
company row to convert. The money invariant below is stated over `PAID`, non-trashed rows, which is
what `HOLDING` reads.

**Writes** (each keyed on the old value):

- R1 `pending_obligations`: `debtor_type 'COMPANY'` → `'ADMIN'`, `debtor_user_id = A`, all statuses
  (the S3b enum swap needs this anyway). `HOLDING` does not read this table. The visible IOU rows
  (`SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT`, written by `bookCompanyObligations` with
  `sender_id = NULL`, `sender_label = 'COMPANY'`, `company-obligations.util.ts`) → `sender_label =
  NULL`, a company `funding_source` → `'ADMIN_PERSONAL'`, and **`sender_id` stays NULL** whatever the
  status. Reason: `HOLDING` debits any row a user sends, and many of these rows are `PAID` (the
  retained IOU close set its rows `PAID` with `funding_source = 'RETAINED'`; a company-settled IOU
  carries the funding of its close). The money of a closed IOU is in its close row (R2a), so a sender
  here would debit `A` twice. A both-NULL sender side is legal (`ck_transactions_sender_ne_receiver`
  comment in `schema/transactions.ts`). The debtor stays readable through the obligation
  (`debtor_user_id = A`). S3a keeps such a row's sender side masked as "internal" for SENIOR, DROP and
  JUNIOR viewers by replacing the `'COMPANY'` label arm of `isInternalCompanySide` with "an IOU type
  with a NULL sender" (S3a AC 5).
- R2a company-funded outflows (`SALARY`, `EXPENSE`, `SENIOR_INCOME`, `PAYOUT_DROP`, `MANAGER_PAYOUT`
  with `funding_source = 'COMPANY_ACCOUNT'`; stamped today with `sender_id = NULL`, label
  `'COMPANY'`): `sender_id = A`, `sender_label = NULL`, `funding_source = 'ADMIN_PERSONAL'`.
  `HOLDING` now debits `A` by each amount that `B` subtracted.
- R2b `ADMIN_INCOME` into the company pool (today: `receiver_id` = the user who booked it,
  `sender_id = NULL`, `funding_source = 'COMPANY_ACCOUNT'`, `admin-income.service.ts`):
  `receiver_id = A` for **every** such row, including rows booked by the other admin, then
  `funding_source = NULL`, `receiver_label = NULL`. `holding.ts` excluded these rows, so nobody's
  holding counted them. Now they credit `A` by each amount that `B` added. The fixture must include a
  row booked by the other admin.
- R2c `PAYOUT` credited to the company (`funding_source = 'COMPANY_ACCOUNT'`, written by
  `applyPayoutPaidCascade` in `payout-settlement.service.ts` with the company marker):
  `funding_source = NULL`, a company label → `NULL`, every other column unchanged. That is the shape
  the same cascade writes today for the manual `ADMIN_USDT` / `CASH` methods (marker NULL). The S3a
  planner lists the exact columns the cascade writes and records them in the stage file. **`PAYOUT` is
  not a `HOLDING` credit for anyone**
  (`creditsHolding` in `holding.ts`). R2a + R2b + R2c alone therefore move `A` by `B − ΣPAYOUT`, not by
  `B` (F1). The difference is closed by R2d.
- R2d balancing rows, shape per Q7. Recommended option (a): for each company `PAYOUT`, insert one
  `PAYOUT_CONFIRMED` in the live-path shape (`payout-confirmation.service.ts`): status `PAID`,
  `receiver_id = recipient_id = A`, `sender_id` = the PAYOUT's sender, and `amount`, `currency`,
  `project_id`, `payout_request_id`, `period_month`, manager snapshot and `tx_date` copied from the
  PAYOUT, plus a fixed migration note. Intended result: a company payout reads like a payout
  confirmed to `A` through `confirmPayout`, a pair the readers already handle. Company payouts come
  from the request path (`applyPayoutPaidCascade`), not from `confirmPayout`, so the S3a planner
  checks that a request-path `PAYOUT` with a companion row is read like a `confirmPayout` pair by the
  transaction list, the cash-manager backfill and `migrate-former-partner.runner.ts`. Known so far:
  `profit-layer.ts`
  classes both `PAYOUT` and `PAYOUT_CONFIRMED` as `CASH` (no revenue change), and `getTotalEarned`
  does not read `PAYOUT_CONFIRMED`. Visibility follows `transaction-visibility.util.ts`: it is hidden
  from SENIOR / DROP like every `PAYOUT_CONFIRMED`. The S3a planner verifies four things on `crm_qa`:
  the `sender_label` method marker value (`PAYOUT_METHOD:<method>`) is one an existing reader
  accepts; no unique index refuses the copied `tx_hash` / `payout_request_id`; the post-swap
  `2026-12-07_cash_manager_snapshot_backfill.sql` leaves the copied snapshot unchanged; and
  `pg_constraint` has no CHECK the row breaks. Option (b) is described in Q7. It needs a
  non-editable balancing row kind that does not exist today.
- R3 remaining `sender_label` / `receiver_label = 'COMPANY'` rows (Q-D; none `PAID`, P10) → party
  `A`, label `NULL`.
- R4 `consumed_tx_hashes` rows with `purpose = 'COMPANY_DEPOSIT'` are **kept unchanged**. They still
  stop a hash from being reused by a payout (a security property; `purpose` is varchar, not an enum).
- The `company_account` row is copied to `_company_account_removed_<yyyymmdd>_ca` (wallet,
  threshold, requisites). It is not dropped in S3a, and no runtime code reads the table after S3a
  (S3a AC 6).

**Money invariant and post-assertions (F1).** Before the writes, the file captures into a temp table
the `HOLDING` of every user with role `ADMIN` or `MANAGER` (archived included), split into legacy
(`period_month <= '2026-11'`) and in hand (`>= '2026-12'`). It computes it in SQL with `holding.ts`'s
sets over `PAID`, non-trashed rows; company rows are USDT and `convertToBase` treats USD/USDT 1:1, so
no rate enters. After the writes, still inside the transaction, it asserts:

- zero rows with `debtor_type::text = 'COMPANY'`, zero with `funding_source = 'COMPANY_ACCOUNT'`, zero
  with a `'COMPANY'` label;
- `A` legacy = before + `B_legacy` and `A` in hand = before + `B_inhand` (under Q7 (b): the legacy
  part unchanged and in hand = before + `B`);
- every other `ADMIN` / `MANAGER` user's legacy and in-hand holding unchanged;
- zero visible IOU rows with a non-NULL `sender_id` that had a `'COMPANY'` label before;
- the number of rewritten rows equals the before-image counts, and the number of inserted rows equals
  the number of company `PAYOUT` rows.

Any failure → `RAISE`, the transaction rolls back, and no marker is set. Then the marker comment.

**What moves, by reader.** `HOLDING` is read by the partner account (`partner-accounts.service.ts`,
`partner-account.ts`) and by the admin summary. The former partner's legacy figure is
`(HOLDING(owner) − HOLDING(partner)) / 2` (`legacyFigure` in `partner-account.ts`). Under Q7 (a) it
rises by `B_legacy / 2`; under (b) it does not move. That is why Q7 is an owner question. A SENIOR's
or DROP's holding also gets the companion row's debit, exactly as for every live confirmed payout. No
product surface reads a SENIOR or DROP holding; the S3a planner asserts this with `codegraph_callers`
on `holdingBalance`. These readers branch on `COMPANY_ACCOUNT` in code today, and S3a removes their
arms in the same PR: `holding.ts`, `balance.service.ts` (the admin-income bucket excludes company
rows), `finance-predicates.util.ts` and `pending-settlement-*.ts`. In `summary.service.ts`,
`admin-summary.service.ts` and `income-compliance.util.ts` the only hit is a comment (checked): the
admin balance in `summary.service.ts` is `HOLDING` (moves for `A` as above), and income compliance
treats `ADMIN_INCOME` as project-level, not receiver-scoped, so the R2b receiver change does not move
it. A TS-level test (S3a AC 3) pins each reader's output before and after on a seeded `crm_qa`.

**Visibility after re-attribution (checked, `isInternalCompanySide` in `finance-predicates.util.ts`).**
Non-privileged viewers see a side masked as "internal" when it is the company label, a
`COMPANY_ACCOUNT` row with a NULL side, **or** a live side whose user has role `ADMIN`
(`isAdminPartner`). A re-attributed row (`sender_id` / `receiver_id = A`, label NULL) therefore stays
masked through the `isAdminPartner` arm; nothing new is revealed to SENIOR, DROP or JUNIOR. MANAGER
parity (#1640) is unchanged: whatever a MANAGER saw for an `ADMIN_PERSONAL` row they now see for the
re-attributed rows. This is asserted, not assumed: S3a AC 5.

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
     other CHECK whose expression casts a literal to the old type. They fail on rebuild after the
     type rename.
   - every partial or expression index that compares `type` to a literal, plus the three company
     indexes (`uq_transactions_company_deposit_tx_hash`,
     `uq_transactions_dividend_idempotency_key`, `uq_transactions_company_deposit_idempotency_key`).
   - the trigger `trg_transactions_salary_creation_intent_immutable` is `BEFORE UPDATE OF
     salary_creation_intent` and does not depend on `type`. The catalog check confirms it stays out.
3. Capture the view's ACL (`pg_class.relacl`), then drop the view, the CHECKs and the indexes of the
   set, and the three company indexes.
4. Enum swap for `transaction_type`: rename the old type, create the new one without
   `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN` and `DIVIDEND_TAX`, run
   `ALTER COLUMN type TYPE transaction_type USING type::text::transaction_type`, then drop the old
   type.
5. The same swap for `pending_obligation_debtor_type` without `COMPANY`.
6. Re-create the view from its latest definition, restore its ACL dynamically from step 3, and
   re-create the CHECKs (`NOT VALID` where they were) and the non-company indexes. Assert that the
   dependency set equals the step 2 list minus the dropped company indexes.
7. `DROP TABLE company_account`. The before-image copy from S3a stays (Q5).

Same PR, so the next deploy re-applies cleanly:

- Remove `company_account` from class A of `privilege-classes.ts` and regenerate `db_grants` /
  `db_privileges_check`. The archive tables stay in class E until Q5 drops them, and their backup
  file stays wired: on a fresh database, the privileges check needs them to exist.
- Drop the company statements from the re-applied files `2026-07-04_…`,
  `2026-07-27_consumed_tx_hashes.sql` and `2026-12-07_finance_create_idempotency.sql`, and from any
  other wired file that `git grep -i -E 'COMPANY_DEPOSIT|DIVIDEND_|company_account|''COMPANY'''` finds
  in `apps/api/drizzle/manual/`. `2026-08-12_…` is not wired (`KNOWN_NOT_WIRED`); edit it only for
  hygiene.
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
  `_company_account_removed_<yyyymmdd>_tx` / `_po` / `_ca` and delete the R2d balancing rows (each
  carries the fixed migration note) with a reviewed SQL file through the same pipeline. Last
  resort: the nightly `pg-backup.sh` dump. Before each of S3a / S3b the owner runs an on-demand
  backup and the deploy's backup-freshness step must be green (human-only item).
- S1 / S2 are ordinary code PRs: image rollback works until S3a (S2 keeps reading both company and
  `ADMIN` debtor rows, so rolling S2 back after S3a would hide nothing but would re-enable company
  writes — the next forward deploy then finds "marker set, company rows present" and raises, which
  is the intended alarm). A rollback deploy skips the S3a file (`DEPLOY_IS_ROLLBACK`).

---

## 4. Decision brief

```
🟠 Decisions from you — 7 pcs · task-remove-company-account · PR none yet (plan branch docs/remove-company-account-plan)
Everything else on the task is finished and waits only on this.
Still running: nothing. S1 (web removal) can start without these answers.
Blocked on answers: S2 (Q2, Q3), S3a (Q1, Q7, Q4 if it fires), S3b (Q5). Q6 blocks nothing.

❓ 1 — Does the company balance become the admin's money?
   Today the CRM derives a "company balance": USDT that reached the company wallet minus the
   salaries, expenses and IOU settlements paid from it. It is one USDT amount. Removing the company
   means that money has to belong to someone. Prod is measured after S2 stops company writes (Q-I).
➡️ I recommend: yes — it becomes the single ADMIN's personal cash ("holding"); the migration
   carries your confirmed figure and refuses if the live number differs at deploy time.
🔒 Irreversible (money moves between ledgers). Without an answer I do not move (blocks S3a).

❓ 2 — Where do seniors/drops send the company share of a payout?
   Today a payout request's recipient is the company USDT wallet and Etherscan checks that the
   transfer reached it. With no company wallet there is no recipient.
➡️ I recommend: the ADMIN's personal USDT wallet (already mandatory for ADMIN), still verified
   on-chain, and booked so it raises the ADMIN's cash (today's "sent to admin USDT" manual method
   raises nobody's cash; S2 fixes that) — keeps verification, no new field.
🔒 Irreversible for money in flight (changes where real transfers go). Without an answer I do not move (blocks S2).

❓ 3 — What happens to the company requisites in contracts?
   The company-account record also stores "company requisites" text that is appended as
   "## Реквизиты компании" to every generated contract. Signed contracts keep their own copy.
   (If query Q-A shows the text is empty on prod, this question disappears: just drop it.)
➡️ I recommend: copy the text once into every contract template body, then drop the field —
   templates are already ADMIN-editable, no new table.
🔒 Irreversible (legal text in contracts). Without an answer I do not move (blocks the contracts part of S2).

❓ 4 — Company rows the migration cannot carry over, if any exist at deploy time
   The migration refuses on: deposits or dividends (prod had 0 on 2026-10-03; a dividend is
   "company → admin", meaningless with no company); company-paid IOU settlements that were later
   reopened; company rows not in USDT or of an unexpected type; paid rows that name the company but
   were not paid from its wallet; company payouts sent by an admin or manager. Each would change the admin's cash by an amount the company
   balance never had.
➡️ I recommend: keep the refusal; if it fires, I bring you the rows (aggregates) for a per-row call.
🔒 Irreversible (deletes or rewrites money history). Without an answer I do not move (blocks S3a).
   Fires only if Q-B / Q-J find rows.

❓ 5 — Keep the before-image backup tables after the DROP?
   S3a copies every rewritten row and the company record into `_company_account_removed_<date>`
   tables, so a mistake can be undone without the nightly dump. "To zero" means they go eventually.
➡️ I recommend: keep them 30 days after S3b, then drop them in a small follow-up PR.
🔓 Reversible · ⏱ silence until 2026-12-30 18:00 Kyiv → I take the recommendation, record it in
   "Assumptions", rollback = one SQL file.

❓ 6 — "Owes the company" on partner accounts — in scope?
   The manager / partner-account screens (#1640) say "Owes the company" / «Борг перед компанією».
   That is the partner-account debt, not the company wallet.
➡️ I recommend: out of scope; keep the wording. A separate follow-up if you want "Owes the admin".
🔓 Reversible · ⏱ silence until 2026-12-23 18:00 Kyiv → I take the recommendation, record it,
   rollback = one copy PR.

❓ 7 — Does the former partner get half of the pre-December company balance?
   The former partner's account settles the period up to November 2026 as half the difference
   between your cash and theirs. If the company balance becomes your cash (Q1), the part earned up
   to November raises that difference.
   (a) Book it as ordinary confirmed payouts to you: the former partner's balance grows by half of
       the pre-December company balance (you owe them that half; it matches the 50/50 partner shares
       of that period). No new kind of ledger row.
   (b) Book it so the pre-December settlement does not move: you keep all of it. Needs a new kind
       of locked balancing ledger row (more code, a new money path to review).
➡️ I recommend: (a) — the money of that period was shared 50/50, and it reuses the existing
   confirmed-payout row, which every report already handles.
🔒 Irreversible (changes what you and the former partner owe each other). Without an answer I do
   not move (blocks S3a).
```

(Q4 fires only if Q-B / Q-J find rows; Q6 blocks nothing. Q7 is asked separately from Q1: one
question — one idea.)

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
`debtor_user_id = A`; `settleByCompany*` → settle-by-admin, **renamed** in API, route and web (the
S3b grep in AC 5 counts the old name, so keeping it is not an option); payout recipient = `A`'s USDT wallet (Q2) with confirmation threshold
moved to config; contracts read requisites per Q3; error codes and messages for removed paths go;
`guard-test-gate.yml` allowlist entry removed (DevOps leaf, cross-zone recorded in the stage file).
**In-flight payouts (checked):** `payout-settlement.service` verifies a settlement on-chain against
the **current** `companyAccount.walletAddress` / `confirmationThreshold`, not against the request's
stored `payout_requests.contract_address`. Switching the recipient (Q2) would make every request
created before S2 fail verification. S2 therefore verifies each request against **its own stored
`contract_address`** (new requests store `A`'s wallet). This follows from Q2 (the recipient is the
wallet the request was issued with); it is not a separate decision. Any other handling of in-flight
requests (e.g. refusing them) is a money change and goes back to the owner, not to the planner.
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
**Payouts after S2 must reach `A`'s holding (follows from Q1).** Today a payout that lands on the
company wallet raises `B`; one booked with the manual `ADMIN_USDT` / `CASH` method gets a NULL marker,
and `applyPayoutPaidCascade` inserts no `PAYOUT_CONFIRMED` and no `PAYOUT_ADMIN`, so it raises nobody's
`HOLDING` (`creditsHolding` has no `PAYOUT` arm). If S2 books payouts to `A`'s wallet in that shape
(Q2), that money disappears from every balance. S2 therefore books the payout's arrival as a holding
credit to `A`, in the same shape as the S3a R2d balancing row (a `PAYOUT_CONFIRMED` with
`receiver_id = A` inside the same cascade transaction), so history (S3a) and new payouts read the same.
The S2 planner confirms the cascade's current inserts first; if it already credits a holding, this
paragraph is void.
Precondition at deploy (owner / granted session): Q-B `COMPANY_DEPOSIT` with status `PENDING` = 0.
After S2 is live: measure Q-I (§2.2) and give the owner the figure for Q1.
AC: (1) no endpoint writes company data; (2) RBAC integration specs (real DB, 403) for the changed
settle and payout routes; (3) money tests: settle, payout, salary, expense, admin income unchanged for
`ADMIN_PERSONAL`; (4) historical company rows still listed and counted (C1); (5) a payout request
created before S2 (stored company wallet) verifies against that stored wallet, and one created after
S2 verifies against `A`'s wallet — a test for each side of the switch; (6) `resolveSoleAdmin`: one
test each for 0, 1 and 2 active ADMINs (0 and 2 → `409 FINANCE_SOLE_ADMIN_REQUIRED`, no row written)
and one for a missing USDT wallet on payout; (7) a payout settled after S2 (on-chain and each manual
method) raises `A`'s `HOLDING` by its amount, and no other holding. Verify: `pnpm --filter
@crm/api typecheck test` + integration on `crm_qa`, `pnpm --filter @crm/shared test`, E2E payout specs,
mutation gate on changed money files.

### S3a — Data re-attribution (Coder zone + DevOps wiring leaf, critical, A3-gated by Q1/Q7/Q4)

§3.3. Two SQL files (before-image tables, then the data rewrite) wired pre-swap as §3.3 "Wiring"
says. The archive tables go into class E with regenerated privilege files, and
`2026-12-06_retained_iou_close.sql` is unwired. The code drops the transition arms in the same PR:
company debtor reads, `COMPANY_ACCOUNT` branches in the readers listed in §3.3, the `'COMPANY'` label
arm of `isInternalCompanySide`, `computeCompanyAccountBalance*`, and every runtime read of the
`company_account` table. That is safe by deploy order (§1.2): the data file runs pre-swap, so a
refusal aborts the deploy before the new image starts, and the new image never runs on unmigrated
data. On success, the S2 image serves the migrated rows for the seconds before the swap, which C1
covers.
AC: (1) each of P0–P11 has a red test on `crm_qa` (seeded violation → `RAISE`, nothing written,
no marker); (2) the four run states of §3.3 each have a test: a second run on migrated data skips
(0 rows updated, P4 not evaluated); a seeded company row after the marker raises; a DB with no company
rows skips and sets the marker; (3) money invariant test on a seeded `crm_qa`: the fixture has rows in
both periods, an `ADMIN_INCOME` company row booked by the other admin, a trashed company row and a
company `PAYOUT`. `A`'s legacy and in-hand holding move by exactly `B_legacy` / `B_inhand` (Q7 (a)).
Every other `ADMIN` / `MANAGER` holding is unchanged. The former partner's partner-account balance
moves by exactly half of `B_legacy` under (a), 0 under (b). Profit (`profit-layer.ts`),
`getTotalEarned` and income compliance are unchanged for every user; (4) Q-A…Q-J re-run on prod after
the deploy show zero company rows (owner / granted session); (5) masking test: for one re-attributed
row of each rewritten type and one balancing row, `mapTx` output for SENIOR, DROP, JUNIOR and MANAGER
viewers is identical before and after the migration, and for a balancing row identical to that of a
live `PAYOUT_CONFIRMED`; for a MANAGER viewer (ADMIN parity) it equals the output for a live
`ADMIN_PERSONAL` row of the same type; (6) no runtime code path compares a
column to `COMPANY_DEPOSIT`, `DIVIDEND_TO_ADMIN`, `DIVIDEND_TAX` or debtor `COMPANY`, and none reads
the `company_account` table (grep in `apps/api/src` = 0 outside specs), so S3b is schema-only.
Verify: run the deploy's SQL sequence twice on a `crm_qa` copy seeded with company rows; integration
specs; owner on-demand backup before merge.

### S3b — Physical DROP (Coder + DevOps zones, critical)

§3.4 and §3.5. Merge only after S3a's post-deploy check is green on prod, and after Q-K is measured.
AC: (1) the file refuses on a DB that still has company rows or has no S3a marker; (2) the dependency
set assertion (§3.4 step 2) refuses when an extra dependent object is seeded, and the enum swap with
the view / CHECK / index re-create runs twice on a `crm_qa` copy (second run a no-op); the view's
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
  this is the only line to revisit before S2.
- Follows from OD-1 + Q1 + Q7: R2a–R2c (outflow → `ADMIN_PERSONAL` from `A`, inflow → `NULL` to `A`)
  plus the R2d balancing rows encode "the company balance becomes `A`'s holding". Re-attribution
  alone is not enough (company `PAYOUT` is no `HOLDING` credit, §3.3 R2c), and the in-transaction
  post-assertion proves `A` moves by exactly `B`, split by period. If Q1 is answered "no", or Q7 picks
  (b), R2d is redesigned before S3a starts.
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

---

## 6. Review log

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
