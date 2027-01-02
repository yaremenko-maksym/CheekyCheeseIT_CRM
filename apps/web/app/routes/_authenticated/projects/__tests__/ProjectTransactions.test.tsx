/** The finance tab: the split of an income and the transactions, in every state, on both layouts. */
import type { ReactNode } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectDetailDto, SessionUser, TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { ProjectTransactions } from '../ProjectTransactions'
import { detail } from './project-fixture'

const { room, getTransactions, onRetry } = vi.hoisted(() => ({
  onRetry: vi.fn(),
  room: { value: true },
  getTransactions: vi.fn(),
}))

vi.mock('@/hooks/use-device-class', () => ({
  useMediaQuery: (query: string) => query === '(min-width: 1440px)' && room.value,
}))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <a href="#person" onClick={onClick}>
      {children}
    </a>
  ),
}))
vi.mock('@/lib/axios', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/routes/_authenticated/finance/api', () => ({ financeApi: { getTransactions } }))
vi.mock('@/routes/_authenticated/finance/components/dialogs/TransactionDetailDialog', () => ({
  TransactionDetailDialog: (p: { tx: { id: string } | null; onClose: () => void }) =>
    p.tx ? <button onClick={p.onClose}>dialog {p.tx.id}</button> : null,
}))

const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-01-01' }

const tx = (id: string, over: Partial<TransactionDto> = {}) =>
  ({
    id,
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: '100',
    currency: 'EUR',
    senderId: null,
    senderName: null,
    senderLabel: 'Alpha Ltd',
    receiverId: 'sen',
    receiverName: 'Anna Kit',
    receiverLabel: null,
    projectId: 'p-1',
    projectName: 'p-1 app',
    txDate: '2026-02-03',
    createdAt: '2026-02-03T10:00:00.000Z',
    seniorSharePercent: null,
    ...over,
  }) as unknown as TransactionDto

function setup(over: Partial<ProjectDetailDto> = {}, viewer: Partial<SessionUser> = {}) {
  const user = { id: 'viewer-1', role: 'ADMIN', displayName: 'Viewer', ...viewer } as SessionUser
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ProjectTransactions
        project={detail(over)}
        viewer={user}
        rates={RATES}
        canCancelPendingShare={false}
        busy={false}
        onRetry={onRetry}
      />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

beforeEach(async () => {
  await loadCatalog('uk')
  room.value = true
  getTransactions.mockReset()
  getTransactions.mockResolvedValue([tx('t-1'), tx('t-2', { currency: 'USD', amount: '50' })])
})
afterEach(() => onlineManager.setOnline(true))

describe('ProjectTransactions: the split of an income', () => {
  const drop = {
    dropId: 'drop-1',
    effectiveDropSharePercent: 5,
    effectiveSeniorSharePercent: 26,
    effectiveSeniorShareSource: 'USER_DEFAULT' as const,
  }

  it('a part smaller than a cent is not drawn', async () => {
    setup({ ...drop, effectiveSeniorSharePercent: 26.0555 })
    expect(screen.getByTestId('project-drop-distribution').textContent).not.toMatch(/,\d{3}/)
    await screen.findByTestId('tx-row-t-1')
  })

  it('adds up on the example of 1 000 USD', async () => {
    setup(drop)
    const split = screen.getByTestId('project-drop-distribution')
    const values = within(split).getAllByRole('definition')
    const rows = within(split)
      .getAllByRole('term')
      .map((dt, at) => `${dt.textContent} = ${values[at]?.textContent}`)
    expect(rows.map((r) => r.replace(/\s/g, ' '))).toEqual([
      'Дохід проєкту = 1 000 USD',
      'Сеньйору, 26% = 260 USD',
      'Дропу, 5% = 50 USD',
      'Залишок після часток = 690 USD',
    ])
    // The manager may have a share of what is left: it promises no even halves.
    expect(split).not.toHaveTextContent(/50 \/ 50|порівну/)
    await screen.findByTestId('tx-row-t-1')
  })

  it.each([
    [{ effectiveSeniorSharePercent: 35, effectiveSeniorShareSource: 'TEAM' as const }, '600 USD'],
    [{ effectiveSeniorSharePercent: 0, effectiveSeniorShareSource: null }, '950 USD'],
    [{ effectiveSeniorSharePercent: 12.5, effectiveDropSharePercent: 3 }, '845 USD'],
    [{ effectiveSeniorSharePercent: 30, effectiveDropSharePercent: 10 }, '600 USD'],
    [{ effectiveSeniorSharePercent: 40 }, '550 USD'],
    // 876.544 shows as whole cents.
    [{ effectiveSeniorSharePercent: 12.3456, effectiveDropSharePercent: 0 }, '876,54 USD'],
    [{ effectiveSeniorSharePercent: 0, effectiveDropSharePercent: 0 }, '1 000 USD'],
  ])('what is left after %o is one sum: %s', async (over, left) => {
    setup({ ...drop, ...over })
    expect(screen.getByTestId('dist-remainder').textContent.replace(/\s/g, ' ')).toBe(left)
    await screen.findByTestId('tx-row-t-1')
  })

  it('an own share of the project counts also when the shares of the team are not known', async () => {
    setup({
      ...drop,
      seniorSharePercentOverride: 30,
      effectiveSeniorSharePercent: null,
      effectiveSeniorShareSource: null,
    })
    expect(screen.getByTestId('project-drop-distribution')).toHaveTextContent('Сеньйору, 30%')
    await screen.findByTestId('tx-row-t-1')
  })

  it('a share the server could not work out gives no example, and asks for the project again', async () => {
    onRetry.mockClear()
    // An admin leads it: a DROP gets the name without the id.
    setup(
      {
        ...drop,
        effectiveSeniorSharePercent: null,
        effectiveSeniorShareSource: null,
        seniorId: null,
      },
      { role: 'DROP', id: 'drop-1' },
    )
    const split = screen.getByTestId('project-drop-distribution')
    expect(split).toHaveTextContent('Зараз приклад не можна порахувати: частка сеньйора невідома.')
    expect(split).not.toHaveTextContent(/\d/)
    await userEvent.click(within(split).getByRole('button', { name: 'Повторити' }))
    expect(onRetry).toHaveBeenCalledOnce()
    await screen.findByTestId('tx-row-t-1')
  })

  it.each([
    ['a manager-owned project', { effectiveSeniorSharePercent: 0 }, 'Сеньйору, 0%'],
    [
      'a project without a senior',
      { effectiveSeniorSharePercent: null, seniorId: null, seniorName: '' },
      'Сеньйору, 26%',
    ],
  ])('%s has its example', async (_what, over, row) => {
    setup({ ...drop, ...over })
    expect(screen.getByTestId('project-drop-distribution')).toHaveTextContent(row)
    await screen.findByTestId('tx-row-t-1')
  })

  it.each([
    ['ADMIN', 'viewer-1', 'drop-1', true],
    ['ADMIN', 'viewer-1', null, false],
    ['SENIOR', 'senior-anna', 'drop-1', true],
    ['SENIOR', 'other', 'drop-1', false],
    // An id proves nothing without its role.
    ['SENIOR', 'drop-1', 'drop-1', false],
    ['DROP', 'drop-1', 'drop-1', true],
    ['DROP', 'senior-anna', 'drop-1', false],
    ['MANAGER', 'viewer-1', 'drop-1', false],
  ] as const)('%s %s, drop %s: %s', async (role, id, dropId, seen) => {
    setup({ dropId }, { role, id })
    expect(screen.queryByTestId('project-drop-distribution') !== null).toBe(seen)
    await screen.findByTestId('tx-row-t-1')
  })
})

describe('ProjectTransactions: the share in force reads the same to every role', () => {
  const none = { effectiveSeniorSharePercent: null, effectiveSeniorShareSource: null }
  const states: [string, Partial<ProjectDetailDto>, RegExp][] = [
    [
      'own share',
      {
        seniorSharePercentOverride: 30,
        effectiveSeniorSharePercent: 30,
        effectiveSeniorShareSource: 'PROJECT',
      },
      /^30%для цього проєкту/,
    ],
    [
      'team share',
      { effectiveSeniorSharePercent: 35, effectiveSeniorShareSource: 'TEAM' },
      /^35%частка команди$/,
    ],
    [
      'default',
      { effectiveSeniorSharePercent: 26, effectiveSeniorShareSource: 'USER_DEFAULT' },
      /^26%за замовчуванням$/,
    ],
    ['unknown', none, /^Невідомо$/],
    ['own share, those of the team unknown', { ...none, seniorSharePercentOverride: 30 }, /^30%$/],
  ]
  const viewers = [
    { role: 'ADMIN', id: 'viewer-1' },
    { role: 'MANAGER', id: 'viewer-1' },
    { role: 'SENIOR', id: 'senior-anna' },
    { role: 'DROP', id: 'drop-1' },
  ] as const
  it.each(
    viewers.flatMap((viewer) => states.map((state) => [viewer.role, viewer, ...state] as const)),
  )('%s, %o: %s', async (_role, viewer, _state, over, text) => {
    setup({ dropId: 'drop-1', ...over }, viewer)
    expect(screen.getByTestId('project-transactions-senior-share').textContent).toMatch(text)
    await screen.findByTestId('tx-row-t-1')
  })
})

describe('ProjectTransactions: the list', () => {
  it('asks once, for this project', async () => {
    setup()
    await screen.findByTestId('tx-row-t-1')
    expect(getTransactions).toHaveBeenCalledExactlyOnceWith({ projectId: 'p-1' })
  })

  it('names the senior share the list goes by', async () => {
    setup()
    expect(screen.getByTestId('project-transactions-senior-share')).toHaveTextContent('26%')
    await screen.findByTestId('tx-row-t-1')
  })

  it('with room for its columns it is a table; a row opens the transaction and the dialog closes', async () => {
    setup()
    const table = await screen.findByRole('table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Тип', 'Сторони', 'Сума', 'Дата', 'Статус'])
    expect(screen.getByTestId('tx-row-t-1')).toHaveTextContent('$110,00')
    await userEvent.click(screen.getByTestId('tx-row-t-2'))
    await userEvent.click(screen.getByRole('button', { name: 'dialog t-2' }))
    expect(screen.queryByRole('button', { name: /^dialog/ })).toBeNull()
  })

  it('while it loads there is a named place for it and no claim that it is empty', () => {
    getTransactions.mockReturnValue(new Promise(() => {}))
    setup()
    const place = screen.getByRole('status', { name: 'Завантаження транзакцій' })
    expect(within(place).getAllByTestId('tx-skeleton').length).toBeGreaterThan(1)
    expect(screen.queryByText(/ще немає/)).toBeNull()
  })

  it('an empty answer says so', async () => {
    getTransactions.mockResolvedValue([])
    setup()
    expect(await screen.findByText('Транзакцій за проєктом ще немає')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })
})

describe('ProjectTransactions: no answer', () => {
  it('a failure is not an empty list; another try keeps it on the screen until it ends', async () => {
    getTransactions.mockRejectedValueOnce(new Error('boom'))
    setup()
    const error = await screen.findByTestId('project-transactions-error')
    expect(error).toHaveTextContent('Не вдалося завантажити транзакції проєкту.')
    expect(screen.queryByText(/ще немає/)).toBeNull()

    let answer: (rows: TransactionDto[]) => void = () => {}
    getTransactions.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const retry = within(error).getByRole('button', { name: 'Повторити' })
    await userEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(screen.queryByRole('status')).toBeNull()
    answer([tx('t-1')])
    expect(await screen.findByTestId('tx-row-t-1')).toBeInTheDocument()
    expect(screen.queryByTestId('project-transactions-error')).toBeNull()
  })

  it('offline without data it does not load for ever', async () => {
    onlineManager.setOnline(false)
    setup()
    expect(await screen.findByTestId('project-transactions-error')).toBeInTheDocument()
    expect(getTransactions).not.toHaveBeenCalled()
  })

  it('a failed refresh keeps the old rows and says they are old', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['transactions', { projectId: 'p-1' }], [tx('t-1')], { updatedAt: 1 })
    getTransactions.mockRejectedValue(new Error('boom'))
    render(
      <QueryClientProvider client={client}>
        <ProjectTransactions
          project={detail()}
          viewer={{ id: 'viewer-1', role: 'ADMIN' } as SessionUser}
          rates={undefined}
          canCancelPendingShare={false}
          busy={false}
          onRetry={onRetry}
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(await screen.findByTestId('project-transactions-error')).toHaveTextContent(
      'Не вдалося оновити транзакції. Показано завантажені раніше.',
    )
    expect(screen.getByTestId('tx-row-t-1')).toBeInTheDocument()
  })
})

describe('ProjectTransactions on a phone', () => {
  beforeEach(() => {
    room.value = false
  })

  it('a row says what, when, between whom, how much and its state, and opens the rest', async () => {
    setup()
    const row = await screen.findByTestId('tx-row-t-1')
    expect(screen.queryByRole('table')).toBeNull()
    expect(row.textContent!.replace(/\s/g, ' ')).toBe(
      'Дохід сеньйора03.02.2026$110,00100,00 EURAlpha LtdAnna KitОчікує валідації',
    )
    // USD needs no second amount.
    expect(screen.getByTestId('tx-row-t-2')).toHaveTextContent('$50,00')
    expect(screen.getByTestId('tx-row-t-2')).not.toHaveTextContent('USD')
    await userEvent.click(
      within(row).getByRole('button', { name: 'Відкрити транзакцію: Дохід сеньйора' }),
    )
    expect(screen.getByRole('button', { name: 'dialog t-1' })).toBeInTheDocument()
  })

  it.each([
    [{ settledAmount: '40', settledCurrency: 'EUR' }, 'Сплачено 40,00 EUR, до сплати 60,00 EUR'],
    // Closed, or paid in another currency: nothing is known to be left.
    [{ settledAmount: '100', settledCurrency: 'EUR' }, 'Сплачено 100,00 EUR'],
    [{ settledAmount: '40', settledCurrency: 'USD' }, 'Сплачено 40,00 USD'],
  ])('a partly paid row says what is paid and what is left: %j', async (over, text) => {
    getTransactions.mockResolvedValue([tx('t-1', over as Partial<TransactionDto>), tx('t-2')])
    setup()
    const line = await screen.findByTestId('tx-row-settled-t-1')
    expect(line.textContent!.replace(/\s/g, ' ')).toBe(text)
    expect(screen.queryByTestId('tx-row-settled-t-2')).toBeNull()
  })

  it('a salary names its month, and a refused row its reason', async () => {
    getTransactions.mockResolvedValue([
      tx('t-1', { type: 'SALARY', salaryMonth: '2026-01' } as Partial<TransactionDto>),
      tx('t-2', { status: 'REJECTED', rejectionReason: 'Не той проєкт' }),
    ])
    setup()
    expect((await screen.findByTestId('tx-row-month-t-1')).textContent).toMatch(/^січень 2026/)
    expect(screen.queryByTestId('tx-row-reason-t-1')).toBeNull()
    expect(screen.getByTestId('tx-row-reason-t-2')).toHaveTextContent('Не той проєкт')
    expect(screen.queryByTestId('tx-row-month-t-2')).toBeNull()
  })

  it.each([
    ['PROJECT', 'Частка: 30%, проєкт'],
    ['TEAM', 'Частка: 30%, команда'],
    ['USER_DEFAULT', 'Частка: 30%, за замовчуванням'],
    [null, 'Частка: 30%'],
  ])('an income keeps the senior share it was made with, source %s', async (source, text) => {
    getTransactions.mockResolvedValue([
      tx('t-1', { seniorSharePercent: 30, seniorSharePercentSource: source } as never),
      tx('t-2'),
      tx('t-3', { type: 'SALARY', seniorSharePercent: 30 } as never),
    ])
    setup()
    expect((await screen.findByTestId('tx-row-senior-share-t-1')).textContent).toBe(text)
    expect(screen.queryByTestId('tx-row-senior-share-t-2')).toBeNull()
    expect(screen.queryByTestId('tx-row-senior-share-t-3')).toBeNull()
  })

  it.each([
    ['ADMIN', 'viewer-1', true],
    ['SENIOR', 'sen', true],
    ['SENIOR', 'other', false],
    ['MANAGER', 'sen', false],
    ['DROP', 'sen', false],
  ] as const)('%s %s reads the share of an income: %s', async (role, id, seen) => {
    getTransactions.mockResolvedValue([tx('t-1', { seniorSharePercent: 30 } as never)])
    setup({}, { role, id })
    await screen.findByTestId('tx-row-t-1')
    expect(screen.queryByTestId('tx-row-senior-share-t-1') !== null).toBe(seen)
  })

  it('a sum in USDT is a sum in dollars: it is said once', async () => {
    getTransactions.mockResolvedValue([tx('t-1', { currency: 'USDT' })])
    setup()
    const row = await screen.findByTestId('tx-row-t-1')
    expect(row.textContent!.match(/100,00/g)).toHaveLength(1)
    expect(row).not.toHaveTextContent('USDT')
  })

  it.each([
    [true, 1],
    [false, 0],
  ])('a transfer that another record names too (%s) is marked', async (isTransferShared, marks) => {
    getTransactions.mockResolvedValue([tx('t-1', { isTransferShared })])
    setup()
    const row = await screen.findByTestId('tx-row-t-1')
    expect(within(row).queryAllByText('Спільний переказ')).toHaveLength(marks)
  })

  it('a name inside the row is a link of its own', async () => {
    setup()
    const row = await screen.findByTestId('tx-row-t-1')
    await userEvent.click(within(row).getByRole('link', { name: 'Anna Kit' }))
    expect(screen.queryByRole('button', { name: /^dialog/ })).toBeNull()
  })

  it.each([
    // What a MANAGER gets: no parties, his own payout, a salary he may pay, an old ADMIN row.
    [{ receiverName: null, receiverId: null }, /^(?!.*(Alpha Ltd|Viewer))/],
    [{ type: 'MANAGER_PAYOUT', receiverName: null, receiverId: null }, /Alpha Ltd.*Viewer/],
    [{ type: 'SALARY', receiverName: 'June' }, /June/],
    [{ adminPeriod: true }, /Alpha Ltd.*Anna Kit.*Попередній період/],
  ])('a MANAGER, row %#', async (over, text) => {
    getTransactions.mockResolvedValue([tx('t-1', over as Partial<TransactionDto>)])
    setup({}, { role: 'MANAGER' })
    expect((await screen.findByTestId('tx-row-t-1')).textContent).toMatch(text)
  })
})
