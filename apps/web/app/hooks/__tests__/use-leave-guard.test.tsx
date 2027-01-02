/** H-3: with the real router, what holds a page that has something to lose, and what lets it go. */
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useLeaveGuard } from '../use-leave-guard'

const reloadGuard = vi.hoisted(() => vi.fn())
vi.mock('../use-reload-guard', () => ({ useReloadGuard: reloadGuard }))

let ofSection: boolean | undefined
let isActiveNow: (() => boolean) | undefined
let statuses: string[] = []
function Page() {
  const [active, setActive] = useState(false)
  const leaving = useLeaveGuard(active, ofSection, isActiveNow)
  statuses.push(leaving.status)
  return (
    <>
      <h1>form</h1>
      <button onClick={() => setActive(!active)}>toggle</button>
      {leaving.status === 'blocked' ? (
        <>
          <button onClick={leaving.proceed}>go</button>
          <button onClick={leaving.reset}>stay</button>
        </>
      ) : null}
    </>
  )
}

async function show() {
  const root = createRootRoute({ component: Outlet })
  const page = (path: string, component: () => React.ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component })
  const router = createRouter({
    routeTree: root.addChildren([page('/', () => <h1>home</h1>), page('/form', Page)]),
    history: createMemoryHistory({ initialEntries: ['/', '/form'] }),
  })
  render(<RouterProvider router={router as never} />)
  await screen.findByText('form')
  return router
}
type Shown = Awaited<ReturnType<typeof show>>
const toHome = (router: Shown) => void router.navigate({ to: '/' } as never)
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const reload = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  ofSection = undefined
  isActiveNow = undefined
  statuses = []
  window.scrollTo = vi.fn() as never
})

describe('useLeaveGuard', () => {
  it('nothing to lose: a link leaves, and a reload is not asked about', async () => {
    const router = await show()
    expect(reload()).toBe(false)
    expect(reloadGuard).toHaveBeenLastCalledWith(false, 'dirty-form')
    act(() => toHome(router))
    expect(await screen.findByText('home')).toBeInTheDocument()
  })

  // The browser's Back goes through the browser history only: users-form-guards.spec.ts.
  it('a link waits for the answer: stay, then go', async () => {
    const router = await show()
    press('toggle')
    act(() => toHome(router))
    fireEvent.click(await screen.findByRole('button', { name: 'stay' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'go' })).toBeNull())
    expect(router.state.location.pathname).toBe('/form')
    act(() => toHome(router))
    fireEvent.click(await screen.findByRole('button', { name: 'go' }))
    expect(await screen.findByText('home')).toBeInTheDocument()
  })

  it('search params stay on the page, so they pass', async () => {
    const router = await show()
    press('toggle')
    act(() => void router.navigate({ to: '/form', search: { q: 'x', tab: 'b' } } as never))
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'x', tab: 'b' }))
    expect(screen.queryByRole('button', { name: 'go' })).toBeNull()
  })

  it('a form of one section: another tab waits, other search params pass', async () => {
    ofSection = true
    const router = await show()
    press('toggle')
    act(() => void router.navigate({ to: '/form', search: { q: 'x' } } as never))
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'x' }))
    act(() => void router.navigate({ to: '/form', search: { tab: 'b' } } as never))
    fireEvent.click(await screen.findByRole('button', { name: 'stay' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'go' })).toBeNull())
    act(() => toHome(router))
    fireEvent.click(await screen.findByRole('button', { name: 'go' }))
    expect(await screen.findByText('home')).toBeInTheDocument()
  })

  it('a save that ends under the open question lets the navigation go on', async () => {
    const router = await show()
    press('toggle')
    act(() => toHome(router))
    await screen.findByRole('button', { name: 'go' })
    press('toggle')
    expect(await screen.findByText('home')).toBeInTheDocument()
  })

  it('what is typed is known before the render that says so', async () => {
    let typed = false
    isActiveNow = () => typed
    ofSection = true
    const router = await show()
    // Nothing yet: another section opens.
    act(() => void router.navigate({ to: '/form', search: { tab: 'b' } } as never))
    await waitFor(() => expect(router.state.location.search).toEqual({ tab: 'b' }))
    typed = true
    act(() => void router.navigate({ to: '/form', search: { tab: 'b', q: 'x' } } as never))
    await waitFor(() => expect(router.state.location.search).toEqual({ tab: 'b', q: 'x' }))
    // A question nobody needs would answer itself, so it must not even flash.
    expect(statuses).not.toContain('blocked')
    act(() => {
      press('toggle')
      toHome(router)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'stay' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'go' })).toBeNull())
    expect(router.state.location.pathname).toBe('/form')
  })

  it('a reload is asked about while there is something to lose, and only then', async () => {
    await show()
    press('toggle')
    expect(reloadGuard).toHaveBeenLastCalledWith(true, 'dirty-form')
    expect(reload()).toBe(true)
    press('toggle')
    expect(reload()).toBe(false)
  })
})
