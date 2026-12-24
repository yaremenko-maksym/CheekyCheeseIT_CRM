/**
 * project-status-filter-ui.spec.ts — task-project-status-filter-ui.
 *
 * Real-API/real-UI coverage (not mocked) for AC1-AC5. The task explicitly
 * flags AC2/AC3 as needing the live stack — access and confirmation go
 * through real guards, and a mock does not execute them (this exact class
 * of gap has been walked past 3× on earlier tasks per the dispatch brief).
 *
 * AC1. Three filter values work; default is Active, matching today's list.
 * AC2. A draft is visible to ADMIN and invited approvers, invisible to
 *      everyone else — the interface never shows what the server didn't
 *      send, and never substitutes "empty" for "no access".
 * AC3. Confirm/reject work from the "approval record" for SENIOR and DROP;
 *      reject without a reason never sends. Tested for both roles: SENIOR
 *      via the /projects card, DROP via the dashboard widget (DROP has no
 *      route access to /projects at all).
 * AC4. The badge + rejection reason render; long names don't overflow at
 *      320px.
 * AC5. Responsive on all device classes, no horizontal overflow, mobile
 *      touch targets >=44px.
 *
 * Companion to project-draft-status.spec.ts, which proves the SERVER-side
 * confirmation gate (PR #630) — this file proves the UI built on top of it.
 */

import { test, expect, REAL_API_BASE, SEED_ADMIN_EMAIL, SEED_EMAILS } from './fixtures'
import {
  loginViaApi,
  createDropViaAPI,
  cleanupDropViaAPI,
  onboardDropViaAPI,
  createDropProjectViaAPI,
  createSeniorProjectViaAPI,
  rejectProjectViaAPI,
  approveProjectViaAPI,
  findUserByEmailViaApi,
} from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import { settled } from '../fixtures/settled'

const REAL_API = `${REAL_API_BASE}/api`

function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

async function deleteProjectViaAPI(page: import('@playwright/test').Page, projectId: string) {
  await page.request.delete(`${REAL_API}/projects/${projectId}`).catch(() => undefined)
}

/**
 * CR-M-5 (PR #646 fix-round 5, MED). AABB rect-intersection — same three
 * call sites this file already had (QA-H-1's overlap test, CR-H-2's label
 * test, COPY-H-5's badge test), each with its OWN byte-identical copy
 * (fix-round 4 added the third). Module-scope, one definition, three
 * callers — behavior unchanged, only the duplication removed.
 */
function intersects(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

test.describe('Project status filter — AC1 (tabs) + AC2 (visibility)', () => {
  test('ADMIN: 4 tabs, default Active matches today, Pending/Rejected show only their own projects', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)

    const { projectId: draftId } = await createSeniorProjectViaAPI(page, {
      name: `AC1 Draft ${suffix}`,
      companyName: `AC1 Draft Co ${suffix}`,
      skipApproval: true,
    })
    const { projectId: activeId } = await createSeniorProjectViaAPI(page, {
      name: `AC1 Active ${suffix}`,
      companyName: `AC1 Active Co ${suffix}`,
    })

    try {
      await page.goto('/projects')

      // AC1: default tab is Active — the draft must NOT appear here (this
      // is the "список совпадает с сегодняшним" half of AC1).
      await expect(page.getByText(`AC1 Active Co ${suffix}`)).toBeVisible()
      await expect(page.getByText(`AC1 Draft Co ${suffix}`)).not.toBeVisible()

      // All 4 tabs present for ADMIN.
      const tabs = page.getByTestId('projects-status-tabs')
      await expect(tabs.getByRole('button', { name: 'Активні' })).toBeVisible()
      await expect(tabs.getByRole('button', { name: 'Очікують рішення' })).toBeVisible()
      await expect(tabs.getByRole('button', { name: 'Відхилені' })).toBeVisible()
      await expect(tabs.getByRole('button', { name: 'Архів' })).toBeVisible()

      // AC2: the draft is invisible on Active, visible on Pending — ADMIN
      // is an "invited approver" population, so this also proves AC2's
      // "viewed by ADMIN" half.
      await tabs.getByRole('button', { name: 'Очікують рішення' }).click()
      await expect(page.getByText(`AC1 Draft Co ${suffix}`)).toBeVisible()
      await expect(page.getByText(`AC1 Active Co ${suffix}`)).not.toBeVisible()
      await expect(page.getByTestId(`project-row-${draftId}-status-pending`)).toBeVisible()

      // Deep-link: reload straight onto the Pending tab via the URL the
      // page itself would produce.
      await page.goto('/projects?status=PENDING')
      await expect(page.getByText(`AC1 Draft Co ${suffix}`)).toBeVisible()
    } finally {
      await deleteProjectViaAPI(page, activeId)
      await deleteProjectViaAPI(page, draftId)
    }
  })

  test('SENIOR: only 2 tabs (no Отклонённые/Архив), sees only their OWN draft', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId: ownDraftId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AC1 Senior Own ${suffix}`,
      companyName: `AC1 Senior Own Co ${suffix}`,
      skipApproval: true,
    })
    const { projectId: otherDraftId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorB,
      name: `AC1 Senior Other ${suffix}`,
      companyName: `AC1 Senior Other Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects')

      const tabsMobile = page.getByTestId('projects-status-tabs')
      await expect(tabsMobile.getByRole('button', { name: 'Активні' })).toBeVisible()
      await expect(tabsMobile.getByRole('button', { name: 'Очікують рішення' })).toBeVisible()
      await expect(tabsMobile.getByRole('button', { name: 'Відхилені' })).not.toBeVisible()
      await expect(page.getByTestId('toggle-archived-projects')).not.toBeVisible()

      await tabsMobile.getByRole('button', { name: 'Очікують рішення' }).click()
      await expect(page.getByText(`AC1 Senior Own Co ${suffix}`)).toBeVisible()
      // AC2: not-my-draft is invisible even on the Pending tab.
      await expect(page.getByText(`AC1 Senior Other Co ${suffix}`)).not.toBeVisible()
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, ownDraftId)
      await deleteProjectViaAPI(page, otherDraftId)
    }
  })

  test('QA-L-3 (PR #646 fix-round 4): SENIOR deep-linking to a tab they cannot see (?status=REJECTED) falls back to Active in the URL too, not just the rendered content', async ({
    page,
  }) => {
    // No project fixture needed — this proves the URL/content fallback
    // itself (index.tsx's allowedTabs gate), independent of what the list
    // actually contains for this viewer.
    await loginViaApi(page, SEED_EMAILS.seniorA)
    await page.goto('/projects?status=REJECTED')

    // Before this fix: content already fell back to Active (the allowedTabs
    // gate already existed), but the URL stayed exactly `?status=REJECTED`
    // — a bookmarked/copy-pasted link a SENIOR could never resolve silently
    // kept showing Active with no visible sign why.
    await expect(page).toHaveURL(/\/projects$/)
    const tabs = page.getByTestId('projects-status-tabs')
    await expect(tabs.getByRole('button', { name: 'Активні' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  test("AC2: HR (not an invited approver) never sees the status tabs, and the draft never leaks into HR's active list", async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId: draftId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AC2 HR Draft ${suffix}`,
      companyName: `AC2 HR Draft Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, SEED_EMAILS.hrA)
      await page.goto('/projects')

      await expect(page.getByTestId('projects-status-tabs')).not.toBeVisible()
      await expect(page.getByText(`AC2 HR Draft Co ${suffix}`)).not.toBeVisible()

      // AC2: not "нет доступа" replaced by "пусто" — this is a genuine
      // 404 at the API layer (assertAccess), not a UI-level filter. Proven
      // directly against the real guard, the same one the list relies on.
      const res = await page.request.get(`${REAL_API}/projects/${draftId}`)
      expect(res.status()).toBe(404)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, draftId)
    }
  })
})

test.describe('Project status filter — AC3 (confirm/reject) + AC4 (badge/reason)', () => {
  test('SENIOR confirms their own draft from the /projects card — project becomes ACTIVE', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AC3 Senior Confirm ${suffix}`,
      companyName: `AC3 Senior Confirm Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects?status=PENDING')

      const row = page.getByTestId(`project-row-${projectId}`)
      await expect(row).toBeVisible()
      await row.getByTestId(`project-approval-approve-${projectId}`).click()

      // The row leaves the Pending list once the mutation settles + the
      // shared query invalidates.
      await expect(row).not.toBeVisible({ timeout: 10_000 })

      const res = await page.request.get(`${REAL_API}/projects/${projectId}`)
      expect(res.status()).toBe(200)
      expect((await res.json()).status).toBe('ACTIVE')
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })

  test('SENIOR rejects their own draft — an empty reason is not sent, project becomes REJECTED with that reason', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AC3 Senior Reject ${suffix}`,
      companyName: `AC3 Senior Reject Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects?status=PENDING')

      const row = page.getByTestId(`project-row-${projectId}`)
      await row.getByTestId(`project-approval-reject-${projectId}`).click()

      const submit = page.getByTestId('project-approval-reject-submit')
      const uk = await loadMessages('uk')
      // AC4: reason required BEFORE send, not a 400 after: the form says so and takes the focus.
      await submit.click()
      await expect(page.getByText(assertInCatalog(uk, 'Вкажіть причину відмови.'))).toBeVisible()
      await expect(page.getByTestId('project-approval-reject-reason')).toBeFocused()

      await page.getByTestId('project-approval-reject-reason').fill('нет бюджета на Q3')
      await submit.click()

      await expect(page.getByText('Відхилити проєкт')).not.toBeVisible()
      await expect(row).not.toBeVisible({ timeout: 10_000 })

      // SR-M-5 (PR #646 fix-round 2): rejectionReason is ADMIN-only now —
      // the SENIOR who just wrote it does NOT see it echoed back, even on
      // their own project (design spec §1/§2/§6: only ADMIN sees the
      // reason text). Re-login as ADMIN, the one audience the field is for,
      // before verifying the reason landed.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const res = await page.request.get(`${REAL_API}/projects/${projectId}`)
      const body = (await res.json()) as { status: string; rejectionReason: string | null }
      expect(body.status).toBe('REJECTED')
      expect(body.rejectionReason).toBe('нет бюджета на Q3')
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })

  test('ADMIN sees the rejection reason on the Отклонённые tab (AC4)', async ({ page }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      name: `AC4 Rejected ${suffix}`,
      companyName: `AC4 Rejected Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await rejectProjectViaAPI(page, projectId, SEED_EMAILS.seniorA, 'нет бюджета на Q3')
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      await page.goto('/projects?status=REJECTED')
      const row = page.getByTestId(`project-row-${projectId}`)
      await expect(row).toBeVisible()
      // COPY-M-1 (PR #670 fix-round 2): "Отклонено" → "Отклонён" (masculine,
      // agrees with "проект"; matches the project detail page badge).
      await expect(row.getByTestId(`project-row-${projectId}-status-rejected`)).toContainText(
        'Відхилений',
      )
      await expect(row.getByText('«нет бюджета на Q3»')).toBeVisible()
    } finally {
      await deleteProjectViaAPI(page, projectId)
    }
  })

  /**
   * QA-H-3 (PR #646 fix-round 4, HIGH — manual-qa repro). The `/projects` list
   * used to be restored from IndexedDB without `rejectionReason`
   * (`stripSensitiveFields`, persister.ts) and still counted as fresh, so a
   * reload within `staleTime` hid the reason from ADMIN. `projects` is no
   * longer on the persist allow-list (__root.tsx): a reload requests the list
   * again and the reason comes back with it.
   */
  test('QA-H-3: ADMIN reloading /projects?status=REJECTED still sees the rejection reason', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      name: `QA-H-3 ${suffix}`,
      companyName: `QA-H-3 Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await rejectProjectViaAPI(page, projectId, SEED_EMAILS.seniorA, 'нет бюджета на Q3')
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      await page.goto('/projects?status=REJECTED')
      const row = page.getByTestId(`project-row-${projectId}`)
      await expect(row).toBeVisible()
      await expect(row.getByText('«нет бюджета на Q3»')).toBeVisible()

      // Longer than the persister's write throttle (1000ms, persister.ts): if
      // the list is ever persisted again, its snapshot is in IndexedDB before
      // the reload, as in the original repro.
      await page.waitForTimeout(1500)

      await page.reload()

      const reloadedRow = page.getByTestId(`project-row-${projectId}`)
      await expect(reloadedRow).toBeVisible()
      await expect(reloadedRow.getByText('«нет бюджета на Q3»')).toBeVisible({ timeout: 10_000 })
    } finally {
      await deleteProjectViaAPI(page, projectId)
    }
  })

  test('DROP confirms a drop-project from the dashboard widget — DROP has no /projects route access at all', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `ac3-drop-confirm-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `AC3 Drop Confirm ${suffix}`,
    })

    try {
      await onboardDropViaAPI(page, { dropId, dropEmail })
      // onboardDropViaAPI leaves the session logged in as the drop.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        companyName: `AC3 Drop Confirm Co ${suffix}`,
        skipApproval: true,
      })

      // createDropProjectViaAPI always invites BOTH the senior and the drop
      // (the project carries both seniorId and dropId) — it only reaches
      // ACTIVE once BOTH approve (business spec §4.1 partial agreement;
      // same fact the PendingProjectApprovalsPanel local-dismiss fix is
      // built on). Pre-approve as the senior via the API so the drop's OWN
      // confirm below — through the widget, the ONLY surface DROP can reach
      // — is the FINAL approval that actually flips status, proving the
      // full lifecycle rather than just the senior's half.
      await approveProjectViaAPI(page, projectId, SEED_EMAILS.seniorA)

      // AC3's whole reason for existing: DROP cannot open /projects at all.
      await loginViaApi(page, dropEmail)
      await page.goto('/projects')
      await expect(page).toHaveURL(/\/$/)

      await page.goto('/')
      const panel = page.getByTestId('pending-project-approvals-panel')
      await expect(panel).toBeVisible()
      const item = page.getByTestId(`pending-project-approval-${projectId}`)
      await expect(item).toBeVisible()
      await expect(item.getByText(`AC3 Drop Confirm Co ${suffix}`)).toBeVisible()

      await item.getByTestId(`project-approval-approve-${projectId}`).click()
      await expect(item).not.toBeVisible({ timeout: 10_000 })

      const res = await page.request.get(`${REAL_API}/projects/${projectId}`)
      expect((await res.json()).status).toBe('ACTIVE')

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  /** SENIOR reaches both surfaces of one project: the row of the list and the dashboard widget. */
  test('COPY-M-14: both answers keep their words in the dashboard widget and in the row', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `COPY-M-14 ${suffix}`,
      companyName: `COPY-M-14 Co ${suffix}`,
      skipApproval: true,
    })

    try {
      await loginViaApi(page, SEED_EMAILS.seniorA)
      for (const [path, testId] of [
        ['/', `pending-project-approval-${projectId}`],
        ['/projects?status=PENDING', `project-row-${projectId}`],
      ] as const) {
        await page.goto(path)
        const item = page.getByTestId(testId)
        for (const width of [375, 1024, 1280]) {
          await page.setViewportSize({ width, height: 900 })
          await expect(item.getByText('Підтвердити', { exact: true })).toBeVisible()
          await expect(item.getByText('Відхилити', { exact: true })).toBeVisible()
        }
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })
})

test.describe('Project status filter — AC5 (responsive)', () => {
  const WIDTHS = [320, 375, 768, 1024, 1280, 1440, 1920]

  test('no horizontal overflow on any tested width, ADMIN Pending view with a long company name', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AC5 Overflow ${uniqueSuffix()}`,
      companyName: 'A Very Long International Client Company Name That Could Overflow LLC',
      skipApproval: true,
    })

    try {
      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${projectId}`)).toBeVisible()

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await settled(page)
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        )
        expect(overflow, `horizontal overflow at ${width}px`).toBe(false)
      }
    } finally {
      await deleteProjectViaAPI(page, projectId)
    }
  })

  /**
   * The fullest row there is: a drop-project seen by the invited senior, with both names in the
   * caption and both buttons. `scrollWidth` cannot see two cells painted over each other, so the
   * boxes of the pieces themselves are compared.
   */
  test('no piece of a pending row covers another, is cut, or leaves the row, at any width', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `ac5-overlap-${suffix}@cheekycheese.dev`
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `AC5 Overlap Drop ${suffix}`,
    })
    let projectId: string | undefined

    try {
      await onboardDropViaAPI(page, { dropId, dropEmail })
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const project = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        companyName: `Cross-border International Settlement Company ${suffix}`,
        skipApproval: true,
      })
      projectId = project.projectId

      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects?status=PENDING')
      const row = page.getByTestId(`project-row-${projectId}`)
      const pieces = {
        company: row.getByRole('link', { name: /^Cross-border/ }),
        rate: row.getByTestId(`project-row-${projectId}-rate`),
        status: row.getByTestId(`project-row-${projectId}-status-pending`),
        caption: row.getByTestId(`project-row-${projectId}-status-caption`),
        approve: row.getByTestId(`project-approval-approve-${projectId}`),
        reject: row.getByTestId(`project-approval-reject-${projectId}`),
      }

      for (const width of [320, 375, 768, 1024, 1100, 1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await settled(page)
        const rowBox = (await row.boundingBox())!
        const boxes: [string, NonNullable<Awaited<ReturnType<typeof row.boundingBox>>>][] = []
        for (const [name, piece] of Object.entries(pieces)) {
          await expect(piece, `${name} at ${width}px`).toBeVisible()
          // The painted text, not the grid cell around it.
          const box = await piece.evaluate((node) => {
            const range = document.createRange()
            range.selectNodeContents(node)
            const r =
              node.tagName === 'BUTTON'
                ? node.getBoundingClientRect()
                : range.getBoundingClientRect()
            return { x: r.x, y: r.y, width: r.width, height: r.height }
          })
          expect(box.x, `${name} starts in the row at ${width}px`).toBeGreaterThanOrEqual(rowBox.x)
          expect(box.x + box.width, `${name} ends in the row at ${width}px`).toBeLessThanOrEqual(
            rowBox.x + rowBox.width + 1,
          )
          const cut = await piece.evaluate((node) => node.scrollWidth - node.clientWidth)
          expect(cut, `px of ${name} cut off at ${width}px`).toBeLessThanOrEqual(1)
          for (const [other, otherBox] of boxes) {
            expect(intersects(box, otherBox), `${name} covers ${other} at ${width}px`).toBe(false)
          }
          boxes.push([name, box])
        }
        const target = width < 1024 ? 44 : 24
        for (const button of [pieces.approve, pieces.reject]) {
          expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(target)
        }
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      if (projectId) await deleteProjectViaAPI(page, projectId)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  test('a long senior name wraps in the row and in the caption, at 320/375/768/1280', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `QA-L-3 ${uniqueSuffix()}`,
      companyName: 'QA-L-3 Co',
      skipApproval: true,
    })
    const seniorName = 'Олександра-Вікторія Костянтинівна Заболотна-Мартиненко'
    try {
      // Only the senior's name is put in; the rest is the real answer.
      await page.route(/\/api\/projects(\?.*)?$/, async (route) => {
        const response = await route.fetch()
        const projects = (await response.json()) as Array<{ id: string; seniorName: string }>
        await route.fulfill({
          response,
          json: projects.map((p) => (p.id === projectId ? { ...p, seniorName } : p)),
        })
      })

      await page.goto('/projects?status=PENDING')
      const row = page.getByTestId(`project-row-${projectId}`)
      const caption = page.getByTestId(`project-row-${projectId}-status-caption`)

      for (const width of [320, 375, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(caption).toContainText(seniorName)
        const name = row.getByText(seniorName, { exact: true })
        for (const text of [caption, name]) {
          const cut = await text.evaluate((node) => node.scrollWidth - node.clientWidth)
          expect.soft(cut, `px of the name cut off at ${width}px`).toBeLessThanOrEqual(1)
        }
      }
    } finally {
      await deleteProjectViaAPI(page, projectId)
    }
  })

  test('below 1024px every control of the list is at least 44px high, and one line high', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    await page.goto('/projects')
    for (const width of [320, 375, 768]) {
      await page.setViewportSize({ width, height: 800 })
      for (const id of [
        'projects-search-input',
        'projects-status-filter',
        'projects-senior-filter',
        'projects-sort',
        'projects-create',
      ]) {
        const control = page.getByTestId(id)
        await expect(control).toBeVisible()
        const height = (await control.boundingBox())!.height
        expect(height, `${id} at ${width}px`).toBeGreaterThanOrEqual(44)
        expect(height, `${id} at ${width}px`).toBeLessThanOrEqual(56)
      }
    }
  })
})
