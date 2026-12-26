/**
 * drop-routing-hub.spec.ts — E2E coverage for Drop phase 2+3 surfaces.
 *
 * PR #189 adds two new DROP-only pages:
 *   1. /routing  — old URL, now permanently redirects to /crm (root).
 *   2. /finance  — DropFinancePage (rendered when user.role === 'DROP')
 *
 * Dashboard consolidation: the role-dispatch dashboard moved from /dashboard
 * (now DELETED) to the CRM root `/` (index.tsx).
 *   - resolveRoleHome('DROP') === '/'
 *   - /crm root renders DropDashboard for DROP (index.tsx role-branch)
 *   - /routing permanently redirects to /crm (beforeLoad throw redirect)
 *
 * Coverage:
 *   A. Hub render: `drop-dashboard-hub` root, four KPI cards, summary values, error card.
 *   B. Hub with data: «in progress» panel — empty state, create-payout / pay CTAs.
 *   C. Finance cabinet: DropFinancePage root testid, balance summary,
 *      incomes table, payments history.
 *   D. Navigation: DROP sidebar 6 items, click Финансы → finance, click Профиль → profile.
 *   E. RBAC: non-DROP cannot reach /routing (redirected to own home).
 *   F. Redirect: /routing → /crm (permanent redirect).
 *
 * All tests are mock-based (LIFO route registration). Source of truth:
 *   apps/web/app/lib/route-access.ts + routing.tsx + DropFinancePage.tsx
 *   on feature branch (NOT live :3001).
 *
 * API mock URL note (task-e2e-origin-agnostic): route mocks match on the
 * `/api/...` PATH only, regardless of origin — see fixtures.ts's `API_GLOB`
 * (string routes) / `API_RE` (RegExp routes) comment for the rationale. This
 * file used to derive an absolute origin from `PLAYWRIGHT_BASE_URL` (falling
 * back to a hardcoded `http://localhost:3000`) — that only matched when the
 * browser's actual `/api/*` requests happened to go through the same-origin
 * proxy (local `vite preview`); it silently stopped matching in the CI mode
 * where `VITE_API_URL` is baked to an absolute `http://localhost:3001/api` at
 * build time, since then the request origin has nothing to do with
 * `PLAYWRIGHT_BASE_URL`.
 */

import type { Locator, Page, Route } from '@playwright/test'
import { test, expect, mockAuthAs, USERS, API_GLOB, API_RE } from './fixtures'
import { PROJECTS } from './fixtures/mock-data'
import { MOCK_TRANSACTION } from './fixtures/mock-routes-finance'
import { jsonValid } from './fixtures/route-helpers'
import { adminSummarySchema } from '../../../packages/shared/src/schemas/admin'
import { dropProjectDtoSchema } from '../../../packages/shared/src/schemas/finance/reports'
import { pendingResponseSchema } from '../../../packages/shared/src/schemas/pending'
import { projectSchema } from '../../../packages/shared/src/schemas/projects'
import { transactionSchema } from '../../../packages/shared/src/schemas/finance/transaction'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { brokenWords } from '../fixtures/broken-words'
import { figuresUnderLabels } from '../fixtures/figure-under-label'
import { settled } from '../fixtures/settled'

// CRM root, anchored on the WHOLE url — matches `/` (and `/?x`) but NOT `/team` etc.
// (a bare `/\/?$/` matches EVERY url, so it asserted nothing).
const CRM_ROOT = /^https?:\/\/[^/]+\/?(\?.*)?$/

// ── Fixture data for DROP-specific API endpoints ───────────────────────────────

/**
 * DropSelfSummaryDto with non-zero values to verify rendering.
 * task-drop-sees-own-obligations: pendingObligationAmount/Count are now
 * required fields — omitting them would fail the FE's Zod `.parse()` and
 * surface as a silent error state instead of the expected rendered data.
 */
const DROP_SUMMARY = {
  balance: 1250.5,
  dropSharePercent: 7,
  pendingIncomesCount: 3,
  debtToCompany: 430.0,
  pendingObligationAmount: 800.48,
  pendingObligationCount: 2,
}

// ── UUID constants for fixture ids (Zod schemas require z.string().uuid()) ─────

/** income ids used across multiple fixture objects — keep in sync with testids below */
const INCOME_V1_ID = 'b1000000-0000-4000-8000-000000000001'
const INCOME_P1_ID = 'b1000000-0000-4000-8000-000000000003'
const INCOME_PAID1_ID = 'b1000000-0000-4000-8000-000000000004'
/** The answer of a server that broke down: no schema describes it. */
const serverFails = (route: Route) =>
  route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' })

const PROJ1_ID = 'b2000000-0000-4000-8000-000000000001'

/** A project that waits for the decision of the viewer. */
const decision = (id: string) => ({
  kind: 'PROJECT_APPROVAL',
  titleKind: 'PROJECT_APPROVAL',
  titleParams: { projectName: 'Atlas Shop' },
  subjectType: 'PROJECT',
  subjectId: id,
  viewerSharePercent: 5,
  seniorName: 'Oleksiy Kovalenko',
  approvalId: id.replace(/^b2/, 'e1'),
  proposedBy: 'Maksym Yaremenko',
  createdAt: '2026-05-05T10:00:00.000Z',
  actions: ['approve', 'reject', 'open'],
  link: `/projects/${id}`,
})
const PROJ2_ID = 'b2000000-0000-4000-8000-000000000002'
const PAYMENT1_ID = 'b3000000-0000-4000-8000-000000000001'

/** Two DROP projects. */
const DROP_PROJECTS = [
  {
    id: PROJ1_ID,
    companyName: 'TechCorp AI',
    seniorDisplayName: 'Senior Dev',
    incomesCount: 5,
    status: 'active' as const,
  },
  {
    id: PROJ2_ID,
    companyName: 'LearnFast Ltd',
    seniorDisplayName: 'Senior Dev',
    incomesCount: 2,
    status: 'closed' as const,
  },
]

/** Mixed-status incomes for finance table. */
const DROP_ALL_INCOMES = {
  items: [
    {
      id: INCOME_P1_ID,
      companyName: 'TechCorp AI',
      amount: 5000,
      currency: 'USDT',
      createdAt: '2026-05-10T10:00:00.000Z',
      txDate: null,
      status: 'pending' as const,
      model: 'declared' as const,
    },
    {
      id: INCOME_V1_ID,
      companyName: 'LearnFast Ltd',
      amount: 3000,
      currency: 'USDT',
      createdAt: '2026-05-15T12:00:00.000Z',
      txDate: null,
      status: 'validated' as const,
      model: 'declared' as const,
    },
    {
      id: INCOME_PAID1_ID,
      companyName: 'OldClient Co',
      amount: 2000,
      currency: 'USD',
      createdAt: '2026-04-01T08:00:00.000Z',
      txDate: null,
      status: 'paid' as const,
      model: 'declared' as const,
    },
  ],
  total: 3,
  page: 1,
  limit: 20,
}

/** One confirmed outgoing payment for DropPaymentsHistory. */
const DROP_PAYMENTS = [
  {
    id: PAYMENT1_ID,
    amount: 4650.0,
    currency: 'USDT',
    txHash: '0xabc123def456',
    status: 'confirmed' as const,
    createdAt: '2026-05-20T14:00:00.000Z',
    txDate: null,
  },
]

// ── A. Hub render ──────────────────────────────────────────────────────────────

/**
 * A self-scoped DROP_INCOME / PAYOUT transaction row for the «in progress»
 * panel on the hub (GET /transactions is self-scoped for DROP server-side).
 */
function makeTx(overrides: Record<string, unknown> = {}) {
  return {
    id: INCOME_V1_ID,
    type: 'DROP_INCOME',
    status: 'VALIDATED',
    amount: '5000',
    currency: 'USDT',
    receiverId: 'a0000000-0000-4000-8000-000000000007', // USERS.drop.id
    senderId: null,
    senderLabel: null,
    senderName: null,
    receiverLabel: null,
    receiverName: null,
    projectId: PROJ1_ID,
    projectName: 'TechCorp AI',
    payoutRequestId: null,
    seniorSharePercent: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txHash: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    txDate: null,
    recipientId: null,
    createdBy: 'a0000000-0000-4000-8000-000000000001',
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z',
    ...overrides,
  }
}

test.describe('A. DROP hub — / root render', () => {
  test('hub renders with the drop-dashboard-hub root and four KPI cards', async ({
    asDrop: page,
  }) => {
    // Dashboard consolidation: DROP home is the CRM root `/`. Page-title h1s
    // were removed deliberately — the anchor is the root data-testid.
    await page.goto('/')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })

    const hub = page.getByTestId('drop-dashboard-hub')
    await expect(hub).toBeVisible({ timeout: 8_000 })

    await expect(hub.getByTestId('drop-kpi-grid')).toBeVisible()
    await expect(hub.getByTestId('drop-kpi-active-projects')).toBeVisible()
    await expect(hub.getByTestId('drop-kpi-balance')).toBeVisible()
    await expect(hub.getByTestId('drop-kpi-pending-obligation')).toBeVisible()
    await expect(hub.getByTestId('drop-kpi-pending')).toBeVisible()
  })

  test('KPI cards show the self-summary values and the project count', async ({ asDrop: page }) => {
    // Override defaults (balance=0). Registered AFTER mockAuthAs (LIFO wins).
    await page.route(`${API_GLOB}/finance/drop/me/summary`, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(DROP_SUMMARY),
      }),
    )
    await page.route(`${API_GLOB}/projects/drop/me`, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(DROP_PROJECTS),
      }),
    )

    await page.goto('/')

    // Balance — locale-formatted money (uk: «1 250,50 USD»; the thousands
    // separator is a non-breaking space, \s matches it).
    const balance = page.getByTestId('drop-kpi-balance')
    await expect(balance).toContainText(/1\s250,50/, { timeout: 8_000 })
    await expect(balance).toContainText(/Частка 7\s%/)

    // Pending obligation amount (800.48) + «2 obligations» sub-label.
    await expect(page.getByTestId('drop-kpi-pending-obligation')).toContainText(/800,48/)

    // Incomes in progress = pendingIncomesCount (3).
    await expect(page.getByTestId('drop-kpi-pending')).toContainText('3')

    // Active projects = number of drop projects (2).
    await expect(page.getByTestId('drop-kpi-active-projects')).toContainText('2')
  })

  test('a failed summary takes only its figures: the count of projects and the transactions stay', async ({
    asDrop: page,
  }) => {
    await page.route(`${API_GLOB}/finance/drop/me/summary`, serverFails)
    await page.route(`${API_GLOB}/projects/drop/me`, (r) =>
      jsonValid(r, dropProjectDtoSchema.array(), DROP_PROJECTS),
    )

    await page.goto('/')

    await expect(page.getByTestId('drop-dashboard-hub')).toBeVisible({ timeout: 8_000 })
    await expect(page.getByTestId('drop-kpi-error')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('drop-kpi-active-projects')).toContainText('2')
    await expect(page.getByTestId('drop-kpi-balance')).toContainText('Невідомо')
    await expect(page.getByTestId('drop-in-progress-empty')).toBeVisible()
  })
})

// ── B. Hub with data ───────────────────────────────────────────────────────────

test.describe('B. DROP hub — in-progress panel with data', () => {
  test('in-progress panel is empty when the drop has no transactions', async ({ asDrop: page }) => {
    // Default mockAuthAs returns an empty transactions list.
    await page.goto('/')
    await expect(page.getByTestId('drop-in-progress-panel')).toBeVisible({ timeout: 8_000 })
    await expect(page.getByTestId('drop-in-progress-empty')).toBeVisible()
  })

  test('a VALIDATED income row offers «create payout»; a PENDING_PAYMENT payout offers «pay»', async ({
    asDrop: page,
  }) => {
    const PAYOUT_TX_ID = 'b4000000-0000-4000-8000-000000000001'
    const PAYOUT_REQUEST_ID = 'b5000000-0000-4000-8000-000000000001'
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          makeTx(),
          makeTx({
            id: PAYOUT_TX_ID,
            type: 'PAYOUT',
            status: 'PENDING_PAYMENT',
            payoutRequestId: PAYOUT_REQUEST_ID,
            projectId: null,
            projectName: null,
          }),
        ]),
      })
    })

    await page.goto('/')

    const list = page.getByTestId('drop-in-progress-list')
    await expect(list).toBeVisible({ timeout: 8_000 })

    // VALIDATED income, not yet batched → «create payout» CTA, no «pay».
    await expect(list.getByTestId(`drop-in-progress-row-${INCOME_V1_ID}`)).toBeVisible()
    await expect(list.getByTestId(`drop-in-progress-payout-${INCOME_V1_ID}`)).toBeVisible()
    await expect(list.getByTestId(`drop-pay-payout-${INCOME_V1_ID}`)).toHaveCount(0)

    // PAYOUT awaiting payment → «pay» CTA, no «create payout».
    await expect(list.getByTestId(`drop-pay-payout-${PAYOUT_TX_ID}`)).toBeVisible()
    await expect(list.getByTestId(`drop-in-progress-payout-${PAYOUT_TX_ID}`)).toHaveCount(0)
  })
})

// ── C. Finance cabinet ─────────────────────────────────────────────────────────

test.describe('C. DROP finance cabinet — /finance', () => {
  test('finance page renders the DropFinancePage root testid', async ({ asDrop: page }) => {
    await page.goto('/finance')
    await expect(page).toHaveURL(/\/finance/, { timeout: 8_000 })

    // Page-title h1s were removed deliberately — the anchor is the root testid.
    await expect(page.getByTestId('drop-finance-page')).toBeVisible({ timeout: 8_000 })
  })

  // Issue #1697 (QA-LOW-11): the cabinet was the only /finance view without the
  // outer padding, so its cards touched the sidebar and the window edge.
  for (const width of [320, 375, 768, 1280, 1440]) {
    test(`finance cabinet keeps the 24px page padding at ${width}px`, async ({ asDrop: page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/finance')
      const root = page.getByTestId('drop-finance-page')
      await expect(root.getByTestId('drop-register-income-btn')).toBeVisible({ timeout: 8_000 })

      const gaps = await root.evaluate((el) => {
        const frame = el.parentElement!.getBoundingClientRect()
        const header = el
          .querySelector('[data-testid="drop-register-income-btn"]')!
          .parentElement!.getBoundingClientRect()
        return {
          left: header.left - frame.left,
          right: frame.right - header.right,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }
      })
      expect(gaps.left).toBe(24)
      // A platform with classic scrollbars adds the reserved gutter on this side.
      expect(gaps.right).toBeGreaterThanOrEqual(24)
      expect(gaps.overflow).toBe(0)
    })
  }

  test('finance cabinet shows the balance summary (balance + share %)', async ({
    asDrop: page,
  }) => {
    await page.route(`${API_GLOB}/finance/drop/me/summary`, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(DROP_SUMMARY),
      }),
    )

    await page.goto('/finance')

    const cabinet = page.getByTestId('drop-finance-page')
    await expect(cabinet).toBeVisible({ timeout: 8_000 })
    // locale-formatted money («1 250,50 USD», NBSP thousands separator) + share
    await expect(cabinet).toContainText(/1\s250,50/, { timeout: 8_000 })
    await expect(cabinet).toContainText('7%')
  })

  test('finance cabinet renders DropIncomesTable with rows', async ({ asDrop: page }) => {
    const incomesPattern = new RegExp(`${API_RE}/finance/drop/me/incomes(\\?.*)?$`)
    await page.route(incomesPattern, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(DROP_ALL_INCOMES),
      }),
    )

    await page.goto('/finance')

    const table = page.getByTestId('drop-incomes-table')
    await expect(table).toBeVisible({ timeout: 8_000 })

    // 3 income rows
    await expect(page.getByTestId(`drop-income-row-${INCOME_P1_ID}`)).toBeVisible()
    await expect(page.getByTestId(`drop-income-row-${INCOME_V1_ID}`)).toBeVisible()
    await expect(page.getByTestId(`drop-income-row-${INCOME_PAID1_ID}`)).toBeVisible()
  })

  test('finance cabinet renders payments history with a confirmed payment', async ({
    asDrop: page,
  }) => {
    // Register BEFORE goto — LIFO wins over mockAuthAs default (returns []).
    // Use RegExp to match with or without trailing query params.
    const paymentsPattern = new RegExp(`${API_RE}/finance/drop/me/payments(\\?.*)?$`)
    await page.route(paymentsPattern, (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(DROP_PAYMENTS),
      }),
    )

    await page.goto('/finance')
    // Wait for finance page to fully render (payments section loads after incomes).
    await expect(page.getByTestId('drop-finance-page')).toBeVisible({ timeout: 8_000 })

    const history = page.getByTestId('drop-payments-history')
    await expect(history).toBeVisible({ timeout: 10_000 })

    await expect(page.getByTestId(`drop-payment-row-${PAYMENT1_ID}`)).toBeVisible()
    // Tx hash visible (truncated)
    await expect(history.getByText(/0xabc123def456/)).toBeVisible()
  })

  test('finance cabinet incomes table — empty state text', async ({ asDrop: page }) => {
    // Default mockAuthAs returns empty incomes — use default.
    await page.goto('/finance')

    const table = page.getByTestId('drop-incomes-table')
    await expect(table).toBeVisible({ timeout: 8_000 })
    const uk = await loadMessages('uk')
    await expect(table.getByText(assertInCatalog(uk, 'Доходів ще немає'))).toBeVisible()
  })

  test('finance cabinet filter status select is rendered', async ({ asDrop: page }) => {
    await page.goto('/finance')

    await expect(page.getByTestId('drop-filter-status')).toBeVisible({ timeout: 8_000 })
    await expect(page.getByTestId('drop-filter-period')).toBeVisible()
  })

  test('finance cabinet header has «Зарегистрировать приход» button (PR #198 unification)', async ({
    asDrop: page,
  }) => {
    // PR #198 (drop-phase3-frontend): «Зарегистрировать приход» action was added to
    // DropFinancePage header with the same testid drop-register-income-btn as in
    // DropQuickActions — canonical CTA available from both hub and finance page.
    await page.goto('/finance')
    await expect(page.getByTestId('drop-finance-page')).toBeVisible({ timeout: 8_000 })
    await expect(page.getByTestId('drop-register-income-btn')).toBeVisible({ timeout: 8_000 })
  })
})

// ── D. Sidebar navigation ──────────────────────────────────────────────────────

test.describe('D. DROP sidebar navigation — 6 items', () => {
  test('DROP sidebar has 6 nav links (Дашборд / Чекають рішення / Команда / Финансы / Документы / Профиль)', async ({
    asDrop: page,
  }) => {
    // Dashboard consolidation: DROP home is /crm; nav «Дашборд» link also points there.
    // Finding 1 (PR #198): «Документы» link added to drop-nav; the pending-decisions
    // screen added «Чекають рішення» (/pending, all roles) → 6 items total
    // (kept in sync with drop-rbac.spec, the authoritative nav-count test).
    await page.goto('/')
    await expect(page.getByTestId('drop-dashboard-hub')).toBeVisible({ timeout: 8_000 })

    const nav = page.getByTestId('drop-nav')
    await expect(nav).toBeVisible()
    await expect(nav.locator('a')).toHaveCount(6)

    // Each expected link present (Дашборд href → /crm root)
    await expect(nav.locator('a[href="/"]')).toBeVisible()
    await expect(nav.locator('a[href="/pending"]')).toBeVisible()
    await expect(nav.locator('a[href="/finance"]')).toBeVisible()
    await expect(nav.locator('a[href="/team"]')).toBeVisible()
    await expect(nav.locator('a[href="/documents"]')).toBeVisible()
    await expect(nav.locator('a[href="/profile"]')).toBeVisible()
  })

  test('clicking Финансы in DROP nav navigates to /finance and renders DropFinancePage', async ({
    asDrop: page,
  }) => {
    await page.goto('/')
    await expect(page.getByTestId('drop-dashboard-hub')).toBeVisible({ timeout: 8_000 })

    const nav = page.getByTestId('drop-nav')
    await nav.locator('a[href="/finance"]').click()
    await expect(page).toHaveURL(/\/finance/, { timeout: 8_000 })

    // DropFinancePage rendered (not the standard FinancePage)
    await expect(page.getByTestId('drop-finance-page')).toBeVisible({ timeout: 8_000 })
  })

  test('clicking Профиль in DROP nav navigates to /profile', async ({ asDrop: page }) => {
    await page.goto('/')
    await expect(page.getByTestId('drop-dashboard-hub')).toBeVisible({ timeout: 8_000 })

    const nav = page.getByTestId('drop-nav')
    await nav.locator('a[href="/profile"]').click()
    await expect(page).toHaveURL(/\/profile/, { timeout: 8_000 })
    await expect(page).not.toHaveURL(/\/login/)
  })
})

// ── E. RBAC — /routing is DROP-only (redirects non-DROP) ──────────────────

test.describe('E. RBAC — /routing is DROP-only', () => {
  test('ADMIN on /routing → redirected to /', async ({ asAdmin: page }) => {
    // /routing ROUTE_ACCESS=['DROP']; ADMIN guard fires → resolveRoleHome='/'
    await page.goto('/routing')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
  })

  test('SENIOR on /routing → redirected to /', async ({ asSenior: page }) => {
    await page.goto('/routing')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
  })

  test('HR on /routing → redirected to /', async ({ asHr: page }) => {
    await page.goto('/routing')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
  })

  test('JUNIOR on /routing → redirected to /project', async ({ asJunior: page }) => {
    await page.goto('/routing')
    await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
  })

  test('non-DROP does NOT see «Дашборд» (DROP nav) in sidebar', async ({ asAdmin: page }) => {
    await page.goto('/')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
    // No drop-nav testid for ADMIN (only rendered for DROP)
    await expect(page.getByTestId('drop-nav')).toHaveCount(0)
    // No /routing link in the regular nav (old DROP-only URL)
    const sidebar = page.locator('nav').first()
    await expect(sidebar.locator('a[href="/routing"]')).toHaveCount(0)
  })
})

// ── F. Redirect: /routing → /crm (root) ──────────────────────────────────

test.describe('F. /routing redirect — permanent redirect to /', () => {
  test('DROP on /routing → URL becomes /crm (redirect works)', async ({ asDrop: page }) => {
    // routing.tsx beforeLoad throws redirect('/').
    // DROP then lands on /crm and sees the drop hub.
    await page.goto('/routing')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
    // Drop hub renders (not a blank redirect loop)
    await expect(page.getByTestId('drop-dashboard-hub')).toBeVisible({ timeout: 8_000 })
  })

  test('DROP on /crm sees drop hub (not general dashboard)', async ({ asDrop: page }) => {
    // /crm now renders DropDashboard (branch on role=DROP).
    // Non-DROP roles still see the general dashboard.
    await page.goto('/')
    await expect(page).toHaveURL(CRM_ROOT, { timeout: 8_000 })
    // drop-dashboard-hub testid is rendered by DropDashboard inside dashboard.tsx
    await expect(page.getByTestId('drop-dashboard-hub')).toBeVisible({ timeout: 8_000 })
    // General dashboard testid must NOT appear for DROP
    await expect(page.getByTestId('dashboard-page')).toHaveCount(0)
  })

  test('JUNIOR on /crm → redirected to /project (JUNIOR has own hub)', async ({
    asJunior: page,
  }) => {
    // index.tsx redirects JUNIOR from /crm to their hub /project.
    await page.goto('/')
    await expect(page).toHaveURL(/\/project/, { timeout: 8_000 })
  })
})

// ── The money rows of the ADMIN Home ───────────────────────────────────────────

/** Where the name of every row begins. The placeholder has a bar in the same cell. */
const titleStarts = (list: Locator) =>
  list
    .locator('[class*="grid-area:title"]')
    .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().x))

/** From the bottom of the amount to the top of the status under it. */
const pillGap = (row: Locator) =>
  row.evaluate((li) => {
    const amount = li.querySelector('[class*="grid-area:amount"]')!.getBoundingClientRect()
    return (
      li.querySelector('[class*="rounded-md border"]')!.getBoundingClientRect().y - amount.bottom
    )
  })

/** Another system draws the same font a little wider: the letters stand further apart here. */
const widerFont = (page: Page, by = 0.2) =>
  page.addStyleTag({ content: `:root { letter-spacing: ${by}px }` }).then(() => undefined)

test.describe('Home of ADMIN: the money rows', () => {
  const id = (n: number) => `b4000000-0000-4000-8000-00000000000${n}`
  const moneyRow = (n: number, type: string, status: string, over: object = {}) => ({
    id: id(n),
    type,
    status,
    senderId: id(8),
    senderName: 'Mock Payer',
    senderLabel: null,
    receiverId: id(9),
    receiverName: `Mock Receiver ${n}`,
    receiverLabel: null,
    projectId: id(7),
    projectName: 'Mock Project',
    amount: '4500.000000',
    currency: 'USDT',
    txDate: '2026-05-05T10:00:00.000Z',
    payoutRequestId: null,
    canPay: true,
    ...over,
  })
  const KPIS = { activeProjects: 8, employees: 21, projectsUnpaidThisMonth: 3, activeInterviews: 2 }
  const mockSummary = (page: Page, rows: ReturnType<typeof moneyRow>[]) =>
    page.route(new RegExp(`${API_RE}/admin/summary(\\?.*)?$`), (r) =>
      jsonValid(r, adminSummarySchema, { kpis: KPIS, activeTransactions: rows }),
    )
  const ROWS = [
    moneyRow(1, 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT'),
    moneyRow(2, 'SALARY', 'PENDING', { projectName: 'E-Commerce Platform for Two Markets' }),
    moneyRow(3, 'PAYOUT', 'PENDING_PAYMENT', { payoutRequestId: id(6) }),
    moneyRow(4, 'SENIOR_INCOME', 'PENDING', { senderId: null, senderName: null }),
  ]

  for (const width of [768, 1024, 1440]) {
    test(`${width}px: one line for the projects of all rows; 44 px for a finger, and no row grows for it`, async ({
      asAdmin: page,
    }) => {
      await mockSummary(page, ROWS)
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('/')
      const table = page.getByTestId('admin-active-tx-table')
      await expect(table.getByRole('listitem')).toHaveCount(ROWS.length)
      await page.evaluate(() => document.fonts.ready)
      const measure = () =>
        table.evaluate((root) => ({
          rows: [...root.querySelectorAll('li')].map((li) => li.getBoundingClientRect().height),
          // Where the fact after the type begins: the project, or the date of a row without one.
          starts: [...root.querySelectorAll('[data-slot="money-row-type"]')].map((type) => {
            const words = document.createTreeWalker(type.parentElement!, NodeFilter.SHOW_TEXT)
            words.currentNode = type.lastChild!
            const range = document.createRange()
            range.selectNodeContents(words.nextNode()!)
            // Layout works in 1/64 px.
            return Math.round(range.getBoundingClientRect().x * 10) / 10
          }),
          typeLines: [...root.querySelectorAll('[data-slot="money-row-type"]')].map((type) =>
            Math.round(
              type.getBoundingClientRect().height / parseFloat(getComputedStyle(type).lineHeight),
            ),
          ),
          beside: [...root.querySelectorAll('[data-slot="money-row-type"]')].map((type) => {
            const next = type.nextElementSibling!.getBoundingClientRect()
            return next.x >= type.getBoundingClientRect().right
          }),
          amounts: [...root.querySelectorAll('[class*="grid-area:amount"]')].map(
            (el) => el.getBoundingClientRect().right,
          ),
          small: [...root.querySelectorAll('a, button')]
            .map((el) => ({ name: el.textContent, box: el.getBoundingClientRect() }))
            .filter(({ box }) => box.width < 44 || box.height < 44)
            .map(({ name, box }) => `${name} ${box.width}x${box.height}`),
          clipped: [...root.querySelectorAll('button')]
            .filter((el) => el.scrollWidth > el.clientWidth)
            .map((el) => el.textContent),
        }))

      const mouse = await measure()
      expect(new Set(mouse.starts).size, `starts ${mouse.starts.join(' ')}`).toBe(1)
      // Where both tracks do not fit (a tablet), the project stands under the type in every row.
      expect(new Set(mouse.beside).size).toBe(1)
      expect(mouse.beside[0] || width < 1024).toBe(true)
      expect(new Set(mouse.amounts).size).toBe(1)
      // The longest type: at most three lines in the narrow track, one in the wide one.
      expect(Math.max(...mouse.typeLines)).toBeLessThanOrEqual(width >= 1440 ? 1 : 3)
      await expect(table.getByRole('link', { name: 'Mock Receiver 1' })).toBeVisible()

      // The same page under a finger.
      const client = await page.context().newCDPSession(page)
      await client.send('Emulation.setTouchEmulationEnabled', { enabled: true })
      await expect
        .poll(() => page.evaluate(() => matchMedia('(pointer: fine)').matches))
        .toBe(false)
      await expect(table.getByRole('link')).toHaveCount(0)
      await settled(page)
      const finger = await measure()
      expect(finger.small).toEqual([])
      expect(finger.clipped).toEqual([])
      expect(finger.rows).toEqual(mouse.rows)
      expect(finger.starts).toEqual(mouse.starts)

      await table.getByRole('button', { name: 'Mock Receiver 1' }).click()
      await expect(page.getByRole('menuitem')).toHaveCount(3)
      await settled(page)
      for (const item of await page.getByRole('menuitem').all())
        expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await page.getByRole('menuitem').last().click()
      await expect(page).toHaveURL(new RegExp(`/projects/${id(7)}`))
    })
  }

  // 1024 has the narrowest list of a desktop, 678 the narrowest one with the action column beside it.
  for (const locale of ['uk', 'en'] as const)
    for (const width of [320, 375, 678, 1024]) {
      test(`${width}px, ${locale}: the long old status breaks no word and stays in its row`, async ({
        page,
      }) => {
        await mockAuthAs(page, { ...USERS.admin, locale })
        await mockSummary(page, [
          moneyRow(1, 'SALARY', 'PENDING'),
          moneyRow(2, 'SALARY', 'PENDING_CASH_CONFIRM'),
        ])
        await page.setViewportSize({ width, height: 1000 })
        await page.goto('/')
        const rows = page.getByTestId('admin-active-tx-table').getByRole('listitem')
        await expect(rows).toHaveCount(2)
        await page.evaluate(() => document.fonts.ready)
        const old = await rows.nth(1).evaluate((li) => {
          const grid = li.querySelector('[data-slot="list-row-grid"]')!
          const cells = [
            ...grid.querySelectorAll('[class*="grid-area:title"], [class*="grid-area:amount"]'),
            ...grid.querySelectorAll('[data-slot="money-row-type"]'),
            ...grid.querySelectorAll('[data-testid^="tx-status-"], [class*="rounded-md border"]'),
          ]
            .filter((cell) => cell.getClientRects().length > 0)
            .map((cell) => {
              const box = cell.getBoundingClientRect()
              const text = document.createRange()
              text.selectNodeContents(cell)
              return { box, ink: text.getBoundingClientRect() }
            })
          const outer = grid.getBoundingClientRect()
          return {
            outside: cells.filter(({ ink }) => ink.left < outer.left || ink.right > outer.right)
              .length,
            // The chip is as high as its words: nothing of the row lies under it.
            overlaps: cells.flatMap(({ ink: a }, i) =>
              cells
                .slice(i + 1)
                .filter(
                  ({ ink: b }) =>
                    a.left < b.right - 1 &&
                    b.left < a.right - 1 &&
                    a.top < b.bottom - 0.5 &&
                    b.top < a.bottom - 0.5,
                ),
            ).length,
          }
        })
        expect(old).toEqual({ outside: 0, overlaps: 0 })
        expect(await brokenWords(rows.nth(1))).toEqual([])
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0)
      })
    }

  for (const locale of ['uk', 'en'] as const)
    for (const width of [320, 360, 640]) {
      test(`${width}px, ${locale}: the status lies on no date, also in a wider font`, async ({
        page,
      }) => {
        await mockAuthAs(page, { ...USERS.admin, locale })
        await mockSummary(page, ROWS)
        await page.setViewportSize({ width, height: 1000 })
        await page.goto('/')
        const rows = page.getByTestId('admin-active-tx-table').getByRole('listitem')
        await expect(rows).toHaveCount(ROWS.length)
        await page.evaluate(() => document.fonts.ready)
        const covered = () =>
          rows.evaluateAll((all) =>
            all.map((li) => {
              const words = document.createRange()
              words.selectNodeContents(
                li.querySelector('[data-slot="money-row-type"] + * .tabular-nums')!,
              )
              const date = words.getBoundingClientRect()
              const status = li
                .querySelector('[class*="rounded-md border"]')!
                .getBoundingClientRect()
              return (
                date.right > status.left && date.top < status.bottom && status.top < date.bottom
              )
            }),
          )
        expect(await covered()).toEqual(ROWS.map(() => false))
        await widerFont(page, 0.3)
        expect(await covered()).toEqual(ROWS.map(() => false))
      })
    }

  for (const width of [640, 678, 768, 1024, 1034, 1056])
    test(`${width}px: a grey row is as high as a loaded one`, async ({ page }) => {
      await mockAuthAs(page, { ...USERS.admin, locale: 'en' })
      let open = () => {}
      const held = new Promise<void>((resolve) => (open = resolve))
      // No link in this row: a finger gets 4 px more for one. In English its status takes the most room.
      const row = moneyRow(2, 'SENIOR_INCOME', 'PENDING', { senderId: null, senderName: null })
      await page.route(new RegExp(`${API_RE}/admin/summary(\\?.*)?$`), async (r) => {
        await held
        await jsonValid(r, adminSummarySchema, { kpis: KPIS, activeTransactions: [ROWS[0], row] })
      })
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('/')
      const grey = page.locator('[data-slot="skeleton-row"]').nth(1).locator('..')
      await expect(grey).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const before = (await grey.boundingBox())!.height
      open()
      const rows = page.getByTestId('admin-active-tx-table').getByRole('listitem')
      await expect(rows).toHaveCount(2)
      expect(before).toBe((await rows.nth(1).boundingBox())!.height)
      // From 1024 px the width of a scrollbar decides whether the facts take one line or two.
      expect(width < 1024 ? [85] : [85, 65]).toContain(before)
    })

  for (const locale of ['uk', 'en'] as const)
    for (const width of [320, 360, 375]) {
      test(`${width}px, ${locale}: a name breaks only between its words, the pill is clear of the amount`, async ({
        page,
      }) => {
        await mockAuthAs(page, { ...USERS.admin, locale })
        await mockSummary(page, [
          moneyRow(1, 'SALARY', 'PENDING', { receiverName: 'Nazar Ponomarenko' }),
          moneyRow(2, 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', {
            receiverName: 'Sofia Bondarenko',
            amount: '123456.780000',
          }),
        ])
        await page.setViewportSize({ width, height: 1000 })
        await page.goto('/')
        const rows = page.getByTestId('admin-active-tx-table').getByRole('listitem')
        await expect(rows).toHaveCount(2)
        await page.evaluate(() => document.fonts.ready)
        for (const row of await rows.all()) {
          expect(await brokenWords(row)).toEqual([])
          expect(await pillGap(row)).toBeGreaterThanOrEqual(0)
          await expect(row.locator('[class*="grid-area:amount"]')).toHaveCSS('font-weight', '600')
        }
      })
    }
})

test.describe('Home of SENIOR and DROP: the list in work', () => {
  const measure = async (list: Locator) =>
    list.evaluate((root) => ({
      // The rows after the first one carry a line above them: 65 px, not 64.
      heights: [...root.children].slice(1).map((row) => row.getBoundingClientRect().height),
      cut: [...root.querySelectorAll('button')]
        .filter((el) => el.scrollWidth > el.clientWidth)
        .map((el) => el.textContent),
      // The date beside the type, and the type clear of the status.
      types: [...root.querySelectorAll('[data-slot="money-row-type"]')].map((type) => {
        const box = type.getBoundingClientRect()
        // The date itself: under 552 px its wrapper is `display: contents` and has no box.
        const date = type
          .nextElementSibling!.querySelector('.tabular-nums')!
          .getBoundingClientRect()
        // The status of the same row: the statuses differ in width.
        const status = type
          .closest('li')!
          .querySelector('[data-testid*="-in-progress-status-"]')!
          .getBoundingClientRect()
        return {
          sameLine: Math.abs(date.y - box.y) < 2,
          clear: box.right <= status.x || box.bottom <= status.y,
        }
      }),
    }))

  /** The list while it loads and when it is there. */
  const load = async (page: Page, role: 'senior' | 'drop', width: number, amount = '5000.00') => {
    const income = role === 'senior' ? 'SENIOR_INCOME' : 'DROP_INCOME'
    let open = () => {}
    const held = new Promise<void>((resolve) => (open = resolve))
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), async (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      await held
      return jsonValid(r, transactionSchema.array(), [
        {
          ...MOCK_TRANSACTION,
          type: income,
          status: 'VALIDATED',
          amount,
          projectId: PROJ1_ID,
          projectName: 'AI',
        },
        {
          ...MOCK_TRANSACTION,
          id: 'b4000000-0000-4000-8000-000000000001',
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          amount,
          payoutRequestId: 'b5000000-0000-4000-8000-000000000001',
        },
      ])
    })
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/')
    // The placeholders and the list stand in the same box, the last one of the panel.
    const box = page.getByTestId(`${role}-in-progress-panel`).locator('> div').last()
    await expect(box.locator('> div')).toHaveCount(3)
    await page.evaluate(() => document.fonts.ready)
    const before = await measure(box)
    const barStarts = await titleStarts(box)
    expect(barStarts).toHaveLength(3)
    open()
    const list = page.getByTestId(`${role}-in-progress-list`)
    await expect(list.getByRole('listitem')).toHaveCount(2)
    await settled(page)
    // Nothing moves sideways when the data arrives: one line for the bars and the names.
    const starts = await titleStarts(list)
    expect(starts).toHaveLength(2)
    expect([...new Set([...barStarts, ...starts])]).toEqual([barStarts[0]])
    for (const row of await list.getByRole('listitem').all())
      expect(await pillGap(row)).toBeGreaterThanOrEqual(0)
    return { before, after: await measure(list) }
  }

  for (const width of [678, 768, 1024, 1280, 1440]) {
    const title = `${width}px: the date stands beside the type and a row is as high as its placeholder`
    const expected = {
      heights: [65],
      cut: [],
      types: [
        { sameLine: true, clear: true },
        { sameLine: true, clear: true },
      ],
    }
    test(`SENIOR, ${title}`, async ({ asSenior: page }) => {
      const { before, after } = await load(page, 'senior', width)
      expect(before.heights).toEqual([65, 65])
      expect(after).toEqual(expected)
    })
    test(`DROP, ${title}`, async ({ asDrop: page }) => {
      const { before, after } = await load(page, 'drop', width)
      expect(before.heights).toEqual([65, 65])
      expect(after).toEqual(expected)
    })
  }

  // Where the type and the date do not fit beside the status, the date has its own line in every row.
  for (const locale of ['uk', 'en'] as const)
    for (const [role, user] of [
      ['senior', USERS.senior],
      ['drop', USERS.drop],
    ] as const)
      for (const width of [320, 375, 639, 640, 655, 677, 678]) {
        // Beside six digits a name of two words takes two lines at 375 px with a classic scrollbar.
        const amount = width === 375 ? '5000.00' : '500000.00'
        test(`${role}, ${width}px, ${locale}, amount ${amount}: every row is as high as its placeholder`, async ({
          page,
        }) => {
          await mockAuthAs(page, { ...user, locale })
          const { before, after } = await load(page, role, width, amount)
          const beside = width === 639 || width >= 677
          // The date and, at 320, the amount too have lines of their own, 20 px each.
          const height = beside ? 65 : width === 320 ? 105 : 85
          expect(before.heights).toEqual([height, height])
          expect(after).toEqual({
            heights: [height],
            cut: [],
            types: [
              { sameLine: beside, clear: true },
              { sameLine: beside, clear: true },
            ],
          })
          await widerFont(page)
          expect(await measure(page.getByTestId(`${role}-in-progress-list`))).toEqual(after)
        })
      }
})

// Three projects wait for a decision: the next card moves up to where the decided one stood.
const WAITING = [1, 2, 3].map((n) => PROJ1_ID.replace(/1$/, String(n)))

/** Home with the three projects; `sent` is every decision, and a decided one waits no more. */
async function openDecisions(page: Page, user: Parameters<typeof mockAuthAs>[1], lost = false) {
  await mockAuthAs(page, user)
  let waiting = WAITING
  const sent: string[] = []
  await page.route(new RegExp(`${API_RE}/pending$`), (r) =>
    jsonValid(r, pendingResponseSchema, {
      mine: waiting.map((id) => decision(id)),
      proposedByMe: [],
    }),
  )
  await page.route(new RegExp(`${API_RE}/projects/[^/]+/(approve|reject)$`), (r) => {
    const [id, answer] = r.request().url().split('/').slice(-2)
    sent.push(`${answer} ${WAITING.indexOf(id!) + 1}`)
    waiting = waiting.filter((other) => other !== id)
    return lost ? r.abort() : jsonValid(r, projectSchema, { ...PROJECTS[0], id })
  })
  await page.goto('/')
  await expect(button(page, 'approve', 3)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  return sent
}
const button = (page: Page, answer: 'approve' | 'reject', nth: number) =>
  page.getByTestId(`project-approval-${answer}-${WAITING[nth - 1]}`)
const decisionCard = (page: Page, nth: number) =>
  page.getByTestId(`pending-project-approval-${WAITING[nth - 1]}`)
async function centre(target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const REASON = 'project-approval-reject-reason'
const SUBMIT = 'project-approval-reject-submit'

for (const [role, user] of [
  ['SENIOR', USERS.senior],
  ['DROP', USERS.drop],
] as const)
  for (const width of [320, 375, 1440]) {
    const touch = width < 640
    test.describe(`Home: a second press, ${role}, ${width}px`, () => {
      test.use({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch })

      /** Two presses at one place, with the gap of a hand between them. */
      async function pressTwice(page: Page, target: Locator, gap: number) {
        const { x, y } = await centre(target)
        const press = () => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
        const started = Date.now()
        await press()
        await new Promise((done) => setTimeout(done, gap - (Date.now() - started)))
        await press()
      }

      for (const gap of [100, 250, 450]) {
        test(`on «Підтвердити», ${gap} ms later, decides nothing else; one after that does`, async ({
          page,
        }) => {
          const sent = await openDecisions(page, user)
          await pressTwice(page, button(page, 'approve', 1), gap)
          await expect(button(page, 'approve', 1)).toHaveCount(0)
          expect(sent).toEqual(['approve 1'])
          await expect(decisionCard(page, 1)).toContainText('Підтверджено')
          await expect(decisionCard(page, 1)).toHaveCount(0)
          expect(sent).toEqual(['approve 1'])
          const focused = await page.evaluate(() =>
            document.activeElement?.getAttribute('data-testid'),
          )
          expect(focused ?? '').not.toContain('project-approval')
          await expect(async () => {
            await button(page, 'approve', 2).click({ timeout: 1000 })
            await expect.poll(() => sent, { timeout: 500 }).toEqual(['approve 1', 'approve 2'])
          }).toPass()
        })

        test(`on «Відхилити» and on its form, ${gap} ms later, decides nothing else`, async ({
          page,
        }) => {
          const sent = await openDecisions(page, user)
          await pressTwice(page, button(page, 'reject', 1), gap)
          await settled(page)
          expect(sent).toEqual([])
          // The second press lands beside the open form, and may close it.
          const reason = page.getByTestId(REASON)
          await expect(async () => {
            if (!(await reason.isVisible()))
              await button(page, 'reject', 1).click({ timeout: 1000 })
            await expect(reason).toBeVisible({ timeout: 500 })
          }).toPass()
          await reason.fill('Invented reason')
          await settled(page)
          await pressTwice(page, page.getByTestId(SUBMIT), gap)
          await expect(decisionCard(page, 1)).toContainText('Відхилено')
          await expect(decisionCard(page, 1)).toHaveCount(0)
          await expect(page.getByRole('dialog')).toHaveCount(0)
          expect(sent).toEqual(['reject 1'])
        })
      }

      if (touch)
        for (const answer of ['approve', 'reject'] as const)
          for (const late of [600, 900])
            test(`a finger down before the list moves, lifted ${late} ms after it, presses no «${answer}»`, async ({
              page,
            }) => {
              const sent = await openDecisions(page, user)
              const at = await centre(button(page, answer, 1))
              await button(page, 'approve', 1).tap()
              await expect(decisionCard(page, 1)).toContainText('Підтверджено')
              const finger = await page.context().newCDPSession(page)
              const touches = (type: 'touchStart' | 'touchEnd', touchPoints: (typeof at)[]) =>
                finger.send('Input.dispatchTouchEvent', { type, touchPoints })
              await touches('touchStart', [at])
              await expect(decisionCard(page, 1)).toHaveCount(0)
              // The next card lies under the finger now.
              const under = await centre(button(page, answer, 2))
              expect(Math.abs(under.y - at.y)).toBeLessThan(10)
              await page.evaluate((ms) => new Promise((done) => setTimeout(done, ms)), late)
              await touches('touchEnd', [])
              // A round trip after the release: a request or a form would be there by now.
              await page.evaluate(() => new Promise((done) => setTimeout(done, 300)))
              expect(sent).toEqual(['approve 1'])
              await expect(page.getByRole('dialog')).toHaveCount(0)
              await expect(async () => {
                await button(page, 'approve', 2).tap({ timeout: 1000 })
                await expect.poll(() => sent, { timeout: 500 }).toEqual(['approve 1', 'approve 2'])
              }).toPass()
            })
    })
  }

for (const [role, user, width] of [
  ['SENIOR', USERS.senior, 375],
  ['DROP', USERS.drop, 1440],
] as const)
  for (const after of ['alone', 'after a decided card'] as const) {
    const touch = width < 640
    test.describe(`Home: the rejection sent twice, ${role}, ${width}px, ${after}`, () => {
      test.use({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch })

      /** The form of a project, ready to send; the decisions that must stand once it is sent. */
      async function openForm(page: Page) {
        const sent = await openDecisions(page, user)
        const nth = after === 'alone' ? 1 : 2
        if (nth === 2) {
          await button(page, 'approve', 1).click()
          await expect(decisionCard(page, 1)).toContainText('Підтверджено')
        }
        const reason = page.getByTestId(REASON)
        await expect(async () => {
          if (!(await reason.isVisible()))
            await button(page, 'reject', nth).click({ timeout: 1000 })
          await expect(reason).toBeVisible({ timeout: 500 })
        }).toPass()
        await reason.fill('Invented reason')
        // The decided card leaves under the open form.
        await expect(decisionCard(page, 1)).toHaveCount(2 - nth)
        await page.evaluate(() => new Promise((done) => setTimeout(done, 600)))
        return { sent, expected: nth === 1 ? ['reject 1'] : ['approve 1', 'reject 2'], nth }
      }

      for (const gap of [10, 40, 75])
        test(`${gap} ms apart: one request`, async ({ page }) => {
          const { sent, expected, nth } = await openForm(page)
          const { x, y } = await centre(page.getByTestId(SUBMIT))
          const press = () => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y))
          const first = press()
          await new Promise((done) => setTimeout(done, gap))
          await Promise.all([first, press()])
          await expect(decisionCard(page, nth)).toContainText('Відхилено')
          await expect(page.getByRole('dialog')).toHaveCount(0)
          expect(sent).toEqual(expected)
        })

      test('twice in one tick, then in every task until the form is gone: one request', async ({
        page,
      }) => {
        const { sent, expected, nth } = await openForm(page)
        const presses = await page.getByTestId(SUBMIT).evaluate(
          (send: HTMLElement) =>
            new Promise<number>((done) => {
              const { port1, port2 } = new MessageChannel()
              const end = performance.now() + 2000
              let count = 1
              send.click()
              port1.onmessage = () => {
                send.click()
                count += 1
                if (send.isConnected && performance.now() < end) port2.postMessage(null)
                else done(count)
              }
              send.click()
              count += 1
              port2.postMessage(null)
            }),
        )
        expect(presses).toBeGreaterThan(5)
        await expect(decisionCard(page, nth)).toContainText('Відхилено')
        expect(sent).toEqual(expected)
      })
    })
  }

test('Home: a card that leaves after a lost answer hands its focus to the page', async ({
  page,
}) => {
  const sent = await openDecisions(page, USERS.senior, true)
  await button(page, 'approve', 1).focus()
  await page.keyboard.press('Enter')
  await expect(decisionCard(page, 1)).toHaveCount(0)
  expect(sent).toEqual(['approve 1'])
  await expect(page.locator('#app-content')).toBeFocused()
})

test.describe('Home: the other blocks', () => {
  for (const [role, user, grid] of [
    ['SENIOR', USERS.senior, 'senior-kpi-grid'],
    ['DROP', USERS.drop, 'drop-kpi-grid'],
    ['ADMIN', USERS.admin, 'admin-kpi-grid'],
    ['HR', USERS.hr, 'hr-kpi-grid'],
  ] as const)
    for (const [locale, width] of [
      ...[320, 360, 390, 640, 700, 740, 767, 768, 820, 880, 927, 928, 1023].map(
        (w) => ['uk', w] as const,
      ),
      ...(['uk', 'en'] as const).flatMap((l) =>
        [1024, 1100, 1200, 1279, 1280, 1359, 1360, 1440].map((w) => [l, w] as const),
      ),
    ])
      test(`${role}, ${width}px, ${locale}: the figures of a row stand on one line, no text is cut, also in a wider font`, async ({
        page,
      }) => {
        await mockAuthAs(page, { ...user, locale })
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/')
        const group = page.getByTestId(grid)
        await expect(group).toBeVisible()
        for (const by of [0, 0.3]) {
          await widerFont(page, by)
          await page.evaluate(() => document.fonts.ready)
          const tiles = await group.locator('[data-slot="kpi"]').evaluateAll((all) =>
            all.map((tile) => ({
              row: Math.round(tile.getBoundingClientRect().top),
              figure: Math.round(
                tile.querySelector('[data-slot="kpi-value"]')!.getBoundingClientRect().top,
              ),
              cut: [tile, ...tile.children].some((el) => el.scrollWidth > el.clientWidth + 1),
            })),
          )
          expect(tiles.length).toBeGreaterThan(2)
          expect(tiles.filter((tile) => tile.cut)).toEqual([])
          for (const tile of tiles)
            expect(tile.figure, `at +${by} px`).toBe(tiles.find((t) => t.row === tile.row)!.figure)
        }
      })

  test('ADMIN, a phone: the label of a count takes one line', async ({ asAdmin: page }) => {
    // With a classic scrollbar 375 px are left of it.
    await page.setViewportSize({ width: 390, height: 1000 })
    await page.goto('/')
    const labels = page.getByTestId('admin-kpi-grid').locator('dt')
    await expect(labels).toHaveCount(4)
    await page.evaluate(() => document.fonts.ready)
    expect(
      await labels.evaluateAll((all) => all.map((label) => label.getBoundingClientRect().height)),
    ).toEqual([22, 22, 22, 22])
  })

  for (const width of [768, 1440])
    test(`ADMIN, ${width}px: the figure of a count stands under its label, the grey one too`, async ({
      asAdmin: page,
    }) => {
      let open = () => {}
      const held = new Promise<void>((resolve) => (open = resolve))
      await page.route(new RegExp(`${API_RE}/admin/summary(\\?.*)?$`), async (r) => {
        await held
        await r.fallback()
      })
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('/')
      const under = [true, true, true, true]
      await expect(page.getByTestId('admin-kpi-loading')).toBeVisible()
      expect(await figuresUnderLabels(page.getByTestId('admin-kpi-loading'))).toEqual(under)
      open()
      await expect(page.getByTestId('admin-kpi-grid')).toBeVisible()
      expect(await figuresUnderLabels(page.getByTestId('admin-kpi-grid'))).toEqual(under)
    })

  test('ADMIN, 1440px: the error card is centred', async ({ asAdmin: page }) => {
    await page.route(new RegExp(`${API_RE}/admin/summary(\\?.*)?$`), serverFails)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/')
    const card = page.getByRole('alert').filter({ has: page.getByRole('heading') })
    const button = card.getByRole('button')
    await expect(button).toBeVisible({ timeout: 15_000 })
    const middle = async (part: Locator) => {
      const box = (await part.boundingBox())!
      return box.x + box.width / 2
    }
    const centre = await middle(card)
    expect(Math.abs((await middle(button)) - centre)).toBeLessThanOrEqual(1)
    expect(Math.abs((await middle(card.locator('svg').first())) - centre)).toBeLessThanOrEqual(1)
  })

  test('SENIOR: the headings of the project list are over-lines', async ({ asSenior: page }) => {
    await page.goto('/')
    const row = page.getByTestId(/^senior-project-row-/).first()
    await expect(row).toBeVisible()
    const heading = page.getByRole('heading', { level: 3 }).filter({ hasText: 'Мої проєкти' })
    const styles = await heading.evaluate((h3) =>
      [h3, h3.nextElementSibling!].map((el) => {
        const style = getComputedStyle(el)
        return `${style.textTransform} ${style.fontSize}`
      }),
    )
    expect(styles).toEqual(['uppercase 12px', 'uppercase 12px'])
  })

  for (const width of [320, 1440])
    test(`SENIOR, ${width}px: the bars of the earnings are painted`, async ({ asSenior: page }) => {
      await page.setViewportSize({ width, height: 1000 })
      await page.goto('/')
      const bars = page.getByTestId('earnings-chart').locator('[data-slot="earnings-bar"]')
      await expect(bars.first()).toBeVisible()
      // The class alone proves nothing: a colour the theme does not know makes no rule.
      const colours = await bars.evaluateAll((all) =>
        all.map((bar) => getComputedStyle(bar).backgroundColor),
      )
      expect(colours.filter((c) => c === 'transparent' || /[,/] ?0\)$/.test(c))).toEqual([])
      // The current month stands out.
      expect(colours.at(-1)).not.toBe(colours[0])
    })

  for (const locale of ['uk', 'en'] as const)
    for (const width of [1024, 1100, 1180, 1280])
      test(`DROP, ${width}px, ${locale}: the names of a decision break only between words`, async ({
        page,
      }) => {
        await mockAuthAs(page, { ...USERS.drop, locale })
        await page.route(new RegExp(`${API_RE}/pending$`), (r) =>
          jsonValid(r, pendingResponseSchema, {
            mine: [decision(PROJ1_ID)],
            proposedByMe: [],
          }),
        )
        await page.setViewportSize({ width, height: 1000 })
        await page.goto('/')
        const card = page.getByTestId(`pending-project-approval-${PROJ1_ID}`)
        await expect(card.getByText('Maksym Yaremenko')).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        expect(await brokenWords(card)).toEqual([])
      })
})
