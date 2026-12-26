/** The next page load after a closed tab: what it says about the creates that tab had sent. */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))
const me = vi.hoisted(() => ({ id: 'adm', role: 'ADMIN' }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: me }) }))
vi.mock('@/hooks/use-device-class', async (original) => ({
  ...(await original<object>()),
  useDeviceClass: () => 'desktop',
}))

import { resetCreateDrafts, useSheetRequest } from '../../create-drafts'
import { forgetOwnSends, writeSendMarker, type SendMarker } from '../../create-send-markers'
import { LostSendsDialog } from '../LostSendsDialog'
import { tx } from '../../__tests__/draft-fixtures'

const NOON = new Date(2026, 11, 20, 12, 0).getTime()
const at = (ms: number) => new Date(NOON + ms).toISOString()
const plain = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ')
const left = () =>
  Object.keys(JSON.parse(localStorage.getItem('crm:new-transaction-sent:adm') ?? '{}') as object)

function lose(id: string, over: Partial<SendMarker> = {}) {
  writeSendMarker('adm', id, { t: NOON, phase: 'sent', amount: -100, currency: 'USD', ...over })
  forgetOwnSends()
}
async function show() {
  const view = render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <LostSendsDialog userId="adm" />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  // The markers are read against the open tabs first.
  await act(async () => {})
  return view
}

beforeEach(async () => {
  await loadCatalog('uk')
  vi.useFakeTimers({ now: NOON + 10_000, shouldAdvanceTime: true })
  me.role = 'ADMIN'
  localStorage.clear()
  forgetOwnSends()
  resetCreateDrafts()
  get.mockReset().mockResolvedValue({ data: [], headers: {} })
})
afterEach(() => vi.useRealTimers())

it('nothing was lost: nothing is said', async () => {
  const { container } = await show()
  expect(container).toBeEmptyDOMElement()
  expect(get).not.toHaveBeenCalled()
})

describe('a create that had failed', () => {
  it('is named and forgotten once read', async () => {
    lose('a', { phase: 'failed' })
    await show()
    const card = screen.getByTestId('lost-failed')
    expect(plain(card)).toContain('Транзакцію не збережено')
    expect(plain(card)).toContain(
      'Транзакцію −100,00 USD не збережено: о 12:00 збереження не вдалося.',
    )
    fireEvent.click(screen.getByTestId('lost-failed-safe'))
    expect(screen.queryByTestId('lost-failed')).not.toBeInTheDocument()
    expect(left()).toEqual([])
  })

  it('its amount opens as text the field reads back as the same number', async () => {
    lose('a', { phase: 'failed', amount: 45.125 })
    const request = renderHook(() => useSheetRequest()).result
    await show()
    fireEvent.click(screen.getByTestId('lost-failed-act'))
    expect(request.current).toMatchObject({ prefill: { amount: '45,1250' } })
  })

  it('in English its amount has a point (L-1)', async () => {
    await loadCatalog('en')
    lose('a', { phase: 'failed', amount: 1250.5 })
    const request = renderHook(() => useSheetRequest()).result
    await show()
    fireEvent.click(screen.getByTestId('lost-failed-act'))
    expect(request.current).toMatchObject({ prefill: { amount: '1250.5' } })
  })

  it('«Створити ще раз» opens a form with its amount and currency', async () => {
    lose('a', { phase: 'failed', amount: -12.5, currency: 'EUR' })
    const request = renderHook(() => useSheetRequest()).result
    await show()
    fireEvent.click(screen.getByTestId('lost-failed-act'))
    expect(request.current).toEqual({ userId: 'adm', prefill: { amount: '12,5', currency: 'EUR' } })
    expect(left()).toEqual([])
  })

  it('several are one card with the earliest time, from another day with its date', async () => {
    lose('a', { phase: 'failed', t: NOON })
    lose('b', { phase: 'failed', t: NOON - 86_400_000 })
    await show()
    const card = screen.getByTestId('lost-failed')
    expect(plain(card)).toContain('2 транзакції не збережено: збереження не вдалося.')
    expect(plain(card)).toContain('Найраніший час надсилання: 19.12.2026 12:00.')
    expect(screen.queryByTestId('lost-failed-act')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('lost-failed-safe'))
    expect(left()).toEqual([])
  })
})

describe('a create without an answer', () => {
  it('comes before the failed ones and is never offered to be created again', async () => {
    lose('f', { phase: 'failed' })
    lose('s')
    await show()
    expect(screen.queryByTestId('lost-failed')).not.toBeInTheDocument()
    const card = screen.getByTestId('lost-sent')
    expect(plain(card)).toContain('Результат невідомий')
    expect(plain(card)).toContain('Результат збереження транзакції −100,00 USD о 12:00 невідомий.')
    expect(card).not.toHaveTextContent('Створити ще раз')
    fireEvent.click(screen.getByTestId('lost-sent-safe'))
    expect(screen.getByTestId('lost-failed')).toBeInTheDocument()
    // Not checked, so the next page load asks again.
    expect(left()).toContain('s')
  })

  it('several are named by their number and the earliest time', async () => {
    lose('a')
    lose('b', { t: NOON - 60_000 })
    await show()
    expect(plain(screen.getByTestId('lost-sent'))).toContain(
      'Результат збереження 2 транзакцій невідомий. Найраніший час надсилання: 11:59.',
    )
  })
})

it('the answer about another person, late, is not shown to the next one', async () => {
  lose('a')
  writeSendMarker('eve', 'e', { t: NOON, phase: 'failed', amount: -7, currency: 'USD' })
  forgetOwnSends()
  const answers: ((locks: object) => void)[] = []
  vi.stubGlobal('navigator', {
    language: 'uk',
    locks: { query: () => new Promise((resolve) => answers.push(resolve)) },
  })
  try {
    const dialog = (userId: string) => (
      <I18nTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <LostSendsDialog userId={userId} />
        </QueryClientProvider>
      </I18nTestProvider>
    )
    const { rerender } = render(dialog('adm'))
    rerender(dialog('eve'))
    const answer = (n: number) => act(async () => answers[n]!({ held: [], pending: [] }))
    await answer(1)
    expect(plain(screen.getByTestId('lost-failed'))).toContain('−7,00 USD')
    await answer(0)
    expect(screen.getByTestId('lost-failed')).toBeInTheDocument()
    expect(screen.queryByTestId('lost-sent')).not.toBeInTheDocument()
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('its check sheet', () => {
  const check = async () => {
    await show()
    expect(screen.getByTestId('lost-sent-safe')).toHaveTextContent('Закрити')
    fireEvent.click(screen.getByTestId('lost-sent-act'))
    await screen.findByText(/^Оновлено о /)
  }
  const close = () => screen.getByTestId('lost-check-close')

  it('once it is settled the failed ones are told', async () => {
    get.mockResolvedValue({ data: [tx({ id: 'same', createdAt: at(-199_000) })], headers: {} })
    lose('f', { phase: 'failed' })
    lose('a', { t: NOON - 200_000 })
    await check()
    fireEvent.click(close())
    expect(screen.getByTestId('lost-failed')).toBeInTheDocument()
    expect(left()).toEqual(['f'])
  })

  it('lists the own new records; only a similar one is pointed at, never a match', async () => {
    get.mockResolvedValue({
      data: [
        tx({ id: 'same', createdAt: at(1000) }),
        tx({ id: 'other', amount: '7', createdAt: at(2000) }),
        tx({ id: 'edge', createdAt: at(-300_000) }),
        tx({ id: 'old', createdAt: at(-300_001) }),
      ],
      headers: { date: new Date(NOON + 10_000).toUTCString() },
    })
    lose('a')
    await check()
    expect(screen.getAllByTestId('check-list-row').map((r) => r.dataset.tag)).toEqual([
      'new',
      'similar',
      'earlier',
    ])
    expect(screen.getByText(/Знайдено схожу$/)).toBeInTheDocument()
    expect(screen.getByText('Лише ваші записи з 11:55')).toBeInTheDocument()
  })

  it('reads the send time on the clock of the server, and points at nothing that is only new', async () => {
    get.mockResolvedValue({
      data: [
        tx({ id: 'other', amount: '7', createdAt: at(61_000) }),
        tx({ id: 'before', createdAt: at(1000) }),
      ],
      headers: { date: new Date(NOON + 70_000).toUTCString() },
    })
    lose('a')
    await check()
    expect(screen.getAllByTestId('check-list-row').map((r) => r.dataset.tag)).toEqual([
      'new',
      'earlier',
    ])
    expect(screen.queryByText(/Знайдено схожу/)).not.toBeInTheDocument()
  })

  it('closed while the server may still write: the question stays for the next load', async () => {
    lose('a')
    await check()
    expect(close()).toHaveTextContent('Закрити')
    expect(screen.getByText(/Сервер міг зберегти транзакцію із запізненням/)).toBeInTheDocument()
    expect(screen.queryByText(/Знайдено схожу/)).not.toBeInTheDocument()
    fireEvent.click(close())
    await waitFor(() => expect(screen.queryByTestId('lost-check-sheet')).not.toBeInTheDocument())
    expect(screen.queryByTestId('lost-sent')).not.toBeInTheDocument()
    expect(left()).toEqual(['a'])
  })

  it('160 seconds after the latest send the fresh list is final and the marker goes', async () => {
    lose('a', { t: NOON - 60_000 })
    lose('b')
    await check()
    await act(() => vi.advanceTimersByTimeAsync(148_000))
    // The renders of that time come with the end of `act`; a reading they start needs a moment more.
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(close()).toHaveTextContent('Закрити')
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    await waitFor(() => expect(close()).toHaveTextContent('Зрозуміло'))
    expect(screen.getByText('Якщо транзакції тут немає, створіть її знову.')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByTestId('lost-check-sheet'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('lost-check-sheet')).not.toBeInTheDocument())
    expect(left()).toEqual([])
  })
})

describe('a tab that closes while this one is open (M-3)', () => {
  const back = () => act(async () => void window.dispatchEvent(new Event('focus')))
  const visible = async (state: DocumentVisibilityState) => {
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    spy.mockRestore()
  }

  it.each([
    ['the window gets the focus', back],
    ['the page is shown again', () => visible('visible')],
  ])('is told of once %s', async (_when, comeBack) => {
    await show()
    lose('a')
    expect(screen.queryByTestId('lost-sent')).not.toBeInTheDocument()
    await comeBack()
    expect(screen.getByTestId('lost-sent')).toBeInTheDocument()
  })

  it('a page that is only hidden asks nothing', async () => {
    await show()
    lose('a')
    await visible('hidden')
    expect(screen.queryByTestId('lost-sent')).not.toBeInTheDocument()
  })

  it('what was put off stays so, a later loss is told alone', async () => {
    lose('a')
    await show()
    fireEvent.click(screen.getByTestId('lost-sent-safe'))
    await back()
    expect(screen.queryByTestId('lost-sent')).not.toBeInTheDocument()
    lose('b', { amount: -7 })
    await back()
    expect(plain(screen.getByTestId('lost-sent'))).toContain('−7,00 USD')
    expect(left()).toEqual(['a', 'b'])
  })

  it('a card that is open does not change under the hand', async () => {
    lose('a')
    await show()
    lose('b')
    await back()
    expect(plain(screen.getByTestId('lost-sent'))).toContain('−100,00 USD')
    fireEvent.click(screen.getByTestId('lost-sent-safe'))
    await act(async () => {})
    // The one that came meanwhile is told next.
    expect(screen.getByTestId('lost-sent')).toBeInTheDocument()
  })

  it('a page that is gone listens no more', async () => {
    lose('a')
    const query = vi.fn(() => new Promise(() => {}))
    vi.stubGlobal('navigator', { ...navigator, locks: { query } })
    const added = [window, document].map((target) => vi.spyOn(target, 'addEventListener'))
    const removed = [window, document].map((target) => vi.spyOn(target, 'removeEventListener'))
    const { unmount } = await show()
    expect(query).toHaveBeenCalledTimes(1)
    unmount()
    for (const [i, type] of ['focus', 'visibilitychange'].entries()) {
      const [, listener] = added[i]!.mock.calls.find(([name]) => name === type)!
      expect(removed[i]).toHaveBeenCalledWith(type, listener)
    }
    await back()
    await visible('visible')
    expect(query).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
})

it('a create sent again is looked for from its first send, and trusted after its last', async () => {
  get.mockResolvedValue({
    data: [tx({ id: 'first', createdAt: at(-600_000 + 1000) })],
    headers: { date: new Date(NOON + 10_000).toUTCString() },
  })
  lose('a', { t: NOON - 600_000, last: NOON })
  await show()
  expect(plain(screen.getByTestId('lost-sent'))).toContain('о 11:50 невідомий')
  fireEvent.click(screen.getByTestId('lost-sent-act'))
  await screen.findByText(/^Оновлено о /)
  expect(screen.getByTestId('check-list-row')).toHaveAttribute('data-tag', 'similar')
  expect(screen.getByTestId('lost-check-close')).toHaveTextContent('Закрити')
})

it('each record says how it stands to the lost create', async () => {
  get.mockResolvedValue({
    data: [
      tx({ id: 'similar', createdAt: at(3000) }),
      tx({ id: 'new', amount: '55.00', createdAt: at(2000) }),
      tx({ id: 'earlier', createdAt: at(-10_000) }),
    ],
    headers: { date: new Date(NOON + 10_000).toUTCString() },
  })
  lose('a')
  await show()
  fireEvent.click(screen.getByTestId('lost-sent-act'))
  await screen.findByText(/^Оновлено о /)
  expect(
    screen.getAllByTestId('check-list-row').map((row) => /Схожа|Нова|Раніше/.exec(plain(row))?.[0]),
  ).toEqual(['Схожа', 'Нова', 'Раніше'])
})

it('a page that is gone before the markers are read says nothing', async () => {
  lose('a')
  const { unmount } = render(
    <I18nTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <LostSendsDialog userId="adm" />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
  unmount()
  await act(async () => {})
  expect(screen.queryByTestId('lost-sent')).not.toBeInTheDocument()
})

it.each([
  ['ADMIN', '−100,00 USD'],
  ['MANAGER', '100,00 USD'],
])('the amount a %s reads: %s', async (role, text) => {
  me.role = role
  lose('a', { phase: 'failed' })
  await show()
  const card = plain(screen.getByTestId('lost-failed'))
  expect(card).toContain(text)
  expect(card.includes('−')).toBe(role === 'ADMIN')
})
