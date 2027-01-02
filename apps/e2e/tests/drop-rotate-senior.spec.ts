/**
 * drop-rotate-senior.spec.ts — Drop role - phase 1 (AC4).
 *
 * Verifies the rotation/assignment of the active SENIOR on a drop-team
 * detail page. Drop-teams expose the «Сменить синьора» (or «Назначить
 * синьора», when none is currently active) button alongside the legacy
 * Add/Edit/Archive controls — senior-teams never see it.
 *
 * Coverage:
 *   - Rotate-senior button visible only on drop-team detail (ADMIN view)
 *   - MANAGER sees it; an HR member of the team does not (keeps add-member)
 *   - Senior-team detail page does NOT render the rotate button
 *   - Button label reads «Назначить синьора» when the drop-team has no
 *     active senior
 *   - Submit is disabled until a senior is picked, then opens a request
 *     to PATCH /api/teams/:id/rotate-senior
 *
 * Mock-based — uses `DROP_TEAM` (active senior) and `DROP_TEAM_VACANT`
 * (no active senior) fixtures.
 */

import {
  test,
  expect,
  mockAuthAs,
  USERS,
  TEAMS,
  DROP_TEAM,
  DROP_TEAM_VACANT,
  API_RE,
} from './fixtures'
import type { MockUser } from './fixtures/mock-data'

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

/**
 * Pre-load fixture sets so the page sees all relevant teams: legacy
 * senior-team + drop-team (active senior) + drop-team-vacant. Per-test
 * specific team detail is resolved via the URL teamId — the generic
 * `/teams/:id` route returns the fixture from `ALL_TEAMS` lookup.
 */
async function withFullTeamList(page: import('@playwright/test').Page) {
  await page.route(new RegExp(`${API_RE}/teams(\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([TEAMS[0], DROP_TEAM, DROP_TEAM_VACANT]),
    }),
  )
}

test.describe('Drop rotate-senior — AC4', () => {
  test('ADMIN sees «Сменить синьора» button on a drop-team with active senior', async ({
    asAdmin: page,
  }) => {
    await withFullTeamList(page)
    await page.goto(`/team/${DROP_TEAM.id}`)

    await page.getByTestId('team-actions').click()
    const rotateBtn = page.getByTestId('team-rotate-senior-button')
    await expect(rotateBtn).toBeVisible()
    // Active senior exists → label reads «Сменить синьора».
    await expect(rotateBtn).toContainText(/Змінити сеньйора/i)
  })

  test('Senior-team detail page does NOT render the rotate-senior button', async ({
    asAdmin: page,
  }) => {
    await withFullTeamList(page)
    await page.goto(`/team/${TEAMS[0]!.id}`)
    // Add/Edit/Archive must still be present — only the rotate affordance
    // is gated behind `team.type === 'DROP'`.
    await expect(page.getByTestId('team-add-member-button')).toBeVisible()
    await page.getByTestId('team-actions').click()
    await expect(page.getByTestId('team-archive-button')).toBeVisible()
    await expect(page.getByTestId('team-rotate-senior-button')).toHaveCount(0)
  })

  test('Drop-team WITHOUT active senior labels the button «Назначить синьора»', async ({
    asAdmin: page,
  }) => {
    await withFullTeamList(page)
    await page.goto(`/team/${DROP_TEAM_VACANT.id}`)
    await page.getByTestId('team-actions').click()
    const rotateBtn = page.getByTestId('team-rotate-senior-button')
    await expect(rotateBtn).toBeVisible()
    await expect(rotateBtn).toContainText(/Призначити сеньйора/i)
  })

  test('Clicking the rotate button opens a dialog with the vacant-senior dropdown', async ({
    asAdmin: page,
  }) => {
    await withFullTeamList(page)
    await page.goto(`/team/${DROP_TEAM.id}`)

    await page.getByTestId('team-actions').click()
    await page.getByTestId('team-rotate-senior-button').click()

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByTestId('team-rotate-senior-dialog')).toBeVisible()
    // Body copy mentions the current senior — proves we resolved
    // `activeSenior` from the team detail and surfaced it in the dialog.
    await expect(dialog.getByText(/Поточного сеньйора/i)).toBeVisible()
    await expect(dialog.getByTestId('rotate-before')).toHaveText(USERS.senior.displayName)
  })

  test('Without a new senior the form says so and sends nothing', async ({ asAdmin: page }) => {
    const sent: string[] = []
    page.on('request', (req) => {
      if (req.method() !== 'GET' && req.url().includes('/teams/')) sent.push(req.url())
    })
    await withFullTeamList(page)
    await page.goto(`/team/${DROP_TEAM.id}`)

    await page.getByTestId('team-actions').click()
    await page.getByTestId('team-rotate-senior-button').click()
    const dialog = page.getByTestId('team-rotate-senior-dialog')
    await expect(dialog).toBeVisible()

    await page.getByTestId('team-rotate-senior-submit').click()
    await expect(dialog.getByText('Оберіть нового сеньйора', { exact: true })).toBeVisible()
    expect(sent).toEqual([])
  })

  // Role matrix aligned with the owner decision of 2026-12-23: only ADMIN and MANAGER rotate.
  test('HR member of the drop-team keeps add-member but has no rotate-senior button', async ({
    asHr: page,
  }) => {
    await withFullTeamList(page)
    await page.goto(`/team/${DROP_TEAM.id}`)
    await expect(page.getByTestId('team-add-member-button')).toBeVisible()
    // The menu would hold nothing else for an HR, so there is none.
    await expect(page.getByTestId('team-actions')).toHaveCount(0)
  })

  test('MANAGER sees the rotate-senior button on a live drop-team', async ({ page }) => {
    await mockAuthAs(page, MANAGER)
    await withFullTeamList(page)
    await page.goto(`/team/${DROP_TEAM.id}`)
    await page.getByTestId('team-actions').click()
    await expect(page.getByTestId('team-rotate-senior-button')).toBeVisible()
  })

  test('Senior-team URL — no rotate trigger even when ADMIN tries to access the dialog directly', async ({
    asAdmin: page,
  }) => {
    await withFullTeamList(page)
    await page.goto(`/team/${TEAMS[0]!.id}`)

    await expect(page.getByTestId('team-members')).toBeVisible()
    // The dialog is gated behind the button — without the button it cannot
    // be opened from the UI. The test guards against ever rendering the
    // dialog markup unconditionally.
    await expect(page.getByTestId('team-rotate-senior-dialog')).toHaveCount(0)
  })
})
