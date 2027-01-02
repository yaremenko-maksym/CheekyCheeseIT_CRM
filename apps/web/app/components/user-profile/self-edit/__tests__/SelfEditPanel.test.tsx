/**
 * Own profile, one section at a time: nothing goes before «Зберегти», only what changed goes, the
 * snackbar names it and brings the previous value back; the requisites ask «Було / Стане» first.
 * React Query is real; only the HTTP client and the router are replaced.
 */
import { feedback } from '@/test/feedback'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateProfileSchema, type UserProfileDto } from '@crm/shared'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { SAVED_VIEW_ERROR, SAVED_VIEW_TEXT } from '@/test/saved-view-error'
import { clearSnackbars } from '@/lib/undo-toast'
import { SelfEditPanel } from '../SelfEditPanel'
import type { SelfEditGroup } from '../self-request'

const { http, blocker, toastError, sameUser } = vi.hoisted(() => ({
  sameUser: vi.fn(),
  http: { get: vi.fn(), patch: vi.fn() },
  blocker: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/context/auth', () => ({ isStillSignedInAs: sameUser }))
const pace = vi.hoisted(() => ({ ms: -Infinity }))
vi.mock('@/lib/double-press', () => ({
  get DOUBLE_PRESS_MS() {
    return pace.ms
  },
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: blocker,
}))

const WALLET = `0x${'a'.repeat(40)}`
const NEW_WALLET = `0x${'b'.repeat(40)}`
const IBAN = `UA${'1'.repeat(27)}`
const OLEH = {
  id: 'u1',
  email: 'oleh@example.com',
  displayName: 'Олег Ткач',
  role: 'JUNIOR',
  telegram: '@oleh_t',
  phone: '+380671234567',
  techStack: ['React'],
  technicalRoles: [],
  paymentMethod: 'USDT_ERC20',
  walletUsdtErc20: WALLET,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
} as unknown as UserProfileDto

const refused = (message: string) =>
  Object.assign(new Error('refused'), {
    isAxiosError: true,
    response: { status: 400, data: { message } },
  })
const noAnswer = () => Object.assign(new Error('Network Error'), { isAxiosError: true })
const serverFault = () =>
  Object.assign(new Error('500'), { isAxiosError: true, response: { status: 500, data: {} } })

const onClose = vi.fn()
let client: QueryClient
/** A new person each time: a request that never ends holds only his own form. */
let seq = 0

function open(group: SelfEditGroup, over: Partial<UserProfileDto> = {}) {
  const user = { ...OLEH, id: `u${++seq}`, ...over }
  // Like the server: what was saved is read back.
  http.get.mockReset().mockImplementation(async (url: string) => ({
    data: url === '/users/me' ? { user: cachedUser() } : null,
  }))
  client = new QueryClient()
  client.setQueryData(['user-profile', 'me'], { user, viewPermissions: 'kept' })
  return render(<SelfEditPanel user={user} group={group} onClose={onClose} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
}

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const save = () => userEvent.click(screen.getByTestId('section-edit-save'))
const undo = () => {
  const run = feedback()[0]?.action?.run
  return act(async () => run?.())
}
const said = () => feedback().map((entry) => entry.message.message ?? entry.message.id)
const cachedUser = () =>
  client.getQueryData<{ user: UserProfileDto }>(['user-profile', 'me'])?.user as UserProfileDto

beforeEach(async () => {
  http.patch.mockReset().mockResolvedValue({ data: {} })
  blocker.mockReset().mockReturnValue({ status: 'idle' })
  toastError.mockReset()
  sameUser.mockReset().mockResolvedValue(true)
  onClose.mockReset()
  sessionStorage.clear()
  await loadCatalog('uk')
})
afterEach(() => {
  act(() => clearSnackbars())
  vi.useRealTimers()
  vi.restoreAllMocks()
  pace.ms = -Infinity
})

describe('contacts', () => {
  it('is named by its section', () => {
    open('contacts')
    expect(screen.getByText('Контакти', { selector: '[aria-hidden]' })).toBeInTheDocument()
  })

  it('sends only the changed phone, says so and closes', async () => {
    open('contacts')
    type('Телефон', '+380501112233')
    expect(http.patch).not.toHaveBeenCalled()
    await save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me', { phone: '+380501112233' })
    // Only the payout details are read again before they go.
    expect(http.get).not.toHaveBeenCalled()
    expect(said()).toEqual(['Телефон збережено'])
    expect(cachedUser().phone).toBe('+380501112233')
    expect(client.getQueryData(['user-profile', 'me'])).toHaveProperty('viewPermissions', 'kept')
    expect(client.getQueryState(['user-profile', 'me'])?.isInvalidated).toBe(true)
  })

  it('«Скасувати» writes the previous value back once and says so', async () => {
    open('contacts')
    type('Телефон', '+380501112233')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    await undo()
    expect(http.patch).toHaveBeenCalledTimes(2)
    expect(http.patch).toHaveBeenLastCalledWith('/users/me', { phone: '+380671234567' })
    expect(said()).toContain('Попереднє значення повернуто')
    expect(cachedUser().phone).toBe('+380671234567')
  })

  it('a value that was saved anew since: the undo sends nothing and says so', async () => {
    open('contacts')
    type('Телефон', '+380501112233')
    // This one still stands: one that moved is enough.
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    http.get.mockResolvedValue({ data: { user: { ...cachedUser(), phone: '+380670000000' } } })
    await undo()
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      'Нічого не змінено: відтоді тут уже зберегли інше значення',
    )
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('neither a save nor its undo reaches another account signed in by now', async () => {
    sameUser.mockResolvedValueOnce(false)
    open('contacts')
    type('Телефон', '+380501112233')
    await save()
    expect(await screen.findByTestId('section-edit-error')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()

    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    sameUser.mockResolvedValueOnce(false)
    await undo()
    expect(sameUser).toHaveBeenCalledTimes(3)
    expect(http.patch).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  const STAYS = 'Не вдалося скасувати, зміни залишилися'
  it.each([
    ['refused', refused('Ні'), { description: 'refused' }],
    ['ended by a fault of the server', serverFault(), expect.anything()],
  ])(
    'an undo that is %s: the change stays, and the undo can be tried again',
    async (_, error, why) => {
      open('contacts')
      type('Telegram', 'oleh_new')
      await save()
      await waitFor(() => expect(feedback()).toHaveLength(1))
      http.get.mockResolvedValue({ data: { user: cachedUser() } })
      http.patch.mockRejectedValueOnce(error)
      await undo()
      await waitFor(() => expect(toastError).toHaveBeenCalledExactlyOnceWith(STAYS, why))
      expect(cachedUser().telegram).toBe('@oleh_new')
      // The undo that is offered again is on the screen.
      await act(async () => {})
      await undo()
      await waitFor(() => expect(said()).toContain('Попереднє значення повернуто'))
      expect(http.patch).toHaveBeenCalledTimes(3)
      expect(toastError).toHaveBeenCalledTimes(1)
    },
  )

  const UNKNOWN = [
    'Невідомо, чи зміни скасовано',
    { description: 'Запит ще може виконуватися. Зачекайте хвилину і спробуйте ще раз.' },
  ]

  it('an undo that was lost on the way and did its work is not called a failure', async () => {
    open('contacts')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    const now = cachedUser()
    http.get.mockResolvedValueOnce({ data: { user: now } })
    http.get.mockResolvedValue({ data: { user: { ...now, telegram: null } } })
    http.patch.mockRejectedValueOnce(noAnswer())
    await undo()
    await waitFor(() => expect(toastError).toHaveBeenCalledExactlyOnceWith(...UNKNOWN))
  })

  it('an undo without an answer, and the value cannot be read either: not known', async () => {
    open('contacts')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    http.get.mockResolvedValueOnce({ data: { user: cachedUser() } })
    http.get.mockRejectedValue(noAnswer())
    http.patch.mockRejectedValueOnce(noAnswer())
    await undo()
    await waitFor(() => expect(toastError).toHaveBeenCalledExactlyOnceWith(...UNKNOWN))
  })

  it('an undo that is done but cannot be shown says so, not that the change stays', async () => {
    open('contacts')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    http.patch.mockRejectedValueOnce(SAVED_VIEW_ERROR)
    await undo()
    await waitFor(() => expect(toastError).toHaveBeenCalledExactlyOnceWith(SAVED_VIEW_TEXT))
  })

  it('an undo pressed without a connection: nothing was sent, so the change stays', async () => {
    open('contacts')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    http.get.mockRejectedValue(noAnswer())
    await undo()
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledExactlyOnceWith(STAYS, expect.anything()),
    )
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('an undo that fails after another account signed in says nothing to them', async () => {
    open('contacts')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    let fail!: (error: unknown) => void
    http.patch.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    await undo()
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
    act(() => clearSnackbars())
    await act(async () => fail(refused('Ні')))
    expect(toastError).not.toHaveBeenCalled()
  })

  it('another account signs in while a lost undo is looked up: no message and no undo for them', async () => {
    open('contacts')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    const now = { data: { user: cachedUser() } }
    let answer!: (value: typeof now) => void
    http.get.mockClear()
    http.get.mockResolvedValueOnce(now)
    http.get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    http.patch.mockRejectedValueOnce(noAnswer())
    await undo()
    await waitFor(() => expect(http.get).toHaveBeenCalledTimes(2))
    act(() => clearSnackbars())
    await act(async () => answer(now))
    expect(toastError).not.toHaveBeenCalled()
    expect(feedback()).toHaveLength(0)
  })

  it.each([
    ['Ім’я та прізвище', 'Олег Новий', { displayName: 'Олег Новий' }, 'Ім’я збережено'],
    ['Telegram', 'oleh_new', { telegram: '@oleh_new' }, 'Telegram збережено'],
    ['Telegram', ' ', { telegram: null }, 'Telegram збережено'],
    ['Телефон', '+380', { phone: null }, 'Телефон збережено'],
  ])('%s «%s» goes alone', async (label, value, body, message) => {
    open('contacts')
    type(new RegExp(`^${label}`), value)
    await save()
    await waitFor(() => expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me', body))
    await waitFor(() => expect(said()).toEqual([message]))
  })

  it('two fields go together under the name of the section', async () => {
    open('contacts')
    type('Телефон', '+380501112233')
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(said()).toEqual(['Контакти збережено']))
    expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me', {
      telegram: '@oleh_new',
      phone: '+380501112233',
    })
  })

  it('a previous value the API would refuse gets no undo', async () => {
    open('contacts', { telegram: 'a b' })
    type('Telegram', 'oleh_new')
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    expect(feedback()[0]?.action).toBeUndefined()
    expect(feedback()[0]?.kind).toBe('snackbar')
  })

  it('nothing changed: closes and sends nothing', async () => {
    open('contacts', { phone: null, telegram: null })
    await save()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(http.patch).not.toHaveBeenCalled()
    expect(feedback()).toHaveLength(0)
  })

  it.each([
    ['Телефон', '+38050'],
    ['Ім’я та прізвище', 'О'],
    ['Telegram', 'a b'],
  ])('a wrong %s stays in the form with its reason', async (label, value) => {
    open('contacts')
    type(new RegExp(`^${label}`), value)
    await save()
    expect(http.patch).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    const field = screen.getByLabelText(new RegExp(`^${label}`))
    expect(field).toBeInvalid()
    expect(field).toHaveFocus()
  })

  it('the browser may offer his own name', () => {
    open('contacts')
    expect(screen.getByLabelText(/^Ім’я та прізвище/)).toHaveAttribute('autocomplete', 'name')
  })

  it('a wrong value says so only from the first press on', async () => {
    open('contacts')
    type(/^Ім’я та прізвище/, 'О')
    expect(screen.getByLabelText(/^Ім’я та прізвище/)).toBeValid()
  })

  it('spaces around the name are no change', async () => {
    open('contacts')
    type(/^Ім’я та прізвище/, ' Олег Ткач ')
    await save()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('an old phone that breaks a rule does not hold another field', async () => {
    open('contacts', { phone: '+38067' })
    type(/^Telegram/, '@oleh_new')
    await save()
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me', { telegram: '@oleh_new' }),
    )
  })

  it('a save marks the own profile and the header menu stale, and nothing else', async () => {
    open('contacts')
    client.setQueryData(['auth', 'me'], {})
    client.setQueryData(['projects'], [])
    type('Телефон', '+380501112233')
    await save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    const stale = (key: string[]) => client.getQueryState(key)?.isInvalidated
    expect([stale(['user-profile', 'me']), stale(['auth', 'me']), stale(['projects'])]).toEqual([
      true,
      true,
      false,
    ])
  })

  it('a save works when the profile has left the cache', async () => {
    open('contacts')
    client.removeQueries({ queryKey: ['user-profile', 'me'] })
    type('Телефон', '+380501112233')
    await save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('a refusal without a reason still says what failed', async () => {
    const silent = { response: { status: 400, data: {} } }
    http.patch.mockRejectedValue(silent)
    const view = open('contacts')
    type('Телефон', '+380501112233')
    await save()
    expect(await screen.findByTestId('section-edit-error')).toHaveTextContent(
      'Дані залишилися у формі, спробуйте ще раз.',
    )
    // The cross and the footer button, which said «Скасувати» before.
    expect(screen.getAllByRole('button', { name: 'Закрити' })).toHaveLength(2)
    let fail: (error: unknown) => void = () => {}
    http.patch.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    await save()
    view.unmount()
    await act(async () => fail(silent))
    expect(toastError).toHaveBeenCalledExactlyOnceWith('Не вдалося зберегти зміни')
  })

  it('a form opened again waits for the request of the closed one', async () => {
    http.patch.mockRejectedValueOnce(noAnswer())
    const view = open('contacts', { id: 'again' })
    type('Телефон', '+380501112233')
    await save()
    await screen.findByTestId('section-edit-unknown')
    view.unmount()
    open('contacts', { id: 'again' })
    type('Телефон', '+380501112233')
    expect(screen.queryByTestId('section-edit-unknown')).not.toBeInTheDocument()
    await save()
    expect(screen.getByTestId('section-edit-unknown')).toBeInTheDocument()
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('an answer after the form was closed closes nothing more', async () => {
    let answer: (value: unknown) => void = () => {}
    http.patch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const view = open('contacts')
    type('Телефон', '+380501112233')
    await save()
    await userEvent.click(screen.getAllByRole('button', { name: 'Закрити' })[0]!)
    expect(screen.getByText('Закрити форму?')).toBeInTheDocument()
    expect(screen.getByText(/Запит ще виконується/)).toBeInTheDocument()
    view.unmount()
    await act(async () => answer({ data: {} }))
    expect(said()).toEqual(['Телефон збережено'])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('stands over the page on a wide screen too', () => {
    const { happyDOM } = window as unknown as {
      happyDOM: { setViewport(v: { width: number }): void }
    }
    happyDOM.setViewport({ width: 1920 })
    const view = open('contacts')
    expect(view.container).toHaveAttribute('aria-hidden', 'true')
    happyDOM.setViewport({ width: 1280 })
  })

  it('an old value that breaks a rule does not hold another field', async () => {
    open('contacts', { displayName: 'О' })
    type('Телефон', '+380501112233')
    await save()
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
  })

  it('a refusal stays in the form with the typed value', async () => {
    http.patch.mockRejectedValueOnce(refused('Ні'))
    open('contacts')
    type('Телефон', '+380501112233')
    await save()
    expect(await screen.findByTestId('section-edit-error')).toHaveTextContent('Не вдалося зберегти')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Телефон')).toHaveValue('+380 50 111 2233')
    await save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('no answer: it may still be saved, and a second request does not race the first', async () => {
    http.patch.mockRejectedValueOnce(noAnswer())
    open('contacts')
    type('Телефон', '+380501112233')
    await save()
    expect(await screen.findByTestId('section-edit-unknown')).toHaveTextContent(
      'Невідомо, чи зміни збережено',
    )
    await save()
    expect(http.patch).toHaveBeenCalledTimes(1)
    const later = Date.now() + 76_000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await save()
    expect(http.patch).toHaveBeenCalledTimes(2)
    vi.mocked(Date.now).mockRestore()
  })

  it('a second press while it saves sends nothing', async () => {
    http.patch.mockReturnValueOnce(new Promise(() => {}))
    open('contacts')
    type('Телефон', '+380501112233')
    await save()
    expect(screen.getByTestId('section-edit-save')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Зберігаємо')
    await save()
    expect(http.patch).toHaveBeenCalledTimes(1)
  })

  it('a refusal after the form was closed is still told', async () => {
    let fail: (error: unknown) => void = () => {}
    http.patch.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    const view = open('contacts')
    type('Телефон', '+380501112233')
    await save()
    view.unmount()
    await act(async () => fail(refused('Ні')))
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  it('a new account does not get the message of the old one', async () => {
    let answer: (value: unknown) => void = () => {}
    http.patch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    open('contacts')
    type('Телефон', '+380501112233')
    await save()
    act(() => clearSnackbars())
    const other = { user: { id: 'other', phone: null } }
    client.setQueryData(['user-profile', 'me'], other)
    await act(async () => answer({ data: {} }))
    expect(feedback()).toHaveLength(0)
    expect(client.getQueryData(['user-profile', 'me'])).toEqual(other)
    expect(client.getQueryState(['user-profile', 'me'])?.isInvalidated).toBe(false)
  })
})

describe('leaving', () => {
  it('an untouched form closes at once', async () => {
    open('contacts')
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(blocker).toHaveBeenLastCalledWith(expect.objectContaining({ disabled: true }))
  })

  it('typed input asks first', async () => {
    open('contacts')
    type('Телефон', '+380501112233')
    expect(blocker).toHaveBeenLastCalledWith(expect.objectContaining({ disabled: false }))
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Залишитися' }))
    expect(onClose).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText('Вийти без збереження?')).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    await userEvent.click(screen.getByRole('button', { name: 'Вийти' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a link pressed with typed input waits for the answer', async () => {
    const proceed = vi.fn()
    const reset = vi.fn()
    open('contacts')
    blocker.mockReturnValue({ status: 'blocked', proceed, reset })
    type('Телефон', '+380501112233')
    proceed.mockClear()
    await userEvent.click(screen.getByRole('button', { name: 'Залишитися' }))
    expect(reset).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Вийти' }))
    expect(proceed).toHaveBeenCalled()
  })
})

const addRole = async (role: string) => {
  await userEvent.click(screen.getByTestId('roles-section-add-trigger'))
  await userEvent.click(await screen.findByTestId(`roles-section-option-${role}`))
}

describe('work', () => {
  it('roles that lie in an older order are stored in the order of the catalog: the undo still knows them', async () => {
    open('work', {
      role: 'SENIOR',
      technicalRoles: ['QA_ENGINEER', 'FRONTEND_ENGINEER', 'BACKEND_ENGINEER'],
    })
    await userEvent.click(screen.getByTestId('roles-section-remove-FRONTEND_ENGINEER'))
    await save()
    await waitFor(() => expect(feedback()).toHaveLength(1))
    const [, sent] = http.patch.mock.calls[0]!
    const stored = updateProfileSchema.parse(sent)
    expect(stored).not.toEqual(sent)
    http.get.mockResolvedValue({ data: { user: { ...cachedUser(), ...stored } } })
    await undo()
    expect(toastError).not.toHaveBeenCalled()
    expect(http.patch).toHaveBeenLastCalledWith('/users/me', {
      technicalRoles: ['BACKEND_ENGINEER', 'FRONTEND_ENGINEER', 'QA_ENGINEER'],
    })
  })

  it('a SENIOR changes the roles; an empty choice is not saved', async () => {
    open('work', { role: 'SENIOR', technicalRoles: ['FRONTEND_ENGINEER'] })
    expect(screen.queryByText('Технології')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('roles-section-remove-FRONTEND_ENGINEER'))
    await save()
    expect(http.patch).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await addRole('BACKEND_ENGINEER')
    await save()
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me', {
        technicalRoles: ['BACKEND_ENGINEER'],
      }),
    )
    await waitFor(() => expect(said()).toEqual(['Технічні ролі збережено']))
    expect(feedback()[0]?.kind).toBe('undo')
  })

  it.each(['SENIOR', 'JUNIOR'] as const)(
    'an untouched form of a %s sends nothing',
    async (role) => {
      open('work', { role, technicalRoles: ['FRONTEND_ENGINEER'] })
      expect(screen.getByRole('dialog')).toHaveTextContent('Робота')
      await save()
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(http.patch).not.toHaveBeenCalled()
    },
  )

  it('a SENIOR without roles has nothing to bring back', async () => {
    open('work', { role: 'SENIOR', technicalRoles: [] })
    await addRole('BACKEND_ENGINEER')
    await save()
    await waitFor(() => expect(feedback()[0]?.kind).toBe('snackbar'))
  })

  it('another role changes the technologies', async () => {
    open('work')
    const input = screen.getByPlaceholderText('Почніть вводити: React, Node.js')
    await userEvent.type(input, 'Elm{Enter}')
    await save()
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me', {
        techStack: ['React', 'Elm'],
      }),
    )
    await waitFor(() => expect(said()).toEqual(['Технології збережено']))
  })
})

describe('requisites', () => {
  it('a new wallet asks «Було / Стане» and is sent once', async () => {
    open('requisites')
    type(/^Гаманець USDT/, NEW_WALLET)
    await save()
    expect(http.patch).not.toHaveBeenCalled()
    const row = screen.getByTestId('money-change-walletUsdtErc20')
    expect(within(row).getByText(WALLET)).toBeInTheDocument()
    expect(within(row).getByText(NEW_WALLET)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Повернутися до форми' }))
    expect(http.patch).not.toHaveBeenCalled()
    await save()
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти зміну' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me/requisites', {
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: NEW_WALLET,
      walletUsdtLabel: null,
    })
    expect(said()).toEqual(['Реквізити збережено'])
    // Money has no undo: the way back is the same confirm.
    expect(feedback()[0]?.action).toBeUndefined()
    expect(cachedUser().walletUsdtErc20).toBe(NEW_WALLET)
  })

  it.each([
    ['another person is signed in by now', () => Promise.resolve(false)],
    ['nobody can say who is signed in', () => Promise.reject(new Error('offline'))],
  ])('%s: nothing is sent, and it can be tried again', async (_, answer) => {
    sameUser.mockImplementationOnce(answer)
    open('requisites')
    type(/^Гаманець USDT/, NEW_WALLET)
    await save()
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти зміну' }))
    expect(await screen.findByTestId('section-edit-error')).toBeInTheDocument()
    expect(sameUser).toHaveBeenCalledWith(client, `u${seq}`)
    expect(http.patch).not.toHaveBeenCalled()
    await save()
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти зміну' }))
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
  })

  const OTHER_WALLET = `0x${'c'.repeat(40)}`
  const confirm = () => userEvent.click(screen.getByRole('button', { name: 'Зберегти зміну' }))
  type Answers = { done: (value: unknown) => void; fail: (error: unknown) => void }

  it('the own details are read again after the question, and the kept address is in it', async () => {
    open('requisites')
    type(/^Мітка гаманця/, 'основний')
    await save()
    expect(screen.getByTestId('money-change-walletUsdtErc20')).toHaveTextContent(
      `Не змінюється${WALLET}`,
    )
    expect(http.get).not.toHaveBeenCalled()
    await confirm()
    await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
    expect(http.get).toHaveBeenCalledExactlyOnceWith('/users/me')
  })

  it.each([
    ['another address', { walletUsdtErc20: OTHER_WALLET }],
    ['another label', { walletUsdtLabel: 'новий' }],
  ])('%s stored meanwhile: nothing goes until the person decides again', async (_, moved) => {
    open('requisites')
    const now = { ...cachedUser(), ...moved }
    http.get.mockResolvedValue({ data: { user: now } })
    client.setQueryData(['projects'], [])
    type(/^Гаманець USDT/, NEW_WALLET)
    await save()
    await confirm()
    expect(await screen.findByTestId('payout-moved')).toHaveTextContent('Нічого не надіслано')
    // The page behind the form shows the old details: it alone is asked again.
    expect(client.getQueryState(['user-profile', 'me'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['projects'])?.isInvalidated).toBe(false)
    expect(http.patch).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-wallet')).toHaveValue(now.walletUsdtErc20)
    expect(screen.getByTestId('field-note-walletUsdtErc20')).toHaveTextContent(
      `Ваше: ${NEW_WALLET}`,
    )
    type(/^Гаманець USDT/, NEW_WALLET)
    await save()
    await confirm()
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me/requisites', {
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: NEW_WALLET,
        walletUsdtLabel: now.walletUsdtLabel,
      }),
    )
  })

  it('the wallet was removed meanwhile: no fault is shown before the next press, and leaving asks', async () => {
    open('requisites')
    http.get.mockResolvedValue({ data: { user: { ...cachedUser(), walletUsdtErc20: null } } })
    type(/^Гаманець USDT/, NEW_WALLET)
    await save()
    await confirm()
    await screen.findByTestId('payout-moved')
    expect(screen.getByTestId('user-dialog-wallet')).toBeValid()
    // What was typed stands in a note only: closing the form would lose it.
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
    expect(screen.getByText('Вийти без збереження?')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Залишитися' }))
    type(/^Гаманець USDT/, '0x1')
    expect(screen.getByTestId('user-dialog-wallet')).toBeValid()
    await save()
    expect(screen.getByTestId('user-dialog-wallet')).toBeInvalid()
  })

  it('a bank account instead of the wallet, stored meanwhile: nothing goes', async () => {
    open('requisites')
    http.get.mockResolvedValue({
      data: { user: { ...cachedUser(), paymentMethod: 'BANK_UAH_FOP', bankUahIban: IBAN } },
    })
    type(/^Мітка гаманця/, 'основний')
    await save()
    await confirm()
    expect(await screen.findByTestId('payout-moved')).toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-bank-iban')).toHaveValue(IBAN)
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('a read that fails sends nothing, and «Повторити» tries again', async () => {
    open('requisites')
    http.get.mockRejectedValueOnce(noAnswer())
    type(/^Гаманець USDT/, NEW_WALLET)
    await save()
    await confirm()
    expect(await screen.findByTestId('payout-not-checked')).toHaveTextContent('Нічого не надіслано')
    expect(http.patch).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-wallet')).toHaveValue(NEW_WALLET)
    await userEvent.click(screen.getByTestId('payout-check-retry'))
    await confirm()
    await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
  })

  it.each([
    ['the same details', (answer: Answers, user: unknown) => answer.done({ data: { user } })],
    ['no answer', (answer: Answers) => answer.fail(noAnswer())],
  ])(
    'another account signs in while they are read (%s): nothing goes or is said',
    async (_, end) => {
      const view = open('requisites')
      let answer!: Answers
      http.get.mockReturnValueOnce(new Promise((done, fail) => (answer = { done, fail })))
      type(/^Гаманець USDT/, NEW_WALLET)
      await save()
      await confirm()
      await waitFor(() => expect(http.get).toHaveBeenCalledOnce())
      const user = cachedUser()
      act(() => clearSnackbars())
      view.unmount()
      await act(async () => end(answer, user))
      expect(http.patch).not.toHaveBeenCalled()
      expect(toastError).not.toHaveBeenCalled()
      expect(feedback()).toHaveLength(0)
    },
  )

  // R2-CR-M-1: a double tap answers no question it did not see.
  it('the second tap on «Зберегти» does not save the money nobody read; a later one does', async () => {
    pace.ms = 500
    open('requisites')
    type(/^Мітка гаманця/, 'основний')
    fireEvent.click(screen.getByTestId('section-edit-save'))
    const act = await screen.findByTestId('user-dialog-money-confirm-act')
    fireEvent.click(act)
    expect(act).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('user-dialog-money-confirm')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
    await waitFor(() => expect(act).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(act)
    await waitFor(() => expect(http.patch).toHaveBeenCalledOnce())
  })

  it.each([
    ['the money question', 'section-edit-save', 'user-dialog-money-confirm-safe'],
    ['the question about leaving', 'user-dialog-cancel', 'user-dialog-leave-safe'],
  ])('the second tap on the way back of %s does not save', async (_name, ask, safe) => {
    pace.ms = 500
    const now = Date.now
    let ahead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now.call(Date) + ahead)
    open('requisites')
    type(/^Мітка гаманця/, 'основний')
    fireEvent.click(screen.getByTestId(ask))
    await screen.findByTestId(safe)
    ahead = 500
    fireEvent.click(screen.getByTestId(safe))
    fireEvent.click(screen.getByTestId('section-edit-save'))
    await waitFor(() => expect(screen.queryByTestId(safe)).toBeNull())
    expect(screen.queryByTestId('user-dialog-money-confirm')).toBeNull()
    ahead = 1_000
    fireEvent.click(screen.getByTestId('section-edit-save'))
    expect(await screen.findByTestId('user-dialog-money-confirm')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('a label alone asks too: it says where the money goes (SP-M-3)', async () => {
    open('requisites')
    type(/^Мітка гаманця/, 'основний')
    await save()
    expect(http.patch).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByTestId('user-dialog-money-confirm-act'))
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me/requisites', {
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: WALLET,
        walletUsdtLabel: 'основний',
      }),
    )
  })

  it('a bank account instead of the wallet', async () => {
    open('requisites')
    await userEvent.click(screen.getByRole('radio', { name: 'ФОП (UAH)' }))
    type(/^ПІБ отримувача/, ' Ткач Олег ')
    type(/^IBAN/, IBAN)
    type(/^РНОКПП/, '1234567890')
    await save()
    expect(screen.getByTestId('money-change-paymentMethod')).toHaveTextContent('ФОП (UAH)')
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти зміну' }))
    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me/requisites', {
        paymentMethod: 'BANK_UAH_FOP',
        bankUahRecipient: 'Ткач Олег',
        bankUahIban: IBAN,
        bankUahRnokpp: '1234567890',
        bankUahBankName: null,
      }),
    )
  })

  it('a too long label is refused in the form and asks nothing', async () => {
    open('requisites')
    type(/^Мітка гаманця/, 'а'.repeat(101))
    await save()
    expect(screen.queryByTestId('user-dialog-money-confirm')).not.toBeInTheDocument()
    expect(screen.getByText('Один із текстів задовгий — скоротіть його')).toBeInTheDocument()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('a wrong address names the field and asks nothing', async () => {
    open('requisites')
    type(/^Гаманець USDT/, '0x1')
    await save()
    expect(screen.queryByTestId('user-dialog-money-confirm')).not.toBeInTheDocument()
    expect(screen.getByTestId('user-dialog-wallet')).toBeInvalid()
    expect(http.patch).not.toHaveBeenCalled()
  })

  it.each(['SENIOR', 'ADMIN'] as const)('%s is paid in USDT only', (role) => {
    open('requisites', { role })
    expect(screen.queryByRole('radio', { name: 'ФОП (UAH)' })).not.toBeInTheDocument()
  })

  describe.each(['SENIOR', 'ADMIN'] as const)('a %s with a stored bank account', (role) => {
    const BANK = {
      role,
      paymentMethod: 'BANK_UAH_FOP',
      walletUsdtErc20: null,
      bankUahRecipient: 'Ткач Олег',
      bankUahIban: IBAN,
      bankUahRnokpp: '1234567890',
    } as const

    it('a typed wallet is sent as USDT', async () => {
      open('requisites', BANK)
      type(/^Гаманець USDT/, NEW_WALLET)
      await save()
      expect(screen.getByTestId('money-change-paymentMethod')).toHaveTextContent('USDT ERC-20')
      await userEvent.click(screen.getByRole('button', { name: 'Зберегти зміну' }))
      await waitFor(() =>
        expect(http.patch).toHaveBeenCalledExactlyOnceWith('/users/me/requisites', {
          paymentMethod: 'USDT_ERC20',
          walletUsdtErc20: NEW_WALLET,
          walletUsdtLabel: null,
        }),
      )
    })

    // The endpoint takes the whole set only, and the bank account is lost with it: it asks first.
    it('a label alone does not replace the bank account without a question', async () => {
      open('requisites', { ...BANK, walletUsdtErc20: WALLET })
      type(/^Мітка гаманця/, 'основний')
      await save()
      expect(screen.getByTestId('money-change-paymentMethod')).toHaveTextContent('ФОП (UAH)')
      await userEvent.click(
        within(screen.getByTestId('user-dialog-money-confirm')).getByRole('button', {
          name: 'Повернутися до форми',
        }),
      )
      expect(http.patch).not.toHaveBeenCalled()
    })

    it('an untouched form sends nothing', async () => {
      open('requisites', BANK)
      await save()
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(http.patch).not.toHaveBeenCalled()
    })
  })

  it('a SENIOR with nothing stored reads that the address is missing', async () => {
    open('requisites', { role: 'SENIOR', paymentMethod: null, walletUsdtErc20: null })
    await save()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-wallet')).toBeInvalid()
  })

  it('spaces around the stored values are no change', async () => {
    const view = open('requisites', { walletUsdtLabel: 'основний' })
    expect(
      screen.getByText('Реквізити для виплат', { selector: '[aria-hidden]' }),
    ).toBeInTheDocument()
    type(/^Гаманець USDT/, ` ${WALLET} `)
    type(/^Мітка гаманця/, ' основний ')
    await save()
    expect(onClose).toHaveBeenCalledTimes(1)
    view.unmount()

    open('requisites', {
      paymentMethod: 'BANK_UAH_FOP',
      bankUahRecipient: 'Ткач Олег',
      bankUahIban: IBAN,
      bankUahRnokpp: '1234567890',
      bankUahBankName: 'Банк',
    })
    type(/^ПІБ отримувача/, ' Ткач Олег ')
    type(/^IBAN/, ` ${IBAN} `)
    type(/^РНОКПП/, ' 1234567890 ')
    type(/^Банк/, ' Банк ')
    await save()
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('requisites without a change close without a request, a first save goes', async () => {
    open('requisites')
    await save()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('nothing stored yet: an empty form names the missing address', async () => {
    open('requisites', { paymentMethod: null, walletUsdtErc20: null })
    await save()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId('user-dialog-wallet')).toBeInvalid()
  })
})
