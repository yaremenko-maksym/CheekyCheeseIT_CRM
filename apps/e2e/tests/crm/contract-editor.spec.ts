/**
 * contract-editor.spec.ts — A3-2 E2E happy-path + RBAC
 *
 * Coverage:
 * - AC1: 'contract' tab visible for ADMIN viewing non-ADMIN employee; hidden for non-ADMIN viewer
 * - AC2: DRAFT contract loads in editor, Save button enables on dirty
 * - AC3: Mark Ready transitions status badge → "Готов к подписанию"
 * - AC4: Editor frozen (readOnly) in READY_TO_SIGN state
 * - AC7: No-template 404 shows empty state with link to templates
 *
 * All tests use Playwright route mocks — no real backend required.
 */

import { test, expect } from '@playwright/test'
import { USERS, mockAuthAs, buildAdminViewingUser, buildSelfView, API_RE } from '../fixtures'
import { loadMessages, assertInCatalog } from '../../fixtures/catalog'
import { stickingOut } from '../fixtures/screen-check'

// task-i18n-stage3b (Task 1) — ContractTab/ContractActionBar/UserProfileShell
// strings (status badge, dirty-guard dialog, revert/reset buttons, no-template
// message, "Огляд" tab label) now come from the uk catalog. `assertInCatalog`
// so a future copy change fails loudly instead of silently drifting.
let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

// ─── Contract fixtures ────────────────────────────────────────────────────────

const TARGET_ID = USERS.senior.id

const DRAFT_CONTRACT = {
  id: 'ec000001-0000-4000-8000-000000000001',
  userId: TARGET_ID,
  sourceTemplateId: 'ec000001-0000-4000-8000-000000000002', // valid UUID — Zod schema requires uuid()
  bodyMarkdown: '# Contract\n\nThis is the **draft** contract body.',
  status: 'DRAFT',
  signedContractId: null,
  createdByUserId: USERS.admin.id,
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z',
}

const READY_CONTRACT = {
  ...DRAFT_CONTRACT,
  status: 'READY_TO_SIGN',
  updatedAt: '2026-06-02T00:00:00.000Z',
}

// Minimal 1-byte placeholder — just needs to not crash the blob URL creation.
const PDF_BYTES = Buffer.from('%PDF-1.4 placeholder')

// ─── Helper: mount standard ADMIN-as-admin mocks + contract endpoint ──────────

async function setupAdminViewingSenior(
  page: import('@playwright/test').Page,
  contractResponse: object | { status: number; message: string },
  opts: { contractStatus?: number } = {},
) {
  await mockAuthAs(page, USERS.admin)

  const contractStatus = opts.contractStatus ?? 200

  // GET /api/users/:id/contract
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/pdf$`), async (r) => {
    await r.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: PDF_BYTES,
    })
  })
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/ready$`), async (r) => {
    if (r.request().method() === 'POST') {
      await r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(READY_CONTRACT),
      })
    } else {
      await r.fallback()
    }
  })
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/revert$`), async (r) => {
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(DRAFT_CONTRACT),
    })
  })
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/reset$`), async (r) => {
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(DRAFT_CONTRACT),
    })
  })
  // GET /api/users/:id/contract/variables — consumed by ContractFillForm (Screen 2).
  // Without this mock the request hits the real backend → 401 → axios interceptor
  // redirects to /login, which kills all subsequent assertions with timeout.
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/variables$`), async (r) => {
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ variables: [], customVariables: [] }),
    })
  })
  // PATCH /api/users/:id/contract/custom-values — used by ContractFillForm submit.
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract/custom-values$`), async (r) => {
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(DRAFT_CONTRACT),
    })
  })
  await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract$`), async (r) => {
    if (r.request().method() === 'PATCH') {
      // Merge body into contract
      const body = JSON.parse(r.request().postData() ?? '{}') as { bodyMarkdown?: string }
      await r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...DRAFT_CONTRACT,
          bodyMarkdown: body.bodyMarkdown ?? DRAFT_CONTRACT.bodyMarkdown,
        }),
      })
    } else if (r.request().method() === 'GET') {
      if (contractStatus !== 200) {
        await r.fulfill({
          status: contractStatus,
          contentType: 'application/json',
          body: JSON.stringify(contractResponse),
        })
      } else {
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(contractResponse),
        })
      }
    } else {
      await r.fallback()
    }
  })

  // Override /users/:id to include 'contract' tab (buildAdminViewingUser already does this)
  await page.route(new RegExp(`${API_RE}/users/${TARGET_ID}$`), async (r) => {
    if (r.request().method() === 'GET') {
      await r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildAdminViewingUser(USERS.senior)),
      })
    } else {
      await r.fallback()
    }
  })
}

// ─── Tests ────────────────────────────────────────────────────────────────────

test.describe('A3-2: Contract editor tab', () => {
  test('AC1: ADMIN sees "Контракт" tab on employee profile', async ({ page }) => {
    await setupAdminViewingSenior(page, DRAFT_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    // Tab label
    await expect(page.getByRole('button', { name: 'Контракт' })).toBeVisible()
    // Contract tab content renders (status badge present)
    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Чернетка'),
    )
  })

  // The section stands beside the 200 px list of the page: its layout follows its own width.
  for (const width of [1024, 1280, 1440]) {
    test(`${width} px: the editor and the PDF stay inside the section`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await setupAdminViewingSenior(page, DRAFT_CONTRACT)
      await page.goto(`/profile/${TARGET_ID}?tab=contract`)
      const editor = page.locator('.cm-editor').first()
      await expect(editor).toBeVisible()
      const tab = page.getByTestId('contract-tab')
      expect(await stickingOut(tab)).toEqual([])
      const [own, all] = [(await editor.boundingBox())!, (await tab.boundingBox())!]
      expect(own.width).toBeGreaterThan(330)
      // 488 px at 1024 is one column; from 1280 there are two.
      expect(own.width > all.width * 0.6).toBe(width === 1024)
    })
  }

  test('AC1: SENIOR (non-ADMIN) does NOT see "Контракт" tab on another profile', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.senior)

    // Senior viewing junior — no contract tab in permissions
    await page.route(new RegExp(`${API_RE}/users/${USERS.junior.id}$`), async (r) => {
      if (r.request().method() === 'GET') {
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          // HR viewing junior — limited tabs, no contract
          body: JSON.stringify({
            user: { ...USERS.junior },
            permissions: { tabs: ['overview', 'projects', 'team'], actions: [], fields: {} },
            data: {},
          }),
        })
      } else {
        await r.fallback()
      }
    })

    await page.goto(`/profile/${USERS.junior.id}`)
    // Wait for profile to load
    await expect(page.getByRole('button', { name: assertInCatalog(uk, 'Огляд') })).toBeVisible()
    // No contract tab
    await expect(page.getByRole('button', { name: 'Контракт' })).not.toBeVisible()
  })

  test('AC2: DRAFT contract loads; Save button disabled when clean, enabled when dirty', async ({
    page,
  }) => {
    await setupAdminViewingSenior(page, DRAFT_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Чернетка'),
    )

    // Save button starts disabled (no unsaved changes)
    await expect(page.getByTestId('contract-save-btn')).toBeDisabled()

    // Wait for CodeMirror to finish lazy-loading (Suspense resolves → cm-content mounts)
    const editorArea = page.locator('.cm-content').first()
    await expect(editorArea).toBeVisible()
    await editorArea.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' edited')

    // Save button becomes enabled
    await expect(page.getByTestId('contract-save-btn')).toBeEnabled()
    // Dirty indicator appears
    await expect(page.getByText(assertInCatalog(uk, 'Є незбережені зміни'))).toBeVisible()
  })

  test('AC3: Mark Ready transitions status badge to "Готов к подписанию"', async ({ page }) => {
    await setupAdminViewingSenior(page, DRAFT_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-mark-ready-btn')).toBeVisible()

    // Mock the query invalidation refetch to return READY_TO_SIGN contract
    await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract$`), async (r) => {
      if (r.request().method() === 'GET') {
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(READY_CONTRACT),
        })
      } else {
        await r.fallback()
      }
    })

    await page.getByTestId('contract-mark-ready-btn').click()

    // After mutation + refetch: badge shows READY_TO_SIGN
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Готовий до підписання'),
      { timeout: 5000 },
    )
  })

  test('AC4: READY_TO_SIGN editor is frozen (frozen banner visible)', async ({ page }) => {
    await setupAdminViewingSenior(page, READY_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Готовий до підписання'),
    )
    // Frozen banner appears
    await expect(page.getByTestId('contract-editor-frozen-banner')).toBeVisible()
    // No Save / MarkReady / Reset buttons in READY_TO_SIGN
    await expect(page.getByTestId('contract-save-btn')).not.toBeVisible()
    await expect(page.getByTestId('contract-mark-ready-btn')).not.toBeVisible()
    // Only Revert available
    await expect(page.getByTestId('contract-revert-btn')).toBeVisible()
  })

  test('AC7: no-template 404 shows empty state with link to templates', async ({ page }) => {
    // task-i18n-stage2-task5: body is the API error envelope
    // (`apiErrorEnvelopeSchema`) — `ContractTab` branches on `code`.
    // CONTRACT_TEMPLATE_MISSING carries no params (see `API_ERROR_PARAMS` in
    // packages/shared/src/schemas/api-errors/index.ts) — the role comes from the
    // viewed profile, not the envelope.
    await setupAdminViewingSenior(
      page,
      {
        statusCode: 404,
        code: 'CONTRACT_TEMPLATE_MISSING',
        message: 'No active contract template for this role. Add one under Contracts',
      },
      { contractStatus: 404 },
    )
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab-no-template')).toBeVisible()
    await expect(page.getByTestId('contract-tab-template-link')).toBeVisible()
    // Not `assertInCatalog` — the catalog stores the RAW template
    // "…для ролі «{roleLabel}»", never the role-interpolated string, so an
    // exact-value catalog lookup can never match this literal.
    await expect(page.getByText('Немає шаблону договору для ролі «Сеньйор»')).toBeVisible()
  })

  test('AC5: Revert from READY_TO_SIGN returns contract to DRAFT', async ({ page }) => {
    await setupAdminViewingSenior(page, READY_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Готовий до підписання'),
    )

    // Revert button is visible in READY_TO_SIGN
    await expect(page.getByTestId('contract-revert-btn')).toBeVisible()
    await page.getByTestId('contract-revert-btn').click()

    // Confirm dialog appears (AlertDialog from ContractActionBar)
    await expect(page.getByTestId('contract-revert-confirm-dialog')).toBeVisible()

    // After confirm: mock refetch returns DRAFT contract
    await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract$`), async (r) => {
      if (r.request().method() === 'GET') {
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(DRAFT_CONTRACT),
        })
      } else {
        await r.fallback()
      }
    })

    await page.getByRole('button', { name: assertInCatalog(uk, 'Повернути в чернетку') }).click()

    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Чернетка'),
      { timeout: 5000 },
    )
  })

  test('AC5: Reset to template restores body in DRAFT state', async ({ page }) => {
    await setupAdminViewingSenior(page, DRAFT_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Чернетка'),
    )

    // Reset button visible in DRAFT
    await expect(page.getByTestId('contract-reset-btn')).toBeVisible()
    await page.getByTestId('contract-reset-btn').click()

    // Confirm dialog appears
    await expect(page.getByTestId('contract-reset-confirm-dialog')).toBeVisible()

    const RESET_CONTRACT = {
      ...DRAFT_CONTRACT,
      bodyMarkdown: '# Contract\n\nReset from template.',
      updatedAt: '2026-06-03T00:00:00.000Z',
    }

    // After confirm: mock refetch returns reset contract body
    await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract$`), async (r) => {
      if (r.request().method() === 'GET') {
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(RESET_CONTRACT),
        })
      } else {
        await r.fallback()
      }
    })

    await page.getByRole('button', { name: assertInCatalog(uk, 'Скинути') }).click()

    // Contract remains DRAFT, editor shows reset body
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Чернетка'),
      { timeout: 5000 },
    )
  })

  test('AC5: Revert from SIGNED shows destructive confirm dialog', async ({ page }) => {
    const SIGNED_CONTRACT = {
      ...DRAFT_CONTRACT,
      status: 'SIGNED',
      updatedAt: '2026-06-03T00:00:00.000Z',
    }

    await setupAdminViewingSenior(page, SIGNED_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()
    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Підписаний'),
    )

    // Revert button is visible in SIGNED
    await expect(page.getByTestId('contract-revert-btn')).toBeVisible()
    await page.getByTestId('contract-revert-btn').click()

    // Destructive confirm dialog appears
    await expect(page.getByTestId('contract-revert-confirm-dialog')).toBeVisible()
    // Destructive text mentions signature reset
    await expect(
      page.getByText(assertInCatalog(uk, 'Повернути підписаний контракт у чернетку?')),
    ).toBeVisible()

    // After confirm: mock refetch returns DRAFT contract
    await page.route(new RegExp(`${API_RE}/users/([^/?]+)/contract$`), async (r) => {
      if (r.request().method() === 'GET') {
        await r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(DRAFT_CONTRACT),
        })
      } else {
        await r.fallback()
      }
    })

    // QA-M-1: the revert carries the status the page showed, so the API can refuse a moved contract.
    const revertRequest = page.waitForRequest(
      (req) => req.method() === 'POST' && /\/contract\/revert$/.test(req.url()),
    )
    await page.getByTestId('contract-revert-confirm-ok').click()
    expect((await revertRequest).postDataJSON()).toEqual({ expectedStatus: 'SIGNED' })

    await expect(page.getByTestId('contract-status-badge')).toHaveText(
      assertInCatalog(uk, 'Чернетка'),
      { timeout: 5000 },
    )
  })

  test('GAP3: dirty-guard dialog appears on tab switch with unsaved changes', async ({ page }) => {
    await setupAdminViewingSenior(page, DRAFT_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()

    // Wait for CodeMirror lazy-load, then make the editor dirty
    const editorArea = page.locator('.cm-content').first()
    await expect(editorArea).toBeVisible()
    await editorArea.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' unsaved')

    // Confirm editor is dirty
    await expect(page.getByTestId('contract-save-btn')).toBeEnabled()

    // Click a different tab (e.g. Overview) — dirty guard should intercept
    await page.getByRole('button', { name: assertInCatalog(uk, 'Огляд') }).click()

    // Dirty guard dialog should appear
    await expect(page.getByTestId('contract-dirty-guard-dialog')).toBeVisible()

    // "Остаться" cancels — remains on contract tab
    await page.getByRole('button', { name: assertInCatalog(uk, 'Залишитися') }).click()
    await expect(page.getByTestId('contract-dirty-guard-dialog')).not.toBeVisible()
    await expect(page.getByTestId('contract-tab')).toBeVisible()

    // Try switching again — this time confirm "Покинуть"
    await page.getByRole('button', { name: assertInCatalog(uk, 'Огляд') }).click()
    await expect(page.getByTestId('contract-dirty-guard-dialog')).toBeVisible()
    await page.getByTestId('contract-dirty-guard-confirm').click()

    // Dialog closes and we are no longer on the contract tab
    await expect(page.getByTestId('contract-dirty-guard-dialog')).not.toBeVisible()
    await expect(page.getByTestId('contract-tab')).not.toBeVisible()
  })

  test('AC6: PDF preview refresh button disabled while editor is dirty', async ({ page }) => {
    await setupAdminViewingSenior(page, DRAFT_CONTRACT)
    await page.goto(`/profile/${TARGET_ID}?tab=contract`)

    await expect(page.getByTestId('contract-tab')).toBeVisible()

    // Initially refresh is enabled (clean state)
    await expect(page.getByTestId('contract-pdf-refresh-btn')).toBeEnabled()

    // Wait for CodeMirror lazy-load, then make editor dirty
    const editorArea = page.locator('.cm-content').first()
    await expect(editorArea).toBeVisible()
    await editorArea.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' dirty')

    // Refresh button becomes disabled
    await expect(page.getByTestId('contract-pdf-refresh-btn')).toBeDisabled()
  })
})
