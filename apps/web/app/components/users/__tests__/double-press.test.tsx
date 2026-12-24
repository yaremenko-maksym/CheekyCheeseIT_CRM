/** Two fast presses on a write of the user form, the second before the next render, send one request. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { RejoinTeamDialog } from '../RejoinTeamDialog'
import {
  useUserDialogMutations,
  type ContractSubmit,
  type CreateSubmit,
  type EditSubmit,
} from '../user-dialog/useUserDialogMutations'

const HR = '11111111-1111-4111-8111-111111111111'
const http = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/context/auth', () => ({
  isStillSignedInAs: () => Promise.resolve(true),
  useAuth: () => ({ user: { id: 's1' } }),
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nTestProvider>{children}</I18nTestProvider>
  </QueryClientProvider>
)
const sent = () => http.post.mock.calls.length + http.patch.mock.calls.length
const oneRequest = async () => {
  await waitFor(() => expect(sent()).toBeGreaterThan(0))
  await act(async () => {})
  return sent()
}

beforeEach(async () => {
  http.get.mockReset().mockImplementation((url: string) =>
    Promise.resolve({
      data:
        url === '/users' ? [{ id: HR, role: 'HR', displayName: 'Олена', archivedAt: null }] : [],
    }),
  )
  http.post.mockReset().mockReturnValue(new Promise(() => {}))
  http.patch.mockReset().mockReturnValue(new Promise(() => {}))
  await loadCatalog('uk')
})

type Mutations = ReturnType<typeof useUserDialogMutations>
const BODY = { displayName: 'Олена', email: 'olena@example.com' }
const CREATE = { request: { kind: 'user', body: BODY }, afterUnknown: false } as CreateSubmit
const EDIT = { userId: 'u1', request: { displayName: 'Олена' }, before: {} } as EditSubmit
const CONTRACT: ContractSubmit = { body: null, ready: true, name: 'Олена' }

it.each<[string, (mutations: Mutations) => void]>([
  ['create', ({ createMutation }) => createMutation.mutate(CREATE)],
  ['edit', ({ updateMutation }) => updateMutation.mutate(EDIT)],
  ['the contract of the created user', ({ contractMutation }) => contractMutation.mutate(CONTRACT)],
])('%s', async (_, press) => {
  const { result } = renderHook(
    () =>
      useUserDialogMutations({
        writeId: 'w1',
        isOpen: () => true,
        onReopen: vi.fn(),
        managerViewer: false,
        viewerId: 'admin-1',
        createdUserId: 'u1',
        onCreated: vi.fn(),
        onProfileSaved: vi.fn(),
        onMaybeSaved: vi.fn(),
        onUnchanged: vi.fn(),
        onConflict: vi.fn(),
        onStartAgain: vi.fn(),
        onClose: vi.fn(),
      }),
    { wrapper },
  )
  act(() => {
    press(result.current)
    press(result.current)
  })
  expect(await oneRequest()).toBe(1)
})

it('back to a team', async () => {
  render(<RejoinTeamDialog open onClose={vi.fn()} />, { wrapper })
  await screen.findByText('Олена')
  const save = screen.getByTestId('rejoin-team-submit')
  act(() => {
    save.click()
    save.click()
  })
  expect(await oneRequest()).toBe(1)
})
