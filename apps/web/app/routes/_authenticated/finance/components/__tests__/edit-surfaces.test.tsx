/**
 * Where an edit shows once its form is closed: the pill on every screen, the mark on its row and
 * the notice in the detail.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AdminActiveTransaction, TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const route = vi.hoisted(() => ({ path: '/finance', navigate: vi.fn(() => Promise.resolve()) }))
const viewer = vi.hoisted(() => ({ current: { id: 'adm', role: 'ADMIN' } }))
const getTransaction = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({
  Link: 'a',
  useBlocker: () => ({ status: 'idle' }),
  useNavigate: () => route.navigate,
  useRouterState: ({ select }: { select: (s: object) => unknown }) =>
    select({ location: { pathname: route.path } }),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer.current }) }))
vi.mock('@/lib/reload-guard', () => ({ holdReload: () => () => {} }))
vi.mock('../../api', () => ({ financeApi: { getTransaction } }))

import { setSessionCheck } from '@/lib/session-check'
import { resetCreateDrafts, sendCreate } from '../../create-drafts'
import { clearSavedRow, isSavedRowDeleted, useSavedRowRequest } from '../../open-saved-row'
import { editFormOf, type EditRequest } from '../../edit-request'
import { checkEdit, resetEdits, sendEdit, useEditRequest, useShownEdit } from '../../edit-writes'
import { addRowFailure, resetRowFailures } from '../../row-failures'
import { RowChangedError, SERVER_LIMIT_MS, resetRowWrites, trackRowWrite } from '../../row-writes'
import { MoneyPill } from '../MoneyPill'
import { RowStatusPill } from '../RowStatusPill'
import { ActiveTransactionsTable } from '../ActiveTransactionsTable'
import { TransactionList } from '../TransactionList'
import { InProgressPanel } from '../../../routing/components/InProgressPanel'
import { RowWriteUnknownBanner } from '../RowWriteUnknownBanner'
import { answers, content, http, noAnswer, tx } from '../../__tests__/draft-fixtures'

const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const pill = () => screen.getByTestId('edit-pill')
const announced = () => screen.getAllByRole('status').map(plain).join('')
const NOON = new Date(2026, 11, 20, 12, 0).getTime()
/** What axios reports when no answer came. */
const lostAnswer = { isAxiosError: true }

/** Sends an edit at 12:MM and returns the server of it. */
function edit(minute: number, over: Partial<TransactionDto> = {}, request?: EditRequest) {
  const server = answers()
  const row = tx({ type: 'EXPENSE', ...over })
  vi.setSystemTime(NOON + minute * 60_000)
  act(() => {
    void sendEdit('adm', {
      kind: 'admin',
      tx: row,
      request: request ?? { notes: 'Нове' },
      form: { ...editFormOf(row), notes: 'Нове' },
      run: () => server.send('') as Promise<TransactionDto>,
      refresh: () => {},
      onSaved: () => {},
      onGone: () => {},
      isFirstSend: true,
    })
  })
  return { ...server, row }
}

function Requested() {
  return <output data-testid="requested">{useEditRequest()?.tx.id}</output>
}
function Shown({ id }: { id: string }) {
  useShownEdit(id)
  return null
}
const showPill = () =>
  render(
    <>
      <MoneyPill />
      <Requested />
    </>,
    { wrapper: I18nTestProvider },
  )

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await loadCatalog('uk')
  localStorage.clear()
  viewer.current = { id: 'adm', role: 'ADMIN' }
  resetCreateDrafts()
  resetEdits()
  resetRowWrites()
  clearSavedRow()
  setSessionCheck({ confirmUserId: () => Promise.resolve('adm'), knownUserId: () => 'adm' })
  getTransaction.mockReset().mockResolvedValue(tx({ type: 'EXPENSE' }))
  route.path = '/finance'
  route.navigate.mockClear()
  return () => vi.useRealTimers()
})

describe('the pill of an edit', () => {
  it('on its way: names the row with the new amount, gives no time, opens the form', () => {
    showPill()
    edit(5, {}, { amount: 250, currency: 'EUR' })
    expect(pill()).toHaveAttribute('data-phase', 'saving')
    expect(announced()).not.toContain('Зберігаємо')
    expect(plain(pill())).toBe('Зберігаємо зміниВитрата −250,00 EURВідкрити')
    expect(pill()).toHaveAccessibleName(/^Зберігаємо зміни: Витрата −250,00\sEUR\. Відкрити$/)
    fireEvent.click(pill())
    expect(screen.getByTestId('requested')).toHaveTextContent('tx-1')
  })

  it('refused: says so with the time; there is nothing to check', async () => {
    showPill()
    const { fail } = edit(5)
    await fail(http(400))
    expect(pill()).toHaveAttribute('data-phase', 'failed')
    expect(plain(pill())).toBe('Зміни не збереженоВитрата −100,00 USD12:05Відкрити')
    expect(announced()).toBe('Зміни не збережено, Витрата −100,00 USD')
    expect(pill()).toHaveAccessibleName(
      /^Зміни не збережено: Витрата −100,00\sUSD, надіслано о 12:05\. Відкрити$/,
    )
    expect(screen.queryByTestId('edit-pill-check')).not.toBeInTheDocument()
  })

  it('no answer: the check that failed is repeated from here, one press one read', async () => {
    showPill()
    const { fail } = edit(5)
    getTransaction.mockRejectedValue(lostAnswer)
    vi.setSystemTime(Date.now() + 4 * 60_000)
    await fail(lostAnswer)
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    // The time it was sent, not the one it was given up at.
    expect(plain(pill())).toBe('Не вдалося перевіритиВитрата −100,00 USD12:05Відкрити')
    const reads = getTransaction.mock.calls.length
    getTransaction.mockReturnValue(new Promise(() => {}))
    const again = screen.getByTestId('edit-pill-check')
    fireEvent.click(again)
    expect(again).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(again)
    expect(getTransaction).toHaveBeenCalledTimes(reads + 1)
  })

  it('no answer yet, or a refusal whose row could not be read: no button to check', async () => {
    showPill()
    getTransaction.mockReturnValue(new Promise(() => {}))
    await edit(5).fail(lostAnswer)
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    expect(screen.queryByTestId('edit-pill-check')).not.toBeInTheDocument()

    act(() => resetEdits())
    act(() => resetRowWrites())
    getTransaction.mockRejectedValue(lostAnswer)
    await edit(6).fail(new RowChangedError())
    expect(pill()).toHaveAttribute('data-phase', 'check')
    expect(plain(pill())).toContain('Не вдалося перевірити')
    expect(screen.queryByTestId('edit-pill-check')).not.toBeInTheDocument()
  })

  describe('beside a refused write on another row', () => {
    const refusedAt = (minute: number) =>
      act(() =>
        addRowFailure({
          action: 'salary',
          rows: [tx({ id: 'other', type: 'SALARY' })],
          sentAt: NOON + minute * 60_000,
          userId: 'adm',
          error: new Error('Відмова'),
        }),
      )
    const shown = () => (screen.queryByTestId('row-failure-pill') ? 'refusal' : 'edit')
    beforeEach(() => {
      resetRowFailures()
      return resetRowFailures
    })

    it.each([
      [5, 10, 'refusal'],
      [10, 5, 'edit'],
    ])('an edit refused at %i, the write at %i: the %s goes first', async (edited, at, first) => {
      showPill()
      await edit(edited).fail(http(400))
      refusedAt(at)
      expect(shown()).toBe(first)
    })

    it('an edit on its way waits behind it, also a newer one', () => {
      showPill()
      refusedAt(5)
      edit(10)
      expect(shown()).toBe('refusal')
    })
  })

  it('is not there while the form is on screen, nor for another person', () => {
    edit(5)
    const { rerender } = render(
      <>
        <MoneyPill />
        <Shown id="tx-1" />
      </>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.queryByTestId('edit-pill')).not.toBeInTheDocument()
    rerender(<MoneyPill />)
    expect(pill()).toBeInTheDocument()
    viewer.current = { id: 'other', role: 'ADMIN' }
    rerender(<MoneyPill key="other" />)
    expect(screen.queryByTestId('edit-pill')).not.toBeInTheDocument()
  })

  it('from another screen goes to Фінанси first', async () => {
    route.path = '/team'
    showPill()
    edit(5)
    fireEvent.click(pill())
    expect(route.navigate).toHaveBeenCalledWith({ to: '/finance' })
    await act(async () => {})
    expect(screen.getByTestId('requested')).toHaveTextContent('tx-1')
  })

  it('the one that needs the person most comes first, among edits and against creates', async () => {
    showPill()
    const refused = edit(1, { id: 'refused' })
    await refused.fail(http(400))
    edit(9, { id: 'waiting', amount: '7.00' })
    expect(plain(pill())).toContain('−100,00')

    // A create refused an earlier minute stays behind the refused edit.
    const create = answers()
    vi.setSystemTime(NOON)
    act(() => void sendCreate('adm', content({ send: create.send })))
    await create.fail(http(400))
    expect(pill()).toHaveAttribute('data-phase', 'failed')

    // A create without an answer goes before it.
    const lost = answers()
    vi.setSystemTime(NOON + 20 * 60_000)
    act(() => void sendCreate('adm', content({ send: lost.send })))
    await lost.fail(noAnswer())
    expect(screen.queryByTestId('edit-pill')).not.toBeInTheDocument()
    expect(screen.getByTestId('money-pill')).toBeInTheDocument()
  })
})

describe('the row of an edit', () => {
  const mark = (row: TransactionDto) =>
    render(<RowStatusPill tx={row} />, { wrapper: I18nTestProvider })

  it('refused: marked on the row until the person lets it go', async () => {
    const { fail, row } = edit(5)
    mark(row)
    expect(screen.getByTestId('tx-row-write-pending-tx-1')).toHaveTextContent('Зберігається')
    await fail(http(400))
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('tx-edit-failed-tx-1'))
    expect(screen.getByRole('alert')).toHaveTextContent('Зміни не збережено')
  })

  it('a check that found another value asks to look at the row', async () => {
    getTransaction.mockResolvedValue(
      tx({ type: 'EXPENSE', notes: 'Чуже', updatedAt: '2026-12-20T12:06:00.000Z' }),
    )
    const { fail, row } = edit(5)
    mark(row)
    // Before the server limit the save may still land, so only a later read settles it.
    vi.setSystemTime(NOON + 5 * 60_000 + SERVER_LIMIT_MS + 1)
    await fail(lostAnswer)
    expect(screen.getByTestId('tx-edit-check-tx-1')).toHaveTextContent('Перевірте транзакцію')
  })

  it('no answer: the common mark of the row, not a second one', async () => {
    getTransaction.mockRejectedValue(lostAnswer)
    const { fail, row } = edit(5)
    mark(row)
    await fail(lostAnswer)
    expect(screen.getByTestId('tx-row-write-unknown-tx-1')).toBeInTheDocument()
    expect(screen.queryByTestId('tx-edit-unknown-tx-1')).not.toBeInTheDocument()
  })
})

describe('the row of an edit in the list of the phone, paid and without a receipt (R3-M-1)', () => {
  const list = (row: TransactionDto) => {
    render(
      <TransactionList
        transactions={[row]}
        loading={false}
        error={false}
        onRetry={vi.fn()}
        role="ADMIN"
        rates={undefined}
        currentUserId="adm"
        search={{}}
        onSearchChange={vi.fn()}
        onDetail={vi.fn()}
      />,
      { wrapper: I18nTestProvider },
    )
    return within(screen.getByTestId('finance-list-row')).getByRole('button')
  }

  it('refused: the mark, and the state in the name of the row', async () => {
    const { fail, row } = edit(5, { status: 'PAID' })
    const line = list(row)
    expect(line).toHaveAccessibleName(/, Зберігається$/)
    await fail(http(400))
    expect(screen.getByTestId('tx-edit-failed-tx-1')).toHaveTextContent('Зміни не збережено')
    expect(line).toHaveAccessibleName(/, Зміни не збережено$/)
  })

  it('an edit of one row says nothing about another', () => {
    const { row } = edit(5, { status: 'PAID' })
    expect(list({ ...row, id: 'tx-2' })).not.toHaveAccessibleName(/Зберігається/)
  })

  it('to be checked: the mark, and the state in the name of the row', async () => {
    getTransaction.mockResolvedValue(
      tx({ type: 'EXPENSE', notes: 'Чуже', updatedAt: '2026-12-20T12:06:00.000Z' }),
    )
    const { fail, row } = edit(5, { status: 'PAID' })
    const line = list(row)
    vi.setSystemTime(NOON + 5 * 60_000 + SERVER_LIMIT_MS + 1)
    await fail(lostAnswer)
    expect(screen.getByTestId('tx-edit-check-tx-1')).toHaveTextContent('Перевірте транзакцію')
    expect(line).toHaveAccessibleName(/, Перевірте транзакцію$/)
  })

  it('another write that was refused is named after the status', () => {
    const row = tx({ type: 'EXPENSE', status: 'PAID' })
    const line = list(row)
    act(() =>
      addRowFailure({ action: 'delete', rows: [row], sentAt: NOON, error: null, userId: 'adm' }),
    )
    expect(line).toHaveAccessibleName(/, Оплачено, Не збережено$/)
    act(() => resetRowFailures())
    expect(line).toHaveAccessibleName(/, Оплачено$/)
  })
})

describe('the row of a refused edit on the other pages (R3-M-1)', () => {
  it.each([
    [
      'the active transactions of an ADMIN',
      (row: TransactionDto) => (
        <ActiveTransactionsTable
          transactions={[row as unknown as AdminActiveTransaction]}
          loading={false}
        />
      ),
    ],
    [
      'what is under way for a SENIOR',
      (row: TransactionDto) => (
        <InProgressPanel
          incomeTxs={[row]}
          payoutTxs={[]}
          validatedIncomes={[]}
          onRefresh={vi.fn()}
          testIdPrefix="senior"
          onOpenPayout={vi.fn()}
        />
      ),
    ],
  ])('%s: says so in place of the status', async (_, page) => {
    const { fail, row } = edit(5, { type: 'SENIOR_INCOME', status: 'PENDING' })
    render(<QueryClientProvider client={new QueryClient()}>{page(row)}</QueryClientProvider>, {
      wrapper: I18nTestProvider,
    })
    await fail(http(400))
    expect(screen.getByTestId('tx-edit-failed-tx-1')).toHaveTextContent('Зміни не збережено')
  })

  it('what is under way for a SENIOR: the row beside it keeps its status', async () => {
    const { fail, row } = edit(5, { type: 'SENIOR_INCOME', status: 'PENDING' })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <InProgressPanel
          incomeTxs={[row, { ...row, id: 'tx-2' }]}
          payoutTxs={[]}
          validatedIncomes={[]}
          onRefresh={vi.fn()}
          testIdPrefix="senior"
          onOpenPayout={vi.fn()}
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    await fail(http(400))
    expect(screen.queryByTestId('senior-in-progress-status-tx-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('senior-in-progress-status-tx-2')).toBeInTheDocument()
  })
})

describe('a payment without an answer and a refused edit of the same row (R7-CR-M-1)', () => {
  const salary = { type: 'SALARY', status: 'PENDING' } as const
  const UNKNOWN = 'Результат невідомий'
  const pay = (row: TransactionDto) =>
    act(async () => {
      vi.setSystemTime(NOON + 20 * 60_000)
      await trackRowWrite(row, () => Promise.reject(lostAnswer)).catch(() => undefined)
    })
  const ORDERS = [
    [
      'the edit first',
      async () => {
        const { fail, row } = edit(5, salary, { amount: 250 })
        await fail(http(400))
        await pay(row)
        return row
      },
    ],
    [
      'the payment first',
      async () => {
        const row = tx({ ...salary })
        await pay(row)
        // The row takes no second write, so nothing is sent and the edit is refused here.
        await act(async () => void edit(25, salary, { amount: 250 }))
        return row
      },
    ],
  ] as const
  const expectBoth = () => {
    const marks = screen.getAllByTestId(/^tx-(row-write|edit)-[a-z]+-tx-1$/)
    expect(marks.map((mark) => mark.dataset['testid'])).toEqual([
      'tx-row-write-unknown-tx-1',
      'tx-edit-failed-tx-1',
    ])
    expect(marks[0]).toHaveTextContent(UNKNOWN)
    expect(marks[1]).toHaveTextContent('Зміни не збережено')
  }
  const page = (ui: ReactNode) =>
    render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>, {
      wrapper: I18nTestProvider,
    })

  it.each(ORDERS)('%s: the row and its name tell the payment first', async (_, both) => {
    const row = await both()
    page(
      <TransactionList
        transactions={[row]}
        loading={false}
        error={false}
        onRetry={vi.fn()}
        role="ADMIN"
        rates={undefined}
        currentUserId="adm"
        search={{}}
        onSearchChange={vi.fn()}
        onDetail={vi.fn()}
      />,
    )
    expectBoth()
    expect(
      within(screen.getByTestId('finance-list-row')).getByRole('button', {
        name: /, Результат невідомий, Зміни не збережено$/,
      }),
    ).toBeInTheDocument()
  })

  it.each(ORDERS)('%s: the same in the table of the home page', async (_, both) => {
    const row = await both()
    page(
      <ActiveTransactionsTable
        transactions={[row as unknown as AdminActiveTransaction]}
        loading={false}
      />,
    )
    expectBoth()
  })

  function OpenedRow() {
    return <output data-testid="opened-row">{useSavedRowRequest()}</output>
  }
  it.each(ORDERS)('%s: the corner tells the payment first and opens the row', async (_, both) => {
    page(
      <>
        <MoneyPill />
        <Requested />
        <OpenedRow />
      </>,
    )
    await both()
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    // The amount the payment was sent for, and its time.
    expect(plain(pill())).toBe(
      'Результат невідомийЗарплата −100,00 USD12:20Зміни не збереженоВідкрити',
    )
    expect(pill()).toHaveAccessibleName(
      /^Результат невідомий: Зарплата −100,00\sUSD, надіслано о 12:20\. Зміни не збережено\. Відкрити$/,
    )
    expect(announced()).toContain('Результат невідомий, Зарплата −100,00 USD, Зміни не збережено')
    fireEvent.click(pill())
    await act(async () => {})
    expect(screen.getByTestId('opened-row')).toHaveTextContent('tx-1')
    // The lost action may have been a deletion that landed: then only the deleted rows have it.
    expect(isSavedRowDeleted()).toBe(true)
    expect(screen.getByTestId('requested')).toBeEmptyDOMElement()
  })

  it('the corner tells it before the newer refusal of another edit', async () => {
    showPill()
    await ORDERS[0][1]()
    await edit(30, { id: 'tx-2', amount: '7.00' }).fail(http(400))
    expect(plain(pill())).toContain('Результат невідомийЗарплата −100,00 USD')
  })

  it('a save that is only on its way does not hide the payment', async () => {
    await pay(tx({ ...salary }))
    setSessionCheck({ confirmUserId: () => new Promise(() => {}), knownUserId: () => 'adm' })
    const { row } = edit(25, salary)
    page(<RowStatusPill tx={row} />)
    // A repeated save asks first who is signed in: until then it is only on its way.
    act(() => {
      void sendEdit('adm', {
        kind: 'admin',
        tx: row,
        request: { notes: 'Нове' },
        form: { ...editFormOf(row), notes: 'Нове' },
        run: () => Promise.resolve(row),
        refresh: () => {},
        onSaved: () => {},
        onGone: () => {},
        isFirstSend: false,
      })
    })
    expect(screen.getByTestId('tx-row-write-unknown-tx-1')).toHaveTextContent(UNKNOWN)
    expect(screen.queryByTestId('tx-row-write-pending-tx-1')).not.toBeInTheDocument()
  })

  it('«Оновити» of the notice reads the row again for the payment', async () => {
    await ORDERS[0][1]()
    const onRefresh = vi.fn(() => Promise.resolve(true))
    page(<RowWriteUnknownBanner txId="tx-1" onRefresh={onRefresh} />)
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Оновити' })))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })
})

it('the notice of an edit checks that edit and cannot be put away', async () => {
  const onRefresh = vi.fn(() => Promise.resolve(true))
  getTransaction.mockRejectedValue(lostAnswer)
  const { fail } = edit(5)
  await fail(lostAnswer)
  render(<RowWriteUnknownBanner txId="tx-1" onRefresh={onRefresh} />, { wrapper: I18nTestProvider })
  expect(screen.getByTestId('row-write-unknown-banner')).toHaveTextContent(
    'Невідомо, чи збережено зміни',
  )
  expect(screen.queryByRole('button', { name: 'Зрозуміло' })).not.toBeInTheDocument()
  const said = screen.getByTestId('row-write-unknown-banner-text')
  expect(said).toHaveTextContent('Оновіть, щоб перевірити, чи збережено зміни.')
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Оновити' })))
  expect(screen.getByTestId('row-write-unknown-banner-text')).toHaveTextContent(
    'Не вдалося перевірити. Спробуйте ще раз трохи пізніше.',
  )
  const reads = getTransaction.mock.calls.length
  // After the server limit an unchanged row means that nothing was saved.
  vi.setSystemTime(NOON + 5 * 60_000 + SERVER_LIMIT_MS + 1)
  getTransaction.mockResolvedValue(tx({ type: 'EXPENSE' }))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Оновити' })))
  expect(getTransaction).toHaveBeenCalledTimes(reads + 1)
  expect(onRefresh).not.toHaveBeenCalled()
  expect(screen.queryByTestId('row-write-unknown-banner')).not.toBeInTheDocument()
})

describe('which edit or create takes the one pill', () => {
  /** What becomes of an edit or a create sent at 12:MM; its amount names it in the pill. */
  const ends = {
    saving: () => Promise.resolve(),
    refused: (fail: (e: unknown) => Promise<void>) => fail(http(400)),
    unknown: (fail: (e: unknown) => Promise<void>) => fail(lostAnswer),
    check: async (fail: (e: unknown) => Promise<void>, minute: number) => {
      getTransaction.mockResolvedValueOnce(
        tx({ type: 'EXPENSE', notes: 'Чуже', updatedAt: '2026-12-20T12:30:00.000Z' }),
      )
      vi.setSystemTime(NOON + minute * 60_000 + SERVER_LIMIT_MS + 1)
      await fail(lostAnswer)
    },
  }
  type End = keyof typeof ends
  const put = async (id: string, minute: number, end: End) => {
    const { fail } = edit(minute, { id, amount: `${minute}.00` })
    await ends[end](fail, minute)
  }

  it.each<[End, number, End, number]>([
    ['unknown', 1, 'refused', 2],
    ['unknown', 2, 'refused', 1],
    ['check', 1, 'refused', 2],
    ['check', 2, 'refused', 1],
    ['refused', 1, 'saving', 2],
    ['refused', 2, 'saving', 1],
    ['refused', 2, 'refused', 1],
  ])('an edit %s at 12:0%i goes before one %s at 12:0%i', async (a, at, b, bAt) => {
    getTransaction.mockRejectedValue(lostAnswer)
    showPill()
    await put('b', bAt, b)
    await put('a', at, a)
    expect(plain(pill())).toContain(`−${at},00 USD`)
    resetEdits()
    resetRowWrites()
    await put('a', at, a)
    await put('b', bAt, b)
    expect(plain(pill())).toContain(`−${at},00 USD`)
  })

  it.each<['edit' | 'create', End, number, 'refused' | 'unknown', number]>([
    ['edit', 'unknown', 1, 'refused', 9],
    ['edit', 'refused', 9, 'refused', 1],
    ['create', 'refused', 5, 'refused', 5],
    ['create', 'refused', 1, 'refused', 9],
    ['create', 'saving', 9, 'refused', 1],
    ['create', 'refused', 9, 'unknown', 1],
  ])('%s: an edit %s at 12:0%i, a create %s at 12:0%i', async (first, end, at, created, cAt) => {
    getTransaction.mockRejectedValue(lostAnswer)
    showPill()
    await put('one', at, end)
    const create = answers()
    vi.setSystemTime(NOON + cAt * 60_000)
    act(() => void sendCreate('adm', content({ send: create.send })))
    await create.fail(created === 'refused' ? http(400) : noAnswer())
    expect(screen.queryByTestId('edit-pill') !== null).toBe(first === 'edit')
    expect(screen.queryByTestId('money-pill') !== null).toBe(first === 'create')
  })

  it.each<[End, string, string]>([
    ['saving', 'Зберігаємо зміни', 'loader'],
    ['refused', 'Зміни не збережено', 'alert'],
    ['check', 'Перевірте транзакцію', 'question|help'],
  ])('%s: says so, with its own picture', async (end, text, icon) => {
    showPill()
    await put('one', 1, end)
    expect(pill()).toHaveTextContent(text)
    expect(pill().innerHTML).toMatch(new RegExp(`lucide-(circle-)?(${icon})`))
  })

  it('an answer that never came is told apart from a check that failed', async () => {
    const reading = answers()
    getTransaction.mockImplementation(() => reading.send(''))
    showPill()
    await put('one', 1, 'unknown')
    expect(pill()).toHaveTextContent('Невідомо, чи збережено зміни')
    expect(pill().innerHTML).toMatch(/lucide-(circle-)?(question|help)/)
    await reading.fail(lostAnswer)
    expect(pill()).toHaveTextContent('Не вдалося перевірити')
  })

  it('a check that found the row as it was: the changes are not saved', async () => {
    showPill()
    const { fail, row } = edit(1)
    getTransaction.mockResolvedValue(row)
    vi.setSystemTime(NOON + 60_000 + SERVER_LIMIT_MS + 1)
    await fail(lostAnswer)
    expect(pill()).toHaveAttribute('data-phase', 'unchanged')
    expect(pill()).toHaveTextContent('Зміни не збережено')
    expect(pill().innerHTML).toMatch(/lucide-(circle-)?alert/)
  })
})

describe('the mark of the row while its edit is not settled', () => {
  const mark = (row: TransactionDto) =>
    render(<RowStatusPill tx={row} />, { wrapper: I18nTestProvider })

  it('a repeated save that first asks who is signed in is already on its way', async () => {
    const { fail, row } = edit(1)
    await fail(http(400))
    mark(row)
    setSessionCheck({ confirmUserId: () => new Promise(() => {}), knownUserId: () => 'adm' })
    edit(2)
    expect(screen.getByTestId('tx-row-write-pending-tx-1')).toHaveTextContent('Зберігається')
  })

  it('no answer: being checked, then the person is asked to look', async () => {
    const reading = answers()
    getTransaction.mockImplementation(() => reading.send(''))
    const { fail, row } = edit(1)
    mark(row)
    await fail(lostAnswer)
    const unknown = () => screen.getByTestId('tx-row-write-unknown-tx-1')
    expect(unknown()).toHaveTextContent('Результат невідомийПеревіряємо')
    await reading.fail(lostAnswer)
    expect(unknown()).toHaveTextContent(/^Перевірте транзакцію$/)
  })

  it('after a reload the edit itself is not known any more: only the row can tell', async () => {
    getTransaction.mockRejectedValue(lostAnswer)
    const { fail, row } = edit(1)
    await fail(lostAnswer)
    resetEdits()
    mark(row)
    expect(screen.getByTestId('tx-row-write-unknown-tx-1')).toHaveTextContent(
      /^Перевірте транзакцію$/,
    )
  })
})

describe('an edit refused because the row has changed', () => {
  const rejectedOnly = http(400, {
    statusCode: 400,
    code: 'FINANCE_EDIT_REJECTED_ONLY',
    message: 'raw',
  })

  it('the pill and the row say that somebody changed it', async () => {
    getTransaction.mockResolvedValue(tx({ notes: 'Чуже', updatedAt: 'later' }))
    const { fail, row } = edit(1)
    render(
      <>
        <MoneyPill />
        <RowStatusPill tx={row} />
      </>,
      { wrapper: I18nTestProvider },
    )
    await fail(rejectedOnly)
    expect(pill()).toHaveTextContent('Транзакцію вже змінили')
    expect(screen.getByTestId('tx-edit-check-tx-1')).toHaveTextContent('Транзакцію вже змінили')
  })

  it('a row that cannot be read says so, and one that is gone leaves no edit', async () => {
    getTransaction.mockRejectedValueOnce(lostAnswer)
    showPill()
    const { fail } = edit(1)
    await fail(rejectedOnly)
    expect(pill()).toHaveTextContent('Не вдалося перевірити')
    getTransaction.mockRejectedValueOnce(http(404))
    await act(() => checkEdit('tx-1'))
    expect(screen.queryByTestId('edit-pill')).not.toBeInTheDocument()
  })
})
