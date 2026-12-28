/**
 * Issue #1994 (owner 2026-12-27): an ADMIN records an income on an archived project. The archived
 * projects follow the others in the ADMIN_INCOME select, each marked in text, and nowhere else.
 *
 * The API boundary alone is mocked. Unlike the sibling suites, `/projects` and
 * `/projects?archived=true` answer different lists here, as the server does.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { spyOnScroll } from '@/test/scroll-spy'

let currentUser = { id: 'admin-1', role: 'ADMIN', displayName: 'Tester' }
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: currentUser }) }))

const LIVE = [
  {
    id: 'live-own',
    name: 'Live Own FOP',
    seniorId: 'admin-1',
    dropId: 'drop-1',
    paymentType: 'FOP',
    status: 'ACTIVE',
    archivedAt: null,
  },
  {
    id: 'live-foreign',
    name: 'Live Foreign FOP',
    seniorId: 'senior-1',
    dropId: 'drop-1',
    paymentType: 'FOP',
    status: 'ACTIVE',
    archivedAt: null,
  },
  {
    id: 'live-usdt-draft',
    name: 'Live USDT Draft',
    seniorId: 'senior-1',
    paymentType: 'USDT',
    status: 'DRAFT',
    archivedAt: null,
  },
  {
    id: 'live-usdt',
    name: 'Live USDT',
    seniorId: 'senior-1',
    paymentType: 'USDT',
    status: 'ACTIVE',
    archivedAt: null,
  },
]
const ARCHIVED_AT = '2026-11-01T00:00:00.000Z'
const ARCHIVED = [
  {
    id: 'old-usdt',
    name: 'Old USDT',
    seniorId: 'senior-1',
    seniorName: 'Senior Person',
    paymentType: 'USDT',
    managerId: 'manager-1',
    effectiveSeniorSharePercent: 26,
    effectiveSeniorShareSource: 'PROJECT',
    status: 'ACTIVE',
    archivedAt: ARCHIVED_AT,
  },
  {
    id: 'old-own',
    name: 'Old Own FOP',
    seniorId: 'admin-1',
    dropId: 'drop-1',
    paymentType: 'FOP',
    managerId: 'manager-1',
    status: 'ACTIVE',
    archivedAt: ARCHIVED_AT,
  },
  {
    id: 'old-foreign',
    name: 'Old Foreign FOP',
    seniorId: 'senior-1',
    dropId: 'drop-1',
    paymentType: 'FOP',
    status: 'ACTIVE',
    archivedAt: ARCHIVED_AT,
  },
  {
    id: 'old-usdt-rejected',
    name: 'Old USDT Rejected',
    seniorId: 'senior-1',
    paymentType: 'USDT',
    status: 'REJECTED',
    archivedAt: ARCHIVED_AT,
  },
]
const USERS = [
  { id: 'admin-1', displayName: 'Admin One', role: 'ADMIN' },
  { id: 'senior-1', displayName: 'Senior Person', role: 'SENIOR' },
  { id: 'manager-1', displayName: 'Manager One', role: 'MANAGER' },
]

// What the server answers now; `null` is a failed load.
let live: object[] | null = LIVE
let archived: object[] | null = ARCHIVED

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url === '/projects')
        return live ? Promise.resolve({ data: live }) : Promise.reject(new Error('down'))
      if (url === '/projects?archived=true')
        return archived ? Promise.resolve({ data: archived }) : Promise.reject(new Error('down'))
      if (url.startsWith('/users')) return Promise.resolve({ data: USERS })
      return Promise.resolve({ data: [] })
    }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/telemetry', () => ({ trackFeatureClick: vi.fn() }))

const declareUsdtProjectIncome = vi.fn().mockResolvedValue({})
const createAdminIncome = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    declareUsdtProjectIncome: (...args: unknown[]) => declareUsdtProjectIncome(...args),
    createAdminIncome: (...args: unknown[]) => createAdminIncome(...args),
    getSalaryRecipients: vi.fn().mockResolvedValue([]),
    getCashParties: vi.fn().mockResolvedValue([]),
  },
}))

import { api } from '@/lib/axios'
import { trackFeatureClick } from '@/lib/telemetry'
import { CreateTransactionDialog } from '../CreateTransactionDialog'

const ARCHIVED_KEY = ['projects', { archived: 'true' }]

const dialog = (qc: QueryClient, open = true) => (
  <I18nTestProvider>
    <QueryClientProvider client={qc}>
      <CreateTransactionDialog open={open} onClose={() => {}} />
    </QueryClientProvider>
  </I18nTestProvider>
)

function renderDialog(seed?: (qc: QueryClient) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  seed?.(qc)
  render(dialog(qc))
  return qc
}

const trigger = () => screen.getByTestId('create-transaction-project-trigger')

/** Opens the project select, waits for the `expected` option, returns every option's name. */
async function optionNames(expected: string) {
  fireEvent.click(trigger())
  const listbox = screen.getByRole('listbox')
  await within(listbox).findByRole('option', { name: expected })
  return within(listbox)
    .getAllByRole('option')
    .map((o) => o.textContent)
}

async function choose(name: string) {
  fireEvent.click(trigger())
  fireEvent.click(await screen.findByRole('option', { name }))
}

const archivedRequests = () =>
  vi.mocked(api.get).mock.calls.filter(([url]) => String(url).includes('archived'))

beforeEach(async () => {
  await loadCatalog('uk')
  currentUser = { id: 'admin-1', role: 'ADMIN', displayName: 'Tester' }
  live = LIVE
  archived = ARCHIVED
  vi.mocked(api.get).mockClear()
  vi.mocked(trackFeatureClick).mockClear()
  declareUsdtProjectIncome.mockClear()
  createAdminIncome.mockClear()
})

describe('CreateTransactionDialog: ADMIN income on an archived project (#1994)', () => {
  it('lists the archived projects after the others, each marked in its own name', async () => {
    renderDialog()
    // Own or USDT, and ACTIVE: the pool rules hold for both halves.
    expect(await optionNames('Old USDT (в архіві)')).toEqual([
      'Live Own FOP',
      'Live USDT',
      'Old USDT (в архіві)',
      'Old Own FOP (в архіві)',
    ])
  })

  it('marks them in English too', async () => {
    await loadCatalog('en')
    renderDialog()
    expect(await optionNames('Old USDT (archived)')).toContain('Old Own FOP (archived)')
  })

  it('names the project select for a screen reader and keeps the mark on the chosen value', async () => {
    renderDialog()
    await choose('Old USDT (в архіві)')
    expect(screen.getByRole('combobox', { name: 'Проєкт' })).toHaveTextContent(
      'Old USDT (в архіві)',
    )
  })

  it('books an archived USDT project through the USDT route, with its on-chain receipt and manager', async () => {
    renderDialog()
    await choose('Old USDT (в архіві)')

    expect(trackFeatureClick).toHaveBeenCalledWith('usdt-income-declare')
    // The fields that depend on the chosen project follow the archived one.
    expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: 'Рахунок отримувача' }))
    fireEvent.click(await screen.findByTestId('admin-income-receiver-project-manager'))

    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    expect(await screen.findByTestId('admin-income-obligation-preview')).toHaveTextContent('130')
    const hash = `https://etherscan.io/tx/0x${'a'.repeat(64)}`
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), { target: { value: hash } })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))

    await waitFor(() => expect(declareUsdtProjectIncome).toHaveBeenCalledTimes(1))
    expect(declareUsdtProjectIncome.mock.calls[0]?.[0]).toMatchObject({
      projectId: 'old-usdt',
      receiverId: 'manager-1',
    })
    expect(createAdminIncome).not.toHaveBeenCalled()
  })

  it('books an archived non-USDT project through the other route', async () => {
    renderDialog()
    await choose('Old Own FOP (в архіві)')
    fireEvent.click(screen.getByTestId('admin-income-receiver-trigger'))
    fireEvent.click(await screen.findByRole('option', { name: 'Admin One' }))
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '500' } })
    fireEvent.click(screen.getByTestId('receipt-input-mode-url'))
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), {
      target: { value: 'https://example.com/receipt.png' },
    })
    fireEvent.click(screen.getByTestId('create-transaction-submit'))

    await waitFor(() => expect(createAdminIncome).toHaveBeenCalledTimes(1))
    expect(createAdminIncome.mock.calls[0]?.[0]).toMatchObject({
      projectId: 'old-own',
      receiverId: 'admin-1',
    })
    expect(declareUsdtProjectIncome).not.toHaveBeenCalled()
  })

  it('switching the type away and back clears a chosen archived project', async () => {
    renderDialog()
    await choose('Old USDT (в архіві)')
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-type-admin_income'))
    expect(trigger()).toHaveTextContent('Виберіть проєкт')
  })

  it('cancelling clears a chosen archived project, so the next opening starts empty', async () => {
    renderDialog()
    await choose('Old USDT (в архіві)')
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    expect(trigger()).toHaveTextContent('Виберіть проєкт')
  })

  it('keeps the archived projects out of the shared projects cache', async () => {
    const qc = renderDialog()
    await optionNames('Old USDT (в архіві)')
    expect(qc.getQueryData(['projects'])).toEqual(LIVE)
    expect(qc.getQueryData(ARCHIVED_KEY)).toEqual(ARCHIVED)
  })
})

describe('CreateTransactionDialog: every other role sees the list it saw before (#1994)', () => {
  it.each([
    ['MANAGER', 'manager-1', ['Live USDT']],
    ['SENIOR', 'senior-1', ['Live Foreign FOP']],
    ['DROP', 'drop-1', ['Live Own FOP', 'Live Foreign FOP']],
  ])(
    '%s asks for no archived project and is offered none, even one already in the cache',
    async (role, id, expected) => {
      currentUser = { id, role, displayName: 'Tester' }
      // The archived tab of the projects page fills this very entry for a MANAGER.
      renderDialog((qc) => qc.setQueryData(ARCHIVED_KEY, ARCHIVED))
      expect(await optionNames(expected[0]!)).toEqual(expected)
      expect(archivedRequests()).toEqual([])
    },
  )

  it('a MANAGER expense on a project offers no archived one', async () => {
    currentUser = { id: 'manager-1', role: 'MANAGER', displayName: 'Tester' }
    renderDialog((qc) => qc.setQueryData(ARCHIVED_KEY, ARCHIVED))
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(await optionNames('Live USDT')).toEqual([
      'Live Own FOP',
      'Live Foreign FOP',
      'Live USDT',
    ])
  })

  it.each(['Компанія (лише власник)', 'Спільно з менеджером'])(
    'an ADMIN expense (%s) offers no project at all, though the archived list is loaded',
    async (scope) => {
      const qc = renderDialog()
      await waitFor(() => expect(qc.getQueryData(ARCHIVED_KEY)).toEqual(ARCHIVED))
      fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
      fireEvent.click(screen.getByTestId('create-transaction-expense-scope-trigger'))
      // The scopes an ADMIN has: none of them picks a project.
      expect(await screen.findAllByRole('option')).toHaveLength(2)
      fireEvent.click(screen.getByRole('option', { name: scope }))
      expect(screen.getByTestId('create-transaction-expense-scope-trigger')).toHaveTextContent(
        scope,
      )
      expect(screen.queryByTestId('create-transaction-project-trigger')).not.toBeInTheDocument()
      expect(screen.queryByText(/в архіві/)).not.toBeInTheDocument()
    },
  )
})

describe('CreateTransactionDialog: the archived list fails to load (#1994)', () => {
  const ERROR = 'create-transaction-archived-projects-error'

  it('says so, keeps the live projects usable, and a retry loads the rest', async () => {
    archived = null
    renderDialog()
    const alert = await screen.findByTestId(ERROR)
    expect(alert).toHaveTextContent(
      'Не вдалося завантажити архівні проєкти. Активні проєкти доступні.',
    )
    await choose('Live USDT')
    expect(trigger()).toHaveTextContent('Live USDT')

    archived = ARCHIVED
    fireEvent.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }))
    await waitFor(() => expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument())
    expect(trigger()).toHaveTextContent('Live USDT')
    expect(await optionNames('Old USDT (в архіві)')).toContain('Old Own FOP (в архіві)')
  })

  it('a refused save goes to the project select, named and described by its own error', async () => {
    archived = null
    const scrolled = spyOnScroll()
    renderDialog()
    await screen.findByTestId(ERROR)
    await scrolled()
    fireEvent.click(screen.getByTestId('create-transaction-submit'))
    expect(await scrolled()).toEqual([[trigger(), { block: 'center' }]])
    expect(trigger()).toHaveFocus()
    expect(trigger()).toHaveAccessibleName('Проєкт')
    expect(trigger()).toHaveAccessibleDescription('Виберіть проєкт')
    expect(screen.getByTestId('create-transaction-error-project')).toHaveAttribute('role', 'alert')
    expect(screen.getByTestId(ERROR)).toBeInTheDocument()
  })

  it('says so in English too', async () => {
    await loadCatalog('en')
    archived = null
    renderDialog()
    expect(await screen.findByTestId(ERROR)).toHaveTextContent(
      'Could not load the archived projects. Active projects are still available.',
    )
  })

  it('shows no alert when the list loads', async () => {
    renderDialog()
    await optionNames('Old USDT (в архіві)')
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
  })

  it('shows no alert while an earlier answer is still offered', async () => {
    archived = null
    const qc = renderDialog((c) => c.setQueryData(ARCHIVED_KEY, ARCHIVED))
    await waitFor(() => expect(qc.getQueryState(ARCHIVED_KEY)?.status).toBe('error'))
    expect(await optionNames('Old USDT (в архіві)')).toContain('Old Own FOP (в архіві)')
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
  })

  it('says nothing about the active projects until they have loaded', async () => {
    archived = null
    let answer = (_: { data: object[] }) => {}
    vi.mocked(api.get).mockImplementationOnce(() => new Promise((r) => (answer = r)))
    const qc = renderDialog()
    await waitFor(() => expect(qc.getQueryState(ARCHIVED_KEY)?.status).toBe('error'))
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
    await act(async () => answer({ data: LIVE }))
    expect(await screen.findByTestId(ERROR)).toBeInTheDocument()
  })

  it('shows no alert under another type, which offers no archived project', async () => {
    archived = null
    renderDialog()
    await screen.findByTestId(ERROR)
    fireEvent.click(screen.getByTestId('create-transaction-type-expense'))
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
  })

  it('shows a MANAGER no alert for the load that failed on the archived tab', async () => {
    currentUser = { id: 'manager-1', role: 'MANAGER', displayName: 'Tester' }
    renderDialog((qc) =>
      qc
        .getQueryCache()
        .build(qc, { queryKey: ARCHIVED_KEY })
        .setState({ status: 'error', error: new Error('down') }),
    )
    expect(await optionNames('Live USDT')).toEqual(['Live USDT'])
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
  })
})

describe('CreateTransactionDialog: the live list fails to load (#1994)', () => {
  const ERROR = 'create-transaction-projects-error'
  const ARCHIVED_ERROR = 'create-transaction-archived-projects-error'
  const HINTS = /^manager-(income|expense)-no-projects-hint$/

  it.each([
    ['ADMIN', 'admin-1', 'admin_income', 'Live USDT'],
    ['MANAGER', 'manager-1', 'admin_income', 'Live USDT'],
    ['MANAGER', 'manager-1', 'expense', 'Live USDT'],
    ['SENIOR', 'senior-1', 'senior_income', 'Live Foreign FOP'],
    ['DROP', 'drop-1', 'drop_income', 'Live Own FOP'],
  ])('%s (%s), %s: says so, and a retry loads the list', async (role, id, type, name) => {
    currentUser = { id, role, displayName: 'Tester' }
    live = null
    renderDialog()
    const typeCard = screen.queryByTestId(`create-transaction-type-${type}`)
    if (typeCard) fireEvent.click(typeCard)
    // Neither while the list is loading nor after it failed: nobody knows yet what it holds.
    expect(screen.queryByTestId(HINTS)).not.toBeInTheDocument()
    const alert = await screen.findByTestId(ERROR)
    expect(alert).toHaveTextContent('Не вдалося завантажити список проєктів.')
    expect(screen.queryByTestId(HINTS)).not.toBeInTheDocument()

    live = LIVE
    vi.mocked(api.get).mockClear()
    fireEvent.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }))
    await waitFor(() => expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument())
    expect(await optionNames(name)).toContain(name)
    // The archived list did not fail (or is not asked for), so the retry leaves it alone.
    expect(archivedRequests()).toEqual([])
  })

  it('says so in English too', async () => {
    await loadCatalog('en')
    live = null
    renderDialog()
    expect(await screen.findByTestId(ERROR)).toHaveTextContent('Could not load the project list.')
  })

  it('both lists fail: one alert, and its retry asks for both', async () => {
    live = null
    archived = null
    const qc = renderDialog()
    const alert = await screen.findByTestId(ERROR)
    await waitFor(() => expect(qc.getQueryState(ARCHIVED_KEY)?.status).toBe('error'))
    expect(screen.queryByTestId(ARCHIVED_ERROR)).not.toBeInTheDocument()

    live = LIVE
    archived = ARCHIVED
    fireEvent.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await optionNames('Old USDT (в архіві)')).toContain('Live USDT')
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
  })

  it("a MANAGER's retry asks for no archived project, even after that tab failed", async () => {
    currentUser = { id: 'manager-1', role: 'MANAGER', displayName: 'Tester' }
    live = null
    renderDialog((qc) =>
      qc
        .getQueryCache()
        .build(qc, { queryKey: ARCHIVED_KEY })
        .setState({ status: 'error', error: new Error('down') }),
    )
    const alert = await screen.findByTestId(ERROR)
    live = LIVE
    fireEvent.click(within(alert).getByRole('button', { name: 'Спробувати ще раз' }))
    expect(await optionNames('Live USDT')).toEqual(['Live USDT'])
    expect(archivedRequests()).toEqual([])
  })

  it('shows no alert while an earlier answer is still offered', async () => {
    live = null
    const qc = renderDialog((c) => c.setQueryData(['projects'], LIVE))
    await waitFor(() => expect(qc.getQueryState(['projects'])?.status).toBe('error'))
    expect(await optionNames('Live USDT')).toContain('Live Own FOP')
    expect(screen.queryByTestId(ERROR)).not.toBeInTheDocument()
  })

  it.each(['admin_income', 'expense'])(
    'a MANAGER with no project reads why only once the list has loaded (%s)',
    async (type) => {
      currentUser = { id: 'manager-1', role: 'MANAGER', displayName: 'Tester' }
      live = []
      renderDialog()
      fireEvent.click(screen.getByTestId(`create-transaction-type-${type}`))
      expect(screen.queryByTestId(HINTS)).not.toBeInTheDocument()
      expect(await screen.findByTestId(HINTS)).toBeInTheDocument()
    },
  )
})

describe('CreateTransactionDialog: the project lists change (#1994)', () => {
  it('asks for no archived project while the dialog is closed', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(dialog(qc, false))
    await act(async () => {})
    expect(archivedRequests()).toEqual([])
    rerender(dialog(qc))
    await waitFor(() => expect(archivedRequests()).not.toEqual([]))
  })

  it('a restored project keeps its live entry over a stale archived copy', async () => {
    archived = [{ ...LIVE[3], name: 'Live USDT old copy', archivedAt: ARCHIVED_AT }, ...ARCHIVED]
    renderDialog()
    expect(await optionNames('Old USDT (в архіві)')).toEqual([
      'Live Own FOP',
      'Live USDT',
      'Old USDT (в архіві)',
      'Old Own FOP (в архіві)',
    ])
  })

  it('a restored project no longer ACTIVE is not offered from its stale archived copy', async () => {
    archived = [{ ...LIVE[2], status: 'ACTIVE', archivedAt: ARCHIVED_AT }, ...ARCHIVED]
    renderDialog()
    expect(await optionNames('Old USDT (в архіві)')).not.toContain('Live USDT Draft (в архіві)')
  })

  it.each([
    ['ADMIN', 'admin-1', 'admin_income', 'Live USDT'],
    ['ADMIN', 'admin-1', 'admin_income', 'Old USDT (в архіві)'],
    ['MANAGER', 'manager-1', 'admin_income', 'Live USDT'],
    ['MANAGER', 'manager-1', 'expense', 'Live USDT'],
    ['SENIOR', 'senior-1', 'senior_income', 'Live Foreign FOP'],
    ['DROP', 'drop-1', 'drop_income', 'Live Own FOP'],
  ])(
    '%s (%s), %s: a chosen "%s" that leaves the list is no choice',
    async (role, id, type, name) => {
      currentUser = { id, role, displayName: 'Tester' }
      const qc = renderDialog()
      const typeCard = screen.queryByTestId(`create-transaction-type-${type}`)
      if (typeCard) fireEvent.click(typeCard)
      await choose(name)
      expect(trigger()).toHaveTextContent(name)

      live = LIVE.filter((p) => p.name !== name)
      archived = ARCHIVED.filter((p) => !name.startsWith(p.name))
      void qc.invalidateQueries({ queryKey: ['projects'] })
      await waitFor(() => expect(trigger()).toHaveTextContent('Виберіть проєкт'))

      fireEvent.click(screen.getByTestId('create-transaction-submit'))
      expect(await screen.findByTestId('create-transaction-error-project')).toHaveTextContent(
        'Виберіть проєкт',
      )
      expect(declareUsdtProjectIncome).not.toHaveBeenCalled()
      expect(createAdminIncome).not.toHaveBeenCalled()
    },
  )

  it.each(['Live USDT', 'Old USDT (в архіві)'])(
    'a chosen "%s" that comes back to the list is the choice again',
    async (name) => {
      const qc = renderDialog()
      await choose(name)
      live = LIVE.filter((p) => p.name !== name)
      archived = ARCHIVED.filter((p) => !name.startsWith(p.name))
      void qc.invalidateQueries({ queryKey: ['projects'] })
      await waitFor(() => expect(trigger()).toHaveTextContent('Виберіть проєкт'))

      live = LIVE
      archived = ARCHIVED
      void qc.invalidateQueries({ queryKey: ['projects'] })
      await waitFor(() => expect(trigger()).toHaveTextContent(name))
    },
  )
})
