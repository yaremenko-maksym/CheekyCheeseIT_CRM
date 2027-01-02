/**
 * `useCreateTransactionMutation` (extracted verbatim from `CreateTransactionDialog`):
 * which endpoint each transaction type reaches, the EXACT payload it sends, and the
 * post-success side effects (cache invalidation, toast, close + reset).
 *
 * Strategy: real `useMutation` (so the production `mutationFn`/`onSuccess` genuinely
 * run), only the API boundary + toast are mocked. Every expected payload below is a
 * hand-written literal, never computed from the hook's own inputs.
 */
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import type { ReceiptState } from '../../ReceiptInput'

const toastSuccess = vi.fn()
vi.mock('sonner', () => ({ toast: { success: (m: string) => toastSuccess(m), error: vi.fn() } }))

const declareUsdtProjectIncome = vi.fn().mockResolvedValue({})
const createAdminIncome = vi.fn().mockResolvedValue({})
const createSeniorIncome = vi.fn().mockResolvedValue({})
const createDropIncome = vi.fn().mockResolvedValue({})
const createExpense = vi.fn().mockResolvedValue({})
const createSalary = vi.fn().mockResolvedValue({})
const createManagerPayout = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    declareUsdtProjectIncome: (...a: unknown[]) => declareUsdtProjectIncome(...a),
    createAdminIncome: (...a: unknown[]) => createAdminIncome(...a),
    createSeniorIncome: (...a: unknown[]) => createSeniorIncome(...a),
    createDropIncome: (...a: unknown[]) => createDropIncome(...a),
    createExpense: (...a: unknown[]) => createExpense(...a),
    createSalary: (...a: unknown[]) => createSalary(...a),
    createManagerPayout: (...a: unknown[]) => createManagerPayout(...a),
  },
}))

import { useCreateTransactionMutation } from '../create-transaction/useCreateTransactionMutation'
import type { DialogTxType } from '../create-transaction/shared'

const FILE_RECEIPT: ReceiptState = {
  mode: 'file',
  documentId: 'doc-1',
  externalUrl: '',
  fileName: '',
  previewUrl: null,
  mimeType: '',
}

type Args = Parameters<typeof useCreateTransactionMutation>[0]

let invalidate: ReturnType<typeof vi.fn>
let onClose: ReturnType<typeof vi.fn>
let resetForm: ReturnType<typeof vi.fn>

const createKeys = (unanswered = 0): Args['createKeys'] => ({
  current: {
    EXPENSE: { key: 'k-EXPENSE', unanswered },
    ADMIN_INCOME: { key: 'k-ADMIN_INCOME', unanswered },
    MANAGER_PAYOUT: { key: 'k-MANAGER_PAYOUT', unanswered },
  },
})

function baseArgs(over: Partial<Args> = {}): Args {
  return {
    qc: { invalidateQueries: invalidate } as unknown as QueryClient,
    type: 'SENIOR_INCOME',
    amount: '100',
    receipt: FILE_RECEIPT,
    isSelectedProjectUsdt: false,
    projectId: 'proj-1',
    receiverId: 'rcv-1',
    createKeys: createKeys(),
    notes: '',
    txDate: '',
    backdateReason: '',
    isUsdtLocked: false,
    currency: 'EUR',
    isAdmin: true,
    userId: 'me-1',
    seniorIncomeIdempotencyKey: 'k-senior',
    dropIncomeIdempotencyKey: 'k-drop',
    category: 'Hosting',
    salaryMonth: '2025-03',
    salaryIdempotencyKey: 'k-salary',
    expenseScope: 'GENERAL',
    expenseCategory: 'OTHER',
    onClose: onClose as unknown as () => void,
    resetForm: resetForm as unknown as () => void,
    ...over,
  }
}

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: 1 } } })
  return (
    <I18nTestProvider>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nTestProvider>
  )
}

async function submit(over: Partial<Args>) {
  const { result } = renderHook(() => useCreateTransactionMutation(baseArgs(over)), { wrapper })
  await act(async () => {
    await result.current.mutateAsync()
  })
}

beforeEach(async () => {
  await loadCatalog('uk')
  invalidate = vi.fn()
  onClose = vi.fn()
  resetForm = vi.fn()
  toastSuccess.mockClear()
  for (const m of [
    declareUsdtProjectIncome,
    createAdminIncome,
    createSeniorIncome,
    createDropIncome,
    createExpense,
    createSalary,
    createManagerPayout,
  ])
    m.mockClear()
})

describe('payload per transaction type (empty notes/date -> null)', () => {
  it('ADMIN_INCOME on a USDT project -> declareUsdtProjectIncome, and ONLY that', async () => {
    await submit({ type: 'ADMIN_INCOME', isSelectedProjectUsdt: true })
    expect(declareUsdtProjectIncome).toHaveBeenCalledWith({
      projectId: 'proj-1',
      amount: 100,
      currency: 'USDT',
      receiverId: 'rcv-1',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      idempotencyKey: 'k-ADMIN_INCOME',
      notes: null,
      txDate: null,
    })
    expect(createAdminIncome).not.toHaveBeenCalled()
  })

  it.each([
    [{ type: 'ADMIN_INCOME', isSelectedProjectUsdt: true }, declareUsdtProjectIncome],
    [{ type: 'ADMIN_INCOME' }, createAdminIncome],
    [{ type: 'EXPENSE' }, createExpense],
    [{ type: 'SALARY' }, createSalary],
    [{ type: 'MANAGER_PAYOUT' }, createManagerPayout],
  ] as const)('%o sends the reason of an old day with the day', async (over, create) => {
    await submit({ ...over, txDate: '2025-01-02', backdateReason: 'late invoice' })
    expect(create.mock.calls[0]![0]).toMatchObject({
      txDate: '2025-01-02',
      backdateReason: 'late invoice',
    })
  })

  // G5: a MANAGER has no receiver picker; the API pins the receiver to him and
  // `createUsdtIncomeSchema` refuses an empty one, so the hook sends his own id.
  it('ADMIN_INCOME on a USDT project by a non-ADMIN sends his own id as the receiver', async () => {
    await submit({
      type: 'ADMIN_INCOME',
      isSelectedProjectUsdt: true,
      isAdmin: false,
      receiverId: '',
      userId: 'mgr-1',
    })
    expect(declareUsdtProjectIncome).toHaveBeenCalledWith(
      expect.objectContaining({ receiverId: 'mgr-1' }),
    )
  })

  it('ADMIN_INCOME (ADMIN, non-USDT project) -> createAdminIncome with the picked receiver', async () => {
    await submit({ type: 'ADMIN_INCOME' })
    expect(createAdminIncome).toHaveBeenCalledWith({
      idempotencyKey: 'k-ADMIN_INCOME',
      projectId: 'proj-1',
      amount: 100,
      currency: 'EUR',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      notes: null,
      txDate: null,
      receiverId: 'rcv-1',
    })
    expect(declareUsdtProjectIncome).not.toHaveBeenCalled()
  })

  it('ADMIN_INCOME with a locked USDT currency sends USDT', async () => {
    await submit({ type: 'ADMIN_INCOME', isUsdtLocked: true })
    expect(createAdminIncome.mock.calls[0]![0]).toMatchObject({ currency: 'USDT' })
  })

  it('ADMIN_INCOME (non-admin, no receiver) sends NO receiverId key at all', async () => {
    await submit({ type: 'ADMIN_INCOME', isAdmin: false, receiverId: '' })
    const payload = createAdminIncome.mock.calls[0]![0] as Record<string, unknown>
    expect('receiverId' in payload).toBe(false)
  })

  // Manager finance parity (D-INCOME): a MANAGER sends a receiver only when it is not himself.
  it('ADMIN_INCOME (MANAGER, ADMIN receiver chosen) sends that receiverId', async () => {
    await submit({ type: 'ADMIN_INCOME', isAdmin: false, receiverId: 'adm-1', userId: 'mgr-1' })
    expect(createAdminIncome.mock.calls[0]![0]).toMatchObject({ receiverId: 'adm-1' })
  })

  it('ADMIN_INCOME (MANAGER, himself chosen) sends NO receiverId key', async () => {
    await submit({ type: 'ADMIN_INCOME', isAdmin: false, receiverId: 'mgr-1', userId: 'mgr-1' })
    const payload = createAdminIncome.mock.calls[0]![0] as Record<string, unknown>
    expect('receiverId' in payload).toBe(false)
  })

  // Manager finance parity (D-EXP): `payerAdminId` rides only when set.
  it('EXPENSE with a payerAdminId sends it; without one sends no key', async () => {
    await submit({ type: 'EXPENSE', payerAdminId: 'adm-1' })
    expect(createExpense.mock.calls[0]![0]).toMatchObject({ payerAdminId: 'adm-1' })
    createExpense.mockClear()
    await submit({ type: 'EXPENSE' })
    expect('payerAdminId' in (createExpense.mock.calls[0]![0] as Record<string, unknown>)).toBe(
      false,
    )
  })

  it('SENIOR_INCOME -> createSeniorIncome with its own idempotency key', async () => {
    await submit({ type: 'SENIOR_INCOME' })
    expect(createSeniorIncome).toHaveBeenCalledWith({
      projectId: 'proj-1',
      amount: 100,
      currency: 'EUR',
      idempotencyKey: 'k-senior',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      notes: null,
      txDate: null,
    })
  })

  it('DROP_INCOME -> createDropIncome with its own idempotency key', async () => {
    await submit({ type: 'DROP_INCOME' })
    expect(createDropIncome).toHaveBeenCalledWith({
      projectId: 'proj-1',
      amount: 100,
      currency: 'EUR',
      idempotencyKey: 'k-drop',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      notes: null,
      txDate: null,
    })
  })

  // The company account is gone: every expense is paid from an admin's own funds.
  it.each(['mutate', 'mutateAsync'] as const)(
    'two fast presses (%s) create one record, and the first answer frees the form',
    async (send) => {
      const { result } = renderHook(
        () => useCreateTransactionMutation(baseArgs({ type: 'EXPENSE' })),
        { wrapper },
      )
      await act(async () => {
        void result.current[send]()
        void result.current[send]()
      })
      expect(createExpense).toHaveBeenCalledTimes(1)
      await act(async () => {
        void result.current[send]()
      })
      expect(createExpense).toHaveBeenCalledTimes(2)
    },
  )

  it('EXPENSE -> createExpense, always funded ADMIN_PERSONAL', async () => {
    await submit({ type: 'EXPENSE' })
    expect(createExpense).toHaveBeenCalledWith({
      idempotencyKey: 'k-EXPENSE',
      amount: 100,
      currency: 'EUR',
      category: 'Hosting',
      notes: null,
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      txDate: null,
      fundingSource: 'ADMIN_PERSONAL',
      expenseScope: 'GENERAL',
    })
  })

  it('EXPENSE sends the category without outer spaces', async () => {
    await submit({ type: 'EXPENSE', category: ' Ads ' })
    expect(createExpense.mock.calls[0]![0]).toMatchObject({ category: 'Ads' })
  })

  // Owner 2026-12-12: who carries the expense. Exactly the fields `refineExpenseScope`
  // accepts per scope — a stray projectId / managerId is a 400 from the API.
  describe('EXPENSE scope fields', () => {
    const scopeKeys = () =>
      Object.keys(createExpense.mock.calls[0]![0] as object)
        .filter((k) => ['expenseScope', 'projectId', 'managerId', 'expenseCategory'].includes(k))
        .sort()

    it('GENERAL sends the scope only, even with a stale project / receiver in state', async () => {
      await submit({ type: 'EXPENSE', expenseScope: 'GENERAL' })
      expect(createExpense.mock.calls[0]![0]).toMatchObject({ expenseScope: 'GENERAL' })
      expect(scopeKeys()).toEqual(['expenseScope'])
    })

    it('PROJECT sends the scope and the project', async () => {
      await submit({ type: 'EXPENSE', expenseScope: 'PROJECT', projectId: 'proj-9' })
      expect(createExpense.mock.calls[0]![0]).toMatchObject({
        expenseScope: 'PROJECT',
        projectId: 'proj-9',
      })
      expect(scopeKeys()).toEqual(['expenseScope', 'projectId'])
    })

    it('MANAGER_SETTLEMENT sends the scope, the manager and the expense kind', async () => {
      await submit({
        type: 'EXPENSE',
        expenseScope: 'MANAGER_SETTLEMENT',
        receiverId: 'mgr-7',
        expenseCategory: 'TRANSFER_FEE',
      })
      expect(createExpense.mock.calls[0]![0]).toMatchObject({
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: 'mgr-7',
        expenseCategory: 'TRANSFER_FEE',
      })
      expect(scopeKeys()).toEqual(['expenseCategory', 'expenseScope', 'managerId'])
    })
  })

  it('EXPENSE on a USDT project sends the locked USDT currency, still ADMIN_PERSONAL', async () => {
    await submit({ type: 'EXPENSE', isUsdtLocked: true })
    expect(createExpense).toHaveBeenCalledWith({
      idempotencyKey: 'k-EXPENSE',
      amount: 100,
      currency: 'USDT',
      category: 'Hosting',
      notes: null,
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      txDate: null,
      fundingSource: 'ADMIN_PERSONAL',
      expenseScope: 'GENERAL',
    })
  })

  it('SALARY -> createSalary (a neutral reminder: no receipt, no funding source)', async () => {
    await submit({ type: 'SALARY' })
    expect(createSalary).toHaveBeenCalledWith({
      receiverId: 'rcv-1',
      amount: 100,
      currency: 'EUR',
      salaryMonth: '2025-03',
      idempotencyKey: 'k-salary',
      notes: null,
      txDate: null,
    })
  })

  it('MANAGER_PAYOUT -> createManagerPayout to the picked manager, and ONLY that', async () => {
    await submit({ type: 'MANAGER_PAYOUT' })
    expect(createManagerPayout).toHaveBeenCalledWith({
      receiverId: 'rcv-1',
      amount: 100,
      currency: 'EUR',
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
      notes: null,
      txDate: null,
      idempotencyKey: 'k-MANAGER_PAYOUT',
    })
    expect(createSalary).not.toHaveBeenCalled()
  })

  it('an unknown type rejects with "Unknown type"', async () => {
    const { result } = renderHook(
      () => useCreateTransactionMutation(baseArgs({ type: 'NOPE' as DialogTxType })),
      { wrapper },
    )
    await act(async () => {
      await expect(result.current.mutateAsync()).rejects.toThrow('Unknown type')
    })
  })
})

describe('notes and date are passed through when filled in', () => {
  const FILLED = { notes: 'paid in cash', txDate: '2025-03-04' }

  it.each([
    ['ADMIN_INCOME', () => createAdminIncome, { isSelectedProjectUsdt: false }],
    ['ADMIN_INCOME', () => declareUsdtProjectIncome, { isSelectedProjectUsdt: true }],
    ['SENIOR_INCOME', () => createSeniorIncome, {}],
    ['DROP_INCOME', () => createDropIncome, {}],
    ['EXPENSE', () => createExpense, {}],
    ['SALARY', () => createSalary, {}],
    ['MANAGER_PAYOUT', () => createManagerPayout, {}],
  ] as const)('%s', async (type, api, extra) => {
    await submit({ type, ...extra, ...FILLED })
    expect(api().mock.calls[0]![0]).toMatchObject({ notes: 'paid in cash', txDate: '2025-03-04' })
  })
})

describe('receipt XOR fields', () => {
  it('url mode sends the link and no document id', async () => {
    await submit({
      receipt: { ...FILE_RECEIPT, mode: 'url', documentId: null, externalUrl: 'https://x.test/r' },
    })
    expect(createSeniorIncome.mock.calls[0]![0]).toMatchObject({
      receiptDocumentId: null,
      receiptExternalUrl: 'https://x.test/r',
    })
  })

  it('url mode with an empty link sends null, not an empty string', async () => {
    await submit({ receipt: { ...FILE_RECEIPT, mode: 'url', documentId: null, externalUrl: '' } })
    expect(createSeniorIncome.mock.calls[0]![0]).toMatchObject({
      receiptDocumentId: null,
      receiptExternalUrl: null,
    })
  })

  it('file mode ignores a stale link left over from url mode', async () => {
    await submit({ receipt: { ...FILE_RECEIPT, externalUrl: 'https://stale.test/r' } })
    expect(createSeniorIncome.mock.calls[0]![0]).toMatchObject({
      receiptDocumentId: 'doc-1',
      receiptExternalUrl: null,
    })
  })

  it('url mode ignores a stale document id left over from file mode', async () => {
    await submit({
      receipt: {
        ...FILE_RECEIPT,
        mode: 'url',
        documentId: 'doc-stale',
        externalUrl: 'https://x.test/r',
      },
    })
    expect(createSeniorIncome.mock.calls[0]![0]).toMatchObject({ receiptDocumentId: null })
  })
})

describe('onSuccess', () => {
  it('refreshes the transactions list + summary, then closes and resets (no toast)', async () => {
    await submit({ type: 'SENIOR_INCOME' })
    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transactions'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['finance-summary'] })
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(resetForm).toHaveBeenCalledTimes(1)
  })

  it('DROP_INCOME also refreshes the queries of the DROP finance page', async () => {
    await submit({ type: 'DROP_INCOME' })
    expect(invalidate.mock.calls.map(([filter]) => filter)).toEqual([
      { queryKey: ['transactions'] },
      { queryKey: ['finance-summary'] },
      { queryKey: ['drop'] },
    ])
  })

  it('DROP_INCOME confirms with a toast', async () => {
    await submit({ type: 'DROP_INCOME' })
    expect(toastSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Дохід зареєстровано, очікує валідації')
  })

  it('MANAGER_PAYOUT refreshes the finance-summary prefix (the partner accounts live under it)', async () => {
    await submit({ type: 'MANAGER_PAYOUT' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['finance-summary'] })
    expect(invalidate).toHaveBeenCalledTimes(2)
  })
})

describe.each([
  ['EXPENSE', createExpense],
  ['ADMIN_INCOME', createAdminIncome],
  ['MANAGER_PAYOUT', createManagerPayout],
] as const)('%s create retry', (type, create) => {
  it('reuses the form key on resubmit after a failed request', async () => {
    create.mockRejectedValueOnce(new Error('response lost'))
    const { result } = renderHook(() => useCreateTransactionMutation(baseArgs({ type })), {
      wrapper,
    })
    await act(async () => {
      await expect(result.current.mutateAsync()).rejects.toThrow('response lost')
    })
    expect(create).toHaveBeenCalledTimes(1)
    await act(async () => {
      await result.current.mutateAsync()
    })
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ idempotencyKey: `k-${type}` }),
    )
    expect(create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ idempotencyKey: `k-${type}` }),
    )
  })
})

describe('attempts of the create key without a known answer', () => {
  const sender = {
    EXPENSE: createExpense,
    ADMIN_INCOME: createAdminIncome,
    SALARY: createSalary,
    SENIOR_INCOME: createSeniorIncome,
    MANAGER_PAYOUT: createManagerPayout,
  }
  const cases = [
    { type: 'EXPENSE', usdt: false, send: sender.EXPENSE, own: true },
    { type: 'EXPENSE', usdt: true, send: sender.EXPENSE, own: true },
    { type: 'ADMIN_INCOME', usdt: false, send: sender.ADMIN_INCOME, own: true },
    { type: 'ADMIN_INCOME', usdt: true, send: declareUsdtProjectIncome, own: true },
    { type: 'SALARY', usdt: false, send: sender.SALARY, own: false },
    { type: 'SENIOR_INCOME', usdt: false, send: sender.SENIOR_INCOME, own: false },
    { type: 'MANAGER_PAYOUT', usdt: false, send: sender.MANAGER_PAYOUT, own: true },
  ] as const
  const http = (status: number) =>
    Object.assign(new Error(String(status)), { response: { status, data: {} } })

  /** One attempt, with one earlier unanswered per type; returns the keys' state after it. */
  async function attempt(c: (typeof cases)[number]) {
    const keys = createKeys(1)
    const { result } = renderHook(
      () =>
        useCreateTransactionMutation(
          baseArgs({ type: c.type, isSelectedProjectUsdt: c.usdt, createKeys: keys }),
        ),
      { wrapper },
    )
    await act(async () => {
      await result.current.mutateAsync().catch(() => undefined)
    })
    return keys.current
  }

  const refused = Object.assign(new Error('409'), {
    response: {
      status: 409,
      data: {
        statusCode: 409,
        code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
        params: { reason: 'INTENT_MISMATCH' },
        message: 'Not saved',
      },
    },
  })
  const renewed = { key: expect.stringMatching(/^[0-9a-f-]{36}$/), unanswered: 0 }

  it.each(cases)('$type (USDT project: $usdt) touches only its own key', async (c) => {
    const before = createKeys(1).current
    const own = (entry: object) => (c.own ? { ...before, [c.type]: entry } : before)
    const key = `k-${c.type}`

    c.send.mockRejectedValueOnce(new Error('Network Error'))
    expect(await attempt(c)).toEqual(own({ key, unanswered: 2 }))
    c.send.mockRejectedValueOnce(http(500))
    expect(await attempt(c)).toEqual(own({ key, unanswered: 2 }))
    c.send.mockRejectedValueOnce(http(499))
    expect(await attempt(c)).toEqual(before)
    c.send.mockRejectedValueOnce(refused)
    expect(await attempt(c)).toEqual(own(renewed))
    c.send.mockResolvedValueOnce({})
    expect(await attempt(c)).toEqual(own(renewed))
  })

  it.each([
    ['a success', null],
    ['a 409', refused],
    ['a 400', http(400)],
  ])('%s that comes late to an old key leaves the newer key alone', async (_what, failure) => {
    let answer!: { ok: (v: unknown) => void; fail: (e: Error) => void }
    createExpense.mockReturnValueOnce(
      new Promise((ok, fail) => {
        answer = { ok, fail }
      }),
    )
    const keys = createKeys()
    const { result } = renderHook(
      () => useCreateTransactionMutation(baseArgs({ type: 'EXPENSE', createKeys: keys })),
      { wrapper },
    )
    act(() => result.current.mutate())
    await waitFor(() => expect(result.current.isPending).toBe(true))
    // The second one, sent with the same key, succeeds and renews it.
    await act(async () => result.current.mutate())
    expect(createExpense).toHaveBeenCalledTimes(2)
    const newer = { ...keys.current.EXPENSE }
    expect(newer).toEqual(renewed)

    await act(async () => (failure ? answer.fail(failure) : answer.ok({})))
    expect(keys.current.EXPENSE).toEqual(newer)
  })
})

describe('a failed create refreshes the lists when its row may exist', () => {
  const failure = (status: number, data: object = {}) =>
    Object.assign(new Error(String(status)), { response: { status, data } })
  const conflict = (reason: string) =>
    failure(409, {
      statusCode: 409,
      code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
      params: { reason },
      message: 'Not saved',
    })
  const LISTS = [{ queryKey: ['transactions'] }, { queryKey: ['finance-summary'] }]

  /** The invalidated keys after one failed submit. The form must stay as it is. */
  async function refreshedAfter(
    send: ReturnType<typeof vi.fn>,
    err: Error,
    args: Partial<Args> = { type: 'EXPENSE' },
  ) {
    send.mockRejectedValueOnce(err)
    const { result } = renderHook(() => useCreateTransactionMutation(baseArgs(args)), { wrapper })
    await act(async () => {
      await result.current.mutateAsync().catch(() => undefined)
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(resetForm).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    return invalidate.mock.calls.map(([filter]) => filter)
  }

  it.each([
    ['409 INTENT_MISMATCH', conflict('INTENT_MISMATCH')],
    ['409 DELETED', conflict('DELETED')],
  ])('%s: the list and the summary (the next submit is a new operation)', async (_why, err) => {
    expect(await refreshedAfter(createExpense, err)).toEqual(LISTS)
  })

  it.each([
    ['no response', new Error('Network Error')],
    ['500', failure(500)],
    ['502', failure(502)],
  ])('%s: the list and the summary', async (_why, err) => {
    expect(await refreshedAfter(createExpense, err)).toEqual(LISTS)
  })

  it.each([400, 403, 409, 499])('a plain %i: nothing', async (status) => {
    expect(await refreshedAfter(createExpense, failure(status))).toEqual([])
  })

  it.each<[string, ReturnType<typeof vi.fn>, Partial<Args>]>([
    ['an expense', createExpense, { type: 'EXPENSE' }],
    ['an admin income', createAdminIncome, { type: 'ADMIN_INCOME' }],
    ['a manager payout', createManagerPayout, { type: 'MANAGER_PAYOUT' }],
  ])('%s with a lost answer: the lists only', async (_what, send, args) => {
    const refreshed = await refreshedAfter(send, new Error('Network Error'), args)
    expect(refreshed).toEqual(LISTS)
  })

  it('a DROP income with a lost answer: the queries of the DROP finance page too', async () => {
    const err = new Error('Network Error')
    expect(await refreshedAfter(createDropIncome, err, { type: 'DROP_INCOME' })).toEqual([
      ...LISTS,
      { queryKey: ['drop'] },
    ])
  })

  it('a salary key conflict: the lists and the parts on record for the month', async () => {
    const err = failure(409, {
      statusCode: 409,
      code: 'FINANCE_SALARY_IDEMPOTENCY_CONFLICT',
      message: 'Not saved',
    })
    expect(await refreshedAfter(createSalary, err, { type: 'SALARY' })).toEqual([
      ...LISTS,
      { queryKey: ['finance', 'salary-parts'] },
    ])
  })

  it('a type without a create key (manager payout) with a lost answer: the lists too', async () => {
    const err = new Error('Network Error')
    expect(await refreshedAfter(createManagerPayout, err, { type: 'MANAGER_PAYOUT' })).toEqual(
      LISTS,
    )
  })
})
