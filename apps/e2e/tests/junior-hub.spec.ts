/**
 * junior-hub.spec.ts — PR #184 (junior UT round 2): bento hub, route guards,
 * credentials visibility. Updated from PR #177 state.
 *
 * Covers:
 *   AC1 — ContractStatusCard uses /contracts/me/status; SIGNED→«Подписан»;
 *          READY_TO_SIGN→badge + CTA; 404→«Контракт не оформлен»;
 *          500 error ≠ «Контракт не оформлен».
 *   AC2 (hub) — hub renders its cards;
 *          QuickLinksBar removed from DOM; HR+credentials bottom row present.
 *   AC3 — SalarySnapshotCard: rate+currency from salary-meta, changedAt line,
 *          last-3 txs from /transactions?type=SALARY; PAID+VALIDATED→«Выплачено».
 *   AC4 (route guards) — JUNIOR по прямому URL на запрещённые роуты редиректит
 *          на /project; разрешённые открываются.
 *   AC6 — Legend persona edit: a side form; one text «Скасувати», in the footer.
 *   AC6 (credentials) — hub shows add-credential button (canAdd); ProfileCredentialsSection
 *          visible to ADMIN/HR in junior profile, hidden for junior self-view.
 *   AC7 — DatePickerField for dateOfBirth (persona form) and eventDate (journal form);
 *          journal entries display eventDate when present.
 *   AC8 — JUNIOR defaults=null → form has no prefill; ADMIN/HR get defaults.
 *   Hub/nav/persona: regression coverage (unchanged).
 *
 * All tests are mock-based. Pattern: role-fixtures + per-test route.fulfill() overrides.
 * Fixtures must satisfy Zod schemas exactly (z.string().uuid() etc.).
 */

import type { Locator } from '@playwright/test'
import { test, expect, USERS, PROJECTS, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { jsonValid } from './fixtures/route-helpers'
import { transactionSchema } from '../../../packages/shared/src/schemas/finance'
import { projectSchema } from '../../../packages/shared/src/schemas/projects'
import {
  pointAtRest,
  pressEarly,
  pressOnceRead,
  pressTwice,
  tapAgainAfterClose,
} from './fixtures/press'

// Origin-agnostic API path prefix — matches both direct (:3001) and proxied (:3000/:3020) origins.
// RegExp patterns built from this prefix match on path only, so they work regardless of dev port.

// ---------------------------------------------------------------------------
// Shared junior-facing fixtures
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
const P0 = PROJECTS[0]!
const JUNIOR_PROJECT_ID = 'a0000000-0000-4000-8000-000000000099'
const LEGEND_ID = 'b0000000-0000-4000-8000-000000000001'
const LEGEND_ENTRY_ID = 'b0000000-0000-4000-8000-000000000002'

const JUNIOR_PROJECT = {
  ...P0,
  id: JUNIOR_PROJECT_ID,
  companyName: P0.companyName,
  domain: P0.domain,
  seniorId: null as string | null,
  seniorName: 'Олександр П.',
  seniorPresentedRole: 'Lead Developer',
  rate: null as number | null,
  currency: null as string | null,
}

const LEGEND_FIXTURE = {
  id: LEGEND_ID,
  projectId: JUNIOR_PROJECT_ID,
  fullName: 'Олександр Петренко',
  dateOfBirth: '1990-05-15',
  address: 'Київ, вул. Хрещатик 1',
  presentedRole: 'Lead Developer',
  presentedStack: 'TypeScript, React, NestJS',
  backstory: 'Досвідчений розробник з 10 роками досвіду в фінтеху.',
  hobbies: 'Гірський туризм, фотографія',
  notes: null,
  entries: [
    {
      id: LEGEND_ENTRY_ID,
      legendId: LEGEND_ID,
      authorId: USERS.junior.id,
      authorName: USERS.junior.displayName,
      text: 'Перший запис журналу',
      eventDate: null,
      createdAt: '2024-01-15T10:00:00.000Z',
    },
  ],
  defaults: null, // JUNIOR viewer — no real identity leak
  createdAt: '2024-01-15T00:00:00.000Z',
  updatedAt: '2024-01-20T00:00:00.000Z',
}

const HR_CONTACT_FIXTURE = {
  displayName: USERS.hr.displayName,
  telegram: '@hrmanager',
  phone: '+380671234567',
  avatarUrl: 'https://example.com/hr-avatar.jpg',
}

// ---------------------------------------------------------------------------
// Salary fixtures
// ---------------------------------------------------------------------------

const SALARY_META_FIXTURE = {
  monthlySalary: '800',
  salaryCurrency: 'USD',
  changedAt: '2026-03-01T00:00:00.000Z',
}

// Base transaction object satisfying transactionSchema (all nullable fields explicit)
const TX_BASE = {
  type: 'SALARY',
  amount: '800',
  currency: 'USD',
  senderId: null,
  senderLabel: null,
  senderName: null,
  receiverLabel: null,
  receiverName: null,
  projectId: null,
  projectName: null,
  payoutRequestId: null,
  payoutRequest: null,
  seniorSharePercent: null,
  seniorSharePercentSource: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  txHash: null,
  validatedBy: null,
  validatedAt: null,
  rejectionReason: null,
  notes: null,
  txDate: null,
  recipientId: null,
  createdBy: 'a0000000-0000-4000-8000-000000000001', // admin uuid
  // task-i18n-stage3c-pr4: `transactionSchema` requires this field
  // (`.nullable()`, not `.optional()`) — its absence made every
  // `transactionSchema.parse()` call throw, and `useSalaryTransactions`'s
  // `catch` silently swallowed it into `[]`. Pre-existing fixture drift,
  // unrelated to the i18n migration — confirmed by reading
  // `packages/shared/src/schemas/finance.ts`'s `transactionSchema`.
  txFromAddress: null,
}

const SALARY_TX_PAID = {
  ...TX_BASE,
  id: 'c0000000-0000-4000-8000-000000000011',
  status: 'PAID',
  receiverId: USERS.junior.id,
  salaryMonth: '2026-05',
  createdAt: '2026-05-31T00:00:00.000Z',
  updatedAt: '2026-05-31T00:00:00.000Z',
}

const SALARY_TX_VALIDATED = {
  ...TX_BASE,
  id: 'c0000000-0000-4000-8000-000000000012',
  status: 'VALIDATED',
  receiverId: USERS.junior.id,
  salaryMonth: '2026-04',
  createdAt: '2026-04-30T00:00:00.000Z',
  updatedAt: '2026-04-30T00:00:00.000Z',
}

const SALARY_TX_PENDING = {
  ...TX_BASE,
  id: 'c0000000-0000-4000-8000-000000000013',
  status: 'PENDING',
  receiverId: USERS.junior.id,
  salaryMonth: '2026-03',
  createdAt: '2026-03-31T00:00:00.000Z',
  updatedAt: '2026-03-31T00:00:00.000Z',
}

// ---------------------------------------------------------------------------
// Helper: mount junior-specific mocks
//
// contractStatus — override response for /contracts/me/status.
//   null (default) → 404 "no contract" state.
//   Pass an object to simulate SIGNED/READY_TO_SIGN/error.
//
// salaryMeta — override response for /users/me/salary-meta.
//   null (default) → SALARY_META_FIXTURE.
//   Pass a custom object to simulate other states.
//
// NOTE: Playwright uses LIFO route handler order — handlers registered
// LAST take precedence. Register per-test overrides BEFORE calling this
// helper, or use the contractStatus/salaryMeta parameters instead.
// ---------------------------------------------------------------------------

interface MockOptions {
  contractStatus?: { status: number; body: object } | null
  salaryMeta?: { status: number; body: object } | null
  legend?: object | null
}

async function mockJuniorProjectsAndLegend(
  page: import('@playwright/test').Page,
  opts: MockOptions = {},
) {
  // Projects list — masked project
  await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([JUNIOR_PROJECT]),
    })
  })

  // Legend GET + PUT
  const legendBody = opts.legend ?? LEGEND_FIXTURE
  await page.route(new RegExp(`${API_RE}/projects/${JUNIOR_PROJECT.id}/legend$`), (r) => {
    if (r.request().method() === 'GET') {
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(legendBody),
      })
    }
    if (r.request().method() === 'PUT') {
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(legendBody),
      })
    }
    return r.fallback()
  })

  // Legend entries POST
  await page.route(new RegExp(`${API_RE}/projects/${JUNIOR_PROJECT.id}/legend/entries$`), (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    const newEntry = {
      id: 'b0000000-0000-4000-8000-000000000003',
      legendId: LEGEND_ID,
      authorId: USERS.junior.id,
      authorName: USERS.junior.displayName,
      text: 'Новий запис',
      eventDate: null,
      createdAt: new Date().toISOString(),
    }
    const base = (opts.legend ?? LEGEND_FIXTURE) as typeof LEGEND_FIXTURE
    return r.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ ...base, entries: [...base.entries, newEntry] }),
    })
  })

  // HR contact
  await page.route(new RegExp(`${API_RE}/projects/${JUNIOR_PROJECT.id}/hr-contact$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(HR_CONTACT_FIXTURE),
    })
  })

  // Contract status — AC1 fix: uses /contracts/me/status, NOT /contracts/me
  const contractOpts = opts.contractStatus ?? { status: 404, body: { message: 'Not found' } }
  await page.route(new RegExp(`${API_RE}/contracts/me/status$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return r.fulfill({
      status: contractOpts.status,
      contentType: 'application/json',
      body: JSON.stringify(contractOpts.body),
    })
  })

  // Salary meta
  const salaryMetaOpts = opts.salaryMeta ?? { status: 200, body: SALARY_META_FIXTURE }
  await page.route(new RegExp(`${API_RE}/users/me/salary-meta$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return r.fulfill({
      status: salaryMetaOpts.status,
      contentType: 'application/json',
      body: JSON.stringify(salaryMetaOpts.body),
    })
  })

  // Salary transactions
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    const url = new URL(r.request().url())
    if (url.searchParams.get('type') === 'SALARY') {
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([SALARY_TX_PAID, SALARY_TX_VALIDATED, SALARY_TX_PENDING]),
      })
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
  })
}

// ---------------------------------------------------------------------------
// AC1 — Hub: all cards render; rate / real identity absent
// ---------------------------------------------------------------------------

test.describe('AC1 — JUNIOR hub /project', () => {
  test('hub renders with all main blocks visible (round 3 layout)', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')

    await expect(page.getByTestId('junior-hub')).toBeVisible()

    // Left stack: ProjectInfoCard (with HR inline) + PersonaCard
    await expect(page.getByTestId('project-info-card')).toBeVisible()
    await expect(page.getByTestId('hr-inline')).toBeVisible()
    await expect(page.getByTestId('persona-card')).toBeVisible()
    // Right wide: SalarySnapshotCard
    await expect(page.getByTestId('salary-snapshot-card')).toBeVisible()
    // ContractStatusCard REMOVED in round 3 (task-junior-ut-round3 §5)
    await expect(page.getByTestId('contract-status-card')).toHaveCount(0)
    // HrContactCard REMOVED — HR is now inline in ProjectInfoCard
    await expect(page.getByTestId('hr-contact-card')).toHaveCount(0)
    // AC2: QuickLinksBar removed — quick-links-bar must NOT be in DOM
    await expect(page.getByTestId('quick-links-bar')).toHaveCount(0)
  })

  for (const width of [375, 768, 1024, 1440]) {
    test(`${width}px: the blocks arrive where their bars stood`, async ({ asJunior: page }) => {
      const uk = await loadMessages('uk')
      await page.setViewportSize({ width, height: 900 })
      await mockJuniorProjectsAndLegend(page)
      // The month and the amount decide whether a payout takes two lines on a phone: here they are the
      // ones of its bar, so what is compared is the layout on whatever font there is.
      await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
        jsonValid(
          r,
          transactionSchema.array(),
          [SALARY_TX_PAID, SALARY_TX_VALIDATED, SALARY_TX_PENDING].map((tx) => ({
            ...tx,
            salaryMonth: '2026-05',
            amount: '1200',
          })),
        ),
      )
      /** Holds the answers of these addresses until it is called. */
      const hold = async (path: string) => {
        let release = () => {}
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        await page.route(new RegExp(`${API_RE}/${path}(\\?.*)?$`), async (r) => {
          await gate
          await r.fallback()
        })
        return release
      }
      const giveBlocks = await hold(
        '(projects/[^/]+/(legend|hr-contact|credentials)|users/me/salary-meta|transactions)',
      )
      const giveProject = await hold('projects')
      await page.goto('/project')
      const place = async (box: Locator) => {
        await expect(box).toBeVisible()
        const { x, y, width: wide } = (await box.boundingBox())!
        return [x, y, wide].map(Math.round)
      }
      /** Left edge, top and width of each block, the left column first. */
      const blocks = async (testId: string) => {
        const all = page.getByTestId(testId).locator('> div > *')
        await expect(all).toHaveCount(6)
        return Promise.all((await all.all()).map(place))
      }
      const bars = page.getByRole('status', { name: assertInCatalog(uk, 'Завантаження проєкту') })
      await expect(bars).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const identity = await place(bars.locator('> *').first())
      const stood = await blocks('project-blocks-loading')
      giveProject()
      expect(await place(page.getByTestId('project-identity'))).toEqual(identity)
      expect(await blocks('project-blocks'), 'the cards with bars of their own').toEqual(stood)
      giveBlocks()
      for (const filled of ['persona-fullname', 'hr-fullname', 'salary-rate-amount']) {
        await expect(page.getByTestId(filled)).toBeVisible()
      }
      await expect(page.getByTestId('salary-tx-row')).toHaveCount(3)
      expect(await blocks('project-blocks'), 'the cards with their data').toEqual(stood)
    })
  }

  test('project-info card shows company name, domain, status — no rate/currency', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('project-info-card')).toBeVisible()

    const card = page.getByTestId('project-info-card')
    await expect(card.getByText(JUNIOR_PROJECT.companyName)).toBeVisible()
    await expect(card.getByText(JUNIOR_PROJECT.domain!, { exact: true })).toBeVisible()
    await expect(card.getByText('Активний', { exact: true })).toBeVisible()

    // Rate and currency MUST NOT be in the DOM
    await expect(page.getByText('5000')).toHaveCount(0)
    await expect(page.getByText('5 000')).toHaveCount(0)
    await expect(page.getByText('USDT')).toHaveCount(0)
  })

  test('two to four projects with long company names fit the width of the page', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    const names = [
      'Blue Harbor International Shipping',
      'Northwind Laboratories Europe',
      'Cedar Point Logistics',
      'Fernwood Analytics Group',
    ]
    for (const count of [2, 4]) {
      const mine = names.slice(0, count).map((companyName, i) => ({
        ...JUNIOR_PROJECT,
        id: i === 0 ? JUNIOR_PROJECT_ID : `a0000000-0000-4000-8000-00000000009${i}`,
        companyName,
      }))
      await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) =>
        jsonValid(r, projectSchema.array(), mine),
      )
      await page.goto('/project')
      await expect(page.getByTestId('project-switcher').getByRole('button')).toHaveCount(count)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      for (const width of [320, 375, 768, 1024]) {
        await page.setViewportSize({ width, height: 900 })
        // The shell changes its layout for a new width a frame or two after the window does.
        await expect
          .poll(
            () => page.getByTestId('junior-hub').evaluate((el) => el.scrollWidth - el.clientWidth),
            `${count} projects at ${width}`,
          )
          .toBeLessThanOrEqual(0)
      }
    }
  })

  test('persona card shows legend name/role — real senior identity absent', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('persona-card')).toBeVisible()

    const card = page.getByTestId('persona-card')
    await expect(card.getByTestId('persona-fullname')).toContainText(LEGEND_FIXTURE.fullName)
    await expect(card.getByTestId('persona-role')).toContainText(LEGEND_FIXTURE.presentedRole!)

    await expect(page.getByText(USERS.senior.displayName, { exact: false })).toHaveCount(0)
    await expect(page.getByText(USERS.senior.email, { exact: false })).toHaveCount(0)
  })

  test('persona card "Відкрити легенду" button navigates to /legend', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('persona-card')).toBeVisible()

    await page.getByTestId('persona-open-legend-btn').click()
    // The legend of the project the button was pressed on.
    await expect(page).toHaveURL(`/legend?project=${JUNIOR_PROJECT.id}`)
    await expect(page.getByTestId('legend-persona-block')).toBeVisible()
  })

  test('HR contact inline shows name, telegram, phone in its own card', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    // HR is now inline in ProjectInfoCard (HrInline component, data-testid="hr-inline")
    await expect(page.getByTestId('hr-inline')).toBeVisible()

    const hrBlock = page.getByTestId('hr-inline')
    await expect(hrBlock.getByText(HR_CONTACT_FIXTURE.displayName)).toBeVisible()
    await expect(hrBlock.getByText(HR_CONTACT_FIXTURE.telegram)).toBeVisible()
    await expect(hrBlock.getByText(HR_CONTACT_FIXTURE.phone)).toBeVisible()
  })

  test('HR avatar rendered inside hr-inline when avatarUrl present (round 5)', async ({
    asJunior: page,
  }) => {
    // HR_CONTACT_FIXTURE has avatarUrl — HrInline renders Avatar+AvatarImage+AvatarFallback.
    // round-5 (3cf5567): HrInline wraps displayName in Avatar component.
    // The AvatarFallback (initials) is always rendered as DOM fallback — assert it's present.
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const hrBlock = page.getByTestId('hr-inline')
    await expect(hrBlock).toBeVisible()

    // Avatar wrapper rendered — img or fallback span present
    // AvatarFallback always in DOM (radix renders it as accessible fallback)
    const initials = HR_CONTACT_FIXTURE.displayName
      .split(' ')
      .map((n: string) => n[0])
      .join('')
      .slice(0, 2)
      .toUpperCase()
    await expect(hrBlock.getByText(initials)).toBeVisible()
  })

  test('HR avatar fallback initials shown when avatarUrl is null (round 5)', async ({
    asJunior: page,
  }) => {
    // When avatarUrl is null the AvatarImage src is undefined — AvatarFallback shows initials.
    // Register override BEFORE mockJuniorProjectsAndLegend (LIFO: later wins).
    // Use origin-agnostic pattern: path-only regex (no hardcoded host).
    await page.route(new RegExp(`\\/api\\/projects\\/${JUNIOR_PROJECT.id}\\/hr-contact$`), (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          displayName: HR_CONTACT_FIXTURE.displayName,
          telegram: HR_CONTACT_FIXTURE.telegram,
          phone: HR_CONTACT_FIXTURE.phone,
          avatarUrl: null,
        }),
      })
    })
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const hrBlock = page.getByTestId('hr-inline')
    await expect(hrBlock).toBeVisible()

    // Initials fallback always present for non-empty displayName
    const initials = HR_CONTACT_FIXTURE.displayName
      .split(' ')
      .map((n: string) => n[0])
      .join('')
      .slice(0, 2)
      .toUpperCase()
    await expect(hrBlock.getByText(initials)).toBeVisible()
  })

  test('AC2: bento grid present, quick-links-bar and contract-card absent from DOM (round 3)', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()

    // Bottom full-width credentials section (round 3: no hr-credentials-row wrapper)
    await expect(page.getByTestId('credentials-section')).toBeVisible()
    // junior-hub-hr-credentials-row REMOVED in round 3 (credentials are now col-span-full standalone)
    await expect(page.getByTestId('junior-hub-hr-credentials-row')).toHaveCount(0)

    // QuickLinksBar completely removed (PR #184 AC2)
    await expect(page.getByTestId('quick-links-bar')).toHaveCount(0)
    await expect(page.getByTestId('quick-link-legend')).toHaveCount(0)

    // ContractStatusCard REMOVED in round 3
    await expect(page.getByTestId('contract-status-card')).toHaveCount(0)
  })

  test('empty-state shown when JUNIOR has no projects', async ({ asJunior: page }) => {
    await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      })
    })

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()
    await expect(page.getByText('Вас ще не додали до проєкту', { exact: true })).toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// Round 3 regression — ContractStatusCard removed from hub
// ---------------------------------------------------------------------------

test.describe('Round 3 regression — ContractStatusCard absent from hub', () => {
  test('contract-status-card NOT present in junior hub DOM (removed in round 3)', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()

    // ContractStatusCard was removed from the hub in task-junior-ut-round3 §5.
    // Regression guard: ensure it is not accidentally re-introduced.
    await expect(page.getByTestId('contract-status-card')).toHaveCount(0)
    // /contracts/me/status should still NOT be called (no hook on hub after removal)
    // salary card must still be present
    await expect(page.getByTestId('salary-snapshot-card')).toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// AC3 — Salary snapshot card
// ---------------------------------------------------------------------------

test.describe('AC3 — Salary snapshot card', () => {
  test('shows rate amount and currency from salary-meta', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    // Rate amount
    await expect(card.getByTestId('salary-rate-amount')).toBeVisible()
    await expect(card.getByTestId('salary-rate-amount')).toContainText('800')
    // Currency label visible in card (first match — the currency badge near the rate)
    await expect(card.getByText('USD').first()).toBeVisible()
  })

  test('salary-changed-at line visible and contains «Змінено» when changedAt is set', async ({
    asJunior: page,
  }) => {
    // SALARY_META_FIXTURE already contains changedAt: '2026-03-01T00:00:00.000Z'
    // The Coder commit cf00988 renders: <p data-testid="salary-changed-at">Изменена 1 марта 2026 г.</p>
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    const changedAtEl = card.getByTestId('salary-changed-at')
    await expect(changedAtEl).toBeVisible()
    await expect(changedAtEl).toContainText('Змінено')
  })

  test('salary-changed-at shows fallback «Ставку ще не змінювали» when changedAt is null', async ({
    asJunior: page,
  }) => {
    // round-5: salary-changed-at is ALWAYS in DOM when hasRate=true.
    // changedAt==null → fallback text «Ставка ещё не менялась» (not absent).
    await mockJuniorProjectsAndLegend(page, {
      salaryMeta: {
        status: 200,
        body: { monthlySalary: '800', salaryCurrency: 'USD', changedAt: null },
      },
    })

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    const changedAtEl = card.getByTestId('salary-changed-at')
    await expect(changedAtEl).toBeVisible()
    await expect(changedAtEl).toContainText('Ставку ще не змінювали')
  })

  test('PAID transaction shows badge «Виплачено»', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    const txList = page.getByTestId('salary-tx-list')
    await expect(txList).toBeVisible()

    // At least one «Выплачено» badge for PAID tx
    const paidBadges = txList.getByText('Виплачено')
    await expect(paidBadges.first()).toBeVisible()
  })

  test('VALIDATED transaction also shows badge «Виплачено»', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    const txList = page.getByTestId('salary-tx-list')
    // PAID + VALIDATED → 2 «Выплачено» badges
    const paidBadges = txList.getByText('Виплачено')
    await expect(paidBadges).toHaveCount(2)
  })

  test('PENDING transaction shows badge «Очікує»', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    const txList = page.getByTestId('salary-tx-list')
    await expect(txList.getByText('Очікує', { exact: true }).first()).toBeVisible()
  })

  test('shows max 3 last transactions', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    const txRows = page.getByTestId('salary-tx-list').getByTestId('salary-tx-row')
    // mockJuniorProjectsAndLegend returns 3 transactions; hook slices to 3
    await expect(txRows).toHaveCount(3)
  })

  test('salary card shows rate zone with changedAt under rate, no summary zone, no all-payments link', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    // rate zone — крупная ставка (salary-rate-zone присутствует когда ставка задана)
    await expect(card.getByTestId('salary-rate-zone')).toBeVisible()

    // round-6: salary-summary зона УДАЛЕНА. changedAt перенесён под ставку.
    await expect(card.getByTestId('salary-summary')).toHaveCount(0)

    // changedAt под ставкой (не в отдельной summary-зоне)
    await expect(card.getByTestId('salary-changed-at')).toBeVisible()

    // кнопка «Все мои выплаты» УДАЛЕНА по фидбеку UT round 4
    await expect(card.getByTestId('salary-all-link')).toHaveCount(0)
  })

  test('no-salary state when salary-meta returns null monthlySalary', async ({
    asJunior: page,
  }) => {
    // Use opts.salaryMeta to override — avoids LIFO conflict
    await mockJuniorProjectsAndLegend(page, {
      salaryMeta: {
        status: 200,
        body: { monthlySalary: null, salaryCurrency: null, changedAt: null },
      },
    })

    await page.goto('/project')
    const card = page.getByTestId('salary-snapshot-card')
    await expect(card).toBeVisible()

    await expect(card.getByTestId('salary-no-rate')).toBeVisible()
    await expect(card.getByTestId('salary-no-rate')).toContainText('Ставку не призначено')
  })
})

// ---------------------------------------------------------------------------
// AC2 — Legend page: view + edit + journal
// ---------------------------------------------------------------------------

test.describe('AC2 — JUNIOR /legend', () => {
  test('legend page renders all 3 blocks', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/legend')

    await expect(page.getByTestId('legend-page')).toBeVisible()
    await expect(page.getByTestId('legend-persona-block')).toBeVisible()
    await expect(page.getByTestId('legend-cover-block')).toBeVisible()
    await expect(page.getByTestId('legend-journal-block')).toBeVisible()
  })

  test('persona block shows fullName, dateOfBirth, address, hobbies', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/legend')
    const block = page.getByTestId('legend-persona-block')
    await expect(block).toBeVisible()

    await expect(block.getByText(LEGEND_FIXTURE.fullName)).toBeVisible()
    await expect(block.getByText(LEGEND_FIXTURE.hobbies!)).toBeVisible()
  })

  test('cover block shows presentedRole and presentedStack', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/legend')
    const block = page.getByTestId('legend-cover-block')
    await expect(block).toBeVisible()

    await expect(block.getByText(LEGEND_FIXTURE.presentedRole!)).toBeVisible()
    await expect(block.getByText(LEGEND_FIXTURE.presentedStack!)).toBeVisible()
  })

  test('journal block shows existing entry and add-entry form', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/legend')
    const block = page.getByTestId('legend-journal-block')
    await expect(block).toBeVisible()

    // Existing entry text
    await expect(block.getByTestId('legend-entry-item').first()).toBeVisible()
    // `!` rather than `if (firstEntry)` (task-lint-teeth): the guard existed
    // only because `noUncheckedIndexedAccess` types an index read as possibly
    // undefined. LEGEND_FIXTURE is a literal in this file with a fixed first
    // entry, so the branch could never legitimately skip — it could only hide
    // the assertion if the fixture were ever emptied.
    const firstEntry = LEGEND_FIXTURE.entries[0]!
    await expect(block.getByText(firstEntry.text)).toBeVisible()

    // Add-entry button
    await expect(block.getByTestId('legend-entry-add-btn')).toBeVisible()
  })

  test('JUNIOR can add journal entry', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/legend')
    const block = page.getByTestId('legend-journal-block')
    await expect(block).toBeVisible()

    const posted: unknown[] = []
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/legend/entries'))
        posted.push(r.postDataJSON())
    })
    await block.getByTestId('legend-entry-add-btn').click()
    const form = page.getByRole('dialog', { name: 'Новий запис' })
    await form.getByLabel('Запис', { exact: true }).fill('Тестовий запис від JUNIOR')
    await form.getByTestId('project-form-submit').click()

    // An entry stays for good, so the press asks first.
    const question = page.getByTestId('legend-entry-confirm')
    await expect(question).toContainText('Тестовий запис від JUNIOR')
    expect(posted).toHaveLength(0)
    await pressOnceRead(question.getByTestId('legend-entry-confirm-add'))

    // While the question is open the form is hidden from the role tree, so the question goes first.
    await expect(question).toBeHidden()
    await expect(form).toBeHidden()
    expect(posted).toEqual([expect.objectContaining({ text: 'Тестовий запис від JUNIOR' })])
  })

  test('SENIOR is redirected away from /legend', async ({ asSenior: page }) => {
    await page.goto('/legend')
    await expect(page.getByTestId('legend-page')).not.toBeVisible({ timeout: 3000 })
    await expect(page).not.toHaveURL('/legend')
  })
})

// ---------------------------------------------------------------------------
// AC6 — Legend persona form: one «Скасувати», a question only when text would be lost
// ---------------------------------------------------------------------------

test.describe('AC6 — Legend persona edit form UX', () => {
  test('closes at once untouched, and asks before typed text is lost', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    await page.goto('/legend')
    const edit = page.getByRole('button', { name: 'Редагувати персону' })
    await edit.click()

    const form = page.getByRole('dialog', { name: 'Персона' })
    const cancel = form.getByRole('button', { name: 'Скасувати', exact: true })
    await expect(cancel).toHaveCount(1)
    await cancel.click()
    await expect(form).toBeHidden()

    await edit.click()
    await form.getByLabel('ПІБ').fill('Зміни які не зберегти')
    await cancel.click()
    const question = page.getByTestId('project-form-discard')
    await pressOnceRead(question.getByRole('button', { name: 'Закрити', exact: true }))
    await expect(form).toBeHidden()
    await expect(page.getByTestId('legend-persona-block')).toContainText(LEGEND_FIXTURE.fullName)

    // The next opening starts from the legend, not from the text that was given up.
    await edit.click()
    await expect(form.getByLabel('ПІБ')).toHaveValue(LEGEND_FIXTURE.fullName)
  })

  test('the cross of the form closes it without a save', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/legend')) writes.push(r.method())
    })
    await page.goto('/legend')
    await page.getByRole('button', { name: 'Редагувати персону' }).click()
    const form = page.getByRole('dialog', { name: 'Персона' })
    await expect(form.getByLabel('ПІБ')).toBeVisible()
    await form.getByTestId('dialog-close').click()
    await expect(form).toBeHidden()
    expect(writes).toEqual([])
  })

  test('a save reads the legend first, writes it once and offers the way back', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    const calls: string[] = []
    page.on('request', (r) => {
      if (r.url().endsWith(`/projects/${JUNIOR_PROJECT.id}/legend`)) calls.push(r.method())
    })
    await page.goto('/legend')
    await page.getByRole('button', { name: 'Редагувати персону' }).click()
    const form = page.getByRole('dialog', { name: 'Персона' })
    await form.getByLabel('Адреса').fill('Львів, вул. Прикладна 7')
    calls.length = 0
    await form.getByTestId('project-form-submit').click()
    await expect(form).toBeHidden()
    expect(calls.slice(0, 2)).toEqual(['GET', 'PUT'])
    expect(calls.filter((method) => method === 'PUT')).toHaveLength(1)
    // The snackbar; the same words are read out from a live region of their own.
    await expect(page.getByLabel('Персону збережено')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Скасувати', exact: true })).toBeVisible()
  })
})

test.describe('Legend — presses that come at once', () => {
  for (const width of [320, 375]) {
    test(`${width}px: the question about an entry takes no press in its first half second`, async ({
      asJunior: page,
    }) => {
      await mockJuniorProjectsAndLegend(page)
      const posted: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.url().endsWith('/legend/entries')) posted.push(r.url())
      })
      await page.setViewportSize({ width, height: 800 })
      await page.goto('/legend')
      await page.getByTestId('legend-entry-add-btn').click()
      const form = page.getByRole('dialog', { name: 'Новий запис' })
      await form.getByLabel('Запис', { exact: true }).fill('Тестовий запис')
      const early = pressEarly(page, 'legend-entry-confirm-add')
      await form.getByTestId('project-form-submit').click()
      await early
      await expect(page.getByTestId('legend-entry-confirm')).toBeVisible()
      expect(posted).toEqual([])
      await pressOnceRead(page.getByTestId('legend-entry-confirm-add'))
      await expect.poll(() => posted.length).toBe(1)
    })
  }

  for (const width of [375, 768, 1440]) {
    for (const [edit, name, field] of [
      ['Редагувати персону', 'Персона', 'Адреса'],
      ['Редагувати кавер-сторі', 'Кавер-сторі', 'Посада для клієнта'],
    ] as const) {
      for (const delay of [0, 100, 250, 450]) {
        test(`${width}px, ${name}: a second press after ${delay} ms saves nothing and asks nothing`, async ({
          asJunior: page,
        }) => {
          await mockJuniorProjectsAndLegend(page)
          const puts: string[] = []
          page.on('request', (r) => {
            if (r.method() === 'PUT' && r.url().endsWith('/legend')) puts.push(r.url())
          })
          await page.setViewportSize({ width, height: 900 })
          await page.goto('/legend')
          await page.getByRole('button', { name: edit }).click()
          const form = page.getByRole('dialog', { name })
          await form.getByLabel(field).fill('Тестове значення')
          const save = form.getByTestId('project-form-submit')
          const { x, y } = await pointAtRest(save)
          await page.mouse.click(x, y)
          await page.waitForTimeout(delay)
          await page.mouse.click(x, y)
          await expect(form).toHaveCount(0)
          await expect(page.getByTestId('project-form-discard')).toHaveCount(0)
          expect(puts).toHaveLength(1)
        })
      }
    }
  }

  for (const width of [320, 375, 768, 1024, 1280, 1440]) {
    test(`${width}px: the message of a saved persona is not under the press, and its way back waits`, async ({
      asJunior: page,
    }) => {
      await mockJuniorProjectsAndLegend(page)
      const puts: string[] = []
      page.on('request', (r) => {
        if (r.method() === 'PUT' && r.url().endsWith('/legend')) puts.push(r.url())
      })
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/legend')
      await page.getByRole('button', { name: 'Редагувати персону' }).click()
      const form = page.getByRole('dialog', { name: 'Персона' })
      await form.getByLabel('Адреса').fill('Львів, вул. Прикладна 7')
      const save = form.getByTestId('project-form-submit')
      const at = await pointAtRest(save)
      const early = pressEarly(page, '[data-testid="floating-stack"] button')
      await save.click()
      await early
      const message = page.getByLabel('Персону збережено')
      const undo = message.getByRole('button', { name: 'Скасувати' })
      await expect(message).toBeVisible()
      const box = (await message.boundingBox())!
      const inside =
        at.x > box.x && at.x < box.x + box.width && at.y > box.y && at.y < box.y + box.height
      expect(inside, `${JSON.stringify(box)} over ${JSON.stringify(at)}`).toBe(false)
      // On a phone it leaves the place of the round add button free, from 640 px it is centred.
      const middle = width < 640 ? (12 + width - 80) / 2 : width / 2
      expect(Math.abs(box.x + box.width / 2 - middle)).toBeLessThanOrEqual(1)
      const words = await message.getByText('Персону збережено').evaluate((el) => {
        const text = el.firstChild!
        return [...text.textContent!.matchAll(/\S+/g)].map(({ 0: word, index }) => {
          const range = document.createRange()
          range.setStart(text, index)
          range.setEnd(text, index + word.length)
          return range.getClientRects().length
        })
      })
      expect(words).toEqual([1, 1])
      expect(puts).toHaveLength(1)
      await pressOnceRead(undo)
      await expect.poll(() => puts.length).toBe(2)
    })
  }
})

test.describe('Legend — the tap that closed a form', () => {
  test.use({ hasTouch: true })
  const type = async (page: import('@playwright/test').Page, edit: string, field: string) => {
    await page.getByRole('button', { name: edit }).click()
    await page.getByRole('dialog').getByLabel(field, { exact: true }).fill('Тестове значення')
    return page.getByTestId('project-form-submit')
  }
  const FORMS: [
    string,
    (page: import('@playwright/test').Page) => Promise<import('@playwright/test').Locator>,
  ][] = [
    ['the persona', (page) => type(page, 'Редагувати персону', 'Адреса')],
    ['the cover story', (page) => type(page, 'Редагувати кавер-сторі', 'Посада для клієнта')],
    [
      'a journal entry',
      async (page) => {
        await page.getByTestId('legend-entry-add-btn').click()
        const form = page.getByRole('dialog', { name: 'Новий запис' })
        await form.getByLabel('Запис', { exact: true }).fill('Тестовий запис')
        await form.getByTestId('project-form-submit').click()
        return page.getByTestId('legend-entry-confirm-add')
      },
    ],
    [
      'the question about typed text',
      async (page) => {
        await type(page, 'Редагувати персону', 'Адреса')
        await page.getByTestId('project-form-cancel').click()
        return page.getByTestId('project-form-discard-act')
      },
    ],
  ]
  for (const width of [320, 375])
    for (const [name, opener] of FORMS)
      test(`${width}px, ${name}: its second tap presses nothing behind`, async ({
        asJunior: page,
      }) => {
        test.slow()
        await mockJuniorProjectsAndLegend(page)
        let slow = 0
        await page.route(new RegExp(`${API_RE}/projects/.*`), async (r) => {
          if (r.request().method() !== 'GET') await new Promise((done) => setTimeout(done, slow))
          return r.fallback()
        })
        await page.setViewportSize({ width, height: 700 })
        for (const [wait, gap] of [
          [0, 100],
          [200, 250],
          [0, 450],
          [200, 600],
        ] as const) {
          slow = wait
          await page.goto('/legend')
          const { heard, after, due } = await tapAgainAfterClose(await opener(page), gap)
          const what = `${gap} ms after the close (really ${Math.round(after)}), answer ${wait} ms`
          expect.soft(heard, what).toBe(due)
        }
      })

  for (const [name, opener] of FORMS.slice(0, 3))
    test(`${name}: an answered press sends nothing more`, async ({ asJunior: page }) => {
      await mockJuniorProjectsAndLegend(page)
      let slow = 0
      let sent = 0
      await page.route(new RegExp(`${API_RE}/projects/.*`), async (r) => {
        if (r.request().method() !== 'GET') {
          sent += 1
          await new Promise((done) => setTimeout(done, slow))
        }
        return r.fallback()
      })
      await page.setViewportSize({ width: 375, height: 700 })
      for (const [wait, second] of [
        [0, 'at once'],
        [15, 'at once'],
        [100, 'with the answer'],
      ] as const) {
        slow = wait
        sent = 0
        await page.goto('/legend')
        await pressTwice(await opener(page), second)
        expect.soft(sent, `a press ${second}, answer ${wait} ms`).toBe(1)
      }
    })
})

// ---------------------------------------------------------------------------
// AC7 — Legend: DatePickerField in persona form and journal form
// ---------------------------------------------------------------------------

test.describe('AC7 — DatePickerField in legend forms', () => {
  test('persona edit form has DatePickerField for Дата народження', async ({ asJunior: page }) => {
    // Use legend with no dateOfBirth so DatePickerField shows placeholder text
    const legendNoDob = { ...LEGEND_FIXTURE, dateOfBirth: null }
    await mockJuniorProjectsAndLegend(page, { legend: legendNoDob })

    await page.goto('/legend')
    const block = page.getByTestId('legend-persona-block')
    await expect(block).toBeVisible()

    await block.getByRole('button', { name: 'Редагувати персону' }).click()

    const datePickerBtn = page.getByRole('dialog').getByLabel('Дата народження')
    await expect(datePickerBtn).toBeVisible()
  })

  test('journal add form has DatePickerField for event date, today by default', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/legend')
    const block = page.getByTestId('legend-journal-block')
    await expect(block).toBeVisible()

    await block.getByTestId('legend-entry-add-btn').click()

    const eventDate = page.getByRole('dialog').getByLabel(/Дата події/)
    await expect(eventDate).toBeVisible()
    await expect(eventDate).toContainText(/\d{1,2} .+ \d{4}/)
  })

  test('journal entry item shows eventDate when provided (not createdAt)', async ({
    asJunior: page,
  }) => {
    // Override legend via opts.legend — single handler, no LIFO conflicts
    const legendWithEventDate = {
      ...LEGEND_FIXTURE,
      entries: [
        {
          ...LEGEND_FIXTURE.entries[0]!,
          eventDate: '2026-01-15',
          // createdAt is different to confirm we display eventDate, not createdAt
          createdAt: '2026-01-20T00:00:00.000Z',
        },
      ],
    }

    await mockJuniorProjectsAndLegend(page, { legend: legendWithEventDate })

    await page.goto('/legend')
    const block = page.getByTestId('legend-journal-block')
    await expect(block).toBeVisible()

    const entryItem = block.getByTestId('legend-entry-item').first()
    await expect(entryItem).toBeVisible()
    // eventDate 2026-01-15 → displayed as "15.01.2026" (ru-RU locale)
    await expect(entryItem).toContainText('15.01.2026')
  })
})

// ---------------------------------------------------------------------------
// AC8 (RBAC UI) — JUNIOR gets no defaults prefill in persona form
// ---------------------------------------------------------------------------

test.describe('AC8 — JUNIOR legend persona form has no prefill (defaults=null)', () => {
  test('JUNIOR edit form offers no real name or address', async ({ asJunior: page }) => {
    // No address and defaults=null, as the API returns it for a JUNIOR.
    const emptyLegend = { ...LEGEND_FIXTURE, address: null, defaults: null }
    await mockJuniorProjectsAndLegend(page, { legend: emptyLegend })

    await page.goto('/legend')
    const block = page.getByTestId('legend-persona-block')
    await expect(block).toBeVisible()

    await block.getByRole('button', { name: 'Редагувати персону' }).click()
    const form = page.getByRole('dialog', { name: 'Персона' })

    // The name is the persona's own; nothing of the real senior is offered.
    await expect(form.getByLabel('ПІБ')).toHaveValue(LEGEND_FIXTURE.fullName)

    // Address field must be empty
    const addressInput = form.getByLabel('Адреса')
    await expect(addressInput).toHaveValue('')
  })
})

// ---------------------------------------------------------------------------
// AC3 — JUNIOR sidebar nav
// ---------------------------------------------------------------------------

test.describe('AC3 — JUNIOR sidebar nav', () => {
  test('JUNIOR desktop nav has exactly 6 items (5 role items + «Чекають рішення»)', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()

    const nav = page.getByTestId('junior-nav')
    await expect(nav).toBeVisible()

    // The pending-decisions screen (/pending) is available to ALL roles, so the
    // JUNIOR nav is the 5 role items plus «Чекають рішення».
    const navLinks = nav.getByRole('link')
    await expect(navLinks).toHaveCount(6)
    await expect(nav.locator('a[href="/pending"]')).toBeVisible()
  })

  test('JUNIOR nav contains Мій проєкт, Легенда, Фінанси, Документи, Профіль', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    // task-i18n-stage3a (Task 1), SPEC-H-1: `nav-sidebar.tsx` is migrated —
    // these labels are `uk` catalog entries now, not the pre-migration
    // Russian literals this test used to assert.
    const uk = await loadMessages('uk')

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()

    const nav = page.getByTestId('junior-nav')
    await expect(nav.getByText(assertInCatalog(uk, 'Мій проєкт'))).toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Легенда'))).toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Фінанси'))).toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Документи'))).toBeVisible()
    // App shell v2: the profile is the footer row (avatar, name, role), not a labelled item.
    await expect(nav.locator('a[href="/profile"]')).toBeVisible()
  })

  test('JUNIOR nav does NOT contain Дашборд, Команда, Проєкти, Співбесіди', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    const uk = await loadMessages('uk')

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()

    const nav = page.getByTestId('junior-nav')
    await expect(nav.getByText(assertInCatalog(uk, 'Дашборд'))).not.toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Команда'))).not.toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Проєкти'))).not.toBeVisible()
    await expect(nav.getByText(assertInCatalog(uk, 'Співбесіди'))).not.toBeVisible()
  })

  test('Regression — ADMIN nav is unaffected (no junior-nav testid, more items visible)', async ({
    asAdmin: page,
  }) => {
    // task-i18n-stage3a (Task 1), SPEC-H-1: nav-sidebar.tsx is migrated to
    // uk — the pre-migration 'Проекты' (Russian) literal never matches the
    // current uk 'Проєкти' and silently timed out.
    const uk = await loadMessages('uk')
    await page.goto('/team')

    await expect(page.getByTestId('junior-nav')).not.toBeVisible()

    await expect(page.getByRole('link', { name: assertInCatalog(uk, 'Команда') })).toBeVisible()
    await expect(page.getByRole('link', { name: assertInCatalog(uk, 'Проєкти') })).toBeVisible()
  })

  test('Regression — SENIOR nav is unaffected', async ({ asSenior: page }) => {
    await page.goto('/profile')

    await expect(page.getByTestId('junior-nav')).not.toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// AC4 — Route guards: JUNIOR redirect on forbidden URLs (PR #184 §4)
// ---------------------------------------------------------------------------

test.describe('AC4 — Route guards — JUNIOR redirected from forbidden routes', () => {
  // Forbidden routes for JUNIOR (not in ROUTE_ACCESS['JUNIOR'] list)
  const forbiddenRoutes = ['/projects', '/team', '/users', '/stats']

  for (const route of forbiddenRoutes) {
    test(`JUNIOR on ${route} → redirected to /project`, async ({ asJunior: page }) => {
      // Need minimal mocks so the hub can render after redirect
      await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) => {
        if (r.request().method() !== 'GET') return r.fallback()
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        })
      })

      await page.goto(route)

      // After guard fires: URL changes to /project (role home for JUNIOR)
      await expect(page).toHaveURL('/project', { timeout: 8000 })
      // The forbidden page must not have rendered its content
      await expect(page).not.toHaveURL(route)
    })
  }

  // Allowed routes for JUNIOR — must open without redirect
  const allowedRoutes = [
    { path: '/project', testid: 'junior-hub' },
    { path: '/legend', testid: 'legend-page' },
  ]

  for (const { path, testid } of allowedRoutes) {
    test(`JUNIOR on ${path} → stays on page (not redirected)`, async ({ asJunior: page }) => {
      await mockJuniorProjectsAndLegend(page)

      await page.goto(path)

      // Must stay on intended URL
      await expect(page).toHaveURL(path, { timeout: 8000 })
      await expect(page.getByTestId(testid)).toBeVisible()
    })
  }

  test('JUNIOR on /finance → stays on finance page (allowed)', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/finance')

    // Finance allowed for all roles — must not redirect to /project
    await expect(page).not.toHaveURL('/project', { timeout: 5000 })
    await expect(page).toHaveURL('/finance')
  })

  test('JUNIOR on /documents → stays on documents page (allowed)', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/documents')

    await expect(page).not.toHaveURL('/project', { timeout: 5000 })
    await expect(page).toHaveURL('/documents')
  })
})

// ---------------------------------------------------------------------------
// AC6 — Credentials: hub add-button visible; profile section RBAC (PR #184 §6)
// ---------------------------------------------------------------------------

const CRED_ID = 'e0000000-0000-4000-8000-000000000001'

const CREDENTIAL_FIXTURE = {
  id: CRED_ID,
  projectId: 'a0000000-0000-4000-8000-000000000099',
  label: 'Jira',
  login: 'junior@company.com',
  url: 'https://company.atlassian.net',
  createdAt: '2024-01-15T00:00:00.000Z',
}

/** Mock /api/users/:userId/credentials (user-scoped for ProfileCredentialsSection) */
async function mockUserCredentials(
  page: import('@playwright/test').Page,
  userId: string,
  body: object[],
  status = 200,
) {
  await page.route(new RegExp(`${API_RE}/users/${userId}/credentials$`), (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  })
}

test.describe('AC6 — Credentials visibility', () => {
  test('JUNIOR hub has add-credential button (canAdd=true, round 3 col-span-full)', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)

    await page.goto('/project')
    await expect(page.getByTestId('junior-hub')).toBeVisible()

    // Round 3: credentials are full-width col-span-full, no hr-credentials-row wrapper.
    // credentials-section is rendered directly in the bento grid.
    const credSection = page.getByTestId('credentials-section')
    await expect(credSection).toBeVisible()

    // canAdd=true → add button present (JUNIOR can add credentials to their project)
    const addBtn = credSection.getByTestId('credentials-add-btn')
    await expect(addBtn).toBeVisible()
  })

  test('ADMIN viewing JUNIOR profile: profile-credentials-section visible', async ({
    asAdmin: page,
  }) => {
    // LIFO: register AFTER mockAuthAs (called by asAdmin fixture) to win over the generic handler
    await page.route(new RegExp(`${API_RE}/users/${USERS.junior.id}$`), (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { ...USERS.junior },
          permissions: {
            tabs: ['overview', 'finance', 'projects', 'team', 'requisites', 'documents'],
            actions: [
              'edit-profile',
              'change-role',
              'change-salary',
              'change-requisites',
              'set-note',
              'archive',
            ],
            fields: {
              salary: true,
              share: false,
              paymentMethodKpi: true,
              techStack: true,
              registrationDate: true,
              // ADMIN/HR can see junior credentials (PR #184 §6)
              projectCredentials: true,
            },
          },
          data: {},
        }),
      })
    })

    // Mock user-scoped credentials endpoint → returns a credential
    await mockUserCredentials(page, USERS.junior.id, [CREDENTIAL_FIXTURE])

    // Correct route: /profile/$userId (not /users/$userId)
    await page.goto(`/profile/${USERS.junior.id}`)

    await expect(page.getByTestId('profile-credentials-section')).toBeVisible({ timeout: 8000 })
  })

  test('HR viewing JUNIOR profile: profile-credentials-section visible', async ({ asHr: page }) => {
    await page.route(new RegExp(`${API_RE}/users/${USERS.junior.id}$`), (r) => {
      if (r.request().method() !== 'GET') return r.fallback()
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          user: { ...USERS.junior },
          permissions: {
            tabs: ['overview', 'projects', 'team'],
            actions: [],
            fields: {
              techStack: true,
              registrationDate: true,
              projectCredentials: true,
            },
          },
          data: {},
        }),
      })
    })

    await mockUserCredentials(page, USERS.junior.id, [CREDENTIAL_FIXTURE])

    await page.goto(`/profile/${USERS.junior.id}`)

    await expect(page.getByTestId('profile-credentials-section')).toBeVisible({ timeout: 8000 })
  })

  test('JUNIOR self-view: profile-credentials-section NOT visible', async ({ asJunior: page }) => {
    // Self-view does NOT include projectCredentials permission
    // (the section is only for ADMIN/HR viewers of a junior)
    await page.goto('/profile')

    // profile-credentials-section should NOT be rendered for self-view
    // (permissions.fields.projectCredentials is absent/false in self-view DTO)
    await expect(page.getByTestId('profile-credentials-section')).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// Round 3 — JUNIOR profile: 2 tabs only (overview + requisites, no documents)
// ---------------------------------------------------------------------------

test.describe('Round 3 — JUNIOR profile self-view tabs', () => {
  test('JUNIOR self-view has overview and requisites tabs, documents tab absent', async ({
    asJunior: page,
  }) => {
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()

    // overview tab present
    await expect(page.getByRole('button', { name: 'Огляд' })).toBeVisible()
    // requisites tab present
    await expect(page.getByRole('button', { name: 'Реквізити', exact: true })).toBeVisible()

    // documents tab ABSENT — task-junior-ut-round3 §6a removed it from JUNIOR self-view
    await expect(page.getByRole('button', { name: 'Документи', exact: true })).toHaveCount(0)
  })

  test('JUNIOR self-view: tos-acceptance-card absent (backend withholds tosAcceptedAt)', async ({
    asJunior: page,
  }) => {
    // Backend sets canSeeTos=false for JUNIOR self (task-junior-ut-round3 §6b):
    // tosAcceptedAt is NOT included in data.overview → OverviewTab renders canSeeTos=false
    // → tos-acceptance-card is not rendered.
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: 'Junior Dev' })).toBeVisible()

    // tos-acceptance-card must NOT be present
    await expect(page.getByTestId('tos-acceptance-card')).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// Redesign v2: both pages on every width, and what they ask the server
// ---------------------------------------------------------------------------

test.describe('My project and legend: layout and requests', () => {
  /** Reads of the two pages, by path, without the shell's own. */
  const countReads = (page: import('@playwright/test').Page) => {
    const reads: string[] = []
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname
      if (
        r.method() === 'GET' &&
        /\/(projects|legend|hr-contact|salary-meta|transactions|credentials)$/.test(path)
      )
        reads.push(path.replace(/^.*\/api/, ''))
    })
    return reads
  }

  for (const [path, testid, last] of [
    ['/project', 'junior-hub', 'credentials-section'],
    ['/legend', 'legend-page', 'legend-journal-block'],
  ] as const) {
    test(`${path} reads each source once and nothing on a resize`, async ({ asJunior: page }) => {
      await mockJuniorProjectsAndLegend(page)
      await page.setViewportSize({ width: 1440, height: 900 })
      const reads = countReads(page)
      await page.goto(path)
      await expect(page.getByTestId(last)).toBeVisible()
      await page.waitForLoadState('networkidle')
      const loaded = [...reads]
      expect(loaded.length).toBeGreaterThan(1)
      expect(new Set(loaded).size).toBe(loaded.length)

      for (const width of [1024, 768, 375, 320, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(page.getByTestId(last)).toBeVisible()
        await expect
          .poll(() => page.getByTestId(testid).evaluate((el) => el.scrollWidth - el.clientWidth), {
            message: `horizontal scroll at ${width}`,
          })
          .toBeLessThanOrEqual(0)
      }
      expect(reads).toEqual(loaded)
    })
  }

  test('/project has two columns from 1440 and one below', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/project')
    const facts = page.getByTestId('project-info-card')
    const salary = page.getByTestId('salary-snapshot-card')
    await expect(salary).toBeVisible()
    const box = async (card: typeof facts) => (await card.boundingBox())!
    expect((await box(salary)).y).toBe((await box(facts)).y)
    expect((await box(salary)).width).toBe((await box(facts)).width)
    await page.setViewportSize({ width: 1024, height: 900 })
    await expect.poll(async () => (await box(salary)).x).toBe((await box(facts)).x)
    expect((await box(salary)).width).toBeLessThanOrEqual(760)
  })

  test('/legend of a project that is not among the own ones opens nothing by itself', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    await page.setViewportSize({ width: 320, height: 800 })
    const reads: string[] = []
    page.on('request', (r) => {
      if (r.url().endsWith('/legend')) reads.push(new URL(r.url()).pathname)
    })
    await page.goto('/legend?project=a0000000-0000-4000-8000-0000000000ff')
    const block = page.getByTestId('my-project-unavailable')
    await expect(block).toContainText('Цей проєкт недоступний')
    expect(reads.filter((path) => path.startsWith('/api/'))).toEqual([])
    const own = block.getByRole('button', { name: JUNIOR_PROJECT.companyName })
    expect((await own.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await own.click()
    await expect(page).toHaveURL(`/legend?project=${JUNIOR_PROJECT.id}`)
    await expect(page.getByTestId('legend-persona-block')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  })

  test('/legend actions are 44 px for a finger', async ({ asJunior: page }) => {
    await mockJuniorProjectsAndLegend(page)
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto('/legend')
    for (const name of ['Редагувати персону', 'Редагувати кавер-сторі', 'Додати запис']) {
      const box = await page.getByRole('button', { name }).boundingBox()
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }
  })

  test('the docked form of /legend stands beside the cards, not over them', async ({
    asJunior: page,
  }) => {
    await mockJuniorProjectsAndLegend(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/legend')
    await page.getByTestId('legend-entry-add-btn').click()
    const form = page.getByRole('dialog', { name: 'Новий запис' })
    await expect(form).toBeVisible()
    await expect
      .poll(async () => {
        const card = (await page.getByTestId('legend-journal-block').boundingBox())!
        return card.x + card.width - (await form.boundingBox())!.x
      })
      .toBeLessThanOrEqual(0)
  })
})
