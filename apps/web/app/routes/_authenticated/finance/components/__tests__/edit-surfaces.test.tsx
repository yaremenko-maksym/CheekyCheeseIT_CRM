/**
 * Where an edit shows once its form is closed: the pill on every screen, the mark on its row and
 * the notice in the detail.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const route = vi.hoisted(() => ({ path: '/finance', navigate: vi.fn(() => Promise.resolve()) }))
const viewer = vi.hoisted(() => ({ current: { id: 'adm' } }))
const getTransaction = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => route.navigate,
  useRouterState: ({ select }: { select: (s: object) => unknown }) =>
    select({ location: { pathname: route.path } }),
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer.current }) }))
vi.mock('@/lib/reload-guard', () => ({ holdReload: () => () => {} }))
vi.mock('../../api', () => ({ financeApi: { getTransaction } }))

import { setSessionCheck } from '@/lib/session-check'
import { resetCreateDrafts, sendCreate } from '../../create-drafts'
import { clearSavedRow } from '../../open-saved-row'
import { editFormOf, type EditRequest } from '../../edit-request'
import { resetEdits, sendEdit, useEditRequest, useShownEdit } from '../../edit-writes'
import { SERVER_LIMIT_MS, resetRowWrites } from '../../row-writes'
import { MoneyPill } from '../MoneyPill'
import { RowStatusPill } from '../TransactionList'
import { RowWriteUnknownBanner } from '../RowWriteUnknownBanner'
import { answers, content, http, noAnswer, tx } from '../../__tests__/draft-fixtures'

const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const pill = () => screen.getByTestId('edit-pill')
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
  viewer.current = { id: 'adm' }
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
    expect(pill()).toHaveAccessibleName(
      /^Зміни не збережено: Витрата −100,00\sUSD, надіслано о 12:05\. Відкрити$/,
    )
    expect(screen.queryByTestId('edit-pill-check')).not.toBeInTheDocument()
  })

  it('no answer: the check that failed is repeated from here, one press one read', async () => {
    showPill()
    const { fail } = edit(5)
    getTransaction.mockRejectedValue(lostAnswer)
    await fail(lostAnswer)
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    expect(plain(pill())).toContain('Не вдалося перевірити')
    const reads = getTransaction.mock.calls.length
    getTransaction.mockReturnValue(new Promise(() => {}))
    const again = screen.getByTestId('edit-pill-check')
    fireEvent.click(again)
    expect(again).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(again)
    expect(getTransaction).toHaveBeenCalledTimes(reads + 1)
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
    viewer.current = { id: 'other' }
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

it('the notice of an edit checks that edit and cannot be put away', async () => {
  const onRefresh = vi.fn()
  getTransaction.mockRejectedValue(lostAnswer)
  const { fail } = edit(5)
  await fail(lostAnswer)
  render(<RowWriteUnknownBanner txId="tx-1" onRefresh={onRefresh} />, { wrapper: I18nTestProvider })
  expect(screen.getByTestId('row-write-unknown-banner')).toHaveTextContent(
    'Невідомо, чи збережено зміни',
  )
  expect(screen.queryByRole('button', { name: 'Зрозуміло' })).not.toBeInTheDocument()
  const reads = getTransaction.mock.calls.length
  // After the server limit an unchanged row means that nothing was saved.
  vi.setSystemTime(NOON + 5 * 60_000 + SERVER_LIMIT_MS + 1)
  getTransaction.mockResolvedValue(tx({ type: 'EXPENSE' }))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Оновити' })))
  expect(getTransaction).toHaveBeenCalledTimes(reads + 1)
  expect(onRefresh).not.toHaveBeenCalled()
  expect(screen.queryByTestId('row-write-unknown-banner')).not.toBeInTheDocument()
})
