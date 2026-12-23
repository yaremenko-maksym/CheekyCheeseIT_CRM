/** Project passwords in a JUNIOR's profile: who edits them, what goes, and what can come back. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { clearSnackbars, useVisibleFeedback } from '@/lib/undo-toast'
import { ProfileCredentialsSection } from '../ProfileCredentialsSection'

const { http, viewer } = vi.hoisted(() => ({
  http: { get: vi.fn(), patch: vi.fn() },
  viewer: { id: 'v1', role: 'ADMIN' },
}))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: viewer }) }))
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

async function show(role = 'ADMIN') {
  viewer.role = role
  render(<ProfileCredentialsSection userId="u1" />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>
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
const feedback = () => renderHook(() => useVisibleFeedback()).result.current

beforeEach(async () => {
  http.get
    .mockReset()
    .mockImplementation((url: string) =>
      Promise.resolve({ data: url.endsWith('/reveal') ? { password: 'old-one' } : [CREDENTIAL] }),
    )
  http.patch.mockReset().mockResolvedValue({ data: {} })
  act(() => clearSnackbars())
  await loadCatalog('uk')
})

it.each([
  ['ADMIN', true],
  ['HR', true],
  ['MANAGER', false],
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
  type(/^Новий пароль/, 'new-one')
  await save()
  await waitFor(() => expect(feedback()).toHaveLength(1))
  expect(http.patch).toHaveBeenCalledExactlyOnceWith(URL_, { password: 'new-one' })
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
  const run = feedback()[0]?.action?.run
  await act(async () => run?.())
  expect(http.patch).toHaveBeenLastCalledWith(URL_, { login: 'danylo', notes: null })
})

it('an empty name stays in the form; an untouched form sends nothing', async () => {
  await show()
  await edit()
  type(/^Назва/, '')
  await save()
  expect(screen.getByLabelText(/^Назва/)).toBeInvalid()
  type(/^Назва/, 'GitHub')
  await save()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(http.patch).not.toHaveBeenCalled()
})
