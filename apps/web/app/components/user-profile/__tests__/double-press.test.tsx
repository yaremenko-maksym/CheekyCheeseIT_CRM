/** Two fast presses on a write of the profile, the second before the next render, send one request. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SeniorAvailabilitySection } from '@/components/senior-availability/SeniorAvailabilitySection'
import { useApproveSeniorShareChange, useRejectSeniorShareChange } from '@/hooks/use-user-profile'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'
import { AdminNoteDialog } from '../admin-actions/AdminNoteDialog'
import { PROFILE_WRITES } from './profile-writes'

const http = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ api: http }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' } }),
  isStillSignedInAs: () => Promise.resolve(true),
}))
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => ({ status: 'idle' }) }))

const WRITES = [http.patch, http.post, http.put, http.delete]
const sent = () => WRITES.reduce((sum, write) => sum + write.mock.calls.length, 0)

const show = (ui: React.ReactElement) =>
  render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  })
/** Both presses reach the handlers of one render. */
const press = (first: HTMLElement, second = first) =>
  act(() => {
    first.click()
    second.click()
  })
const oneRequest = async () => {
  await waitFor(() => expect(sent()).toBeGreaterThan(0))
  await act(async () => {})
  return sent()
}

beforeEach(async () => {
  http.get.mockReset().mockResolvedValue({ data: null })
  for (const write of WRITES) write.mockReset().mockReturnValue(new Promise(() => {}))
  await loadCatalog('uk')
})

it.each(PROFILE_WRITES)('%s', async (_, usePress) => {
  const Send = () => <button onClick={usePress()}>send</button>
  show(<Send />)
  press(screen.getByText('send'))
  expect(await oneRequest()).toBe(1)
})

describe('an answer to a proposed share', () => {
  const Answers = () => {
    const approve = useApproveSeniorShareChange('user', 'u1')
    const reject = useRejectSeniorShareChange('user', 'u1')
    return (
      <>
        <button onClick={() => approve.mutate()}>approve</button>
        <button onClick={() => reject.mutate('Ні')}>reject</button>
      </>
    )
  }

  it.each([
    ['approve', 'approve'],
    ['reject', 'reject'],
    ['approve', 'reject'],
    ['reject', 'approve'],
  ])('%s, then %s', async (first, second) => {
    show(<Answers />)
    press(screen.getByText(first), screen.getByText(second))
    expect(await oneRequest()).toBe(1)
    expect(http.post.mock.calls[0]?.[0]).toBe(`/users/u1/senior-share/${first}`)
  })
})

it('a section of the profile', async () => {
  show(<AdminNoteDialog userId="u1" currentNote={null} onClose={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Дзвонити зранку' } })
  press(screen.getByTestId('section-edit-save'))
  expect(await oneRequest()).toBe(1)
})

it('the availability of a senior', async () => {
  show(<SeniorAvailabilitySection userId="u1" canEdit />)
  fireEvent.click(await screen.findByTestId('senior-availability-status-busy'))
  press(screen.getByTestId('senior-availability-save'))
  expect(await oneRequest()).toBe(1)
})

it('the availability of a senior, Enter while the save is on its way', async () => {
  show(<SeniorAvailabilitySection userId="u2" canEdit />)
  fireEvent.click(await screen.findByTestId('senior-availability-status-busy'))
  const save = screen.getByTestId('senior-availability-save')
  fireEvent.click(save)
  await waitFor(() => expect(sent()).toBe(1))
  await waitFor(() => expect(save.hasAttribute('disabled')).toBe(true))
  fireEvent.submit(save)
  await act(async () => {})
  expect(sent()).toBe(1)
})
