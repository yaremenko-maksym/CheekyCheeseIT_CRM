import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { CompanyDetailsResponse } from '@crm/shared'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: apiMock }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { Route } from '../company.index'

// Real people answer the question later than its first half second.
vi.mock('@/hooks/use-quiet-start', async (load) => {
  const real = await load<typeof import('@/hooks/use-quiet-start')>()
  return { ...real, useQuietStart: () => real.useQuietStart(false) }
})

const CompanyDetailsPage = Route.options.component!

const DETAILS: CompanyDetailsResponse = {
  companyName: 'Test Company',
  companyLegalName: 'Test Company LLC',
  companyAddress: '1 Test Street',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: '',
  companyBank: 'Test Bank\nAccount TEST-000',
  companyAuthorityBasis: '',
  version: 3,
  updatedAt: '2026-01-15T10:00:00.000Z',
}

const STALE_ERROR = {
  isAxiosError: true,
  response: {
    status: 409,
    data: { statusCode: 409, code: 'COMPANY_DETAILS_STALE', message: 'Stale company details' },
  },
}

const OPTIONAL_HINT = 'Не заповнено. Контракт із цією змінною не можна буде позначити готовим'

async function renderPage() {
  const client = new QueryClient({
    // the app's own stale time: fresh data is not refetched on focus unless the query asks for it
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: CompanyDetailsPage }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/other',
        component: () => 'other page',
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return { client, invalidate, router }
}

const field = (key: string) => screen.getByTestId<HTMLInputElement>(`company-details-${key}`)
const saveButton = () => screen.getByTestId('company-details-save')

const LABELS = {
  companyName: 'Назва компанії *',
  companyLegalName: 'Юридична назва *',
  companyAddress: 'Адреса *',
  companyCountry: 'Країна *',
  companyContactEmail: 'Контактний email',
  companyRegNumber: 'Реєстраційний номер',
  companyVat: 'VAT-номер',
  companyAuthorityBasis: 'Підстава повноважень',
  companyBank: 'Банківські реквізити',
}

/** It stays in the tab order: a press on it leaves the focus where it is. */
function expectNothingToSave() {
  expect(saveButton()).toHaveClass(
    'h-11',
    'aria-disabled:cursor-not-allowed',
    'aria-disabled:opacity-45',
  )
  expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
  expect(saveButton()).not.toHaveAttribute('aria-busy')
}
function expectCanSave() {
  expect(saveButton()).not.toHaveAttribute('aria-disabled')
  expect(saveButton()).not.toHaveAttribute('aria-busy')
}

function leavePage() {
  const event = new Event('beforeunload', { cancelable: true })
  // jsdom has no BeforeUnloadEvent; Chrome shows its prompt when returnValue is set.
  Object.defineProperty(event, 'returnValue', { writable: true, value: 'unset' })
  window.dispatchEvent(event)
  return event
}

async function renderLoaded(details: Partial<CompanyDetailsResponse> = {}) {
  apiMock.get.mockResolvedValue({ data: { ...DETAILS, ...details } })
  const result = await renderPage()
  await screen.findByTestId('company-details-form')
  return { user: userEvent.setup(), ...result }
}

beforeEach(async () => {
  vi.clearAllMocks()
  await loadCatalog('uk')
})

afterEach(() => focusManager.setFocused(undefined))

describe('company details page — loading', () => {
  it('shows a skeleton and no form while the details load', async () => {
    apiMock.get.mockReturnValue(new Promise(() => undefined))
    await renderPage()
    // Nothing flashes on a fast load.
    expect(screen.queryByTestId('company-details-skeleton')).not.toBeInTheDocument()

    const skeleton = await screen.findByTestId('company-details-skeleton')
    expect(screen.queryByTestId('company-details-form')).not.toBeInTheDocument()
    // The same rows as the form: nothing jumps when the values arrive.
    const rows = within(skeleton).getAllByTestId('company-details-skeleton-row')
    expect(rows).toHaveLength(9)
    // A long name takes two lines of its track: the row is as high as the words make it.
    expect(rows.map((row) => within(row).getByTestId('company-details-ghost').textContent)).toEqual(
      Object.values(LABELS),
    )
    // Only the bank details are a tall field.
    // eslint-disable-next-line testing-library/no-node-access -- a placeholder has no role or name
    const fields = rows.map((row) => row.lastElementChild!.classList)
    const tall = fields.map((one) => one.contains('h-[116px]'))
    expect(tall.filter(Boolean)).toHaveLength(1)
    expect(fields.map((one) => one.contains('h-11'))).toEqual(tall.map((one) => !one))
    expect(skeleton).toHaveAccessibleName('Завантаження')
  })

  it('shows an error with a retry that loads the form', async () => {
    apiMock.get.mockRejectedValueOnce(new Error('boom'))
    await renderPage()

    const retry = await screen.findByRole('button', { name: 'Повторити' })
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Не вдалося завантажити реквізити компанії.',
    )
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Реквізити компанії')
    apiMock.get.mockResolvedValue({ data: DETAILS })
    await userEvent.click(retry)

    expect(await screen.findByTestId('company-details-form')).toBeInTheDocument()
    expect(screen.queryByTestId('stale-notice')).not.toBeInTheDocument()
  })

  it('another try keeps the failure and its button on the screen', async () => {
    apiMock.get.mockRejectedValueOnce(new Error('boom'))
    await renderPage()
    const retry = await screen.findByRole('button', { name: 'Повторити' })
    apiMock.get.mockReturnValue(new Promise(() => {}))
    await userEvent.click(retry)
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'))
    expect(retry).toBeInTheDocument()
    expect(retry).toHaveFocus()
  })

  it('a refresh that fails keeps the form and what is typed, and says that it is old', async () => {
    const { client, user } = await renderLoaded()
    await user.type(field('companyName'), ' 2')
    apiMock.get.mockRejectedValueOnce(new Error('boom'))
    await act(() => client.refetchQueries())

    const notice = await screen.findByTestId('stale-notice')
    expect(field('companyName')).toHaveValue('Test Company 2')
    await user.click(within(notice).getByRole('button', { name: 'Повторити' }))
    await waitFor(() => expect(screen.queryByTestId('stale-notice')).not.toBeInTheDocument())
    expect(field('companyName')).toHaveValue('Test Company 2')
  })
})

describe('company details page — clean and dirty', () => {
  it('fills every field and keeps Save disabled', async () => {
    await renderLoaded()

    expect(apiMock.get).toHaveBeenCalledWith('/company-details')
    expect(field('companyName')).toHaveValue('Test Company')
    expect(field('companyLegalName')).toHaveValue('Test Company LLC')
    expect(field('companyAddress')).toHaveValue('1 Test Street')
    expect(field('companyCountry')).toHaveValue('Testland')
    expect(field('companyContactEmail')).toHaveValue('contracts@example.com')
    expect(field('companyRegNumber')).toHaveValue('TEST-REG-000')
    expect(field('companyVat')).toHaveValue('')
    expect(field('companyBank')).toHaveValue('Test Bank\nAccount TEST-000')
    expect(field('companyAuthorityBasis')).toHaveValue('')
    expectNothingToSave()
    expect(screen.queryByText('Є незбережені зміни')).not.toBeInTheDocument()
  })

  it('labels every field, marks the required ones and groups them', async () => {
    await renderLoaded()

    for (const [key, label] of Object.entries(LABELS)) {
      const input = field(key)
      expect(input.labels?.[0]?.textContent).toBe(label)
      expect(input).toHaveAttribute('aria-required', String(label.endsWith('*')))
      expect(input).toHaveAttribute('spellcheck', 'false')
    }
    expect(field('companyContactEmail')).toHaveAttribute('type', 'email')
    for (const name of ['Компанія', 'Реєстрація', 'Банк']) {
      expect(
        within(screen.getByRole('group', { name })).getByRole('heading', { level: 3, name }),
      ).toBeInTheDocument()
    }
  })

  it('shows at least four bank rows and grows with the text', async () => {
    const { user } = await renderLoaded()
    expect(field('companyBank')).toHaveAttribute('rows', '4')

    await user.type(field('companyBank'), '\n3\n4\n5\n6')
    expect(field('companyBank')).toHaveAttribute('rows', '6')
  })

  it('hints under empty optional fields only', async () => {
    const { user } = await renderLoaded()

    expect(screen.getAllByText(OPTIONAL_HINT)).toHaveLength(2)
    expect(field('companyVat')).toHaveAccessibleDescription(OPTIONAL_HINT)
    expect(field('companyName')).not.toHaveAttribute('aria-describedby')

    await user.type(field('companyVat'), 'TEST-VAT-000')
    expect(screen.getAllByText(OPTIONAL_HINT)).toHaveLength(1)

    await user.clear(field('companyName'))
    expect(screen.getAllByText(OPTIONAL_HINT)).toHaveLength(1)
  })

  it('enables Save, says so and guards the page once a value changes', async () => {
    const { user } = await renderLoaded()

    await user.type(field('companyName'), ' 2')

    expectCanSave()
    expect(screen.getByText('Є незбережені зміни')).toBeInTheDocument()
    const event = leavePage()
    expect(event.defaultPrevented).toBe(true)
    expect(event.returnValue).toBe('')

    await user.type(field('companyName'), '{Backspace}{Backspace}')
    expectNothingToSave()
    expect(leavePage().defaultPrevented).toBe(false)
  })

  it('counts a joined bank line as a change', async () => {
    const { user } = await renderLoaded()

    await user.clear(field('companyBank'))
    await user.type(field('companyBank'), 'Test BankAccount TEST-000')
    expectCanSave()
  })

  it('does not count spaces or blank bank lines as a change', async () => {
    const { user } = await renderLoaded()

    await user.type(field('companyName'), '  ')
    await user.type(field('companyBank'), '\n\n')

    expectNothingToSave()
    expect(leavePage().defaultPrevented).toBe(false)
  })

  it('shows the last save date and time', async () => {
    await renderLoaded()
    expect(screen.getByTestId('company-details-updated-at')).toHaveTextContent(/2026.*\d:\d{2}/)
  })

  it('shows no save date when updatedAt is null', async () => {
    await renderLoaded({ updatedAt: null, version: 0 })
    expect(screen.queryByTestId('company-details-updated-at')).not.toBeInTheDocument()
  })
})

describe('company details page — saving', () => {
  it('sends trimmed values with the loaded version, then becomes clean', async () => {
    const { user, client, invalidate } = await renderLoaded()
    const cancel = vi.spyOn(client, 'cancelQueries')
    const saved = { ...DETAILS, companyName: 'New Name', version: 4 }
    apiMock.put.mockResolvedValue({ data: saved })

    await user.clear(field('companyName'))
    await user.type(field('companyName'), ' New Name ')
    await user.click(saveButton())

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Реквізити компанії збережено'))
    const { version: _version, updatedAt: _updatedAt, ...values } = saved
    expect(apiMock.put).toHaveBeenCalledWith('/company-details', { ...values, expectedVersion: 3 })
    expect(field('companyName')).toHaveValue('New Name')
    expectNothingToSave()
    // The variables panel and the contract fill form read these.
    expect(client.getQueryData(['company-details'])).toEqual(saved)
    expect(cancel).toHaveBeenCalledWith({ queryKey: ['company-details'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['contract-variables'] })

    // The next save must carry the version the server just returned.
    await user.type(field('companyName'), '!')
    await user.click(saveButton())
    await waitFor(() => expect(apiMock.put).toHaveBeenCalledTimes(2))
    expect(apiMock.put.mock.calls[1]?.[1]).toMatchObject({ expectedVersion: 4 })
  })

  it('locks the form but keeps the values readable while the save runs', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockReturnValue(new Promise(() => undefined))

    await user.type(field('companyName'), ' 2')
    // eslint-disable-next-line testing-library/no-node-access -- the spinner is aria-hidden
    expect(saveButton().querySelector('svg')).not.toBeInTheDocument()
    await user.click(saveButton())

    await waitFor(() => expect(saveButton()).toHaveAttribute('aria-busy', 'true'))
    expect(saveButton()).toHaveAttribute('aria-disabled', 'true')
    expect(saveButton()).toHaveFocus()
    expect(saveButton()).toHaveTextContent('Зберегти')
    expect(screen.getByText('Зберігаємо')).toHaveAttribute('role', 'status')
    // eslint-disable-next-line testing-library/no-node-access -- the spinner is aria-hidden
    expect(saveButton().querySelector('svg')).toBeInTheDocument()
    expect(field('companyName')).toHaveAttribute('readonly')
    expect(field('companyName')).toHaveValue('Test Company 2')
  })

  it('keeps the typed text and shows a toast when the save fails', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValue({ isAxiosError: true, response: { status: 403, data: {} } })

    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(field('companyName')).toHaveValue('Test Company 2')
    expectCanSave()
    expect(screen.queryByTestId('company-details-conflict')).not.toBeInTheDocument()
  })
})

describe('company details page: one save at a time', () => {
  it('two fast presses send one request and tell about it once', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockResolvedValue({
      data: { ...DETAILS, companyName: 'Test Company 2', version: 4 },
    })
    await user.type(field('companyName'), ' 2')
    await act(async () => {
      saveButton().click()
      saveButton().click()
    })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(apiMock.put).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('Enter in a field sends nothing while nothing has changed', async () => {
    const { user } = await renderLoaded()
    await user.type(field('companyName'), '{Enter}')
    expect(apiMock.put).not.toHaveBeenCalled()
  })

  it.each([
    ['no answer', new Error('Network Error')],
    ['a server failure', { isAxiosError: true, response: { status: 502, data: {} } }],
  ])('%s: says that it is not known, keeps the text and can save again', async (_name, error) => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValue(error)
    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Невідомо, чи реквізити збережено. Збережіть ще раз. Якщо побачите повідомлення про нові значення, завантажте їх і перевірте',
      ),
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(field('companyName')).toHaveValue('Test Company 2')
    expectCanSave()
  })

  it('offline sends nothing and keeps the text', async () => {
    const { user } = await renderLoaded()
    await user.type(field('companyName'), ' 2')
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await user.click(saveButton())
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться',
      ),
    )
    online.mockRestore()
    expect(apiMock.put).not.toHaveBeenCalled()
    expect(field('companyName')).toHaveValue('Test Company 2')
    expectCanSave()
  })

  it('a save and a load started while the library thinks it is offline are not parked', async () => {
    onlineManager.setOnline(false)
    try {
      const { user } = await renderLoaded()
      apiMock.put.mockResolvedValue({ data: { ...DETAILS, version: 4 } })
      await user.type(field('companyName'), ' 2')
      await user.click(saveButton())
      await waitFor(() => expect(apiMock.put).toHaveBeenCalledTimes(1))
    } finally {
      onlineManager.setOnline(true)
    }
  })
})

describe('company details page — leaving inside the app', () => {
  it('leaves a clean form without a question', async () => {
    const { router } = await renderLoaded()

    act(() => router.history.push('/other'))

    expect(await screen.findByText('other page')).toBeInTheDocument()
  })

  it('leaves without an answer when a running save finishes under the question', async () => {
    const { user, router } = await renderLoaded()
    let finishSave: (value: unknown) => void = () => undefined
    apiMock.put.mockReturnValue(new Promise((resolve) => (finishSave = resolve)))
    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())
    act(() => router.history.push('/other'))
    await screen.findByRole('alertdialog')

    finishSave({ data: { ...DETAILS, companyName: 'Test Company 2', version: 4 } })

    expect(await screen.findByText('other page')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('does not ask when only the search changes', async () => {
    const { user, router } = await renderLoaded()
    await user.type(field('companyName'), ' 2')

    act(() => router.history.push('/?a=1'))

    await waitFor(() => expect(router.state.location.search).toEqual({ a: 1 }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(field('companyName')).toHaveValue('Test Company 2')
  })

  it.each([
    [
      'the button',
      (user: UserEvent) => user.click(screen.getByRole('button', { name: 'Залишитися' })),
    ],
    ['Escape', (user: UserEvent) => user.keyboard('{Escape}')],
  ])('stays with the typed text by %s, then leaves after a confirmation', async (_name, stay) => {
    const { user, router } = await renderLoaded()
    await user.type(field('companyName'), ' 2')

    act(() => router.history.push('/other'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Покинути сторінку «Реквізити компанії»?')
    expect(dialog).toHaveTextContent('Є незбережені зміни. Якщо перейти, їх буде втрачено')
    await stay(user)

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(field('companyName')).toHaveValue('Test Company 2')
    expect(router.state.location.pathname).toBe('/')

    act(() => router.history.push('/other'))
    const leave = await screen.findByRole('button', { name: 'Покинути' })
    expect(leave).toHaveClass('h-11')
    await user.click(leave)
    expect(await screen.findByText('other page')).toBeInTheDocument()
  })
})

describe('company details page — field errors', () => {
  it('shows each message at its field, focuses the first one and sends nothing', async () => {
    const { user } = await renderLoaded()

    await user.clear(field('companyLegalName'))
    await user.clear(field('companyContactEmail'))
    await user.type(field('companyContactEmail'), 'not-an-email')
    await user.click(saveButton())

    await waitFor(() => expect(field('companyLegalName')).toHaveFocus())
    for (const key of ['companyLegalName', 'companyContactEmail']) {
      expect(field(key)).toHaveAttribute('aria-invalid', 'true')
      expect(field(key)).toHaveAccessibleDescription(/\S/)
      expect(field(key)).not.toHaveAccessibleDescription(/zod\./)
    }
    expect(field('companyName')).not.toHaveAttribute('aria-invalid', 'true')
    expect(apiMock.put).not.toHaveBeenCalled()
  })

  it('names the length limit instead of showing raw Zod text', async () => {
    const { user } = await renderLoaded()

    await user.click(field('companyCountry'))
    await user.paste('x'.repeat(101))
    await user.click(saveButton())

    await waitFor(() => expect(field('companyCountry')).toHaveAttribute('aria-invalid', 'true'))
    expect(field('companyCountry')).not.toHaveAccessibleDescription(/Too big/)
  })

  it('clears the message of the edited field only', async () => {
    const { user } = await renderLoaded()

    await user.clear(field('companyName'))
    await user.clear(field('companyCountry'))
    await user.click(saveButton())
    await waitFor(() => expect(field('companyName')).toHaveAttribute('aria-invalid', 'true'))
    await user.type(field('companyName'), 'A')

    expect(field('companyName')).not.toHaveAttribute('aria-invalid', 'true')
    expect(field('companyCountry')).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('company details page — another admin saved first', () => {
  it('keeps the typed text on 409 until the new values are loaded', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValueOnce(STALE_ERROR)

    await user.type(field('companyName'), ' mine')
    await user.click(saveButton())

    const conflict = await screen.findByTestId('company-details-conflict')
    expect(conflict).toHaveTextContent('інший адміністратор')
    expect(conflict).toHaveFocus()
    expect(within(conflict).getByRole('button', { name: 'Завантажити нові значення' })).toHaveClass(
      'min-h-11',
      'whitespace-normal',
    )
    expect(field('companyName')).toHaveClass('h-11')
    expect(conflict).toHaveAttribute('tabindex', '-1')
    expect(field('companyName')).toHaveValue('Test Company mine')
    expect(toast.error).not.toHaveBeenCalled()

    const newer = { ...DETAILS, companyName: 'Their Name', version: 7 }
    apiMock.get.mockResolvedValue({ data: newer })
    await user.click(screen.getByRole('button', { name: 'Завантажити нові значення' }))

    await waitFor(() => expect(field('companyName')).toHaveValue('Their Name'))
    expect(field('companyName')).toHaveFocus()
    expect(screen.queryByTestId('company-details-conflict')).not.toBeInTheDocument()
    expectNothingToSave()

    apiMock.put.mockResolvedValue({ data: { ...newer, companyName: 'Their Name 2', version: 8 } })
    await user.type(field('companyName'), ' 2')
    await user.click(saveButton())
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(apiMock.put.mock.calls[1]?.[1]).toMatchObject({ expectedVersion: 7 })
  })

  it('locks the form while the new values load', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValueOnce(STALE_ERROR)
    await user.type(field('companyName'), ' mine')
    await user.click(saveButton())
    await screen.findByTestId('company-details-conflict')

    apiMock.get.mockReturnValue(new Promise(() => undefined))
    const reload = screen.getByRole('button', { name: 'Завантажити нові значення' })
    await user.click(reload)

    expect(reload).toHaveAttribute('aria-busy', 'true')
    expect(reload).toHaveFocus()
    expect(field('companyName')).toHaveAttribute('readonly')
  })

  it('keeps the typed text when loading the new values fails', async () => {
    const { user } = await renderLoaded()
    apiMock.put.mockRejectedValueOnce(STALE_ERROR)
    await user.type(field('companyName'), ' mine')
    await user.click(saveButton())
    await screen.findByTestId('company-details-conflict')

    apiMock.get.mockRejectedValue(new Error('offline'))
    await user.click(screen.getByRole('button', { name: 'Завантажити нові значення' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(field('companyName')).toHaveValue('Test Company mine')
    expect(screen.getByTestId('company-details-conflict')).toBeInTheDocument()
  })

  it('a background refetch while dirty changes neither the text nor the version sent', async () => {
    const { user, client } = await renderLoaded()
    await user.type(field('companyName'), ' mine')

    apiMock.get.mockResolvedValue({ data: { ...DETAILS, companyName: 'Their Name', version: 7 } })
    await client.refetchQueries({ queryKey: ['company-details'] })
    expect(field('companyName')).toHaveValue('Test Company mine')

    apiMock.put.mockRejectedValueOnce(STALE_ERROR)
    await user.click(saveButton())
    await screen.findByTestId('company-details-conflict')
    expect(apiMock.put.mock.calls[0]?.[1]).toMatchObject({ expectedVersion: 3 })
  })

  it.each([2, 3])('a background refetch never goes back to version %i', async (version) => {
    const { client } = await renderLoaded()

    apiMock.get.mockResolvedValue({ data: { ...DETAILS, companyName: 'Late Answer', version } })
    await act(() => client.refetchQueries({ queryKey: ['company-details'] }))

    expect(field('companyName')).toHaveValue('Test Company')
  })

  it('returning to the tab shows the values saved elsewhere', async () => {
    await renderLoaded()

    apiMock.get.mockResolvedValue({ data: { ...DETAILS, companyName: 'Their Name', version: 7 } })
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })

    await waitFor(() => expect(field('companyName')).toHaveValue('Their Name'))
  })

  it('a page that failed to load loads by itself when the connection comes back', async () => {
    apiMock.get.mockRejectedValueOnce(new Error('boom'))
    await renderPage()
    await screen.findByRole('button', { name: 'Повторити' })
    apiMock.get.mockResolvedValue({ data: DETAILS })
    act(() => {
      onlineManager.setOnline(false)
      onlineManager.setOnline(true)
    })
    expect(await screen.findByTestId('company-details-form')).toBeInTheDocument()
  })

  it('a background refetch while clean shows the newer values', async () => {
    const { client } = await renderLoaded()

    apiMock.get.mockResolvedValue({ data: { ...DETAILS, companyName: 'Their Name', version: 7 } })
    await client.refetchQueries({ queryKey: ['company-details'] })

    await waitFor(() => expect(field('companyName')).toHaveValue('Their Name'))
    expectNothingToSave()
  })
})

it('the star of a required name goes to the next line only with the last word', async () => {
  await renderLoaded()
  // The label «Назва компанії *»: its last word and the star are one piece.
  const lastWord = within(screen.getByTestId('company-details-form')).getAllByText(
    (_, el) => el?.textContent === 'компанії *',
  )
  expect(lastWord).toHaveLength(1)
  expect(lastWord[0]).toHaveClass('whitespace-nowrap')
})
