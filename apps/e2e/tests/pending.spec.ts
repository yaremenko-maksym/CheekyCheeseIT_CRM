/**
 * pending.spec.ts — task-pending-screen (position 7c), web-half coverage:
 * AC4 (actions), AC5 (nav badge + footer link), AC6 (empty state — happy
 * path only; loading/error/unknown-kind are unit-tested, not reachable
 * live), AC7 (responsive), and the SR-L-6 widget regression (no /projects
 * request from the dashboard widget). AC1-AC3's server-side masking is the
 * API-half's integration spec, not duplicated here (see
 * mutation-gate-integration-specs.md — this file is real-API/real-UI, not a
 * mock, so it exercises the actual RBAC/masking as a side effect, but that
 * is not what it is asserting on).
 *
 * Real API, real UI — same pattern as project-status-filter-ui.spec.ts:
 * every fixture call hits the real backend (page.request.*), no
 * page.route mocking (one case sets a name and an age in a real answer). Requires the API half's `GET /pending` +
 * `listPendingProposedBy` to already be on this branch — see this task's
 * own "Разделение на две половины" note.
 */
import {
  test as base,
  expect,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  VALID_USDT_WALLET,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import {
  loginViaApi,
  createSeniorProjectViaAPI,
  patchUserSharePercentViaAPI,
  createDropViaAPI,
  cleanupDropViaAPI,
  onboardDropViaAPI,
} from './fixtures'
import { settled } from '../fixtures/settled'
import { jsonValid } from './fixtures/route-helpers'
import { pendingResponseSchema } from '../../../packages/shared/src/schemas/pending'
import { pressOnceRead } from './fixtures/press'

const REAL_API = `${REAL_API_BASE}/api`

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

/**
 * An onboarded SENIOR of this test's own. The badge and the rows on /pending are per user, so a
 * shared seed senior lets a neighbouring test change them between two reads.
 */
const test = base.extend<{ senior: { id: string; email: string; displayName: string } }>({
  senior: async ({ page }, provide) => {
    const suffix = uniqueSuffix()
    const email = `pending-senior-${suffix}@cheekycheese.dev`
    const displayName = `Pending Senior ${suffix}`
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const res = await page.request.post(`${REAL_API}/users`, {
      data: {
        email,
        displayName,
        role: 'SENIOR',
        technicalRoles: ['BACKEND_ENGINEER'],
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: VALID_USDT_WALLET,
        legalFullName: 'Pending Senior Testovych',
        hrIds: [],
      },
    })
    if (!res.ok()) throw new Error(`create SENIOR: HTTP ${res.status()} — ${await res.text()}`)
    const { id } = (await res.json()) as { id: string }
    try {
      await onboardDropViaAPI(page, { dropId: id, dropEmail: email })
      await provide({ id, email, displayName })
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await page.request.delete(`${REAL_API}/users/${id}`)
    }
  },
})

async function deleteProjectViaAPI(page: import('@playwright/test').Page, projectId: string) {
  await page.request.delete(`${REAL_API}/projects/${projectId}`).catch(() => undefined)
}

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

test.describe('/pending — AC4: project approval actions', () => {
  test('SENIOR: confirm a pending project — row disappears, toast, the badge goes away', async ({
    page,
    senior,
  }) => {
    const suffix = uniqueSuffix()
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: senior.email,
      name: `Pending AC4 ${suffix}`,
      companyName: `Pending AC4 Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, senior.email)
      await page.goto('/pending')
      await expect(page.getByTestId('pending-page')).toBeVisible()
      const row = page.getByTestId(`pending-item-row-PROJECT_APPROVAL-${projectId}`)
      await expect(row).toBeVisible()
      await expect(row).toContainText(`Pending AC4 Co ${suffix}`)

      await expect(page.getByTestId('nav-pending-badge').first()).toHaveText('1')

      await pressOnceRead(page.getByTestId(`project-approval-approve-${projectId}`))

      // Anchored on the ROW, not on the company name as free text: the
      // success toast QUOTES that same name ("Проєкт «…» підтверджено"), so a
      // text-based `not.toBeVisible()` would wait out the toast's own 4s
      // lifetime and then assert against a page where it is already gone —
      // which is exactly how this line failed before (measured, not guessed).
      await expect(row).toBeHidden()
      // COPY-M-8 wording ("Проєкт «X» підтверджено" / "Ви підтвердили. Чекаємо …") —
      // asserting the shared substring both branches carry (task-i18n-stage3c-pr3
      // fix-round A: stale RU root updated to the uk translation's own root).
      // Scoped to the Sonner toast container (`[data-sonner-toast]`), not a bare
      // page-wide text match — with real seed data on this page there is ALSO a
      // live "Підтвердити" (Confirm) button on another pending row that shares
      // the same "підтверд" root, which a bare `getByText` resolves as a
      // strict-mode violation (found live, not guessed).
      await expect(page.locator('[data-sonner-toast]').getByText(/підтверд/i)).toBeVisible()

      await expect(page.getByTestId('nav-pending-badge')).toHaveCount(0)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })

  test('SENIOR: reject a pending project with a reason — row disappears, toast; an empty reason is not sent', async ({
    page,
    senior,
  }) => {
    const suffix = uniqueSuffix()
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: senior.email,
      name: `Pending Reject ${suffix}`,
      companyName: `Pending Reject Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, senior.email)
      await page.goto('/pending')
      // Row-anchored for the same reason as the confirm test above — plus
      // the reject DIALOG's own heading quotes the company name too
      // («Відхилити проєкт «…»»), so bare text here is a strict-mode
      // violation the moment the dialog opens.
      const row = page.getByTestId(`pending-item-row-PROJECT_APPROVAL-${projectId}`)
      await expect(row).toBeVisible()
      await expect(row).toContainText(`Pending Reject Co ${suffix}`)

      await pressOnceRead(page.getByTestId(`project-approval-reject-${projectId}`))
      const submit = page.getByTestId('project-approval-reject-submit')
      await submit.click()
      await expect(page.getByText(assertInCatalog(uk, 'Вкажіть причину відмови.'))).toBeVisible()
      await expect(page.getByTestId('project-approval-reject-reason')).toBeFocused()

      await page.getByTestId('project-approval-reject-reason').fill('Нет бюджета на Q4')
      await submit.click()

      await expect(row).toBeHidden()
      await expect(
        page.getByText(assertInCatalog(uk, 'Проєкт відхилено, адміністратор побачить причину')),
      ).toBeVisible()
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })
})

test.describe('/pending — AC4: senior-share approval actions', () => {
  test('SENIOR: confirm a pending base-share change from /pending — row disappears from the Shares section', async ({
    page,
    senior,
  }) => {
    // Propose a base-share change — patchUserSharePercentViaAPI only
    // PROPOSES now (task-pending-share), it does not apply immediately.
    await patchUserSharePercentViaAPI(page, senior.id, { seniorSharePercent: 31 })

    await loginViaApi(page, senior.email)
    await page.goto('/pending')
    // Row-anchored, and deliberately NOT a bare `getByText` of the title:
    // the toast says «Частка за замовчуванням тепер 31%», which CONTAINS
    // the row's title. A text-based "row is gone" assertion would
    // therefore also wait for the toast to expire — and then the toast
    // assertion below could only ever look at an empty toast region
    // (measured: that is exactly how this test failed once).
    const shareRow = page.getByTestId(`pending-item-row-SHARE_APPROVAL-${senior.id}`)
    await expect(shareRow).toBeVisible()
    // The title is the client-rendered `pending.title.SHARE_BASE_MINE`
    // catalog entry (the server only sends titleKind + titleParams).
    await expect(shareRow).toContainText(assertInCatalog(uk, 'Частка за замовчуванням'))
    await expect(page.getByTestId(`pending-share-change-${senior.id}`)).toContainText(/Стане\s*31%/)

    await pressOnceRead(page.getByTestId(`senior-share-approve-user-${senior.id}`))

    // Transient first (a toast outlives neither the wait above nor a long
    // poll), persistent second.
    // task-i18n-stage3a (Task 2): the CLIENT toast (useApproveSeniorShareChange)
    // is now uk via useLingui() — «Частка за замовчуванням тепер 31%». The
    // row's own title above is client-rendered from the server's
    // titleKind (no server prose any more).
    await expect(page.getByText(/Частка за замовчуванням тепер 31%/)).toBeVisible()
    await expect(shareRow).toBeHidden()
  })

  for (const width of [375, 768, 1440]) {
    test(`${width}px: a share row arrives where the first grey row stood`, async ({
      page,
      senior,
    }) => {
      await patchUserSharePercentViaAPI(page, senior.id, { seniorSharePercent: 31 })
      await loginViaApi(page, senior.email)
      await page.setViewportSize({ width, height: 900 })
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route(/\/api\/pending(\?.*)?$/, async (route) => {
        await gate
        // The name and the age decide where the line wraps, and both are up to the database: here they
        // are the ones of the grey row, so what is compared is the layout on whatever font there is.
        const { mine, ...rest } = await (await route.fetch()).json()
        await jsonValid(route, pendingResponseSchema, {
          ...rest,
          mine: mine.map((item: object) => ({
            ...item,
            proposedBy: 'Kateryna Kovalchuk',
            createdAt: new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(),
          })),
        })
      })
      await page.goto('/pending')
      const place = async (testId: string) => {
        const row = page.getByTestId(testId).first()
        await expect(row).toBeVisible()
        const box = (await row.boundingBox())!
        return [box.x, box.y, box.width, box.height].map(Math.round)
      }
      await expect(page.getByTestId('pending-loading')).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const grey = await place('pending-loading-row')
      release()
      expect(await place(`pending-item-row-SHARE_APPROVAL-${senior.id}`)).toEqual(grey)
    })
  }

  test('ADMIN: sees a pending base-share proposal under «Awaiting others’ decisions» and can cancel it', async ({
    page,
    senior,
  }) => {
    await patchUserSharePercentViaAPI(page, senior.id, { seniorSharePercent: 33 })

    await page.goto('/pending')
    // Row-anchored: the person's name is in the row title («Частка за
    // замовчуванням, {ім’я}», COPY-M-4), and the same name also appears in the
    // users list this ADMIN view renders elsewhere — matching it as free
    // text is a strict-mode violation by construction.
    // (Before COPY-M-4 the name was printed twice inside this row alone:
    // as the whole title AND in the «ждём: …» meta. That duplicate is what
    // the finding removed.)
    const row = page.getByTestId(`pending-item-row-SHARE_APPROVAL-${senior.id}`)
    await expect(row).toBeVisible()
    await expect(row).toContainText(senior.displayName)

    await row.getByTestId('cancel-pending-share-user').click()
    await pressOnceRead(page.getByTestId('cancel-pending-share-confirm-button-user'))

    await expect(row).toBeHidden()
  })
})

test.describe('/pending — AC5: nav badge + notifications-bell footer link', () => {
  test('a freshly created, unattached DROP has no badge (mine.length === 0)', async ({ page }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId, email } = await createDropViaAPI(page, {
      email: `pending-badge-${suffix}@cheekycheese.dev`,
      displayName: `Pending Badge Drop ${suffix}`,
      hrEmails: [SEED_EMAILS.hrA],
    })

    try {
      await loginViaApi(page, email)
      await page.goto('/')
      await expect(page.getByTestId('nav-pending-badge')).toHaveCount(0)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  test('notifications-bell footer link navigates to /pending and closes the dropdown', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    await page.goto('/')
    await page.getByTestId('notifications-bell-trigger').click()
    await expect(page.getByTestId('notifications-bell-dropdown')).toBeVisible()

    await page.getByTestId('notifications-bell-footer-pending-link').click()

    await expect(page).toHaveURL(/\/pending$/)
    await expect(page.getByTestId('notifications-bell-dropdown')).not.toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// AC6 — the CONTRACT_TO_SIGN row has NO live E2E, on purpose (integration
// decision 6, 2026-09-11).
//
// A user whose contract is still unsigned never reaches this screen: the
// server refuses every non-onboarding endpoint for them, `GET /pending`
// included. Measured against the running stack, not assumed:
//
//   GET /api/pending as dmytro.marchenko (seeded READY_TO_SIGN)
//   → 403 {"error":"ONBOARDING_REQUIRED","missing":["contract","tos"]}
//
// and the web router redirects the same user to /onboarding before the route
// even mounts (`_authenticated/route.tsx`'s onboarding gate). The kind stays
// in the schema and in the aggregate — it becomes reachable the day a
// contract appears for an ALREADY-onboarded user — and it keeps its
// server-side coverage (`pending.integration.spec.ts` AC1's
// JUNIOR/HR cases build it against a real Postgres) plus its
// client-side rendering coverage (`PendingItemRow.test.tsx`'s
// CONTRACT_TO_SIGN cases). What cannot exist today is the live browser path,
// so there is no test pretending to walk it.
// ---------------------------------------------------------------------------

test.describe('/pending — AC7: responsive', () => {
  const WIDTHS = [320, 375, 768, 1024, 1280, 1440, 1920]

  test('no horizontal overflow at any tested width, with an 80-character project title', async ({
    page,
    senior,
  }) => {
    const suffix = uniqueSuffix()
    const longTitle = 'A'.repeat(76) + suffix.slice(0, 4) // 80 chars total, unique enough to isolate

    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: senior.email,
      name: `AC7 ${suffix}`,
      companyName: longTitle,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, senior.email)
      const reads: string[] = []
      page.on('request', (request) => {
        if (/\/api\/pending(\?|$)/.test(request.url())) reads.push(request.url())
      })
      await page.goto('/pending')
      await expect(page.getByTestId(`pending-item-row-PROJECT_APPROVAL-${projectId}`)).toBeVisible()
      // The badge of the shell and the page share one request.
      expect(reads).toHaveLength(1)

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await settled(page)

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        )
        expect(overflow, `horizontal overflow at ${width}px`).toBe(false)

        const row = page.getByTestId(`pending-item-row-PROJECT_APPROVAL-${projectId}`)
        const rowBox = await row.boundingBox()
        expect(rowBox, `row not measurable at ${width}px`).not.toBeNull()
        expect(
          (rowBox as { x: number; width: number }).x +
            (rowBox as { x: number; width: number }).width,
          `row right edge past viewport at ${width}px`,
        ).toBeLessThanOrEqual(width + 1)
      }
      expect(reads, 'a new width must not read the list again').toHaveLength(1)

      // Separate loop (not a branch inside the one above — playwright/no-
      // conditional-expect forbids expect() under an if): touch-target
      // floor only applies at the two mobile widths (responsive-design.md).
      for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 900 })
        // `expect.poll`, not a fixed wait + one measurement: the rows sit in
        // a framer-motion `layout` list, and a viewport change starts a
        // layout transition whose transform is included in
        // `boundingBox()`. A single read 100 ms in caught the button
        // mid-transition at 40.4px — the settled value is 44 (h-11). Polling
        // asserts the value the user actually ends up with, without
        // hard-coding how long the animation happens to take.
        await expect
          .poll(
            async () =>
              (await page.getByTestId(`project-approval-approve-${projectId}`).boundingBox())
                ?.height ?? 0,
            { message: `touch target < 44px at ${width}px`, timeout: 5000 },
          )
          .toBeGreaterThanOrEqual(44)
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })
})

test.describe('/pending — SR-L-6: dashboard widget reads GET /pending, never GET /projects', () => {
  test('DROP dashboard load requests /pending for the widget, and never requests /projects', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId, email } = await createDropViaAPI(page, {
      email: `pending-widget-${suffix}@cheekycheese.dev`,
      displayName: `Pending Widget Drop ${suffix}`,
      hrEmails: [SEED_EMAILS.hrA],
    })

    try {
      // Backlog item 139 (same requirement drop-distribution.spec.ts's own
      // comment names): a freshly created DROP has an unsigned contract —
      // OnboardingGuard's client-side redirect gate sends them to
      // /onboarding on the VERY FIRST navigation, before the dashboard (and
      // therefore the widget under test) ever mounts. Measured live: without
      // this call, `page.goto('/')` renders the onboarding wizard's "Шаг 1
      // из 2 — Подписание контракта" screen, and the widget's own /pending
      // fetch never fires at all — this is not a timing race, the dashboard
      // route never mounts.
      await onboardDropViaAPI(page, { dropId, dropEmail: email })
      await loginViaApi(page, email)

      const requestedUrls: string[] = []
      page.on('request', (req) => {
        const url = req.url()
        if (url.includes('/api/pending') || url.includes('/api/projects')) requestedUrls.push(url)
      })

      // Both dashboard blocks have mounted and asked for their data.
      const answers = [/\/api\/pending/, /\/api\/projects\/drop\/me/].map((url) =>
        page.waitForResponse(url),
      )
      await page.goto('/')
      await Promise.all(answers)
      // Proves an absence: no event marks "a third block will not ask later".
      await page.waitForTimeout(500)

      expect(requestedUrls.some((u) => u.includes('/api/pending'))).toBe(true)
      // The LIST endpoint specifically — `/api/projects` or
      // `/api/projects?...` — not any path that merely starts with it. SR-L-6
      // is about the full, unmasked `ProjectDto[]` reaching a DROP; the
      // dashboard's own `GET /api/projects/drop/me` is a different,
      // drop-scoped endpoint returning `DropProjectDto` (no `rate`, no
      // `notesGeneral`, no `members[].email`) and has always been part of
      // this screen. A plain `.includes('/api/projects')` failed on it —
      // measured on the live stack, not assumed.
      expect(requestedUrls.filter((u) => /\/api\/projects(\?|$)/.test(u))).toEqual([])
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await cleanupDropViaAPI(page, dropId)
    }
  })
})
