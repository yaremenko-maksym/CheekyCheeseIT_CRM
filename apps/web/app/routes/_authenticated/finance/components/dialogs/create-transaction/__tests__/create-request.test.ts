/**
 * `buildCreateRequest`: which endpoint each kind reaches and the EXACT body it sends. Every expected
 * body is a hand-written literal.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReceiptState } from '../../../ReceiptInput'

const api = vi.hoisted(() => ({
  declareUsdtProjectIncome: vi.fn(),
  createAdminIncome: vi.fn(),
  createSeniorIncome: vi.fn(),
  createDropIncome: vi.fn(),
  createExpense: vi.fn(),
  createSalary: vi.fn(),
  createManagerPayout: vi.fn(),
}))
vi.mock('../../../../api', () => ({ financeApi: api }))

import { buildCreateRequest } from '../create-request'
import { emptyCreateForm, type CreateForm, type DialogTxType } from '../shared'

const FILE_RECEIPT: ReceiptState = {
  mode: 'file',
  documentId: 'doc-1',
  externalUrl: '',
  fileName: '',
  previewUrl: null,
  mimeType: '',
}
const COMMON = { idempotencyKey: 'key-1', amount: 100, currency: 'EUR', notes: null, txDate: null }
const DOC = { receiptDocumentId: 'doc-1', receiptExternalUrl: null }

type Context = Parameters<typeof buildCreateRequest>[1]

async function send(type: DialogTxType, over: Partial<CreateForm> = {}, ctx?: Partial<Context>) {
  const request = buildCreateRequest(
    {
      ...emptyCreateForm(type, false),
      amount: '100',
      currency: 'EUR',
      projectId: 'proj-1',
      receiverId: 'rcv-1',
      category: 'Hosting',
      salaryMonth: '2025-03',
      txDate: '',
      receipt: FILE_RECEIPT,
      ...over,
    },
    { isSelectedProjectUsdt: false, isAdmin: true, userId: 'me-1', ...ctx },
  )
  await request('key-1')
  const called = Object.entries(api).filter(([, fn]) => fn.mock.calls.length > 0)
  expect(called).toHaveLength(1)
  const [route, fn] = called[0]!
  return { route, body: fn.mock.calls[0]![0] as Record<string, unknown> }
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue({ id: 'tx-1' })
})

describe('the route and the whole body of each kind (empty notes and date are null)', () => {
  it('income of a USDT project', async () => {
    const sent = await send('ADMIN_INCOME', { currency: 'USDT' }, { isSelectedProjectUsdt: true })
    expect(sent).toEqual({
      route: 'declareUsdtProjectIncome',
      body: { ...COMMON, ...DOC, currency: 'USDT', projectId: 'proj-1', receiverId: 'rcv-1' },
    })
  })

  it('a USDT project left in the form of another kind does not change its route', async () => {
    const { route } = await send('SENIOR_INCOME', {}, { isSelectedProjectUsdt: true })
    expect(route).toBe('createSeniorIncome')
  })

  it('a MANAGER who picked nobody is the receiver of a USDT income himself', async () => {
    const ctx = { isSelectedProjectUsdt: true, isAdmin: false, userId: 'mgr-1' }
    const { body } = await send('ADMIN_INCOME', { receiverId: '' }, ctx)
    expect(body).toMatchObject({ receiverId: 'mgr-1', currency: 'USDT' })
  })

  it('income of another project, with the receiver an ADMIN picked', async () => {
    expect(await send('ADMIN_INCOME')).toEqual({
      route: 'createAdminIncome',
      body: { ...COMMON, ...DOC, projectId: 'proj-1', receiverId: 'rcv-1' },
    })
  })

  it.each([
    ['nobody picked', ''],
    ['himself picked', 'mgr-1'],
  ])('a MANAGER income, %s: no receiverId key at all', async (_what, receiverId) => {
    const { body } = await send('ADMIN_INCOME', { receiverId }, { isAdmin: false, userId: 'mgr-1' })
    expect(body).not.toHaveProperty('receiverId')
  })

  it('a MANAGER income received by an ADMIN names the ADMIN', async () => {
    const ctx = { isAdmin: false, userId: 'mgr-1' }
    const { body } = await send('ADMIN_INCOME', { receiverId: 'adm-1' }, ctx)
    expect(body).toMatchObject({ receiverId: 'adm-1' })
  })

  it.each([
    ['SENIOR_INCOME', 'createSeniorIncome'],
    ['DROP_INCOME', 'createDropIncome'],
  ] as const)('%s', async (type, route) => {
    expect(await send(type)).toEqual({
      route,
      body: { ...COMMON, ...DOC, projectId: 'proj-1' },
    })
  })

  // The company account is gone: every expense is paid from an admin's own funds.
  const EXPENSE = { ...COMMON, ...DOC, category: 'Hosting', fundingSource: 'ADMIN_PERSONAL' }

  it('a company expense ignores a project, a manager and a kind left in the form', async () => {
    const sent = await send('EXPENSE', { expenseScope: 'GENERAL', expenseCategory: 'TAX' })
    expect(sent).toEqual({
      route: 'createExpense',
      body: { ...EXPENSE, expenseScope: 'GENERAL' },
    })
  })

  it('a project expense', async () => {
    const { body } = await send('EXPENSE', { expenseScope: 'PROJECT' })
    expect(body).toEqual({ ...EXPENSE, expenseScope: 'PROJECT', projectId: 'proj-1' })
  })

  it('an expense shared with a manager', async () => {
    const { body } = await send('EXPENSE', {
      expenseScope: 'MANAGER_SETTLEMENT',
      expenseCategory: 'TRANSFER_FEE',
    })
    expect(body).toEqual({
      ...EXPENSE,
      expenseScope: 'MANAGER_SETTLEMENT',
      managerId: 'rcv-1',
      expenseCategory: 'TRANSFER_FEE',
    })
  })

  it('only a payer other than himself is sent', async () => {
    const payer = async (payerId: string) => {
      api.createExpense.mockClear()
      return (await send('EXPENSE', { payerId })).body
    }
    expect(await payer('adm-1')).toMatchObject({ payerAdminId: 'adm-1' })
    expect(await payer('me-1')).not.toHaveProperty('payerAdminId')
    expect(await payer('')).not.toHaveProperty('payerAdminId')
  })

  it('a salary carries no receipt and no funding source', async () => {
    expect(await send('SALARY')).toEqual({
      route: 'createSalary',
      body: { ...COMMON, receiverId: 'rcv-1', salaryMonth: '2025-03' },
    })
  })

  it('a payout to a manager carries its receipt and its key', async () => {
    expect(await send('MANAGER_PAYOUT')).toEqual({
      route: 'createManagerPayout',
      body: { ...COMMON, ...DOC, receiverId: 'rcv-1' },
    })
  })

  it('an unknown kind is refused', async () => {
    const form = emptyCreateForm('NOPE' as DialogTxType, false)
    const ctx = { isSelectedProjectUsdt: false, isAdmin: true, userId: 'me-1' }
    const request = buildCreateRequest(form, ctx)
    await expect(request('key-1')).rejects.toThrow('Unknown type')
  })
})

it('notes and date go as filled in', async () => {
  const { body } = await send('SENIOR_INCOME', { notes: 'paid in cash', txDate: '2025-03-04' })
  expect(body).toMatchObject({ notes: 'paid in cash', txDate: '2025-03-04' })
})

describe('the receipt is a document or a link, never both', () => {
  it.each<[string, Partial<ReceiptState>, object]>([
    [
      'a link, with a stale document',
      { mode: 'url', documentId: 'stale', externalUrl: 'https://x.test/r' },
      { receiptDocumentId: null, receiptExternalUrl: 'https://x.test/r' },
    ],
    [
      'an empty link',
      { mode: 'url', documentId: null },
      { receiptDocumentId: null, receiptExternalUrl: null },
    ],
    ['a document, with a stale link', { externalUrl: 'https://stale.test/r' }, DOC],
  ])('%s', async (_what, over, expected) => {
    const { body } = await send('SENIOR_INCOME', { receipt: { ...FILE_RECEIPT, ...over } })
    expect(body).toMatchObject(expected)
  })
})

it('the body is frozen at the submit: a later change of the form is not sent, the key is', async () => {
  const form: CreateForm = { ...emptyCreateForm('SALARY', false), amount: '100' }
  const ctx = { isSelectedProjectUsdt: false, isAdmin: true, userId: 'me-1' }
  const request = buildCreateRequest(form, ctx)
  form.amount = '999'
  await request('a')
  await request('b')
  const [first, second] = api.createSalary.mock.calls.map(([body]) => body as object)
  expect(first).toMatchObject({ amount: 100, idempotencyKey: 'a' })
  expect(second).toEqual({ ...first, idempotencyKey: 'b' })
})

describe('the reason of an old day', () => {
  it.each<[DialogTxType, Partial<CreateForm>, Partial<Context>]>([
    ['ADMIN_INCOME', { currency: 'USDT' }, { isSelectedProjectUsdt: true }],
    ['ADMIN_INCOME', {}, {}],
    ['EXPENSE', {}, {}],
    ['SALARY', {}, {}],
    ['MANAGER_PAYOUT', {}, {}],
  ])('%s %o sends it with the day', async (type, over, ctx) => {
    const day = { txDate: '2025-01-02', backdateReason: 'late invoice' }
    const { body } = await send(type, { ...over, ...day }, ctx)
    expect(body).toMatchObject(day)
  })

  it('a day that needs none sends no such key', async () => {
    const { body } = await send('SALARY', { txDate: '2025-01-02' })
    expect(body).not.toHaveProperty('backdateReason')
  })
})
