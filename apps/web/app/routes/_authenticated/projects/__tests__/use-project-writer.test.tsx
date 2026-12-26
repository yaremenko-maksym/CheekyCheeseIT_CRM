/** What the writer of a project tells and refreshes. A late answer comes when another page is open. */
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { PENDING_QUERY_KEY } from '@/hooks/use-pending-items'
import { clearWrites, NEW_PROJECT } from '../project-writes'
import { useProjectWriter } from '../use-project-writer'
import { detail } from './project-fixture'

const NAMED = { description: 'Acme, Каталог' }
let client: QueryClient
const writerOf = (projectId: string) =>
  renderHook(() => useProjectWriter(projectId), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <I18nTestProvider>{children}</I18nTestProvider>
      </QueryClientProvider>
    ),
  }).result

beforeEach(async () => {
  await loadCatalog('uk')
  vi.clearAllMocks()
  clearWrites()
  client = new QueryClient()
  client.setQueryData(['projects', 'p-1'], detail({ companyName: 'Acme', name: 'Каталог' }))
})

describe('useProjectWriter', () => {
  it('a refusal names the project it is about', async () => {
    const writer = writerOf('p-1')
    const no = { response: { status: 400, data: {} } }
    await act(() => writer.current.send(() => Promise.reject(no), vi.fn(), 'Ні'))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Ні', NAMED)
    writer.current.saved('Так')
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Так', NAMED)
  })

  it.each([
    [true, 'success', 'Зміни збережено'],
    [false, 'error', 'Зміни не збереглися. Можна спробувати ще раз.'],
  ] as const)('so does a check that finds the write: %s', async (landed, kind, text) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const writer = writerOf('p-1')
    const lost = () => Promise.reject(new Error('no answer'))
    await act(() => writer.current.send(lost, () => Promise.resolve(landed), 'Ні'))
    vi.setSystemTime(Date.now() + 100_000)
    await act(() => writer.current.check())
    vi.useRealTimers()
    expect(toast[kind]).toHaveBeenCalledExactlyOnceWith(text, NAMED)
  })

  it('a check that finds a new project leaves the word to its form', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const writer = writerOf(NEW_PROJECT)
    const lost = () => Promise.reject(new Error('no answer'))
    await act(() => writer.current.send(lost, () => Promise.resolve(true), 'Ні'))
    vi.setSystemTime(Date.now() + 100_000)
    expect(await act(() => writer.current.check())).toBe('saved')
    vi.useRealTimers()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a project that does not exist yet has no name to give', async () => {
    const writer = writerOf(NEW_PROJECT)
    const no = { response: { status: 400, data: {} } }
    await act(() => writer.current.send(() => Promise.reject(no), vi.fn(), 'Ні'))
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Ні')
  })

  it('a write refreshes the projects, the people and what waits for a decision', async () => {
    const refresh = vi.spyOn(client, 'invalidateQueries')
    const writer = writerOf('p-1')
    await act(() => writer.current.send(() => Promise.resolve(1), vi.fn(), 'Ні'))
    expect(refresh.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
      ['projects'],
      ['users'],
      ['teams'],
      PENDING_QUERY_KEY,
    ])
  })
})
