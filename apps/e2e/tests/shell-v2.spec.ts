/**
 * Redesign v2, Task 0.9 — app shell v2 on the real stack (dev-login, seeded scratch DB).
 *
 * Per role and device class: every destination the role may open is reachable through the
 * chrome of that class (phone: tab bar or «Ще»; tablet: rail; desktop: sidebar), lands on its
 * route, and nothing overflows the viewport. The tab bar never covers the last row of a list.
 * The shell load issues no duplicate request, and a 375 ↔ 1440 switch issues none at all.
 *
 * The expected sets are the shell-v2 §1 table (labels = the uk catalog), not nav-model: the
 * spec checks the product against the approved design, the unit tests check nav-model against
 * route-access.
 *
 * Projects: chromium (375 / 768 / 1440 via `test.use`), webkit-iphone (phone tests only).
 * Run against scratch servers: PLAYWRIGHT_BASE_URL=http://localhost:3020
 * E2E_REAL_API_BASE=http://localhost:3021. Optional SHELL_SCREENSHOTS_DIR saves a frame per
 * role and class.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { loginViaApi } from './fixtures/api-helpers/auth'
import { SEED_EMAILS } from './fixtures/api-helpers/common'
import { recordNetwork, expectNoDuplicates, expectNoRequests } from '../fixtures/network-log'
import { settled } from '../fixtures/settled'
import { D, SHELL, type Dest } from '../fixtures/shell-destinations'

interface RoleCase {
  name: string
  email: string
  teamless?: boolean
  tabs: Dest[]
  more: Dest[]
}

// shell-v2 §1 (ACCOUNTANT is retired on main and has no case; MANAGER: manager-role.spec.ts).
const ROLES: RoleCase[] = [
  { name: 'ADMIN', email: SEED_EMAILS.admin, ...SHELL.ADMIN },
  { name: 'SENIOR', email: SEED_EMAILS.seniorA, ...SHELL.SENIOR },
  {
    name: 'SENIOR-teamless',
    email: SEED_EMAILS.seniorA,
    teamless: true,
    tabs: [D.dashboard, D.finance, D.team, D.documents],
    more: [D.pending],
  },
  { name: 'JUNIOR', email: SEED_EMAILS.juniorA, ...SHELL.JUNIOR },
  { name: 'HR', email: SEED_EMAILS.hrA, ...SHELL.HR },
  { name: 'DROP', email: 'marta.drop@cheekycheese.dev', ...SHELL.DROP },
]

const SHOTS = process.env['SHELL_SCREENSHOTS_DIR']

async function signIn(page: Page, role: RoleCase): Promise<void> {
  if (role.teamless) {
    // A teamless SENIOR: the seed has none, so the teams list answers empty for this session.
    await page.route('**/api/teams?**', (r) => r.fulfill({ json: [] }))
    await page.route('**/api/teams', (r) => r.fulfill({ json: [] }))
  }
  await loginViaApi(page, role.email)
}

async function expectNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
}

async function expectLanded(page: Page, dest: Dest): Promise<void> {
  // From 640 px /admin opens /admin/contracts; every other destination lands on its own path.
  await expect(page).toHaveURL((url) =>
    dest.path === '/' ? url.pathname === '/' : url.pathname.startsWith(dest.path),
  )
  await expect(page.locator('#app-content > *').first()).toBeVisible()
  await expectNoOverflow(page)
}

/** A settled frame of the role's first destination (never a half-loaded route). */
async function shoot(page: Page, name: string, dest: Dest, chrome: Locator): Promise<void> {
  if (!SHOTS) return
  // A fresh load: a page visited last may hold a dialog of its own open (HR job queue).
  await page.waitForLoadState('networkidle')
  await page.goto(dest.path).catch(() => page.goto(dest.path))
  await expect(chrome).toBeVisible()
  await expectLanded(page, dest)
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${SHOTS}/${name}-${test.info().project.name}.png` })
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// A tab or row name may carry a badge suffix («Чекають рішення, 3 нових»).
function named(label: string): RegExp {
  return new RegExp(`^${escape(label)}(, .*)?$`)
}

test.describe('shell v2 — phone (375)', () => {
  // Reduced motion: WebKit can call a row «stable» while the «Ще» sheet still slides in, and the
  // click then lands where the row no longer is, so nothing navigates and the sheet stays open.
  test.use({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    contextOptions: { reducedMotion: 'reduce' },
  })

  for (const role of ROLES) {
    test(`${role.name}: tab bar + «Ще» reach exactly the role's destinations`, async ({ page }) => {
      await signIn(page, role)
      await page.goto('/')
      const bar = page.getByRole('navigation', { name: 'Основна навігація' })
      await expect(bar).toBeVisible()
      await expect(bar.getByRole('link')).toHaveCount(4)

      for (const dest of role.tabs) {
        await bar.getByRole('link', { name: named(dest.label) }).click()
        await expectLanded(page, dest)
      }
      await shoot(page, `shell-375-${role.name}`, role.tabs[0]!, bar)

      const more = bar.getByRole('button', { name: /^Ще/ })
      await more.click()
      const sheet = page.getByTestId('more-sheet')
      await expect(sheet).toBeVisible()
      // Profile row + every hidden destination, nothing else.
      await expect(sheet.getByRole('link')).toHaveCount(role.more.length + 1)
      if (SHOTS && role.name === 'ADMIN') {
        await settled(page) // the sheet's open transition
        await page.screenshot({
          path: `${SHOTS}/shell-375-more-sheet-ADMIN-${test.info().project.name}.png`,
        })
      }
      for (const dest of role.more) {
        await expect(sheet.getByRole('link', { name: named(dest.label) })).toBeVisible()
      }
      for (const dest of role.more) {
        if (!(await sheet.isVisible())) await more.click()
        await sheet.getByRole('link', { name: named(dest.label) }).click()
        await expect(sheet).toBeHidden()
        await expectLanded(page, dest)
      }
    })
  }

  test('the tab bar never covers the last row of a long list', async ({ page }) => {
    await loginViaApi(page, SEED_EMAILS.admin)
    await page.goto('/finance')
    const bar = page.getByTestId('mobile-tab-bar')
    await expect(bar).toBeVisible()
    await expect(page.locator('#app-content > *').first()).toBeVisible()
    const { lastBottom, barTop } = await page.evaluate(() => {
      const content = document.getElementById('app-content')!
      // The scroller is the content container or the page's own scroller inside it.
      const scrollers = [content, ...content.querySelectorAll<HTMLElement>('*')].filter(
        (el) =>
          el.scrollHeight > el.clientHeight + 1 && getComputedStyle(el).overflowY !== 'visible',
      )
      for (const el of scrollers) el.scrollTop = el.scrollHeight
      const scroller = scrollers.at(-1) ?? content
      const last = scroller.lastElementChild ?? scroller
      return {
        lastBottom: last.getBoundingClientRect().bottom,
        barTop: document.querySelector('[data-testid="mobile-tab-bar"]')!.getBoundingClientRect()
          .top,
      }
    })
    expect(lastBottom).toBeLessThanOrEqual(barTop + 0.5)
  })
})

test.describe('shell v2 — tablet rail (768)', () => {
  test.use({ viewport: { width: 768, height: 1024 } })

  for (const role of ROLES) {
    test(`${role.name}: the rail reaches every destination`, async ({ page }, info) => {
      test.skip(info.project.name !== 'chromium', 'tablet runs in chromium only')
      await signIn(page, role)
      await page.goto('/')
      const rail = page.getByTestId('tablet-rail')
      await expect(rail).toBeVisible()
      await expect(page.getByTestId('mobile-tab-bar')).toHaveCount(0)
      const dests = [...role.tabs, ...role.more]
      // At 768 × 1024 every destination fits: no «Ще».
      await expect(rail.getByTestId('rail-more')).toHaveCount(0)
      await expect(rail.getByRole('navigation').getByRole('link')).toHaveCount(dests.length)
      for (const dest of dests) {
        await rail.getByRole('link', { name: named(dest.label) }).click()
        await expectLanded(page, dest)
      }
      await shoot(page, `shell-768-${role.name}`, role.tabs[0]!, rail)
    })
  }

  test('a short window moves the overflow into «Ще»', async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'tablet runs in chromium only')
    await page.setViewportSize({ width: 768, height: 600 })
    await loginViaApi(page, SEED_EMAILS.admin)
    await page.goto('/finance')
    const more = page.getByTestId('rail-more')
    await expect(more).toBeVisible()
    await more.click()
    const dialog = page.getByRole('dialog', { name: 'Ще' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('link', { name: named(D.jobQueue.label) }).click()
    await expectLanded(page, D.jobQueue)
  })
})

test.describe('shell v2 — desktop sidebar (1440)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const role of ROLES) {
    test(`${role.name}: the sidebar reaches every destination`, async ({ page }, info) => {
      test.skip(info.project.name !== 'chromium', 'desktop runs in chromium only')
      await signIn(page, role)
      await page.goto('/')
      const sidebar = page.getByTestId('desktop-sidebar')
      await expect(sidebar).toBeVisible()
      const nav = sidebar.getByRole('navigation', { name: 'Основна навігація' })
      const dests = [...role.tabs, ...role.more]
      await expect(nav.getByRole('link')).toHaveCount(dests.length)
      for (const dest of dests) {
        await nav.getByRole('link', { name: named(dest.label) }).click()
        await expectLanded(page, dest)
      }
      await shoot(page, `shell-1440-${role.name}`, role.tabs[0]!, nav)
    })
  }
})

test.describe('shell v2 — network', () => {
  for (const width of [375, 1440]) {
    test(`shell load at ${width} has no duplicate request`, async ({ page }, info) => {
      test.skip(info.project.name !== 'chromium', 'network check runs in chromium only')
      await page.setViewportSize({ width, height: 900 })
      await loginViaApi(page, SEED_EMAILS.admin)
      const log = recordNetwork(page)
      await page.goto('/finance')
      await expect(page.locator('#app-content > *').first()).toBeVisible()
      await page.waitForLoadState('networkidle')
      const summary = await log.stop()
      console.log(
        `[shell-v2] ${width}: ${summary.requests} requests, duplicates ${summary.duplicates.length}`,
      )
      expectNoDuplicates(summary)
    })
  }

  test('switching 375 ↔ 1440 issues no request', async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'network check runs in chromium only')
    await page.setViewportSize({ width: 375, height: 900 })
    await loginViaApi(page, SEED_EMAILS.admin)
    await page.goto('/finance')
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await page.waitForLoadState('networkidle')

    const log = recordNetwork(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByTestId('desktop-sidebar')).toBeVisible()
    await page.setViewportSize({ width: 375, height: 900 })
    await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
    await page.waitForTimeout(500) // let any refetch a remount would trigger go out
    const summary = await log.stop()
    console.log(`[shell-v2] switch: ${summary.requests} requests`)
    expectNoRequests(summary)
  })
})

/** Every page under /admin and the link of its section. */
const ADMIN_PAGES = [
  { path: '/admin/contracts', section: 'contracts' },
  { path: '/admin/contracts/hr', section: 'contracts' },
  { path: '/admin/company', section: 'company' },
  { path: '/admin/tos', section: 'tos' },
  { path: '/admin/tos/new', section: 'tos' },
  { path: '/admin/login-as', section: 'login-as' },
  { path: '/admin/integrations', section: 'integrations' },
  { path: '/admin/sources', section: 'sources' },
  // No such source: the page still opens inside the layout and says so.
  { path: '/admin/sources/00000000-0000-4000-8000-000000000000', section: 'sources' },
] as const

test.describe('admin sections', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'the shell tests above cover WebKit')
    await loginViaApi(page, SEED_EMAILS.admin)
  })

  for (const { path, section } of ADMIN_PAGES) {
    test(`${path} opens inside the layout on every width`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(path)
      const strip = page.getByTestId('admin-tabs-nav')
      const content = page.getByTestId('admin-content')
      for (const width of [1440, 1024, 768, 640]) {
        await page.setViewportSize({ width, height: 900 })
        const open = strip.locator('[aria-current="page"]')
        await expect(open).toHaveCount(1)
        await expect(open).toHaveAttribute('data-testid', `admin-templates-tab-${section}`)
        await expect(open).toBeInViewport({ ratio: 1 })
        await expect(page.getByTestId('topbar-back')).toHaveCount(0)
        const box = (await open.boundingBox())!
        expect(Math.round(box.height)).toBe(width >= 1024 ? 40 : 48)
        await expectNoOverflow(page)
      }
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 800 })
        await expect(strip).toHaveCount(0)
        await expect(page.getByTestId('topbar-back')).toBeVisible()
        const box = (await page.getByTestId('topbar-back').boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(44)
        await expectNoOverflow(page)
      }
      await expect(page).toHaveURL((url) => url.pathname === path)
      await expect(content.locator('*').first()).toBeVisible()
    })
  }

  test('the strip keeps every link in place from section to section', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/admin/contracts')
    const links = page.getByTestId('admin-tabs-nav').getByRole('link')
    await expect(links).toHaveCount(6)
    const boxes = async () =>
      Promise.all((await links.all()).map(async (link) => (await link.boundingBox())!))
    // A font that arrives between the two measurements changes the size by itself.
    await page.evaluate(() => document.fonts.ready.then(() => null))
    const before = await boxes()
    for (const section of ['company', 'tos', 'login-as', 'integrations', 'sources']) {
      await page.getByTestId(`admin-templates-tab-${section}`).click()
      await expect(page).toHaveURL(new RegExp(`/admin/${section}$`))
      await expect(page.getByTestId('admin-content').locator('h2').first()).toBeFocused()
      expect(await boxes()).toEqual(before)
    }
  })

  test('the phone list opens every section and takes you back', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.goto('/admin')
    const list = page.getByTestId('admin-hub')
    await expect(list.getByRole('link')).toHaveCount(6)
    await expect(page).toHaveURL(/\/admin$/)
    await expectNoOverflow(page)
    for (const section of ['contracts', 'tos', 'company', 'login-as', 'integrations', 'sources']) {
      const row = list.locator(`a[href="/admin/${section}"]`)
      expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(64)
      await row.click()
      await expect(page).toHaveURL(new RegExp(`/admin/${section}$`))
      await page.getByTestId('topbar-back').click()
      await expect(page.getByRole('heading', { level: 1, name: 'Адмін' })).toBeFocused()
    }
    // Turned sideways the list has no place: the first section opens.
    await page.setViewportSize({ width: 700, height: 375 })
    await expect(page).toHaveURL(/\/admin\/contracts$/)
  })

  test('a load and a section change ask once; a width change asks nothing', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const load = recordNetwork(page)
    await page.goto('/admin/company')
    await expect(page.getByTestId('company-details-form')).toBeVisible()
    await page.waitForLoadState('networkidle')
    await page.getByTestId('admin-templates-tab-login-as').click()
    await expect(
      page.getByTestId('admin-content').getByRole('heading', { level: 2, name: 'Увійти як' }),
    ).toBeVisible()
    // The heading is drawn before the page of the section, so the request of that page may still be
    // ahead; and `networkidle` does not wait here, this document has reached it once already.
    await expect(page.getByTestId(/^login-as-row-/).first()).toBeVisible()
    // Every navigation checks whose session it is: once for the load, once for the section.
    expect((await load.stop()).duplicates).toEqual([
      { key: expect.stringMatching(/^GET .*\/api\/auth\/me$/), count: 2 },
    ])

    const change = recordNetwork(page)
    await page.setViewportSize({ width: 375, height: 900 })
    await expect(page.getByTestId('topbar-back')).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByTestId('admin-tabs-nav')).toBeVisible()
    await page.waitForTimeout(500) // let any refetch a remount would trigger go out
    expectNoRequests(await change.stop())
  })
})
