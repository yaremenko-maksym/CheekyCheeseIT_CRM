/**
 * drop-archive-real.spec.ts — task-expand-drop-e2e-coverage (AC1).
 *
 * REAL-API coverage of the drop-team archive flow. Round-2 user testing
 * exposed that the legacy mock-based specs (`drop-archive-cascade.spec.ts`)
 * never noticed the backend bug where archiving a drop-team didn't
 * archive the DROP user (fixed in PR #63 by routing
 * `TeamsController.archive` through `archiveDropTeam` for `type='DROP'`).
 *
 * This spec hits the *live* backend via the helpers in `fixtures.ts`:
 *   - `loginViaApi(SEED_ADMIN_EMAIL)` plants a real JWT cookie
 *   - `createDropViaAPI` POSTs to /api/users/drops to provision a drop +
 *     drop-team atomically
 *   - `addSeniorToDropTeamViaAPI` attaches a seed SENIOR to the drop-team
 *   - The «Архівувати» button on `/team/<id>` is clicked
 *   - The shared archive dialog (`ArchiveConfirmDialog` in
 *     `components/archive/`) shows DROP-specific copy: title «Архівувати
 *     команду дропа», impact text contains «дроп», confirm-input prompt
 *     asks for the *drop name* (not the senior name)
 *   - After submit, real-API assertions verify:
 *       * team.archivedAt is set
 *       * drop user.archivedAt is set
 *       * senior user.archivedAt is *null* (detach, not archive)
 *       * senior's team_members.leftAt is set (he's been removed)
 *       * any drop-projects are CLOSED + archived
 *
 * Cleanup: each test calls `cleanupDropViaAPI` to roll the drop user back
 * to archived state (idempotent — works whether the UI archived it or not).
 */

import { test, expect } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import {
  SEED_ADMIN_EMAIL,
  SEED_EMAILS,
  loginViaApi,
  createDropViaAPI,
  addSeniorToDropTeamViaAPI,
  cleanupDropViaAPI,
  getTeamViaAPI,
  getTeamAuditLogViaAPI,
  getUserViaAPI,
  getDropProjectsViaAPI,
} from './fixtures'

// Each helper test gets a unique email/displayName suffix so reruns don't
// 409 on duplicate-email from earlier test runs that crashed before cleanup.
function uniqueSuffix(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
}

test.describe('Drop-team archive — real-API (AC1)', () => {
  test('ADMIN archives a drop-team with a seed senior; cascade is correct end-to-end', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-ac1-cascade-${suffix}@cheekycheese.dev`
    const dropDisplayName = `Drop AC1 Cascade ${suffix}`

    // Step 1: login as ADMIN via dev-login (real JWT cookie).
    await loginViaApi(page, SEED_ADMIN_EMAIL)

    // Step 2: provision the drop + drop-team via the real endpoint.
    const { dropId, teamId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: dropDisplayName,
    })

    let cleanedUp = false
    try {
      // Step 3: attach a seed SENIOR to the drop-team so the cascade has
      // a real detach to perform.
      const { seniorId } = await addSeniorToDropTeamViaAPI(page, teamId, {
        seniorEmail: SEED_EMAILS.seniorB,
      })

      // Step 4: navigate to the drop-team detail and click Архівувати.
      await page.goto(`/team/${teamId}`)
      await page.getByTestId('team-actions').click()
      const archiveBtn = page.getByTestId('team-archive-button')
      await expect(archiveBtn).toBeVisible({ timeout: 10_000 })
      await archiveBtn.click()

      // Step 5: assert the dialog uses drop-specific copy.
      // Title: «Архівувати команду дропа» (drop variant of TITLES.team,
      // ArchiveConfirmDialog.tsx `isDropTeam` branch) — catalog text (COPY-H-2/CI-1).
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible({ timeout: 8_000 })
      const uk = await loadMessages('uk')
      await expect(dialog.getByText(assertInCatalog(uk, 'Архівувати команду дропа'))).toBeVisible()
      // Impact text must mention «дроп» — round-2 backend wording.
      // Scoped to the dialog so the team-detail headline (which also says
      // «дроп») doesn't bleed into the assertion.
      await expect(dialog.getByText(/дроп/i).first()).toBeVisible()

      // Confirm-input prompt: «введіть ім’я дропа: <dropDisplayName>».
      // The dialog renders `<strong>` containing the expected drop name —
      // assertion gates on the visible strong text matching the drop.
      //
      // Backlog item 139: a bare `dialog.getByText(dropDisplayName)` is a
      // strict-mode violation (>1 match) — `createDropViaAPI` names the team
      // `Команда ${displayName}` (teams.service.ts), so the impact
      // paragraph's `<strong>{impact.teamName}</strong>` (line above the
      // confirm prompt in ArchiveConfirmDialog.tsx) ALSO contains
      // `dropDisplayName` as a substring, on top of the impact paragraph's
      // own `<strong>{dropName}</strong>` and the confirm prompt's
      // `<strong>{expected}</strong>`. Scope to the confirm-prompt sentence
      // specifically, which is unique in the dialog.
      const confirmPrompt = dialog.getByText(/Для підтвердження введіть/i)
      await expect(confirmPrompt).toBeVisible()
      await expect(confirmPrompt).toContainText(dropDisplayName)

      // Step 6: type the drop name to enable submit, then submit.
      const input = page.getByTestId('archive-confirm-input')
      await expect(input).toBeVisible()
      await input.fill(dropDisplayName)

      const submit = page.getByTestId('archive-confirm-submit')
      await expect(submit).toBeEnabled()

      // Wait for the DELETE request to complete so the assertions below
      // run after the transaction is committed.
      const deleteReq = page.waitForResponse(
        (resp) =>
          resp.url().endsWith(`/api/teams/${teamId}`) && resp.request().method() === 'DELETE',
      )
      await submit.click()
      const response = await deleteReq
      expect(response.status()).toBeLessThan(400)

      // Step 7: real-API assertions on the cascade.
      const team = await getTeamViaAPI(page, teamId)
      expect(team.archivedAt).not.toBeNull()

      const drop = await getUserViaAPI(page, dropId)
      expect(drop.archivedAt).not.toBeNull()

      const senior = await getUserViaAPI(page, seniorId)
      expect(senior.archivedAt).toBeNull()

      // Senior's team_members row must have leftAt set (detached).
      //
      // Backlog item 139: `TeamsService.mapDropTeam` (security-review PR
      // #541 round 3) filters `members` to ACTIVE rows only
      // (`leftAt === null`) for drop-teams — a detached member is NEVER
      // returned by `GET /api/teams/:id`, at any point, not just after this
      // specific archive. The comment this replaced ("archived team
      // responses include all historic members with leftAt set") was true
      // of the legacy SENIOR-team `mapTeam` branch but never of
      // `mapDropTeam` — this file predates (or never re-verified against)
      // that split. Two independent, correct signals instead: (a) the
      // senior is no longer an ACTIVE member (absent from `team.members`),
      // and (b) the audit trail `archiveDropTeam` writes proves the
      // specific detach happened (`action: 'team_member_removed'`,
      // `changes.userId.before` = the senior, `changes.role.before` =
      // 'SENIOR') — the closest observable equivalent of "leftAt got set".
      expect(team.members.find((m) => m.userId === seniorId)).toBeUndefined()

      const auditLog = await getTeamAuditLogViaAPI(page, teamId)
      const detachEntry = auditLog.find(
        (e) => e.action === 'team_member_removed' && e.changes['userId']?.before === seniorId,
      )
      expect(detachEntry).toBeTruthy()
      expect(detachEntry!.changes['role']?.before).toBe('SENIOR')
      expect(detachEntry!.changes['userId']?.after).toBeNull()

      // Drop projects (if any) — verify they're archived. Fresh drops have
      // zero projects by default so this is a no-op safety net.
      const dropProjects = await getDropProjectsViaAPI(page, dropId)
      for (const p of dropProjects) {
        expect(p.archivedAt).not.toBeNull()
      }

      cleanedUp = true // archive succeeded — drop is already archived.
    } finally {
      // Idempotent fallback cleanup: if the flow died mid-test the drop is
      // still active and would block reruns via the duplicate-email guard.
      if (!cleanedUp) {
        await cleanupDropViaAPI(page, dropId)
      }
    }
  })

  test('ADMIN archives a vacant drop-team (no senior); team + drop both archived', async ({
    page,
  }) => {
    const suffix = uniqueSuffix()
    const dropEmail = `drop-ac1-vacant-${suffix}@cheekycheese.dev`
    const dropDisplayName = `Drop AC1 Vacant ${suffix}`

    await loginViaApi(page, SEED_ADMIN_EMAIL)
    const { dropId, teamId } = await createDropViaAPI(page, {
      email: dropEmail,
      displayName: dropDisplayName,
    })

    let cleanedUp = false
    try {
      await page.goto(`/team/${teamId}`)
      await page.getByTestId('team-actions').click()
      await page.getByTestId('team-archive-button').click()

      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible({ timeout: 8_000 })
      // Drop wording surfaces even when no senior is attached.
      const uk = await loadMessages('uk')
      await expect(dialog.getByText(assertInCatalog(uk, 'Архівувати команду дропа'))).toBeVisible()

      await page.getByTestId('archive-confirm-input').fill(dropDisplayName)
      const deleteReq = page.waitForResponse(
        (resp) =>
          resp.url().endsWith(`/api/teams/${teamId}`) && resp.request().method() === 'DELETE',
      )
      await page.getByTestId('archive-confirm-submit').click()
      await deleteReq

      const team = await getTeamViaAPI(page, teamId)
      expect(team.archivedAt).not.toBeNull()
      const drop = await getUserViaAPI(page, dropId)
      expect(drop.archivedAt).not.toBeNull()

      cleanedUp = true
    } finally {
      if (!cleanedUp) {
        await cleanupDropViaAPI(page, dropId)
      }
    }
  })
})
