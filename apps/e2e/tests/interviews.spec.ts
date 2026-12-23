import { test, expect, INTERVIEWS, USERS, mockAuthAs, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import type { Locator, Page } from '@playwright/test'
import type { MockUser } from './fixtures/mock-data'

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

// ---------------------------------------------------------------------------
// Stage labels — отражают реальные значения из constants.ts:
//   HR_SCREEN → 'HR-скринінг', ENGLISH_CHECK → 'Англійська', TECH_INTERVIEW → 'Технічна',
//   FINAL_INTERVIEW → 'Фінальна', CLIENT_INTERVIEW → 'З клієнтом',
//   HIRED → 'Найнято', REJECTED → 'Відмова', ARCHIVED → 'Архів'.
// OFFER_RECEIVED больше не входит в ACTIVE_STAGES (заменён на CLIENT_INTERVIEW).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// SHARED hydration-safe helpers — apply to EVERY test that opens the detail
// sheet or otherwise interacts with the Kanban board.
//
// Root cause of the recurring BUG2 sheet flake (CI prod-build, workers:1),
// confirmed via repeat-each=20 reproduction on this branch:
//   page.goto('/interviews') resolves once the HTML document is received, but
//   React hydration + TanStack Query data fetch + Framer Motion column
//   animations (the cards container: opacity 0→1 duration 0.4 + delay 0.1, and
//   each column: opacity/y duration 0.3 + delay idx*0.05) all continue
//   asynchronously AFTER goto resolves.  The InterviewCard's onClick
//   (= onCardClick → setSelectedCard) only fires once the card div is mounted
//   AND its Framer Motion wrapper has finished the opacity transition (until
//   then the parent has opacity:0 and pointer-events are effectively inert).
//   A bare `.click({ force:true })` immediately after goto therefore lands
//   before the handler is live → setSelectedCard() is never called →
//   `interview-detail-sheet` never mounts → `expect(sheet).toBeVisible()`
//   times out.  The window is widened under prod-build + workers:1 (warm,
//   single-threaded event loop) and for asAdmin (extra API fixtures —
//   senior-summary, admin/summary, users list — mount and resolve
//   concurrently, lengthening the hydration window).
//
// Fix strategy (deterministic, NO waitForTimeout / NO retry-count masking of
// timing — the retry below is a single bounded fallback for the documented
// Framer-Motion pointer-suspension frame, not a sleep):
//   1. Wait for the `interviews-page` testid → isLoading=false, the board
//      (DndContext + columns) is rendered (not the skeleton branch).
//   2. Wait for the target card itself toBeVisible → its Framer Motion column
//      wrapper finished the opacity 0→1 transition, so pointer events land.
//   3. click({ force:true }) — still required because useSortable sets
//      aria-disabled="true" when canDrag=false (SENIOR); Playwright's
//      actionability check rejects aria-disabled elements without force.
//   4. If the sheet is not visible within 3 s, retry the click once. Covers
//      the rare frame where the pointer event arrives while Framer Motion has
//      pointer-events momentarily suspended mid-transition.
// ---------------------------------------------------------------------------

/** Wait until the Kanban board has hydrated and finished its entry animation. */
async function waitForBoardReady(page: Page) {
  // Gate 1: board finished loading (isLoading=false → DndContext + columns
  // rendered instead of the <Skeleton> branch).
  await expect(page.getByTestId('interviews-page')).toBeVisible()
  // Gate 2: a stage header is painted → the column motion.div opacity 0→1 has
  // started resolving and the board is interactive.
  await expect(page.getByText(assertInCatalog(uk, 'HR-скринінг')).first()).toBeVisible()
}

/**
 * Open the InterviewDetailSheet for the card with the given company name,
 * defending against the hydration/animation race (see block comment above).
 */
async function openInterviewSheet(page: Page, companyName: string) {
  await waitForBoardReady(page)
  // The card is a useSortable div that dnd-kit decorates with role="button"
  // (via spread {...attributes}); .filter({ hasText }) scopes to the company.
  const card = page.getByRole('button').filter({ hasText: companyName }).first()
  // Gate: card visible → its Framer Motion column wrapper opacity transition is
  // complete, pointer-events are active.
  await expect(card).toBeVisible()
  // force:true: useSortable sets aria-disabled when canDrag=false (SENIOR).
  await card.click({ force: true })
  const sheet = page.getByTestId('interview-detail-sheet')
  try {
    await expect(sheet).toBeVisible({ timeout: 3000 })
  } catch {
    // Single bounded fallback: the pointer event landed in a Framer Motion
    // frame with pointer-events suspended. Re-issue the click once.
    await card.click({ force: true })
    await expect(sheet).toBeVisible({ timeout: 8000 })
  }
  return sheet
}

/**
 * The redesigned detail moves a card through its «Стадія» row: the row opens the stage picker,
 * which lists every stage (the current one marked «зараз»).
 */
async function openStagePicker(page: Page, sheet: Locator) {
  await sheet
    .getByRole('button', { name: new RegExp(`^${assertInCatalog(uk, 'Стадія')} `) })
    .click()
  const picker = page.getByRole('dialog', { name: assertInCatalog(uk, 'Перемістити на стадію') })
  await expect(picker).toBeVisible()
  return picker
}

async function pickStageInDetail(page: Page, sheet: Locator, stageLabel: string) {
  const picker = await openStagePicker(page, sheet)
  await picker.getByRole('button', { name: stageLabel, exact: true }).click()
}

/** A PATCH /interviews/:id/move, registered before the action that sends it. */
function nextMove(page: Page) {
  return page.waitForRequest((req) => req.url().includes('/move') && req.method() === 'PATCH')
}

test.describe('Interviews (Kanban) page', () => {
  // -------------------------------------------------------------------------
  // RBAC access
  // -------------------------------------------------------------------------

  test.describe('Access control', () => {
    test('JUNIOR on /interviews → redirected to /project (route-guard PR #184)', async ({
      asJunior: page,
    }) => {
      // PR #184 replaced the in-page «Нет доступа к разделу» panel with a
      // declarative beforeLoad redirect in CrmLayout. JUNIOR is not in the
      // allowed roles for /interviews → guard redirects to /project.
      await page.route(/\/api\/projects(\?.*)?$/, (r) => {
        if (r.request().method() !== 'GET') return r.fallback()
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        })
      })
      await page.goto('/interviews')
      await expect(page).toHaveURL('/project', { timeout: 8000 })
      await expect(page).not.toHaveURL('/interviews')
    })

    test('SENIOR sees kanban board', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      await expect(page.getByTestId('interviews-page')).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'HR-скринінг')).first()).toBeVisible()
    })

    test('HR sees kanban board with senior selector', async ({ asHr: page }) => {
      await page.goto('/interviews')
      await expect(page.getByText(assertInCatalog(uk, 'HR-скринінг')).first()).toBeVisible()
      // HR has a native <select> senior selector
      await expect(page.locator('select').first()).toBeVisible()
    })

    test('ADMIN sees kanban board with senior selector', async ({ asAdmin: page }) => {
      await page.goto('/interviews')
      await expect(page.getByText(assertInCatalog(uk, 'HR-скринінг')).first()).toBeVisible()
    })
  })

  // -------------------------------------------------------------------------
  // Kanban board rendering
  // -------------------------------------------------------------------------

  test.describe('Board rendering', () => {
    test('renders all active stage columns including SUBMITTED and CLIENT_INTERVIEW', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      for (const label of [
        // task-sources-07c: SUBMITTED is the first active column and the one a
        // senior does not create — an HR submission on the vacancy queue puts the
        // card here. It must render for a SENIOR viewer like every other column.
        assertInCatalog(uk, 'Надіслано'),
        assertInCatalog(uk, 'HR-скринінг'),
        assertInCatalog(uk, 'Англійська'),
        assertInCatalog(uk, 'Технічна'),
        assertInCatalog(uk, 'Фінальна'),
        assertInCatalog(uk, 'З клієнтом'),
        assertInCatalog(uk, 'Оффер'),
      ]) {
        await expect(page.getByText(label, { exact: false }).first()).toBeVisible()
      }
    })

    test('shows interview cards in correct columns', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      await expect(page.getByText('Acme Corp')).toBeVisible()
      await expect(page.getByText('Beta Startup')).toBeVisible()
    })

    // The redesign moved the vacancy link from the card into the detail («Вакансія» row).
    test('detail shows the vacancy URL link when present', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      await expect(
        sheet.getByRole('link', { name: assertInCatalog(uk, 'Відкрити вакансію') }),
      ).toHaveAttribute('href', 'https://jobs.acme.com/senior-dev')
    })

    test('terminal stage columns rendered alongside active ones', async ({ asSenior: page }) => {
      // Reality: терминальные стейджи (HIRED/REJECTED/ARCHIVED) рендерятся
      // как отдельные колонки рядом с активными — нет collapsible "Архив" секции.
      await page.goto('/interviews')
      await expect(page.getByText(assertInCatalog(uk, 'Найнято')).first()).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'Відмова')).first()).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'Архів')).first()).toBeVisible()
    })

    test('backlog 468: an archived card HR submitted again shows the mark, on the board and in the sheet', async ({
      asSenior: page,
    }) => {
      const mark = assertInCatalog(uk, 'Подано повторно')
      await page.route(new RegExp(`${API_RE}/interviews(\\?.*)?$`), (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([
            { ...INTERVIEWS[0], stage: 'ARCHIVED', resubmitted: true },
            { ...INTERVIEWS[1], stage: 'ARCHIVED', resubmitted: false },
          ]),
        }),
      )
      await page.goto('/interviews')
      await waitForBoardReady(page)
      const cardOf = (company: string) =>
        page.getByRole('button').filter({ hasText: company }).first()
      await expect(cardOf('Acme Corp').getByText(mark)).toBeVisible()
      await expect(cardOf('Beta Startup')).toBeVisible()
      await expect(cardOf('Beta Startup').getByText(mark)).toHaveCount(0)

      // The mark moves the centre of the card onto its links, so click the company name.
      await cardOf('Acme Corp').getByText('Acme Corp', { exact: true }).click({ force: true })
      await expect(page.getByTestId('interview-detail-sheet').getByText(mark)).toBeVisible()
    })
  })

  // -------------------------------------------------------------------------
  // Create interview dialog
  // -------------------------------------------------------------------------

  test.describe('Create interview', () => {
    test('SENIOR can open create dialog', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      await waitForBoardReady(page)
      await page
        .getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Нова співбесіда'), 'i') })
        .click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(
        page.getByRole('heading', { name: assertInCatalog(uk, 'Нова співбесіда') }),
      ).toBeVisible()
    })

    test('HR sees senior selector when creating interview', async ({ asHr: page }) => {
      await page.goto('/interviews')
      await waitForBoardReady(page)
      await page
        .getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Нова співбесіда'), 'i') })
        .click()
      await expect(page.getByRole('dialog')).toBeVisible()
    })

    test('cancel closes dialog without POST', async ({ asSenior: page }) => {
      let postCalled = false
      page.on('request', (req) => {
        if (req.url().includes('/interviews') && req.method() === 'POST') postCalled = true
      })

      await page.goto('/interviews')
      await waitForBoardReady(page)
      await page
        .getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Нова співбесіда'), 'i') })
        .click()
      await page
        .getByRole('button', { name: new RegExp(assertInCatalog(uk, 'Скасувати'), 'i') })
        .click()
      await expect(page.getByRole('dialog')).not.toBeVisible()
      expect(postCalled).toBe(false)
    })
  })

  // -------------------------------------------------------------------------
  // CLIENT_INTERVIEW stage functionality
  // -------------------------------------------------------------------------

  test.describe('CLIENT_INTERVIEW stage', () => {
    test('CLIENT_INTERVIEW stage is positioned between FINAL_INTERVIEW and terminal stages', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      // CLIENT_INTERVIEW ("Client") should be the last active stage before terminal stages
      for (const label of [
        assertInCatalog(uk, 'HR-скринінг'),
        assertInCatalog(uk, 'Англійська'),
        assertInCatalog(uk, 'Технічна'),
        assertInCatalog(uk, 'Фінальна'),
        assertInCatalog(uk, 'З клієнтом'),
      ]) {
        await expect(page.getByText(label, { exact: false }).first()).toBeVisible()
      }
      // Verify terminal stages are separate
      await expect(page.getByText(assertInCatalog(uk, 'Найнято')).first()).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'Відмова')).first()).toBeVisible()
      await expect(page.getByText(assertInCatalog(uk, 'Архів')).first()).toBeVisible()
    })

    test('move interview through CLIENT_INTERVIEW stage', async ({ asSenior: page }) => {
      await page.goto('/interviews')

      // For SENIOR canDrag=false so the card has aria-disabled="true" (useSortable
      // disabled prop). The shared helper gates on board-ready + card-visible
      // before clicking and retries the click once if the sheet does not open.
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      // The detail's «Стадія» row opens the stage picker (the per-stage buttons are gone).
      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'З клієнтом'))
      const req = await moveReq
      expect(req.method()).toBe('PATCH')
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ stage: 'CLIENT_INTERVIEW' })
    })

    test('move to next stage sends PATCH /move request', async ({ asSenior: page }) => {
      await page.goto('/interviews')

      const sheet = await openInterviewSheet(page, 'Acme Corp')

      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Англійська'))
      const req = await moveReq

      expect(req.method()).toBe('PATCH')
      expect(req.url()).toContain(`/interviews/${INTERVIEWS[0]!.id}/move`)
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ stage: 'ENGLISH_CHECK' })
    })
  })

  // -------------------------------------------------------------------------
  // Interview detail sheet
  // -------------------------------------------------------------------------

  test.describe('Interview detail sheet', () => {
    test('opens detail sheet on card click', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      // openInterviewSheet already asserts the sheet (testid) is visible; this
      // test additionally confirms the dialog/complementary role is present.
      await openInterviewSheet(page, 'Acme Corp')
      await expect(
        page.getByRole('dialog').or(page.locator('[role="complementary"]')),
      ).toBeVisible()
    })

    test('the stage row of an HR_SCREEN card opens a picker that offers the next stage', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      const picker = await openStagePicker(page, sheet)
      // The current stage is marked, the next one (English) is offered.
      await expect(picker.locator('[aria-current="true"]')).toContainText(
        assertInCatalog(uk, 'HR-скринінг'),
      )
      await expect(
        picker.getByRole('button', { name: assertInCatalog(uk, 'Англійська'), exact: true }),
      ).toBeVisible()
    })

    test('move to next stage sends PATCH /move request', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Англійська'))
      expect(JSON.parse((await moveReq).postData() ?? '{}')).toMatchObject({
        stage: 'ENGLISH_CHECK',
      })
    })

    test('CLIENT_INTERVIEW stage is positioned between FINAL_INTERVIEW and terminal stages', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      await expect(
        page.getByText(assertInCatalog(uk, 'Фінальна'), { exact: false }).first(),
      ).toBeVisible()
      await expect(
        page.getByText(assertInCatalog(uk, 'З клієнтом'), { exact: false }).first(),
      ).toBeVisible()
    })

    test('move interview through CLIENT_INTERVIEW stage', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      // The picker always lists CLIENT_INTERVIEW, so the old runtime skip is gone: the payload
      // assertion is unconditional.
      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'З клієнтом'))
      const req = await moveReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ stage: 'CLIENT_INTERVIEW' })
    })

    test('terminal stage buttons (Нанят / Отказ / Архив) visible for SENIOR own board', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      const picker = await openStagePicker(page, sheet)

      for (const label of ['Найнято', 'Відмова', 'Архів']) {
        await expect(
          picker.getByRole('button', { name: assertInCatalog(uk, label), exact: true }),
        ).toBeVisible()
      }
    })

    test('picking «Найнято» asks first, then sends move request with HIRED stage', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      // The redesign put a confirm step before a SENIOR hire (HireConfirmDialog).
      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Найнято'))
      const confirm = page.getByRole('alertdialog', {
        name: assertInCatalog(uk, 'Перемістити на стадію «Найнято»?'),
      })
      await confirm.getByRole('button', { name: assertInCatalog(uk, 'Перемістити') }).click()
      const req = await moveReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ stage: 'HIRED' })
    })

    test('clicking "Отказ" sends move request with REJECTED stage', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Відмова'))
      const req = await moveReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ stage: 'REJECTED' })
    })

    test('SENIOR can edit notes and save', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      // openInterviewSheet gates on the sheet being open so the form inputs are
      // mounted before we touch them.
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      // The redesigned detail opens read-only; «Редагувати» shows the form.
      await sheet.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await expect(page.getByPlaceholder('React, Node.js, AWS')).toBeVisible()

      const patchReq = page.waitForRequest(
        (req) =>
          req.url().includes(`/interviews/${INTERVIEWS[0]!.id}`) &&
          req.method() === 'PATCH' &&
          !req.url().includes('/move'),
      )

      // notesTechStack — input with placeholder "React, Node.js, AWS"
      await page.getByPlaceholder('React, Node.js, AWS').fill('TypeScript, GraphQL')
      // Save button enabled only when form isDirty
      await page
        .getByRole('button', {
          name: new RegExp(
            `^${assertInCatalog(uk, 'Зберегти')}|${assertInCatalog(uk, 'Збереження…')}`,
            'i',
          ),
        })
        .click()

      const req = await patchReq
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
      expect(body.notesTechStack).toBe('TypeScript, GraphQL')
    })

    test('ADMIN sees "Удалить карточку" delete button in detail sheet', async ({
      asAdmin: page,
    }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      await expect(
        sheet.getByRole('button', { name: assertInCatalog(uk, 'Видалити співбесіду') }),
      ).toBeVisible()
    })

    test('SENIOR does not see delete button (no canDelete)', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      // The read view rendered (its heading), so the absence below is read from it.
      await expect(sheet.getByRole('heading', { name: 'Acme Corp' })).toBeVisible()
      await expect(
        sheet.getByRole('button', { name: assertInCatalog(uk, 'Видалити співбесіду') }),
      ).toHaveCount(0)
    })
  })

  // -------------------------------------------------------------------------
  // Delete interview (ADMIN only)
  // -------------------------------------------------------------------------

  test.describe('Delete interview', () => {
    test('ADMIN: clicking delete opens confirm dialog', async ({ asAdmin: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      await sheet.getByRole('button', { name: assertInCatalog(uk, 'Видалити співбесіду') }).click()
      await expect(
        page
          .getByTestId('confirm-delete-dialog')
          .getByText(assertInCatalog(uk, 'Видалити співбесіду?')),
      ).toBeVisible()
    })

    test('ADMIN: confirm delete sends DELETE request', async ({ asAdmin: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      const deleteReq = page.waitForRequest(
        (req) =>
          req.url().includes(`/interviews/${INTERVIEWS[0]!.id}`) && req.method() === 'DELETE',
      )

      await sheet.getByRole('button', { name: assertInCatalog(uk, 'Видалити співбесіду') }).click()
      await page
        .getByTestId('confirm-delete-dialog')
        .getByRole('button', { name: assertInCatalog(uk, 'Видалити'), exact: true })
        .click()
      expect((await deleteReq).method()).toBe('DELETE')
    })
  })

  // -------------------------------------------------------------------------
  // CLIENT_INTERVIEW Stage Tests - новый стейдж между FINAL_INTERVIEW и OFFER_RECEIVED
  // -------------------------------------------------------------------------

  test.describe('CLIENT_INTERVIEW stage', () => {
    test('CLIENT_INTERVIEW stage column renders with correct label', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      await expect(
        page.getByText(assertInCatalog(uk, 'З клієнтом'), { exact: false }).first(),
      ).toBeVisible()
    })

    test('clicking "Client →" sends move request with CLIENT_INTERVIEW stage', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      // Final Stage Corp lives in the FINAL_INTERVIEW column → next stage is
      // CLIENT_INTERVIEW, so its sheet exposes a "Client →" move button.
      const sheet = await openInterviewSheet(page, 'Final Stage Corp')

      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'З клієнтом'))
      const req = await moveReq
      expect(JSON.parse(req.postData() ?? '{}')).toMatchObject({ stage: 'CLIENT_INTERVIEW' })
    })

    test('CLIENT_INTERVIEW is in correct position in stage flow', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      // Проверяем правильный порядок колонок: Final → Client → Offer
      await expect(
        page.getByText(assertInCatalog(uk, 'Фінальна'), { exact: true }).first(),
      ).toBeVisible()
      await expect(
        page.getByText(assertInCatalog(uk, 'З клієнтом'), { exact: true }).first(),
      ).toBeVisible()
      await expect(
        page.getByText(assertInCatalog(uk, 'Оффер'), { exact: true }).first(),
      ).toBeVisible()
    })
  })

  // -------------------------------------------------------------------------
  // Edge cases
  // -------------------------------------------------------------------------

  test.describe('Edge cases', () => {
    test('empty board renders stage columns without crash', async ({ page }) => {
      await mockAuthAs(page, USERS.senior)
      await page.route(new RegExp(`${API_RE}/interviews(\\?.*)?$`), (r) =>
        r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      )
      await page.goto('/interviews')
      await expect(page.getByText(assertInCatalog(uk, 'HR-скринінг')).first()).toBeVisible()
    })

    // The redesign (ffd1897fc «only MANAGER waits for seniors») lets ADMIN and HR open the «усі»
    // board without the seniors list; only a MANAGER, whose writable boards come from that list,
    // still waits for it. ADMIN and HR get the inverse check below.
    for (const role of ['ADMIN', 'HR'] as const) {
      test(`${role}: the board does not wait for the seniors list`, async ({ page }) => {
        await mockAuthAs(page, { ...USERS.hr, role } as unknown as MockUser)
        let answer = () => {}
        const held = new Promise<void>((resolve) => (answer = resolve))
        await page.route(new RegExp(`${API_RE}/interviews/seniors(\\?.*)?$`), async (r) => {
          await held
          return r.fallback()
        })
        await page.goto('/interviews')
        await expect(page.getByText('Acme Corp')).toBeVisible()
        await expect(page.getByTestId('interview-card-skeleton')).toHaveCount(0)
        answer()
      })
    }

    for (const role of ['MANAGER'] as const) {
      test(`${role}: no board before the seniors list answers; a failed list has a retry`, async ({
        page,
      }) => {
        // `USERS` has no manager, so its type has no such role either
        await mockAuthAs(page, { ...USERS.hr, role } as unknown as MockUser)
        let answer = () => {}
        const held = new Promise<void>((resolve) => (answer = resolve))
        let down = true
        await page.route(new RegExp(`${API_RE}/interviews/seniors(\\?.*)?$`), async (r) => {
          await held
          return down ? r.fulfill({ status: 500, body: '{"message":"error"}' }) : r.fallback()
        })
        const board = page.getByText(assertInCatalog(uk, 'HR-скринінг'))
        // The redesigned board keeps its columns while it loads and fills them with skeleton
        // cards, so «no board» now reads «no card»: skeletons only, no interview of any board.
        const skeleton = page.getByTestId('interview-card-skeleton')
        const anyCard = page.getByText('Acme Corp')

        await page.goto('/interviews')
        await expect(skeleton.first()).toBeVisible()
        await expect(anyCard).toHaveCount(0)

        answer()
        const error = page
          .getByRole('alert')
          .filter({ hasText: assertInCatalog(uk, 'Не вдалося завантажити співбесіди') })
        await expect(error).toBeVisible()
        await expect(board).toHaveCount(0)
        await expect(skeleton).toHaveCount(0)
        await expect(anyCard).toHaveCount(0)

        down = false
        await error.getByRole('button', { name: assertInCatalog(uk, 'Спробувати ще раз') }).click()
        await waitForBoardReady(page)
        await expect(error).toHaveCount(0)
      })
    }

    for (const role of ['senior', 'hr'] as const) {
      test(`${role}: interviews that failed to load show an error with a retry, not zeros`, async ({
        page,
      }) => {
        await mockAuthAs(page, USERS[role])
        let down = true
        await page.route(new RegExp(`${API_RE}/interviews(\\?.*)?$`), (r) =>
          down ? r.fulfill({ status: 500, body: '{"message":"error"}' }) : r.fallback(),
        )
        await page.goto('/interviews')
        const error = page
          .getByRole('alert')
          .filter({ hasText: assertInCatalog(uk, 'Не вдалося завантажити співбесіди') })
        await expect(error).toBeVisible()
        await expect(page.getByText(assertInCatalog(uk, 'HR-скринінг'))).toHaveCount(0)

        down = false
        await error.getByRole('button', { name: assertInCatalog(uk, 'Спробувати ще раз') }).click()
        await waitForBoardReady(page)
        await expect(error).toHaveCount(0)
      })
    }

    test('HR has senior selector visible', async ({ asHr: page }) => {
      await page.goto('/interviews')
      // HR sees native <select> for switching boards
      await expect(page.locator('select').first()).toBeVisible()
    })

    test('network error on stage move does not crash page', async ({ asSenior: page }) => {
      await page.route(/\/interviews\/.*\/move/, (r) =>
        r.fulfill({ status: 500, body: '{"message":"error"}' }),
      )

      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      // Move to a terminal stage (Архів) through the stage picker; the move answers 500.
      const moveReq = nextMove(page)
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Архів'))
      await moveReq

      // Page intact, and the card is back on its stage (the stage row reads HR-скринінг again).
      await expect(
        sheet.getByRole('button', {
          name: `${assertInCatalog(uk, 'Стадія')} ${assertInCatalog(uk, 'HR-скринінг')}`,
        }),
      ).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('interviews-page')).toBeVisible()
    })
  })

  // -------------------------------------------------------------------------
  // Bug fixes regression suite (fix/interviews-ui)
  // -------------------------------------------------------------------------

  test.describe('Bug fixes regression', () => {
    // -----------------------------------------------------------------------
    // Bug 1: Sheet modal dialogs must close cleanly in all ways
    // -----------------------------------------------------------------------

    test('BUG1: detail sheet closes via Escape key', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      await openInterviewSheet(page, 'Acme Corp')
      // Close via Escape — no dirty form, so should close immediately
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('interview-detail-sheet')).not.toBeVisible()
    })

    test('BUG1: detail sheet closes via cross (X) button', async ({ asSenior: page }) => {
      await page.goto('/interviews')
      await openInterviewSheet(page, 'Acme Corp')
      // SheetContent renders a close button with localized "Закрити" / "Close" text
      await page.getByRole('button', { name: /^(Закрити|Close)$/ }).click()
      await expect(page.getByTestId('interview-detail-sheet')).not.toBeVisible()
    })

    test('BUG1: dirty form triggers unsaved-changes dialog, discard closes sheet', async ({
      asSenior: page,
    }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      // Make the form dirty (the redesigned detail opens read-only; «Редагувати» shows the form)
      await sheet.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }).click()
      await sheet
        .getByRole('textbox', { name: assertInCatalog(uk, 'Назва компанії') })
        .fill('Changed Corp')

      // Close via Escape → should show unsaved-changes dialog, NOT close sheet
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('confirm-unsaved-dialog')).toBeVisible()

      // Click "Не сохранять" — should close both dialog and sheet
      await page.getByTestId('discard-button').click()
      await expect(page.getByTestId('confirm-unsaved-dialog')).not.toBeVisible()
      await expect(page.getByTestId('interview-detail-sheet')).not.toBeVisible()
    })

    test('BUG1: delete confirm dialog closes cleanly via Cancel', async ({ asAdmin: page }) => {
      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')
      await sheet.getByRole('button', { name: assertInCatalog(uk, 'Видалити співбесіду') }).click()
      // Delete confirm dialog should appear
      await expect(page.getByTestId('confirm-delete-dialog')).toBeVisible()
      // Cancel closes only the dialog, sheet stays open
      await page.getByTestId('cancel-button').first().click()
      await expect(page.getByTestId('confirm-delete-dialog')).not.toBeVisible()
      // Sheet is still visible
      await expect(page.getByTestId('interview-detail-sheet')).toBeVisible()
    })

    // -----------------------------------------------------------------------
    // Bug 2: DnD to HIRED column triggers CreateProject prompt for ADMIN/HR
    // -----------------------------------------------------------------------

    // QA-M-40: the hire dialog opens BEFORE the move; nothing is sent until its Save.
    test('BUG2: «Найнято» in the sheet opens the hire dialog for ADMIN before any move', async ({
      asAdmin: page,
    }) => {
      let moves = 0
      await page.route(/\/interviews\/.*\/move/, (r) => {
        moves++
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...INTERVIEWS[0],
            stage: 'HIRED',
            seniorId: USERS.senior.id,
            seniorName: USERS.senior.displayName,
          }),
        })
      })

      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      // The redesigned detail moves through its «Стадія» row and the stage picker.
      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Найнято'))

      await expect(page.getByTestId('create-project-from-hired-dialog')).toBeVisible()
      expect(moves).toBe(0)
    })

    test('BUG2: SENIOR moving to HIRED via sheet button does NOT open the hire dialog', async ({
      asSenior: page,
    }) => {
      // SENIOR cannot create projects: a plain move, no dialog.
      const move = page.waitForRequest(/\/interviews\/.*\/move/)
      await page.route(/\/interviews\/.*\/move/, (r) =>
        r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...INTERVIEWS[0], stage: 'HIRED' }),
        }),
      )

      await page.goto('/interviews')
      const sheet = await openInterviewSheet(page, 'Acme Corp')

      await pickStageInDetail(page, sheet, assertInCatalog(uk, 'Найнято'))

      // SENIOR: canCreateProject = false — the redesign asks a plain confirm (no project form),
      // and its «Перемістити» sends the move without a project.
      const confirm = page.getByRole('alertdialog', {
        name: assertInCatalog(uk, 'Перемістити на стадію «Найнято»?'),
      })
      await expect(confirm).toBeVisible()
      await expect(page.getByTestId('create-project-from-hired-dialog')).toHaveCount(0)
      await confirm.getByRole('button', { name: assertInCatalog(uk, 'Перемістити') }).click()
      // «Old Corp» already sits in «Найнято», so the card lands after it: position 1.
      expect((await move).postDataJSON()).toEqual({ stage: 'HIRED', position: 1 })
      await expect(page.getByTestId('create-project-from-hired-dialog')).not.toBeVisible()
    })

    // -----------------------------------------------------------------------
    // Bug 3: Cancel button in the create-project prompt must close it
    // -----------------------------------------------------------------------

    test('BUG3: Cancel in the hire dialog closes it and sends no move', async ({
      asAdmin: page,
    }) => {
      let moves = 0
      await page.route(/\/interviews\/.*\/move/, (r) => {
        moves++
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...INTERVIEWS[0],
            stage: 'HIRED',
            seniorId: USERS.senior.id,
            seniorName: USERS.senior.displayName,
          }),
        })
      })

      await page.goto('/interviews')
      const sheetBug3 = await openInterviewSheet(page, 'Acme Corp')

      await pickStageInDetail(page, sheetBug3, assertInCatalog(uk, 'Найнято'))

      const dialog = page.getByTestId('create-project-from-hired-dialog')
      await expect(dialog).toBeVisible()

      await dialog.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
      await expect(dialog).not.toBeVisible()
      expect(moves).toBe(0)
    })

    // BUG3 DnD path via keyboard — KeyboardSensor is now configured in
    // apps/web/app/routes/interviews/index.tsx alongside PointerSensor.
    //
    // Technique: Space (pick) → ArrowRight × 6 → Space (drop).
    //
    // kanbanKeyboardCoordinateGetter navigates exactly one column per ArrowRight
    // by jumping to the center of the adjacent droppable area (column). This is
    // deterministic regardless of scroll position or how many cards are in each
    // column. 5 steps = HR_SCREEN → ENGLISH → TECH → FINAL → CLIENT → HIRED.
    test('BUG3: CreateProjectFromHiredDialog cancel button closes the full-form dialog', async ({
      asAdmin: page,
    }) => {
      let moves = 0
      await page.route(/\/interviews\/.*\/move/, (r) => {
        moves++
        return r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...INTERVIEWS[0],
            stage: 'HIRED',
            seniorId: USERS.senior.id,
            seniorName: USERS.senior.displayName,
          }),
        })
      })

      // Widen the viewport so all 9 Kanban columns (HR_SCREEN → ARCHIVED) fit
      // on screen simultaneously. This guarantees droppableRects for HIRED are
      // non-zero and reachable by kanbanKeyboardCoordinateGetter in headless.
      // Without this, the columns beyond OFFER_RECEIVED are off-screen and the
      // coordinate getter may not move past them reliably.
      await page.setViewportSize({ width: 1920, height: 900 })

      await page.goto('/interviews')
      // Wait for board to be fully rendered before interacting.
      await waitForBoardReady(page)

      // Locate the Acme Corp card (HR_SCREEN column, position 0) and focus it.
      // useSortable spreads {attributes, listeners} onto the div which includes
      // tabIndex=0 and role="button" so the card is keyboard-focusable.
      const card = page.getByRole('button').filter({ hasText: 'Acme Corp' }).first()
      await expect(card).toBeVisible()
      await card.focus()

      // Space — activate the KeyboardSensor drag. The sensor attaches its
      // keydown listener via setTimeout(), so the non-empty live-region
      // assertion below (auto-retrying) is the readiness gate before the first
      // ArrowRight — no fixed sleep.
      await page.keyboard.press('Space')
      // dnd-kit's DndLiveRegion announces drag progress here. Scope to
      // `[aria-live]:not([aria-label])` to target dnd-kit's region and skip the
      // Notifications section (which carries aria-label="Notifications alt+T").
      // Wait for ANY announcement (drag started) — the «Picked up draggable
      // item …» phrase is transient and is replaced by the first «moved over …»
      // announcement almost immediately, so anchoring on it is itself racy.
      const liveRegion = page.locator('[aria-live]:not([aria-label])').first()
      await expect(liveRegion).not.toBeEmpty({ timeout: 5000 })

      // Navigate column-by-column to HIRED via kanbanKeyboardCoordinateGetter.
      //
      // ROOT CAUSE OF THE PRE-FIX CI-ONLY FLAKE (deflake 2026-06-23):
      //   The old loop pressed ArrowRight exactly 6× with a fixed
      //   `waitForTimeout(200)` between presses. As test #41 in the sequential
      //   `misc` shard (workers:1, prod `vite preview` build) the JS event loop
      //   is warm/fast, so dnd-kit had not committed `currentCoordinates` to a
      //   column when a press fired. Captured live from the dnd-kit live region:
      //     press 1 -> "droppable area interview-1-id"  (swallowed: card's own
      //                                                   sortable, NOT a column)
      //     press 2 -> "interview-1-id"                 (still uncommitted)
      //     press 3 -> "TECH_INTERVIEW"
      //     press 4..10 -> "TECH_INTERVIEW"             (permanently stuck)
      //   so 6 presses reached only OFFER_RECEIVED (or got stuck), the drop
      //   landed off HIRED, and CreateProjectFromHiredDialog never opened. With
      //   --trace=on or in isolation the loop ran slow enough to settle each
      //   coordinate, so it passed — a textbook speed-dependent race that fixed
      //   sleeps could not paper over.
      //
      // DETERMINISTIC FIX (no fixed sleeps):
      //   Step through each expected column. For every target, press ArrowRight
      //   and wait — via auto-retrying `expect.poll` on the live-region text —
      //   for the announcement to *settle on that exact column*. If a press is
      //   swallowed (still on the card droppable) or the coordinate is stuck on
      //   the previous column, re-issue the press (bounded to 4 attempts) until
      //   the column advances. We never drop until HIRED is confirmed, so the
      //   outcome is independent of execution speed.
      // Over a column that holds cards, dnd-kit names the card under the pointer, not the column:
      // a card id stands for its stage.
      const stageOfCard = new Map<string, string>(INTERVIEWS.map((i) => [i.id, i.stage]))
      const columnOf = async () => {
        const over =
          ((await liveRegion.textContent()) ?? '').match(/droppable area ([A-Za-z0-9_-]+)/)?.[1] ??
          null
        return over && over !== 'interview-1-id' ? (stageOfCard.get(over) ?? over) : over
      }
      // HR_SCREEN → ENGLISH_CHECK → TECH → FINAL → CLIENT → HIRED (the redesigned board has no
      // OFFER_RECEIVED column).
      const stageSequence = [
        'ENGLISH_CHECK',
        'TECH_INTERVIEW',
        'FINAL_INTERVIEW',
        'CLIENT_INTERVIEW',
        'HIRED',
      ] as const
      for (const targetStage of stageSequence) {
        let landed = false
        for (let attempt = 0; attempt < 4 && !landed; attempt++) {
          await page.keyboard.press('ArrowRight')
          try {
            await expect
              .poll(columnOf, { timeout: 2000, intervals: [100, 150, 200, 300] })
              .toBe(targetStage)
            landed = true
          } catch {
            // Press swallowed or coordinate stuck on the previous column — the
            // loop re-presses. (catch is required so a non-advancing press
            // doesn't abort the test before the retry.)
          }
        }
        expect(landed, `keyboard DnD should advance to ${targetStage}`).toBe(true)
      }

      // Space — drop into HIRED. QA-M-40: the dialog opens first; no move is sent yet.
      await page.keyboard.press('Space')

      // CreateProjectFromHiredDialog must appear (canCreateProject=true for ADMIN)
      await expect(page.getByTestId('create-project-from-hired-dialog')).toBeVisible({
        timeout: 5000,
      })

      // "Скасувати" closes the full-form dialog: no move and no POST /projects
      await page
        .getByTestId('create-project-from-hired-dialog')
        .getByRole('button', { name: assertInCatalog(uk, 'Скасувати') })
        .click()
      await expect(page.getByTestId('create-project-from-hired-dialog')).not.toBeVisible()
      expect(moves).toBe(0)

      // Page heading still visible — no crash, sheet not blocking
      await expect(page.getByTestId('interviews-page')).toBeVisible()
    })
  })
})
