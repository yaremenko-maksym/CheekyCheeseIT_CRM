/** What the writer of a project tells and refreshes. A late answer comes when another page is open. */
import { useState } from 'react'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

vi.mock('@/lib/axios', () => ({ api: { get: vi.fn() } }))
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: { id: 'viewer-1', role: 'ADMIN' } }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { PENDING_QUERY_KEY } from '@/hooks/use-pending-items'
import { clearWrites, NEW_PROJECT } from '../project-writes'
import { ProjectConfirm } from '../components/ProjectConfirm'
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

/** The answer reaches the lock of the write a moment before it reaches the screen. */
describe('a second press while the answer of the first is being shown', () => {
  const request = vi.fn<() => Promise<unknown>>()

  function Question({ keepOpen = false }: { keepOpen?: boolean }) {
    const writer = useProjectWriter('p-1')
    const [open, setOpen] = useState(true)
    const add = async () => {
      const result = await writer.send(request, vi.fn(), 'Ні')
      if (result.kind === 'saved' && !keepOpen) setOpen(false)
    }
    return (
      <>
        <button onClick={() => setOpen(true)}>Знову</button>
        <ProjectConfirm
          open={open}
          title="Додати запис?"
          description="Змінити потім не вийде"
          act="Додати"
          pending={writer.state === 'pending'}
          testId="question"
          onBack={vi.fn()}
          onAct={() => void add()}
        />
      </>
    )
  }
  const show = (over: { keepOpen?: boolean } = {}) =>
    render(
      <QueryClientProvider client={client}>
        <I18nTestProvider>
          <Question {...over} />
        </I18nTestProvider>
      </QueryClientProvider>,
    )
  const button = () => screen.getByRole('button', { name: 'Додати' })
  const settled = () => act(() => new Promise((done) => setTimeout(done, 20)))

  /** Presses at the very moment the button stops waiting, before anything else can be drawn. */
  const pressAsItWakes = (target: HTMLElement) =>
    new Promise<void>((done) => {
      const watch = new MutationObserver(() => {
        if (target.hasAttribute('aria-busy')) return
        watch.disconnect()
        target.click()
        done()
      })
      watch.observe(target, { attributes: true, attributeFilter: ['aria-busy'] })
    })

  /** Outside `act` React draws in its own time, as it does on a page. */
  const asOnAPage = async (run: () => Promise<void>) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    await run()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    await settled()
  }

  beforeEach(() => {
    request.mockReset()
  })

  it('sends nothing', async () => {
    request.mockImplementation(() => new Promise((done) => setTimeout(done, 10, { data: 1 })))
    show()
    await asOnAPage(async () => {
      const target = button()
      const second = pressAsItWakes(target)
      target.click()
      await second
    })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('tells who asked that nothing went', async () => {
    const writer = writerOf('p-1')
    await act(async () => {
      const { send } = writer.current
      expect(await send(() => Promise.resolve(1), vi.fn(), 'Ні')).toEqual({
        kind: 'saved',
        data: 1,
      })
      expect(await send(request, vi.fn(), 'Ні')).toEqual({ kind: 'blocked' })
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('a form that stays open after a save takes the next press', async () => {
    request.mockResolvedValue(1)
    show({ keepOpen: true })
    for (let times = 1; times <= 3; times++) {
      act(() => button().click())
      await settled()
      expect(request).toHaveBeenCalledTimes(times)
    }
  })

  it('a question that opens again is answered again', async () => {
    request.mockResolvedValue(1)
    show()
    act(() => button().click())
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Знову', hidden: true }))
    await settled()
    act(() => button().click())
    await settled()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([400, 409])('after a refusal with %i the next press goes at once', async (status) => {
    const no = { response: { status, data: {} } }
    request.mockImplementation(() => new Promise((_, refuse) => setTimeout(() => refuse(no), 10)))
    show()
    await asOnAPage(async () => {
      const target = button()
      const second = pressAsItWakes(target)
      target.click()
      await second
    })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('so it does once the connection is back', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    show()
    act(() => button().click())
    await settled()
    expect(request).not.toHaveBeenCalled()
    online.mockRestore()
    request.mockResolvedValue(1)
    act(() => button().click())
    await settled()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('a writer whose page has gone sends again, as the undo of a save does', async () => {
    request.mockResolvedValue(1)
    const { result, unmount } = renderHook(() => useProjectWriter('p-1'), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <I18nTestProvider>{children}</I18nTestProvider>
        </QueryClientProvider>
      ),
    })
    const { send } = result.current
    await act(() => send(request, vi.fn(), 'Ні'))
    unmount()
    await send(request, vi.fn(), 'Ні')
    await send(request, vi.fn(), 'Ні')
    expect(request).toHaveBeenCalledTimes(3)
  })
})
