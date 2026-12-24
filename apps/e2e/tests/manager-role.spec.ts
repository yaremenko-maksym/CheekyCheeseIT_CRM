/**
 * manager-role.spec.ts — manager-role plan PR 2, web side.
 *
 * Owner decision 2026-12-09: a MANAGER signs no employee contract; his onboarding is the ToS only
 * (`requiresContract: false`, no contract template, no contract row). So:
 *   - a NON-onboarded MANAGER is sent to /onboarding from `/`;
 *   - there he sees the ToS step and never the contract step (the real path over HTTP:
 *     `manager-onboarding.integration.spec.ts`);
 *   - an onboarded MANAGER (the "onboarded" fixture, the mock status) lands on his home
 *     `resolveRoleHome('MANAGER')` = /profile, and an ADMIN-only route sends him back there.
 *
 * Mock-based: the backend default deny is proved over real HTTP by the
 * `apps/api/src/**\/*.manager-deny.rbac.integration.spec.ts` specs.
 */

import { test, expect, type Page } from '@playwright/test'
import {
  USERS,
  PROJECTS,
  mockAuthAs,
  API_GLOB,
  API_RE,
  REAL_API_BASE,
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  VALID_USDT_WALLET,
  acceptTosViaAPI,
  loginViaApi,
  createSeniorProjectViaAPI,
  uniqueExplorerTxUrl,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { pickKind } from '../fixtures/pick-kind'
import { buildMinimalPdf } from '../fixtures/minimal-pdf'
import type { MockUser } from './fixtures/mock-data'
import { openRowMenu } from './fixtures/row-menu'

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

/** Every sidebar item outside his route map (`nav-sidebar.tsx` items). */
const HIDDEN_NAV = ['/', '/project', '/legend', '/users', '/admin'] as const

async function mockNotOnboarded(page: Page): Promise<void> {
  await page.unroute(`${API_GLOB}/onboarding/status`)
  await page.route(`${API_GLOB}/onboarding/status`, (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        requiresContract: false,
        requiresTos: true,
        contractReady: false,
        contractTemplate: null,
        tosVersion: null,
        tosUpdateAvailable: false,
        latestTosVersion: null,
      }),
    }),
  )
  // The ToS step loads the current ToS; unmocked it reaches the real API, gets 401 and logs him out.
  await page.route(`${API_GLOB}/tos/current`, (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'a0000000-0000-4000-8000-0000000000e1',
        version: 1,
        bodyMarkdown: '# Terms of Service',
        isActive: true,
        createdByUserId: USERS.admin.id,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    }),
  )
}

test.describe('MANAGER role (PR 2)', () => {
  // Manual QA round 4 QA-L-1: the onboarding gate wins before his home redirect, so he never passes
  // through /profile and no page asks the API anything his onboarding block would refuse (403).
  // PR 3 opens /team and /projects to him, so the route outside his map is /users here.
  for (const start of ['/', '/users']) {
    test(`not onboarded: ${start} sends him straight to /onboarding, no /profile, no team/project request`, async ({
      page,
    }) => {
      await mockAuthAs(page, MANAGER)
      await mockNotOnboarded(page)
      const visited: string[] = []
      page.on('framenavigated', (f) => {
        if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname)
      })
      // The API is mocked here and never answers 403; the real refusals are covered by the API
      // integration deny specs. This test asserts the requests that would be refused are never sent.
      const asked: string[] = []
      page.on('request', (r) => {
        const path = new URL(r.url()).pathname
        if (/^\/api\/(teams|projects)\b/.test(path)) asked.push(path)
      })
      await page.goto(start)
      await expect(page).toHaveURL(/\/onboarding/, { timeout: 10_000 })
      await expect(page.getByTestId('onboarding-title')).toBeVisible()
      expect(visited.filter((p) => p.startsWith('/profile'))).toEqual([])
      expect(asked).toEqual([])
    })
  }

  test('not onboarded: /onboarding shows the ToS step and no contract step', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await mockNotOnboarded(page)
    await page.goto('/')
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 10_000 })
    await expect(page.getByTestId('onboarding-step-tos')).toBeVisible()
    // The form itself, not only its step marker: the text he accepts, and a button that waits for the box.
    const form = page.getByTestId('accept-tos-form')
    await expect(form.getByRole('heading', { name: 'Terms of Service' })).toBeVisible()
    await expect(form.getByTestId('accept-tos-button')).toBeDisabled()
    await form.getByTestId('accept-tos-checkbox').click()
    await expect(form.getByTestId('accept-tos-button')).toBeEnabled()
    await expect(page.getByTestId('onboarding-step-contract')).toHaveCount(0)
    await expect(page.getByTestId('contract-wait-screen')).toHaveCount(0)
  })

  test('onboarded: `/` lands on /profile through resolveRoleHome', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto('/')
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })

  test('onboarded: an ADMIN-only route sends him to /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto('/users')
    await expect(page).toHaveURL(/\/profile(\?|$)/, { timeout: 10_000 })
  })

  // SPEC-M-1 + PR 3 + PR 3b part 4 + PR 7a + PR 9: the nav shows his self routes, /projects, /team,
  // the PR 3b modules (/interviews, /vacancies, /job-queue, /documents), /finance and /stats (his own
  // partner account), and hides the rest.
  test('onboarded: the nav shows his self routes, /projects, /team, the PR 3b modules, /finance and /stats, every other item is hidden', async ({
    page,
  }) => {
    // v2 shell (#1532): the desktop sidebar holds the group nav, and /profile is its footer user
    // row, not a nav item. The sidebar as a whole is his nav set.
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockAuthAs(page, MANAGER)
    await page.goto('/profile')
    const sidebar = page.getByTestId('desktop-sidebar')
    const nav = sidebar.getByRole('navigation', { name: 'Основна навігація' })
    await expect(nav.locator('a[href="/pending"]')).toBeVisible({ timeout: 10_000 })
    await expect(nav.getByRole('link')).toHaveCount(9)
    await expect(sidebar.locator('a[href="/profile"]').first()).toBeVisible()
    for (const href of HIDDEN_NAV) {
      await expect(sidebar.locator(`a[href="${href}"]`), href).toHaveCount(0)
    }
    const hrefs = await sidebar
      .locator('a')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    expect([...new Set(hrefs)].sort()).toEqual(
      [
        '/documents',
        '/finance',
        '/interviews',
        '/job-queue',
        '/pending',
        '/profile',
        '/projects',
        '/stats',
        '/team',
        '/vacancies',
      ].sort(),
    )
  })

  // Manager-role plan PR 7a (AC 5): /finance opens for him with the list the API scopes and strips
  // (`managerMoneyScope`, proved by `manager-money-read.rbac.integration.spec.ts`); he gets no
  // create button.
  // Manager-role plan PR 7b: he now creates ADMIN_INCOME and SALARY, so the create button shows
  // (what the dialog offers him: manager-cash-writes.spec.ts).
  test('onboarded: /finance opens with his scoped rows and the create button', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    const row = {
      id: 'tx-manager-scope-1',
      type: 'SENIOR_INCOME',
      status: 'VALIDATED',
      amount: '1000.000000',
      currency: 'USDT',
      senderId: null,
      senderLabel: null,
      senderName: null,
      receiverId: null,
      receiverLabel: null,
      receiverName: null,
      projectId: PROJECTS[0]!.id,
      projectName: PROJECTS[0]!.name,
      payoutRequestId: null,
      receiptUrl: null,
      notes: null,
      txDate: '2026-12-02T00:00:00.000Z',
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    }
    await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([row]) }),
    )
    await page.goto('/finance')
    await expect(page).toHaveURL(/\/finance(\?|$)/, { timeout: 10_000 })
    await expect(page.getByTestId(`tx-row-${row.id}`)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('finance-create-transaction-button')).toBeVisible()
  })

  // Manager-role plan PR 3 part 2b: a foreign profile opens for him (only a JUNIOR is held to his
  // own); what it shows is the API's per-row scope, proved by the rbac integration specs.
  test('onboarded: a foreign profile opens instead of sending him to his own', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/profile/${USERS.senior.id}`)
    await expect(page).toHaveURL(new RegExp(`/profile/${USERS.senior.id}(\\?|$)`), {
      timeout: 10_000,
    })
  })
})

// manager-role plan PR 3 (design §5): his projects are the ones whose `managerId` is his. The API
// scopes the list and refuses a foreign project (403); the real refusals are proved by the
// `*.manager-scope.rbac.integration.spec.ts` specs. Here: the web opens his screens and controls.
test.describe('MANAGER role (PR 3): his projects', () => {
  const MINE = PROJECTS[0]!
  const FOREIGN = { ...MINE, id: 'project-foreign-id', name: 'Foreign Manager Project' }

  test('/team opens for him instead of sending him to his /profile', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto('/team')
    await expect(page.locator('[data-testid^="team-card-"]').first()).toBeVisible({
      timeout: 10_000,
    })
    await expect(page).toHaveURL(/\/team(\?|$)/)
  })

  test('/projects opens for him and lists only what the API gives him', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.route(new RegExp(`${API_RE}/projects(\\?.*)?$`), (r) =>
      r.request().method() === 'GET'
        ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([MINE]) })
        : r.fallback(),
    )
    await page.goto('/projects')
    await expect(page).toHaveURL(/\/projects(\?|$)/, { timeout: 10_000 })
    await expect(page.getByTestId(`project-card-${MINE.id}`)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId(`project-card-${FOREIGN.id}`)).toHaveCount(0)
  })

  test('his project detail offers "add to the team" and opens the member dialog', async ({
    page,
  }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/projects/${MINE.id}`)
    const addMember = page
      .getByRole('button', { name: /додати до складу/i })
      .and(page.locator(':not([data-testid="credentials-add-btn"])'))
    await expect(addMember).toBeVisible({ timeout: 10_000 })
    await addMember.click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('his project detail shows the read-only finance tab (owner Q3)', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.goto(`/projects/${MINE.id}`)
    await expect(page.getByTestId('tab-finance')).toBeVisible({ timeout: 10_000 })
  })

  test('a foreign project (API 403) shows nothing of it', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await page.route(`${API_GLOB}/projects/${FOREIGN.id}`, (r) =>
      r.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          statusCode: 403,
          code: 'MANAGER_PROJECT_OUT_OF_SCOPE',
          message: 'Project is outside your scope',
        }),
      }),
    )
    await page.goto(`/projects/${FOREIGN.id}`)
    await expect(page).not.toHaveURL(/\/login/)
    // QA-LOW-2: the refusal ends in the not-found state, not an endless skeleton
    await expect(page.getByTestId('project-not-found')).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(FOREIGN.name)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /додати до складу/i })).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// Real API, no mocks (manager-role plan PR 3 part 2b, SPEC-L-2). The ADMIN builds the fixture over
// HTTP: two onboarded MANAGERs, one live project each. MANAGER A then creates a junior through the
// `/team` dialog into his project, and the API refuses him the other manager's project.
// ---------------------------------------------------------------------------

async function expectOk(res: { status(): number; text(): Promise<string> }, what: string) {
  if (res.status() !== 200 && res.status() !== 201) {
    throw new Error(`${what}: HTTP ${res.status()} — ${await res.text()}`)
  }
}

/**
 * ADMIN session in, ADMIN session out: create a MANAGER, he accepts the ToS (a MANAGER signs no contract).
 * The id goes into `createdUserIds` as soon as the row exists, so cleanup runs even if a later step throws.
 */
async function createOnboardedManager(
  page: Page,
  tag: string,
  createdUserIds: string[],
): Promise<{ id: string; email: string }> {
  const email = `e2e-mgr-${tag}@cheekycheese.dev`
  const created = await page.request.post(`${REAL_API_BASE}/api/users`, {
    data: {
      email,
      displayName: `E2E Manager ${tag}`,
      role: 'MANAGER',
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: VALID_USDT_WALLET,
      legalFullName: `E2E Manager Testovych ${tag}`,
      locale: 'uk',
      // a MANAGER create needs his share of net profit (task-manager-share-slider)
      managerSharePercent: 40,
    },
  })
  await expectOk(created, `create MANAGER ${tag}`)
  const body = (await created.json()) as { id?: string; user?: { id: string } }
  const id = body.id ?? body.user?.id
  if (!id) throw new Error(`create MANAGER ${tag}: no id in ${JSON.stringify(body)}`)
  createdUserIds.push(id)

  // A MANAGER signs no contract: accepting the ToS is his whole onboarding.
  try {
    await loginViaApi(page, email)
    await expectOk(await acceptTosViaAPI(page), 'ToS accept')
    const status = await page.request.get(`${REAL_API_BASE}/api/onboarding/status`)
    await expectOk(status, 'onboarding status')
    expect(await status.json(), `MANAGER ${tag} is onboarded`).toMatchObject({
      requiresTos: false,
      requiresContract: false,
    })
  } catch (err) {
    // The first error is the one to report; a failed re-login must not replace it.
    await loginViaApi(page, SEED_ADMIN_EMAIL).catch((relogin) => console.error(relogin))
    throw err
  }
  await loginViaApi(page, SEED_ADMIN_EMAIL)
  return { id, email }
}

/**
 * ADMIN session: a live project managed by `managerId` — of a seed senior, approved; or of the given
 * senior, left DRAFT (a draft is a tie too, owner Q1). Id recorded for cleanup.
 */
async function createManagedProject(
  page: Page,
  managerId: string,
  name: string,
  createdProjectIds: string[],
  seniorEmail?: string,
): Promise<{ id: string; label: string }> {
  const companyName = `${name} Co`
  const { projectId } = await createSeniorProjectViaAPI(page, {
    seniorEmail: seniorEmail ?? SEED_EMAILS.seniorC,
    name,
    companyName,
    skipApproval: seniorEmail !== undefined,
  })
  createdProjectIds.push(projectId)
  await expectOk(
    await page.request.patch(`${REAL_API_BASE}/api/projects/${projectId}`, { data: { managerId } }),
    `assign manager to ${name}`,
  )
  return { id: projectId, label: `${companyName} — ${name}` }
}

/**
 * MANAGER session: a senior he creates (so exclusively his — his own new team) with one interview
 * card on that senior's board. Ids recorded for cleanup. Boards exist only for SENIOR users.
 */
async function createSeniorWithInterview(
  page: Page,
  tag: string,
  createdUserIds: string[],
  createdInterviewIds: string[],
): Promise<{ seniorId: string; email: string; name: string; companyName: string }> {
  const name = `E2E Mgr Senior ${tag}`
  const email = `e2e-mgr-senior-${tag}@cheekycheese.dev`
  const res = await page.request.post(`${REAL_API_BASE}/api/users`, {
    data: {
      email,
      displayName: name,
      role: 'SENIOR',
      technicalRoles: ['BACKEND_ENGINEER'],
      legalFullName: `E2E Senior Testovych ${tag}`,
    },
  })
  await expectOk(res, `create senior ${tag}`)
  const body = (await res.json()) as { id?: string; user?: { id: string } }
  const seniorId = body.id ?? body.user?.id
  if (!seniorId) throw new Error(`create senior ${tag}: no id in ${JSON.stringify(body)}`)
  createdUserIds.push(seniorId)

  const companyName = `E2E Interview Co ${tag}`
  const created = await page.request.post(`${REAL_API_BASE}/api/interviews`, {
    data: { seniorId, companyName },
  })
  await expectOk(created, `create interview ${tag}`)
  createdInterviewIds.push(((await created.json()) as { id: string }).id)
  return { seniorId, email, name, companyName }
}

// Owner 2026-12-20: a MANAGER creates and pays the salary of any active JUNIOR or HR, also a junior
// with no project, whom his own people list does not hold.
test.describe('MANAGER role: salary of a junior with no project (real API)', () => {
  test('he creates the salary and pays it himself', async ({ page }) => {
    test.setTimeout(90_000)
    const uk = await loadMessages('uk')
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const juniorName = `E2E Free Junior ${suffix}`
    const createdUserIds: string[] = []
    let salaryId = ''
    let bodyFailed = false

    try {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const mgr = await createOnboardedManager(page, `pay-${suffix}`, createdUserIds)
      const juniorRes = await page.request.post(`${REAL_API_BASE}/api/users`, {
        data: {
          email: `e2e-free-junior-${suffix}@cheekycheese.dev`,
          displayName: juniorName,
          role: 'JUNIOR',
          legalFullName: `E2E Junior Testovych ${suffix}`,
          paymentMethod: 'USDT_ERC20',
          walletUsdtErc20: VALID_USDT_WALLET,
          monthlySalary: 700,
        },
      })
      await expectOk(juniorRes, 'create junior')
      const juniorBody = (await juniorRes.json()) as { id?: string; user?: { id: string } }
      const juniorId = juniorBody.id ?? juniorBody.user?.id ?? ''
      if (!juniorId) throw new Error(`create junior: no id in ${JSON.stringify(juniorBody)}`)
      createdUserIds.push(juniorId)

      await loginViaApi(page, mgr.email)

      await test.step('the junior is outside his people list', async () => {
        const res = await page.request.get(`${REAL_API_BASE}/api/users`)
        expect(res.status()).toBe(200)
        const ids = ((await res.json()) as Array<{ id: string }>).map((u) => u.id)
        expect(ids).not.toContain(juniorId)
      })

      await test.step('UI: he creates the salary', async () => {
        await page.goto('/finance')
        await page.getByTestId('finance-create-transaction-button').click()
        const dialog = page.getByTestId('create-transaction-dialog')
        await pickKind(dialog, 'salary')
        await dialog.getByTestId('create-transaction-receiver-trigger').click()
        await page.getByRole('option', { name: juniorName }).click()
        await dialog.getByTestId('amount-currency-amount-input').fill('700')
        const created = page.waitForResponse(
          (r) =>
            r.request().method() === 'POST' &&
            new URL(r.url()).pathname === '/api/transactions/salary',
        )
        await dialog.getByTestId('create-transaction-submit').click()
        const res = await created
        expect(res.status()).toBe(201)
        salaryId = ((await res.json()) as { id: string }).id
        await expect(dialog).toBeHidden()
      })

      await test.step('UI: he pays it from his own pocket', async () => {
        await openRowMenu(page, salaryId)
        await page.getByTestId(`tx-row-pay-salary-${salaryId}`).click()
        const dialog = page.getByTestId('pay-salary-dialog')
        await expect(dialog.getByTestId(`pay-salary-account-admin-${mgr.id}`)).toContainText(
          assertInCatalog(uk, 'З вашого особистого рахунку'),
        )
        await dialog.getByTestId('receipt-input-url-field').fill(uniqueExplorerTxUrl())
        await dialog.getByTestId('pay-salary-submit').click()
        await expect(dialog).toBeHidden()
        await openRowMenu(page, salaryId)
        await expect(page.getByTestId(`tx-row-pay-salary-${salaryId}`)).toHaveCount(0)
      })

      await test.step('API: the row is PAID by him to that junior', async () => {
        await loginViaApi(page, SEED_ADMIN_EMAIL)
        const res = await page.request.get(`${REAL_API_BASE}/api/transactions/${salaryId}`)
        expect(res.status()).toBe(200)
        expect(await res.json()).toMatchObject({
          type: 'SALARY',
          status: 'PAID',
          senderId: mgr.id,
          receiverId: juniorId,
          projectId: null,
        })
      })
    } catch (err) {
      bodyFailed = true
      throw err
    } finally {
      const failed: string[] = []
      try {
        await loginViaApi(page, SEED_ADMIN_EMAIL)
        if (salaryId) {
          const res = await page.request.delete(`${REAL_API_BASE}/api/transactions/${salaryId}`, {
            data: { reason: 'e2e cleanup' },
          })
          if (!res.ok()) failed.push(`salary ${salaryId}: ${res.status()}`)
        }
        for (const id of createdUserIds) {
          const res = await page.request.delete(`${REAL_API_BASE}/api/users/${id}`)
          if (!res.ok()) failed.push(`user ${id}: ${res.status()}`)
        }
      } catch (err) {
        failed.push(`aborted: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (failed.length > 0) {
        const message = `cleanup failed: ${failed.join(', ')}`
        // A throw here would replace the body's own failing assertion; report instead.
        if (!bodyFailed) throw new Error(message)
        test.info().annotations.push({ type: 'cleanup-failed', description: message })
        console.error(message)
      }
    }
  })
})

test.describe('MANAGER role (PR 3): real API', () => {
  test('he creates a junior into his project, opens his interview and contract; the other manager rows stay closed', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    const uk = await loadMessages('uk')
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
    const juniorEmail = `e2e-mgr-junior-${suffix}@cheekycheese.dev`
    // Filled as each row is created; `finally` archives exactly what exists, even after a setup failure.
    const createdUserIds: string[] = []
    const createdProjectIds: string[] = []
    const createdInterviewIds: string[] = []
    const createdDocumentIds: string[] = []
    let juniorId = ''
    let bodyFailed = false

    try {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const mgrA = await createOnboardedManager(page, `a-${suffix}`, createdUserIds)
      const mgrB = await createOnboardedManager(page, `b-${suffix}`, createdUserIds)
      const projA = await createManagedProject(
        page,
        mgrA.id,
        `Mgr A Project ${suffix}`,
        createdProjectIds,
      )
      const projB = await createManagedProject(
        page,
        mgrB.id,
        `Mgr B Project ${suffix}`,
        createdProjectIds,
      )

      // PR 3b part 4: the other manager's senior and interview, made by him, exist before A looks.
      await loginViaApi(page, mgrB.email)
      const boardB = await createSeniorWithInterview(
        page,
        `b-${suffix}`,
        createdUserIds,
        createdInterviewIds,
      )

      await loginViaApi(page, mgrA.email)

      await test.step('UI: /team → create a junior into his project; the foreign project is not offered', async () => {
        await page.goto('/team')
        await page.getByTestId('team-create-user-button').click()
        const dialog = page.getByTestId('user-dialog')
        await expect(dialog).toBeVisible()
        await dialog.getByTestId('user-dialog-email').fill(juniorEmail)
        await dialog.getByTestId('user-dialog-name').fill(`E2E Junior ${suffix}`)
        await dialog.getByTestId('user-dialog-role-trigger').click()
        await page.getByRole('option', { name: assertInCatalog(uk, 'Джуніор') }).click()
        await dialog
          .getByTestId('user-dialog-legal-full-name')
          .fill(`E2E Junior Testovych ${suffix}`)
        await dialog.getByTestId('user-dialog-junior-project-trigger').click()
        // His own project renders first, so the zero below is read from a rendered list.
        const ownOption = page.getByRole('option', { name: projA.label })
        await expect(ownOption).toBeVisible()
        await expect(page.getByRole('option', { name: projB.label })).toHaveCount(0)
        await ownOption.click()
        // A JUNIOR needs a monthly salary (owner decision).
        await dialog.getByTestId('amount-currency-amount-input').fill('1000')

        const created = page.waitForResponse(
          (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/users',
        )
        await dialog.getByTestId('user-dialog-submit').click()
        const createdRes = await created
        expect(createdRes.status()).toBe(201)
        const juniorBody = (await createdRes.json()) as { id?: string; user?: { id: string } }
        juniorId = juniorBody.id ?? juniorBody.user?.id ?? ''
        if (!juniorId) throw new Error(`create junior: no id in ${JSON.stringify(juniorBody)}`)
        createdUserIds.push(juniorId)
        await expect(dialog).toBeHidden()
      })

      await test.step('API: the junior is an active member of his project', async () => {
        const res = await page.request.get(`${REAL_API_BASE}/api/projects/${projA.id}`)
        expect(res.status()).toBe(200)
        const project = (await res.json()) as { members: Array<{ email: string }> }
        expect(project.members.map((m) => m.email)).toContain(juniorEmail)
      })

      await test.step('the other manager project: absent from his list, refused by the API', async () => {
        await page.goto('/projects')
        await expect(page.getByTestId(`project-card-${projA.id}`)).toBeVisible({ timeout: 10_000 })
        await expect(page.getByTestId(`project-card-${projB.id}`)).toHaveCount(0)

        const foreign = await page.request.get(`${REAL_API_BASE}/api/projects/${projB.id}`)
        expect(foreign.status()).toBe(403)

        await page.goto(`/projects/${projB.id}`)
        await expect(page.getByTestId('project-not-found')).toBeVisible({ timeout: 10_000 })
      })

      // PR 3b part 4. A board belongs to a SENIOR, so "his" interview sits on the board of a senior he
      // created (exclusively his); "his junior's" contract is the junior created above.
      const boardA = await createSeniorWithInterview(
        page,
        `a-${suffix}`,
        createdUserIds,
        createdInterviewIds,
      )

      await test.step('UI: /interviews → he opens the interview on his senior board; the other manager senior is not offered', async () => {
        await page.goto(`/interviews?seniorId=${boardA.seniorId}`)
        await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
        const card = page.getByRole('button').filter({ hasText: boardA.companyName }).first()
        await expect(card).toBeVisible({ timeout: 10_000 })
        // his exclusive board's card is draggable (the control for the shared board below)
        await expect(card).toHaveAttribute('aria-roledescription', 'sortable')
        // his exclusive board offers the create button (the control for the shared board below)
        await expect(
          page.getByRole('button', { name: assertInCatalog(uk, 'Нова співбесіда') }),
        ).toBeVisible()
        await card.click()
        const sheet = page.getByTestId('interview-detail-sheet')
        await expect(sheet).toBeVisible({ timeout: 8_000 })
        // His exclusive senior's card is editable: the read view offers «Редагувати» (a shared board's
        // does not). The redesign moved Save into the edit form behind that button.
        await expect(
          sheet.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }),
        ).toBeVisible()
        await page.keyboard.press('Escape')

        const seniors = (await (
          await page.request.get(`${REAL_API_BASE}/api/interviews/seniors`)
        ).json()) as Array<{ id: string }>
        const ids = seniors.map((s) => s.id)
        // His own senior is listed, so the absence below is read from a filled list.
        expect(ids).toContain(boardA.seniorId)
        expect(ids).not.toContain(boardB.seniorId)
      })

      await test.step('the other manager board: refused by the API, empty through a direct URL', async () => {
        const foreign = await page.request.get(
          `${REAL_API_BASE}/api/interviews?seniorId=${boardB.seniorId}`,
        )
        expect(foreign.status()).toBe(403)

        // S2: the board's own read must have answered (403) before its absence is read as a result.
        const boardRead = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === '/api/interviews' &&
            new URL(r.url()).searchParams.get('seniorId') === boardB.seniorId,
        )
        await page.goto(`/interviews?seniorId=${boardB.seniorId}`)
        expect((await boardRead).status()).toBe(403)
        await expect(page.getByTestId('interviews-page')).toBeVisible({ timeout: 10_000 })
        await expect(page.getByText(boardB.companyName)).toHaveCount(0)
      })

      await test.step('S6: a senior shared with the other manager: his board is read-only', async () => {
        const shared = await createSeniorWithInterview(
          page,
          `shared-${suffix}`,
          createdUserIds,
          createdInterviewIds,
        )
        // One live tie to each manager: the senior of a project of A and of a project of B.
        await loginViaApi(page, SEED_ADMIN_EMAIL)
        await createManagedProject(
          page,
          mgrA.id,
          `Mgr A Shared ${suffix}`,
          createdProjectIds,
          shared.email,
        )
        await createManagedProject(
          page,
          mgrB.id,
          `Mgr B Shared ${suffix}`,
          createdProjectIds,
          shared.email,
        )
        await loginViaApi(page, mgrA.email)

        const boards = (await (
          await page.request.get(`${REAL_API_BASE}/api/interviews/seniors`)
        ).json()) as Array<{ id: string; canWrite: boolean }>
        expect(boards.find((b) => b.id === shared.seniorId)?.canWrite).toBe(false)
        expect(boards.find((b) => b.id === boardA.seniorId)?.canWrite).toBe(true)

        // `canWrite` comes from the board-senior list, not the board itself: wait for that list. It is
        // not persisted (`__root.tsx` allow-list), so the full page load below always requests it.
        const seniorsRead = page.waitForResponse(
          (r) => new URL(r.url()).pathname === '/api/interviews/seniors' && r.status() === 200,
        )
        await page.goto(`/interviews?seniorId=${shared.seniorId}`)
        await seniorsRead
        // The selector holds this senior, so `canWrite` is already read when the absences below are.
        await expect(
          page
            .getByTestId('interviews-page')
            .getByRole('combobox', { name: assertInCatalog(uk, 'Сеньйор') }),
        ).toHaveValue(shared.seniorId)
        const card = page.getByRole('button').filter({ hasText: shared.companyName }).first()
        await expect(card).toBeVisible({ timeout: 10_000 })
        await expect(card).not.toHaveAttribute('aria-roledescription', 'sortable')
        await expect(
          page.getByRole('button', { name: assertInCatalog(uk, 'Нова співбесіда') }),
        ).toHaveCount(0)
        await card.click()
        const sheet = page.getByTestId('interview-detail-sheet')
        await expect(sheet).toBeVisible({ timeout: 8_000 })
        // The visible read view proves the sheet rendered, so the absence below is read from it.
        await expect(sheet.getByRole('heading', { name: shared.companyName })).toBeVisible()
        await expect(
          sheet.getByRole('button', { name: assertInCatalog(uk, 'Редагувати') }),
        ).toHaveCount(0)
        await page.keyboard.press('Escape')
      })

      await test.step('UI: /profile → he opens the contract of his junior', async () => {
        await expectOk(
          await page.request.get(`${REAL_API_BASE}/api/users/${juniorId}/contract`),
          'junior contract',
        )
        await page.goto(`/profile/${juniorId}?tab=contract`)
        await expect(page.getByTestId('contract-status-badge')).toBeVisible({ timeout: 10_000 })
      })

      // Owner 2026-12-05 (a): the profile Documents tab of his person opens, read only.
      await test.step('UI: /profile → the Documents tab of his junior lists from the API, with no upload', async () => {
        const listed = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === '/api/documents' &&
            new URL(r.url()).searchParams.get('ownerId') === juniorId,
        )
        await page.goto(`/profile/${juniorId}?tab=documents`)
        expect((await listed).status()).toBe(200)
        const tab = page.getByTestId('profile-documents-tab')
        await expect(tab).toBeVisible({ timeout: 10_000 })
        await expect(tab.getByRole('button', { name: /додати документ/i })).toHaveCount(0)
      })

      // Owner 2026-12-05 (b): the upload picker is his own people, and the gate agrees with it.
      await test.step('API: the upload picker offers his junior, whose upload is accepted, not the other manager person, whose upload is refused', async () => {
        const res = await page.request.get(`${REAL_API_BASE}/api/users?writable=true`)
        await expectOk(res, 'writable users')
        const offered = ((await res.json()) as Array<{ id: string }>).map((u) => u.id)
        expect(offered).toContain(juniorId)
        expect(offered).not.toContain(boardB.seniorId)

        // #1595 S-2: the upload for his own junior is accepted and lands in that junior's list.
        const accepted = await page.request.post(`${REAL_API_BASE}/api/documents`, {
          multipart: {
            category: 'RESUME',
            ownerId: juniorId,
            file: { name: 'cv.pdf', mimeType: 'application/pdf', buffer: buildMinimalPdf() },
          },
        })
        await expectOk(accepted, 'upload for his junior')
        const docId = ((await accepted.json()) as { id: string }).id
        createdDocumentIds.push(docId)
        const list = await page.request.get(`${REAL_API_BASE}/api/documents?ownerId=${juniorId}`)
        await expectOk(list, 'junior documents')
        expect(((await list.json()) as Array<{ id: string }>).map((d) => d.id)).toContain(docId)

        const refused = await page.request.post(`${REAL_API_BASE}/api/documents`, {
          multipart: {
            category: 'RESUME',
            ownerId: boardB.seniorId,
            file: {
              name: 'cv.pdf',
              mimeType: 'application/pdf',
              buffer: Buffer.from('%PDF-1.4 manager e2e'),
            },
          },
        })
        expect(refused.status()).toBe(403)
        expect(((await refused.json()) as { code?: string }).code).toBe(
          'MANAGER_USER_NOT_EXCLUSIVE',
        )
      })

      await test.step('the other manager person: contract refused by the API, no profile through a direct URL', async () => {
        const foreign = await page.request.get(
          `${REAL_API_BASE}/api/users/${boardB.seniorId}/contract`,
        )
        expect(foreign.status()).toBe(403)

        await page.goto(`/profile/${boardB.seniorId}?tab=contract`)
        await expect(
          page.getByRole('heading', { name: assertInCatalog(uk, 'Немає доступу до профілю') }),
        ).toBeVisible({ timeout: 10_000 })
        await expect(page.getByTestId('contract-status-badge')).toHaveCount(0)
      })

      await test.step('API: a role outside his §5 row is refused before anything is written', async () => {
        const res = await page.request.post(`${REAL_API_BASE}/api/users`, {
          data: {
            email: `e2e-mgr-admin-${suffix}@cheekycheese.dev`,
            displayName: 'E2E Refused Admin',
            role: 'ADMIN',
            legalFullName: 'E2E Refused Admin Testovych',
          },
        })
        expect(res.status()).toBe(403)
        expect(((await res.json()) as { code?: string }).code).toBe('MANAGER_CREATE_ROLE_FORBIDDEN')
      })
    } catch (err) {
      bodyFailed = true
      throw err
    } finally {
      // Archive what this run created, so the seed senior's project set and the user list match what other specs expect.
      // Projects first, then users.
      // CR-M-1: a refused archive would leave rows that break other specs, so collect and fail loudly.
      const failed: string[] = []
      try {
        await loginViaApi(page, SEED_ADMIN_EMAIL)
        // a document goes to the trash first; the hard delete then removes the row and its file
        for (const id of createdDocumentIds) {
          const soft = await page.request.delete(`${REAL_API_BASE}/api/documents/${id}`)
          const hard = await page.request.delete(`${REAL_API_BASE}/api/documents/${id}/hard`)
          if (!soft.ok() || !hard.ok())
            failed.push(`document ${id}: ${soft.status()}/${hard.status()}`)
        }
        for (const id of createdInterviewIds) {
          const res = await page.request.delete(`${REAL_API_BASE}/api/interviews/${id}`)
          if (!res.ok()) failed.push(`interview ${id}: ${res.status()}`)
        }
        for (const id of createdProjectIds) {
          const res = await page.request.delete(`${REAL_API_BASE}/api/projects/${id}`)
          if (!res.ok()) failed.push(`project ${id}: ${res.status()}`)
        }
        for (const id of createdUserIds) {
          const res = await page.request.delete(`${REAL_API_BASE}/api/users/${id}`)
          if (!res.ok()) failed.push(`user ${id}: ${res.status()}`)
        }
      } catch (err) {
        failed.push(`aborted: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (failed.length > 0) {
        const message = `cleanup failed: ${failed.join(', ')}`
        // S4-1 (#1571): a throw here would replace the body's own failing assertion; report instead.
        if (!bodyFailed) throw new Error(message)
        test.info().annotations.push({ type: 'cleanup-failed', description: message })
        console.error(message)
      }
    }
  })
})
