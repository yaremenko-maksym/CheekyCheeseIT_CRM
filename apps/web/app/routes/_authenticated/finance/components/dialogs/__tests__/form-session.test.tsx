/**
 * SOL-RB-M-1: one opening of a write dialog is one session. The write of row A ends after the
 * person closed A and opened B (or A again): the lists refresh, the form on screen stays as it is.
 */
import { useState, type ReactNode } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const ADMIN = { id: 'adm', displayName: 'Віктор', role: 'ADMIN' }
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: ADMIN }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) =>
      Promise.resolve({
        data: url.startsWith('/finance/exchange-rate')
          ? { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-12-01' }
          : url === '/users'
            ? [ADMIN]
            : [],
      }),
    ),
  },
}))

/** The answer of the write in flight, given by the test when it wants the late moment. */
type Answer = { resolve: (data: unknown) => void; reject: (err: unknown) => void }
const { answers, sent, write } = vi.hoisted(() => {
  const answers: Answer[] = []
  const sent: unknown[][] = []
  const write = (...args: unknown[]) => {
    sent.push(args)
    return new Promise((resolve, reject) => answers.push({ resolve, reject }))
  }
  return { answers, sent, write }
})
vi.mock('@/routes/_authenticated/finance/api', () => ({
  financeApi: {
    deleteTransaction: write,
    restoreTransaction: write,
    paySalary: write,
    settleSeniorPayoutFromTransaction: write,
    attachReceipt: write,
    updateSeniorIncome: write,
    validateTransaction: write,
    adminUpdateTransaction: write,
    confirmPayout: write,
    createPayoutRequest: write,
    payPayoutRequest: write,
    manualConfirmPayout: write,
    getCashParties: () => Promise.resolve([ADMIN]),
    getPayoutRequest: (id: string) =>
      Promise.resolve({
        id,
        seniorName: `Сеньйор ${id}`,
        payableAmount: '100',
        incomeAmount: '100',
        contractAddress: `0x${'a'.repeat(40)}`,
        status: 'PENDING',
        transactions: [],
        createdAt: '2026-12-01T00:00:00.000Z',
      }),
  },
}))

import { toast } from 'sonner'
import { getApiErrorMessage } from '@/lib/axios-utils'
import { setSessionCheck } from '@/lib/session-check'
import { clearSnackbars } from '@/lib/undo-toast'
import { toldNow } from '@/test/told'
import { getRowWrite, resetRowWrites } from '../../../row-writes'
import { resetRowFailures, useRowFailures } from '../../../row-failures'
import { ConfirmPayoutDialog } from '@/components/finance/ConfirmPayoutDialog'
import { CompanySharePayoutModal } from '../CompanySharePayoutModal'
import { DeleteTransactionDialog } from '../DeleteTransactionDialog'
import { PaySalaryDialog } from '../PaySalaryDialog'
import { PayoutDetailDialog } from '../PayoutDetailDialog'
import { RestoreTransactionDialog } from '../RestoreTransactionDialog'
import { SettleSeniorPayoutDialog } from '../SettleSeniorPayoutDialog'
import { ValidateDialog } from '../ValidateDialog'

const LINK = `https://etherscan.io/tx/0x${'ab'.repeat(32)}`
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const click = (id: string) => fireEvent.click(screen.getByTestId(id))

function row(id: string, over: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id,
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '100',
    currency: 'USDT',
    senderId: null,
    senderName: null,
    senderLabel: null,
    receiverId: 'p',
    receiverName: 'Олег',
    receiverLabel: null,
    projectId: 'proj',
    projectName: 'Альфа',
    payoutRequestId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    notes: null,
    salaryMonth: null,
    deletedAt: null,
    txDate: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T08:00:00.000Z',
    ...over,
  } as TransactionDto
}

type Case = {
  name: string
  over: Partial<TransactionDto>
  dialog: (
    tx: TransactionDto | null,
    close: () => void,
    open: (tx: TransactionDto) => void,
  ) => ReactNode
  /** The field the person types in: proves the form of B is untouched. */
  field: () => Promise<HTMLElement>
  value: string
  submitId: string
  /** What the form needs besides the field, before its button is pressed. */
  prepare?: () => void | Promise<void>
  /** Who has the form; an ADMIN when it is not named. */
  role?: 'SENIOR'
}

const RECEIPT_FIELD = () => screen.findByTestId('receipt-input-url-field')

const CASES: Case[] = [
  {
    name: 'DeleteTransactionDialog',
    over: {},
    dialog: (tx, close) => <DeleteTransactionDialog tx={tx} onClose={close} />,
    field: () => screen.findByTestId('delete-tx-reason-input'),
    value: 'дубль',
    submitId: 'delete-tx-confirm-button',
  },
  {
    name: 'RestoreTransactionDialog',
    over: { deletedAt: '2026-12-02T00:00:00.000Z' },
    dialog: (tx, close) => <RestoreTransactionDialog tx={tx} onClose={close} />,
    field: () => screen.findByTestId('restore-tx-reason-input'),
    value: 'помилка',
    submitId: 'restore-tx-confirm-button',
  },
  {
    name: 'PaySalaryDialog',
    over: { type: 'SALARY', salaryMonth: '2026-11' },
    dialog: (tx, close) => <PaySalaryDialog tx={tx} onClose={close} />,
    field: RECEIPT_FIELD,
    value: LINK,
    submitId: 'pay-salary-submit',
    prepare: async () => {
      fireEvent.click(await screen.findByTestId('pay-salary-account-admin-adm'))
    },
  },
  {
    name: 'SettleSeniorPayoutDialog',
    over: { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' },
    dialog: (tx, close) => <SettleSeniorPayoutDialog tx={tx} onClose={close} />,
    field: RECEIPT_FIELD,
    value: LINK,
    submitId: 'settle-senior-submit',
    prepare: async () => {
      fireEvent.click(await screen.findByTestId('settle-senior-account-admin-adm'))
    },
  },
  {
    name: 'ValidateDialog',
    over: { type: 'SENIOR_INCOME' },
    dialog: (tx, close, open) => (
      <ValidateDialog
        tx={tx}
        queue={[
          row('a', { type: 'SENIOR_INCOME' }),
          row('b', { type: 'SENIOR_INCOME' }),
          row('c', { type: 'SENIOR_INCOME' }),
        ]}
        onClose={close}
        onAdvance={open}
      />
    ),
    field: () => screen.findByPlaceholderText('Вкажіть причину у разі відмови'),
    value: 'не той проєкт',
    submitId: 'validate-transaction-reject',
  },
  {
    name: 'ConfirmPayoutDialog',
    over: { type: 'PAYOUT', status: 'PENDING_PAYMENT', payoutRequestId: 'pr' },
    dialog: (tx, close) => <ConfirmPayoutDialog tx={tx} onClose={close} />,
    field: () => screen.findByTestId('confirm-payout-tx-hash'),
    value: `0x${'ab'.repeat(32)}`,
    submitId: 'confirm-payout-submit',
    prepare: async () => {
      const select = screen.getByTestId('confirm-payout-admin-select')
      await waitFor(() => expect(select).not.toBeDisabled())
      fireEvent.click(select)
      fireEvent.click(await screen.findByTestId('confirm-payout-admin-option-adm'))
    },
  },
  {
    name: 'PayoutDetailDialog, on-chain payment',
    role: 'SENIOR',
    over: {},
    dialog: (tx, close) => (
      <PayoutDetailDialog open={!!tx} onClose={close} payoutId={tx?.id ?? null} />
    ),
    field: () => screen.findByTestId('payout-detail-tx-hash-input'),
    value: `0x${'ab'.repeat(32)}`,
    submitId: 'payout-detail-submit',
    prepare: () => {
      click('payout-detail-dev-simulate-success')
    },
  },
  {
    name: 'PayoutDetailDialog, manual confirmation',
    over: {},
    dialog: (tx, close) => (
      <PayoutDetailDialog open={!!tx} onClose={close} payoutId={tx?.id ?? null} />
    ),
    field: () => screen.findByTestId('payout-detail-manual-note'),
    value: 'передано особисто',
    submitId: 'payout-detail-manual-submit',
  },
]

let qc: QueryClient
let invalidate: ReturnType<typeof vi.spyOn>
let shown: (tx: TransactionDto | null) => void

function mount(c: Case) {
  ADMIN.role = c.role ?? 'ADMIN'
  function Host() {
    const [tx, setTx] = useState<TransactionDto | null>(null)
    shown = setTx
    return <>{c.dialog(tx, () => setTx(null), setTx)}</>
  }
  render(
    <QueryClientProvider client={qc}>
      <I18nTestProvider>
        <Host />
      </I18nTestProvider>
    </QueryClientProvider>,
  )
}
const open = (tx: TransactionDto | null) => act(() => shown(tx))
const settle = (run: () => void) =>
  act(async () => {
    run()
    await new Promise((r) => setTimeout(r, 0))
  })

const httpError = (status: number) =>
  Object.assign(new Error('Відмова рядка A'), {
    response: { status, data: { message: 'Відмова рядка A' } },
  })

const OUTCOMES: [string, (a: Answer) => void][] = [
  ['success', (a) => a.resolve({ id: 'a', status: 'PAID' })],
  ['refusal', (a) => a.reject(httpError(403))],
  ['stale plan (409)', (a) => a.reject(httpError(409))],
  ['unknown outcome', (a) => a.reject(httpError(504))],
]

beforeEach(async () => {
  clearSnackbars()
  await loadCatalog('uk')
  resetRowWrites()
  resetRowFailures()
  setSessionCheck({ knownUserId: () => ADMIN.id, confirmUserId: () => Promise.resolve(ADMIN.id) })
  answers.length = 0
  sent.length = 0
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  invalidate = vi.spyOn(qc, 'invalidateQueries')
})

async function sendA(c: Case) {
  mount(c)
  open(row('a', c.over))
  type(await c.field(), c.value)
  await c.prepare?.()
  click(c.submitId)
  await waitFor(() => expect(answers).toHaveLength(1))
}

describe.each(CASES)('$name: a late answer of an earlier session', (c) => {
  it.each(OUTCOMES)('%s: the form of B keeps its place and its input', async (outcome, answer) => {
    await sendA(c)
    open(null)
    open(row('b', c.over))
    type(await c.field(), c.value)
    expect(screen.getByTestId(c.submitId)).toHaveTextContent(
      /^(?!.*(Збереження|Видалення|Перевірка)).+/,
    )

    await settle(() => answer(answers[0]!))

    expect(await c.field()).toHaveValue(c.value)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Відмова рядка A')).toBeNull()
    const refreshed = JSON.stringify(invalidate.mock.calls).includes('["transactions"]')
    expect(refreshed || outcome !== 'success').toBe(true)
  })

  it('reopening A is a new session: the unknown outcome of the first does not close it', async () => {
    await sendA(c)
    open(null)
    open(row('a', c.over))
    type(await c.field(), c.value)
    await settle(() => answers[0]!.reject(httpError(504)))
    expect(await c.field()).toHaveValue(c.value)
  })

  it('reopening A is a new session: the refusal of the first is not shown in it', async () => {
    await sendA(c)
    open(null)
    open(row('a', c.over))
    type(await c.field(), c.value)
    await settle(() => answers[0]!.reject(httpError(403)))
    expect(await c.field()).toHaveValue(c.value)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Відмова рядка A')).toBeNull()
  })

  it('two presses in one tick send one request; the button waits and no error shows', async () => {
    mount(c)
    open(row('a', c.over))
    type(await c.field(), c.value)
    await c.prepare?.()
    const button = screen.getByTestId(c.submitId)
    // One `act` for both: nothing is drawn between them.
    await settle(() => {
      button.click()
      button.click()
    })
    expect(sent).toHaveLength(1)
    expect(screen.getByTestId(c.submitId)).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('Зберігається')).toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a press after the first is on its way sends nothing and tells nothing', async () => {
    await sendA(c)
    const button = screen.getByTestId(c.submitId)
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    fireEvent.click(button)
    fireEvent.keyDown(await c.field(), { key: 'Enter' })
    await settle(() => {})
    expect(sent).toHaveLength(1)
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText('Зберігається')).toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a refused A can be sent again', async () => {
    await sendA(c)
    await settle(() => answers[0]!.reject(httpError(403)))
    await waitFor(() =>
      expect(screen.getByTestId(c.submitId)).toHaveAttribute('aria-busy', 'false'),
    )
    click(c.submitId)
    await waitFor(() => expect(answers).toHaveLength(2))
  })

  it('B can be sent while A is still pending, and B closes on its own answer', async () => {
    await sendA(c)
    open(null)
    open(row('b', c.over))
    type(await c.field(), c.value)
    await c.prepare?.()
    click(c.submitId)
    await waitFor(() => expect(answers).toHaveLength(2))
    expect(sent.map((args) => args[0])).toEqual(['a', 'b'])
    await settle(() => answers[1]!.reject(httpError(504)))
    await waitFor(() => expect(screen.queryByTestId(c.submitId)).toBeNull())
  })
})

// The payouts of this file have no linked rows, so nothing holds a second opening of one.
describe.each(CASES.filter((c) => !c.name.startsWith('PayoutDetailDialog')))(
  '$name: the same row again',
  (c) => {
    it('A reopened while its write runs says so when it is pressed again', async () => {
      await sendA(c)
      open(null)
      open(row('a', c.over))
      type(await c.field(), c.value)
      await c.prepare?.()
      click(c.submitId)
      expect(await screen.findByText('Зберігається')).toBeInTheDocument()
      expect(sent).toHaveLength(1)
    })
  },
)

// The queue of ValidateDialog takes the next row only after an answer.
describe.each(CASES.filter((c) => c.name !== 'ValidateDialog'))('$name: the row changes', (c) => {
  it('B can be sent when it takes the place of a pending A at once', async () => {
    await sendA(c)
    open(row('b', c.over))
    type(await c.field(), c.value)
    await c.prepare?.()
    click(c.submitId)
    await waitFor(() => expect(sent.map((args) => args[0])).toEqual(['a', 'b']))
  })
})

// ValidateDialog moves on to the next row and an on-chain payment closes by its timer instead.
describe.each(
  CASES.filter((c) => c.name !== 'ValidateDialog' && !c.name.endsWith('on-chain payment')),
)('$name: its own success', (c) => {
  it('closes the form and refreshes the list and the summary', async () => {
    await sendA(c)
    await settle(() => answers[0]!.resolve({ id: 'a', status: 'PAID' }))
    await waitFor(() => expect(screen.queryByTestId(c.submitId)).toBeNull())
    const refreshed = JSON.stringify(invalidate.mock.calls)
    expect(refreshed).toContain('["transactions"]')
    // A receipt moves no money, so it leaves the summary alone.
    expect(refreshed.includes('["finance-summary"]')).toBe(true)
  })
})

it('ValidateDialog: a second press on the question, while it closes, sends nothing', async () => {
  // Radix keeps a closing layer on screen while its animation runs; happy-dom has none of its own.
  const real = window.getComputedStyle.bind(window)
  const animated = vi.spyOn(window, 'getComputedStyle').mockImplementation(
    (el, pseudo) =>
      new Proxy(real(el, pseudo), {
        get: (style, key) =>
          key === 'animationName'
            ? `fade-${el.getAttribute('data-state')}`
            : (Reflect.get(style, key, style) as unknown),
      }),
  )
  const c = CASES.find((x) => x.name === 'ValidateDialog')!
  mount(c)
  open(row('a', c.over))
  await c.field()
  click('validate-transaction-confirm')
  const ok = await screen.findByTestId('validate-confirm-ok')
  await settle(() => ok.click())
  expect(ok).toBeInTheDocument()
  await settle(() => ok.click())
  animated.mockRestore()
  expect(sent).toHaveLength(1)
  expect(screen.queryByText('Зберігається')).toBeNull()
})

describe('CompanySharePayoutModal: the payout request', () => {
  const modal: Case = {
    name: 'CompanySharePayoutModal',
    over: {},
    dialog: (tx, close) => (
      <CompanySharePayoutModal
        open={!!tx}
        onClose={close}
        validatedTxs={['a', 'b'].map((id) =>
          row(id, { type: 'SENIOR_INCOME', status: 'VALIDATED' }),
        )}
        preselectedTxIds={tx ? [tx.id] : []}
      />
    ),
    field: () => screen.findByTestId('company-share-create-payout'),
    value: '',
    submitId: 'company-share-create-payout',
  }

  it('two presses in one tick create one request', async () => {
    mount(modal)
    open(row('a'))
    const button = await modal.field()
    await settle(() => {
      button.click()
      button.click()
    })
    expect(sent).toHaveLength(1)
    expect(screen.getByTestId(modal.submitId)).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByText('Зберігається')).toBeNull()
  })

  it('a press after the first is on its way creates no second one', async () => {
    mount(modal)
    open(row('a'))
    const button = await modal.field()
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'))
    fireEvent.click(button)
    await settle(() => {})
    expect(sent).toHaveLength(1)
    expect(screen.queryByText('Зберігається')).toBeNull()
  })

  it('opened again for another income while the first request runs, it can be sent', async () => {
    mount(modal)
    open(row('a'))
    fireEvent.click(await modal.field())
    await waitFor(() => expect(sent).toHaveLength(1))
    open(null)
    open(row('b'))
    fireEvent.click(await modal.field())
    await waitFor(() =>
      expect(sent.map(([body]) => (body as { transactionIds: string[] }).transactionIds)).toEqual([
        ['a'],
        ['b'],
      ]),
    )
  })
})

// The payouts of this file have no linked rows: their late answers are named by a toast (below).
describe.each(CASES.filter((c) => !c.name.startsWith('PayoutDetailDialog')))(
  '$name: who is told of a late answer',
  (c) => {
    async function answerOverB(answer: (a: Answer) => void, isClosed = false) {
      await sendA(c)
      open(null)
      if (!isClosed) open(row('b', c.over))
      await settle(() => answer(answers[0]!))
      return renderHook(() => useRowFailures()).result.current
    }

    it.each([
      ['over the form of B', false],
      ['after the form was closed', true],
    ])('a success %s is told once and names the other side of A', async (_when, isClosed) => {
      const success = (a: Answer) => a.resolve({ id: 'a', status: 'PAID' })
      expect(await answerOverB(success, isClosed)).toEqual([])
      expect(toldNow()).toEqual([expect.stringMatching(/: .*Олег$/)])
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('a refusal stays with row A', async () => {
      const failures = await answerOverB((a) => a.reject(httpError(403)))
      expect(failures.map((failure) => failure.rows.map((tx) => tx.id))).toEqual([['a']])
      expect(getApiErrorMessage(failures[0]!.error)).toBe('Відмова рядка A')
      expect(toldNow()).toEqual([])
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['pending-obligations'] })
    })

    it('no answer marks row A and is never told as a failure', async () => {
      expect(await answerOverB((a) => a.reject(httpError(504)))).toEqual([])
      expect(getRowWrite('a')?.phase).toBe('unknown')
      expect(toldNow()).toEqual([])
      expect(toast.error).not.toHaveBeenCalled()
    })
  },
)

describe.each(CASES.filter((c) => c.name.startsWith('PayoutDetailDialog')))(
  '$name: who is told of a late answer',
  (c) => {
    const NAME = 'Сеньйор a, 100,00\u00a0USDT'
    it.each([
      ['success', (a: Answer) => a.resolve({}), 'success', NAME],
      ['refusal', (a: Answer) => a.reject(httpError(403)), 'error', `${NAME}: Відмова рядка A`],
    ] as const)('a %s names the payout that was sent', async (_, answer, kind, description) => {
      await sendA(c)
      open(null)
      open(row('b', c.over))
      await settle(() => answer(answers[0]!))
      expect(toast[kind]).toHaveBeenCalledExactlyOnceWith(expect.any(String), { description })
    })

    it('no answer is never told as a failure', async () => {
      await sendA(c)
      open(null)
      await settle(() => answers[0]!.reject(httpError(504)))
      expect(toast.error).not.toHaveBeenCalled()
    })
  },
)

describe('what was sent for A is reported as A', () => {
  it('SettleSeniorPayoutDialog: the message names the amount of A', async () => {
    const c = CASES.find((x) => x.name === 'SettleSeniorPayoutDialog')!
    await sendA(c)
    open(row('b', { type: 'DROP_PENDING_PAYOUT', status: 'PENDING_PAYMENT' }))
    await settle(() => answers[0]!.resolve({ created: [{ amount: '7', currency: 'USDT' }] }))
    expect(toldNow()).toEqual([expect.stringMatching(/^Розрахунок проведено: /)])
    expect(toldNow()[0]).not.toContain('7')
  })
  it('PayoutDetailDialog: an answer for A reads the payouts again, A among them', async () => {
    const c = CASES.find((x) => x.name.startsWith('PayoutDetailDialog'))!
    await sendA(c)
    open(row('b'))
    await settle(() => answers[0]!.resolve({}))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['payout-request'] })
  })
})

describe('CompanySharePayoutModal: one opening is one session', () => {
  const incomes = ['a', 'b'].map((id) => row(id, { type: 'SENIOR_INCOME', status: 'VALIDATED' }))
  const NONE: string[] = []
  let setOpen: (v: boolean) => void
  async function sendFirst() {
    function Host() {
      const [isOpen, set] = useState(true)
      setOpen = set
      return (
        <CompanySharePayoutModal
          open={isOpen}
          onClose={() => set(false)}
          validatedTxs={incomes}
          preselectedTxIds={NONE}
        />
      )
    }
    render(
      <QueryClientProvider client={qc}>
        <I18nTestProvider>
          <Host />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
    click('company-share-create-payout')
    await waitFor(() => expect(answers).toHaveLength(1))
    act(() => setOpen(false))
    act(() => setOpen(true))
    fireEvent.click(await screen.findByTestId('company-share-income-checkbox-a'))
  }
  it('success: the new opening stays on step 1 with its selection; the toast still tells', async () => {
    await sendFirst()
    await settle(() =>
      answers[0]!.resolve({
        id: 'pr-1',
        seniorName: 'Сеньйор',
        payableAmount: '100',
        transactions: [],
      }),
    )
    expect(screen.getByTestId('company-share-create-payout')).toBeInTheDocument()
    expect(screen.getByTestId('company-share-income-checkbox-a')).not.toBeChecked()
    expect(screen.getByTestId('company-share-income-checkbox-b')).toBeChecked()
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Заявку на виплату створено', {
      description: 'Сеньйор, 100,00\u00a0USDT',
    })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['transactions'] })
  })
  it.each([403, 504])('%i: no error and no close', async (status) => {
    await sendFirst()
    await settle(() => answers[0]!.reject(httpError(status)))
    expect(screen.getByTestId('company-share-income-checkbox-b')).toBeChecked()
    expect(screen.queryByText('Відмова рядка A')).toBeNull()
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('the timer of a confirmed payment', () => {
  it('does not close the payout that is opened without a close in between', async () => {
    const c = CASES.find((x) => x.name.startsWith('PayoutDetailDialog'))!
    mount(c)
    open(row('a'))
    await c.field()
    click('payout-detail-dev-simulate-success')
    click('payout-detail-submit')
    await waitFor(() => expect(answers).toHaveLength(1))
    vi.useFakeTimers()
    try {
      await act(async () => {
        answers[0]!.resolve({})
        await vi.advanceTimersByTimeAsync(10)
      })
      open(row('b'))
      await act(() => vi.advanceTimersByTimeAsync(3000))
      expect(screen.getByTestId('payout-detail-dialog')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what a person is told of a write that landed', () => {
  const find = (name: string) => CASES.find((c) => c.name === name)!
  const SETTLE = find('SettleSeniorPayoutDialog')
  const told = () => toldNow().map((text) => text.replace(/\s/g, ' '))
  const land = (data: object = { id: 'a' }) => settle(() => answers[0]!.resolve(data))

  it.each<[string, Partial<TransactionDto>, object, string]>([
    ['all that was owed', {}, {}, '100,00 USDT, Олег'],
    [
      'what was left of it',
      { settledAmount: '40', settledCurrency: 'USDT' },
      {},
      '60,00 USDT, Олег',
    ],
    // How much was left is not known then, and no wrong figure is told.
    [
      'no figure after a part in another currency',
      { settledAmount: '40', settledCurrency: 'EUR' },
      {},
      'Олег',
    ],
    [
      'for a drop what the server wrote',
      { type: 'DROP_PENDING_PAYOUT' },
      { created: [{ amount: '99.50', currency: 'USDT' }] },
      '99,50 USDT, Олег',
    ],
    // The answer of a senior's payout has rows of its own: they are not what was paid.
    [
      'for a senior what was owed',
      {},
      { created: [{ amount: '99.50', currency: 'USDT' }] },
      '100,00 USDT, Олег',
    ],
  ])('a payout: %s', async (_name, over, answer, text) => {
    await sendA({ ...SETTLE, over: { ...SETTLE.over, ...over } })
    await land(answer)
    expect(told()).toEqual([`Розрахунок проведено: ${text}`])
  })

  it('a payout reads again every list that shows it', async () => {
    await sendA(SETTLE)
    await land()
    const read = invalidate.mock.calls.map((call: unknown[]) =>
      JSON.stringify((call[0] as { queryKey: unknown }).queryKey),
    )
    expect(read).toEqual(
      expect.arrayContaining(
        ['profile-transactions', 'pending-obligations', 'finance-summary', 'invoices'].map(
          (key) => `["${key}"]`,
        ),
      ),
    )
  })

  it('a salary: the sum that was paid, not the one that was due', async () => {
    const c = find('PaySalaryDialog')
    await sendA({
      ...c,
      prepare: async () => {
        await c.prepare!()
        const amount = within(screen.getByTestId('pay-salary-amount-field')).getByRole('textbox')
        await waitFor(() => expect(amount).toHaveValue('100,00'))
        type(amount, '98,5')
      },
    })
    await land()
    expect(told()).toEqual(['Зарплату виплачено: 98,50 USDT, Олег'])
  })

  describe('the check of an income', () => {
    const c = find('ValidateDialog')
    const confirm = async () => {
      mount(c)
      open(row('a', c.over))
      click('validate-transaction-confirm')
      fireEvent.click(await screen.findByTestId('validate-confirm-ok'))
      await waitFor(() => expect(answers).toHaveLength(1))
    }
    it.each([
      ['Дохід відхилено', 'reject', () => sendA(c)],
      ['Дохід валідовано', 'validate', confirm],
    ])('%s; a late refusal is one of «%s»', async (text, action, send) => {
      await send()
      await land()
      expect(told()).toEqual([`${text}: 100,00 USDT, Олег`])

      cleanup()
      answers.length = 0
      resetRowWrites()
      await send()
      open(null)
      await settle(() => answers[0]!.reject(httpError(403)))
      const failures = renderHook(() => useRowFailures()).result.current
      expect(failures.map((failure) => failure.action)).toEqual([action])
    })
  })

  it('another day, picked while a payout is on its way, does not free its button', async () => {
    await sendA(SETTLE)
    fireEvent.click(screen.getByLabelText('Дата розрахунку'))
    const days = within(await screen.findByRole('grid')).getAllByRole('button')
    fireEvent.click(days.find((day) => day.textContent === '2')!)
    await settle(() => {})
    expect(screen.getByTestId(SETTLE.submitId)).toHaveAttribute('aria-busy', 'true')
  })
})
