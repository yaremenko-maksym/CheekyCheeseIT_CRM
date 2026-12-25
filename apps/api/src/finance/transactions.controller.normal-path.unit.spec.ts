/**
 * Backlog 94: the normal path of the money routes that no unit test ran. For each route: a valid
 * request reaches the right service method once, with the parsed body and the caller, and the
 * service's answer is what the route returns. An unknown key, dropped on the way, shows that a body
 * was parsed. The three month routes hand on the month alone, so an invalid month shows it there.
 * RBAC is covered by the roles matrix and the integration specs.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { NbuCurrencyService } from './nbu-currency.service'
import {
  FinanceSummaryController,
  ProjectFinanceSettingsController,
  TransactionsController,
} from './transactions.controller'
import type { TransactionsService } from './transactions.service'

const CALLER = { id: 'caller-1', role: 'ADMIN' } as SessionUser
const ANSWER = { id: 'answer-1' }
const TX = 'tx-1'
const KEY = 'a0000000-0000-4000-8000-000000000001'
const PROJECT = 'a0000000-0000-4000-8000-000000000002'
const PERSON = 'a0000000-0000-4000-8000-000000000003'
const HASH = `0x${'ab12'.repeat(16)}`
const LINK = `https://etherscan.io/tx/${HASH}`

const cash = {
  idempotencyKey: KEY,
  amount: 125.5,
  currency: 'USDT',
  receiptExternalUrl: LINK,
  txDate: '2026-12-20',
}
const income = { ...cash, projectId: PROJECT }
const sent = <T extends object>(body: T) => ({ ...body, unknownKey: 'dropped' })

const controllers = (svc: TransactionsService) => ({
  tx: new TransactionsController(svc),
  finance: new FinanceSummaryController(svc, {} as NbuCurrencyService),
  settings: new ProjectFinanceSettingsController(svc),
})

interface Route {
  method: keyof TransactionsService
  call: (c: ReturnType<typeof controllers>) => unknown
  args: unknown[]
}

const expense = { ...cash, category: 'Hosting' }
const salary = {
  idempotencyKey: KEY,
  receiverId: PERSON,
  amount: 900,
  salaryMonth: '2026-12',
}
const transfer = { ...cash, receiverId: PERSON }
const usdtIncome = { ...income, receiverId: PERSON }
const correction = { amount: 130, currency: 'USD' }
const settings = { seniorSharePercentOverride: 35, juniorSalaryOverride: null }

const ROUTES: Record<string, Route> = {
  'POST admin-income': {
    method: 'createAdminIncome',
    call: (c) => c.tx.createAdminIncome(sent(income), CALLER),
    args: [income, CALLER],
  },
  'POST senior-income': {
    method: 'createSeniorIncome',
    call: (c) => c.tx.createSeniorIncome(sent(income), CALLER),
    args: [income, CALLER],
  },
  'POST drop-income': {
    method: 'createDropIncome',
    call: (c) => c.tx.createDropIncome(sent(income), CALLER),
    args: [income, CALLER],
  },
  'PATCH senior-income/:id': {
    method: 'updateSeniorIncome',
    call: (c) => c.tx.updateSeniorIncome(TX, sent(correction), CALLER),
    args: [TX, correction, CALLER],
  },
  'POST expense': {
    method: 'createExpense',
    call: (c) => c.tx.createExpense(sent(expense), CALLER),
    args: [expense, CALLER],
  },
  'POST salary (the currency defaults to USD)': {
    method: 'createSalary',
    call: (c) => c.tx.createSalary(sent(salary), CALLER),
    args: [{ ...salary, currency: 'USD' }, CALLER],
  },
  'POST admin-transfer': {
    method: 'createAdminTransfer',
    call: (c) => c.tx.createAdminTransfer(sent(transfer), CALLER),
    args: [transfer, CALLER],
  },
  'POST usdt-income': {
    method: 'declareUsdtProjectIncome',
    call: (c) => c.finance.declareUsdtProjectIncome(sent(usdtIncome), CALLER),
    args: [usdtIncome, CALLER],
  },
  'POST onchain-hash/release': {
    method: 'releaseOnChainHash',
    call: (c) => c.tx.releaseOnChainHash({ txHash: HASH, reason: '  claimed by mistake ' }, CALLER),
    args: [HASH, 'claimed by mistake', CALLER],
  },
  'GET onchain-hash': {
    method: 'inspectOnChainHash',
    call: (c) => c.tx.inspectOnChainHash(LINK, CALLER),
    args: [LINK, CALLER],
  },
  'DELETE :id': {
    method: 'adminDeleteTransaction',
    call: (c) => c.tx.adminDelete(TX, { reason: '  booked twice ' }, CALLER),
    args: [TX, 'booked twice', CALLER],
  },
  'PATCH :id/restore': {
    method: 'restoreTransaction',
    call: (c) => c.tx.restore(TX, { reason: ' deleted by mistake ' }, CALLER),
    args: [TX, 'deleted by mistake', CALLER],
  },
  'GET income-compliance': {
    method: 'getIncomeComplianceOverview',
    call: (c) => c.finance.getIncomeCompliance(CALLER, sent({ month: '2026-11' })),
    args: [CALLER, '2026-11'],
  },
  'GET salary-month-gap': {
    method: 'getSalaryMonthGapReport',
    call: (c) => c.finance.getSalaryMonthGap(CALLER, sent({ month: '2026-11' })),
    args: [CALLER, '2026-11'],
  },
  'POST salary-month-backfill': {
    method: 'backfillSalaryMonth',
    call: (c) => c.finance.backfillSalaryMonth(CALLER, sent({ month: '2026-11' })),
    args: [CALLER, '2026-11'],
  },
  'PATCH projects/:projectId/finance-settings': {
    method: 'upsertProjectFinanceSettings',
    call: (c) => c.settings.upsert(PROJECT, sent(settings), CALLER),
    args: [PROJECT, settings, CALLER],
  },
}

describe('finance controllers, normal path', () => {
  it.each(Object.entries(ROUTES))('%s', async (_name, { method, call, args }) => {
    const spy = vi.fn(async () => ANSWER)
    const result = call(controllers({ [method]: spy } as unknown as TransactionsService))
    await expect(result).resolves.toBe(ANSWER)
    expect(spy.mock.calls).toEqual([args])
  })

  const badMonth = { month: '2026-13' }
  const MONTH_ROUTES: Record<string, Pick<Route, 'method' | 'call'>> = {
    'GET income-compliance': {
      method: 'getIncomeComplianceOverview',
      call: (c) => c.finance.getIncomeCompliance(CALLER, badMonth),
    },
    'GET salary-month-gap': {
      method: 'getSalaryMonthGapReport',
      call: (c) => c.finance.getSalaryMonthGap(CALLER, badMonth),
    },
    'POST salary-month-backfill': {
      method: 'backfillSalaryMonth',
      call: (c) => c.finance.backfillSalaryMonth(CALLER, badMonth),
    },
  }
  it.each(Object.entries(MONTH_ROUTES))(
    '%s refuses a month that does not exist',
    async (_name, { method, call }) => {
      const spy = vi.fn(async () => ANSWER)
      const run = async () => call(controllers({ [method]: spy } as unknown as TransactionsService))
      await expect(run()).rejects.toMatchObject({ issues: [{ path: ['month'] }] })
      expect(spy).not.toHaveBeenCalled()
    },
  )
})

describe('TransactionsService.createExpense, normal path', () => {
  it('books the expense, then answers with the booked row as its caller sees it', async () => {
    const svc = makeTransactionsService({ db: { db: {} } as never })
    const create = vi.spyOn(svc['entry'], 'createExpense').mockResolvedValue({ id: TX })
    const read = vi.spyOn(svc, 'findOne').mockResolvedValue(ANSWER as never)
    const data = { ...expense, currency: 'USDT' as const }
    await expect(svc.createExpense(data, CALLER)).resolves.toBe(ANSWER)
    expect(create.mock.calls).toEqual([[data, CALLER]])
    expect(read.mock.calls).toEqual([[TX, CALLER]])
  })
})
