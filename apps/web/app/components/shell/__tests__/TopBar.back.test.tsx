import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { isRouteAllowed, type Role } from '@/lib/route-access'
import { loadCatalog } from '@/test/i18n'
import type { DeviceClass } from '@/hooks/use-device-class'
import { TopBar } from '../TopBar'
import { renderInRouter, testUser } from './shell-test-utils'

let role: Role | null
let isInstalled = false
vi.mock('@/context/auth', () => ({ useAuth: () => ({ user: role && { ...testUser, role } }) }))
vi.mock('@/hooks/use-standalone', () => ({ useStandalone: () => isInstalled }))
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

/** `address` is the open page; `before` are the pages the history holds under it. */
async function open(address: string, variant: DeviceClass = 'mobile', before: string[] = []) {
  const { router } = renderInRouter(
    (outlet) => (
      <>
        <TopBar variant={variant} />
        {outlet}
      </>
    ),
    { paths: [...new Set(ROUTES)], entries: [...before, address] },
  )
  await screen.findByTestId('top-bar')
  return router
}

async function backFrom(address: string) {
  const router = await open(address)
  fireEvent.click(await screen.findByRole('button', { name: 'Назад' }))
  return router
}

beforeEach(async () => {
  role = 'ADMIN'
  isInstalled = false
  await loadCatalog('uk')
})

it('in the installed app the arrow leads out of the admin, not round', async () => {
  isInstalled = true
  const router = await open('/admin/contracts', 'mobile', ['/documents', '/admin'])
  const seen: string[] = []
  while (router.state.location.pathname !== '/documents' && seen.length < 6) {
    const { href } = router.history.location
    const at = router.history.location.state.__TSR_index
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    await waitFor(() =>
      expect([router.state.location.href, router.history.location.state.__TSR_index]).not.toEqual([
        href,
        at,
      ]),
    )
    seen.push(router.state.location.pathname)
  }
  expect(seen).toEqual(['/admin', '/admin', '/documents'])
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

describe('a section of the admin', () => {
  it.each([
    ['/admin/contracts', 'Контракти'],
    ['/admin/contracts/JUNIOR', 'Контракти'],
    ['/admin/company', 'Реквізити компанії'],
    ['/admin/tos', 'Умови використання'],
    ['/admin/tos/new', 'Умови використання'],
    ['/admin/login-as', 'Увійти як'],
    ['/admin/integrations', 'Інтеграції'],
    ['/admin/sources', 'Джерела вакансій'],
  ])('%s has its name «%s» and an arrow in the phone bar', async (address, name) => {
    await open(address)
    expect(screen.getByTestId('topbar-title')).toHaveTextContent(new RegExp(`^${name}$`))
    expect(screen.getByTestId('topbar-back')).toBeInTheDocument()
  })

  it.each(['/admin/contracts', '/admin/company', '/admin/sources'])(
    'opened directly, %s goes back to the list of sections',
    async (address) => {
      const router = await backFrom(address)
      await waitFor(() => expect(router.state.location.pathname).toBe('/admin'))
    },
  )

  it.each([
    ['/admin/contracts/HR', '/admin/contracts'],
    ['/admin/tos/new', '/admin/tos'],
    ['/admin/sources/7', '/admin/sources'],
  ])(
    'opened directly, %s goes to %s and then to the list of sections',
    async (address, section) => {
      const router = await open(address)
      for (const next of [section, '/admin']) {
        fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
        await waitFor(() => expect(router.state.location.pathname).toBe(next))
      }
    },
  )

  it('after the terms are published it goes to the list of sections, not to the editor', async () => {
    const router = await open('/admin/tos', 'mobile', ['/admin/tos/new'])
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'))
  })

  it('a page opened from its section goes back there by the history', async () => {
    const router = await open('/admin/contracts/HR', 'mobile', ['/admin/contracts'])
    const navigate = vi.spyOn(router, 'navigate')
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/contracts'))
    expect(navigate).not.toHaveBeenCalled()
  })

  it.each(['/admin', '/administration'])('%s is no section', async (address) => {
    await open(address)
    expect(screen.queryByTestId('topbar-back')).not.toBeInTheDocument()
  })

  // Each of these pages has its own link back there.
  it.each(['tablet', 'desktop'] as const)('has no arrow in the %s bar', async (variant) => {
    for (const address of ['/admin/contracts', '/admin/contracts/JUNIOR', '/admin/tos/new']) {
      await open(address, variant)
      expect(screen.getByTestId('top-bar')).toHaveTextContent('Адмін')
      expect(screen.queryByTestId('topbar-back')).not.toBeInTheDocument()
      cleanup()
    }
  })
})

// The admin is the exception; every other pushed page keeps its arrow on every width.
it.each(['mobile', 'tablet', 'desktop'] as const)(
  'a pushed page outside the admin has its arrow in the %s bar',
  async (variant) => {
    await open('/projects/7', variant)
    expect(screen.getByTestId('topbar-back')).toBeInTheDocument()
    expect(screen.getByTestId('top-bar')).toHaveTextContent('Проєкти')
  },
)
