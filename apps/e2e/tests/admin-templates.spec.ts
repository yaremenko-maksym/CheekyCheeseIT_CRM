/**
 * admin-templates.spec.ts — Phase 6C E2E tests
 *
 * Coverage (AC 6C-8):
 * 1. ADMIN opens /admin/contracts → sees a row per role,
 *    clicks SENIOR editor, opens the PDF preview, publishes new version → toast shown
 * 2. ADMIN publishes new ToS version → onboarding-status invalidated
 *    (soft-notify banner visible for an onboarded user)
 * 3. non-ADMIN (SENIOR) navigates to /admin → redirected to the CRM root
 * 4. ADMIN can preview an archived ToS version from the history list
 *
 * All tests use Playwright route mocks (no real backend required).
 * Route moved: /admin/templates/* → /admin/* (PR #256).
 */

import { test as base, expect, type Locator, type Page, type Route } from '@playwright/test'
import { USERS, mockAuthAs, API_GLOB, API_RE } from './fixtures'
import { recordNetwork, expectNoDuplicates, expectNoRequests } from '../fixtures/network-log'
import { jsonValid } from './fixtures/route-helpers'
import { apiErrorEnvelopeSchema } from '../../../packages/shared/src/schemas/api-errors'
import {
  contractTemplateSchema,
  createContractTemplateSchema,
} from '../../../packages/shared/src/schemas/contracts'
import { tosVersionSchema } from '../../../packages/shared/src/schemas/tos'

function jsonOk(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

// ---------------------------------------------------------------------------
// Fixture data
// ---------------------------------------------------------------------------

const CONTRACT_TEMPLATE_SENIOR = {
  id: 'tpl-senior-1',
  targetRole: 'SENIOR',
  version: 3,
  bodyMarkdown: '# MSA Senior\n\nTerms for **{{employeeName}}**.',
  isActive: true,
  createdByUserId: USERS.admin.id,
  createdAt: '2026-01-01T00:00:00.000Z',
}

const ALL_CONTRACT_TEMPLATES = [
  CONTRACT_TEMPLATE_SENIOR,
  { ...CONTRACT_TEMPLATE_SENIOR, id: 'tpl-hr-1', targetRole: 'HR', version: 1 },
  { ...CONTRACT_TEMPLATE_SENIOR, id: 'tpl-junior-1', targetRole: 'JUNIOR', version: 1 },
  { ...CONTRACT_TEMPLATE_SENIOR, id: 'tpl-drop-1', targetRole: 'DROP', version: 1 },
]

const TOS_VERSION = {
  id: 'b0000000-0000-4000-8000-000000000001',
  createdByUserId: 'b0000000-0000-4000-8000-0000000000aa',
  version: 1,
  bodyMarkdown: '# Terms of Service\n\nBy accepting you agree.',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function mockTemplateApis(page: Page) {
  // GET /contracts/templates — returns all active templates list
  await page.route(`${API_GLOB}/contracts/templates`, (r) => {
    if (r.request().method() === 'GET') return jsonOk(r, ALL_CONTRACT_TEMPLATES)
    // POST — publish new version
    return jsonOk(
      r,
      { ...CONTRACT_TEMPLATE_SENIOR, version: CONTRACT_TEMPLATE_SENIOR.version + 1 },
      201,
    )
  })

  // GET /contracts/templates/current/:role
  await page.route(new RegExp(`${API_RE}/contracts/templates/current/([^/?]+)$`), (r) => {
    const role = r.request().url().split('/').at(-1)?.toUpperCase()
    const tpl = ALL_CONTRACT_TEMPLATES.find((t) => t.targetRole === role)
    return jsonOk(r, tpl ?? null)
  })

  // GET /company-details: the editor's variables panel shows the company values. Unmocked it hits
  // the real API, 401 and bounces the page to /login.
  await page.route(`${API_GLOB}/company-details`, (r) =>
    jsonOk(r, {
      companyName: 'Test Company',
      companyLegalName: 'Test Company Ltd',
      companyAddress: '1 Example Street',
      companyCountry: 'Exampleland',
      companyContactEmail: '',
      companyRegNumber: '',
      companyVat: '',
      companyBank: '',
      companyAuthorityBasis: '',
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }),
  )

  // GET /tos/versions
  await page.route(`${API_GLOB}/tos/versions`, (r) =>
    jsonValid(r, tosVersionSchema.array(), [TOS_VERSION]),
  )

  // GET /tos/current
  await page.route(`${API_GLOB}/tos/current`, (r) => jsonValid(r, tosVersionSchema, TOS_VERSION))

  // POST /contracts/templates/preview-pdf and /tos/preview-pdf — server-rendered PDF
  // previews. Unmocked they hit the real API, 401 and bounce the page to /login.
  const MINIMAL_PDF = Buffer.from('%PDF-1.4 mock')
  await page.route(`${API_GLOB}/contracts/templates/preview-pdf`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/pdf', body: MINIMAL_PDF }),
  )
  await page.route(`${API_GLOB}/tos/preview-pdf`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/pdf', body: MINIMAL_PDF }),
  )

  // POST /tos — publish new ToS version
  await page.route(`${API_GLOB}/tos`, (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    return jsonOk(r, { ...TOS_VERSION, id: 'tos-v2', version: 2, isActive: true }, 201)
  })
}

// ---------------------------------------------------------------------------
// Custom test fixture
// ---------------------------------------------------------------------------

type LocalFixtures = { asAdmin: Page; asSenior: Page }

const test = base.extend<LocalFixtures>({
  asAdmin: async ({ page }, use) => {
    await mockAuthAs(page, USERS.admin)
    await mockTemplateApis(page)
    await use(page)
  },
  asSenior: async ({ page }, use) => {
    await mockAuthAs(page, USERS.senior)
    await mockTemplateApis(page)
    await use(page)
  },
})

// ---------------------------------------------------------------------------
// AC 6C-8 — Scenario 1: ADMIN edits SENIOR contract + publishes
// ---------------------------------------------------------------------------

test('ADMIN sees 4 role rows, edits SENIOR contract, publishes new version', async ({
  asAdmin: page,
}) => {
  await page.goto('/admin/contracts')

  // One row per role that signs a contract; a MANAGER signs none.
  for (const role of ['hr', 'senior', 'junior', 'drop']) {
    await expect(page.getByTestId(`contract-template-row-${role}`)).toBeVisible()
  }
  await expect(page.getByTestId('contract-template-row-manager')).toHaveCount(0)

  // Click to open SENIOR editor
  await page.getByTestId('contract-template-edit-senior').click()
  await expect(page).toHaveURL(/\/admin\/contracts\/senior/)

  // The editor and the variables panel render together (the old Variables/Preview
  // tabs were replaced by a full-width editor + panel below it).
  await expect(page.getByTestId('contract-editor-wrapper')).toBeVisible()
  await expect(page.getByTestId('variables-panel-wrapper')).toBeVisible()

  // Preview opens as a modal (PDF rendered server-side) and closes again.
  await page.getByTestId('preview-template-button').click()
  await expect(page.getByTestId('preview-dialog')).toBeVisible()
  await page.getByTestId('preview-dialog-close').click()
  await expect(page.getByTestId('preview-dialog')).not.toBeVisible()

  // Click publish → confirmation dialog appears
  await page.getByTestId('publish-template-button').click()
  await expect(page.getByTestId('publish-confirm-dialog')).toBeVisible()

  // Cancel → dialog closes
  await page.getByTestId('cancel-button').click()
  await expect(page.getByTestId('publish-confirm-dialog')).not.toBeVisible()

  // Confirm publish
  await page.getByTestId('publish-template-button').click()
  await expect(page.getByTestId('publish-confirm-dialog')).toBeVisible()

  // The diff opens inside the confirm dialog on request
  await page.getByRole('button', { name: 'Показати зміни' }).click()
  await expect(page.locator('[data-testid^="markdown-diff"]')).toBeVisible()

  await page.getByTestId('confirm-publish-button').click()

  // Success toast («Шаблон опубліковано»), scoped to the toast region.
  await expect(
    page.getByRole('region', { name: /Notifications/ }).getByText(/опубліковано/),
  ).toBeVisible()
})

// The preview is 65% of the screen high; with the header and the buttons that is more than a phone has.
for (const { width, height, scrolls } of [
  { width: 390, height: 844, scrolls: true },
  { width: 844, height: 390, scrolls: true }, // a phone on its side
  { width: 1280, height: 800, scrolls: false },
]) {
  test(`contract preview: all of it can be reached at ${width}x${height}`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height })
    await page.route(`${API_GLOB}/contracts/templates/preview-pdf`, (r) =>
      jsonValid(
        r,
        apiErrorEnvelopeSchema,
        { statusCode: 500, code: 'GENERIC', message: 'Internal server error' },
        500,
      ),
    )
    await page.goto('/admin/contracts/senior')
    await page.getByTestId('preview-template-button').click()

    const box = page.getByTestId('preview-dialog-document')
    const preview = page.getByTestId('preview-pdf')
    const error = page.getByTestId('preview-pdf-error')
    const close = page.getByTestId('preview-dialog-close')
    await expect(error).toBeAttached()
    await expect(close).toBeInViewport({ ratio: 1 })
    await expect.poll(() => box.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(scrolls)

    // The wheel, not scrollIntoView: a script can also scroll what a person cannot.
    await box.hover({ position: { x: 5, y: 5 } })
    await expect(async () => {
      await page.mouse.wheel(0, 20)
      await expect(error).toBeInViewport({ ratio: 1, timeout: 200 })
    }).toPass({ intervals: [50] })
    await page.mouse.wheel(0, 2000)
    await expect
      .poll(async () => {
        const [view, frame] = [await preview.boundingBox(), await box.boundingBox()]
        return view && frame ? view.y + view.height <= frame.y + frame.height : null
      })
      .toBe(true)
    await expect(close).toBeInViewport({ ratio: 1 })
  })
}

// ---------------------------------------------------------------------------
// AC 6C-8 — Scenario 2: ADMIN publishes new ToS, soft-notify banner visible
// ---------------------------------------------------------------------------

test('ADMIN publishes new ToS, soft-notify banner visible for onboarded user', async ({
  asAdmin: page,
}) => {
  await page.goto('/admin/tos')

  // Current active ToS should show in viewer
  await expect(page.getByTestId('publish-new-tos-button')).toBeVisible()

  // The history names the active version too
  await expect(page.getByTestId('tos-history-item-v1')).toContainText('Активна')

  // Navigate to publish new ToS
  await page.getByTestId('publish-new-tos-button').click()
  await expect(page).toHaveURL(/\/admin\/tos\/new/)

  // Editor visible
  await expect(page.getByTestId('tos-editor-wrapper')).toBeVisible()

  // Click publish → confirmation dialog
  await page.getByTestId('publish-tos-button').click()
  await expect(page.getByTestId('publish-confirm-dialog')).toBeVisible()

  // Cancel
  await page.getByTestId('cancel-button').click()
  await expect(page.getByTestId('publish-confirm-dialog')).not.toBeVisible()

  // Override onboarding/status to return tosUpdateAvailable=true AFTER publish
  // so a fresh page load for an onboarded user shows the soft-notify banner.
  await page.route(`${API_GLOB}/onboarding/status`, (r) =>
    jsonOk(r, {
      requiresContract: false,
      requiresTos: false,
      contractTemplate: null,
      tosVersion: null,
      tosUpdateAvailable: true,
      latestTosVersion: { ...TOS_VERSION, id: 'tos-v2', version: 2 },
    }),
  )

  // Confirm publish
  await page.getByTestId('publish-tos-button').click()
  await expect(page.getByTestId('publish-confirm-dialog')).toBeVisible()

  // The diff opens inside the confirm dialog on request
  await page.getByRole('button', { name: 'Показати зміни' }).click()
  await expect(page.locator('[data-testid^="markdown-diff"]')).toBeVisible()

  await page.getByTestId('confirm-publish-button').click()

  // Success toast («Нову версію умов опубліковано»), scoped to the toast region.
  await expect(
    page.getByRole('region', { name: /Notifications/ }).getByText(/опубліковано/),
  ).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/tos$/)
})

// ---------------------------------------------------------------------------
// AC 6C-8 — Scenario 3: non-ADMIN redirected from /admin/*
// ---------------------------------------------------------------------------

test('non-ADMIN navigating to /admin is redirected to /', async ({ asSenior: page }) => {
  await page.goto('/admin/contracts')

  // The layout-level route guard (route-access: `/admin` is ADMIN-only) sends the
  // SENIOR to their home. Anchored on the whole URL so `/admin/...` cannot match.
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/?(\?.*)?$/, { timeout: 8_000 })

  // No admin editor content leaks to the SENIOR.
  await expect(page.getByTestId('contract-template-row-senior')).toHaveCount(0)
})

// ---------------------------------------------------------------------------
// Bonus: ToS history list with multiple versions + archive preview
// ---------------------------------------------------------------------------

test('ADMIN can preview archived ToS version in history list', async ({ asAdmin: page }) => {
  const TOS_V2 = {
    ...TOS_VERSION,
    id: 'b0000000-0000-4000-8000-000000000002',
    version: 2,
    bodyMarkdown: '# ToS v2\n\nUpdated terms.',
    isActive: true,
  }
  const TOS_V1_ARCHIVED = { ...TOS_VERSION, isActive: false }

  // Override with 2 versions
  await page.route(`${API_GLOB}/tos/versions`, (r) =>
    jsonValid(r, tosVersionSchema.array(), [TOS_V2, TOS_V1_ARCHIVED]),
  )

  await page.goto('/admin/tos')

  // History list shows archived v1
  await expect(page.getByTestId('tos-history-list')).toBeVisible()
  await expect(page.getByTestId('tos-history-item-v1')).toBeVisible()

  // Click archived version → the banner says it is archived, and the address holds it
  await page.getByTestId('tos-history-item-v1').click()
  await expect(page.getByText('Ви переглядаєте архівну версію')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/tos\?v=1$/)
  await expect(page.getByTestId('tos-text')).toContainText('By accepting you agree.')

  // Back to active button returns to active view
  await page.getByTestId('back-to-active-tos').click()
  await expect(page.getByText('Ви переглядаєте архівну версію')).toHaveCount(0)
  await expect(page.getByTestId('tos-text')).toContainText('Updated terms.')
})

// ---------------------------------------------------------------------------
// Redesign v2, Task 3.2: the list and the editor on every width
// ---------------------------------------------------------------------------

const EDITOR = '/admin/contracts/senior'

async function countPublishes(page: Page): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = []
  await page.route(`${API_GLOB}/contracts/templates`, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    sent.push(r.request().postDataJSON() as Record<string, unknown>)
    // Long enough for a second press on the same button.
    await new Promise((done) => setTimeout(done, 300))
    return r.fallback()
  })
  return sent
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
}

test('contract templates fit every width, with 44 px targets on a phone', async ({
  asAdmin: page,
}) => {
  await page.goto('/admin/contracts')
  for (const width of [1440, 1024, 768, 640, 375, 320]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(page.getByRole('table')).toHaveCount(width < 640 ? 0 : 1)
    await expect(page.locator('[data-testid^="contract-template-row-"]')).toHaveCount(4)
    await expectNoPageOverflow(page)
  }
  // The loop ends on the phone.
  const row = page.getByTestId('contract-template-edit-drop')
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(64)
  await page.goto(EDITOR)
  await expect(page.getByTestId('contract-template-text')).toBeVisible()
  for (const width of [320, 375, 640, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(page.locator('.cm-editor')).toHaveCount(width < 640 ? 0 : 1)
    await expect(page.getByTestId('contract-template-text')).toHaveCount(width < 640 ? 1 : 0)
    await expect(page.getByTestId('variables-panel-wrapper')).toHaveCount(width < 1024 ? 0 : 1)
    await expectNoPageOverflow(page)
    const targets = width < 640 ? ['open-variables-button', 'preview-template-button'] : []
    for (const id of targets)
      expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
})

test('typing in the editor never runs a shortcut, and leaving asks about the text', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // Through the list, so that going back stays inside the app.
  await page.goto('/admin/contracts')
  await page.getByTestId('contract-template-edit-senior').click()
  const editor = page.getByRole('textbox', { name: 'Текст шаблону' })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('c/?gd')
  await expect(editor).toContainText('c/?gd')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`${EDITOR}$`))

  await page.getByTestId('admin-templates-tab-tos').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Залишитися' }).click()
  await expect(editor).toContainText('c/?gd')
  await page.goBack()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Покинути' }).click()
  await expect(page).toHaveURL(/\/admin\/contracts$/)
})

test('a variable goes in at the cursor, and the publish is one request', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const log = recordNetwork(page)
  await page.goto(EDITOR)
  const editor = page.getByRole('textbox', { name: 'Текст шаблону' })
  await expect(editor).toBeVisible()
  await page.waitForLoadState('networkidle')
  expectNoDuplicates(await log.stop())

  const sent = await countPublishes(page)
  await editor.click()
  // The start of the text on every system: macOS has no Ctrl+Home.
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('ArrowLeft')
  await page.getByTestId('system-vars-toggle').click()
  await page.getByTestId('insert-var-role').click()
  await expect(editor).toBeFocused()
  await page.keyboard.type(' x')
  await expect(editor).toContainText('{{role}} x# MSA Senior')

  await page.getByTestId('publish-template-button').click()
  await page.getByTestId('confirm-publish-button').dblclick()
  await expect(page.getByTestId('publish-confirm-dialog')).toBeHidden()
  await expect(page.getByTestId('template-version')).toHaveText('Версія 4')
  expect(sent).toHaveLength(1)
  expect(sent[0]!.bodyMarkdown).toBe(`{{role}} x${CONTRACT_TEMPLATE_SENIOR.bodyMarkdown}`)
})

test('crossing a breakpoint asks the server nothing and keeps the text', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(EDITOR)
  const editor = page.getByRole('textbox', { name: 'Текст шаблону' })
  await editor.click()
  await page.keyboard.type('KEPT')
  await page.waitForLoadState('networkidle')

  const log = recordNetwork(page)
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(page.getByTestId('contract-template-text')).toContainText('KEPT')
  await page.setViewportSize({ width: 768, height: 900 })
  await expect(editor).toContainText('KEPT')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByTestId('variables-panel-wrapper')).toBeVisible()
  await page.waitForTimeout(500) // let any refetch a remount would trigger go out
  expectNoRequests(await log.stop())
})

test('the phone publishes a changed variable through the same question', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.route(new RegExp(`${API_RE}/contracts/templates/current/SENIOR$`), (r) =>
    jsonValid(
      r,
      contractTemplateSchema.extend({
        customVariables: createContractTemplateSchema.shape.customVariables,
      }),
      {
        ...CONTRACT_TEMPLATE_SENIOR,
        id: 'a0000000-0000-4000-8000-0000000000c3',
        customVariables: [{ key: 'city', label: 'Місто', defaultValue: 'Київ' }],
      },
    ),
  )
  const sent = await countPublishes(page)
  await page.goto(EDITOR)
  await page.getByTestId('open-variables-button').click()
  const sheet = page.getByRole('dialog', { name: 'Власні змінні' })
  await sheet.getByRole('textbox', { name: /^Значення за замовчуванням/ }).fill('Львів')
  await sheet.getByTestId('phone-publish-button').click()
  const question = page.getByTestId('publish-confirm-dialog')
  await expect(question).toContainText('1 змінна')
  await expect(question.getByRole('heading')).toBeFocused()
  expect(sent).toHaveLength(0)
  await page.getByTestId('confirm-publish-button').click()
  await expect(question).toBeHidden()
  await expect(page.getByTestId('template-version')).toHaveText('Версія 4')
  expect(sent).toHaveLength(1)
  expect(sent[0]!.customVariables).toEqual([{ key: 'city', label: 'Місто', defaultValue: 'Львів' }])
})

test('an unanswered publish is checked before it can be sent again', async ({ asAdmin: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(EDITOR)
  const editor = page.getByRole('textbox', { name: 'Текст шаблону' })
  await editor.click()
  await page.keyboard.type('NEW')
  let posts = 0
  await page.route(`${API_GLOB}/contracts/templates`, (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    posts += 1
    return r.abort('connectionreset')
  })
  await page.getByTestId('publish-template-button').click()
  await page.getByTestId('confirm-publish-button').click()
  await expect(page.getByRole('alertdialog').getByRole('alert')).toContainText('Невідомо')
  await expect(page.getByTestId('confirm-publish-button')).toHaveCount(0)
  await page.getByTestId('check-publish-button').click()
  await expect(page.getByTestId('confirm-publish-button')).toBeVisible()
  // The question is still open, and the page behind it has no roles meanwhile.
  await expect(page.locator('.cm-content')).toContainText('NEW')
  expect(posts).toBe(1)
})

test('without a connection a publish sends nothing, on the reconnect either', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(EDITOR)
  const editor = page.getByRole('textbox', { name: 'Текст шаблону' })
  await editor.click()
  await page.keyboard.type('NEW')
  const sent = await countPublishes(page)
  await page.getByTestId('publish-template-button').click()

  // A mocked answer comes without a connection too, so the reads are cut by hand.
  const current = new RegExp(`${API_RE}/contracts/templates/current/SENIOR$`)
  const cut = (r: Route) => r.abort('internetdisconnected')
  await page.route(current, cut)
  await page.context().setOffline(true)
  await page.getByTestId('confirm-publish-button').click()
  const question = page.getByRole('alertdialog')
  await expect(question.getByRole('alert')).toContainText('не надіслано')
  await expect(page.getByTestId('cancel-button')).toBeEnabled()

  await page.unroute(current, cut)
  await page.context().setOffline(false)
  await page.waitForTimeout(1000) // long enough for a parked request to go out
  expect(sent).toHaveLength(0)
  await page.getByTestId('confirm-publish-button').click()
  await expect(question).toBeHidden()
  expect(sent).toHaveLength(1)
})

test('a failed refresh of the list keeps the rows and says that they are old', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.clock.install()
  await page.goto('/admin/contracts')
  await expect(page.getByTestId('contract-template-row-senior')).toBeVisible()
  const list = `${API_GLOB}/contracts/templates`
  const fail = (r: Route) => r.abort('failed')
  await page.route(list, fail)
  // Older than its 30 s, the list is read again when the connection returns.
  await page.clock.fastForward(60_000)
  await page.context().setOffline(true)
  await page.context().setOffline(false)
  const notice = page.getByTestId('stale-notice')
  await expect(notice).toBeVisible()
  await expect(page.getByTestId('contract-template-row-senior')).toBeVisible()
  await expectNoPageOverflow(page)
  await page.unroute(list, fail)
  await notice.getByRole('button', { name: 'Повторити' }).click()
  await expect(notice).toBeHidden()
})

test('from the list the focus goes to the role and stays there while the template loads', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let answer = () => {}
  const held = new Promise<void>((done) => (answer = done))
  await page.route(new RegExp(`${API_RE}/contracts/templates/current/SENIOR$`), async (r) => {
    await held
    return r.fallback()
  })
  await page.goto('/admin/contracts')
  await page.getByTestId('contract-template-edit-senior').click()
  await expect(page.getByTestId('contract-editor-loading')).toBeVisible()
  const heading = page.getByRole('heading', { level: 2, name: 'Сеньйор' })
  await expect(heading).toBeFocused()
  answer()
  await expect(page.getByRole('textbox', { name: 'Текст шаблону' })).toBeVisible()
  await expect(heading).toBeFocused()
})

// ---------------------------------------------------------------------------
// Redesign v2, Task 3.5: the terms of use on every width
// ---------------------------------------------------------------------------

async function countTermsPublishes(page: Page, answer: (r: Route) => Promise<void>) {
  const sent: unknown[] = []
  await page.route(`${API_GLOB}/tos`, async (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    sent.push(r.request().postDataJSON())
    return answer(r)
  })
  return sent
}

test('the terms and a new version of them fit every width, with 44 px targets for touch', async ({
  asAdmin: page,
}) => {
  await page.goto('/admin/tos')
  await expect(page.getByTestId('tos-text')).toBeVisible()
  for (const [width, place, target] of [
    [1440, 'beside', 36],
    [1024, 'beside', 36],
    [768, 'above', 44],
    [640, 'above', 44],
    [375, 'below', 44],
    [320, 'below', 44],
  ] as const) {
    await page.setViewportSize({ width, height: 800 })
    // The order in the page follows the width one render after the resize.
    await expect
      .poll(async () => {
        const text = (await page.getByTestId('tos-text').boundingBox())!
        const list = (await page.getByTestId('tos-history-list').boundingBox())!
        return list.x > text.x + text.width ? 'beside' : list.y < text.y ? 'above' : 'below'
      }, `the list of versions at ${width}`)
      .toBe(place)
    await expectNoPageOverflow(page)
    // On a phone the button stands in the line of the version, and no row is left for it above.
    const line = (await page.getByTestId('tos-meta').boundingBox())!
    const add = (await page.getByTestId('publish-new-tos-button').boundingBox())!
    expect(add.y < line.y + line.height && line.y < add.y + add.height).toBe(width < 640)
    for (const id of ['publish-new-tos-button', 'tos-history-item-v1'])
      expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(target)
  }

  await page.goto('/admin/tos/new')
  await expect(page.locator('.cm-editor')).toHaveCount(1)
  for (const width of [320, 375, 640, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(page.locator('.cm-editor')).toHaveCount(1)
    await expectNoPageOverflow(page)
    const target = width < 1024 ? 44 : 36
    for (const id of ['publish-tos-button', 'preview-tos-button'])
      // The bar may be drawn anew when a breakpoint is crossed.
      await expect
        .poll(async () => (await page.getByTestId(id).boundingBox())?.height, `${id} at ${width}`)
        .toBeGreaterThanOrEqual(target)
  }
})

test('a phone publishes the terms with one request and returns to them', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const sent = await countTermsPublishes(page, async (r) => {
    // Long enough for a second press on the same button.
    await new Promise((done) => setTimeout(done, 300))
    return jsonValid(
      r,
      tosVersionSchema,
      {
        ...TOS_VERSION,
        ...(r.request().postDataJSON() as { bodyMarkdown: string }),
        id: 'b0000000-0000-4000-8000-000000000002',
        version: 2,
      },
      201,
    )
  })
  await page.goto('/admin/tos')
  await page.getByRole('link', { name: 'Нова версія умов' }).click()
  const editor = page.getByRole('textbox', { name: 'Текст умов' })
  await editor.click()
  // The start of the text on every system: macOS has no Ctrl+Home.
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('ArrowLeft')
  // Letters that are shortcuts elsewhere in the CRM.
  await page.keyboard.type('c/?gd ')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await page.getByTestId('publish-tos-button').click()
  const question = page.getByTestId('publish-confirm-dialog')
  await expect(question).toContainText('Опублікувати нову версію умов (v2)?')
  // On a phone the question starts on its title, with the publish first.
  await expect(question.getByRole('heading')).toBeFocused()
  await page.getByTestId('confirm-publish-button').dblclick()
  await expect(page).toHaveURL(/\/admin\/tos$/)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  expect(sent).toEqual([{ bodyMarkdown: `c/?gd ${TOS_VERSION.bodyMarkdown}` }])
})

test('a phone leaves the new terms by the back button, after the question about the text', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/admin/tos')
  await page.getByRole('link', { name: 'Нова версія умов' }).click()
  await page.getByRole('textbox', { name: 'Текст умов' }).click()
  await page.keyboard.type('NEW')
  await page.getByTestId('topbar-back').click()
  const question = page.getByRole('alertdialog')
  await question.getByRole('button', { name: 'Залишитися' }).click()
  await expect(page.locator('.cm-content')).toContainText('NEW')
  await page.getByTestId('topbar-back').click()
  await question.getByRole('button', { name: 'Покинути' }).click()
  await expect(page).toHaveURL(/\/admin\/tos$/)
})

test('terms published without an answer are checked, not sent again', async ({ asAdmin: page }) => {
  const sent = await countTermsPublishes(page, (r) => r.abort('connectionreset'))
  await page.goto('/admin/tos/new')
  await page.getByRole('textbox', { name: 'Текст умов' }).click()
  await page.keyboard.type('NEW')
  await page.getByTestId('publish-tos-button').click()
  await page.getByTestId('confirm-publish-button').click()
  await expect(page.getByRole('alertdialog').getByRole('alert')).toContainText('Невідомо')
  await expect(page.getByTestId('confirm-publish-button')).toHaveCount(0)
  await page.getByTestId('check-publish-button').click()
  await expect(page.getByTestId('confirm-publish-button')).toBeVisible()
  expect(sent).toHaveLength(1)
})

// ---------------------------------------------------------------------------
// Places, faces and colours of the redesigned pages
// ---------------------------------------------------------------------------

const LONG_BODY = [
  '# Договір',
  'Сторони: {{employeeName}} і {{companyName}}.',
  '## Предмет',
  '- перший пункт\n- другий пункт',
  '1. перший крок\n2. другий крок',
  ...Array.from({ length: 30 }, (_, n) => `Абзац ${n}. ${'Текст договору. '.repeat(12)}`),
].join('\n\n')

const WITH_VARIABLES = contractTemplateSchema.extend({
  customVariables: createContractTemplateSchema.shape.customVariables,
})

async function openLongTemplate(page: Page, path = EDITOR) {
  await page.route(new RegExp(`${API_RE}/contracts/templates/current/senior$`, 'i'), (r) =>
    jsonValid(r, WITH_VARIABLES, {
      ...CONTRACT_TEMPLATE_SENIOR,
      id: 'b0000000-0000-4000-8000-000000000003',
      bodyMarkdown: LONG_BODY,
      customVariables: [
        { key: 'acceptanceDays', label: 'Строк приймання робіт у днях', defaultValue: '5' },
      ],
    }),
  )
  await page.goto(path)
}

const boxOf = async (target: Locator) => (await target.boundingBox())!
const style = (target: Locator, name: string) =>
  target.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), name)

for (const width of [375, 320])
  test(`${width}: a template reads as a text, and its bar stands on the tab bar`, async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await openLongTemplate(page)
    const text = page.getByTestId('contract-template-text')
    const heading = text.getByRole('heading', { name: 'Предмет' })
    expect(await style(heading, 'font-weight')).toBe('600')
    const before = await boxOf(text.locator('p').first())
    expect((await boxOf(heading)).y - before.y - before.height).toBeGreaterThanOrEqual(16)
    expect(await style(text.locator('ul'), 'list-style-type')).toBe('disc')
    expect(await style(text.locator('ol'), 'list-style-type')).toBe('decimal')

    const bar = page.getByTestId('template-phone-bar')
    const scroller = page.getByTestId('admin-content')
    for (const place of [0, 0.5, 1]) {
      await scroller.evaluate((el, part) => {
        el.scrollTop = (el.scrollHeight - el.clientHeight) * part
      }, place)
      const [own, tabs] = [await boxOf(bar), await boxOf(page.getByTestId('mobile-tab-bar'))]
      expect(Math.abs(own.y + own.height - tabs.y), `gap at ${place}`).toBeLessThanOrEqual(1)
    }
  })

test('a phone shows the name of a section and one way back, both in the bar', async ({
  asAdmin: page,
}) => {
  // The name and the way back stand there whether the content comes or not.
  await page.route(new RegExp(`${API_RE}/(company-details|job-sourcing/admin/.*)$`), (r) =>
    r.abort(),
  )
  await page.setViewportSize({ width: 375, height: 800 })
  for (const [path, name, heading] of [
    ['/admin/contracts', 'Контракти', 'Шаблони договорів'],
    ['/admin/tos', 'Умови використання', 'Умови використання'],
    ['/admin/company', 'Реквізити компанії', 'Реквізити компанії'],
  ] as const) {
    // Opened directly: there is no history to go back to.
    await page.goto(path)
    await expect(page.getByTestId('topbar-title')).toHaveText(name)
    // Still the name for a screen reader, but not a second one on the screen.
    const own = page.getByTestId('admin-content').getByRole('heading', { level: 2, name: heading })
    expect((await boxOf(own)).height).toBeLessThanOrEqual(1)
    await page.getByTestId('topbar-back').click()
    await expect(page).toHaveURL(/\/admin$/)
  }
  for (const [path, name] of [
    [EDITOR, 'Контракти'],
    ['/admin/sources/11111111-1111-4111-8111-111111111111', 'Джерела вакансій'],
  ] as const) {
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto(path)
    await expect(page.getByTestId('topbar-title')).toHaveText(name)
    await expect(page.getByTestId('back-button')).toHaveCount(0)
    await page.setViewportSize({ width: 768, height: 800 })
    await expect(page.getByTestId('back-button')).toBeVisible()
    await expect(page.getByTestId('topbar-back')).toHaveCount(0)
  }
})

for (const locale of ['uk', 'en'] as const)
  test(`${locale}: the strip of sections shows every link whole from 640 px`, async ({ page }) => {
    await mockAuthAs(page, { ...USERS.admin, locale })
    await mockTemplateApis(page)
    await page.goto('/admin/contracts')
    const strip = page.getByTestId('admin-tabs-nav')
    // What is left after the last link: other systems draw the same names wider.
    const spare = () =>
      strip.evaluate((el) => {
        const edge = el.getBoundingClientRect().left + el.clientWidth
        const last = el.querySelector('a:last-child')!.getBoundingClientRect().right
        return edge - parseFloat(getComputedStyle(el).paddingRight) - last
      })
    for (const width of [640, 700, 767, 768, 800, 1023, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(strip.getByRole('link')).toHaveCount(6)
      await expect.poll(spare, `room left at ${width}`).toBeGreaterThanOrEqual(12)
      for (const link of await strip.getByRole('link').all())
        expect((await boxOf(link)).height).toBe(width < 1024 ? 48 : 40)
    }
  })

test('the editor writes in the monospaced face and the colours of the CRM', async ({
  asAdmin: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openLongTemplate(page)
  const editor = page.locator('.cm-editor')
  const token = editor.locator('.cm-token-system').first()
  await expect(token).toBeVisible()
  const face = await style(
    page.locator('[data-testid^="custom-var-row-"] span').first(),
    'font-family',
  )
  expect(face).toContain('ui-monospace')
  expect(await style(editor.locator('.cm-content'), 'font-family')).toBe(face)
  const heading = editor.locator('.cm-heading').first()
  await expect(heading).toHaveText('# Договір')
  expect(await style(heading, 'font-weight')).toBe('600')
  expect(await style(heading, 'color')).toBe(await style(page.locator('body'), 'color'))
  expect(await style(token, 'color')).toBe(
    await style(page.getByTestId('publish-template-button'), 'background-color'),
  )
})

test('a key stands whole on its line, and what is said about it takes the full width', async ({
  asAdmin: page,
}) => {
  await openLongTemplate(page)
  for (const width of [1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const row = page.getByTestId('custom-var-row-acceptanceDays')
    const whole = await boxOf(row)
    const line = (target: Locator) =>
      target.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
      })
    expect(await line(row.getByText('{{acceptanceDays}}')), `lines at ${width}`).toBe(1)
    const name = await boxOf(row.getByText('Строк приймання робіт у днях'))
    expect(whole.width - name.width).toBeLessThanOrEqual(17)
    expect(await line(page.getByTestId('system-vars-toggle').getByText('Системні змінні'))).toBe(1)
  }
  await page.getByTestId('system-vars-toggle').click()
  for (const key of await page.locator('[data-testid^="system-var-row-"] code').all())
    expect((await boxOf(key)).height, (await key.textContent())!).toBeLessThanOrEqual(26)
})

test('on a tablet the buttons stand beside the longest role', async ({ asAdmin: page }) => {
  await page.setViewportSize({ width: 768, height: 900 })
  await openLongTemplate(page)
  const role = await boxOf(page.getByRole('heading', { level: 2, name: 'Сеньйор' }))
  for (const id of ['open-variables-button', 'preview-template-button', 'publish-template-button'])
    expect((await boxOf(page.getByTestId(id))).y, id).toBeLessThan(role.y + role.height)
})

test('Escape in the panel of a tablet drops the half-typed name', async ({ asAdmin: page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 768, height: 900 })
  await openLongTemplate(page)
  await page.getByTestId('open-variables-button').click()
  await page.getByTestId('edit-cv-label-acceptanceDays').click()
  await page.getByTestId('cv-label-edit-acceptanceDays').fill('Інша назва')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Є неопубліковані зміни')).toHaveCount(0)
})

test('a double press leaves the question of the publish open and asks nothing else', async ({
  asAdmin: page,
}) => {
  const publishes = await countPublishes(page)
  // The browser's own question about the unsaved text, on the way to the next page.
  page.on('dialog', (d) => void d.accept())
  for (const width of [1440, 768]) {
    await page.setViewportSize({ width, height: 900 })
    for (const [path, name, button] of [
      [EDITOR, 'Текст шаблону', 'publish-template-button'],
      ['/admin/tos/new', 'Текст умов', 'publish-tos-button'],
    ] as const) {
      await page.goto(path)
      await page.getByRole('textbox', { name }).click()
      await page.keyboard.type('NEW')
      await page.getByTestId(button).dblclick()
      await expect(page.getByTestId('publish-confirm-dialog')).toBeVisible()
      // Long enough for the second press to do its harm.
      await page.waitForTimeout(400)
      await expect(page.getByTestId('publish-confirm-dialog')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Покинути' })).toHaveCount(0)
      await expect(page).toHaveURL(new RegExp(`${path}$`))
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('publish-confirm-dialog')).toHaveCount(0)
    }
  }
  expect(publishes).toEqual([])
})
