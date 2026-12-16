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
applied-migrations registry, no `-1`). After the DROP, these wired files would error or re-create
dropped objects and **must be edited / unwired in the same PR as the DROP**:

| File (`apps/api/drizzle/manual/`)                    | Wired (sh/yml refs) | Breaks after DROP because                                            |
| ---------------------------------------------------- | ------------------- | -------------------------------------------------------------------- |
| `2026-06-29_company_account_requisites_markdown.sql` | 2 / 5               | `ALTER TABLE company_account` → relation does not exist              |
| `2026-07-04_audit_hardening_constraints.sql`         | 2 / 4               | `CREATE UNIQUE INDEX IF NOT EXISTS … WHERE type = 'DIVIDEND_TO_ADMIN'` → invalid enum literal |
| `2026-07-27_consumed_tx_hashes.sql`                  | 3 / 5               | backfill reads `type = 'COMPANY_DEPOSIT'`, `funding_source = 'COMPANY_ACCOUNT'` |
| `2026-08-12_admin_income_drop_backfill_apply.sql`    | 1 / 1               | inserts `debtor_type 'COMPANY'`, asserts on it                       |
| `2026-10-03_company_account_label_code.sql`          | 2 / 4               | writes `'COMPANY'` labels (harmless after rewrite, but obsolete)     |
| `2026-10-18_db_grants.sql`                           | 2 / 8               | `GRANT … ON public.company_account` → relation does not exist        |
| `2026-10-18_db_privileges_check.sql`                 | 4 / 4               | expects `('company_account','A',false)` → fail-loud check fails      |
| `2026-12-06_retained_iou_close.sql`                  | 6 / 8               | filters `debtor_type = 'COMPANY'` (invalid literal after enum swap)  |
| `2026-12-07_finance_create_idempotency.sql`          | 2 / 4               | index `WHERE type = 'COMPANY_DEPOSIT'` → invalid enum literal        |

Not wired (history only, edit not required): `2026-07-15_settle_phantom_cleanup*.sql`,
`2026-07-27_drop_share_pending_parity_backfill.sql` (yml 1 ref — check), `manual-private/2026-12-06_retained_iou_listing.sql`.
Wiring mirrors that change together (DevOps zone): `.github/workflows/deploy.yml` (copy-compose
`source:` list, hard-required rollback list), `scripts/devops/deploy-stack-on-vps.sh` (Step 2h etc.),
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

- **Local `crm_db`: not measured.** No server listened on 5432. The Homebrew `postgresql@16` cluster
  (started read-only for one probe, then stopped) holds `crm_qa` + 84 scratch DBs and **no `crm_db`**.
  `crm_db` lives in the docker volume `cheekycheeseit_crm_postgres_data` or the `postgresql@15`
  cluster; neither was started (time-box, and zeros from the wrong store would be false negatives).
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
FROM transactions WHERE type IN ('COMPANY_DEPOSIT','DIVIDEND_TO_ADMIN','DIVIDEND_TAX')
GROUP BY 1,2,3 ORDER BY 1,2,3;
-- Q-C funding_source = COMPANY_ACCOUNT by type / status / soft-deleted
SELECT type, status, (deleted_at IS NOT NULL) AS trashed, count(*), sum(amount)
FROM transactions WHERE funding_source = 'COMPANY_ACCOUNT' GROUP BY 1,2,3 ORDER BY 1,2,3;
-- Q-D company label rows not covered by Q-B/Q-C
SELECT type, count(*) FROM transactions
WHERE (sender_label = 'COMPANY' OR receiver_label = 'COMPANY')
  AND type NOT IN ('COMPANY_DEPOSIT','DIVIDEND_TO_ADMIN') AND funding_source IS DISTINCT FROM 'COMPANY_ACCOUNT'
GROUP BY 1 ORDER BY 1;
-- Q-E company IOUs by status / currency
SELECT status, currency, count(*), sum(amount) FROM pending_obligations
WHERE debtor_type = 'COMPANY' GROUP BY 1,2 ORDER BY 1,2;
-- Q-F consumed hashes by purpose (active vs released)
SELECT purpose, (released_at IS NULL) AS active, count(*) FROM consumed_tx_hashes GROUP BY 1,2;
-- Q-G payout requests whose recipient is the company wallet, by status
SELECT pr.status, count(*) FROM payout_requests pr, company_account ca
WHERE lower(pr.contract_address) = lower(ca.wallet_address) GROUP BY 1;
-- Q-H the single-ADMIN precondition
SELECT count(*) FILTER (WHERE archived_at IS NULL) AS active_admins,
       count(*) FILTER (WHERE archived_at IS NULL AND wallet_usdt_erc20 IS NOT NULL) AS with_usdt
FROM users WHERE role = 'ADMIN';
-- Q-I derived company balance (the money question): run
--   computeCompanyAccountBalanceFromLedger via a read-only node one-off, or the SQL
--   equivalent the stage-3 planner derives from company-account-balance.ts. Report the number per currency.
```

Column names (`deleted_at`, `archived_at`, `role`) must be confirmed against `schema/*.ts` by the
stage-3 planner before running — they are written from the Drizzle schema, not from the live catalog.
These exact queries also become the **fail-loud preconditions** of the stage-3 migration (§3.3).
