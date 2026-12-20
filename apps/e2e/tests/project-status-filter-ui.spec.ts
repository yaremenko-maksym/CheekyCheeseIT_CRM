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
      await expect(tabs.getByRole('tab', { name: 'Активні' })).toBeVisible()
      await expect(tabs.getByRole('tab', { name: 'Очікують рішення' })).toBeVisible()
      await expect(tabs.getByRole('tab', { name: 'Відхилені' })).toBeVisible()
      await expect(tabs.getByRole('tab', { name: 'Архів' })).toBeVisible()

      // AC2: the draft is invisible on Active, visible on Pending — ADMIN
      // is an "invited approver" population, so this also proves AC2's
      // "viewed by ADMIN" half.
      await tabs.getByRole('tab', { name: 'Очікують рішення' }).click()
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
      await expect(tabsMobile.getByRole('tab', { name: 'Активні' })).toBeVisible()
      await expect(tabsMobile.getByRole('tab', { name: 'Очікують рішення' })).toBeVisible()
      await expect(tabsMobile.getByRole('tab', { name: 'Відхилені' })).not.toBeVisible()
      await expect(page.getByTestId('toggle-archived-projects')).not.toBeVisible()

      await tabsMobile.getByRole('tab', { name: 'Очікують рішення' }).click()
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
    await expect(tabs.getByRole('tab', { name: 'Активні', selected: true })).toBeVisible()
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
      await expect(page.getByTestId('projects-status-tabs-mobile')).not.toBeVisible()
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

  test('SENIOR rejects their own draft — button disabled until a reason is typed, project becomes REJECTED with that reason', async ({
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
      // AC4: reason required BEFORE send, not a 400 after.
      await expect(submit).toBeDisabled()

      await page.getByTestId('project-approval-reject-reason').fill('нет бюджета на Q3')
      await expect(submit).not.toBeDisabled()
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
   * QA-H-3 (PR #646 fix-round 4, HIGH — manual-qa repro). `stripSensitiveFields`
   * (SR-M-1, persister.ts) keeps `rejectionReason` out of IndexedDB — but a
   * query WRITTEN that way is an ordinary successful snapshot as far as
   * TanStack Query's own `staleTime` (60s, query-client.ts) is concerned.
   * Reloading within that window used to restore the REDACTED snapshot and
   * never refetch (nothing marks it as needing one) — an ADMIN silently lost
   * the rejection reason with no loading state, no error, nothing to notice.
   * Confirmed by manual-qa via network log (0 requests to /api/projects in
   * the window) and timing (reason returns only after >60s).
   *
   * This test does NOT need to wait out that 60s window — the fix makes the
   * marked query unconditionally stale on restore, independent of elapsed
   * time (persister.ts's own `meta.strippedAt` → `dataUpdatedAt = 0`), so a
   * reload seconds after the first view already exercises the exact same
   * code path the original 60s repro did.
   */
  test('QA-H-3: ADMIN reloading /projects?status=REJECTED still sees the rejection reason — a persisted (redacted) snapshot must trigger an immediate background refetch, not stay silently redacted', async ({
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

      // Give the persister's throttled write (1000ms, persister.ts) time to
      // actually flush the (now-redacted) snapshot to IndexedDB before
      // reloading — the same wait persist-query.spec.ts uses for the
      // identical "let the write settle" concern.
      await page.waitForTimeout(1500)

      await page.reload()

      // Before the fix: the restored snapshot's dataUpdatedAt was the
      // ORIGINAL (recent) fetch time — well inside the 1-minute staleTime —
      // so useQuery never refetched on this mount and the redacted
      // (reason-less) snapshot rendered indefinitely. After the fix:
      // meta.strippedAt (persister.ts) forces dataUpdatedAt=0 on restore
      // for exactly this query, so it is unconditionally stale and
      // refetches in the background on this very mount.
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

  /**
   * COPY-M-14 (PR #646 fix-round 6, MED — copy review). Before this fix,
   * `ProjectApprovalActions`'s Confirm/Reject label hid unconditionally at
   * `lg:` (1024-1279px) on EVERY mount point — correct for `ProjectRow`'s
   * status column (a genuinely narrow ~86px track there) but wrong for the
   * dashboard widget (plenty of room at every width). `compact` (ProjectRow
   * only — see that component's own doc) is what now makes the two mount
   * points diverge. SENIOR reaches BOTH surfaces for the SAME project
   * (their own draft's card on /projects, AND the dashboard widget —
   * PendingProjectApprovalsPanel's own doc: mounted on SeniorDashboard "for
   * symmetry" with DROP, who has no other surface at all), so one project
   * proves both sides with one login.
   */
  test('COPY-M-14: at 1024px the dashboard widget keeps the Confirm/Reject text labels while the SAME project’s /projects row goes icon-only; at 1280px the row label reappears too', async ({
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

      // 1024px: the compact band (`ProjectApprovalActions`' own
      // `lg:hidden xl:inline` on the label). The widget never sets
      // `compact` — its label must survive here.
      await page.setViewportSize({ width: 1024, height: 900 })
      await page.goto('/')
      const widgetItem = page.getByTestId(`pending-project-approval-${projectId}`)
      await expect(widgetItem).toBeVisible()
      await expect(widgetItem.getByText('Підтвердити')).toBeVisible()
      await expect(widgetItem.getByText('Відхилити')).toBeVisible()

      // The SAME project's row, on the ONE surface that sets `compact`.
      await page.goto('/projects?status=PENDING')
      const row = page.getByTestId(`project-row-${projectId}`)
      await expect(row).toBeVisible()
      await expect(row.getByTestId(`project-approval-approve-${projectId}`)).toBeVisible()
      await expect(row.getByText('Підтвердити')).not.toBeVisible()
      await expect(row.getByText('Відхилити')).not.toBeVisible()

      // 1280px (`xl:`): `compact`'s OWN `xl:inline` reverts the row back to
      // icon+label too — row and widget converge again here, same as
      // before this fix. Not a regression: proves `compact` only narrows
      // the band the row differs in, it does not hide the row's label
      // permanently.
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.waitForTimeout(50)
      await expect(row.getByText('Підтвердити')).toBeVisible()
      await expect(row.getByText('Відхилити')).toBeVisible()

      await page.goto('/')
      const widgetItemAt1280 = page.getByTestId(`pending-project-approval-${projectId}`)
      await expect(widgetItemAt1280.getByText('Підтвердити')).toBeVisible()
      await expect(widgetItemAt1280.getByText('Відхилити')).toBeVisible()
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    }
  })
})

test.describe('Project status filter — AC5 (responsive)', () => {
  const WIDTHS = [320, 375, 768, 1024, 1280, 1440, 1920]

  test('no horizontal overflow on any tested width, ADMIN Pending tab with a long company/approver name', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const longCompanyName = 'A Very Long International Client Company Name That Could Overflow LLC'

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AC5 Overflow ${suffix}`,
      companyName: longCompanyName,
      skipApproval: true,
    })

    try {
      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${projectId}`)).toBeVisible()

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        // Re-settle layout after resize.
        await page.waitForTimeout(100)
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
   * COPY-H-3 = QA-H-1 (PR #646 fix-round 2). The overflow test above passed
   * throughout — the bug was never a document.scrollWidth overflow, it was
   * the status column's content (badge + caption + Confirm/Reject)
   * visually SITTING ON TOP OF its neighbor columns' content at 320-768px,
   * something `scrollWidth` cannot see (nothing forced the page wider,
   * two grid cells just occupied the same pixels). This is exactly the gap
   * QA's finding names: the design review's own fidelity check measured
   * row overflow, not cell-to-cell intersection, and passed a genuinely
   * broken layout. jsdom/happy-dom has no real layout engine (returns
   * zero-size rects for everything), so this has to be a real-browser
   * check — a Vitest/RTL unit test could only ever pin the className that
   * IMPLEMENTS the fix (as ProjectRow.test.tsx's other layout tests
   * already do throughout this file), never prove the geometry it
   * produces actually stops overlapping.
   */
  test('status column does not overlap the rate/date or senior columns at 320/375/768 — the actual QA-H-1 repro, not scrollWidth', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `ac5-overlap-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `AC5 Overlap Drop ${suffix}`,
    })

    try {
      await onboardDropViaAPI(page, { dropId, dropEmail })
      // onboardDropViaAPI leaves the session logged in as the drop.
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      // Both senior and drop invited, neither approved (skipApproval) — the
      // richest status-column content this component ever renders: badge +
      // "от <дроп> и <senior>" caption (COPY-M-1: drop-first order) + BOTH
      // Confirm/Reject buttons (once
      // logged in as the invited senior below). QA's repro was on exactly
      // this shape, not the simpler senior-only case the overflow test above
      // already covers.
      const { projectId } = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        companyName: `AC5 Overlap Co ${suffix}`,
        skipApproval: true,
      })

      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects?status=PENDING')
      const row = page.getByTestId(`project-row-${projectId}`)
      await expect(row).toBeVisible()
      // Confirms the fullest-content case actually rendered before trusting
      // the geometry check below — a hidden/empty button set would make
      // "doesn't overlap" a vacuous pass.
      await expect(row.getByTestId(`project-approval-approve-${projectId}`)).toBeVisible()

      // Measuring `status-column`'s OWN boundingBox() is not enough — that
      // div is a CSS grid item with `min-w-0`, so ITS box shrinks to the
      // grid track (a thin sliver, confirmed by an earlier diagnostic run:
      // 16-51px wide depending on viewport), while the overflowing CONTENT
      // (the badge, the caption `<p>`, the Confirm/Reject button group)
      // visually spills out well past it — a parent's bounding box does not
      // grow to include overflowing children. This is exactly the bug: the
      // grid track stays put, the CONTENT is what overlaps the neighbor
      // cells. So the union of every element actually rendered inside
      // status-column (not the wrapper itself) is what has to be compared
      // against the neighboring columns' own boxes.
      const contentUnionBox = (testId: string) =>
        page.evaluate((id) => {
          const root = document.querySelector(`[data-testid="${id}"]`)
          if (!root) return null
          const nodes = [root, ...root.querySelectorAll('*')]
          let left = Infinity
          let top = Infinity
          let right = -Infinity
          let bottom = -Infinity
          for (const node of nodes) {
            const r = node.getBoundingClientRect()
            if (r.width === 0 || r.height === 0) continue
            left = Math.min(left, r.left)
            top = Math.min(top, r.top)
            right = Math.max(right, r.right)
            bottom = Math.max(bottom, r.bottom)
          }
          if (left === Infinity) return null
          return { x: left, y: top, width: right - left, height: bottom - top }
        }, testId)

      for (const width of [320, 375, 768]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(100)

        const statusBox = await contentUnionBox(`project-row-${projectId}-status-column`)
        const rateBox = await contentUnionBox(`project-row-${projectId}-rate-column`)
        const seniorBox = await contentUnionBox(`project-row-${projectId}-senior-column`)
        expect(statusBox, `status column content box at ${width}px`).not.toBeNull()
        expect(rateBox, `rate column content box at ${width}px`).not.toBeNull()
        expect(seniorBox, `senior column content box at ${width}px`).not.toBeNull()

        expect(
          intersects(statusBox!, rateBox!),
          `status column content overlaps rate/date column content at ${width}px`,
        ).toBe(false)
        expect(
          intersects(statusBox!, seniorBox!),
          `status column content overlaps senior column content at ${width}px`,
        ).toBe(false)
      }

      await loginViaApi(page, SEED_ADMIN_EMAIL)
      await deleteProjectViaAPI(page, projectId)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  test('below 1024px the row shows the whole company, project and senior names, and the junior label (backlog 162)', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `Cross-border settlement platform ${uniqueSuffix()}`,
      companyName: 'A Very Long International Client Company Name That Could Overflow LLC',
      skipApproval: true,
    })

    try {
      await page.goto('/projects?status=PENDING')
      const row = page.getByTestId(`project-row-${projectId}`)
      const senior = row.getByTestId(`project-row-${projectId}-senior-link`)
      const texts = [
        row.getByRole('link', { name: /A Very Long International/ }),
        row.getByText(/^Cross-border settlement platform/),
        senior,
        row.getByText('Немає джуніора'),
      ]
      for (const width of [320, 375, 768, 834]) {
        await page.setViewportSize({ width, height: 900 })
        for (const text of texts) {
          await expect(text).toBeVisible()
          const cut = await text.evaluate(
            (el) => el.scrollWidth - el.clientWidth + (el.scrollHeight - el.clientHeight),
          )
          expect(cut, `${await text.textContent()} is cut at ${width}px`).toBe(0)
          const right = await text.evaluate((el) => el.getBoundingClientRect().right)
          expect(right, `${await text.textContent()} leaves the row at ${width}px`).toBeLessThan(
            width,
          )
        }
        expect(await senior.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(44)
      }
    } finally {
      await deleteProjectViaAPI(page, projectId)
    }
  })

  /**
   * CR-H-2 = COPY-H-4 (PR #646 fix-round 3). copy-reviewer's own attached
   * screenshot: at 320/375 the "Синьор"/"Джун" micro-labels above each
   * column's name rendered with no `truncate`/`overflow-hidden` at all,
   * an un-breakable Cyrillic uppercase run with no valid word-break point,
   * and spilled past their own ~6.4px-wide box straight into the neighbor
   * column's text — reading as one merged word, "СИНЬОРДЖУН". The fix is
   * `hidden lg:block` on all three label instances (ProjectRow.tsx), not a
   * grid refactor (orchestrator's explicit instruction, spec §11 stays
   * intact at md+) — so the correct regression guard is TWO-SIDED: the
   * labels render NOTHING at 320/375 (nothing to merge into anything), and
   * they DO reappear, non-overlapping, from 1024px up where the fix
   * intentionally stops hiding them. Same rect-intersection method as
   * QA-H-1's own test above, applied at the ONE breakpoint where the labels
   * actually paint.
   */
  test('CR-H-2 = COPY-H-4: Синьор/Джун micro-labels are hidden at 320/375 (no "СИНЬОРДЖУН" merge possible when nothing renders) and reappear without overlapping at 1024+', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      name: `CR-H-2 Label ${suffix}`,
      companyName: `CR-H-2 Label Co ${suffix}`,
    })

    try {
      await page.goto('/projects')
      const row = page.getByTestId(`project-row-${projectId}`)
      await expect(row).toBeVisible()

      const seniorLabel = row.getByText('Сеньйор', { exact: true })
      const juniorLabel = row.getByText('Джуніор', { exact: true })

      for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(50)
        // COPY-M-11 (PR #646 fix-round 4, MED). `sr-only` (not `hidden`)
        // keeps this label reachable to a mobile screen reader at this
        // width — but Playwright's OWN `toBeVisible()`/`toBeHidden()`
        // treats an `sr-only` element (1x1px, clipped, not `display:none`)
        // as VISIBLE, so the old `toBeHidden()` assertion here would now be
        // a false-red on CORRECT markup. Assert what actually matters
        // instead: the text is attached (screen-reader reachable) AND its
        // (now 1x1px) box does not overlap its sibling — the same
        // non-intersection check already written below for 1024px+,
        // reused here instead of invented twice.
        await expect(seniorLabel, `Синьор label attached (sr-only) at ${width}px`).toBeAttached()
        await expect(juniorLabel, `Джун label attached (sr-only) at ${width}px`).toBeAttached()

        const seniorBoxNarrow = await seniorLabel.boundingBox()
        const juniorBoxNarrow = await juniorLabel.boundingBox()
        expect(seniorBoxNarrow, `senior label box at ${width}px`).not.toBeNull()
        expect(juniorBoxNarrow, `junior label box at ${width}px`).not.toBeNull()
        expect(
          intersects(seniorBoxNarrow!, juniorBoxNarrow!),
          `Синьор/Джун sr-only labels overlap at ${width}px`,
        ).toBe(false)
      }

      await page.setViewportSize({ width: 1024, height: 900 })
      await page.waitForTimeout(50)
      await expect(seniorLabel, 'Синьор label visible again at 1024px').toBeVisible()
      await expect(juniorLabel, 'Джун label visible again at 1024px').toBeVisible()

      const seniorBox = await seniorLabel.boundingBox()
      const juniorBox = await juniorLabel.boundingBox()
      expect(seniorBox, 'senior label box at 1024px').not.toBeNull()
      expect(juniorBox, 'junior label box at 1024px').not.toBeNull()

      expect(intersects(seniorBox!, juniorBox!), 'Синьор/Джун labels overlap at 1024px').toBe(false)
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await deleteProjectViaAPI(page, projectId)
    }
  })

  /**
   * QA-H-2 (PR #646 fix-round 3, HIGH). Root cause (found live, not guessed
   * — see ProjectRow.tsx's own comment on the fix): the status-column's
   * `flex-wrap` is a MOBILE-layout leftover (a horizontal badge+caption row
   * that may need a second line on narrow screens) that was never
   * overridden at `lg:`, where the layout switches to a VERTICAL stack —
   * there `flex-wrap` means something else entirely: start a new flex LINE
   * (rendered beside the first, unconstrained by the column's real width)
   * whenever the [badge, caption] stack's height exceeds whatever implicit
   * height the line had. A DRAFT project with BOTH approvers still pending
   * gets a longer caption ("от <дроп> и <синьор>", COPY-M-1) than a
   * single-approver one — long enough, at 1024-1249px, to push the badge
   * into that second line and off the page.
   *
   * This is content-driven, NOT position-driven — proven directly (moving
   * the both-pending project to the LAST list position kept its badge
   * broken; ordinary single-approver projects showed zero asymmetry at any
   * position) — so this test checks EVERY row's status badge, not just the
   * first, and checks the actual clip condition the finding names
   * (`rect.right <= container.clientWidth`, the `<main>` `overflow-hidden`
   * ancestor from `_authenticated/route.tsx`) — neither `scrollWidth`
   * (QA-H-2's own note 6: identical on every measurement here, the clip
   * never creates a scrollbar) nor cell-to-cell intersection (QA-H-1's own
   * test above; a lone badge with no sibling in its own flex line doesn't
   * "intersect" anything, it just runs off the edge) can catch this class.
   */
  test('QA-H-2: a both-approvers-pending status badge never clips past the page edge at 1024/1100/1249 — the longer "от X и Y" caption used to push it into a second flex-line, unconstrained by its column', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `qah2-${suffix}@cheekycheese.dev`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `QA-H-2 Drop ${suffix}`,
    })

    let bothPendingId: string | undefined
    let singleApproverId: string | undefined
    try {
      await onboardDropViaAPI(page, { dropId, dropEmail })
      await loginViaApi(page, SEED_ADMIN_EMAIL)

      // The trigger: BOTH senior and drop invited, neither approved — the
      // longer caption that used to break the layout.
      const bothPending = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        companyName: `AAAA QA-H-2 Both Pending ${suffix}`,
        skipApproval: true,
      })
      bothPendingId = bothPending.projectId

      // The control: single approver, short caption — was NEVER broken, and
      // must stay that way (this is what proves the fix targets the real
      // mechanism, not just "shrink text until it fits").
      const singleApprover = await createSeniorProjectViaAPI(page, {
        seniorEmail: SEED_EMAILS.seniorB,
        name: `QA-H-2 Single ${suffix}`,
        companyName: `ZZZZ QA-H-2 Single Approver ${suffix}`,
        skipApproval: true,
      })
      singleApproverId = singleApprover.projectId

      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${bothPendingId}`)).toBeVisible()
      await expect(page.getByTestId(`project-row-${singleApproverId}`)).toBeVisible()

      for (const width of [1024, 1100, 1249]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(100)

        const clipped = await page.evaluate(() => {
          const container = document.querySelector('main')
          if (!container) return { error: 'no <main> container found' }
          const containerRect = container.getBoundingClientRect()
          const badges = Array.from(
            document.querySelectorAll(
              '[data-testid$="-status-pending"], [data-testid$="-status-rejected"]',
            ),
          )
          return {
            containerRight: containerRect.right,
            rows: badges.map((b) => ({
              testid: b.getAttribute('data-testid'),
              right: b.getBoundingClientRect().right,
            })),
          }
        })

        expect(clipped.error, `at ${width}px`).toBeUndefined()
        expect(clipped.rows!.length, `at least one badge rendered at ${width}px`).toBeGreaterThan(0)
        for (const row of clipped.rows!) {
          expect(
            row.right <= clipped.containerRight! + 0.5, // sub-pixel float tolerance
            `${row.testid} clips past the page edge at ${width}px (badge right=${row.right}, container right=${clipped.containerRight})`,
          ).toBe(true)
        }
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      if (bothPendingId) await deleteProjectViaAPI(page, bothPendingId)
      if (singleApproverId) await deleteProjectViaAPI(page, singleApproverId)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  /**
   * COPY-H-5 (PR #646 fix-round 4, HIGH). QA-H-2's own clip test above only
   * checks `rect.right <= containerRight` — true here regardless, because
   * `lg:items-end` aligns the badge to the status column's OWN right edge,
   * which happens to sit at the row's own right edge too. It cannot see a
   * LEFT-ward overlap into the PREVIOUS column: at `lg:` (1024px+) the
   * status column is a lone `1fr` track out of the row's `8fr` total
   * (~86px at 1024px) — narrower than this badge's own intrinsic content
   * (icon + "Ждёт подтверждения", ~118px, before the fix), so the overflow
   * pushed LEFT into the rate/amount column's text ("USDT" read as "USD",
   * copy-reviewer's own pixel-measured repro) — a real overlap that never
   * touches the page's right edge at all. Checked on EVERY pending row (not
   * just one), under BOTH a viewer who only sees the badge (ADMIN, not an
   * invited approver here) and a viewer who ALSO sees the Confirm/Reject
   * buttons in the same column (SENIOR, the invited approver on their own
   * draft) — the finding's own note that the buttons (~110px) sit in the
   * same narrow track. Also covers the "от <name>" pending caption directly
   * below the badge (found live producing this round's screenshots — same
   * column, same overlap symptom, same fix; see `assertBadgeNoOverlap`'s
   * own doc and ProjectRow.tsx's comment on that caption).
   */
  test('COPY-H-5: the pending status badge (and, for the invited approver, the Confirm/Reject buttons) never overlaps the rate/amount column at 1024-1280', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId: id1 } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `AAAA COPY-H-5 A ${suffix}`,
      companyName: `AAAA COPY-H-5 A Co ${suffix}`,
      skipApproval: true,
    })
    const { projectId: id2 } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `ZZZZ COPY-H-5 B ${suffix}`,
      companyName: `ZZZZ COPY-H-5 B Co ${suffix}`,
      skipApproval: true,
    })
    const projectIds = [id1, id2]
    const WIDTHS = [1024, 1056, 1100, 1176, 1249, 1280]

    // Shared per-row badge-vs-rate check, returning the rate box so the
    // actions-vs-rate check below (SENIOR only) can reuse it without
    // re-measuring. Split into TWO separate top-level loops below (rather
    // than one loop branching on a boolean) so no `expect()` call ever sits
    // inside an `if`/`else` — `playwright/no-conditional-expect` flags that
    // shape unconditionally, independent of whether the branch depends on
    // runtime test data or (as here) a fact already known at the call site.
    //
    // Also checks the "от <name>" caption below the badge (COPY-H-5
    // follow-up, PR #646 fix-round 4) — found live while producing this
    // round's "after" screenshots: `lg:max-w-40` on that caption measured a
    // fixed 109.7px wide (its content never long enough to need the 160px
    // cap), which read 4-14px into this same rate/amount column at 1024
    // and 1100px specifically (confirmed with an A/B re-measurement, not
    // just inferred from the badge's own fix) — a second sibling with the
    // identical symptom and the identical fix (drop the `lg:` override, see
    // ProjectRow.tsx's own doc on the caption). Both fixture projects here
    // are senior-only and still pending, so `pendingCaption` ("от
    // <seniorName>") always renders for both ADMIN and SENIOR viewers —
    // asserting its presence first, not just skipping when absent, keeps
    // this from silently passing if that ever stops being true.
    async function assertBadgeNoOverlap(id: string, label: string, width: number) {
      const row = page.getByTestId(`project-row-${id}`)
      await expect(row).toBeVisible()
      const badgeBox = await row.getByTestId(`project-row-${id}-status-pending`).boundingBox()
      const rateBox = await row.getByTestId(`project-row-${id}-rate-column`).boundingBox()
      expect(badgeBox, `${label}: badge box for ${id} at ${width}px`).not.toBeNull()
      expect(rateBox, `${label}: rate column box for ${id} at ${width}px`).not.toBeNull()
      expect(
        intersects(badgeBox!, rateBox!),
        `${label}: status badge overlaps rate/amount column for ${id} at ${width}px`,
      ).toBe(false)

      const caption = row.getByTestId(`project-row-${id}-status-caption`)
      await expect(
        caption,
        `${label}: pending caption visible for ${id} at ${width}px`,
      ).toBeVisible()
      const captionBox = await caption.boundingBox()
      expect(captionBox, `${label}: caption box for ${id} at ${width}px`).not.toBeNull()
      expect(
        intersects(captionBox!, rateBox!),
        `${label}: "от <name>" caption overlaps rate/amount column for ${id} at ${width}px`,
      ).toBe(false)

      return { row, rateBox: rateBox! }
    }

    // ADMIN: is never the invited approver on either fixture project — no
    // Confirm/Reject buttons render on this row at all (see `canAct` in
    // ProjectRow.tsx). Asserts their absence too, not just skips checking
    // them — a stray button set appearing for the wrong viewer would be its
    // own RBAC regression, worth catching here rather than silently ignored.
    async function assertNoOverlapAdmin() {
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(50)
        for (const id of projectIds) {
          const { row } = await assertBadgeNoOverlap(id, 'ADMIN', width)
          await expect(
            row.getByTestId(`project-approval-actions-${id}`),
            `ADMIN: actions must NOT render for ${id} at ${width}px`,
          ).toHaveCount(0)
        }
      }
    }

    // SENIOR (the invited approver on BOTH fixture projects): the SAME row
    // now also renders the Confirm/Reject buttons directly in the status
    // column — the finding's own note ("кнопки... сидят в той же колонке").
    // Asserts the buttons actually render before trusting the overlap
    // check — same "confirms fullest-content case actually rendered"
    // precedent as the QA-H-1 test above (a hidden button set would make
    // "doesn't overlap" a vacuous pass).
    async function assertNoOverlapSenior() {
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(50)
        for (const id of projectIds) {
          const { row, rateBox } = await assertBadgeNoOverlap(id, 'SENIOR', width)
          const actions = row.getByTestId(`project-approval-actions-${id}`)
          await expect(actions, `SENIOR: actions visible for ${id} at ${width}px`).toBeVisible()
          const actionsBox = await actions.boundingBox()
          expect(actionsBox, `SENIOR: actions box for ${id} at ${width}px`).not.toBeNull()
          expect(
            intersects(rateBox, actionsBox!),
            `SENIOR: Confirm/Reject buttons overlap rate/amount column for ${id} at ${width}px`,
          ).toBe(false)
        }
      }
    }

    try {
      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${id1}`)).toBeVisible()
      await expect(page.getByTestId(`project-row-${id2}`)).toBeVisible()
      await assertNoOverlapAdmin()

      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${id1}`)).toBeVisible()
      await expect(page.getByTestId(`project-row-${id2}`)).toBeVisible()
      await assertNoOverlapSenior()
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await deleteProjectViaAPI(page, id1)
      await deleteProjectViaAPI(page, id2)
    }
  })

  /**
   * COPY-L-8 = UX-M-2(r5) (PR #646 fix-round 5, MED — copy + design
   * review). QA-H-2's own clip test (`rect.right <= container.right`) and
   * COPY-H-5's own overlap test (rect-intersection with the neighbor
   * column) both only ever see the badge/button's OUTER box — neither can
   * see the box's OWN content overflowing ITS OWN bounds. `Badge`/`Button`
   * are `inline-flex` containers (badge.tsx / button.tsx); `truncate`'s
   * `text-overflow: ellipsis` never actually renders on an inline-flex box
   * (the CSS algorithm needs a block container) — a track narrower than
   * the FIXED text ("Ждёт решения", "Подтвердить", "Отклонить") cuts the
   * last glyph in half against the border with no ellipsis, no visible
   * "…", nothing `rect.right`/intersection can distinguish from a
   * perfectly-fitting box. `element.scrollWidth > element.clientWidth` is
   * the correct signal for exactly this: a `white-space: nowrap` box whose
   * own content needs more horizontal room than the box itself has.
   */
  test('COPY-L-8 = UX-M-2(r5): status badge and Confirm/Reject buttons never overflow their OWN box at 1024/1056/1100/1176 (no clipped glyph) — ADMIN and SENIOR', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { projectId } = await createSeniorProjectViaAPI(page, {
      seniorEmail: SEED_EMAILS.seniorA,
      name: `COPY-L-8 ${suffix}`,
      companyName: `COPY-L-8 Co ${suffix}`,
      skipApproval: true,
    })
    const WIDTHS = [1024, 1056, 1100, 1176]

    async function assertNoOwnOverflow(testId: string, label: string, width: number) {
      const el = page.getByTestId(testId)
      await expect(el, `${label}: present at ${width}px`).toBeVisible()
      const overflow = await el.evaluate((node) => ({
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
      }))
      expect(
        overflow.scrollWidth,
        `${label}: clips its own content at ${width}px (scrollWidth=${overflow.scrollWidth}, clientWidth=${overflow.clientWidth})`,
      ).toBeLessThanOrEqual(overflow.clientWidth + 1)
    }

    try {
      // ADMIN is never the invited approver here — only the badge renders.
      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${projectId}`)).toBeVisible()
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(50)
        await assertNoOwnOverflow(`project-row-${projectId}-status-pending`, 'ADMIN badge', width)
      }

      // SENIOR (the invited approver): the SAME row also renders Confirm/Reject.
      await loginViaApi(page, SEED_EMAILS.seniorA)
      await page.goto('/projects?status=PENDING')
      await expect(page.getByTestId(`project-row-${projectId}`)).toBeVisible()
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(50)
        await assertNoOwnOverflow(`project-row-${projectId}-status-pending`, 'SENIOR badge', width)
        await assertNoOwnOverflow(
          `project-approval-approve-${projectId}`,
          'SENIOR Підтвердити button',
          width,
        )
        await assertNoOwnOverflow(
          `project-approval-reject-${projectId}`,
          'SENIOR Відхилити button',
          width,
        )
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      await deleteProjectViaAPI(page, projectId)
    }
  })

  /**
   * COPY-M-12 = UX-L-3(r5) (PR #646 fix-round 5, MED/LOW — copy + design
   * review). At `lg:` (1024-1279) the status column is a `1fr` track out
   * of the row's 8fr total (~86-91px measured) — a both-approvers-pending
   * caption ("от <дроп> и <синьор>", COPY-M-1's own drop-first order) needs
   * far more than that on one line, so the single-line `truncate` COPY-H-5
   * left in place (after dropping its `lg:max-w-40` override, fix-round 4)
   * now cuts the SECOND name entirely — a two-sided project reads as if
   * only one approver is still pending.
   *
   * First attempt was `lg:line-clamp-2` + an `xl:truncate` revert (the
   * ORIGINAL decision text for this finding) — measured live and
   * REJECTED: at 1024-1176px the real string needs 3-4 lines
   * (`scrollHeight` up to 2x the 2-line `clientHeight`), so line-clamp-2
   * was STILL silently dropping the second name behind an ellipsis, and
   * the `xl:truncate` revert at 1280+ reintroduced single-line clipping
   * just as bad as the original bug (212px content in a 116px box,
   * measured). Fix: no line-clamp cap at all — `lg:whitespace-normal` +
   * `lg:break-words` wrap onto as many lines as the content needs,
   * verified to fully fit (`scrollHeight === clientHeight`, not just
   * `<=`) at every one of the six widths below.
   *
   * `innerText` containing both names is a REGRESSION guard (CSS
   * truncation/clamping never removes DOM text, so it cannot itself prove
   * the visual fix) — `scrollWidth`/`scrollHeight` vs `clientWidth`/
   * `clientHeight` is what actually proves NEITHER a horizontal
   * single-line clip NOR a vertical line-clamp clip is silently eating
   * content. The vertical half of this check is the one that would have
   * caught the rejected line-clamp-2 attempt above — a horizontal-only
   * check (COPY-L-8's own, reused unchanged for the badge/buttons, which
   * never wrap past what fits) would have stayed green through it.
   */
  test('COPY-M-12 = UX-L-3(r5): a both-approvers-pending caption stays fully readable (both names present, no clip in either dimension) at 1024/1056/1100/1176/1249/1280', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `copy-m-12-${suffix}@cheekycheese.dev`
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: `COPY-M-12 Drop ${suffix}`,
    })

    let projectId: string | undefined
    try {
      await onboardDropViaAPI(page, { dropId, dropEmail })
      await loginViaApi(page, SEED_ADMIN_EMAIL)
      const senior = await findUserByEmailViaApi(page, SEED_EMAILS.seniorA)
      if (!senior) throw new Error(`Senior seed user not found: ${SEED_EMAILS.seniorA}`)
      const created = await createDropProjectViaAPI(page, {
        dropId,
        seniorEmail: SEED_EMAILS.seniorA,
        companyName: `COPY-M-12 Co ${suffix}`,
        skipApproval: true,
      })
      projectId = created.projectId
      const drop = await findUserByEmailViaApi(page, dropEmail)
      if (!drop) throw new Error(`Drop user not found: ${dropEmail}`)

      await page.goto('/projects?status=PENDING')
      const caption = page.getByTestId(`project-row-${projectId}-status-caption`)
      await expect(caption).toBeVisible()

      for (const width of [1024, 1056, 1100, 1176, 1249, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForTimeout(50)
        const text = await caption.innerText()
        expect(text, `caption at ${width}px names the drop`).toContain(drop.displayName)
        expect(text, `caption at ${width}px names the senior`).toContain(senior.displayName)
        const overflow = await caption.evaluate((node) => ({
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
          scrollHeight: node.scrollHeight,
          clientHeight: node.clientHeight,
        }))
        expect(
          overflow.scrollWidth,
          `caption clips horizontally at ${width}px (scrollWidth=${overflow.scrollWidth}, clientWidth=${overflow.clientWidth})`,
        ).toBeLessThanOrEqual(overflow.clientWidth + 1)
        expect(
          overflow.scrollHeight,
          `caption clips vertically (line-clamp hides a line) at ${width}px (scrollHeight=${overflow.scrollHeight}, clientHeight=${overflow.clientHeight})`,
        ).toBeLessThanOrEqual(overflow.clientHeight + 1)
      }
    } finally {
      await loginViaApi(page, SEED_ADMIN_EMAIL).catch(() => undefined)
      if (projectId) await deleteProjectViaAPI(page, projectId)
      await cleanupDropViaAPI(page, dropId)
    }
  })

  test('QA-L-2 + QA-L-3: a long approver name wraps in the caption, and the «+1» junior counter stays on one line, at 320/375/768/1280', async ({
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
      // Only the senior's name and two juniors are put in; the rest is the real answer.
      await page.route(/\/api\/projects(\?.*)?$/, async (route) => {
        const response = await route.fetch()
        const projects = (await response.json()) as Array<{
          id: string
          seniorName: string
          members: Array<Record<string, unknown>>
        }>
        const project = projects.find((p) => p.id === projectId)
        if (project) {
          const junior = (n: number) => ({
            ...project.members[0],
            id: `00000000-0000-4000-8000-00000000000${n}`,
            userId: `00000000-0000-4000-8000-0000000000a${n}`,
            role: 'JUNIOR',
            leftAt: null,
            displayName: 'Lena Hrytsenko',
          })
          project.seniorName = seniorName
          project.members = [...project.members, junior(1), junior(2)]
        }
        await route.fulfill({ response, json: projects })
      })

      await page.goto('/projects?status=PENDING')
      const caption = page.getByTestId(`project-row-${projectId}-status-caption`)
      const counter = page.getByTestId(`project-row-${projectId}`).getByText(/^\s*\+1$/)

      for (const width of [320, 375, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await expect(caption).toContainText(seniorName)
        await expect(counter).toBeVisible()
        const lines = await counter.evaluate((node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0)
          return new Set(rects.map((rect) => Math.round(rect.top))).size
        })
        expect.soft(lines, `lines of the junior counter at ${width}px`).toBe(1)
        const cut = await caption.evaluate((node) => node.scrollWidth - node.clientWidth)
        expect.soft(cut, `px of the caption cut off at ${width}px`).toBeLessThanOrEqual(1)
      }
    } finally {
      await deleteProjectViaAPI(page, projectId)
    }
  })

  /**
   * COPY-M-13 dozakrytie #1/#2 (PR #646 fix-round 6, MED — copy review).
   * Two rounds of CI red, both from the same root cause: CI's Linux
   * Chromium renders `text-xs` wider than macOS ever showed locally, so
   * each "this much room is enough" estimate kept being wrong once tested
   * against the real thing.
   *   #1 — padding/gap compaction on the full-label instance
   *   (`[&>button]:md:max-[799px]:px-1` etc., full wording kept across the
   *   whole `sm:`+ range) wrapped on CI: `tab 0 height at 768px …
   *   Expected <= 26, Received 40`.
   *   #2 — switched to the SHORT label set for JUST 768-799px, full
   *   labels resuming at 800px, wrapped on CI AGAIN: `tab 0 height at
   *   810px wraps to 2 lines`. #1's CI run never even reached 810px —
   *   Playwright stops a test at its first failed assertion inside a
   *   loop, and 768px (earlier in `WIDTHS_UNDER_TEST` order) failed
   *   first — so 810px's problem was invisible until #2 made 768px pass
   *   and the loop finally got that far.
   * This test now reflects the #2 fix's replacement: the cut moves from
   * `sm:` (640px) to `lg:` (1024px) — index.tsx's `tabOptionsMobile`
   * covers the WHOLE `<lg:` range, `tabOptions` only `lg:`+. `lg:` is the
   * ONE width this test has trusted as its single-line height REFERENCE
   * since fix-round 4, through every round including both CI failures
   * above, and never once the width that wrapped — so every width below
   * it (768/780/795/810/834) now expects the SHORT label, and only 1024
   * expects the full one. `projects-status-tabs-mobile` is genuinely
   * visible in this whole band (unlike the original, superseded COPY-M-13
   * test, which queried `projects-status-tabs` directly because at the
   * time exactly one instance ever rendered `sm:`+) — this test picks the
   * expected instance per width instead of assuming which one it is.
   */
  test('COPY-M-13: ADMIN status tabs stay single-line, short labels below lg: (1024px) and full labels from lg: up, no page overflow', async ({
    page,
  }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    await page.goto('/projects')

    const fullTabs = page.getByTestId('projects-status-tabs')
    const shortTabs = page.getByTestId('projects-status-tabs-mobile')

    await page.setViewportSize({ width: 1024, height: 900 })
    // task-flaky-projects-shard (2026-09-25) — two stacked causes, both
    // fixed here:
    // (1) `waitForTimeout(50)` was a fixed guess at how long the post-goto
    // render takes, not a wait for the thing this line reads. Reproduced
    // 14/30 locally (`--repeat-each=30`, workers=1, clean machine) —
    // TypeError, `boundingBox()` on a button that had not rendered yet.
    // (2) `boundingBox()` is a single CDP call, not an auto-retrying
    // Playwright assertion — `toBeVisible()` alone was not enough either
    // (diagnosed on the sibling fix in projects-senior-share-override.spec.ts:
    // `boundingBox()` can return `null` a beat after `toBeVisible()` already
    // resolved true, a transient CDP box-model race right after navigation
    // settles). `expect.poll` retries the CDP call itself.
    const firstFullTab = fullTabs.locator('button').first()
    let firstBox: Awaited<ReturnType<typeof firstFullTab.boundingBox>> = null
    await expect
      .poll(async () => {
        firstBox = await firstFullTab.boundingBox()
        return firstBox !== null
      })
      .toBe(true)
    const singleLineHeight = firstBox!.height

    const SHORT_LABEL_WIDTHS = new Set([768, 780, 795, 810, 834])
    const WIDTHS_UNDER_TEST = [768, 780, 795, 810, 834, 1024]
    for (const width of WIDTHS_UNDER_TEST) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForTimeout(50)

      const expectShort = SHORT_LABEL_WIDTHS.has(width)
      const visibleTabs = expectShort ? shortTabs : fullTabs
      const hiddenTabs = expectShort ? fullTabs : shortTabs
      const expectedLabel = expectShort ? 'Чекають' : 'Очікують рішення'
      const otherLabel = expectShort ? 'Очікують рішення' : 'Чекають'

      await expect(
        visibleTabs,
        `${expectShort ? 'short' : 'full'} tablist visible at ${width}px`,
      ).toBeVisible()
      await expect(
        hiddenTabs,
        `${expectShort ? 'full' : 'short'} tablist hidden at ${width}px`,
      ).not.toBeVisible()
      // COPY-L-11 = COPY-M-2 (backlog 168/201): `exact: true` on both checks
      // below is load-bearing since this rename — the short label 'Ждут' is
      // now a literal PREFIX of the full label 'Ждут решения', and
      // Playwright's `getByRole({ name })` string matching is substring by
      // default. Without `exact`, the full tab's own accessible name
      // ("Ждут решения") would satisfy a `{ name: 'Ждут' }` query too,
      // making the "must NOT be visible" check below a false pass.
      await expect(
        visibleTabs.getByRole('tab', { name: expectedLabel, exact: true }),
        `"${expectedLabel}" label visible at ${width}px`,
      ).toBeVisible()
      // Page-scoped (not container-scoped) — catches a regression where
      // BOTH instances render at once, or a future third instance, not
      // just what the visible container's own static option data already
      // guarantees.
      await expect(
        page.getByRole('tab', { name: otherLabel, exact: true }),
        `"${otherLabel}" label must NOT be visible anywhere at ${width}px`,
      ).not.toBeVisible()

      const buttons = visibleTabs.locator('button')
      const count = await buttons.count()
      expect(count, `tab count at ${width}px`).toBeGreaterThan(0)
      for (let i = 0; i < count; i++) {
        const box = await buttons.nth(i).boundingBox()
        expect(box, `tab ${i} box at ${width}px`).not.toBeNull()
        expect(
          box!.height,
          `tab ${i} height at ${width}px wraps to 2 lines (single-line reference ${singleLineHeight}px)`,
        ).toBeLessThanOrEqual(singleLineHeight + 2)
      }

      // No document-level horizontal overflow at any width in the band.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      )
      expect(overflow, `document horizontal overflow at ${width}px`).toBe(false)
    }
  })

  test('mobile (375): tab buttons meet the 44px touch-target minimum', async ({ page }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    await page.setViewportSize({ width: 375, height: 800 })
    await page.goto('/projects')

    const mobileTabs = page.getByTestId('projects-status-tabs-mobile')
    await expect(mobileTabs).toBeVisible()
    const buttons = mobileTabs.locator('button')
    const count = await buttons.count()
    expect(count).toBeGreaterThan(0)
    for (let i = 0; i < count; i++) {
      const box = await buttons.nth(i).boundingBox()
      expect(box).not.toBeNull()
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }
  })

  test('screenshots across all device classes — default (Active) tab', async ({ page }) => {
    await loginViaApi(page, SEED_ADMIN_EMAIL)
    await page.goto('/projects')
    await expect(page.getByTestId('projects-list')).toBeVisible()

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      await page.waitForTimeout(100)
      await page.screenshot({
        path: `test-results/project-status-filter-active-${width}.png`,
        fullPage: false,
      })
    }
  })
})
