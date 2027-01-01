/** A change of the manager whose answer was lost: what the open row says, and how it is settled. */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto, TransactionManagerAttributionBody } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'adm', role: 'ADMIN' } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}))
vi.mock('@/lib/axios', () => ({ api: { get } }))

import { getApiErrorMessage } from '@/lib/axios-utils'
import { ROW_WRITES_STORAGE_KEY } from '@/lib/persister'
import { setSessionCheck } from '@/lib/session-check'
import { clearSnackbars } from '@/lib/undo-toast'
import { toldNow } from '@/test/told'
import { resetRowFailures, useRowFailures } from '../../row-failures'
import {
  SERVER_LIMIT_MS,
  getRowWrite,
  loadRowWritesFromStorage,
  resetRowWrites,
  trackRowWrite,
} from '../../row-writes'
import { TransactionDetailDialog } from '../dialogs/TransactionDetailDialog'

const KOSTYA = '00000000-0000-4000-8000-000000000001'
const OLENA = '00000000-0000-4000-8000-000000000002'
const SENT = { managerId: KOSTYA, managerSharePercent: 26 }
const NOBODY = { managerId: null, managerSharePercent: null }
const TX = {
  id: 'tx-1',
  type: 'SALARY',
  status: 'PENDING',
  amount: '800',
  currency: 'USD',
  receiverId: 'junior',
  receiverName: 'Junior One',
  salaryMonth: '2026-12',
  txDate: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T08:00:00.000Z',
  managerId: OLENA,
  managerSharePercent: 26,
} as TransactionDto

const entry = (metadata: object) => ({
  id: '00000000-0000-4000-8000-00000000000a',
  action: 'ANY',
  actorId: null,
  actorName: null,
  metadata,
  createdAt: '2026-12-02T08:00:00.000Z',
})
const share = (after: object) => entry({ managerShare: { before: NOBODY, after } })

/** Every read but the journal of the row; the journal answers with the newest entry first. */
const serve = (journal: () => Promise<unknown>) =>
  get.mockImplementation((url: string) =>
    url.endsWith('/audit-log')
      ? journal()
      : Promise.resolve({ data: url === `/transactions/${TX.id}` ? TX : [] }),
  )
const journalReads = () =>
  get.mock.calls.filter(([url]) => String(url).endsWith('/audit-log')).length

/** The answer to the change was lost `ago` ms ago. */
async function lose(attribution?: TransactionManagerAttributionBody, ago = 0) {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - ago)
  await trackRowWrite(TX, () => Promise.reject({ response: { status: 504 } }), {
    ...(attribution && { attribution }),
  }).catch(() => undefined)
  now.mockRestore()
}

async function openRow() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  render(
    <QueryClientProvider client={qc}>
      <TransactionDetailDialog tx={TX} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  await screen.findByTestId('row-write-unknown-banner')
  return invalidate
}
const text = () => screen.getByTestId('row-write-unknown-banner-text')
const refresh = () => fireEvent.click(screen.getByRole('button', { name: 'Оновити' }))
const letGo = () => fireEvent.click(screen.getByRole('button', { name: 'Зрозуміло' }))
const settled = () =>
  waitFor(() => expect(screen.queryByTestId('row-write-unknown-banner')).not.toBeInTheDocument())
const refusals = () => renderHook(() => useRowFailures()).result.current

beforeEach(async () => {
  await loadCatalog('uk')
  setSessionCheck({ confirmUserId: () => Promise.resolve('adm'), knownUserId: () => 'adm' })
  resetRowWrites()
  resetRowFailures()
  clearSnackbars()
  get.mockReset()
  serve(() => Promise.resolve({ data: [] }))
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('a lost change of the manager', () => {
  it.each([
    ['uk', 'Оновіть, щоб перевірити, чи збережено зміну менеджера та його відсотка.'],
    ['en', 'Refresh to check whether the change of the manager and the percent was saved.'],
  ] as const)('%s: names what is not known, and no status', async (locale, advice) => {
    await loadCatalog(locale)
    await lose(SENT)
    await openRow()
    expect(text().textContent).toBe(advice)
  })

  it('the journal has what was sent: saved, the row is free and a message says it', async () => {
    const saved = share({ ...SENT, managerSharePercentSource: 'ADMIN' })
    serve(() => Promise.resolve({ data: [entry({ reason: 'x' }), saved] }))
    await lose(SENT)
    const invalidate = await openRow()
    refresh()
    await settled()
    expect(getRowWrite(TX.id)).toBeUndefined()
    expect(toldNow()).toEqual(['Менеджера транзакції змінено: 800,00\u00a0USD, Junior One'])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['finance-summary'] })
    expect(refusals()).toEqual([])
  })

  it('«Без менеджера» is compared too', async () => {
    serve(() => Promise.resolve({ data: [share(NOBODY), share(SENT)] }))
    await lose(NOBODY)
    await openRow()
    refresh()
    await settled()
    expect(toldNow()).toHaveLength(1)
  })

  it.each([
    ['another manager', [share({ ...SENT, managerId: OLENA }), share(SENT)]],
    ['another percent', [share({ ...SENT, managerSharePercent: 27 })]],
    ['a change that does not say what it became', [entry({ managerShare: {} })]],
    ['nothing', []],
  ])('%s right after it: still not known, and «Зрозуміло» frees the row', async (_, data) => {
    serve(() => Promise.resolve({ data }))
    await lose(SENT)
    await openRow()
    refresh()
    await waitFor(() => expect(text()).toHaveTextContent('Поки невідомо'))
    expect(getRowWrite(TX.id)?.phase).toBe('unknown')
    letGo()
    await settled()
    expect(toldNow()).toEqual([])
    expect(refusals()).toEqual([])
  })

  it.each([
    ['another manager', [share({ ...SENT, managerId: OLENA })]],
    ['a change that does not say what it became', [entry({ managerShare: {} })]],
    ['nothing', []],
  ])('%s once the server had to be done: not saved, and the row is free', async (_, data) => {
    serve(() => Promise.resolve({ data }))
    await lose(SENT, SERVER_LIMIT_MS)
    await openRow()
    refresh()
    await settled()
    expect(getRowWrite(TX.id)).toBeUndefined()
    expect(toldNow()).toEqual([])
    const [refusal] = refusals()
    expect(refusal).toMatchObject({ action: 'attribution', rows: [{ id: TX.id }], userId: 'adm' })
    expect(getApiErrorMessage(refusal?.error)).toBe(
      'Менеджер і відсоток у транзакції не такі, як ви надіслали.',
    )
  })

  it('to the millisecond: the server has to be done once its limit is over', async () => {
    serve(() => Promise.resolve({ data: [share({ ...SENT, managerId: OLENA })] }))
    await lose(SENT)
    await openRow()
    vi.spyOn(Date, 'now').mockReturnValue(getRowWrite(TX.id)!.at + SERVER_LIMIT_MS)
    refresh()
    await settled()
    expect(refusals()).toHaveLength(1)
  })

  it('the row did not load: says so, and the journal is not asked', async () => {
    await lose(SENT)
    await openRow()
    get.mockImplementation(() => Promise.reject(new Error('down')))
    refresh()
    await waitFor(() => expect(text()).toHaveTextContent('Не вдалося перевірити.'))
    expect(journalReads()).toBe(0)
  })

  it('«Без менеджера» with nothing in the journal: the row keeps its manager, so not saved', async () => {
    await lose(NOBODY, SERVER_LIMIT_MS)
    await openRow()
    refresh()
    await settled()
    expect(getRowWrite(TX.id)).toBeUndefined()
    expect(toldNow()).toEqual([])
    expect(refusals()).toHaveLength(1)
  })

  it.each([
    ['did not load', () => Promise.reject(new Error('down'))],
    ['is not the contract', () => Promise.resolve({ data: [{ id: 'x' }] })],
  ])('a journal that %s: says so, and the row stays held', async (_, answer) => {
    serve(answer)
    await lose(SENT, SERVER_LIMIT_MS)
    await openRow()
    refresh()
    await waitFor(() => expect(text()).toHaveTextContent('Не вдалося перевірити.'))
    expect(getRowWrite(TX.id)?.phase).toBe('unknown')
  })

  it('«Зрозуміло» while the journal is read: the person let it go, no message', async () => {
    let answer!: (value: unknown) => void
    serve(() => new Promise((done) => (answer = done)))
    await lose(SENT)
    await openRow()
    refresh()
    await waitFor(() => expect(journalReads()).toBe(1))
    letGo()
    await act(async () => answer({ data: [share(SENT)] }))
    expect(toldNow()).toEqual([])
  })

  it('after a reload it can still be compared', async () => {
    serve(() => Promise.resolve({ data: [share(SENT)] }))
    await lose(SENT)
    const raw = localStorage.getItem(ROW_WRITES_STORAGE_KEY)!
    resetRowWrites()
    localStorage.setItem(ROW_WRITES_STORAGE_KEY, raw)
    loadRowWritesFromStorage()
    expect(getRowWrite(TX.id)?.attribution).toEqual(SENT)
    await openRow()
    refresh()
    await settled()
    expect(toldNow()).toHaveLength(1)
  })

  it('stored values that are not a change of the manager are dropped', () => {
    const marker = { phase: 'unknown', prevKey: 'PENDING|', at: 1, attribution: { managerId: 7 } }
    localStorage.setItem(ROW_WRITES_STORAGE_KEY, JSON.stringify([[TX.id, marker]]))
    loadRowWritesFromStorage()
    expect(getRowWrite(TX.id)).toEqual({ phase: 'unknown', prevKey: 'PENDING|', at: 1 })
  })

  it('another action asks for no journal and keeps its own words', async () => {
    await lose()
    await openRow()
    expect(text()).toHaveTextContent('статус покаже')
    refresh()
    await waitFor(() => expect(text()).toHaveTextContent('Поки невідомо'))
    expect(journalReads()).toBe(0)
  })
})
