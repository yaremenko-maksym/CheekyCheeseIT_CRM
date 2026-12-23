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
import { recordNetwork, expectNoDuplicates } from '../fixtures/network-log'
import { settled } from '../fixtures/settled'

interface Dest {
  label: string
  path: string
}

const D = {
  dashboard: { label: 'Дашборд', path: '/' },
  pending: { label: 'Чекають рішення', path: '/pending' },
  project: { label: 'Мій проєкт', path: '/project' },
  finance: { label: 'Фінанси', path: '/finance' },
  stats: { label: 'Статистика', path: '/stats' },
  users: { label: 'Користувачі', path: '/users' },
  team: { label: 'Команда', path: '/team' },
  projects: { label: 'Проєкти', path: '/projects' },
  interviews: { label: 'Співбесіди', path: '/interviews' },
  documents: { label: 'Документи', path: '/documents' },
  legend: { label: 'Легенда', path: '/legend' },
  vacancies: { label: 'Вакансії', path: '/vacancies' },
  jobQueue: { label: 'Черга зовнішніх вакансій', path: '/job-queue' },
  admin: { label: 'Адмін', path: '/admin' },
} satisfies Record<string, Dest>

interface RoleCase {
  name: string
  email: string
  teamless?: boolean
  tabs: Dest[]
  more: Dest[]
}

// shell-v2 §1 (ACCOUNTANT is retired on main and has no case).
const ROLES: RoleCase[] = [
  {
    name: 'ADMIN',
    email: SEED_EMAILS.admin,
    tabs: [D.finance, D.users, D.stats, D.admin],
    more: [
      D.dashboard,
      D.pending,
      D.team,
      D.projects,
      D.interviews,
      D.documents,
      D.vacancies,
      D.jobQueue,
    ],
  },
  {
    name: 'SENIOR',
    email: SEED_EMAILS.seniorA,
    tabs: [D.dashboard, D.finance, D.team, D.projects],
    more: [D.pending, D.interviews, D.documents],
  },
  {
    name: 'SENIOR-teamless',
    email: SEED_EMAILS.seniorA,
    teamless: true,
    tabs: [D.dashboard, D.finance, D.team, D.documents],
    more: [D.pending],
  },
  {
    name: 'JUNIOR',
    email: SEED_EMAILS.juniorA,
    tabs: [D.project, D.finance, D.legend, D.documents],
    more: [D.pending],
  },
  {
    name: 'HR',
    email: SEED_EMAILS.hrA,
    tabs: [D.dashboard, D.interviews, D.vacancies, D.team],
    more: [D.finance, D.pending, D.projects, D.documents, D.jobQueue],
  },
  {
    name: 'DROP',
    email: 'marta.drop@cheekycheese.dev',
    tabs: [D.dashboard, D.finance, D.documents, D.team],
    more: [D.pending],
  },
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
  // /admin redirects to /admin/contracts; every other destination lands on its own path.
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
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true })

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
    expect(summary.requests).toBe(0)
  })

  // Home shows several blocks fed by the same queries (the decisions panel, the transactions).
  for (const [role, email, hub] of [
    ['ADMIN', SEED_EMAILS.admin, 'admin-dashboard-hub'],
    ['SENIOR', SEED_EMAILS.seniorA, 'senior-dashboard-hub'],
    ['HR', SEED_EMAILS.hrA, 'hr-dashboard-hub'],
    ['DROP', 'marta.drop@cheekycheese.dev', 'drop-dashboard-hub'],
  ] as const) {
    test(`Home of ${role}: no duplicate request on load, none on 375 ↔ 1440`, async ({
      page,
    }, info) => {
      test.skip(info.project.name !== 'chromium', 'network check runs in chromium only')
      await page.setViewportSize({ width: 375, height: 900 })
      await loginViaApi(page, email)
      const load = recordNetwork(page)
      await page.goto('/')
      await expect(page.getByTestId(hub).locator('[data-slot="kpi-value"]').first()).toBeVisible()
      await page.waitForLoadState('networkidle')
      const loaded = await load.stop()
      expect(loaded.requests).toBeGreaterThan(0)
      expectNoDuplicates(loaded)

      const resize = recordNetwork(page)
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.getByTestId('desktop-sidebar')).toBeVisible()
      await page.setViewportSize({ width: 375, height: 900 })
      await expect(page.getByTestId('mobile-tab-bar')).toBeVisible()
      await page.waitForTimeout(500) // let any refetch a remount would trigger go out
      expect((await resize.stop()).requests).toBe(0)
    })
  }
})
