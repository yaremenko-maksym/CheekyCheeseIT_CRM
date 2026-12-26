import type { Page } from '@playwright/test'
import { type MockUser } from './mock-data'
import { API_RE, jsonOk, jsonValid } from './route-helpers'
import { adminSummarySchema } from '../../../../packages/shared/src/schemas/admin'
import { cashPartiesResponseSchema } from '../../../../packages/shared/src/schemas/finance/cash-parties'
import { cascadeEditPreviewResponseSchema } from '../../../../packages/shared/src/schemas/edit-cascade/schemas'
import { salaryPartsResponseSchema } from '../../../../packages/shared/src/schemas/finance/income'
import { salaryRecipientsResponseSchema } from '../../../../packages/shared/src/schemas/finance/salary-recipients'
import {
  payoutRequestSchema,
  transactionSchema,
} from '../../../../packages/shared/src/schemas/finance/transaction'
import {
  financeSummarySchema,
  seniorSummarySchema,
} from '../../../../packages/shared/src/schemas/finance/reports'
import { MAKSYM_ID } from './api-helpers/common'

// A TransactionDto as loadTransactionForViewer sends it. shortcut: a fixed UUID, not the URL id,
// because several specs use non-UUID ids like 'tx-1' that the real API would refuse with 400.
export const MOCK_TRANSACTION = {
  id: 'e2000000-0000-4000-8000-000000000001',
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '100.00',
  currency: 'USDT',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverId: null,
  receiverLabel: null,
  receiverName: null,
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  seniorSharePercent: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  salaryMonth: null,
  txDate: null,
  createdBy: null,
  txFromAddress: null,
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-05-01T10:00:00.000Z',
}

// A PayoutRequestDto as payout-request-read.service findPayoutRequest sends it.
export const MOCK_PAYOUT_REQUEST = {
  id: 'e2000000-0000-4000-8000-000000000002',
  seniorId: MAKSYM_ID,
  seniorName: 'Maksym Yaremenko',
  incomeAmount: '100.00',
  payableAmount: '60.00',
  contractAddress: '0x0000000000000000000000000000000000000000',
  txHash: null,
  txFromAddress: null,
  status: 'PENDING',
  transactions: [],
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-05-01T10:00:00.000Z',
}

export async function mockFinanceRoutes(page: Page, _user: MockUser) {
  // Finance — real API paths (no /finance/ prefix for transactions/payout-requests)
  // Every transaction write answers `findOne` (loadTransactionForViewer → mapTx), a TransactionDto.
  await page.route(new RegExp(`${API_RE}/transactions/senior-income/([^/?]+)$`), (r) =>
    jsonValid(r, transactionSchema, MOCK_TRANSACTION),
  )
  await page.route(new RegExp(`${API_RE}/transactions/([^/?]+)/(validate|pay|admin-edit)$`), (r) =>
    jsonValid(r, transactionSchema, { ...MOCK_TRANSACTION, status: 'VALIDATED' }),
  )
  await page.route(new RegExp(`${API_RE}/transactions/([^/?]+)$`), (r) => {
    // transaction-trash.service adminDeleteTransaction answers `{ deleted: true }`; no schema.
    if (r.request().method() === 'DELETE') return jsonOk(r, { deleted: true })
    // POST /transactions/<kind> (admin-income, senior-income, expense, salary, …): 201 + the DTO.
    if (r.request().method() === 'POST')
      return jsonValid(r, transactionSchema, MOCK_TRANSACTION, 201)
    return jsonValid(r, transactionSchema, MOCK_TRANSACTION)
  })
  // The edit form asks this while an amount is typed. Unanswered, it meets the real API, whose 401
  // ends the mocked session.
  await page.route(new RegExp(`${API_RE}/transactions/([^/?]+)/edit-preview(\\?.*)?$`), (r) => {
    const amount = Number(new URL(r.request().url()).searchParams.get('amount'))
    return jsonValid(r, cascadeEditPreviewResponseSchema, {
      editable: true,
      blockedReason: null,
      plan: {
        sourceId: MOCK_TRANSACTION.id,
        sourceAmountChanged: true,
        oldSourceAmount: Number(MOCK_TRANSACTION.amount),
        newSourceAmount: amount,
        sourceCurrency: MOCK_TRANSACTION.currency,
        derivatives: [],
        sourceWarnings: [],
        sourcePaymentFact: null,
      },
      version: 'v1',
    })
  })
  // No bare POST /transactions exists in the API, so only the list is mocked.
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), []),
  )
  // Every payout-request write answers `findPayoutRequest`, a PayoutRequestDto.
  await page.route(new RegExp(`${API_RE}/payout-requests/([^/?]+)/pay$`), (r) =>
    jsonValid(r, payoutRequestSchema, { ...MOCK_PAYOUT_REQUEST, status: 'PAID' }),
  )
  // Phase 8 v2 (PR #253, AC3) — manual-confirm endpoint (ADMIN only), a @Post: 201.
  // Must be registered BEFORE the generic /payout-requests/:id$ route (LIFO: last-registered wins).
  await page.route(new RegExp(`${API_RE}/payout-requests/([^/?]+)/manual-confirm$`), (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    return jsonValid(r, payoutRequestSchema, { ...MOCK_PAYOUT_REQUEST, status: 'PAID' }, 201)
  })
  await page.route(new RegExp(`${API_RE}/payout-requests(\\?.*)?$`), (r) =>
    r.request().method() === 'POST'
      ? jsonValid(r, payoutRequestSchema, MOCK_PAYOUT_REQUEST, 201)
      : jsonValid(r, payoutRequestSchema.array(), []),
  )

  // Finance — summary, transactions, expenses, payouts, junior-payments, invoices, exchange rates
  // The ADMIN shape of summary.service getSummary (numbers, not strings); the API refuses the
  // other roles except MANAGER, which gets its own shape.
  await page.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
    jsonValid(r, financeSummarySchema, {
      totalIncome: 50000,
      totalExpenses: 12000,
      totalSalaries: 0,
      netBalance: 38000,
      stale: false,
      adminBalances: [],
      dropBalances: [],
      monthly: [],
    }),
  )
  // ADMIN dashboard «центр действий» — KPI snapshot + active-transactions feed
  // (GET /api/admin/summary, RBAC ADMIN-only). Без этого мока AdminDashboard's
  // `useAdminSummary` (retry: 2) бьёт по реальному backend'у → 401/hang →
  // дашборд застревает в loading/error и KPI-токены не рендерятся. Shape =
  // `adminSummarySchema`; default non-zero values так дашборд в loaded-состоянии.
  // Тесты, которым нужны иные данные, регистрируют свой handler ПОСЛЕ mockAuthAs.
  await page.route(new RegExp(`${API_RE}/admin/summary(\\?.*)?$`), (r) =>
    jsonValid(r, adminSummarySchema, {
      kpis: {
        activeProjects: 8,
        employees: 21,
        projectsUnpaidThisMonth: 3,
        activeInterviews: 2,
      },
      activeTransactions: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          type: 'SENIOR_INCOME',
          status: 'PENDING',
          senderId: null,
          senderName: null,
          senderLabel: 'Acme Corp',
          receiverId: '33333333-3333-4333-8333-3333333330aa',
          receiverName: 'Mock Senior',
          receiverLabel: 'Mock Senior',
          projectId: '33333333-3333-4333-8333-3333333330bb',
          projectName: 'Mock Project A',
          amount: '4500.000000',
          currency: 'USDT',
          txDate: '2026-05-05T10:00:00.000Z',
          payoutRequestId: null,
          canPay: false,
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          senderId: '44444444-4444-4444-8444-4444444440aa',
          senderName: 'Mock Senior',
          senderLabel: 'Mock Senior',
          receiverId: null,
          receiverName: null,
          receiverLabel: 'CheekyCheeseIT',
          projectId: '44444444-4444-4444-8444-4444444440bb',
          projectName: 'Mock Project B',
          amount: '600.000000',
          currency: 'USDT',
          txDate: '2026-05-01T10:00:00.000Z',
          payoutRequestId: null,
          canPay: true,
        },
      ],
    }),
  )
  // SENIOR dashboard (#234) — senior хаб KPI snapshot. STRICTLY self-scoped on
  // the backend (RBAC SENIOR+ADMIN → 200, everyone else → 403). Без этого мока
  // SeniorDashboard's `useSeniorSummary` (GET /api/finance/senior-summary,
  // retry: 2) бьёт по реальному backend'у → 401/hang → `networkidle` никогда не
  // достигается → таймаут навигационных тестов SENIOR (identical failure mode к
  // drop/me/summary комментарию ниже). Shape = `seniorSummarySchema`; default
  // non-zero значения, чтобы дашборд рендерил loaded-состояние. Тесты, которым
  // нужны иные цифры, регистрируют свой handler ПОСЛЕ mockAuthAs (LIFO).
  await page.route(new RegExp(`${API_RE}/finance/senior-summary(\\?.*)?$`), (r) =>
    jsonValid(r, seniorSummarySchema, {
      activeProjects: {
        count: 2,
        items: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Mock Project A',
            companyName: 'Acme Corp',
            sharePercent: 26,
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            name: 'Mock Project B',
            companyName: 'Globex',
            sharePercent: 30,
          },
        ],
      },
      seniorShareIncome: { total: 8400, thisMonth: 1200, currency: 'USD' },
      pendingPayouts: { count: 1, amount: 600 },
      // task-salary-month-gap-and-status (E-6, security-review MED-3):
      // `mySalaryStatus` stays the pre-E-6 shape (deprecated, kept for old-
      // client compat); `mySalaryState` is the new 4-state discriminated
      // union. The hook .parse()s this response, so BOTH must be present or
      // the SENIOR dashboard renders its error state.
      mySalaryStatus: { amount: 1200, currency: 'USD', status: 'PENDING' },
      mySalaryState: { state: 'EXISTS', amount: 1200, currency: 'USD', status: 'PENDING' },
      // task-senior-stats-block — «Статистика заработка» (required in DTO). The
      // hook .parse()s the response, so this MUST carry the new shape or the
      // SENIOR dashboard renders the error state. Values keep the dashboard in a
      // loaded state (non-empty sparkline + a partial X/N arrival progress).
      earningsStats: {
        lastMonthIncome: 4200,
        monthlyHistory: [
          { month: '2025-11', amount: 2200 },
          { month: '2025-12', amount: 3100 },
          { month: '2026-01', amount: 2800 },
          { month: '2026-02', amount: 3600 },
          { month: '2026-03', amount: 4100 },
          { month: '2026-04', amount: 3900 },
          { month: '2026-05', amount: 4200 },
          { month: '2026-06', amount: 1200 },
        ],
        companyIncomeProgress: { received: 1, total: 2 },
      },
    }),
  )
  // SR-795-M-1: the create-transaction dialog's existing-salary-parts panel
  // fetches this as soon as a SALARY receiver and month are set. Unstubbed it
  // was the ONE unmocked call in a fully-mocked dialog, so it reached the real
  // backend without a session, returned 401, and the axios interceptor
  // navigated the page to /login mid-test — `E2E (finance)` failed on an
  // `amount-currency-amount-input` fill whose dialog had been replaced by the
  // login screen. Identical failure mode to the senior-summary comment above.
  // Empty list = the common case (a month with no parts), and the panel renders
  // nothing, so no existing spec's layout moves.
  await page.route(new RegExp(`${API_RE}/finance/salary-parts(\\?.*)?$`), (r) =>
    jsonValid(r, salaryPartsResponseSchema, {
      receiverId: '00000000-0000-4000-8000-000000000000',
      month: '2026-01',
      parts: [],
    }),
  )
  // nbu-currency.service getRates answers an API-local ExchangeRateResult; no @crm/shared schema.
  await page.route(new RegExp(`${API_RE}/finance/exchange-rate(\\?.*)?$`), (r) =>
    jsonOk(r, { usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '2026-05-10' }),
  )
  // Manager finance parity: ConfirmPayoutDialog (every role) and the MANAGER party pickers read
  // the active ADMINs from `/finance/cash-parties` (id + displayName). Default: the sole seed ADMIN
  // (company account removal S2: one active ADMIN, as on prod after #1640).
  await page.route(new RegExp(`${API_RE}/finance/cash-parties$`), (r) =>
    jsonValid(r, cashPartiesResponseSchema, [{ id: MAKSYM_ID, displayName: 'Maksym Yaremenko' }]),
  )
  // Owner 2026-12-20: whom a MANAGER may pay a salary (id + displayName + role). Default: nobody.
  await page.route(new RegExp(`${API_RE}/finance/salary-recipients$`), (r) =>
    jsonValid(r, salaryRecipientsResponseSchema, []),
  )
}
