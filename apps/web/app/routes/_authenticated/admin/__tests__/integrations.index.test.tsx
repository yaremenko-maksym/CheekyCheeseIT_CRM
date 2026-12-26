/**
 * routes/_authenticated/admin/integrations.index.tsx — the create, rename and secret dialogs of the
 * meeting recorder (CR-865-M-8). Written against the `useState` version and kept unchanged over
 * the move to TanStack Form.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { recorderApi, connections } = vi.hoisted(() => {
  const connection = (id: string, name: string) => ({
    id,
    name,
    enabled: true,
    secretSet: false,
    mediaProvisioned: false,
    mediaTokenUpdatedAt: null,
    expectedSource: null,
    signingSecretUpdatedAt: null,
    lastVerifiedAt: null,
    lastEventAt: null,
    webhookPath: `/webhook/${id}`,
  })
  return {
    recorderApi: {
      createConnection: vi.fn(),
      updateConnection: vi.fn(),
      setConnectionSecret: vi.fn(),
      resetConnectionPairing: vi.fn(),
    },
    connections: [connection('c-1', 'Alpha'), connection('c-2', 'Beta')],
  }
})

vi.mock('@/lib/meeting-recorder-api', () => ({
  MEETING_RECORDER_CONNECTIONS_QUERY_KEY: ['meeting-recorder', 'connections'],
  meetingRecorderApi: recorderApi,
  useMeetingRecorderConnections: () => ({ data: connections, isLoading: false, isError: false }),
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { Route } from '../integrations.index'

const Page = Route.options.component!

// The smallest accepted shape: the prefix and 24 bytes of Base64.
const SECRET = `whsec_${btoa('x'.repeat(24))}`
const NAME_REQUIRED = 'Введіть назву підключення'
const SECRET_INVALID = 'Signing secret має починатися з whsec_ і містити 24–64 байти Base64'

const CONNECTIONS_KEY = ['meeting-recorder', 'connections']
const OTHER_KEY = ['something-else']
let client: QueryClient

function setup() {
  client = new QueryClient()
  client.setQueryData(CONNECTIONS_KEY, [])
  client.setQueryData(OTHER_KEY, [])
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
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

beforeEach(async () => {
  vi.resetAllMocks()
  await loadCatalog('uk')
})

describe('create dialog', () => {
  it('shows both errors on submit and clears each one when its field changes', async () => {
    const user = setup()
    const dialog = await openCreate(user)
    const name = within(dialog).getByLabelText('Назва')
    const secret = within(dialog).getByLabelText('Signing secret')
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

    await waitFor(() => expect(button(dialog, 'Створення…')).toBeDisabled())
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
    recorderApi.createConnection.mockRejectedValueOnce(new Error('x'))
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
    recorderApi.setConnectionSecret.mockRejectedValueOnce(new Error('x'))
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

describe('rename dialog', () => {
  it('starts from the current name, refuses a blank one and saves the trimmed text', async () => {
    recorderApi.updateConnection.mockResolvedValueOnce({})
    const user = setup()
    const dialog = await openFromMenu(user, 0, 'Перейменувати')
    const name = within(dialog).getByLabelText('Назва')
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
    await waitFor(() => expect(button(dialog, 'Збереження…')).toBeDisabled())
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
    recorderApi.updateConnection.mockRejectedValueOnce(new Error('x'))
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
    await waitFor(() => expect(button(dialog, 'Збереження…')).toBeDisabled())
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
    recorderApi.setConnectionSecret.mockRejectedValueOnce(new Error('x'))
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
    await waitFor(() => expect(button(dialog, 'Скидання…')).toBeDisabled())

    await act(async () => request.resolve({}))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(recorderApi.resetConnectionPairing.mock.calls).toEqual([['c-1']])
    expect(toast.success).toHaveBeenCalledWith(
      'Прив’язку скинуто. Налаштуйте новий signing secret.',
    )
    expectOnlyConnectionsRefreshed()
  })

  it('a failed reset says so and keeps the dialog', async () => {
    recorderApi.resetConnectionPairing.mockRejectedValueOnce(new Error('x'))
    const user = setup()
    const dialog = await openReset(user)
    await user.click(button(dialog, 'Скинути прив’язку'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Не вдалося скинути прив’язку'))
    expect(button(dialog, 'Скинути прив’язку')).toBeEnabled()
  })
})

describe('signing secret state', () => {
  afterEach(() => {
    connections[0]!.secretSet = false
  })

  it('names the missing and the stored secret on the card, in the menu and in the dialog', async () => {
    connections[0]!.secretSet = true
    const user = setup()
    // Alpha has a secret, Beta has none: each text is on the page exactly once.
    expect(screen.getByText('Signing secret налаштовано')).toBeInTheDocument()
    expect(screen.getByText('Signing secret не налаштовано')).toBeInTheDocument()
    expect(screen.getByText('Потрібен signing secret')).toBeInTheDocument()
    expect(screen.getByText('Очікує перевірки')).toBeInTheDocument()

    const dialog = await openFromMenu(user, 0, 'Замінити signing secret')
    expect(
      within(dialog).getByRole('heading', { name: 'Замінити signing secret' }),
    ).toBeInTheDocument()
  })

  it('gives each card the badge of its own connection', () => {
    connections[0]!.secretSet = true
    setup()
    const card = (name: string) =>
      // eslint-disable-next-line testing-library/no-node-access -- the card has no role or test id
      within(screen.getByRole('heading', { name }).closest<HTMLElement>('.bg-card')!)

    // Alpha: enabled, has a secret, never verified. Beta: enabled, no secret.
    expect(card('Alpha').getByText('Очікує перевірки')).toBeInTheDocument()
    expect(card('Alpha').queryByText('Потрібен signing secret')).not.toBeInTheDocument()
    expect(card('Beta').getByText('Потрібен signing secret')).toBeInTheDocument()
    expect(card('Beta').queryByText('Очікує перевірки')).not.toBeInTheDocument()
  })
})
