/**
 * Redesigned Interviews screen, phone layout (<1024 px) — Chromium at 375 px and WebKit iPhone 15.
 *
 * Mocked API (`mockAuthAs` + the stateful `mockBoard`), no live database. Covers the stage chips
 * and the list, a move from the row's «Дії» menu with undo, the teamless SENIOR screen, and
 * linking an unmatched recording to an interview. The desktop board is `interviews-v2.spec.ts`.
 */
import type { Page } from '@playwright/test'
import { test, expect, mockAuthAs, API_RE, INTERVIEWS, USERS } from './fixtures'
import { mockBoard } from './fixtures/interviews-board'
import { jsonValid, noContent } from './fixtures/route-helpers'
import { interviewSchema } from '../../../packages/shared/src/schemas/interviews'
import { meetingRecorderUnmatchedRecordingSchema } from '../../../packages/shared/src/schemas/meeting-recorder'
import { teamSchema } from '../../../packages/shared/src/schemas/teams'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})
const L = (text: string) => assertInCatalog(uk, text)

test.beforeEach(async ({ page }, info) => {
  // webkit-iphone brings its own iPhone 15 viewport; Chromium is a desktop device by default
  if (info.project.name === 'chromium') await page.setViewportSize({ width: 375, height: 812 })
})

function chips(page: Page) {
  return page.getByRole('radiogroup', { name: L('Стадія') })
}
function chip(page: Page, label: string) {
  return chips(page).getByRole('radio', { name: new RegExp(`^${L(label)} \\d+$`) })
}

test.describe('Interviews v2 — phone', () => {
  test('stage chips pick the list: the first stage with cards is checked, a tap switches', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.senior)
    await mockBoard(page)
    await page.goto('/interviews')

    await expect(page.getByRole('heading', { level: 1, name: L('Співбесіди') })).toBeVisible()
    await expect(chip(page, 'HR-скринінг')).toHaveAttribute('aria-checked', 'true')
    await expect(chip(page, 'HR-скринінг')).toHaveAccessibleName(`${L('HR-скринінг')} 1`)
    await expect(page.getByText('Acme Corp', { exact: true })).toBeVisible()
    await expect(page.getByText('Beta Startup', { exact: true })).toHaveCount(0)
    // the desktop board is not rendered on a phone
    await expect(page.getByRole('list', { name: L('Стадії') })).toHaveCount(0)

    await chip(page, 'Технічна').click()
    await expect(chip(page, 'Технічна')).toHaveAttribute('aria-checked', 'true')
    await expect(chip(page, 'HR-скринінг')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByText('Beta Startup', { exact: true })).toBeVisible()
    await expect(page.getByText('Acme Corp', { exact: true })).toHaveCount(0)

    await chip(page, 'Відмова').click()
    await expect(page.getByText(L('На цій стадії немає співбесід'))).toBeVisible()
  })

  test('a row «Дії» menu moves the interview; the snackbar undo brings it back', async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.senior)
    const board = await mockBoard(page)
    await page.goto('/interviews')
    await expect(page.getByText('Acme Corp', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: L('Дії: title').replace('title', 'Acme Corp') }).click()
    await page.getByRole('menuitem', { name: L('Перемістити') }).click()
    const picker = page.getByRole('dialog', { name: L('Перемістити на стадію') })
    await picker.getByRole('button', { name: L('Англійська'), exact: true }).click()

    // its row left this list, so the focus goes to the page heading, not to the page body
    await expect(page.getByRole('heading', { level: 1, name: L('Співбесіди') })).toBeFocused()
    await expect(page.getByText('Acme Corp', { exact: true })).toHaveCount(0)
    await expect(chip(page, 'Англійська')).toHaveAccessibleName(`${L('Англійська')} 1`)
    // polled: the list changes before the request reaches the mock
    await expect
      .poll(() => board.moves)
      .toEqual([{ id: INTERVIEWS[0]!.id, body: { stage: 'ENGLISH_CHECK', position: 0 } }])

    const toast = page
      .getByRole('status')
      .filter({ hasText: L('Перенесено на стадію «label»').replace('label', L('Англійська')) })
    await toast.getByRole('button', { name: L('Скасувати') }).click()
    await expect(page.getByText('Acme Corp', { exact: true })).toBeVisible()
    await expect(chip(page, 'HR-скринінг')).toHaveAccessibleName(`${L('HR-скринінг')} 1`)
    await expect
      .poll(() => board.moves[1])
      .toEqual({ id: INTERVIEWS[0]!.id, body: { stage: 'HR_SCREEN', position: 0 } })
  })

  test('a teamless SENIOR gets the team screen, not an empty board', async ({ page }) => {
    await mockAuthAs(page, USERS.seniorOrphan)
    await page.route(new RegExp(`${API_RE}/teams(\\?.*)?$`), (r) =>
      jsonValid(r, teamSchema.array(), []),
    )
    await page.goto('/interviews')

    const empty = page.getByTestId('interviews-teamless-empty-state')
    await expect(empty).toBeVisible()
    await expect(empty).toContainText(L('У вас немає активної команди'))
    await expect(chips(page)).toHaveCount(0)
    await empty.getByRole('button', { name: L('Створити або обрати команду') }).click()
    await expect(page.getByTestId('rejoin-team-dialog')).toBeVisible()
  })

  test('ADMIN links an unmatched recording to an interview', async ({ page }) => {
    await mockAuthAs(page, USERS.admin)
    const recordingId = '22222222-2222-4222-8222-222222222222'
    let unmatched = [
      {
        id: recordingId,
        interviewId: null,
        connectionId: '11111111-1111-4111-8111-111111111111',
        externalRecordingId: 'recording-external-1',
        revision: 2,
        title: 'Acme technical interview',
        startedAt: '2026-10-07T17:00:00.000Z',
        endedAt: '2026-10-07T17:42:00.000Z',
        durationMs: 2_520_000,
        provider: 'google-meet',
        meetingId: 'abc-defg-hij',
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        stageAtLink: null,
        matchedBy: 'unmatched',
        readiness: { complete: true, release: 'complete', pending: [] },
        linkedByUserId: null,
        linkedAt: null,
        lastEventAt: '2026-10-07T17:43:00.000Z',
        createdAt: '2026-10-07T17:43:00.000Z',
        updatedAt: '2026-10-07T17:43:00.000Z',
      },
    ]
    let linkBody: unknown = null
    await page.route(new RegExp(`${API_RE}/interview-recordings/unmatched$`), (r) =>
      jsonValid(r, meetingRecorderUnmatchedRecordingSchema.array(), unmatched),
    )
    await page.route(
      (url) => url.pathname.endsWith('/interviews') && url.searchParams.has('seniorId'),
      (r) => jsonValid(r, interviewSchema.array(), [INTERVIEWS[0]]),
    )
    await page.route(new RegExp(`${API_RE}/interview-recordings/${recordingId}/link$`), (r) => {
      linkBody = r.request().postDataJSON()
      unmatched = []
      return noContent(r, 200) // the API returns the recording; the web app ignores the body
    })

    await page.goto('/interviews/unmatched')
    await expect(page.getByText('Acme technical interview')).toBeVisible()
    await page.getByRole('button', { name: L('Прив’язати'), exact: true }).click()
    const dialog = page.getByRole('dialog', { name: L('Прив’язати запис до співбесіди') })
    await dialog.getByLabel(L('Сеньйор')).selectOption({ label: USERS.senior.displayName })
    await dialog.getByRole('radio', { name: /Acme Corp/ }).click()
    await dialog.getByRole('button', { name: L('Прив’язати'), exact: true }).click()

    await expect(page.getByText(L('Неприв’язаних записів немає'))).toBeVisible()
    expect(linkBody).toMatchObject({ interviewId: INTERVIEWS[0]!.id })
  })
})
