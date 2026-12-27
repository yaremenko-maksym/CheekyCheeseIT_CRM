/**
 * Where a kept draft shows once its sheet is closed: the pill on every screen, the pinned rows above
 * the list, the dot on «+» and the name of the create button.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const route = vi.hoisted(() => ({ path: '/finance', navigate: vi.fn(() => Promise.resolve()) }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => route.navigate,
  useRouterState: ({ select }: { select: (s: object) => unknown }) =>
    select({ location: { pathname: route.path } }),
}))
const me = vi.hoisted(() => ({ id: 'adm', role: 'ADMIN' }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: me }) }))
vi.mock('@/lib/reload-guard', () => ({ holdReload: () => () => {} }))

import { resetCreateDrafts, sendAgain, sendCreate, useSheetRequest } from '../../create-drafts'
import {
  clearSavedRow,
  isSavedRowDeleted,
  openSavedRow,
  useSavedRowRequest,
} from '../../open-saved-row'
import { addRowFailure, resetRowFailures, type RowFailure } from '../../row-failures'
import { MoneyPill } from '../MoneyPill'
import { DraftsBadge, PinnedDrafts } from '../PinnedDrafts'
import { answers, content, http, noAnswer } from '../../__tests__/draft-fixtures'
import { setSessionCheck } from '@/lib/session-check'

const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const pill = () => screen.getByTestId('money-pill')
const live = () => screen.getByTestId('money-pill-live')
const rows = () => screen.queryAllByTestId('draft-row')

const requested = (): unknown => JSON.parse(screen.getByTestId('requested').textContent ?? '')
function Page({ pinned = true }: { pinned?: boolean }) {
  const request = useSheetRequest()
  return (
    <>
      <button>
        Нова транзакція
        <DraftsBadge />
      </button>
      {pinned && <PinnedDrafts className="pinned" />}
      <MoneyPill />
      <output data-testid="requested">{JSON.stringify(request)}</output>
      <output data-testid="saved-row">{useSavedRowRequest()}</output>
    </>
  )
}
const show = (pinned = true) => render(<Page pinned={pinned} />, { wrapper: I18nTestProvider })

/** Sends at 14:MM local time and returns the server of it. */
function send(minute: number, over: Parameters<typeof content>[0] = {}) {
  const server = answers()
  vi.setSystemTime(new Date(2026, 11, 20, 14, minute))
  let id = ''
  act(() => {
    id = sendCreate('adm', content({ send: server.send, ...over }))
  })
  return { ...server, id }
}
async function failed(minute: number, over?: Parameters<typeof content>[0]) {
  const draft = send(minute, over)
  await draft.fail(http(400))
  return draft
}
async function unknown(minute: number, over?: Parameters<typeof content>[0]) {
  const draft = send(minute, over)
  await draft.fail(noAnswer())
  return draft
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await loadCatalog('uk')
  localStorage.clear()
  resetCreateDrafts()
  clearSavedRow()
  route.path = '/finance'
  me.role = 'ADMIN'
  route.navigate.mockClear()
  return () => vi.useRealTimers()
})

describe('the pill', () => {
  it('is not there without a draft; its live region is, so the first result is announced', () => {
    show()
    expect(screen.queryByTestId('money-pill')).not.toBeInTheDocument()
    expect(live()).toBeEmptyDOMElement()
    expect(live()).toHaveAttribute('role', 'status')
  })

  it('saving: the amount, nothing announced, a press opens the draft', () => {
    show()
    const { id } = send(32)
    expect(pill()).toHaveAttribute('data-phase', 'saving')
    expect(plain(pill())).toBe('Зберігаємо −100,00 USDВідкрити')
    expect(pill()).toHaveAccessibleName(/^Зберігаємо −100,00\sUSD\. Відкрити$/)
    expect(live()).toBeEmptyDOMElement()
    fireEvent.click(pill())
    expect(requested()).toEqual({ draftId: id })
    expect(route.navigate).not.toHaveBeenCalled()
  })

  it('failed: what, the kind and the send time', async () => {
    show()
    await failed(32)
    expect(pill()).toHaveAttribute('data-phase', 'failed')
    expect(plain(pill())).toBe('Не збережено −100,00 USDЗарплата14:32Відкрити')
    expect(pill()).toHaveAccessibleName(
      /^Не збережено −100,00\sUSD, зарплата, надіслано о 14:32\. Відкрити$/,
    )
    expect(plain(live())).toBe('Транзакцію не збережено, −100,00 USD, 14:32')
  })

  it('unknown: the result, the amount and the send time', async () => {
    show()
    await unknown(5)
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    expect(plain(pill())).toBe('Результат невідомий−100,00 USD14:05Відкрити')
    expect(pill()).toHaveAccessibleName(
      /^Результат невідомий, −100,00\sUSD, надіслано о 14:05\. Відкрити$/,
    )
    expect(plain(live())).toBe('Невідомо, чи транзакцію збережено, −100,00 USD, 14:05')
  })

  it('the draft that needs the person most comes first: unknown, failed, then on its way', async () => {
    show()
    send(1, { amount: 1 })
    expect(pill()).toHaveAttribute('data-phase', 'saving')
    await failed(2, { amount: 2 })
    expect(pill()).toHaveAttribute('data-phase', 'failed')
    expect(plain(pill())).toContain('−2,00')
  })

  it('of two on their way it shows the older', () => {
    show()
    send(9, { amount: 9 })
    send(3, { amount: 3 })
    expect(plain(pill())).toContain('−3,00')
  })

  it('several waiting: the newest with its amount, the others are «Ще» beside it (RF-L-10)', async () => {
    show()
    await failed(1, { amount: 1 })
    expect(screen.queryByTestId('money-pill-more')).not.toBeInTheDocument()
    const { id } = await failed(2, { amount: 2 })
    expect(plain(pill())).toBe('Не збережено −2,00 USDЗарплата14:02Відкрити')
    const more = screen.getByTestId('money-pill-more')
    expect(more).toHaveTextContent(/^Ще 1$/)
    expect(more).toHaveAccessibleName('Ще 1 незбережена транзакція')
    // One control never sits in the other.
    expect(pill()).not.toContainElement(more)
    fireEvent.click(more)
    await waitFor(() => expect(rows()[0]).toHaveFocus())
    expect(requested()).toBeNull()
    fireEvent.click(pill())
    expect(requested()).toEqual({ draftId: id })
  })

  it('an unknown one stands before a newer failed one', async () => {
    show()
    await unknown(1, { amount: 1 })
    await failed(2, { amount: 2 })
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    expect(screen.getByTestId('money-pill-more')).toHaveTextContent('Ще 1')
  })

  it('announces the result that came last', async () => {
    show()
    const first = send(1, { amount: 1 })
    await failed(2, { amount: 2 })
    vi.setSystemTime(new Date(2026, 11, 20, 14, 40))
    await first.fail(noAnswer())
    expect(plain(live())).toBe('Невідомо, чи транзакцію збережено, −1,00 USD, 14:40')
    await failed(45, { amount: 3 })
    expect(plain(live())).toBe('Транзакцію не збережено, −3,00 USD, 14:45')
  })

  it('a saved create is no pill', async () => {
    show()
    const { ok } = send(1, { refresh: () => new Promise(() => {}) })
    await ok()
    expect(screen.queryByTestId('money-pill')).not.toBeInTheDocument()
  })

  it('on another screen a press leads to Фінанси first, then opens', async () => {
    route.path = '/projects'
    show(false)
    const { id } = await failed(1)
    fireEvent.click(pill())
    expect(route.navigate).toHaveBeenCalledWith({ to: '/finance' })
    await waitFor(() => expect(requested()).toEqual({ draftId: id }))
  })

  it.each([
    ['/projects', [[{ to: '/finance' }]]],
    ['/finance', []],
  ])('«Відкрити» of the snackbar on %s', (path, navigations) => {
    route.path = path
    show(false)
    expect(route.navigate).not.toHaveBeenCalled()
    act(() => openSavedRow('tx-1', 'adm'))
    expect(route.navigate.mock.calls).toEqual(navigations)
  })
})

describe('the pinned rows', () => {
  it('nothing waits: no section, no badge, the plain name', () => {
    show()
    send(1)
    expect(screen.queryByTestId('pinned-drafts')).not.toBeInTheDocument()
    expect(screen.queryByTestId('drafts-badge')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Нова транзакція' })).toBeInTheDocument()
  })

  it('unknown results first, then by the send time; each names itself and opens', async () => {
    show()
    const late = await failed(30, { amount: 30 })
    await failed(10, { amount: 10 })
    await unknown(50, { amount: 50 })
    expect(screen.getByRole('region', { name: 'Чернетки' })).toHaveClass('pinned')
    expect(rows().map(plain)).toEqual([
      '−50,00 USD14:50Результат невідомийЗарплатаВідкрити',
      '−10,00 USD14:10Не збереженоЗарплатаВідкрити',
      '−30,00 USD14:30Не збереженоЗарплатаВідкрити',
    ])
    expect(rows().map((r) => r.dataset.phase)).toEqual(['unknown', 'failed', 'failed'])
    expect(rows()[2]).toHaveAccessibleName(/^Відкрити чернетку −30,00\sUSD, надіслано о 14:30$/)
    expect(screen.queryByTestId('drafts-fold')).not.toBeInTheDocument()
    fireEvent.click(rows()[2]!)
    expect(requested()).toEqual({ draftId: late.id })
  })

  it('a failed one that was sent earlier still stands under an unknown one', async () => {
    show()
    await unknown(50, { amount: 50 })
    await failed(10, { amount: 10 })
    expect(rows().map((r) => r.dataset.phase)).toEqual(['unknown', 'failed'])
  })

  it('from four on two stay and the rest folds', async () => {
    show()
    for (const minute of [1, 2, 3, 4]) await failed(minute)
    const fold = screen.getByTestId('drafts-fold')
    expect(rows()).toHaveLength(2)
    expect(plain(fold)).toBe('Ще 2 чернеткиПоказати')
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(fold)
    expect(rows()).toHaveLength(4)
    expect(plain(fold)).toBe('Згорнути')
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(fold)
    expect(rows()).toHaveLength(2)
  })

  describe('sent again, while the server is asked who is signed in (M-4)', () => {
    let answer!: (userId: string | undefined) => void
    beforeEach(() =>
      setSessionCheck({
        confirmUserId: () => new Promise((done) => (answer = done)),
        knownUserId: () => 'adm',
      }),
    )

    it('says so in its place, and leaves the rows when it is really sent', async () => {
      show()
      const { id } = await unknown(1)
      act(() => sendAgain(id))
      expect(rows().map(plain)).toEqual(['−100,00 USD14:01Перевіряємо вхідВідкрити'])
      expect(rows()[0]).toHaveAttribute('data-phase', 'unknown')
      expect(plain(pill())).toBe('Перевіряємо вхід−100,00 USD14:01Відкрити')
      expect(pill()).toHaveAccessibleName(/^Перевіряємо вхід, −100,00\sUSD\. Відкрити$/)
      expect(live()).toBeEmptyDOMElement()
      await act(async () => answer('adm'))
      expect(rows()).toHaveLength(0)
      expect(plain(pill())).toBe('Зберігаємо −100,00 USDВідкрити')
    })

    it('a check without an answer: the row and the announcement say why nothing was sent', async () => {
      show()
      const { id } = await unknown(1)
      act(() => sendAgain(id))
      await act(async () => answer(undefined))
      expect(rows().map(plain)).toEqual([
        '−100,00 USD14:01Вхід не перевірено, нічого не надісланоВідкрити',
      ])
      expect(plain(pill())).toBe('Результат невідомий−100,00 USD14:01Відкрити')
      expect(plain(live())).toBe(
        'Невідомо, чи транзакцію збережено, −100,00 USD, 14:01, Вхід не перевірено, нічого не надіслано',
      )
    })
  })
})

describe('the create button', () => {
  it('one waiting draft is a dot, two are a number; the name says the count', async () => {
    show()
    await failed(1)
    const badge = () => screen.getByTestId('drafts-badge')
    expect(badge()).toBeEmptyDOMElement()
    expect(badge()).toHaveAttribute('aria-hidden', 'true')
    const button = screen.getByRole('button', {
      name: 'Нова транзакція 1 чернетка потребує уваги',
    })
    await unknown(2)
    expect(within(button).getByText('2')).toBe(badge())
    expect(button).toHaveAccessibleName('Нова транзакція 2 чернетки потребують уваги')
  })
})

it('a MANAGER sees no sign: the pill, what it announces, the pinned row', async () => {
  me.role = 'MANAGER'
  show()
  await failed(32)
  for (const el of [pill(), live(), rows()[0]!]) {
    expect(plain(el)).toContain('100,00 USD')
    expect(plain(el)).not.toMatch(/[−+]/)
  }
  expect(pill().getAttribute('aria-label')).not.toMatch(/[−+]/)
})

describe('a refused write on a row, whose form was closed (RF-M-3)', () => {
  const PAID = { type: 'SALARY', amount: '70', currency: 'USD', receiverName: 'Олег' }
  const refused = (minute: number, over: Partial<RowFailure> = {}) =>
    act(() =>
      addRowFailure({
        action: 'salary',
        rows: [{ ...PAID, id: 'row' } as TransactionDto],
        sentAt: new Date(2026, 11, 20, 14, minute).getTime(),
        userId: 'adm',
        error: new Error('Дата раніше за дату транзакції'),
        ...over,
      }),
    )
  const failure = () => screen.queryByTestId('row-failure-pill')
  beforeEach(resetRowFailures)

  it('says the amount, what it was for, the other side and the time, once aloud', () => {
    show()
    refused(32)
    expect(plain(failure()!)).toBe(
      'Не збережено: −70,00 USDВиплата зарплати, Олег, о 14:32Дата раніше за дату транзакціїВідкрити',
    )
    expect(plain(live())).toBe(
      'Не збережено: −70,00 USD, Виплата зарплати, Олег, о 14:32. Дата раніше за дату транзакції',
    )
  })

  it.each([
    ['reject', 'Відхилення доходу'],
    ['attribution', 'Зміна менеджера'],
  ] as const)('%s is named «%s»', (action, name) => {
    show()
    refused(5, { action })
    expect(plain(failure()!)).toContain(`${name}, Олег, о 14:05`)
  })

  it('a payment of several rows is named by the first', () => {
    show()
    const second = { ...PAID, id: 'b', amount: '5', receiverName: 'Ніна' }
    refused(5, { action: 'confirm', rows: [{ ...PAID, id: 'a' }, second] as TransactionDto[] })
    expect(plain(failure()!)).toContain('Не збережено: −70,00 USDПідтвердження оплати, Олег,')
  })

  it('the other side is the one this person sees in the list', () => {
    show()
    const own = { ...PAID, id: 'a', senderName: 'Ніна', receiverId: 'adm', receiverName: 'Віктор' }
    refused(5, { rows: [own as TransactionDto] })
    expect(plain(failure()!)).toContain('Виплата зарплати, Віктор,')
    me.role = 'SENIOR'
    const share = { type: 'SENIOR_INCOME', amount: '70', currency: 'USD', senderId: 'adm' }
    refused(6, { action: 'payoutRequest', rows: [{ ...share, id: 'b' } as TransactionDto] })
    expect(plain(failure()!)).toContain('70,00 USDЗаявка на виплату, Рахунок компанії, о 14:06')
  })

  it.each([
    ['restore', true],
    ['salary', false],
  ] as const)('a press after %s asks for the row; it is still deleted: %s', (action, isDeleted) => {
    route.path = '/finance'
    show()
    refused(5, { action })
    fireEvent.click(failure()!)
    expect(failure()).not.toBeInTheDocument()
    expect(screen.getByTestId('saved-row')).toHaveTextContent('row')
    expect(isSavedRowDeleted()).toBe(isDeleted)
  })

  it('several incomes of one request are counted', () => {
    show()
    const rows = ['a', 'b'].map((id) => ({ ...PAID, id }) as TransactionDto)
    refused(5, { action: 'payoutRequest', rows })
    expect(plain(failure()!)).toBe(
      'Не збережено: 2 доходиЗаявка на виплату, о 14:05Дата раніше за дату транзакціїВідкрити',
    )
  })

  it('is told to the person who sent it only', () => {
    show()
    refused(32, { userId: 'another' })
    expect(failure()).not.toBeInTheDocument()
    expect(live()).toBeEmptyDOMElement()
  })

  it('stands after an unknown create, and beside a failed one the newer goes first', async () => {
    show()
    refused(10)
    const older = await failed(5)
    expect(failure()).toBeInTheDocument()
    expect(plain(live())).toContain('Виплата зарплати')
    await failed(20)
    expect(failure()).not.toBeInTheDocument()
    expect(plain(live())).toBe('Транзакцію не збережено, −100,00 USD, 14:20')
    refused(30)
    expect(failure()).toBeInTheDocument()
    await unknown(3)
    expect(pill()).toHaveAttribute('data-phase', 'unknown')
    expect(failure()).not.toBeInTheDocument()
    expect(older.id).not.toBe('')
  })

  it('of the same moment as a create the refusal goes first, in the corner and aloud', async () => {
    show()
    await failed(20)
    refused(20)
    expect(failure()).toBeInTheDocument()
    expect(plain(live())).toContain('Виплата зарплати')
  })

  it('aloud a create counts from its answer, not from when it was sent', async () => {
    show()
    const draft = send(5)
    vi.setSystemTime(new Date(2026, 11, 20, 14, 20))
    await draft.fail(http(400))
    refused(10)
    expect(plain(live())).toBe('Транзакцію не збережено, −100,00 USD, 14:20')
  })

  it('on another screen a press leads to Фінанси first, then the row is asked for', async () => {
    route.path = '/'
    show()
    refused(32)
    fireEvent.click(failure()!)
    expect(route.navigate).toHaveBeenCalledWith({ to: '/finance' })
    await waitFor(() => expect(failure()).not.toBeInTheDocument())
  })

  it('a DROP has no page of a row: the press only closes the message, and says so (R6-CR-L-2)', () => {
    me.role = 'DROP'
    route.path = '/routing'
    show()
    refused(32, { action: 'payoutRequest' })
    expect(plain(failure()!)).toContain('Дата раніше за дату транзакції')
    expect(failure()).toHaveTextContent(/Закрити$/)
    expect(failure()).not.toHaveTextContent('Відкрити')
    fireEvent.click(failure()!)
    expect(failure()).not.toBeInTheDocument()
    expect(route.navigate).not.toHaveBeenCalled()
  })
})
