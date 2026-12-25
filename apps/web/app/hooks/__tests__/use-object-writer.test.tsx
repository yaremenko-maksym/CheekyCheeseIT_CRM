import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useObjectWriter } from '@/hooks/use-object-writer'
import { clearWrites, SERVER_LIMIT_MS } from '@/lib/object-writes'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const session = vi.hoisted(() => ({ user: { id: 'viewer-1' } as { id: string } | null }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: session.user }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const refresh = vi.fn()
const client = new QueryClient()
const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nTestProvider>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  </I18nTestProvider>
)
const mount = (scope = 'vacancy') =>
  renderHook(() => useObjectWriter(scope, refresh), { wrapper }).result
const lost = () => Promise.reject(new Error('Network Error'))
const request = (send: () => Promise<unknown>, landed = async () => true) => ({
  id: 'v-1',
  label: 'Role',
  send,
  landed,
  refused: 'Refused.',
})

beforeEach(async () => {
  await loadCatalog('uk')
  clearWrites()
  client.clear()
  session.user = { id: 'viewer-1' }
  refresh.mockReset()
  vi.mocked(toast.error).mockReset()
  vi.mocked(toast.success).mockReset()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})

describe('useObjectWriter', () => {
  it('saved: hands the answer over and refreshes, without a word of its own', async () => {
    const writer = mount()
    const result = await act(() => writer.current.send(request(async () => 'data')))
    expect(result).toEqual({ kind: 'saved', data: 'data' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    expect(writer.current.of('v-1')).toMatchObject({ state: undefined, blocked: false })
  })

  it('the same account, read again, is no other one', async () => {
    client.setQueryData(['auth', 'me'], { id: 'viewer-1' })
    const writer = mount()
    expect(await act(() => writer.current.send(request(async () => 'data')))).toMatchObject({
      kind: 'saved',
    })
  })

  it('a page with nobody signed in is drawn, and writes nothing over a session', async () => {
    session.user = null
    const writer = mount()
    expect(writer.current.unanswered).toEqual([])
    client.setQueryData(['auth', 'me'], { id: 'viewer-1' })
    expect(await act(() => writer.current.send(request(vi.fn())))).toEqual({ kind: 'blocked' })
  })

  it('refused: says why and refreshes, for the screen is behind the server', async () => {
    const writer = mount()
    await act(() =>
      writer.current.send(
        request(() => Promise.reject({ isAxiosError: true, response: { status: 409, data: {} } })),
      ),
    )
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('offline: says that nothing went out', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const writer = mount()
    const send = vi.fn()
    await act(() => writer.current.send(request(send)))
    expect(send).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Немає з’єднання. Нічого не надіслано.')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('held by an open write: says so only when the press has a text for it', async () => {
    const writer = mount()
    await act(() => writer.current.send(request(lost)))
    const send = vi.fn()
    await act(() => writer.current.send(request(send)))
    expect(toast.error).not.toHaveBeenCalled()
    await act(() => writer.current.send({ ...request(send), held: 'Held.' }))
    expect(vi.mocked(toast.error).mock.calls).toEqual([['Held.']])
    client.setQueryData(['auth', 'me'], { id: 'viewer-2' })
    await act(() => writer.current.send({ ...request(send), held: 'Held.' }))
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('no answer: only this object of this scope is blocked and listed', async () => {
    const writer = mount()
    const other = mount('application')
    await act(() => writer.current.send(request(lost)))
    expect(writer.current.of('v-1')).toMatchObject({ state: 'unknown', blocked: true })
    expect(writer.current.of('v-2').blocked).toBe(false)
    expect(writer.current.unanswered).toEqual([{ id: 'v-1', label: 'Role' }])
    expect(other.current.unanswered).toEqual([])
    expect(toast.error).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('a write on its way is no unanswered one', () => {
    const writer = mount()
    act(() => void writer.current.send(request(() => new Promise(() => {}))))
    expect(writer.current.of('v-1')).toMatchObject({ state: 'pending', blocked: true })
    expect(writer.current.unanswered).toEqual([])
  })

  it('a check that finds the write says so and refreshes', async () => {
    const writer = mount()
    await act(() => writer.current.send(request(lost)))
    expect(await act(() => writer.current.of('v-1').check())).toBe('saved')
    expect(toast.success).toHaveBeenCalledWith('Зміни збережено')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('a check after the limit that does not find it says so too', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const writer = mount()
    await act(() => writer.current.send(request(lost, async () => false)))
    expect(await act(() => writer.current.of('v-1').check())).toBe('running')
    expect(toast.error).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    now.mockReturnValue(SERVER_LIMIT_MS)
    expect(await act(() => writer.current.of('v-1').check())).toBe('unchanged')
    expect(toast.error).toHaveBeenCalledWith('Зміни не збереглися. Можна спробувати ще раз.')
    expect(refresh).toHaveBeenCalledTimes(1)
    now.mockRestore()
  })
})

describe('another account took the session', () => {
  it('nothing is sent from the page of the one who left', async () => {
    const writer = mount()
    client.setQueryData(['auth', 'me'], { id: 'viewer-2' })
    const send = vi.fn()
    expect(await act(() => writer.current.send(request(send)))).toEqual({ kind: 'blocked' })
    expect(send).not.toHaveBeenCalled()
  })

  it('a late answer or check touches nothing', async () => {
    const writer = mount()
    const leave = async () => {
      client.setQueryData(['auth', 'me'], null)
      return 'late'
    }
    expect(await act(() => writer.current.send(request(leave)))).toEqual({ kind: 'blocked' })
    client.setQueryData(['auth', 'me'], { id: 'viewer-1' })
    await act(() =>
      writer.current.send(
        request(lost, async () => {
          await leave()
          return true
        }),
      ),
    )
    await act(() => writer.current.of('v-1').check())
    expect(refresh).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('the writes of one account do not block another', async () => {
    const writer = mount()
    await act(() => writer.current.send(request(lost)))
    session.user = { id: 'viewer-2' }
    expect(mount().current.of('v-1').blocked).toBe(false)
  })
})
