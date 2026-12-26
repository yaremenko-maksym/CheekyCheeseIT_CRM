/** /finance and the creates on their way (Task 1.3, slice 1b): what the page itself wires up. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionDto } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { afterQuietStart } from '@/test/quiet-start'

const { env, apiGet, navigate, blocker } = vi.hoisted(() => ({
  env: { device: 'desktop', wide: false, role: 'ADMIN', search: {}, rows: [] as object[] },
  apiGet: vi.fn(),
  navigate: vi.fn(),
  blocker: vi.fn(),
}))
vi.mock('@/hooks/use-device-class', async (orig) => ({
  ...(await orig<object>()),
  useDeviceClass: () => env.device,
}))
vi.mock('@/hooks/use-media-query', async (orig) => ({
  ...(await orig<object>()),
  useMediaQuery: () => env.wide,
}))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'adm', role: env.role, displayName: 'Віктор' }, isLoading: false }),
}))
vi.mock('@tanstack/react-router', async (orig) => ({
  ...(await orig<object>()),
  useNavigate: () => navigate,
  useBlocker: blocker,
  useRouterState: () => '/finance',
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
  createFileRoute: () => (options: unknown) => ({ options, useSearch: () => env.search }),
}))
vi.mock('@/lib/axios', () => ({ api: { get: apiGet } }))

import { openDraft, resetCreateDrafts, sendCreate } from '../create-drafts'
import { openSavedRow } from '../open-saved-row'
import { answers, content, http, tx } from './draft-fixtures'
import { Route } from '../index'

beforeAll(async () => {
  await loadCatalog('uk')
  Element.prototype.scrollIntoView = () => {}
})
beforeEach(() => {
  localStorage.clear()
  resetCreateDrafts()
  Object.assign(env, { device: 'desktop', wide: false, role: 'ADMIN', search: {}, rows: [] })
  navigate.mockReset()
  blocker.mockReset().mockReturnValue({ status: 'idle' })
  apiGet.mockReset().mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/transactions'
          ? env.rows
          : url.startsWith('/transactions/')
            ? env.rows.find((r) => url.endsWith((r as TransactionDto).id))
            : [],
    }),
  )
})

function page() {
  const { component: Page } = (Route as unknown as { options: { component: React.ComponentType } })
    .options
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}
const OLD = tx({ id: 'old', amount: '7.00', createdAt: '2026-11-01T10:00:00.000Z' })
const create = () => screen.findByTestId('finance-create-transaction-button')

it.each([
  ['desktop', (id: string) => screen.getByTestId(`tx-row-draft:${id}`)],
  [
    'mobile',
    (id: string) =>
      within(
        screen
          .getAllByTestId('finance-list-row')
          .find((row) => row.dataset.txId === `draft:${id}`)!,
      ).getByRole('button'),
  ],
])(
  '%s: the create on its way is listed and opens its own sheet, not a detail',
  async (device, row) => {
    env.device = device
    env.rows = [OLD]
    page()
    await create()
    await screen.findAllByText(/7,00/)
    let id = ''
    act(() => void (id = sendCreate('adm', content())))
    fireEvent.click(row(id))
    const sheet = await screen.findByTestId('create-transaction-dialog')
    expect(within(sheet).getByTestId('create-transaction-dialog-title')).toBeInTheDocument()
    expect(apiGet).not.toHaveBeenCalledWith(expect.stringContaining('draft:'))
  },
)

it('desktop: no key acts on the waiting row; Enter opens its own sheet', async () => {
  env.rows = [OLD]
  page()
  await screen.findByTestId('tx-row-old')
  let id = ''
  act(() => void (id = sendCreate('adm', content())))
  const row = screen.getByTestId(`tx-row-draft:${id}`)
  act(() => row.focus())
  for (const key of [
    { key: 'F10', shiftKey: true },
    { key: 'ContextMenu' },
    { key: 'a' },
    { key: 'e' },
  ])
    fireEvent.keyDown(row, key)
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.keyDown(row, { key: 'Enter' })
  expect(await screen.findByTestId('create-transaction-dialog')).toBeInTheDocument()
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(apiGet).not.toHaveBeenCalledWith(expect.stringContaining('draft:'))
})

it('desktop: the arrows pass over the waiting row and leave the open panel as it is', async () => {
  env.wide = true
  env.rows = [OLD]
  page()
  fireEvent.click(await screen.findByTestId('tx-row-old'))
  await waitFor(() =>
    expect(screen.getByTestId('tx-row-old')).toHaveAttribute('aria-selected', 'true'),
  )
  let id = ''
  act(() => void (id = sendCreate('adm', content())))
  fireEvent.keyDown(screen.getByTestId('tx-row-old'), { key: 'ArrowUp' })
  expect(screen.getByTestId(`tx-row-draft:${id}`)).toHaveFocus()
  expect(screen.getByTestId('tx-row-old')).toHaveAttribute('aria-selected', 'true')
})

it('a refused create is named on «Нова транзакція» and waits above the list', async () => {
  page()
  expect(await create()).toHaveAccessibleName('Нова транзакція')
  const server = answers()
  act(() => void sendCreate('adm', content({ send: server.send })))
  await server.fail(http(500))
  expect(await create()).not.toHaveAccessibleName('Нова транзакція')
  expect(screen.getAllByTestId('draft-row')).toHaveLength(1)
})

it('«Відкрити» of the snackbar opens the detail of the listed row', async () => {
  env.rows = [OLD]
  page()
  await screen.findByTestId('tx-row-old')
  act(() => openSavedRow('old', 'adm'))
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Олег'))
})

it.each([
  ['ADMIN', 1],
  ['HR', 0],
])('%s: the note about a create a closed tab lost: %i', async (role, count) => {
  env.role = role
  localStorage.setItem(
    'crm:new-transaction-sent:adm',
    JSON.stringify({ k1: { t: Date.now(), phase: 'sent', amount: -100, currency: 'USD' } }),
  )
  page()
  await act(async () => {})
  expect(screen.queryAllByRole('alertdialog')).toHaveLength(count)
})

describe('from 1440 px the form stands beside the list', () => {
  const NEW = tx({ id: 'new', amount: '9.00', createdAt: '2026-11-02T10:00:00.000Z' })
  const form = () => screen.queryByTestId('create-transaction-dialog')
  const detail = () => screen.queryByTestId('finance-detail-docked')
  const amount = () => screen.getByTestId('amount-currency-amount-input')
  const ask = () => screen.queryByTestId('create-transaction-dirty-close')
  const row = (id: string) => screen.getByTestId(`tx-row-${id}`)
  const frame = () =>
    act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  async function openForm() {
    env.wide = true
    env.rows = [OLD, NEW]
    page()
    await screen.findByTestId('tx-row-old')
    fireEvent.click(await create())
    await screen.findByTestId('create-transaction-dialog')
  }

  it('a row takes the place of an untouched form and keeps the focus', async () => {
    await openForm()
    fireEvent.click(row('old'))
    expect(form()).not.toBeInTheDocument()
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
    expect(ask()).not.toBeInTheDocument()
    await waitFor(() => expect(row('old')).toHaveFocus())
  })

  it('the narrower toolbar folds «Показати видалені» while the form is open', async () => {
    const toggle = () => screen.queryByTestId('finance-toggle-show-deleted')
    await openForm()
    expect(toggle()).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    expect(toggle()).toBeInTheDocument()
  })

  it('typed input is asked about first: it stays, or the row opens', async () => {
    await openForm()
    fireEvent.change(amount(), { target: { value: '5' } })
    fireEvent.keyDown(row('old'), { key: 'Enter' })
    expect(ask()).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-safe'))
    expect(amount()).toHaveValue('5,00')
    expect(detail()).not.toBeInTheDocument()

    fireEvent.keyDown(row('new'), { key: 'Enter' })
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-act'))
    expect(form()).not.toBeInTheDocument()
    expect(await screen.findByTestId('finance-detail-docked')).toHaveTextContent('9,00')
  })

  it('one panel at a time: the open detail gives way to the form and comes back', async () => {
    env.wide = true
    env.rows = [OLD]
    page()
    fireEvent.click(await screen.findByTestId('tx-row-old'))
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
    fireEvent.click(await create())
    expect(form()).toBeInTheDocument()
    expect(detail()).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('create-transaction-cancel'))
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
  })

  it('a waiting row opens its own sheet in place of the form', async () => {
    await openForm()
    let id = ''
    act(() => void (id = sendCreate('adm', content())))
    fireEvent.click(row(`draft:${id}`))
    expect(screen.getByTestId('create-transaction-cancel')).toHaveTextContent('Закрити')
    expect(form()).toBeInTheDocument()
    expect(detail()).not.toBeInTheDocument()
    const focus = vi.spyOn(row(`draft:${id}`), 'focus')
    await frame()
    expect(focus).not.toHaveBeenCalled() // the sheet has it
  })

  it('a row takes the place of a waiting row that was opened from the list too', async () => {
    env.wide = true
    env.rows = [OLD]
    page()
    await screen.findByTestId('tx-row-old')
    let id = ''
    act(() => void (id = sendCreate('adm', content())))
    fireEvent.click(row(`draft:${id}`))
    expect(form()).toBeInTheDocument()
    fireEvent.click(row('old'))
    expect(form()).not.toBeInTheDocument()
    expect(await screen.findByTestId('finance-detail-docked')).toHaveTextContent('7,00')
  })

  it('narrower, the detail is modal and the row does not take the focus from it', async () => {
    env.rows = [OLD]
    page()
    const old = await screen.findByTestId('tx-row-old')
    const focus = vi.spyOn(old, 'focus')
    fireEvent.click(old)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await frame()
    expect(focus).not.toHaveBeenCalled()
  })

  it('another draft asks for a form with input first, then takes its place', async () => {
    await openForm()
    fireEvent.change(amount(), { target: { value: '5' } })
    let id = ''
    act(() => void (id = sendCreate('adm', content())))
    act(() => openDraft(id))
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-safe'))
    expect(amount()).toHaveValue('5,00')
    act(() => openDraft(id))
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-act'))
    expect(screen.getByTestId('create-transaction-cancel')).toHaveTextContent('Закрити')
    expect(ask()).not.toBeInTheDocument()
  })

  it('a draft that took the place of a form closes once it is saved', async () => {
    await openForm()
    let saved = (_row: { id: string }) => {}
    const send = vi.fn(() => new Promise<{ id: string }>((resolve) => (saved = resolve)))
    let id = ''
    act(() => void (id = sendCreate('adm', content({ send }))))
    act(() => openDraft(id))
    expect(form()).toBeInTheDocument()
    await waitFor(() => expect(send).toHaveBeenCalled())
    await act(async () => saved({ id: 'new' }))
    await waitFor(() => expect(form()).not.toBeInTheDocument())
  })

  it('the search and the sorting work beside a form with input, which stays as it is', async () => {
    await openForm()
    const user = userEvent.setup()
    await user.type(amount(), '5')
    // Every press goes through the pointer checks of user-event: nothing may lie over the page.
    const search = within(screen.getByTestId('finance-search-field')).getByRole('searchbox')
    await user.type(search, 'Олег')
    expect(search).toHaveValue('Олег')
    navigate.mockClear()
    await user.click(screen.getByRole('button', { name: 'Сортування: Дата' }))
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/finance' }))
    expect(screen.queryByTestId('sheet-guard')).not.toBeInTheDocument()
    expect(ask()).not.toBeInTheDocument()
    expect(amount()).toHaveValue('5,00')
  })

  it('a press on another row asks, and after a yes that row opens', async () => {
    await openForm()
    const user = userEvent.setup()
    await user.type(amount(), '5')
    await user.click(row('old'))
    expect(ask()).toBeInTheDocument()
    expect(detail()).not.toBeInTheDocument()
    await afterQuietStart()
    await user.click(screen.getByTestId('create-transaction-dirty-close-act'))
    expect(await screen.findByTestId('finance-detail-docked')).toHaveTextContent('7,00')
    expect(form()).not.toBeInTheDocument()
  })

  it('«Нова транзакція» asks too, and after a yes the form is a new one', async () => {
    await openForm()
    fireEvent.change(amount(), { target: { value: '5' } })
    fireEvent.click(await create())
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-safe'))
    expect(amount()).toHaveValue('5,00')
    fireEvent.click(await create())
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-act'))
    expect(form()).toBeInTheDocument()
    expect(amount()).toHaveValue('')
    expect(ask()).not.toBeInTheDocument()
  })

  it('over a draft «Нова транзакція» opens a new form at once', async () => {
    await openForm()
    let id = ''
    act(() => void (id = sendCreate('adm', content())))
    act(() => openDraft(id))
    expect(screen.queryByTestId('amount-currency-amount-input')).not.toBeInTheDocument()
    fireEvent.click(await create())
    expect(ask()).not.toBeInTheDocument()
    expect(amount()).toHaveValue('')
  })

  it('only input that would be lost holds the way out of the page', async () => {
    const isHeld = () => !(blocker.mock.lastCall![0] as { disabled: boolean }).disabled
    await openForm()
    expect(isHeld()).toBe(false)
    fireEvent.change(amount(), { target: { value: '5' } })
    expect(isHeld()).toBe(true)
    fireEvent.change(amount(), { target: { value: '' } })
    expect(isHeld()).toBe(false)
  })

  it('leaving the page asks first: it stays, or the navigation goes on', async () => {
    const [proceed, reset] = [vi.fn(), vi.fn()]
    await openForm()
    blocker.mockReturnValue({ status: 'blocked', proceed, reset })
    fireEvent.change(amount(), { target: { value: '5' } })
    fireEvent.click(await screen.findByTestId('create-transaction-dirty-close-safe'))
    expect(reset).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    expect(amount()).toHaveValue('5,00')
    fireEvent.click(screen.getByTestId('create-transaction-dirty-close-act'))
    await waitFor(() => expect(proceed).toHaveBeenCalled())
    expect(form()).not.toBeInTheDocument()
  })

  it('«Відкрити» of the snackbar opens the saved row in place of the form', async () => {
    await openForm()
    act(() => openSavedRow('old', 'adm'))
    expect(await screen.findByTestId('finance-detail-docked')).toBeInTheDocument()
    expect(form()).not.toBeInTheDocument()
  })

  it('a further salary part starts a form of its own', async () => {
    await openForm()
    const user = userEvent.setup()
    await user.click(screen.getByTestId('tx-row-menu-old'))
    await user.click(await screen.findByTestId('tx-row-add-salary-part-old'))
    expect(await screen.findByTestId('create-transaction-dialog-title')).toHaveTextContent(
      'Частина зарплати',
    )
  })
})
