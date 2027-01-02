/**
 * partner-accounts.spec.ts — manager-role plan PR 9b (`docs/design/partner-accounts.md`).
 *
 *  - ADMIN /stats: the partner accounts list (S1 removed the company account card); Details opens the
 *    drill-down sheet (by project / by period) with the late legacy rows (ADMIN only).
 *  - MANAGER /stats: the manager's own account only. Every `/api` request is recorded, and only
 *    `/finance/summary` plus the listed auth/nav calls may appear: the company-wide list and the
 *    company account are never requested.
 *  - A stale balance carries the approximate marker and the footnote.
 *  - MANAGER_PAYOUT in the create dialog warns about a negative balance; submit still posts the
 *    payout with the picked receiver.
 *
 * Mock-based: the API side (RBAC, figures) is proved by the PR 9a integration specs.
 */

import { test, expect, USERS, API_GLOB, API_RE, mockAuthAs } from './fixtures'
import type { MockUser } from './fixtures/mock-data'
import type { Locator, Page, Route } from '@playwright/test'
import { pickKind } from '../fixtures/pick-kind'

function jsonOk(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

const KOSTYA = 'a0000000-0000-4000-8000-0000000000e1'
const OLHA = 'a0000000-0000-4000-8000-0000000000e2'
const PROJECT = 'b0000000-0000-4000-8000-0000000000f1'

function account(over: Record<string, unknown> = {}) {
  return {
    userId: KOSTYA,
    displayName: 'Kostya Manager',
    legacy: 100,
    earned: 50,
    inHand: 30,
    balance: 120,
    negative: false,
    stale: false,
    archived: false,
    drilldown: [
      { projectId: PROJECT, projectName: 'Atlas Shop', periodMonth: '2026-12', earned: 30 },
      { projectId: null, projectName: null, periodMonth: '2027-01', earned: 20 },
    ],
    legacyBreakdown: { ownerHoldingUsd: 300, partnerHoldingUsd: 100, lateRowCount: 1 },
    lateLegacyRows: [
      {
        transactionId: 'c0000000-0000-4000-8000-0000000000a1',
        userId: KOSTYA,
        type: 'EXPENSE',
        periodMonth: '2026-11',
        txDate: '2026-12-03',
        amount: '15.00',
        currency: 'USD',
        usd: -15,
      },
    ],
    ...over,
  }
}

/** SO-R3-3: the widest row the table can get — a 7-digit negative in every amount, every badge. */
const WIDE_FORMER = account({
  userId: 'a0000000-0000-4000-8000-0000000000e3',
  displayName: 'Former Wide Manager',
  earned: -1234567.89,
  inHand: -1234567.89,
  balance: -1234567.89,
  negative: true,
  stale: true,
  archived: true,
  drilldown: [],
  lateLegacyRows: [],
})

const NEGATIVE_OLHA = account({
  userId: OLHA,
  displayName: 'Olha Manager',
  balance: -40,
  negative: true,
  drilldown: [],
  lateLegacyRows: [],
})

/** Everything /stats (ADMIN) reads besides the partner list; unmocked it 401s to /login. */
async function mockAdminStats(page: Page, summary: Record<string, unknown> = {}) {
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => jsonOk(r, []))
  await page.route(new RegExp(`${API_RE}/payout-requests(\\?.*)?$`), (r) => jsonOk(r, []))
  await page.route(`${API_GLOB}/users`, (r) => jsonOk(r, []))
  await page.route(new RegExp(`${API_RE}/finance/income-compliance(\\?.*)?$`), (r) =>
    jsonOk(r, {
      month: '2026-12',
      totals: {
        expectedProjects: 0,
        submittedProjects: 0,
        laggingReceivers: 0,
        completeReceivers: 0,
        pendingProjects: 0,
        accruedProjects: 0,
      },
      receivers: [],
    }),
  )
  await page.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
    jsonOk(r, {
      totalIncome: 10000,
      totalExpenses: 2000,
      totalSalaries: 3000,
      netBalance: 5000,
      adminBalances: [],
      dropBalances: [],
      monthly: [{ month: '2026-12', income: 6000, expenses: 1200, salaries: 1800, profit: 3000 }],
      ...summary,
    }),
  )
}

async function mockPartnerList(page: Page, accounts: unknown[]) {
  await page.route(new RegExp(`${API_RE}/finance/partner-accounts(\\?.*)?$`), (r) =>
    jsonOk(r, { accounts, owners: [], uncountedRows: [] }),
  )
}

/**
 * Every StatCard value under `root` that wraps, scrolls, leaves its card, rises into the icon's
 * row, or has the wrong size for its card. Measured after the web font swaps in (the fallback is
 * narrower, so an early read passed while Inter wrapped). Returns the value count and the font
 * sizes seen too: an empty selector result makes the checks vacuous.
 *
 * Size rule (StatCard container query, SO-R9-M-1), by the card's content box and the figure's
 * length: up to 15 chars 24px from 13rem (208px), 20px from 11rem (176px), 18px below; over 15
 * chars (stale `≈ ` prefix) 24px from 16rem (256px), 20px from 13rem, 18px below. Always a 32px
 * line (the skeleton reserves that height at every width). The expected size is derived from the
 * card's own fractional content width, as the container query sees it, never from the viewport.
 */
async function statValueProblems(page: Page, root: Locator) {
  await page.evaluate(() => document.fonts.ready)
  return root.evaluate((el) => {
    const values = [...el.querySelectorAll('[data-slot="stat-value"]')]
    const problems = values.flatMap((value) => {
      const card = value.closest('[data-slot="stat-card"]')!
      const icon = card.querySelector('[data-slot="stat-icon"]')
      const v = value.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const i = icon?.getBoundingClientRect()
      const style = getComputedStyle(value)
      // `line-height: normal` computes to the keyword, so parseFloat gives NaN and `>` is always false.
      const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2
      const out: string[] = []
      const label = value.textContent ?? ''
      if (value.scrollWidth > value.clientWidth)
        out.push(`${label}: scroll ${value.scrollWidth}>${value.clientWidth}`)
      if (v.height > lineHeight * 1.5) out.push(`${label}: wraps (${v.height}px)`)
      if (v.left < c.left || v.right > c.right) out.push(`${label}: outside card`)
      const range = document.createRange()
      range.selectNodeContents(value)
      const text = range.getBoundingClientRect()
      if (text.left < c.left || text.right > c.right)
        out.push(`${label}: text spills ${text.left}..${text.right} vs ${c.left}..${c.right}`)
      // The icon sits in the title row, so the value starts below the icon, never beside it.
      if (!i) out.push(`${label}: no icon`)
      else if (text.top < i.bottom)
        out.push(`${label}: text top ${text.top} < icon bottom ${i.bottom}`)
      const box = value.closest('[data-slot="stat-card"] > *')!
      const pad = getComputedStyle(box)
      const contentWidth =
        box.getBoundingClientRect().width -
        parseFloat(pad.paddingLeft) -
        parseFloat(pad.paddingRight) -
        parseFloat(pad.borderLeftWidth) -
        parseFloat(pad.borderRightWidth)
      const [big, mid] = label.length > 15 ? [256, 208] : [208, 176]
      const want = contentWidth >= big ? '24px' : contentWidth >= mid ? '20px' : '18px'
      if (style.fontSize !== want)
        out.push(`${label}: font ${style.fontSize}, want ${want} at content width ${contentWidth}`)
      if (style.lineHeight !== '32px') out.push(`${label}: line height ${style.lineHeight}`)
      return out
    })
    const sizes = [...new Set(values.map((v) => getComputedStyle(v).fontSize))].sort()
    return { count: values.length, problems, sizes }
  })
}

test.describe('Partner accounts — ADMIN /stats', () => {
  test('partner list; Details drills down by project and period, with late rows', async ({
    asAdmin,
  }) => {
    await mockAdminStats(asAdmin)
    await mockPartnerList(asAdmin, [account(), NEGATIVE_OLHA])

    await asAdmin.goto('/stats')

    // S1 (the company account removal task) removed the company account card from /stats.
    const section = asAdmin.getByTestId('stats-partner-accounts')
    await expect(section.getByTestId(`partner-account-row-${KOSTYA}`)).toBeVisible()
    await expect(section.getByTestId(`partner-account-balance-${KOSTYA}`)).toContainText(
      /\$120[.,]00/,
    )
    await expect(section.getByTestId(`partner-account-balance-${OLHA}`)).toContainText(
      /−\$40[.,]00/,
    )

    await section.getByTestId(`partner-account-details-${KOSTYA}`).click()
    const sheet = asAdmin.getByTestId('partner-account-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet).toContainText('Atlas Shop')
    await expect(sheet.getByTestId('partner-account-late-rows')).toBeVisible()

    await sheet.getByRole('radio').nth(1).click()
    await expect(sheet.getByRole('radio').nth(1)).toHaveAttribute('aria-checked', 'true')
    await expect(sheet).not.toContainText('Atlas Shop')
  })

  test('a stale balance is marked approximate', async ({ asAdmin }) => {
    await mockAdminStats(asAdmin)
    await mockPartnerList(asAdmin, [account({ stale: true })])

    await asAdmin.goto('/stats')

    const section = asAdmin.getByTestId('stats-partner-accounts')
    await expect(section.getByTestId(`partner-account-balance-${KOSTYA}`)).toContainText(
      /≈ \$120[.,]00/,
    )
    await expect(section.getByTestId(`partner-account-stale-${KOSTYA}`)).toBeVisible()
  })

  // QA-R2-L-1: at 768 / 1024 the trailing Details column sat behind a horizontal scroll.
  for (const width of [375, 768, 1024, 1280, 1440]) {
    test(`${width}px: the focused drill-down control is fully visible, no sideways scroll`, async ({
      asAdmin,
    }) => {
      await asAdmin.setViewportSize({ width, height: 900 })
      await mockAdminStats(asAdmin)
      await mockPartnerList(asAdmin, [account({ stale: true }), NEGATIVE_OLHA, WIDE_FORMER])

      await asAdmin.goto('/stats')

      // S1 (the company account removal task) removed the company account card from /stats.
      const section = asAdmin.getByTestId('stats-partner-accounts')
      await expect(section.getByTestId(`partner-account-balance-${OLHA}`)).toBeVisible()
      await expect(
        section.getByTestId(`partner-account-balance-${WIDE_FORMER.userId}`),
      ).toContainText(/1[\s,]?234[\s,]?567[.,]89/)
      for (const badge of ['archived', 'stale', 'negative'])
        await expect(
          section.getByTestId(`partner-account-${badge}-${WIDE_FORMER.userId}`),
        ).toBeVisible()
      for (const id of [KOSTYA, OLHA]) {
        const details = section.getByTestId(`partner-account-details-${id}`)
        // Re-focus on retry: a late layout shift above the section can move it after the first scroll.
        await expect(async () => {
          await details.focus()
          await expect(details).toBeFocused({ timeout: 1000 })
          await expect(details).toBeInViewport({ ratio: 1, timeout: 1000 })
        }).toPass({ timeout: 10_000 })
      }
      // No scroll container inside the section is wider than its box (the table fits).
      const sideways = await section.evaluate((root) =>
        [root, ...root.querySelectorAll('*')]
          .filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX))
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => `${el.tagName} ${el.scrollWidth}>${el.clientWidth}`),
      )
      expect(sideways).toEqual([])
      const pageScroll = await asAdmin.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(pageScroll).toBeLessThanOrEqual(0)
    })
  }

  // QA-R7-HIGH-1 / MED-2 / LOW-3, SO-R7-L-2: 8-digit company totals ran past the card at 320/375,
  // over the icon at 375 and 1440, with ~6px to spare in the 2-column grid at 640. The icon now
  // sits in the title row, so each value has the card's full width: one line, inside the card,
  // clear of the icon, no sideways page scroll.
  // SO-R8-L-1 / SO-R9-L-1: 1279 and 1280 straddle the switch to four columns. The value size
  // follows the card, not the viewport, so the expected size is derived per card in
  // `statValueProblems` and no per-viewport size is written down here.
  for (const width of [320, 375, 640, 768, 1024, 1279, 1280, 1440, 1920]) {
    test(`${width}px: 8-digit company totals stay on one line inside their stat cards`, async ({
      asAdmin,
    }) => {
      await asAdmin.setViewportSize({ width, height: 900 })
      await mockAdminStats(asAdmin, {
        totalIncome: 67985733,
        totalExpenses: 1509,
        totalSalaries: 4500,
        netBalance: -67979724,
        monthly: [
          { month: '2026-11', income: 83000, expenses: 0, salaries: 0, profit: 83000 },
          {
            month: '2026-12',
            income: 67902733,
            expenses: 1509,
            salaries: 4500,
            profit: -67896724,
          },
        ],
      })
      await mockPartnerList(asAdmin, [])

      await asAdmin.goto('/stats')

      const view = asAdmin.getByTestId('stats-page-admin')
      await expect(view.locator('[data-slot="stat-value"]').first()).toContainText(/67,985,733\.00/)
      const { count, problems, sizes } = await statValueProblems(asAdmin, view)
      expect(count).toBe(8)
      expect(problems).toEqual([])
      // One size for the four equal cards (the card width is the same), never a mix.
      expect(sizes).toHaveLength(1)
      // The chart holds its height (no second header line), and no scroll box of the page is
      // wider than itself: at 320-375 the chart once widened the one-column grid track. The
      // chart's own plot (300px floor) scrolls inside the chart on purpose, so it is left out.
      await expect(asAdmin.getByTestId('finance-chart')).toBeVisible()
      const chart = await asAdmin.getByTestId('finance-chart').boundingBox()
      // 354px is the height its skeleton reserves. From lg the chart stretches to the company card
      // beside it (same grid row), so it may be taller there, never shorter.
      expect(chart?.height).toBeGreaterThanOrEqual(354)
      expect(chart?.height).toBeLessThanOrEqual(width < 1024 ? 354 : Number.POSITIVE_INFINITY)
      const header = await asAdmin.getByTestId('finance-chart-header').boundingBox()
      expect(header?.height).toBe(28)
      const scrollers = await view.evaluate((root) =>
        [root, ...root.querySelectorAll('*')]
          .filter((el) => !el.closest('[data-testid="finance-chart"]'))
          .filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX))
          .map((el) => ({ el: el.tagName, sw: el.scrollWidth, cw: el.clientWidth })),
      )
      // The page's own scroll box is one of them, so the list is never vacuously empty.
      expect(scrollers.length).toBeGreaterThan(0)
      expect(scrollers.filter((b) => b.sw > b.cw + 1)).toEqual([])
      const pageScroll = await asAdmin.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(pageScroll).toBeLessThanOrEqual(0)

      // 521: the minus stands before the dollar sign, as in the partner accounts below.
      await expect(view.getByText('−$67,979,724.00', { exact: true })).toBeVisible()
      await expect(view).not.toContainText('$-')

      // 522: every y-axis label is drawn inside its fixed-width axis, for income and for a
      // negative profit; an SVG text that starts left of the axis is cut, not scrolled.
      const axis = asAdmin.getByTestId('finance-chart').locator('svg.recharts-surface').first()
      const cutLabels = () =>
        axis.evaluate((svg) => {
          const box = svg.getBoundingClientRect()
          const labels = [...svg.querySelectorAll('text')].map((el) => ({
            text: el.textContent ?? '',
            left: el.getBoundingClientRect().left - box.left,
          }))
          return { count: labels.length, cut: labels.filter((l) => l.left < 0) }
        })
      await expect(axis.locator('text').last()).toHaveText(/^\$[\d.]+M$/)
      const income = await cutLabels()
      expect(income.count).toBeGreaterThan(2)
      expect(income.cut).toEqual([])
      await asAdmin.getByTestId('finance-chart').getByRole('combobox').click()
      await asAdmin.getByRole('option', { name: /^(Прибуток|Profit)$/ }).click()
      await expect(axis.locator('text').first()).toHaveText(/^−\$[\d.]+M$/)
      const profit = await cutLabels()
      expect(profit.count).toBeGreaterThan(2)
      expect(profit.cut).toEqual([])
    })
  }

  // SO-R9-L-1: the size really comes from the container query. One card is resized across the
  // three steps; if the query stopped applying, the smallest and largest steps would not both show.
  test('the value size steps 18px / 20px / 24px with the card width', async ({ asAdmin }) => {
    await asAdmin.setViewportSize({ width: 1440, height: 900 })
    await mockAdminStats(asAdmin, { totalIncome: 67985733, netBalance: -67979724 })
    await mockPartnerList(asAdmin, [])
    await asAdmin.goto('/stats')
    const view = asAdmin.getByTestId('stats-page-admin')
    await expect(view.locator('[data-slot="stat-value"]').first()).toContainText(/67,985,733\.00/)
    await asAdmin.evaluate(() => document.fonts.ready)
    const seen: string[] = []
    for (const [rem, size] of [
      [10, '18px'],
      [15, '20px'],
      [20, '24px'],
    ] as const) {
      const got = await view.evaluate((el, width) => {
        const card = el.querySelector<HTMLElement>('[data-slot="stat-card"]')!
        card.style.width = `${width}rem`
        const value = card.querySelector('[data-slot="stat-value"]')!
        return { text: value.textContent ?? '', size: getComputedStyle(value).fontSize }
      }, rem)
      // A short figure (15 chars or fewer), so the short thresholds apply.
      expect(got.text.length).toBeLessThanOrEqual(15)
      seen.push(got.size)
      expect(got.size).toBe(size)
    }
    expect(seen).toEqual(['18px', '20px', '24px'])
  })

  // SO-R8-M-1: at 320 the chart title was cut to an ellipsis. It now wraps to at most two 14px
  // lines beside a narrower select, so the whole title is on screen and the header stays 28px
  // (the card keeps the 354px its skeleton reserves).
  for (const [locale, title] of [
    ['uk', 'Динаміка за місяцями'],
    ['en', 'Monthly trend'],
  ] as const) {
    test(`320px ${locale}: the chart title is shown in full and the chart keeps its height`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 900 })
      await mockAuthAs(page, { ...USERS.admin, locale } as unknown as MockUser)
      await mockAdminStats(page)
      await mockPartnerList(page, [])

      await page.goto('/stats')

      const titleEl = page.getByTestId('finance-chart-title')
      await expect(titleEl).toHaveText(title)
      await page.evaluate(() => document.fonts.ready)
      const geo = await page.getByTestId('finance-chart').evaluate((card) => {
        const header = card.querySelector('[data-testid="finance-chart-header"]')!
        const span = card.querySelector('[data-testid="finance-chart-title"]')!
        const range = document.createRange()
        range.selectNodeContents(span)
        const text = range.getBoundingClientRect()
        const h = header.getBoundingClientRect()
        const c = card.getBoundingClientRect()
        const select = header.querySelector('[role="combobox"]')!.getBoundingClientRect()
        return {
          card: c.height,
          header: h.height,
          title: span.getBoundingClientRect().height,
          clipped:
            span.scrollWidth > span.clientWidth ||
            getComputedStyle(span).textOverflow === 'ellipsis',
          // Inside the card and clear of the select. (Vertically the glyph boxes of a 14px
          // leading-none line overhang the 28px row by a pixel; the header height is the check.)
          textInside: text.left >= c.left && text.right <= select.left && select.right <= c.right,
        }
      })
      expect(geo).toEqual({
        card: 354,
        header: 28,
        title: geo.title,
        clipped: false,
        textInside: true,
      })
      expect(geo.title).toBeLessThanOrEqual(28)
    })
  }
})

/**
 * SO-6: the only API calls a MANAGER's /stats may make — the shell's auth/nav calls and the
 * manager's own summary. A new call (the company-wide list, the company account, anything else)
 * fails the test until it is listed here on purpose.
 */
const MANAGER_STATS_ALLOWED = [
  'GET /auth/me', // session
  'GET /finance/summary', // the manager's own partner account
  'GET /notifications', // header bell
  'GET /onboarding/status', // onboarding gate
  'GET /pending', // sidebar pending badge
  'GET /teams', // sidebar
].sort()

test.describe('Partner accounts — MANAGER /stats', () => {
  test("sees only the manager's own account; no other finance endpoint is requested", async ({
    page,
  }) => {
    await mockAuthAs(page, MANAGER)
    // Every API call the page makes, as `METHOD /path` (query string dropped).
    const requested = new Set<string>()
    page.on('request', (req) => {
      const { pathname } = new URL(req.url())
      if (pathname.startsWith('/api/')) requested.add(`${req.method()} ${pathname.slice(4)}`)
    })
    await page.route(new RegExp(`${API_RE}/finance/partner-accounts(\\?.*)?$`), (r) =>
      jsonOk(r, {}, 403),
    )
    await page.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
      jsonOk(r, {
        partnerAccount: account({
          userId: MANAGER.id,
          displayName: 'Manager User',
          lateLegacyRows: undefined,
        }),
      }),
    )

    await page.goto('/stats')

    await expect(page.getByTestId('stats-page-manager')).toBeVisible()
    await expect(page.getByTestId('manager-partner-balance')).toContainText(/\$120[.,]00/)
    await expect(page.getByTestId('stats-page-admin')).toHaveCount(0)
    await expect(page.getByTestId('partner-account-late-rows')).toHaveCount(0)
    await page.waitForLoadState('networkidle')
    expect([...requested].sort()).toEqual(MANAGER_STATS_ALLOWED)
  })

  // QA-R3-M-2: at 1024 the four cards sat in four columns, so an 8-digit amount ran under the icon,
  // wrapped its sign and spilled past the card. Owner 2026-12-12: the page keeps only the balance
  // card (half width from 1024). Its value, "≈ " prefix included, stays on one line,
  // inside its card, clear of the icon, with no sideways page scroll. Measured after the web font
  // swaps in (the fallback is narrower, so an early read passed while Inter wrapped).
  for (const width of [320, 375, 640, 768, 1024, 1280, 1440]) {
    test(`${width}px: 8-digit signed amounts stay on one line inside their stat cards`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockAuthAs(page, MANAGER)
      await page.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
        jsonOk(r, {
          partnerAccount: account({
            userId: MANAGER.id,
            displayName: 'Manager User',
            legacy: -12345678.9,
            earned: -12345678.9,
            inHand: 12345678.9,
            balance: -12345678.9,
            negative: true,
            stale: true,
            lateLegacyRows: undefined,
          }),
        }),
      )

      await page.goto('/stats')

      const view = page.getByTestId('stats-page-manager')
      await expect(page.getByTestId('manager-partner-balance')).toContainText(
        /12[\s,]?345[\s,]?678[.,]90/,
      )
      const { count, problems } = await statValueProblems(page, view)
      // An empty selector result would make the checks below vacuous.
      expect(count).toBe(1)
      expect(problems).toEqual([])
      const pageScroll = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(pageScroll).toBeLessThanOrEqual(0)
    })
  }
})

test.describe('Partner accounts — MANAGER_PAYOUT warning', () => {
  test('a negative manager balance warns; submit still posts the payout', async ({ asAdmin }) => {
    await asAdmin.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
      if (r.request().method() === 'POST') return jsonOk(r, {}, 201)
      return jsonOk(r, [])
    })
    await asAdmin.route(new RegExp(`${API_RE}/payout-requests(\\?.*)?$`), (r) => jsonOk(r, []))
    await asAdmin.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
      jsonOk(r, [
        { id: USERS.admin.id, displayName: USERS.admin.displayName, role: 'ADMIN' },
        { id: OLHA, displayName: 'Olha Manager', role: 'MANAGER' },
      ]),
    )
    await mockPartnerList(asAdmin, [NEGATIVE_OLHA])

    await asAdmin.goto('/finance')
    await asAdmin.getByTestId('finance-create-transaction-button').click()
    const dialog = asAdmin.getByTestId('create-transaction-dialog')
    await pickKind(dialog, 'manager_payout')
    await dialog.getByTestId('manager-payout-receiver-trigger').click()
    await asAdmin.getByRole('option', { name: 'Olha Manager' }).click()

    const warning = dialog.getByTestId('manager-payout-balance-warning')
    await expect(warning).toBeVisible()
    await expect(warning).toContainText('Olha Manager')
    await expect(warning).toContainText(/−\$40[.,]00/)
    await expect(dialog.getByTestId('create-transaction-submit')).toBeEnabled()

    // §7: a warning, never a block — submit still posts the payout to the picked manager.
    await asAdmin.route(`${API_GLOB}/transactions/manager-payout`, (r) => jsonOk(r, {}, 201))
    await dialog.getByTestId('amount-currency-amount-input').fill('25')
    await dialog.getByTestId('receipt-input-mode-url').click()
    await dialog.getByTestId('receipt-input-url-field').fill('https://example.com/receipt.png')
    const [payout] = await Promise.all([
      asAdmin.waitForRequest(
        (req) => req.method() === 'POST' && req.url().endsWith('/api/transactions/manager-payout'),
      ),
      dialog.getByTestId('create-transaction-submit').click(),
    ])
    // Backlog 529: the payout carries its idempotency key.
    expect(payout.postDataJSON()).toMatchObject({
      receiverId: OLHA,
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
  })
})
