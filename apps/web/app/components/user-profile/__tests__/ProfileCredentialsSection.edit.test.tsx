/** Project passwords in a JUNIOR's profile: who edits them, what goes, and what can come back. */
import { feedback } from '@/test/feedback'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { clearSnackbars } from '@/lib/undo-toast'
import { ProfileCredentialsSection } from '../ProfileCredentialsSection'

const { http, viewer, toastError } = vi.hoisted(() => ({
  toastError: vi.fn(),
  http: { get: vi.fn(), patch: vi.fn() },
  viewer: { id: 'v1', role: 'ADMIN' as string | undefined },
}))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer.role ? viewer : null }) }))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useBlocker: () => ({ status: 'idle' }),
}))

const ID = '11111111-1111-4111-8111-111111111111'
const URL_ = `/users/u1/credentials/${ID}`
const CREDENTIAL = {
  id: ID,
  projectId: '22222222-2222-4222-8222-222222222222',
  label: 'GitHub',
  login: 'danylo',
  url: 'https://github.com',
  notes: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
}

let client: QueryClient
async function show(role: string | null = 'ADMIN') {
  viewer.role = role ?? undefined
  client = new QueryClient()
  render(<ProfileCredentialsSection userId="u1" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
  await screen.findByText('GitHub')
}
const edit = () => userEvent.click(screen.getByRole('button', { name: /Змінити пароль проєкту/ }))
const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const save = () => userEvent.click(screen.getByTestId('section-edit-save'))

beforeEach(async () => {
  http.get
    .mockReset()
    .mockImplementation((url: string) =>
      Promise.resolve({ data: url.endsWith('/reveal') ? { password: 'old-one' } : [CREDENTIAL] }),
    )
  http.patch.mockReset().mockResolvedValue({ data: {} })
  toastError.mockReset()
  act(() => clearSnackbars())
  await loadCatalog('uk')
})

it.each([
  ['ADMIN', true],
  ['HR', true],
  ['MANAGER', false],
  [null, false],
])('%s edits: %s', async (role, edits) => {
  await show(role)
  expect(screen.queryByRole('button', { name: /Змінити пароль проєкту/ }) !== null).toBe(edits)
})

it('a new password goes alone, has no undo and hides the shown one', async () => {
  await show()
  await userEvent.click(screen.getByRole('button', { name: 'Показати пароль' }))
  expect(await screen.findByText('old-one')).toBeInTheDocument()
  await edit()
  expect(screen.queryByText('old-one')).not.toBeInTheDocument()
  type(/^Новий пароль/, ' new-one ')
  await save()
  await waitFor(() => expect(feedback()).toHaveLength(1))
  expect(http.patch).toHaveBeenCalledExactlyOnceWith(URL_, { password: ' new-one ' })
  expect(feedback()[0]?.message.message).toBe('Пароль збережено')
  expect(feedback()[0]?.action).toBeUndefined()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  // The list is asked again.
  expect(http.get.mock.calls.filter(([url]) => url === '/users/u1/credentials')).toHaveLength(2)
})

it('the other fields come back with «Скасувати»', async () => {
  await show()
  await edit()
  type(/^Логін/, ' ')
  type(/^Примітки/, 'двофакторний вхід')
  await save()
  await waitFor(() => expect(feedback()).toHaveLength(1))
  expect(http.patch).toHaveBeenCalledExactlyOnceWith(URL_, {
    login: null,
    notes: 'двофакторний вхід',
  })
  expect(feedback()[0]?.message.message).toBe('Дані для входу збережено')
  // The name is another one by now: this save did not touch it, so it is no obstacle.
  const now = [
    { ...CREDENTIAL, id: '33333333-3333-4333-8333-333333333333' },
    { ...CREDENTIAL, label: 'GitLab', login: null, notes: 'двофакторний вхід' },
  ]
  http.get.mockImplementation(async (url: string) => ({
    data: url === '/users/u1/credentials' ? now : null,
  }))
  const run = feedback()[0]?.action?.run
  await act(async () => run?.())
  expect(http.patch).toHaveBeenLastCalledWith(URL_, { login: 'danylo', notes: null })
})

it.each([
  // The note still stands: one field that moved is enough.
  ['saved anew since', [{ ...CREDENTIAL, login: 'marta', notes: 'двофакторний вхід' }]],
  ['deleted since', []],
])('a login that was %s: the undo sends nothing and says so', async (_, now) => {
  await show()
  await edit()
  type(/^Логін/, 'oleh')
  type(/^Примітки/, 'двофакторний вхід')
  await save()
  await waitFor(() => expect(feedback()).toHaveLength(1))
  http.get.mockResolvedValue({ data: now })
  const run = feedback()[0]?.action?.run
  await act(async () => run?.())
  expect(toastError).toHaveBeenCalledExactlyOnceWith(
    'Нічого не змінено: відтоді тут уже зберегли інше значення',
  )
  expect(http.patch).toHaveBeenCalledTimes(1)
})

it('a login and a URL that are not stored are empty fields', async () => {
  http.get.mockResolvedValue({ data: [{ ...CREDENTIAL, login: null, url: null }] })
  await show()
  await edit()
  for (const label of [/^Логін/, /^URL/, /^Примітки/])
    expect(screen.getByLabelText(label)).toHaveValue('')
})

it('a password that could not be copied says what to do', async () => {
  await show()
  await userEvent.click(screen.getByRole('button', { name: 'Показати пароль' }))
  await screen.findByText('old-one')
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
  await userEvent.click(screen.getByRole('button', { name: /копіювати/i }))
  expect(await screen.findByText('Не вдалося скопіювати. Скопіюйте вручну')).toBeInTheDocument()
  copy.mockRestore()
})

it('an empty name stays in the form; an untouched form sends nothing', async () => {
  await show()
  await edit()
  type(/^Назва/, '')
  await save()
  expect(screen.getByLabelText(/^Назва/)).toBeInvalid()
  expect(screen.getByLabelText(/^Назва/)).toHaveAccessibleDescription('Вкажіть назву')
  type(/^Назва/, 'GitHub')
  await save()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(http.patch).not.toHaveBeenCalled()
})

it('the form names the login it edits and leaves codes alone', async () => {
  await show()
  await edit()
  const form = screen.getByRole('dialog', { name: /Редагувати пароль проєкту «GitHub»/ })
  expect(form).toHaveTextContent('Пароль проєкту')
  expect(screen.getByLabelText('URL')).toHaveValue('https://github.com')
  expect(screen.getByLabelText(/^Новий пароль/)).toHaveAccessibleDescription(
    'Залиште порожнім, щоб не змінювати пароль',
  )
  for (const label of [/^Логін/, /^Новий пароль/, /^URL/])
    expect(screen.getByLabelText(label)).toHaveAttribute('spellcheck', 'false')
})

it('typed input asks before it is lost, an untouched form closes', async () => {
  await show()
  await edit()
  await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await edit()
  type(/^URL/, 'https://gitlab.com')
  await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }))
  expect(screen.getByText('Вийти без збереження?')).toBeInTheDocument()
})

it('a save asks for this list again and for nothing else', async () => {
  await show()
  client.setQueryData(['user-credentials', 'u2'], [])
  await edit()
  type(/^URL/, 'https://gitlab.com')
  await save()
  await waitFor(() =>
    expect(http.patch).toHaveBeenCalledExactlyOnceWith(URL_, { url: 'https://gitlab.com' }),
  )
  await waitFor(() => expect(http.get).toHaveBeenCalledTimes(2))
  expect(client.getQueryState(['user-credentials', 'u2'])?.isInvalidated).toBe(false)
})

it('a save without an answer holds this login only', async () => {
  const other = { ...CREDENTIAL, id: '33333333-3333-4333-8333-333333333333', label: 'Figma' }
  http.get.mockResolvedValue({ data: [{ ...CREDENTIAL, id: other.projectId }, other] })
  http.patch.mockRejectedValueOnce(new Error('Network Error'))
  await show()
  await userEvent.click(screen.getByRole('button', { name: /Змінити пароль проєкту «GitHub»/ }))
  type(/^Логін/, 'oleh')
  await save()
  expect(await screen.findByTestId('section-edit-unknown')).toBeInTheDocument()
  await userEvent.click(screen.getAllByRole('button', { name: 'Закрити' })[0]!)
  await userEvent.click(screen.getByRole('button', { name: 'Вийти' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await userEvent.click(screen.getByRole('button', { name: /Змінити пароль проєкту «Figma»/ }))
  type(/^Логін/, 'oleh')
  await save()
  await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(2))
})

// P-M-8
const failWith = (status: number) =>
  http.get.mockRejectedValue({ isAxiosError: true, response: { status, data: {} } })
const refresh = () => act(async () => void (await client.refetchQueries()))

it('a failed refresh keeps the passwords and says that they are older', async () => {
  await show()
  expect(screen.queryByTestId('profile-stale')).toBeNull()
  failWith(400)
  await refresh()
  expect(await screen.findByTestId('profile-stale')).toBeInTheDocument()
  expect(screen.getByText('GitHub')).toBeInTheDocument()
})

it('a refusal hides them', async () => {
  await show()
  failWith(403)
  await refresh()
  await waitFor(() => expect(screen.queryByTestId('profile-credentials-section')).toBeNull())
})

it('a failed first load is an error with a retry', async () => {
  failWith(400)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<ProfileCredentialsSection userId="u1" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити дані')
  expect(screen.queryByText('Немає збережених паролів')).toBeNull()
  expect(screen.queryByTestId('profile-stale')).toBeNull()
  http.get.mockResolvedValue({ data: [CREDENTIAL] })
  fireEvent.click(screen.getByRole('button', { name: 'Повторити' }))
  expect(await screen.findByText('GitHub')).toBeInTheDocument()
})

it('none stored: it says so, without an error', async () => {
  http.get.mockResolvedValue({ data: [] })
  render(<ProfileCredentialsSection userId="u1" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
  expect(await screen.findByText('Немає збережених паролів')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
})
