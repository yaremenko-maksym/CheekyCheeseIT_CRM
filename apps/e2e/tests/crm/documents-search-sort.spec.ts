/**
 * documents-search-sort.spec.ts — AC7 E2E coverage for search + sort toolbar.
 *
 * Coverage:
 * - AC1a: Search narrows the list by name substring
 * - AC1b: Clearing the search (× button) restores the full list
 * - AC2a: Sort by name А→Я (name_asc) changes DOM order
 * - AC2b: Sort by size largest first (size_desc) changes DOM order
 * - The redesigned screen: requests on load, on a breakpoint change and on an upload; the long
 *   list; the undo of a delete; geometry, touch size and contrast on every width
 *
 * All tests use Playwright route mocks — no real backend required.
 * Auth mocking pattern copied from documents-status-badges.spec.ts.
 *
 * Task: task-documents-search-sort (AC7)
 */

import { test, expect, type Page } from '@playwright/test'
import { USERS, mockAuthAs, API_RE } from '../fixtures'
import { jsonValid } from '../fixtures/route-helpers'
import { WIDTHS, lowContrast } from '../fixtures/screen-check'
import {
  documentSchema,
  presignedDownloadSchema,
} from '../../../../packages/shared/src/schemas/documents'
import { userProfileSchema } from '../../../../packages/shared/src/schemas/users'
import { profileUser } from '../fixtures/view-builders'
import { loadMessages, assertInCatalog } from '../../fixtures/catalog'
import { centre, expectQuietStart, HANDS, press } from '../../fixtures/double-press'
import { recordNetwork, expectNoDuplicates } from '../../fixtures/network-log'

// ---------------------------------------------------------------------------
// Document fixtures
// ---------------------------------------------------------------------------

/** Stable ids in the shape the API sends. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const RESUME_A = uuid(1001)
const RESUME_B = uuid(1002)
const SCAN_X = uuid(1003)

function makeDoc(overrides: Record<string, unknown>) {
  return {
    id: uuid(0),
    ownerId: USERS.admin.id,
    projectId: null,
    category: 'RESUME',
    name: 'file.pdf',
    originalName: 'file.pdf',
    thumbnailS3Key: null,
    sizeBytes: 1024,
    mimeType: 'application/pdf',
    uploadedBy: USERS.admin.id,
    uploadedByDisplayName: 'Admin User',
    deletedAt: null,
    deletedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    statusBadge: null,
    invoiceTransactionId: null,
    invoicePendingSignature: false,
    ...overrides,
  }
}

// Three docs: two share "Резюме" in originalName, one "Скан"
const DOC_RESUME_A = makeDoc({
  id: RESUME_A,
  name: 'resume-alpha.pdf',
  originalName: 'Резюме Alpha.pdf',
  sizeBytes: 5000,
  createdAt: '2026-03-01T00:00:00.000Z',
})

const DOC_RESUME_B = makeDoc({
  id: RESUME_B,
  name: 'resume-beta.pdf',
  originalName: 'Резюме Beta.pdf',
  sizeBytes: 1000,
  createdAt: '2026-01-01T00:00:00.000Z',
})

const DOC_SCAN = makeDoc({
  id: SCAN_X,
  category: 'SCAN',
  name: 'scan-passport.jpg',
  originalName: 'Скан паспорта.jpg',
  sizeBytes: 2500,
  createdAt: '2026-06-01T00:00:00.000Z',
})

const ALL_DOCS = [DOC_RESUME_A, DOC_RESUME_B, DOC_SCAN]

// ---------------------------------------------------------------------------
// Helper: override the /documents mock
// ---------------------------------------------------------------------------

async function mockDocumentsList(page: Page, docs: ReturnType<typeof makeDoc>[]) {
  // Override ONLY the generic list route — specific sub-routes (download, hard,
  // restore) registered by mockAuthAs remain intact (LIFO stack in Playwright).
  await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) => {
    if (r.request().method() === 'GET') {
      return jsonValid(r, documentSchema.array(), docs)
    }
    return r.fallback()
  })
}

// ---------------------------------------------------------------------------
// AC1 — search narrows the list
// ---------------------------------------------------------------------------

test.describe('AC1: search field filters document list', () => {
  test('AC1a: typing "резюме" shows only 2 matching documents', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)

    await page.goto('/documents')

    // Counter element must be visible (list loaded)
    await expect(page.getByTestId('documents-counter-ALL')).toBeVisible()

    // Initially 3 docs rendered
    const listContainer = page.getByTestId('documents-list-view')
    await expect(listContainer.getByTestId('document-row')).toHaveCount(3)

    // Type in the search input
    const searchInput = page.getByTestId('documents-search')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('резюме')

    // After debounce settles — 2 rows remain
    await expect(listContainer.getByTestId('document-row')).toHaveCount(2)

    // Counter also updated
    await expect(page.getByTestId('documents-counter-ALL')).toContainText('2')
  })

  test('AC1b: × button clears search and restores full list', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)

    await page.goto('/documents')
    await expect(page.getByTestId('documents-counter-ALL')).toBeVisible()

    const searchInput = page.getByTestId('documents-search')
    await searchInput.fill('резюме')

    const listContainer = page.getByTestId('documents-list-view')
    await expect(listContainer.getByTestId('document-row')).toHaveCount(2)

    // Clear via the × button — aria-label from the uk catalog
    // (task-i18n-stage3e-pr1)
    const uk = await loadMessages('uk')
    const clearBtn = page.getByRole('button', { name: assertInCatalog(uk, 'Очистити пошук') })
    await expect(clearBtn).toBeVisible()
    await clearBtn.click()

    // All 3 documents restored
    await expect(listContainer.getByTestId('document-row')).toHaveCount(3)
    await expect(searchInput).toHaveValue('')
  })
})

// ---------------------------------------------------------------------------
// AC2 — sort changes document order
// ---------------------------------------------------------------------------

test.describe('AC2: sort select changes document order', () => {
  test('AC2a: sort by name А→Я puts "Alpha" before "Beta" before "Скан"', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)

    await page.goto('/documents')
    await expect(page.getByTestId('documents-counter-ALL')).toBeVisible()

    // Open sort select and pick name_asc — option text from the uk catalog
    // (SORT_OPTION_MESSAGES, task-i18n-stage3e-pr1)
    const sortSelect = page.getByTestId('documents-sort')
    await expect(sortSelect).toBeVisible()
    await sortSelect.click()
    const uk = await loadMessages('uk')
    await page.getByRole('option', { name: assertInCatalog(uk, 'Ім’я: А–Я') }).click()

    const listContainer = page.getByTestId('documents-list-view')
    const rows = listContainer.getByTestId('document-row')
    await expect(rows).toHaveCount(3)

    // Row order: Alpha < Beta < Скан (ru locale)
    await expect(rows.nth(0)).toHaveAttribute('data-doc-id', RESUME_A)
    await expect(rows.nth(1)).toHaveAttribute('data-doc-id', RESUME_B)
    await expect(rows.nth(2)).toHaveAttribute('data-doc-id', SCAN_X)
  })

  test('AC2b: sort by size largest first puts resume-a (5000B) first', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    // API returns: resume-a(5000) resume-b(1000) scan-x(2500) — unordered by size
    await mockDocumentsList(page, [DOC_RESUME_B, DOC_SCAN, DOC_RESUME_A])

    await page.goto('/documents')
    await expect(page.getByTestId('documents-counter-ALL')).toBeVisible()

    const sortSelect = page.getByTestId('documents-sort')
    await sortSelect.click()
    const uk = await loadMessages('uk')
    await page.getByRole('option', { name: assertInCatalog(uk, 'Спочатку більші') }).click()

    const listContainer = page.getByTestId('documents-list-view')
    const rows = listContainer.getByTestId('document-row')
    await expect(rows).toHaveCount(3)

    // Sorted inside each section; the résumés come before the scans.
    await expect(rows.nth(0)).toHaveAttribute('data-doc-id', RESUME_A)
    await expect(rows.nth(1)).toHaveAttribute('data-doc-id', RESUME_B)
    await expect(rows.nth(2)).toHaveAttribute('data-doc-id', SCAN_X)
  })
})

// ---------------------------------------------------------------------------
// The redesigned screen (redesign v2, wave 3)
// ---------------------------------------------------------------------------

const rowsOf = (page: Page) => page.getByTestId('document-row')
const many = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    makeDoc({
      id: uuid(i),
      originalName: `Скан ${String(i + 1).padStart(3, '0')}.jpg`,
      category: 'SCAN',
      mimeType: 'image/jpeg',
    }),
  )

test.describe('requests', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'network check runs in chromium only')
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
  })

  test('the first load asks for nothing twice and reads one list', async ({ page }) => {
    const log = recordNetwork(page)
    const lists: string[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/documents') lists.push(r.method())
    })
    await page.goto('/documents')
    await expect(rowsOf(page)).toHaveCount(3)
    expectNoDuplicates(await log.stop())
    expect(lists).toEqual(['GET'])
  })

  test('filters, sorting and a breakpoint change stay in memory', async ({ page }) => {
    await page.goto('/documents')
    await expect(rowsOf(page)).toHaveCount(3)
    const calls: string[] = []
    page.on('request', (r) => {
      if (/^\/api\/(documents|users|projects)/.test(new URL(r.url()).pathname)) calls.push(r.url())
    })
    // The old layout has three rows too: without its frame the new one is not there yet.
    for (const [width, frame] of [
      [900, 'tablet-rail'],
      [375, 'mobile-tab-bar'],
      [1440, 'desktop-sidebar'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 })
      await expect(page.getByTestId(frame)).toBeVisible()
      await expect(rowsOf(page)).toHaveCount(3)
    }
    await page.getByTestId('documents-search').fill('скан')
    await expect(rowsOf(page)).toHaveCount(1)
    expect(calls).toEqual([])
  })

  test('an upload sends the file once and reads the list once', async ({ page }) => {
    const uk = await loadMessages('uk')
    let docs = ALL_DOCS
    await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) => {
      if (r.request().method() !== 'POST') return jsonValid(r, documentSchema.array(), docs)
      const added = makeDoc({ id: uuid(2001), originalName: 'Новий скан.pdf', category: 'SCAN' })
      docs = [added, ...docs]
      return jsonValid(r, documentSchema, added, 201)
    })
    await page.goto('/documents')
    await expect(rowsOf(page)).toHaveCount(3)

    const left = async () => (await page.getByTestId('documents-search').boundingBox())!.x
    const before = await left()
    const chooser = page.waitForEvent('filechooser')
    await page.getByTestId('documents-upload-button').click()
    const picked = await chooser
    const calls: string[] = []
    page.on('request', (r) => {
      const { pathname } = new URL(r.url())
      if (pathname.startsWith('/api/documents')) calls.push(`${r.method()} ${pathname}`)
    })
    await picked.setFiles({
      name: 'Новий скан.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4'),
    })
    const add = page.getByTestId('upload-submit')
    await expect(add).toHaveText(assertInCatalog(uk, 'Додати'))
    // The panel takes its room on the right; the list keeps its left edge.
    expect(await left()).toBe(before)
    // A filter under which nothing can be added takes neither the form nor its file away.
    const pickCategory = async (name: string) => {
      await page.getByTestId('documents-category-filter').click()
      await page.getByRole('option', { name: assertInCatalog(uk, name), exact: true }).click()
    }
    await pickCategory('Чеки')
    await expect(page.getByTestId('documents-empty-receipts')).toBeVisible()
    await expect(add).toBeEnabled()
    await pickCategory('Усі категорії')
    await add.dblclick()
    await expect(add).toBeHidden()
    await expect(rowsOf(page)).toHaveCount(4)
    expect(calls).toEqual(['POST /api/documents', 'GET /api/documents'])
  })
})

/** The upload form with a category the person chose, and the question that guards it. */
async function changedUpload(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await mockAuthAs(page, USERS.admin)
  await mockDocumentsList(page, ALL_DOCS)
  const uk = await loadMessages('uk')
  const question = page.getByRole('alertdialog', {
    name: assertInCatalog(uk, 'Вийти без збереження?'),
  })
  const form = page.getByRole('dialog', { name: assertInCatalog(uk, 'Новий файл') })
  await page.goto('/documents')
  await expect(rowsOf(page)).toHaveCount(3)
  await page.getByTestId('upload-file-input').setInputFiles({
    name: 'Новий скан.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  })
  const scan = form.getByRole('radio', { name: assertInCatalog(uk, 'Скан') })
  await scan.click()
  /** Past the quiet start of the question, so the press counts. */
  const answer = async (text: 'Вийти' | 'Залишитися') => {
    await expect(question).toBeVisible()
    await page.waitForTimeout(600)
    await question.getByRole('button', { name: assertInCatalog(uk, text), exact: true }).click()
    await expect(question).toBeHidden()
    // On a phone «Скасувати» lies under «Залишитися»: a press at once is the second of a double one.
    await page.waitForTimeout(600)
  }
  return { question, form, scan, answer, cancel: assertInCatalog(uk, 'Скасувати') }
}

for (const width of [375, 1024, 1440]) {
  test(`${width}: a changed upload form asks before it closes`, async ({ page }) => {
    const { form, scan, answer, cancel } = await changedUpload(page, width)
    await page.keyboard.press('Escape')
    await answer('Залишитися')
    await expect(scan).toBeChecked()
    await form.getByRole('button', { name: cancel }).click()
    await answer('Вийти')
    await expect(form).toBeHidden()
  })
}

test('1440: the keyboard in the list or the menu does not drop a changed upload form', async ({
  page,
}) => {
  const { form, scan, answer } = await changedUpload(page, 1440)
  const name = ALL_DOCS[0]!.originalName
  const row = page.getByRole('button', { name, exact: true })
  const projects = page.getByTestId('desktop-sidebar').locator('a[href="/projects"]')
  for (const way of [row, projects]) {
    await way.focus()
    await page.keyboard.press('Enter')
    await answer('Залишитися')
    await expect(way).toBeFocused()
    await expect(page).toHaveURL(/\/documents$/)
    await expect(scan).toBeChecked()
  }
  await row.focus()
  await page.keyboard.press('Enter')
  await answer('Вийти')
  await expect(form).toBeHidden()
  // The opened document has the focus, not the row behind the question.
  await expect(page.getByRole('dialog', { name }).locator(':focus')).toHaveCount(1)
})

test('a long list: pages on a desktop, «show more» on a phone', async ({ page }) => {
  const uk = await loadMessages('uk')
  await mockAuthAs(page, USERS.admin)
  await mockDocumentsList(page, many(120))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/documents')
  await expect(rowsOf(page)).toHaveCount(50)
  const pager = page.getByTestId('documents-pager')
  await pager.getByRole('button', { name: assertInCatalog(uk, 'Наступна сторінка') }).click()
  await expect(pager.getByRole('status')).toHaveText('З 51 до 100 із 120')
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(rowsOf(page)).toHaveCount(50)
  // A pointer click scrolls to the button first, and the end of the list in view loads by itself.
  await page.getByRole('button', { name: 'Показати ще 50' }).dispatchEvent('click')
  await expect(rowsOf(page)).toHaveCount(100)
  await page.getByRole('button', { name: 'Показати ще 20' }).dispatchEvent('click')
  await expect(rowsOf(page)).toHaveCount(120)
})

test('an ADMIN takes a delete back from the toast', async ({ page }) => {
  const uk = await loadMessages('uk')
  let gone = false
  await mockAuthAs(page, USERS.admin)
  await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
    jsonValid(r, documentSchema.array(), gone ? [DOC_RESUME_B, DOC_SCAN] : ALL_DOCS),
  )
  await page.route(new RegExp(`${API_RE}/documents/${RESUME_A}(/restore)?$`), (r) => {
    gone = r.request().method() === 'DELETE'
    return r.fallback()
  })
  await page.goto('/documents')
  await page.getByRole('button', { name: 'Дії: Резюме Alpha.pdf' }).click()
  await page.getByTestId('document-row-delete').click()
  await expect(rowsOf(page)).toHaveCount(2)
  await expect(page.getByTestId('documents-search')).toBeFocused()
  await page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') }).click()
  await expect(rowsOf(page)).toHaveCount(3)
})

test('a delete without a connection sends nothing, on the reconnect either', async ({ page }) => {
  await mockAuthAs(page, USERS.admin)
  const { answer, deletes } = await holdDelete(page, RESUME_A, [DOC_RESUME_B, DOC_SCAN])
  answer()
  await page.goto('/documents')
  await expect(rowsOf(page)).toHaveCount(3)
  await page.context().setOffline(true)
  await page.getByRole('button', { name: 'Дії: Резюме Alpha.pdf' }).click()
  await page.getByTestId('document-row-delete').click()
  await expect(page.getByText('Немає з’єднання, тож нічого не надіслано.')).toBeVisible()
  await page.context().setOffline(false)
  await page.waitForTimeout(1000) // long enough for a parked request to go out
  await expect(rowsOf(page)).toHaveCount(3)
  expect(deletes).toEqual([])
})

/** The list, and a delete of `held` that answers when `answer` is called; then the list is `after`. */
async function holdDelete(page: Page, held: string, after: ReturnType<typeof makeDoc>[]) {
  let docs = ALL_DOCS
  let answer = () => {}
  const answered = new Promise<void>((resolve) => (answer = resolve))
  const deletes: string[] = []
  await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
    jsonValid(r, documentSchema.array(), docs),
  )
  await page.route(new RegExp(`${API_RE}/documents/${held}$`), async (r) => {
    deletes.push(r.request().method())
    await answered
    docs = after
    return r.fallback()
  })
  return { answer, deletes }
}

test('a delete goes out once, and the document stays locked until the answer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockAuthAs(page, USERS.admin)
  const { answer, deletes } = await holdDelete(page, RESUME_A, [DOC_RESUME_B, DOC_SCAN])
  await page.goto('/documents')
  const row = page.getByRole('button', { name: 'Резюме Alpha.pdf', exact: true })
  await row.click()
  await page.getByTestId('document-detail-delete').dblclick()
  await expect(page.getByTestId('document-detail')).toBeHidden()
  await row.click()
  const button = page.getByTestId('document-detail-delete')
  await expect(button).toBeDisabled()
  await expect(button).toHaveAttribute('aria-busy', 'true')
  answer()
  await expect(rowsOf(page)).toHaveCount(2)
  expect(deletes).toEqual(['DELETE'])
})

for (const width of [375, 1024, 1440]) {
  test(`${width}: a preview closes when its document leaves the list, the focus stays`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockAuthAs(page, USERS.admin)
    const { answer } = await holdDelete(page, RESUME_B, [DOC_SCAN])
    await page.goto('/documents')
    await page.getByRole('button', { name: 'Дії: Резюме Beta.pdf' }).click()
    await page.getByTestId('document-row-delete').click()
    await expect(page.getByRole('menu')).toBeHidden()
    await page.getByRole('button', { name: 'Резюме Alpha.pdf', exact: true }).click()
    await expect(page.getByTestId('document-detail')).toBeVisible()
    // The answer brings a list without either résumé: someone else removed the open one.
    answer()
    await expect(page.getByTestId('document-detail')).toBeHidden()
    await expect(rowsOf(page)).toHaveCount(1)
    await expect(page.getByText('Цей документ уже недоступний. Перегляд закрито')).toBeVisible()
    await expect(page.getByTestId('documents-search')).toBeFocused()
  })
}

test('«Відкрити» with a link that has run out opens a tab with a new one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockAuthAs(page, USERS.admin)
  await mockDocumentsList(page, [{ ...DOC_SCAN, mimeType: 'image/jpeg' }])
  const picture = 'https://files.example.test/scan'
  let links = 0
  await page.route(new RegExp(`${API_RE}/documents/${SCAN_X}/preview$`), (r) =>
    jsonValid(r, presignedDownloadSchema, {
      url: `${picture}?link=${++links}`,
      // The first link is about to end; the one asked for at the press lives on.
      expiresAt: new Date(Date.now() + (links === 1 ? 5_000 : 1_800_000)).toISOString(),
    }),
  )
  await page.context().route(`${picture}*`, (r) =>
    r.fulfill({
      contentType: 'image/svg+xml',
      headers: { 'access-control-allow-origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"/>',
    }),
  )
  await page.goto('/documents')
  await page.getByRole('button', { name: 'Скан паспорта.jpg', exact: true }).click()
  await expect(page.getByRole('img', { name: /Скан паспорта/ })).toBeVisible()
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Відкрити' }).click()
  await (await popup).waitForURL(`${picture}?link=2`)
  expect(links).toBe(2)
})

test('geometry, touch size and contrast on every width', async ({ page }) => {
  test.setTimeout(90_000)
  await mockAuthAs(page, USERS.admin)
  await mockDocumentsList(page, [
    ...many(60),
    makeDoc({ id: uuid(2000), originalName: `${'Довга-назва-без-пробілів'.repeat(6)}.pdf` }),
  ])
  await page.goto('/documents')
  const root = page.getByTestId('documents-page')
  const row = rowsOf(page).first()
  await expect(row).toBeVisible()
  for (const width of [...WIDTHS, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(row).toBeVisible()
    // The layout of the new width is drawn one render after the resize.
    await expect
      .poll(
        () =>
          page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          ),
        `page overflow at ${width}`,
      )
      .toBeLessThanOrEqual(0)
    expect(await lowContrast(root), `contrast at ${width}`).toEqual([])
    // The header, the section and the rows share one right edge: no empty column.
    const [list, menu] = await Promise.all([
      page.getByTestId('documents-list-view').boundingBox(),
      row.getByTestId('document-row-menu').boundingBox(),
    ])
    expect(list!.x + list!.width - menu!.x - menu!.width).toBeLessThanOrEqual(12)
    if (width >= 1024) continue
    // The name button covers its whole row, so the row is measured instead of it.
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    const small = await root.evaluate((el) =>
      [
        ...el.querySelectorAll<HTMLElement>(
          'button:not([data-testid=document-row-title]), input:not([type=file]), a[href]',
        ),
      ]
        .map((node) => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 1 && (box.height < 44 || box.width < 44))
        .map(
          ({ node, box }) =>
            `${node.dataset['testid'] ?? node.textContent} ${box.width}x${box.height}`,
        ),
    )
    expect(small, `touch size at ${width}`).toEqual([])
  }
})

for (const [width, height] of [
  [375, 68],
  [768, 68],
  [1440, 41],
] as const)
  test(`${width}: the rows stand still when the list arrives`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockAuthAs(page, USERS.admin)
    let answer = () => {}
    const slow = new Promise<void>((done) => (answer = done))
    await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), async (r) => {
      await slow
      return jsonValid(r, documentSchema.array(), many(12))
    })
    await page.goto('/documents')
    const places = (id: string) =>
      page.getByTestId(id).evaluateAll((rows) =>
        rows.slice(0, 5).map((row) => {
          const { y, height: tall } = row.getBoundingClientRect()
          return [Math.round(y), Math.round(tall)]
        }),
      )
    await expect(page.getByTestId('document-skeleton').first()).toBeVisible()
    const before = await places('document-skeleton')
    expect(before[0]![1]).toBe(height)
    answer()
    await expect(rowsOf(page).first()).toBeVisible()
    expect(await places('document-row')).toEqual(before)
  })

test('the toolbar keeps one row at 1024 px and beside an open preview', async ({ page }) => {
  await mockAuthAs(page, USERS.admin)
  await mockDocumentsList(page, ALL_DOCS)
  await page.goto('/documents')
  const bar = page.getByTestId('documents-search').locator('xpath=../..')
  const rows = () =>
    bar.evaluate(
      (el) =>
        new Set(
          [...el.children].map((child) => {
            const box = child.getBoundingClientRect()
            return Math.round(box.y + box.height / 2)
          }),
        ).size,
    )
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(rowsOf(page)).toHaveCount(3)
  await expect.poll(rows, 'rows at 1024').toBe(1)
  await page.setViewportSize({ width: 1440, height: 900 })
  await rowsOf(page).first().getByTestId('document-row-title').click()
  await expect(page.getByTestId('document-detail-uploader-link')).toBeVisible()
  await expect.poll(rows, 'rows beside the preview').toBe(1)
})

for (const width of [375, 1440])
  test(`${width}: the search keeps every letter of a fast hand and the place of the caret`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, many(60))
    await page.goto('/documents')
    await expect(rowsOf(page).first()).toBeVisible()
    const search = page.getByTestId('documents-search')
    await search.click()
    await page.keyboard.type('kovalenko', { delay: 0 })
    await expect(search).toHaveValue('kovalenko')
    for (let step = 0; step < 5; step++) await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('XY', { delay: 0 })
    await expect(search).toHaveValue('kovaXYlenko')
    // The filter runs after the typing: it must not touch the field either.
    await page.waitForTimeout(400)
    await page.keyboard.type('Z')
    await expect(search).toHaveValue('kovaXYZlenko')
    await page.getByRole('button', { name: 'Очистити пошук' }).click()
    await expect(search).toHaveValue('')
    await expect(rowsOf(page).first()).toBeVisible()
  })

for (const { viewport, hasTouch } of HANDS)
  test.describe(`${viewport.width}: a second press on a row`, () => {
    test.use({ viewport, hasTouch })
    test('opens the preview and deletes nothing', async ({ page }) => {
      test.slow()
      // A panel that slides in would let the press fall beside its button.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await mockAuthAs(page, USERS.admin)
      await mockDocumentsList(page, ALL_DOCS)
      const writes: string[] = []
      page.on('request', (r) => {
        if (r.method() !== 'GET' && r.url().includes('/documents/')) writes.push(r.method())
      })
      const row = rowsOf(page).first().getByTestId('document-row-title')
      const question = page.getByRole('dialog')
      const answer = page.getByTestId('document-detail-delete')
      const open = async () => {
        await page.goto('/documents')
        await row.waitFor()
        return centre(row)
      }
      if (viewport.width < 1440) {
        await expectQuietStart(page, hasTouch, { open, question, answer, writes })
      } else {
        // Beside the list, which answers at once: only the panel has the quiet start.
        for (const gap of [0, 100, 250, 400]) {
          await press(page, hasTouch, await open())
          await answer.waitFor()
          await page.waitForTimeout(gap)
          await press(page, hasTouch, await centre(answer))
        }
      }
      await page.waitForTimeout(600)
      expect(writes).toEqual([])
      await press(page, hasTouch, await centre(answer))
      await expect.poll(() => writes).toEqual(['DELETE'])

      // The same way by the keyboard.
      await open()
      await row.focus()
      await page.keyboard.press('Enter')
      await answer.waitFor()
      await page.waitForTimeout(600)
      await answer.focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => writes).toEqual(['DELETE', 'DELETE'])
    })
  })

for (const { viewport, hasTouch } of HANDS.slice(1, 3))
  test.describe(`${viewport.width}: a row pressed twice while the last preview leaves`, () => {
    test.use({ viewport, hasTouch })
    test('opens the next preview and deletes nothing', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      await mockDocumentsList(page, ALL_DOCS)
      const writes: string[] = []
      page.on('request', (r) => {
        if (r.method() !== 'GET' && r.url().includes('/documents/')) writes.push(r.method())
      })
      await page.goto('/documents')
      const row = rowsOf(page).first().getByTestId('document-row-title')
      await row.waitFor()
      const place = await centre(row)
      await press(page, hasTouch, place)
      const remove = page.getByTestId('document-detail-delete')
      await remove.waitFor()
      await page.waitForTimeout(700)
      const answer = await centre(remove)
      await page.keyboard.press('Escape')
      // The sheet is still on its way out; the shade over the list of a tablet leaves before it.
      await page.waitForTimeout(viewport.width < 640 ? 60 : 180)
      await press(page, hasTouch, place)
      await expect(page.getByRole('dialog')).toHaveAttribute('data-state', 'open')
      for (let i = 0; i < 3; i++) {
        await page.waitForTimeout(100)
        await press(page, hasTouch, answer)
      }
      await page.waitForTimeout(400)
      expect(writes).toEqual([])
      await expect(page.getByRole('dialog')).toHaveCount(1)
    })
  })

test.describe('1440: the panel beside the list', () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true })
  test('hears no finger that came down early and no second Enter, the list hears all', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/documents/')) writes.push(r.method())
    })
    await page.goto('/documents')
    const titles = rowsOf(page).getByTestId('document-row-title')
    const remove = page.getByTestId('document-detail-delete')
    await titles.first().tap()
    await remove.waitFor()
    const point = await centre(remove)
    const cdp = await page.context().newCDPSession(page)
    await page.waitForTimeout(250)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.waitForTimeout(400)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)
    expect(writes).toEqual([])

    const panel = page.getByRole('dialog')
    await panel.getByRole('button', { name: 'Закрити' }).tap()
    await expect(panel).toHaveCount(0)
    await page.waitForTimeout(600)
    await titles.first().focus()
    await page.keyboard.press('Enter')
    await expect(panel).toBeVisible()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(200)
    await expect(panel).toBeVisible()

    // Another row at once: the list has no quiet start.
    const second = (await titles.nth(1).textContent())!
    await titles.nth(1).tap()
    await expect(page.getByRole('dialog', { name: second })).toBeVisible()
    expect(writes).toEqual([])
  })
})

for (const { viewport, hasTouch } of HANDS.slice(2))
  test.describe(`${viewport.width}: a second press after the menu of a row`, () => {
    test.use({ viewport, hasTouch })
    test('opens no document behind it, a later one does', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      await mockDocumentsList(page, ALL_DOCS)
      const preview = page.getByRole('dialog')
      const pressTwice = async (gap: number) => {
        await page.goto('/documents')
        const menu = rowsOf(page)
          .first()
          .getByRole('button', { name: /^Дії: / })
        await press(page, hasTouch, await centre(menu))
        const remove = page.getByTestId('document-row-delete')
        await remove.waitFor()
        const box = (await remove.boundingBox())!
        // The left end of the item: the names of the rows are nearer to it.
        const place = { x: box.x + 12, y: box.y + box.height / 2 }
        await press(page, hasTouch, place)
        // The quiet time counts from the close: the menu still fades out for a part of it.
        await remove.waitFor({ state: 'detached' })
        await page.waitForTimeout(gap)
        await press(page, hasTouch, place)
      }
      for (const gap of [0, 100, 200]) {
        await pressTwice(gap)
        await page.waitForTimeout(300)
        await expect(preview, `${gap} ms`).toHaveCount(0)
      }
      await pressTwice(700)
      await expect(preview).toBeVisible()
    })
  })

for (const [width, menu] of [
  [1440, 'folded'],
  [1440, 'unfolded'],
  [1536, 'unfolded'],
  [1680, 'unfolded'],
  [1920, 'unfolded'],
  [2560, 'unfolded'],
] as const)
  test.describe(`${width}, the menu ${menu}: the list beside a panel`, () => {
    test.use({ viewport: { width, height: 900 } })
    test('keeps its left edge, ends before the panel, and takes its width back', async ({
      page,
    }) => {
      await page.addInitScript(
        (value) => localStorage.setItem('sidebar-collapsed', value),
        String(menu === 'folded'),
      )
      await mockAuthAs(page, USERS.admin)
      await mockDocumentsList(page, ALL_DOCS)
      await page.goto('/documents')
      const list = page.getByTestId('documents-scroller')
      await expect(list).toBeVisible()
      const alone = (await list.boundingBox())!
      const menuWidth = (await page.getByTestId('desktop-sidebar').boundingBox())!.width
      // Without a panel the page is 1152 px wide at most and stands in the middle.
      const room = await page.getByTestId('app-content').evaluate((el) => el.clientWidth)
      const cap = Math.min(room, 1152)
      const edge = Math.min(24, Math.max(4, (1152 - cap) * 24))
      expect(alone.width).toBe(cap - 2 * edge)
      expect(alone.x).toBe(menuWidth + (room - cap) / 2 + edge)
      await rowsOf(page).first().getByTestId('document-row-title').click()
      const panel = page.getByRole('dialog')
      await page.waitForTimeout(600)
      const box = (await list.boundingBox())!
      expect(box.x).toBe(alone.x)
      // A classic scroll bar keeps its place between the list and the panel.
      const bar = await page
        .getByTestId('app-content')
        .evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)
      const gap = Math.min(24, alone.x - menuWidth) + bar
      // On a very wide screen the panel is beside the list anyway: then nothing moves.
      const right = Math.min((await panel.boundingBox())!.x - gap, alone.x + alone.width)
      expect(box.x + box.width).toBe(right)
      await panel.getByRole('button', { name: 'Закрити' }).click()
      await expect.poll(() => list.boundingBox()).toEqual(alone)
    })
  })

test.describe('1280: the list under a panel', () => {
  test.use({ viewport: { width: 1280, height: 900 } })
  test('keeps its place and its width', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    await page.goto('/documents')
    const list = page.getByTestId('documents-scroller')
    await expect(list).toBeVisible()
    const alone = (await list.boundingBox())!
    await rowsOf(page).first().getByTestId('document-row-title').click()
    const panel = page.getByRole('dialog')
    await expect(panel).toBeVisible()
    await page.waitForTimeout(600)
    expect(await list.boundingBox()).toEqual(alone)
    await panel.getByRole('button', { name: 'Закрити' }).click()
    await expect(panel).toHaveCount(0)
    expect(await list.boundingBox()).toEqual(alone)
  })
})

test.describe('1440: a double press on the cross of the panel', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('opens no file window, a later press on the same place does', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    let windows = 0
    page.on('filechooser', () => (windows += 1))
    await page.goto('/documents')
    const row = rowsOf(page).first().getByTestId('document-row-title')
    const panel = page.getByRole('dialog')
    let cross = { x: 0, y: 0 }
    for (const gap of [0, 100, 250, 400]) {
      await row.click()
      await page.waitForTimeout(600)
      cross = await centre(panel.getByRole('button', { name: 'Закрити' }))
      await page.mouse.click(cross.x, cross.y)
      await expect(panel).toHaveCount(0)
      await page.waitForTimeout(gap)
      await page.mouse.click(cross.x, cross.y)
      await page.waitForTimeout(600)
      expect(windows, `${gap} ms`).toBe(0)
    }
    await page.mouse.click(cross.x, cross.y)
    await expect.poll(() => windows).toBe(1)
  })
})

test.describe('1440: the message about a deleted document', () => {
  test.use({ viewport: { width: 1440, height: 900 } })
  test('stands clear of the buttons of the next document and leaves by itself', async ({
    page,
  }) => {
    test.slow()
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    await page.goto('/documents')
    const titles = rowsOf(page).getByTestId('document-row-title')
    const panel = page.getByRole('dialog')
    await titles.first().click()
    await page.waitForTimeout(600)
    await page.getByTestId('document-detail-delete').click()
    const message = page.getByRole('group', { name: 'Документ видалено' })
    await message.waitFor()
    await titles.nth(1).click()
    await expect(panel).toBeVisible()
    await page.waitForTimeout(500)
    const box = (await message.boundingBox())!
    const buttons = await panel.getByRole('button').all()
    expect(buttons.length).toBeGreaterThan(3)
    for (const button of buttons) {
      const b = (await button.boundingBox())!
      const isApart =
        b.x + b.width <= box.x ||
        box.x + box.width <= b.x ||
        b.y + b.height <= box.y ||
        box.y + box.height <= b.y
      expect(isApart, (await button.textContent()) ?? '').toBe(true)
    }
    const dock = (await panel.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(dock.x)
    await expect(message).toHaveCount(0, { timeout: 12_000 })
    await expect(panel).toBeVisible()
  })
})

test.describe('under a finger', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } })
  test('the links of the preview are 44 px tall and do not cover each other', async ({
    page,
  }, info) => {
    test.skip(info.project.name !== 'chromium', 'a coarse pointer is emulated in chromium only')
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, [makeDoc({ projectId: uuid(9) })])
    await page.goto('/documents')
    await rowsOf(page).first().getByTestId('document-row-title').click()
    const boxes = []
    for (const id of ['document-detail-uploader-link', 'document-detail-project-link']) {
      await expect(page.getByTestId(id)).toBeVisible()
      boxes.push((await page.getByTestId(id).boundingBox())!)
    }
    boxes.sort((a, b) => a.y - b.y)
    for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44)
    expect(boxes[0]!.y + boxes[0]!.height).toBeLessThanOrEqual(boxes[1]!.y)
  })

  test('the second tap of a delete does not press the undo that appears, a later one does', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/documents/')) writes.push(r.method())
    })
    await page.goto('/documents')
    await page.getByRole('button', { name: 'Дії: Резюме Beta.pdf' }).tap()
    await page.getByTestId('document-row-delete').tap()
    const undo = page.getByRole('group', { name: 'Документ видалено' }).getByRole('button')
    await undo.waitFor()
    const { x, y } = await centre(undo)
    await page.touchscreen.tap(x, y)
    await page.waitForTimeout(600)
    expect(writes).toEqual(['DELETE'])
    await undo.tap()
    await expect.poll(() => writes).toEqual(['DELETE', 'POST'])
  })

  test('a finger that came down on the undo too early does not press it when it is lifted', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    const writes: string[] = []
    page.on('request', (r) => {
      if (r.method() !== 'GET' && r.url().includes('/documents/')) writes.push(r.method())
    })
    await page.goto('/documents')
    await page.getByRole('button', { name: 'Дії: Резюме Beta.pdf' }).tap()
    await page.getByTestId('document-row-delete').tap()
    const undo = page.getByRole('group', { name: 'Документ видалено' }).getByRole('button')
    await undo.waitFor()
    const point = await centre(undo)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await page.waitForTimeout(650)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)
    expect(writes).toEqual(['DELETE'])
    await undo.tap()
    await expect.poll(() => writes).toEqual(['DELETE', 'POST'])
  })

  test('the closed owner field shows the whole email of a namesake', async ({ page }) => {
    const email = 'a.very.long.address@mail.example.com'
    await mockAuthAs(page, USERS.admin)
    await mockDocumentsList(page, ALL_DOCS)
    const { senior, junior } = USERS
    await page.route(new RegExp(`${API_RE}/users(\\?.*)?$`), (r) =>
      jsonValid(r, userProfileSchema.array(), [
        profileUser(senior),
        profileUser({ ...junior, displayName: senior.displayName, email }),
      ]),
    )
    await page.goto('/documents')
    await expect(rowsOf(page).first()).toBeVisible()
    await page.getByTestId('upload-file-input').setInputFiles({
      name: 'file.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4'),
    })
    const field = page.getByTestId('upload-owner')
    const height = async () => (await field.boundingBox())!.height
    const oneLine = await height()
    expect(oneLine).toBeGreaterThanOrEqual(44)
    await field.click()
    await page.getByRole('option', { name: email }).click()
    const text = field.getByText(email)
    await expect(text).toBeVisible()
    expect(
      await text.evaluate((el) => [
        el.scrollWidth - el.clientWidth,
        el.scrollHeight - el.clientHeight,
      ]),
    ).toEqual([0, 0])
    expect(await height()).toBeGreaterThan(oneLine)
    // The text takes no room from the arrow.
    expect((await field.locator('svg').boundingBox())!.width).toBe(16)
  })
})
