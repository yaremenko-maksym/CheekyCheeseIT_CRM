/**
 * routes/_authenticated/admin/integrations.index.tsx — the create, rename and secret dialogs of the
 * meeting recorder (CR-865-M-8), and since the redesign the page around them: cards, menu, the
 * one-time media token.
 */
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { installMatchMedia } from '@/components/shell/__tests__/shell-test-utils'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { recorderApi, connections, query } = vi.hoisted(() => {
  const connection = (id: string, name: string) => ({
    id,
    name,
    enabled: true,
    secretSet: false,
    mediaProvisioned: false,
    mediaTokenUpdatedAt: null as string | null,
    expectedSource: null,
    signingSecretUpdatedAt: null as string | null,
    lastVerifiedAt: null as string | null,
    lastEventAt: null as string | null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    webhookPath: `/webhook/${id}`,
  })
  const connections = [connection('c-1', 'Alpha'), connection('c-2', 'Beta')]
  return {
    query: {
      data: connections as Array<ReturnType<typeof connection>> | undefined,
      isLoading: false,
      isFetching: false,
      isError: false,
      errorUpdateCount: 0,
      refetch: vi.fn(),
    },
    recorderApi: {
      issueMediaToken: vi.fn(),
      createConnection: vi.fn(),
      updateConnection: vi.fn(),
      setConnectionSecret: vi.fn(),
      resetConnectionPairing: vi.fn(),
    },
    connections,
  }
})

vi.mock('@/lib/meeting-recorder-api', () => ({
  MEETING_RECORDER_CONNECTIONS_QUERY_KEY: ['meeting-recorder', 'connections'],
  meetingRecorderApi: recorderApi,
  useMeetingRecorderConnections: () => query,
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { CreateDialog, SecretDialog } from '../components/integrations/ConnectionDialogs'
import { QUIET_MS } from '@/hooks/use-quiet-start'
import { Route } from '../integrations.index'

// Real people answer later; a case about the first half second turns the rule on.
const quiet = vi.hoisted(() => ({ on: false }))
vi.mock('@/hooks/use-quiet-start', async (load) => {
  const real = await load<typeof import('@/hooks/use-quiet-start')>()
  return { ...real, useQuietStart: (isQuiet: boolean) => real.useQuietStart(isQuiet && quiet.on) }
})

const Page = Route.options.component!

// The smallest accepted shape: the prefix and 24 bytes of Base64.
const SECRET = `whsec_${btoa('x'.repeat(24))}`
const NAME_REQUIRED = 'Введіть назву підключення'
const SECRET_INVALID = 'Signing secret має починатися з whsec_ і містити 24–64 байти Base64'

/** The server said no; an error without a status never got an answer. */
const refused = { response: { status: 400 } }
const noAnswer = new Error('Network Error')
const UNKNOWN = 'Невідомо, чи зміну збережено. Перевірте підключення у списку'
const OFFLINE = 'Немає з’єднання, тож нічого не надіслано. Спробуйте ще раз, коли воно з’явиться'

const CONNECTIONS_KEY = ['meeting-recorder', 'connections']
const OTHER_KEY = ['something-else']
let client: QueryClient
let leave: () => void

function setup(ui = <Page />) {
  client = new QueryClient()
  client.setQueryData(CONNECTIONS_KEY, [])
  client.setQueryData(OTHER_KEY, [])
  ;({ unmount: leave } = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>, {
    wrapper: I18nTestProvider,
  }))
  return userEvent.setup()
}

type User = ReturnType<typeof userEvent.setup>

async function openFromMenu(user: User, index: number, item: string) {
  await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[index]!)
  await user.click(await screen.findByRole('menuitem', { name: item }))
  return screen.findByRole('dialog')
}

async function openCreate(user: User) {
  await user.click(screen.getByRole('button', { name: 'Додати підключення' }))
  return screen.findByRole('dialog')
}

const button = (dialog: HTMLElement, name: string) => within(dialog).getByRole('button', { name })
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

/** A write asks for the connections again, and leaves the rest of the cache alone. */
function expectOnlyConnectionsRefreshed() {
  expect(client.getQueryState(CONNECTIONS_KEY)?.isInvalidated).toBe(true)
  expect(client.getQueryState(OTHER_KEY)?.isInvalidated).toBe(false)
}

/** The secret must live in the form and in the request only, never in what the app keeps. */
function expectSecretNotCached() {
  const kept = JSON.stringify([
    client
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state]),
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ])
  expect(kept).toContain('something-else')
  expect(kept).not.toContain(SECRET)
}

/** The field is marked as wrong and names its error, or neither. */
function expectFieldError(field: HTMLElement, error: string | null) {
  if (error === null) {
    expect(field).toHaveAttribute('aria-invalid', 'false')
    expect(field).not.toHaveAttribute('aria-describedby')
  } else {
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAccessibleDescription(error)
  }
}

/** A request the test finishes by hand. */
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const setOnline = (online: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)

beforeEach(async () => {
  vi.resetAllMocks()
  Object.assign(query, {
    data: connections,
    isLoading: false,
    isFetching: false,
    isError: false,
    errorUpdateCount: 0,
  })
  await loadCatalog('uk')
})

afterEach(() => {
  installMatchMedia(1024)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** While it waits the button keeps its label and the focus, and takes no second press. */
async function expectBusy(control: HTMLElement) {
  await waitFor(() => expect(control).toHaveAttribute('aria-busy', 'true'))
  expect(control).toHaveAttribute('aria-disabled', 'true')
  expect(control).toBeEnabled()
}

/** A dialog gives the focus back in a timer after the page is gone: only the process hears it break. */
async function expectNothingBreaksOnLeave() {
  const broken = vi.fn()
  process.on('uncaughtException', broken)
  leave()
  await act(() => new Promise((done) => setTimeout(done, 20)))
  process.off('uncaughtException', broken)
  expect(broken).not.toHaveBeenCalled()
}

describe('create dialog', () => {
  it('leaving the page with the form open breaks nothing', async () => {
    await openCreate(setup())
    await expectNothingBreaksOnLeave()
  })

  it('shows both errors on submit and clears each one when its field changes', async () => {
    const user = setup()
    const dialog = await openCreate(user)
    const name = within(dialog).getByLabelText('Назва')
    const secret = within(dialog).getByLabelText('Signing secret')
    for (const one of [name, secret, button(dialog, 'Скасувати')]) expect(one).toHaveClass('h-11')
    expect(within(dialog).queryByText(NAME_REQUIRED)).not.toBeInTheDocument()
    expectFieldError(name, null)
    expectFieldError(secret, null)
    // Both fields are controlled from the first render.
    expect(name).toHaveAttribute('value', '')
    expect(secret).toHaveAttribute('value', '')
    expect(secret).toHaveAttribute('spellcheck', 'false')

    await user.click(button(dialog, 'Створити'))
    expect(await within(dialog).findByText(NAME_REQUIRED)).toBeInTheDocument()
    expect(within(dialog).getByText(SECRET_INVALID)).toBeInTheDocument()
    expectFieldError(name, NAME_REQUIRED)
    expectFieldError(secret, SECRET_INVALID)

    await user.type(within(dialog).getByLabelText('Назва'), 'G')
    expect(within(dialog).queryByText(NAME_REQUIRED)).not.toBeInTheDocument()
    expect(within(dialog).getByText(SECRET_INVALID)).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Signing secret'), 'w')
    expect(within(dialog).queryByText(SECRET_INVALID)).not.toBeInTheDocument()
    expect(recorderApi.createConnection).not.toHaveBeenCalled()
  })

  it('checks both fields again on every submit, also while one is still wrong', async () => {
    const user = setup()
    const dialog = await openCreate(user)
    await user.click(button(dialog, 'Створити'))
    await user.type(within(dialog).getByLabelText('Signing secret'), 'nope')
    expect(within(dialog).queryByText(SECRET_INVALID)).not.toBeInTheDocument()

    await user.click(button(dialog, 'Створити'))
    expect(await within(dialog).findByText(SECRET_INVALID)).toBeInTheDocument()
    expect(within(dialog).getByText(NAME_REQUIRED)).toBeInTheDocument()
  })

  it('clears the secret before the request, saves both values, closes and reopens empty', async () => {
    const request = pending<{ id: string }>()
    recorderApi.createConnection.mockReturnValueOnce(request.promise)
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), '  Gamma ')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))

    await expectBusy(button(dialog, 'Створити'))
    expect(button(dialog, 'Створити')).toHaveFocus()
    expect(within(dialog).getByRole('status')).toHaveTextContent('Створюємо')
    expect(button(dialog, 'Скасувати')).toBeDisabled()
    expect(within(dialog).getByLabelText('Signing secret')).toHaveValue('')
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expectSecretNotCached()

    await act(async () => request.resolve({ id: 'c-3' }))
    await closed()
    expectSecretNotCached()
    expect(recorderApi.createConnection.mock.calls).toEqual([[{ name: 'Gamma' }]])
    expect(recorderApi.setConnectionSecret.mock.calls).toEqual([['c-3', { secret: SECRET }]])
    expect(toast.success).toHaveBeenCalledWith('Підключення створено')
    expectOnlyConnectionsRefreshed()

    const reopened = await openCreate(user)
    expect(within(reopened).getByLabelText('Назва')).toHaveValue('')
    expect(button(reopened, 'Створити')).toBeEnabled()
  })

  it('a failed create keeps the name, drops the secret and can be sent again', async () => {
    recorderApi.createConnection.mockRejectedValueOnce(refused)
    recorderApi.createConnection.mockResolvedValueOnce({ id: 'c-3' })
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося створити підключення'))
    expect(within(dialog).getByLabelText('Назва')).toHaveValue('Gamma')
    expect(within(dialog).getByLabelText('Signing secret')).toHaveValue('')

    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
    await closed()
    expect(recorderApi.createConnection).toHaveBeenCalledTimes(2)
  })

  it('a saved connection with a refused secret closes and says so', async () => {
    recorderApi.createConnection.mockResolvedValueOnce({ id: 'c-3' })
    recorderApi.setConnectionSecret.mockRejectedValueOnce(refused)
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
    await closed()
    expect(toast.error).toHaveBeenCalledWith(
      'Підключення створено, але signing secret не вдалося зберегти',
    )
  })

  it('cancel drops the values and the errors', async () => {
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.click(button(dialog, 'Створити'))
    await within(dialog).findByText(SECRET_INVALID)
    await user.click(button(dialog, 'Скасувати'))
    await closed()

    const reopened = await openCreate(user)
    expect(within(reopened).getByLabelText('Назва')).toHaveValue('')
    expect(within(reopened).queryByText(SECRET_INVALID)).not.toBeInTheDocument()
  })
})

it.each([
  [375, ['Створити', 'Скасувати']],
  [1024, ['Скасувати', 'Створити']],
])(
  'at %i px the buttons of a dialog stand in the order %j, and there is no third way out',
  async (width, names) => {
    installMatchMedia(width)
    const user = setup()
    const dialog = await openCreate(user)
    const buttons = within(dialog).getAllByRole('button')
    expect(buttons.map((one) => one.textContent)).toEqual(names)
    // Only a write that destroys something looks like one.
    expect(button(dialog, 'Створити')).not.toHaveClass('text-destructive')
  },
)

describe('rename dialog', () => {
  it('starts from the current name, refuses a blank one and saves the trimmed text', async () => {
    recorderApi.updateConnection.mockResolvedValueOnce({})
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Перейменувати')
    const name = within(dialog).getByLabelText('Назва')
    expect(name).toHaveClass('h-11')
    expect(name).toHaveValue('Alpha')
    expectFieldError(name, null)

    await user.clear(name)
    await user.click(button(dialog, 'Зберегти'))
    expect(await within(dialog).findByText(NAME_REQUIRED)).toBeInTheDocument()
    expectFieldError(name, NAME_REQUIRED)
    await user.type(name, ' Omega ')
    expect(within(dialog).queryByText(NAME_REQUIRED)).not.toBeInTheDocument()

    await user.click(button(dialog, 'Зберегти'))
    await closed()
    expect(recorderApi.updateConnection.mock.calls).toEqual([['c-1', { name: 'Omega' }]])
    expect(toast.success).toHaveBeenCalledWith('Підключення перейменовано')
    expectOnlyConnectionsRefreshed()
  })

  it('an abandoned edit does not leak into the next connection or the same one', async () => {
    const user = setup()
    const first = await openFromMenu(user, 0, 'Перейменувати')
    await user.type(within(first).getByLabelText('Назва'), ' edited')
    await user.click(button(first, 'Скасувати'))
    await closed()

    const second = await openFromMenu(user, 1, 'Перейменувати')
    expect(within(second).getByLabelText('Назва')).toHaveValue('Beta')
    await user.keyboard('{Escape}')
    await closed()

    const again = await openFromMenu(user, 0, 'Перейменувати')
    expect(within(again).getByLabelText('Назва')).toHaveValue('Alpha')
  })

  it('Escape does not close the dialog while the rename is being saved', async () => {
    const request = pending<object>()
    recorderApi.updateConnection.mockReturnValueOnce(request.promise)
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Перейменувати')
    await user.click(button(dialog, 'Зберегти'))
    await expectBusy(button(dialog, 'Зберегти'))
    await user.keyboard('{Escape}')
    expect(dialog).toHaveAttribute('data-state', 'open')

    await act(async () => request.resolve({}))
    await closed()
  })

  it('two fast presses send one request and show one toast (backlog 567)', async () => {
    recorderApi.updateConnection.mockResolvedValue({})
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Перейменувати')
    const save = button(dialog, 'Зберегти')
    // One act: both presses come before the next render.
    act(() => {
      save.click()
      save.click()
    })
    await closed()
    expect(recorderApi.updateConnection).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('a failed rename keeps the dialog and the typed name', async () => {
    recorderApi.updateConnection.mockRejectedValueOnce(refused)
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Перейменувати')
    await user.type(within(dialog).getByLabelText('Назва'), '2')
    await user.click(button(dialog, 'Зберегти'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося перейменувати підключення'),
    )
    expect(within(dialog).getByLabelText('Назва')).toHaveValue('Alpha2')
    expect(button(dialog, 'Зберегти')).toBeEnabled()
  })
})

describe('secret dialog', () => {
  it('refuses a malformed secret, then clears the field before the request and closes', async () => {
    const request = pending<void>()
    recorderApi.setConnectionSecret.mockReturnValueOnce(request.promise)
    const user = setup()
    const dialog = await openFromMenu(user, 1, 'Налаштувати signing secret')
    const secret = within(dialog).getByLabelText('Новий signing secret')
    expect(secret).toHaveClass('h-11')
    expect(dialog).toHaveAccessibleName('Налаштувати signing secret')
    expectFieldError(secret, null)
    expect(secret).toHaveAttribute('value', '')
    expect(secret).toHaveAttribute('spellcheck', 'false')
    await user.type(secret, 'nope')
    await user.click(button(dialog, 'Зберегти'))
    expect(await within(dialog).findByText(SECRET_INVALID)).toBeInTheDocument()
    expectFieldError(secret, SECRET_INVALID)
    expect(recorderApi.setConnectionSecret).not.toHaveBeenCalled()

    await user.clear(secret)
    expect(within(dialog).queryByText(SECRET_INVALID)).not.toBeInTheDocument()
    await user.type(secret, SECRET)
    await user.click(button(dialog, 'Зберегти'))
    await expectBusy(button(dialog, 'Зберегти'))
    expect(secret).toHaveValue('')
    expectSecretNotCached()

    await act(async () => request.resolve())
    await closed()
    expectSecretNotCached()
    expect(recorderApi.setConnectionSecret.mock.calls).toEqual([['c-2', { secret: SECRET }]])
    expect(toast.success).toHaveBeenCalledWith('Signing secret оновлено')
    expectOnlyConnectionsRefreshed()
  })

  it('a failed save keeps the dialog open with an empty field', async () => {
    recorderApi.setConnectionSecret.mockRejectedValueOnce(refused)
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Налаштувати signing secret')
    await user.type(within(dialog).getByLabelText('Новий signing secret'), SECRET)
    await user.click(button(dialog, 'Зберегти'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося оновити signing secret'),
    )
    expect(within(dialog).getByLabelText('Новий signing secret')).toHaveValue('')
    expect(button(dialog, 'Зберегти')).toBeEnabled()
    expectSecretNotCached()
  })
})

it('a secret that is set already is replaced, and the dialog says so', async () => {
  query.data = [{ ...connections[0]!, secretSet: true }]
  const dialog = await openFromMenu(setup(), 0, 'Замінити signing secret')
  expect(dialog).toHaveAccessibleName('Замінити signing secret')
})

describe('reset pairing dialog', () => {
  async function openReset(user: User) {
    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
    await user.click(await screen.findByRole('menuitem', { name: 'Скинути прив’язку' }))
    return screen.findByRole('alertdialog')
  }

  it('resets the chosen connection, closes and asks for a new secret', async () => {
    const request = pending<object>()
    recorderApi.resetConnectionPairing.mockReturnValueOnce(request.promise)
    const user = setup()
    const dialog = await openReset(user)
    await user.click(button(dialog, 'Скинути прив’язку'))
    await expectBusy(button(dialog, 'Скинути прив’язку'))
    expect(button(dialog, 'Скасувати')).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(dialog).toHaveAttribute('data-state', 'open')

    await act(async () => request.resolve({}))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(recorderApi.resetConnectionPairing.mock.calls).toEqual([['c-1']])
    expect(toast.success).toHaveBeenCalledWith(
      'Прив’язку скинуто. Налаштуйте новий signing secret.',
    )
    expectOnlyConnectionsRefreshed()
  })

  it('a failed reset says so and keeps the dialog', async () => {
    recorderApi.resetConnectionPairing.mockRejectedValueOnce(refused)
    const user = setup()
    const dialog = await openReset(user)
    await user.click(button(dialog, 'Скинути прив’язку'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося скинути прив’язку'))
    expect(button(dialog, 'Скинути прив’язку')).not.toHaveAttribute('aria-busy')
  })
})

describe('the list', () => {
  const card = (index: number) => screen.getAllByTestId('connection-card')[index]!
  const facts = (index: number) =>
    within(card(index))
      .getAllByRole('term')
      .map((term, i) => [
        term.textContent,
        within(card(index)).getAllByRole('definition')[i]!.textContent,
      ])

  it('names the page and draws one card per connection, every value beside its name', () => {
    query.data = [
      {
        ...connections[0]!,
        secretSet: true,
        mediaProvisioned: true,
        signingSecretUpdatedAt: '2026-12-02T10:00:00.000Z',
        mediaTokenUpdatedAt: '2026-12-03T10:00:00.000Z',
        lastVerifiedAt: '2026-12-04T10:00:00.000Z',
        lastEventAt: '2026-12-05T10:00:00.000Z',
      },
      connections[1]!,
    ]
    setup()
    expect(screen.getByRole('heading', { level: 2, name: 'Інтеграції' })).toBeInTheDocument()
    expect(within(card(0)).getByRole('heading', { level: 3, name: 'Alpha' })).toBeInTheDocument()
    const url = `${window.location.origin}/webhook/`
    const [webhook, ...rest] = facts(0)
    expect(webhook).toEqual(['Webhook URL', `${url}c-1`])
    expect(rest).toEqual([
      [
        'Signing secret',
        expect.stringMatching(/^Signing secret налаштованоОновлено: 2 груд\. 2026/),
      ],
      ['Остання перевірка', expect.stringMatching(/^4 груд\. 2026.*\d:00/)],
      ['Остання подія', expect.stringMatching(/^5 груд\. 2026.*\d:00/)],
      ['Media token', expect.stringMatching(/^НалаштованоОновлено: 3 груд\. 2026/)],
    ])
    expect(facts(1)).toEqual([
      ['Webhook URL', `${url}c-2`],
      ['Signing secret', 'Signing secret не налаштовано'],
      ['Остання перевірка', 'Ще не було'],
      ['Остання подія', 'Ще не було'],
      ['Media token', 'Не налаштовано'],
    ])
  })

  it.each([
    [
      'Вимкнено',
      'bg-secondary',
      { enabled: false, secretSet: true, lastVerifiedAt: '2026-12-04T10:00:00.000Z' },
    ],
    ['Потрібен signing secret', 'text-orange-400', { secretSet: false }],
    ['Очікує перевірки', 'bg-secondary', { secretSet: true }],
    [
      'Підключено',
      'text-green-400',
      { secretSet: true, lastVerifiedAt: '2026-12-04T10:00:00.000Z' },
    ],
  ])('says «%s» in the colour of that state', (label, colour, state) => {
    query.data = [{ ...connections[0]!, ...state }]
    setup()
    const status = within(card(0)).getByTestId('connection-status')
    expect(status).toHaveTextContent(label)
    expect(status).toHaveClass(colour)
  })

  it('gives each card the badge of its own connection', () => {
    query.data = [{ ...connections[0]!, secretSet: true }, connections[1]!]
    setup()
    const status = (index: number) => within(card(index)).getByTestId('connection-status')
    expect(status(0)).toHaveTextContent(/^Очікує перевірки$/)
    expect(status(1)).toHaveTextContent(/^Потрібен signing secret$/)
  })

  it('an empty list has one button, its own', () => {
    query.data = []
    setup()
    expect(screen.getByText('Підключень Meeting Recorder поки немає')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Додати підключення' })).toHaveLength(1)
  })

  it('says that it loads, and offers nothing to add yet', async () => {
    Object.assign(query, { data: undefined, isLoading: true })
    setup()
    expect(await screen.findByRole('status', { name: 'Завантаження' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Додати підключення' })).toBeNull()
  })

  it('a list that cannot be loaded says so; another try keeps the button', async () => {
    Object.assign(query, { data: undefined, isError: true, errorUpdateCount: 1 })
    const user = setup()
    const failure = screen.getByRole('alert')
    expect(failure).toHaveTextContent('Не вдалося завантажити підключення Meeting Recorder.')
    expect(screen.queryByRole('button', { name: 'Додати підключення' })).toBeNull()
    await user.click(button(failure, 'Повторити'))
    expect(query.refetch).toHaveBeenCalledTimes(1)
  })

  it('another try does not go back to the placeholder', () => {
    Object.assign(query, {
      data: undefined,
      isLoading: true,
      isFetching: true,
      errorUpdateCount: 1,
    })
    setup()
    expect(button(screen.getByRole('alert'), 'Повторити')).toHaveAttribute('aria-busy', 'true')
  })

  it('a failed refresh keeps the cards and says that they are old', async () => {
    Object.assign(query, { isError: true })
    const user = setup()
    expect(screen.getAllByTestId('connection-card')).toHaveLength(2)
    const notice = screen.getByTestId('stale-notice')
    await user.click(button(notice, 'Повторити'))
    expect(query.refetch).toHaveBeenCalledTimes(1)
  })

  // On a phone the long address stands under its name, every other value beside it.
  const BESIDE = 'grid-cols-[112px_minmax(0,1fr)]'

  it('gives the address the whole width of a phone, and no other value', () => {
    setup()
    const rows = within(card(0))
      .getAllByRole('term')
      // eslint-disable-next-line testing-library/no-node-access -- the row around a term has no role
      .map((term) => [term.textContent, term.parentElement!.classList.contains(BESIDE)])
    expect(rows).toEqual([
      ['Webhook URL', false],
      ['Signing secret', true],
      ['Остання перевірка', true],
      ['Остання подія', true],
      ['Media token', true],
    ])
  })

  it('the placeholder has the same rows', async () => {
    Object.assign(query, { data: undefined, isLoading: true, isFetching: true })
    setup()
    // eslint-disable-next-line testing-library/no-node-access -- a placeholder row has no role or name
    const rows = [...(await screen.findByRole('status')).querySelectorAll('.grid')]
    const one = [false, true, true, true, true]
    expect(rows.map((row) => row.classList.contains(BESIDE))).toEqual([...one, ...one])
    // The words of a usual card make their height, so a line breaks where a real one does.
    const address = `${window.location.origin}/api/integrations/meeting-recorder/00000000-0000-4000-8000-000000000000/webhook`
    expect(rows.slice(0, 5).map((row) => row.textContent)).toEqual([
      `Webhook URL${address}`,
      expect.stringMatching(
        /^Signing secretSigning secret налаштованоОновлено: 4 груд\. 2026 р\., \d\d:\d\d$/,
      ),
      expect.stringMatching(/^Остання перевірка4 груд\. 2026 р\., \d\d:\d\d$/),
      'Остання подіяЩе не було',
      expect.stringMatching(/^Media tokenНалаштованоОновлено: 4 груд\. 2026 р\., \d\d:\d\d$/),
    ])
    // Nobody reads, presses or reaches them by keyboard, with or without the styles.
    expect(screen.queryByRole('term')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Скопіювати Webhook URL' })).toBeNull()
    // eslint-disable-next-line testing-library/no-node-access -- the box around hidden rows has no role
    expect(rows[0]!.closest('[aria-hidden]')).toHaveClass('[&_:is(dt,dd)]:invisible')
    // eslint-disable-next-line testing-library/no-node-access -- the box around hidden rows has no role
    expect(rows[0]!.closest('[aria-hidden]')).toHaveAttribute('inert')
  })

  it.each([
    [375, true],
    [1024, false],
  ])('at %i px the add button keeps 44 px and is a square only on a phone', (width, square) => {
    installMatchMedia(width)
    setup()
    const add = screen.getByRole('button', { name: 'Додати підключення' })
    expect(add).toHaveClass('h-11')
    // Held, it looks held.
    expect(add).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-45')
    expect(add.classList.contains('w-11')).toBe(square)
  })
})

describe('the webhook address', () => {
  it('is copied in its field, which says so for a moment', async () => {
    setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const copy = screen.getAllByRole('button', { name: 'Скопіювати Webhook URL' })[1]!
    expect(screen.queryByText('Скопійовано')).toBeNull()
    fireEvent.click(copy)
    expect(await screen.findByText('Скопійовано')).toHaveAttribute('role', 'status')
    expect(write.mock.calls).toEqual([[`${window.location.origin}/webhook/c-2`]])
    act(() => vi.advanceTimersByTime(3000))
    expect(screen.queryByText('Скопійовано')).toBeNull()
  })

  it('a refused copy is told, not shown as done', async () => {
    setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Скопіювати Webhook URL' })[0]!)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося скопіювати Webhook URL'),
    )
    expect(screen.queryByText('Скопійовано')).toBeNull()
  })
})

describe('the menu', () => {
  /** Only the reset looks like a loss. */
  const LAST_ONLY = [false, false, false, false, true]
  const openMenu = (user: User, index = 0) =>
    user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[index]!)

  it('names what each action does now, the reset last', async () => {
    query.data = [
      connections[0]!,
      { ...connections[1]!, enabled: false, secretSet: true, mediaProvisioned: true },
    ]
    const user = setup()
    await openMenu(user)
    const items = screen.getAllByRole('menuitem')
    for (const item of items) expect(item).toHaveClass('pointer-coarse:min-h-11')
    expect(items.map((item) => item.classList.contains('text-destructive'))).toEqual(LAST_ONLY)
    const names = () => screen.getAllByRole('menuitem').map((item) => item.textContent)
    expect(names()).toEqual([
      'Перейменувати',
      'Вимкнути',
      'Налаштувати signing secret',
      'Створити media token',
      'Скинути прив’язку',
    ])
    await user.keyboard('{Escape}')
    await openMenu(user, 1)
    expect(names()).toEqual([
      'Перейменувати',
      'Увімкнути',
      'Замінити signing secret',
      'Замінити media token',
      'Скинути прив’язку',
    ])
  })

  it('is a sheet under the name of the connection on a phone', async () => {
    installMatchMedia(375)
    const user = setup()
    await openMenu(user, 1)
    const sheet = await screen.findByRole('dialog', { name: 'Beta' })
    expect(button(sheet, 'Перейменувати')).toHaveClass(
      'min-h-[52px]',
      'disabled:opacity-45',
      'focus-visible:ring-2',
    )
    const actions = within(sheet).getAllByRole('button')
    expect(actions.map((one) => one.classList.contains('text-destructive'))).toEqual(LAST_ONLY)
    expect(screen.queryByRole('menu')).toBeNull()
    await user.click(button(sheet, 'Перейменувати'))
    const dialog = await screen.findByRole('dialog', { name: 'Перейменувати підключення' })
    expect(within(dialog).getByLabelText('Назва')).toHaveValue('Beta')
    expect(screen.queryByRole('dialog', { name: 'Beta' })).toBeNull()
  })

  it('leaving the page with the sheet open breaks nothing', async () => {
    installMatchMedia(375)
    const user = setup()
    await openMenu(user)
    await screen.findByRole('dialog', { name: 'Alpha' })
    await expectNothingBreaksOnLeave()
  })

  it('the sheet closes without an action too', async () => {
    installMatchMedia(375)
    const user = setup()
    await openMenu(user)
    await screen.findByRole('dialog', { name: 'Alpha' })
    await user.keyboard('{Escape}')
    await closed()
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]).toHaveFocus(),
    )
  })

  it.each([
    [0, 'Вимкнути', { enabled: false }, 'Підключення вимкнено'],
    [1, 'Увімкнути', { enabled: true }, 'Підключення увімкнено'],
  ])('switch %i: «%s» is sent and told', async (index, name, body, told) => {
    query.data = [connections[0]!, { ...connections[1]!, enabled: false }]
    const request = pending<object>()
    recorderApi.updateConnection.mockReturnValueOnce(request.promise)
    const user = setup()
    await openMenu(user, index)
    await user.click(await screen.findByRole('menuitem', { name }))
    expect(recorderApi.updateConnection.mock.calls).toEqual([[`c-${index + 1}`, body]])

    // Nothing else may be written until the answer.
    await openMenu(user, 0)
    for (const item of screen.getAllByRole('menuitem'))
      expect(item).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')

    await act(async () => request.resolve({}))
    expect(toast.success).toHaveBeenCalledWith(told)
    expectOnlyConnectionsRefreshed()
  })

  it('a refused switch says so', async () => {
    recorderApi.updateConnection.mockRejectedValueOnce(refused)
    const user = setup()
    await openMenu(user)
    await user.click(await screen.findByRole('menuitem', { name: 'Вимкнути' }))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося змінити стан підключення'),
    )
  })
})

describe('the media token', () => {
  // Not a real one: it only has to be found again.
  const TOKEN = 'test-media-token'
  const token = () => screen.queryByText(TOKEN)

  function expectTokenNotKept() {
    const kept = JSON.stringify([
      client
        .getQueryCache()
        .getAll()
        .map((entry) => entry.state),
      client
        .getMutationCache()
        .getAll()
        .map((entry) => entry.state),
      { ...localStorage },
      { ...sessionStorage },
    ])
    expect(kept).not.toContain(TOKEN)
  }

  async function press(user: User, name: string) {
    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
    await user.click(await screen.findByRole('menuitem', { name }))
  }

  it('is shown once, copied in place, and gone with its dialog', async () => {
    recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    )
    const user = setup()
    await press(user, 'Створити media token')
    const dialog = await screen.findByRole('dialog', { name: 'Media token для Meeting Recorder' })
    expect(within(dialog).getByText(TOKEN)).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Alpha')
    expect(recorderApi.issueMediaToken.mock.calls).toEqual([['c-1']])
    expect(toast.success).toHaveBeenCalledWith('Media token створено')
    expectOnlyConnectionsRefreshed()
    expectTokenNotKept()

    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await user.click(button(dialog, 'Скопіювати media token'))
    expect(await within(dialog).findByText('Скопійовано')).toBeInTheDocument()
    expect(write.mock.calls).toEqual([[TOKEN]])

    await user.click(button(dialog, 'Готово'))
    await closed()
    expect(token()).toBeNull()
    expectTokenNotKept()
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN)
  })

  it('a refused copy of it is told, and its dialog has one way out', async () => {
    recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
    const user = setup()
    await press(user, 'Створити media token')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByRole('button', { name: 'Закрити' })).toBeNull()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'))
    await user.click(button(dialog, 'Скопіювати media token'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося скопіювати media token'),
    )
  })

  it('Escape does not drop it, only «Готово» does', async () => {
    recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
    const user = setup()
    await press(user, 'Створити media token')
    await screen.findByText(TOKEN)
    await user.keyboard('{Escape}')
    expect(token()).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open')
    await user.click(button(screen.getByRole('dialog'), 'Готово'))
    await closed()
    expect(token()).toBeNull()
  })

  it.each([1440, 375])(
    '%i: after a replaced one the focus is on the menu of its card',
    async (width) => {
      installMatchMedia(width)
      query.data = connections.map((one) => ({ ...one, mediaProvisioned: true }))
      recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
      const user = setup()
      const menu = screen.getAllByRole('button', { name: 'Дії з підключенням' })[1]!
      await user.click(menu)
      await user.click(
        await screen.findByRole(width === 375 ? 'button' : 'menuitem', {
          name: 'Замінити media token',
        }),
      )
      await user.click(button(await screen.findByRole('alertdialog'), 'Замінити token'))
      await screen.findByText(TOKEN)
      await user.click(button(screen.getByRole('dialog'), 'Готово'))
      await closed()
      await waitFor(() => expect(menu).toHaveFocus())
    },
  )

  it('leaving the page with its dialog open breaks nothing', async () => {
    recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
    const user = setup()
    await press(user, 'Створити media token')
    await screen.findByRole('dialog', { name: 'Media token для Meeting Recorder' })
    await expectNothingBreaksOnLeave()
    expect(token()).toBeNull()
  })

  it('when its card is gone the focus is on the title', async () => {
    query.data = [{ ...connections[0]!, mediaProvisioned: true }]
    recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
    const user = setup()
    await press(user, 'Замінити media token')
    const answer = button(await screen.findByRole('alertdialog'), 'Замінити token')
    query.data = [connections[1]!]
    await user.click(answer)
    await screen.findByText(TOKEN)
    await user.click(button(screen.getByRole('dialog'), 'Готово'))
    await closed()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Інтеграції' })).toHaveFocus())
  })

  it('a replacement is asked about, sent once, and answers with the new token', async () => {
    query.data = [{ ...connections[0]!, mediaProvisioned: true }]
    const request = pending<{ token: string }>()
    recorderApi.issueMediaToken.mockReturnValueOnce(request.promise)
    const user = setup()
    await press(user, 'Замінити media token')
    const question = await screen.findByRole('alertdialog', { name: 'Замінити media token?' })
    expect(recorderApi.issueMediaToken).not.toHaveBeenCalled()
    const replace = button(question, 'Замінити token')
    act(() => {
      replace.click()
      replace.click()
    })
    await expectBusy(replace)
    expect(button(question, 'Скасувати')).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(question).toHaveAttribute('data-state', 'open')

    await act(async () => request.resolve({ token: TOKEN }))
    expect(await screen.findByText(TOKEN)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(recorderApi.issueMediaToken).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith('Media token замінено')
  })

  it('while one is on its way «Додати підключення» waits, keeps the focus, and works after it', async () => {
    const request = pending<{ token: string }>()
    recorderApi.issueMediaToken.mockReturnValueOnce(request.promise)
    const user = setup()
    await press(user, 'Створити media token')
    const add = screen.getByRole('button', { name: 'Додати підключення' })
    await waitFor(() => expect(add).toHaveAttribute('aria-disabled', 'true'))
    await user.click(add)
    expect(add).toHaveFocus()
    expect(screen.queryByRole('dialog')).toBeNull()

    await act(async () => request.resolve({ token: TOKEN }))
    await user.click(button(await screen.findByRole('dialog'), 'Готово'))
    await closed()
    expect(add).not.toHaveAttribute('aria-disabled')
    expect(await openCreate(user)).toHaveAccessibleName('Додати підключення')
  })

  it('the button of an empty list waits for it too', async () => {
    const request = pending<{ token: string }>()
    recorderApi.issueMediaToken.mockReturnValueOnce(request.promise)
    const user = setup()
    query.data = []
    await press(user, 'Створити media token')
    const add = await screen.findByRole('button', { name: 'Додати підключення' })
    await waitFor(() => expect(add).toHaveAttribute('aria-disabled', 'true'))
    await user.click(add)
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => request.resolve({ token: TOKEN }))
  })

  it.each([false, true])(
    'the page is left before the answer (a replacement: %s): it is told that nobody saw the token',
    async (mediaProvisioned) => {
      query.data = [{ ...connections[0]!, mediaProvisioned }]
      const request = pending<{ token: string }>()
      recorderApi.issueMediaToken.mockReturnValueOnce(request.promise)
      const user = setup()
      await press(user, mediaProvisioned ? 'Замінити media token' : 'Створити media token')
      if (mediaProvisioned)
        await user.click(button(await screen.findByRole('alertdialog'), 'Замінити token'))
      leave()
      await act(async () => request.resolve({ token: TOKEN }))
      expect(vi.mocked(toast.warning).mock.calls).toEqual([
        [
          'Новий media token для «Alpha» не показано: сторінку було закрито. Замініть його в меню підключення',
        ],
      ])
      expect(toast.success).not.toHaveBeenCalled()
      expectOnlyConnectionsRefreshed()
      expectTokenNotKept()
    },
  )

  it('a refused replacement says so and keeps the question', async () => {
    query.data = [{ ...connections[0]!, mediaProvisioned: true }]
    recorderApi.issueMediaToken.mockRejectedValueOnce(refused)
    const user = setup()
    await press(user, 'Замінити media token')
    const question = await screen.findByRole('alertdialog')
    await user.click(button(question, 'Замінити token'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося створити media token'))
    expect(button(question, 'Замінити token')).not.toHaveAttribute('aria-busy')
    // Still open, and the next try is sent.
    expect(question).toHaveAttribute('data-state', 'open')
    recorderApi.issueMediaToken.mockRejectedValueOnce(refused)
    await user.click(button(question, 'Замінити token'))
    await waitFor(() => expect(recorderApi.issueMediaToken).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(button(question, 'Замінити token')).not.toHaveAttribute('aria-busy'))
    await user.click(button(question, 'Скасувати'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('a first one that got lost on its way: there is no old one to speak of', async () => {
    recorderApi.issueMediaToken.mockRejectedValueOnce(noAnswer)
    const user = setup()
    await press(user, 'Створити media token')
    await waitFor(() =>
      expect(vi.mocked(toast.warning).mock.calls).toEqual([
        [
          'Невідомо, чи створено media token. Перевірте підключення у списку: якщо token уже налаштовано, замініть його',
        ],
      ]),
    )
  })

  it('a press outside does not drop a token that is shown once', async () => {
    recorderApi.issueMediaToken.mockResolvedValueOnce({ token: TOKEN })
    const user = setup()
    await press(user, 'Створити media token')
    await screen.findByText(TOKEN)
    // The library starts to listen for a press outside in the next task.
    await act(() => new Promise((done) => setTimeout(done, 5)))
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(token()).toBeInTheDocument()
  })

  it('one that got lost on its way is told: the old one may be dead already', async () => {
    query.data = [{ ...connections[0]!, mediaProvisioned: true }]
    recorderApi.issueMediaToken.mockRejectedValueOnce(noAnswer)
    const user = setup()
    await press(user, 'Замінити media token')
    await user.click(button(await screen.findByRole('alertdialog'), 'Замінити token'))
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Невідомо, чи замінено media token. Попередній міг перестати працювати: замініть його ще раз',
      ),
    )
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(toast.error).not.toHaveBeenCalled()
    expectOnlyConnectionsRefreshed()
  })
})

describe('a write without an answer closes its dialog and reads the list again', () => {
  const cases: Array<[string, (user: User) => Promise<void>, () => void]> = [
    [
      'rename',
      async (user) => {
        await user.click(button(await openFromMenu(user, 0, 'Перейменувати'), 'Зберегти'))
      },
      () => recorderApi.updateConnection.mockRejectedValueOnce(noAnswer),
    ],
    [
      'secret',
      async (user) => {
        const dialog = await openFromMenu(user, 0, 'Налаштувати signing secret')
        await user.type(within(dialog).getByLabelText('Новий signing secret'), SECRET)
        await user.click(button(dialog, 'Зберегти'))
      },
      () => recorderApi.setConnectionSecret.mockRejectedValueOnce(noAnswer),
    ],
    [
      'switch',
      async (user) => {
        await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
        await user.click(await screen.findByRole('menuitem', { name: 'Вимкнути' }))
      },
      () => recorderApi.updateConnection.mockRejectedValueOnce(noAnswer),
    ],
    [
      'reset',
      async (user) => {
        await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
        await user.click(await screen.findByRole('menuitem', { name: 'Скинути прив’язку' }))
        await user.click(button(await screen.findByRole('alertdialog'), 'Скинути прив’язку'))
      },
      () => recorderApi.resetConnectionPairing.mockRejectedValueOnce(noAnswer),
    ],
  ]
  it.each(cases)('%s', async (_name, write, fail) => {
    fail()
    const user = setup()
    await write(user)
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(UNKNOWN))
    await closed()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(toast.error).not.toHaveBeenCalled()
    expectOnlyConnectionsRefreshed()
  })

  it.each(cases.filter(([name]) => name !== 'secret'))(
    '%s: also when the page was left before it was lost',
    async (_name, write) => {
      let lose!: (error: Error) => void
      const request = new Promise((_, reject) => (lose = reject))
      recorderApi.updateConnection.mockReturnValueOnce(request)
      recorderApi.resetConnectionPairing.mockReturnValueOnce(request)
      await write(setup())
      leave()
      expect(client.getQueryState(CONNECTIONS_KEY)?.isInvalidated).toBe(false)
      await act(async () => lose(noAnswer))
      await waitFor(expectOnlyConnectionsRefreshed)
    },
  )

  it('a refused write reads nothing again', async () => {
    recorderApi.updateConnection.mockRejectedValueOnce(refused)
    const user = setup()
    await user.click(button(await openFromMenu(user, 0, 'Перейменувати'), 'Зберегти'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    recorderApi.resetConnectionPairing.mockRejectedValueOnce(refused)
    await user.click(button(screen.getByRole('dialog'), 'Скасувати'))
    await closed()
    await cases[3]![1](user)
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(client.getQueryState(CONNECTIONS_KEY)?.isInvalidated).toBe(false)
  })

  async function create(user: User) {
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
  }

  it('create: the list is looked at before another one is added', async () => {
    recorderApi.createConnection.mockRejectedValueOnce(noAnswer)
    await create(setup())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Невідомо, чи підключення створено. Перевірте список, перш ніж додавати ще раз',
      ),
    )
    await closed()
    expectOnlyConnectionsRefreshed()
  })

  it('create, and only the secret got no answer', async () => {
    recorderApi.createConnection.mockResolvedValueOnce({ id: 'c-3' })
    recorderApi.setConnectionSecret.mockRejectedValueOnce(noAnswer)
    await create(setup())
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Підключення створено. Невідомо, чи збережено signing secret: перевірте його у списку',
      ),
    )
    await closed()
  })
})

describe('offline nothing is sent', () => {
  it.each([
    ['Вимкнути', recorderApi.updateConnection],
    ['Створити media token', recorderApi.issueMediaToken],
  ])('«%s»', async (name, call) => {
    const user = setup()
    setOnline(false)
    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
    await user.click(await screen.findByRole('menuitem', { name }))
    expect(toast.error).toHaveBeenCalledWith(OFFLINE)
    expect(call).not.toHaveBeenCalled()
  })

  it('a dialog keeps what was typed, the secret too', async () => {
    const user = setup()
    setOnline(false)
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(OFFLINE))
    expect(recorderApi.createConnection).not.toHaveBeenCalled()
    expect(within(dialog).getByLabelText('Signing secret')).toHaveValue(SECRET)
    await user.click(button(dialog, 'Скасувати'))
    await closed()

    const secret = await openFromMenu(user, 0, 'Налаштувати signing secret')
    await user.type(within(secret).getByLabelText('Новий signing secret'), SECRET)
    await user.click(button(secret, 'Зберегти'))
    expect(recorderApi.setConnectionSecret).not.toHaveBeenCalled()
    expect(within(secret).getByLabelText('Новий signing secret')).toHaveValue(SECRET)
    await user.click(button(secret, 'Скасувати'))
    await closed()

    const rename = await openFromMenu(user, 0, 'Перейменувати')
    await user.click(button(rename, 'Зберегти'))
    expect(recorderApi.updateConnection).not.toHaveBeenCalled()
    await user.click(button(rename, 'Скасувати'))
    await closed()

    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
    await user.click(await screen.findByRole('menuitem', { name: 'Скинути прив’язку' }))
    await user.click(button(await screen.findByRole('alertdialog'), 'Скинути прив’язку'))
    expect(recorderApi.resetConnectionPairing).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(4)
  })
})

describe('two fast presses send one request', () => {
  const twice = (control: HTMLElement) =>
    act(() => {
      control.click()
      control.click()
    })

  it('reset', async () => {
    recorderApi.resetConnectionPairing.mockResolvedValue({})
    const user = setup()
    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
    await user.click(await screen.findByRole('menuitem', { name: 'Скинути прив’язку' }))
    await twice(button(await screen.findByRole('alertdialog'), 'Скинути прив’язку'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(recorderApi.resetConnectionPairing).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('secret', async () => {
    recorderApi.setConnectionSecret.mockResolvedValue({})
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Налаштувати signing secret')
    await user.type(within(dialog).getByLabelText('Новий signing secret'), SECRET)
    await twice(button(dialog, 'Зберегти'))
    await closed()
    expect(recorderApi.setConnectionSecret).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })

  it('create', async () => {
    recorderApi.createConnection.mockResolvedValue({ id: 'c-3' })
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await twice(button(dialog, 'Створити'))
    await closed()
    expect(recorderApi.createConnection).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledTimes(1)
  })
})

describe('the signing secret goes nowhere but into its request', () => {
  /** As the client builds it: the failed request, its body included, travels with the error. */
  const withBody = (status?: number) =>
    Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      config: { url: '/connections/c-1/secret', data: JSON.stringify({ secret: SECRET }) },
      ...(status ? { response: { status, data: {} } } : {}),
    })

  function spyOnConsole() {
    return (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    )
  }

  // An error hides its fields from JSON, so they are spelled out.
  const spell = (value: unknown) =>
    JSON.stringify(value, (_key, field: unknown) =>
      field instanceof Error ? { ...field, message: field.message, stack: field.stack } : field,
    )

  function expectSecretNowhere(logs: ReturnType<typeof spyOnConsole>) {
    const kept = spell([
      client
        .getQueryCache()
        .getAll()
        .map((entry) => [entry.queryKey, entry.state]),
      client
        .getMutationCache()
        .getAll()
        .map((entry) => entry.state),
      { ...localStorage },
      { ...sessionStorage },
      logs.map((log) => log.mock.calls),
      [toast.success, toast.error, toast.warning].map((tell) => vi.mocked(tell).mock.calls),
    ])
    expect(kept).toContain('something-else')
    expect(kept).not.toContain(SECRET)
  }

  it.each([400, 503, undefined])('a failed save that carries it back (%s)', async (status) => {
    recorderApi.setConnectionSecret.mockRejectedValueOnce(withBody(status))
    const logs = spyOnConsole()
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Налаштувати signing secret')
    await user.type(within(dialog).getByLabelText('Новий signing secret'), SECRET)
    await user.click(button(dialog, 'Зберегти'))
    await waitFor(() =>
      expect(vi.mocked(status === 400 ? toast.error : toast.warning)).toHaveBeenCalledOnce(),
    )
    expectSecretNowhere(logs)
  })

  it.each([400, 503, undefined])('a failed create that carries it back (%s)', async (status) => {
    recorderApi.createConnection.mockResolvedValueOnce({ id: 'c-3' })
    recorderApi.setConnectionSecret.mockRejectedValueOnce(withBody(status))
    const logs = spyOnConsole()
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
    await closed()
    expect(vi.mocked(status === 400 ? toast.error : toast.warning)).toHaveBeenCalledOnce()
    expectSecretNowhere(logs)
  })

  type Shown = { open: boolean; onClose: () => void }
  // The page gives every opening a new form; here the same one is opened again to look into it.
  it.each([
    ['create', 'Signing secret', (shown: Shown) => <CreateDialog {...shown} />],
    [
      'secret',
      'Новий signing secret',
      (shown: Shown) => <SecretDialog {...shown} connection={connections[0]!} />,
    ],
  ])('a dialog that is closed forgets it: %s', async (_name, label, draw) => {
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button onClick={() => setOpen(true)}>again</button>
          {draw({ open, onClose: () => setOpen(false) })}
        </>
      )
    }
    const user = setup(<Host />)
    for (const close of [
      () => user.click(screen.getByRole('button', { name: 'Скасувати' })),
      () => user.keyboard('{Escape}'),
    ]) {
      await user.type(await screen.findByLabelText(label), SECRET)
      await close()
      await closed()
      await user.click(screen.getByRole('button', { name: 'again' }))
      expect(await screen.findByLabelText(label)).toHaveValue('')
    }
  })
})

describe('the keyboard', () => {
  const trigger = () => screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!

  /** Opens the menu of the first card and takes an action, both from the keyboard. */
  async function take(user: User, action: string, role: 'menuitem' | 'button') {
    // The box of the case before has just closed under an Enter.
    await user.keyboard('{Shift}')
    act(() => trigger().focus())
    await user.keyboard('{Enter}')
    const item = await screen.findByRole(role, { name: action })
    act(() => item.focus())
    await user.keyboard('{Enter}')
  }

  const WIDTHS = [
    [1440, 'menuitem'],
    [375, 'button'],
  ] as const
  afterEach(() => installMatchMedia(1440))

  describe.each(WIDTHS)('%i px', (width, role) => {
    beforeEach(() => {
      installMatchMedia(width)
      query.data = [{ ...connections[0]!, mediaProvisioned: true }]
    })

    it.each(['Скинути прив’язку', 'Замінити media token'])(
      'a question takes the focus, on the answer that changes nothing: %s',
      async (action) => {
        const user = setup()
        await take(user, action, role)
        const question = await screen.findByRole('alertdialog')
        await waitFor(() => expect(button(question, 'Скасувати')).toHaveFocus())
        // White on the red fill is below AA (foundation.md «Ink vs fill»).
        for (const answer of within(question).getAllByRole('button'))
          expect(answer).not.toHaveClass('bg-destructive')
        // On a phone an Enter has just closed the sheet of actions; at once it would be its second press.
        await new Promise((later) => setTimeout(later, QUIET_MS))
        await user.keyboard('{Enter}')
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
        await waitFor(() => expect(trigger()).toHaveFocus())
        expect(recorderApi.resetConnectionPairing).not.toHaveBeenCalled()
        expect(recorderApi.issueMediaToken).not.toHaveBeenCalled()
      },
    )

    it.each(['Перейменувати', 'Налаштувати signing secret'])(
      'a dialog gives the focus back to «…»: %s',
      async (action) => {
        const user = setup()
        await take(user, action, role)
        const dialog = await screen.findByRole('dialog', { name: /Перейменувати|signing secret/ })
        await user.click(button(dialog, 'Скасувати'))
        await closed()
        await waitFor(() => expect(trigger()).toHaveFocus())
      },
    )
  })

  it('Enter in a field sends the form; a refused one moves the focus to the first wrong field', async () => {
    recorderApi.createConnection.mockResolvedValueOnce({ id: 'c-3' })
    const user = setup()
    const dialog = await openCreate(user)
    const name = within(dialog).getByLabelText('Назва')
    const secret = within(dialog).getByLabelText('Signing secret')
    await user.click(button(dialog, 'Створити'))
    await waitFor(() => expect(name).toHaveFocus())
    await user.type(name, 'Gamma{Enter}')
    await waitFor(() => expect(secret).toHaveFocus())
    expect(recorderApi.createConnection).not.toHaveBeenCalled()
    await user.type(secret, `${SECRET}{Enter}`)
    await closed()
    expect(recorderApi.createConnection).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Перейменувати', 'Назва', '{Control>}a{/Control}{Backspace}'],
    ['Налаштувати signing secret', 'Новий signing secret', 'x'],
  ])('%s: a refused form moves the focus to its field', async (action, label, typed) => {
    const user = setup()
    const dialog = await openFromMenu(user, 0, action)
    const field = within(dialog).getByLabelText(label)
    await user.clear(field)
    await user.type(field, typed)
    await user.click(button(dialog, 'Зберегти'))
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
    await waitFor(() => expect(field).toHaveFocus())
  })

  it('after the first connection of all the focus is on the title, its button is gone', async () => {
    query.data = []
    recorderApi.createConnection.mockImplementationOnce(async () => {
      query.data = connections
      return { id: 'c-1' }
    })
    const user = setup()
    const dialog = await openCreate(user)
    await user.type(within(dialog).getByLabelText('Назва'), 'Alpha')
    await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
    await user.click(button(dialog, 'Створити'))
    await closed()
    const title = screen.getByRole('heading', { level: 2, name: 'Інтеграції' })
    await waitFor(() => expect(title).toHaveFocus())
    expect(title).toHaveAttribute('tabindex', '-1')
  })
})

describe('what a write says while it runs', () => {
  it.each([
    ['create', 'Створюємо', recorderApi.createConnection],
    ['reset', 'Скидаємо', recorderApi.resetConnectionPairing],
    ['replace', 'Замінюємо', recorderApi.issueMediaToken],
    ['rename', 'Зберігаємо', recorderApi.updateConnection],
  ])('%s: %s', async (what, said, write) => {
    query.data = [{ ...connections[0]!, mediaProvisioned: true }]
    write.mockReturnValueOnce(new Promise(() => {}))
    const user = setup()
    let dialog: HTMLElement
    if (what === 'create') {
      dialog = await openCreate(user)
      await user.type(within(dialog).getByLabelText('Назва'), 'Gamma')
      await user.type(within(dialog).getByLabelText('Signing secret'), SECRET)
      await user.click(button(dialog, 'Створити'))
    } else if (what === 'rename') {
      dialog = await openFromMenu(user, 0, 'Перейменувати')
      await user.type(within(dialog).getByLabelText('Назва'), ' 2')
      await user.click(button(dialog, 'Зберегти'))
    } else {
      const reset = what === 'reset'
      await user.click(screen.getByRole('button', { name: 'Дії з підключенням' }))
      await user.click(
        await screen.findByRole('menuitem', {
          name: reset ? 'Скинути прив’язку' : 'Замінити media token',
        }),
      )
      dialog = await screen.findByRole('alertdialog')
      await user.click(button(dialog, reset ? 'Скинути прив’язку' : 'Замінити token'))
    }
    await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent(said))
  })

  it.each([
    ['Вимкнути', recorderApi.updateConnection],
    ['Створити media token', recorderApi.issueMediaToken],
  ])('a write without a dialog shows on its own card: %s', async (action, write) => {
    write.mockReturnValueOnce(new Promise(() => {}))
    const user = setup()
    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[1]!)
    await user.click(await screen.findByRole('menuitem', { name: action }))
    const [first, second] = screen.getAllByRole('button', { name: 'Дії з підключенням' })
    await waitFor(() => expect(second).toHaveAttribute('aria-busy', 'true'))
    expect(first).not.toHaveAttribute('aria-busy')
  })
})

it('a password manager is asked to leave the signing secret alone', async () => {
  const user = setup()
  const inputs = [within(await openCreate(user)).getByLabelText('Signing secret')]
  await user.keyboard('{Escape}')
  await closed()
  inputs.push(
    within(await openFromMenu(user, 0, 'Налаштувати signing secret')).getByLabelText(
      'Новий signing secret',
    ),
  )
  for (const input of inputs) {
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveAttribute('autocomplete', 'off')
    expect(input).toHaveAttribute('data-1p-ignore')
    expect(input).toHaveAttribute('data-lpignore', 'true')
    expect(input).toHaveAttribute('data-bwignore')
  }
})

describe('a press at the wrong moment', () => {
  const provisioned = () => (query.data = [{ ...connections[0]!, mediaProvisioned: true }])
  // The library starts to listen for a press outside in the next task.
  const listening = () => act(() => new Promise((done) => setTimeout(done, 5)))
  const outside = () => {
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
  }

  it.each([
    ['Перейменувати', 'Назва', 'Gamma'],
    ['Налаштувати signing secret', 'Новий signing secret', SECRET],
  ])('beside the form it keeps what was typed: %s', async (action, label, typed) => {
    const user = setup()
    const dialog = await openFromMenu(user, 0, action)
    await user.clear(within(dialog).getByLabelText(label))
    await user.type(within(dialog).getByLabelText(label), typed)
    await listening()
    outside()
    expect(dialog).toHaveAttribute('data-state', 'open')
    expect(within(dialog).getByLabelText(label)).toHaveValue(typed)
  })

  describe('just after the question or the form appeared', () => {
    beforeEach(() => void (quiet.on = true))
    afterEach(() => void (quiet.on = false))

    it.each([
      ['Замінити media token', 'alertdialog', 'Замінити token'],
      ['Скинути прив’язку', 'alertdialog', 'Скинути прив’язку'],
      ['Перейменувати', 'dialog', 'Зберегти'],
    ])('it answers nothing: %s', async (action, role, answer) => {
      provisioned()
      const user = setup()
      await user.click(screen.getByRole('button', { name: 'Дії з підключенням' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: action }))
      const box = await screen.findByRole(role)
      for (const name of [answer, 'Скасувати']) await user.click(button(box, name))
      expect(box).toHaveAttribute('data-state', 'open')
      expect(recorderApi.issueMediaToken).not.toHaveBeenCalled()
      expect(recorderApi.resetConnectionPairing).not.toHaveBeenCalled()
      expect(recorderApi.updateConnection).not.toHaveBeenCalled()
    })

    it('it does not drop a new token', async () => {
      recorderApi.issueMediaToken.mockResolvedValueOnce({ token: 'test-media-token' })
      const user = setup()
      await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Створити media token' }))
      await screen.findByText('test-media-token')
      await user.click(button(screen.getByRole('dialog'), 'Готово'))
      expect(screen.getByText('test-media-token')).toBeInTheDocument()
    })
  })
})

describe('the menu of a connection', () => {
  it('has a line above the reset only', async () => {
    const user = setup()
    await user.click(screen.getAllByRole('button', { name: 'Дії з підключенням' })[0]!)
    const line = within(await screen.findByRole('menu')).getByRole('separator')
    const items = screen.getAllByRole('menuitem')
    const below = items.filter(
      (item) => line.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(below.map((item) => item.textContent)).toEqual(['Скинути прив’язку'])
  })
})
