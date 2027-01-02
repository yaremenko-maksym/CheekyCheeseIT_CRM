/**
 * partner-accounts.spec.ts — manager-role plan PR 9b (`docs/design/partner-accounts.md`).
 *
 *  - ADMIN /stats: the partner accounts list (S1 removed the company account card); Details opens the
 *    drill-down sheet (by project / by period) with the late legacy rows (ADMIN only).
 *  - MANAGER /stats: the manager's own account only. Every `/api` request is recorded, and only
 *    `/finance/summary` plus the listed auth/nav calls may appear: the company-wide list and the
 *    company account are never requested.
 *  - A stale balance carries the approximate marker and the footnote.
 *  - ADMIN /stats as a screen (redesign v2, `docs/design/screens/stats/stats.md`): figures on one line
 *    at every width, nothing moves when data or a selection arrives, one request per dataset.
 *  - MANAGER_PAYOUT in the create dialog warns about a negative balance; submit still posts the
 *    payout with the picked receiver.
 *
 * Mock-based: the API side (RBAC, figures) is proved by the PR 9a integration specs.
 */

import { test, expect, USERS, API_GLOB, API_RE, mockAuthAs } from './fixtures'
import type { MockUser } from './fixtures/mock-data'
import type { Locator, Page, Route } from '@playwright/test'
import { brokenWords } from '../fixtures/broken-words'
import { figuresUnderLabels } from '../fixtures/figure-under-label'
import { recordNetwork, expectNoDuplicates } from '../fixtures/network-log'
import { jsonValid } from './fixtures/route-helpers'
import { partnerAccountsListSchema } from '../../../packages/shared/src/schemas/finance/partner-accounts'
import {
  financeSummarySchema,
  incomeComplianceOverviewSchema,
} from '../../../packages/shared/src/schemas/finance/reports'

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

const NO_COMPLIANCE = {
  month: '2026-12',
  totals: {
    expectedProjects: 0,
    submittedProjects: 0,
    laggingReceivers: 0,
    completeReceivers: 0,
    pendingProjects: 0,
    accruedProjects: 0,
  },
  receivers: [] as unknown[],
}

/** Everything /stats (ADMIN) reads besides the partner list; unmocked it 401s to /login. */
async function mockAdminStats(
  page: Page,
  summary: Record<string, unknown> = {},
  compliance: Record<string, unknown> = NO_COMPLIANCE,
) {
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => jsonOk(r, []))
  await page.route(new RegExp(`${API_RE}/payout-requests(\\?.*)?$`), (r) => jsonOk(r, []))
  await page.route(`${API_GLOB}/users`, (r) => jsonOk(r, []))
  await page.route(new RegExp(`${API_RE}/finance/income-compliance(\\?.*)?$`), (r) =>
    jsonValid(r, incomeComplianceOverviewSchema, compliance),
  )
  await page.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
    jsonValid(r, financeSummarySchema, {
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

async function mockPartnerList(page: Page, accounts: unknown[], uncountedRows: unknown[] = []) {
  await page.route(new RegExp(`${API_RE}/finance/partner-accounts(\\?.*)?$`), (r) =>
    jsonValid(r, partnerAccountsListSchema, { accounts, owners: [], uncountedRows }),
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
 * chars (7 digits and more) 24px from 18rem (288px), 20px from 15rem (240px), 18px below. Always a 32px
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
      const [big, mid] = label.length > 15 ? [288, 240] : [208, 176]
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
      /120[.,]00\sUSD/,
    )
    await expect(section.getByTestId(`partner-account-balance-${OLHA}`)).toContainText(
      /−40[.,]00\sUSD/,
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

  for (const width of [320, 340, 359, 375])
    test(`${width}px: a name breaks only between its words, the balance ends with the figures`, async ({
      asAdmin,
    }) => {
      await asAdmin.setViewportSize({ width, height: 900 })
      await mockAdminStats(asAdmin)
      await mockPartnerList(asAdmin, [
        account(),
        account({ userId: OLHA, displayName: 'Oleksandra Kostenko', balance: 1234567.89 }),
      ])
      await asAdmin.goto('/stats')
      const section = asAdmin.getByTestId('stats-partner-accounts')
      for (const id of [KOSTYA, OLHA]) {
        const card = section.getByTestId(`partner-account-row-${id}`)
        await expect(card).toBeVisible()
        await asAdmin.evaluate(() => document.fonts.ready)
        expect(await brokenWords(card.getByRole('heading'))).toEqual([])
        expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
        // Beside the name or under it, the balance ends where the figures below it end.
        const right = async (part: Locator) => {
          const box = (await part.boundingBox())!
          return Math.round(box.x + box.width)
        }
        expect(await right(card.getByTestId(`partner-account-balance-${id}`))).toBe(
          await right(card.locator('dl')),
        )
      }
    })

  for (const width of [320, 375, 768, 1024, 1280, 1440, 1920])
    test(`${width}px: the entries that no figure counts stay inside the card, all of them on request`, async ({
      asAdmin,
    }) => {
      await asAdmin.setViewportSize({ width, height: 900 })
      await mockAdminStats(asAdmin)
      const uncounted = [1, 2, 3, 4, 5, 6].map((n) => ({
        transactionId: `a0000000-0000-4000-8000-0000000002${n}0`,
        type: 'EXPENSE',
        managerId: KOSTYA,
        projectName: n === 1 ? 'Invented project with a name that needs a second line' : `P${n}`,
        periodMonth: '2026-12',
        amount: '1234567.890000',
        currency: 'USD',
        reason: 'NO_MANAGER_SHARE',
      }))
      await mockPartnerList(asAdmin, [account()], uncounted)
      await asAdmin.goto('/stats')
      const block = asAdmin.getByTestId('partner-accounts-uncounted-rows')
      await expect(block.getByRole('listitem')).toHaveCount(5)
      const all = block.getByRole('button')
      expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36)
      await all.click()
      await expect(block.getByRole('listitem')).toHaveCount(6)
      await asAdmin.evaluate(() => document.fonts.ready)
      const outside = await block.evaluate((el) => {
        const right = el.getBoundingClientRect().right
        return [...el.querySelectorAll('*')].filter(
          (x) => x.getBoundingClientRect().right > right + 0.5,
        ).length
      })
      expect(outside).toBe(0)
    })

  test('a stale balance is marked approximate', async ({ asAdmin }) => {
    await mockAdminStats(asAdmin)
    await mockPartnerList(asAdmin, [account({ stale: true })])

    await asAdmin.goto('/stats')

    const section = asAdmin.getByTestId('stats-partner-accounts')
    await expect(section.getByTestId(`partner-account-balance-${KOSTYA}`)).toContainText(
      /≈ 120[.,]00\sUSD/,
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
})

/** Fourteen months; June 2026 is a loss. Invented figures. */
const MONTHLY = [
  [14000, 4800, 6000],
  [15900, 5200, 6800],
  [14000, 4800, 6000],
  [16500, 5200, 6500],
  [17200, 4900, 6600],
  [18900, 5100, 6700],
  [16300, 5100, 6700],
  [19500, 5700, 6800],
  [12900, 7100, 6900],
  [17700, 5500, 6900],
  [20200, 6000, 7100],
  [18500, 5700, 7100],
  [21300, 6100, 7400],
  [19600, 5700, 7400],
].map(([income, expenses, salaries], i) => ({
  month: new Date(Date.UTC(2025, 9 + i, 1)).toISOString().slice(0, 7),
  income: income!,
  expenses: expenses!,
  salaries: salaries!,
  profit: income! - expenses! - salaries!,
}))

const RECEIVER = 'a0000000-0000-4000-8000-0000000000f1'
const COMPLIANCE = {
  month: '2026-11',
  totals: {
    ...NO_COMPLIANCE.totals,
    expectedProjects: 4,
    submittedProjects: 2,
    laggingReceivers: 1,
  },
  receivers: [
    {
      userId: RECEIVER,
      displayName: 'Олександра Довгоімененко-Приклад',
      role: 'ADMIN_SENIOR',
      expected: 2,
      submitted: 0,
      pendingCount: 1,
      accruedCount: 1,
      missingProjects: [
        {
          projectId: PROJECT,
          name: 'Альфа Сервіс',
          companyName: 'Приклад ТОВ',
          submitted: false,
          pendingValidation: false,
          accrued: true,
        },
      ],
    },
    {
      userId: 'a0000000-0000-4000-8000-0000000000f2',
      displayName: 'Марта Демо',
      role: 'SENIOR',
      expected: 2,
      submitted: 2,
      pendingCount: 0,
      accruedCount: 0,
      missingProjects: [],
    },
  ],
}

const WIDTHS = [320, 375, 640, 768, 1024, 1279, 1280, 1440, 1920]

async function openStats(
  page: Page,
  width: number,
  summary: Record<string, unknown> = { monthly: MONTHLY },
  compliance = COMPLIANCE,
) {
  await page.setViewportSize({ width, height: 900 })
  await mockAdminStats(page, summary, compliance)
  await mockPartnerList(page, [account()])
  await page.goto('/stats')
  const view = page.getByTestId('stats-page-admin')
  await expect(view.getByTestId('finance-chart-plot').locator('svg.recharts-surface')).toBeVisible()
  await expect(view.getByTestId(`compliance-row-${RECEIVER}`)).toBeVisible()
  await expect(view.getByTestId(`partner-account-row-${KOSTYA}`)).toBeVisible()
  // The fallback font is narrower: an early read passed while Inter wrapped.
  await page.evaluate(() => document.fonts.ready)
  return view
}

/** Every query of the screen again: the network comes back after the data went stale (one minute). */
async function refetchStats(page: Page) {
  await page.clock.fastForward('02:00')
  await page.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
}

/** Every scroll box wider than itself, the page included. */
function sidewaysScrollers(view: Locator) {
  return view.evaluate((root) =>
    [document.documentElement, root, ...root.querySelectorAll('*')]
      .filter(
        (el) =>
          el === document.documentElement ||
          ['auto', 'scroll'].includes(getComputedStyle(el).overflowX),
      )
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName} ${el.scrollWidth}>${el.clientWidth}`),
  )
}

test.describe('Statistics — ADMIN /stats screen', () => {
  for (const locale of ['uk', 'en'] as const)
    for (const width of [320, 360, 375])
      test(`${width}px, ${locale}: names in the income control break only between words`, async ({
        page,
      }) => {
        await mockAuthAs(page, { ...USERS.admin, locale })
        const names = ['Nazar Ponomarenko', 'Sofia Bondarenko']
        const view = await openStats(page, width, undefined, {
          ...COMPLIANCE,
          receivers: COMPLIANCE.receivers.map((r, i) => ({ ...r, displayName: names[i]! })),
        })
        expect(await brokenWords(view.getByTestId('compliance-list'))).toEqual([])
      })

  for (const width of [768, 1440])
    test(`${width}px: every figure stands under its label, the counts too`, async ({ asAdmin }) => {
      const view = await openStats(asAdmin, width)
      for (const id of ['compliance-kpis', 'stats-kpis-all-time']) {
        await expect(view.getByTestId(id)).toBeVisible()
        // `Set`: at least one tile, and every one of them
        expect(new Set(await figuresUnderLabels(view.getByTestId(id))), id).toEqual(new Set([true]))
      }
    })

  // The value of one bar may not be missing: it was always the highest one.
  for (const width of [375, 768, 1024, 1440])
    test(`${width}px, all months: every bar has its value, or none has`, async ({ asAdmin }) => {
      // A best month of two digits: its label is the longest one.
      const monthly = MONTHLY.map((m, i) =>
        i === 3 ? { ...m, income: m.income + 10_000, profit: m.profit + 10_000 } : m,
      )
      const view = await openStats(asAdmin, width, { monthly })
      const plot = view.getByTestId('finance-chart-plot')
      await view.getByRole('radio', { name: 'Усі', exact: true }).click()
      await expect(plot.locator('.recharts-bar-rectangle')).toHaveCount(MONTHLY.length)
      const labels = await plot.locator('.recharts-bar-rectangle text').count()
      expect(labels).toBe(width < 768 ? 0 : MONTHLY.length)
    })

  for (const width of WIDTHS) {
    test(`${width}px: 8-digit figures stay on one line inside their boxes`, async ({ asAdmin }) => {
      const view = await openStats(asAdmin, width, {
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
      // The shared money format everywhere: no dollar sign, a U+2212 minus.
      await expect(view.getByText('−67 979 724,00 USD', { exact: true })).toBeVisible()
      await expect(view).not.toContainText('$')

      const figures = await view.evaluate((root) =>
        [...root.querySelectorAll('[data-slot="kpi-value"]')].map((value) => {
          const tile = value.closest('[data-slot="kpi"]')!.getBoundingClientRect()
          const label = value.previousElementSibling!.getBoundingClientRect()
          const range = document.createRange()
          range.selectNodeContents(value)
          const text = range.getBoundingClientRect()
          const line = parseFloat(getComputedStyle(value).lineHeight)
          return {
            text: value.textContent,
            oneLine: text.height <= line * 1.5,
            inside: text.left >= tile.left && text.right <= tile.right,
            clearOfLabel: text.left >= label.right || text.top >= label.top + 10,
          }
        }),
      )
      expect(figures).toHaveLength(12)
      for (const f of figures)
        expect(f).toEqual({ text: f.text, oneLine: true, inside: true, clearOfLabel: true })

      // Every y-axis label is drawn inside its fixed-width axis; an SVG text that starts left of
      // the axis is cut, not scrolled.
      const plot = view.getByTestId('finance-chart-plot')
      const cutLabels = () =>
        plot.evaluate((el) => {
          const left = el.getBoundingClientRect().left
          const labels = [...el.querySelectorAll('.recharts-yAxis-tick-labels tspan')]
          return {
            count: labels.length,
            cut: labels.filter((t) => t.getBoundingClientRect().left < left).length,
          }
        })
      await expect(plot.getByText('−60', { exact: true })).toBeVisible()
      await expect(view.getByTestId('finance-chart-legend')).toContainText('млн USD')
      for (const metric of ['income', 'profit']) {
        await view.getByTestId(`finance-chart-metric-${metric}`).click()
        const axis = await cutLabels()
        expect(axis.count).toBeGreaterThan(2)
        expect(axis.cut).toBe(0)
      }

      // The month grid keeps an 8-digit loss beside its label, and the plot below stays in its place.
      const plotTop = () => plot.evaluate((el) => (el as HTMLElement).offsetTop)
      const rest = await plotTop()
      await plot.focus()
      await asAdmin.keyboard.press('ArrowLeft')
      const slot = view.getByTestId('finance-chart-slot')
      await expect(slot).toContainText('−67 896 724,00 USD')
      const spill = await slot.evaluate(
        (el) =>
          [el, ...el.querySelectorAll('dl > div')].filter((r) => r.scrollWidth > r.clientWidth + 1)
            .length,
      )
      expect(spill).toBe(0)
      expect(await plotTop()).toBe(rest)
      expect(await sidewaysScrollers(view)).toEqual([])
    })
  }

  for (const width of [320, 768, 1024, 1440]) {
    test(`${width}px: nothing moves when the figures, the month or the metric arrive`, async ({
      asAdmin,
    }) => {
      const blocks = () =>
        asAdmin.getByTestId('stats-page-admin').evaluate((root) =>
          [
            'stats-kpis-all-time',
            'finance-chart',
            'finance-chart-plot',
            'stats-kpis-months',
            'compliance-kpis',
          ].map((id) => {
            const box = root.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
            // Against the page body: the focus on the chart may scroll it into view.
            const from = root.querySelector('[data-testid="stats-body"]')!.getBoundingClientRect()
            // From 1440 px the partner accounts stand beside the chart, so nothing under the
            // chart depends on them; below, they push what follows and are measured by themselves.
            return { id, top: Math.round(box.top - from.top), height: Math.round(box.height) }
          }),
        )
      let release = () => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      await asAdmin.setViewportSize({ width, height: 900 })
      await mockAdminStats(asAdmin, {}, COMPLIANCE)
      await mockPartnerList(asAdmin, [account()])
      await asAdmin.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), async (r) => {
        await held
        await jsonValid(r, financeSummarySchema, {
          totalIncome: 241600,
          totalExpenses: 73900,
          totalSalaries: 95200,
          netBalance: 72500,
          adminBalances: [],
          dropBalances: [],
          monthly: MONTHLY,
        })
      })
      await asAdmin.goto('/stats')
      const view = asAdmin.getByTestId('stats-page-admin')
      await expect(view.getByTestId(`partner-account-row-${KOSTYA}`)).toBeVisible()
      await expect(view.getByTestId(`compliance-row-${RECEIVER}`)).toBeVisible()
      await expect(view.locator('[data-slot="value-skeleton"]').first()).toBeVisible()
      await asAdmin.evaluate(() => document.fonts.ready)
      const loading = await blocks()

      release()
      const plot = view.getByTestId('finance-chart-plot')
      await expect(plot.locator('svg.recharts-surface')).toBeVisible()
      expect(await blocks()).toEqual(loading)

      await plot.focus()
      await asAdmin.keyboard.press('ArrowLeft')
      await expect(view.getByTestId('finance-chart-slot')).toContainText('19 600,00 USD')
      expect(await blocks()).toEqual(loading)

      await view.getByTestId('finance-chart-metric-expenses').click()
      await expect(view.getByTestId('finance-chart-total')).toHaveText('66 900,00 USD')
      expect(await blocks()).toEqual(loading)
    })
  }

  test('a press on a bar opens its month; the steppers, the second press and Escape work', async ({
    asAdmin,
  }) => {
    const view = await openStats(asAdmin, 1440)
    const slot = view.getByTestId('finance-chart-slot')
    const bar = view.getByTestId('finance-chart-plot').locator('.recharts-bar-rectangle').nth(10)
    // The eleventh of twelve bars: October 2026.
    await bar.click()
    await expect(slot).toContainText('21 300,00 USD')
    await expect(slot).toContainText('+7 800,00 USD')
    await view.getByRole('button', { name: 'Наступний місяць' }).click()
    await expect(slot).toContainText('19 600,00 USD')
    await view.getByRole('button', { name: 'Попередній місяць' }).click()
    await expect(slot).toContainText('21 300,00 USD')
    await bar.click()
    await expect(slot).not.toContainText('USD')
    await bar.click()
    await expect(slot).toContainText('21 300,00 USD')
    await view.getByTestId('finance-chart-plot').focus()
    await asAdmin.keyboard.press('Escape')
    await expect(slot).not.toContainText('USD')
  })

  for (const width of [320, 375, 768]) {
    test(`${width}px: every control is at least 44 px`, async ({ asAdmin }) => {
      const view = await openStats(asAdmin, width)
      await view.getByTestId('finance-chart-plot').focus()
      await asAdmin.keyboard.press('ArrowLeft')
      await view.getByTestId(`compliance-toggle-${RECEIVER}`).click()
      await expect(view.getByTestId(`compliance-detail-${RECEIVER}`)).toBeVisible()
      const small = await view.evaluate((root) =>
        [...root.querySelectorAll('button')]
          // The drill-down name button and the balance hint belong to the partner accounts table.
          .filter((el) => !el.closest('[data-testid="stats-partner-accounts"]'))
          .map((el) => ({ el, box: el.getBoundingClientRect() }))
          .filter(({ box }) => box.width < 44 || box.height < 44)
          .map(({ el, box }) => `${el.getAttribute('aria-label')} ${box.width}x${box.height}`),
      )
      expect(small).toEqual([])
      expect(await sidewaysScrollers(view)).toEqual([])
    })
  }

  test('on a phone the steppers stand at rest: the first press opens the newest month in place', async ({
    asAdmin,
  }) => {
    const view = await openStats(asAdmin, 375)
    const next = view.getByRole('button', { name: 'Наступний місяць' })
    const prev = view.getByRole('button', { name: 'Попередній місяць' })
    const places = async () => [await prev.boundingBox(), await next.boundingBox()]
    await expect(view.getByTestId('finance-chart-slot')).not.toContainText('USD')
    const rest = await places()
    for (const box of rest) expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44)
    await prev.click()
    await expect(view.getByTestId('finance-chart-slot')).toContainText('19 600,00 USD')
    expect(await places()).toEqual(rest)
    // Two thirds of a wide screen give a bar more than 44 px: the bars are the way in there.
    await asAdmin.keyboard.press('Escape')
    await asAdmin.setViewportSize({ width: 1440, height: 900 })
    await view.getByTestId('finance-chart-period-6').click()
    await view.getByTestId('finance-chart-plot').focus()
    await asAdmin.keyboard.press('Escape')
    await expect(next).toHaveCount(0)
  })

  for (const width of [320, 1440]) {
    test(`${width}px: a failed refresh keeps every figure in its place and offers a retry`, async ({
      asAdmin,
    }) => {
      await asAdmin.clock.install()
      const view = await openStats(asAdmin, width)
      let broken = true
      await asAdmin.route(
        new RegExp(`${API_RE}/finance/(summary|partner-accounts|income-compliance)$`),
        (r) => (broken ? jsonOk(r, {}, 500) : r.fallback()),
      )
      // From the top of the scrolled content: a press on a button below the fold scrolls the page.
      const places = () =>
        view.evaluate((root) => {
          const body = root.querySelector('[data-testid="stats-body"]')!
          const start = body.getBoundingClientRect().top
          return [
            ...root.querySelectorAll(
              '[data-slot="kpi-value"], [data-testid^="partner-account-row"], [data-testid^="compliance-row"]',
            ),
          ].map((el) => {
            const { top, left, height } = el.getBoundingClientRect()
            return [el.textContent, Math.round(top - start), Math.round(left), Math.round(height)]
          })
        })
      const before = await places()
      expect(before.length).toBeGreaterThan(12)
      await refetchStats(asAdmin)
      const ids = ['stats-stale', 'partner-accounts-stale', 'income-compliance-stale']
      for (const id of ids) await expect(view.getByTestId(id)).toBeVisible({ timeout: 15_000 })
      expect(await places()).toEqual(before)
      expect(await sidewaysScrollers(view)).toEqual([])
      broken = false
      for (const id of ids) {
        await view.getByTestId(`${id}-retry`).click()
        await expect(view.getByTestId(id)).toHaveCount(0)
      }
      expect(await places()).toEqual(before)
    })
  }

  test('no duplicate requests on load and primary action', async ({ asAdmin }) => {
    const log = recordNetwork(asAdmin)
    const view = await openStats(asAdmin, 1440)
    await view.getByTestId('finance-chart-period-all').click()
    await expect(view.getByTestId('finance-chart-total')).toHaveText('+70 700,00 USD')
    await view.getByTestId('finance-chart-metric-income').click()
    await view.getByTestId(`compliance-toggle-${RECEIVER}`).click()
    await asAdmin.waitForLoadState('networkidle')
    const summary = await log.stop()
    expect(summary.requests).toBeGreaterThan(0)
    expectNoDuplicates(summary)
  })

  test('breakpoint change does not refetch and keeps the state', async ({ asAdmin }) => {
    const view = await openStats(asAdmin, 375)
    await view.getByTestId('finance-chart-period-6').click()
    await view.getByTestId(`compliance-toggle-${RECEIVER}`).click()
    await asAdmin.waitForLoadState('networkidle')
    const requested: string[] = []
    asAdmin.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/')) requested.push(req.url())
    })
    for (const width of [768, 1440, 375]) {
      await asAdmin.setViewportSize({ width, height: 900 })
      await expect(view.getByTestId(`compliance-detail-${RECEIVER}`)).toBeVisible()
      await expect(view.getByTestId('finance-chart-period-6')).toBeChecked()
    }
    await asAdmin.waitForLoadState('networkidle')
    expect(requested).toEqual([])
  })

  test('a failed summary is one alert; the retry brings the page', async ({ asAdmin }) => {
    await mockAdminStats(asAdmin, { monthly: MONTHLY }, COMPLIANCE)
    await mockPartnerList(asAdmin, [account()])
    let broken = true
    await asAdmin.route(new RegExp(`${API_RE}/finance/summary(\\?.*)?$`), (r) =>
      broken
        ? r.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' })
        : r.fallback(),
    )
    await asAdmin.goto('/stats')
    const view = asAdmin.getByTestId('stats-page-admin')
    await expect(view.getByTestId('stats-error')).toBeVisible()
    await expect(view.getByTestId('stats-kpis-all-time')).toHaveCount(0)
    broken = false
    await view.getByTestId('stats-retry').click()
    await expect(view.getByTestId('stats-kpis-all-time')).toContainText('10 000,00 USD')
    await expect(view.getByTestId('stats-error')).toHaveCount(0)
  })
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
    await expect(page.getByTestId('manager-partner-balance')).toContainText(/120[.,]00\sUSD/)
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
        /12[\s,]?345[\s,]?678[.,]90\sUSD/,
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
    await dialog.getByTestId('create-transaction-type-manager_payout').click()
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
