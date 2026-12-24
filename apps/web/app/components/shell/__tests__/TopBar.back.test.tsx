import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { isRouteAllowed, type Role } from '@/lib/route-access'
import { loadCatalog } from '@/test/i18n'
import { TopBar } from '../TopBar'
import { renderInRouter, testUser } from './shell-test-utils'

let role: Role | null
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: role && { ...testUser, role } }) }))
vi.mock('@/hooks/use-standalone', () => ({ useStandalone: () => false }))
vi.mock('@/components/layout/notifications-bell', () => ({ NotificationsBell: () => null }))

const ROUTES_DIR = path.resolve(__dirname, '../../../routes/_authenticated')

/** Every path of the shell, read from the route files. */
const ROUTES = readdirSync(ROUTES_DIR, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
  .flatMap((file) => {
    const source = readFileSync(path.join(ROUTES_DIR, file), 'utf8')
    const id = /createFileRoute\('\/_authenticated([^']*)'\)/.exec(source)?.[1]
    return id === undefined ? [] : [id.replace(/\/$/, '') || '/']
  })

// Every pushed route, an address of it, who opens it and the list it goes back to.
const PUSHED: [route: string, address: string, viewer: Role, parent: string][] = [
  ['/admin/contracts/$role', '/admin/contracts/JUNIOR', 'ADMIN', '/admin/contracts'],
  ['/admin/sources/$sourceId', '/admin/sources/7', 'ADMIN', '/admin/sources'],
  ['/admin/tos/new', '/admin/tos/new', 'ADMIN', '/admin/tos'],
  // Somebody's profile is not a step under one's own: it goes to the list of people one has.
  ['/profile/$userId', '/profile/7', 'ADMIN', '/users'],
  ['/profile/$userId', '/profile/7', 'SENIOR', '/team'],
  ['/profile/$userId', '/profile/7', 'HR', '/team'],
  ['/profile/$userId', '/profile/7', 'DROP', '/team'],
  ['/profile/$userId', '/profile/7', 'MANAGER', '/team'],
  // No list of people: the only profile a junior opens is their own.
  ['/profile/$userId', '/profile/7', 'JUNIOR', '/profile'],
  ['/projects/$projectId', '/projects/7', 'SENIOR', '/projects'],
  ['/team/$teamId', '/team/7', 'HR', '/team'],
  ['/vacancies/$vacancyId', '/vacancies/7', 'HR', '/vacancies'],
]

async function backFrom(address: string) {
  const { router } = renderInRouter(
    (outlet) => (
      <>
        <TopBar variant="mobile" />
        {outlet}
      </>
    ),
    { paths: [...new Set(ROUTES)], entries: [address] },
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Назад' }))
  return router
}

beforeEach(async () => {
  role = 'ADMIN'
  await loadCatalog('uk')
})

describe('back without history goes to the list of a pushed screen', () => {
  it('the table holds every pushed route', () => {
    const pushed = ROUTES.filter((route) => route.includes('/$') || route.endsWith('/new'))
    expect([...new Set(PUSHED.map(([route]) => route))].sort()).toEqual(pushed.sort())
  })

  it.each(PUSHED)('%s: %s, %s goes to %s', async (_route, address, viewer, parent) => {
    role = viewer
    expect(ROUTES).toContain(parent)
    expect(isRouteAllowed(parent, viewer)).toBe(true)
    const router = await backFrom(address)
    await waitFor(() => expect(router.state.location.pathname).toBe(parent))
  })

  it.each([
    ['/admin/tos/new/', '/admin/tos'],
    ['/projects/7/', '/projects'],
  ])('a slash at the end changes nothing: %s', async (address, parent) => {
    const router = await backFrom(address)
    await waitFor(() => expect(router.state.location.pathname).toBe(parent))
  })

  it('a screen outside the menu has no list to go to, so it stays', async () => {
    const { router } = renderInRouter(
      (outlet) => (
        <>
          <TopBar variant="mobile" />
          {outlet}
        </>
      ),
      { paths: ['/elsewhere/$id'], entries: ['/elsewhere/7'] },
    )
    const navigate = vi.spyOn(router, 'navigate')
    fireEvent.click(await screen.findByRole('button', { name: 'Назад' }))
    expect(navigate).not.toHaveBeenCalled()
    expect(router.state.location.pathname).toBe('/elsewhere/7')
  })

  it('a viewer who is not known yet goes to the root of the section', async () => {
    role = null
    const router = await backFrom('/profile/7')
    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
  })
})
