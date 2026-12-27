import { test, expect, USERS, mockAuthAs, API_RE } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { loadMessages, assertInCatalog } from '../../../fixtures/catalog'
import { jsonValid } from '../../fixtures/route-helpers'
import { buildAdminViewingUser } from '../../fixtures/view-builders'
import { archiveImpactSchema } from '../../../../../packages/shared/src/schemas/projects'
import { userWithPermissionsResponseSchema } from '../../../../../packages/shared/src/schemas/users'
import {
  answerUsersList,
  fillPerson,
  openCreateForm,
  pickRole,
  SECOND_HR,
  toStep,
  withSecondHr,
} from '../../fixtures/user-form'
import { answerable } from '../../fixtures/question'

/**
 * E2E for /users PR 2 refactor:
 *  - Roomy carded row layout (variant C-v2): 64px | 3fr | 1.4fr grid
 *  - Hover reveals leading actions (opacity transition)
 *  - Whole row clickable to profile; edit/archive icons stopPropagation
 *  - Sort headers use ChevronUp/Down with active color
 *  - Sectioned dialogs (Identity / Contacts / Profession / Finance / Team)
 *  - Create / Edit SENIOR: HR multiselect, no retired-role picker
 *  - Edit JUNIOR shows read-only projects + link to /projects
 *  - ArchiveConfirmDialog with role-specific warnings + name confirmation
 *  - Toggle «Показать архивных» with URL state
 *  - Archived rows: opacity-50 + badge + Restore button
 */

test.describe('Users page refactor (PR 2)', () => {
  test.describe('Roomy C-v2 layout', () => {
    test('renders users-list with row test ids', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await expect(page.getByTestId('users-list')).toBeVisible()
      await expect(page.getByTestId(`user-row-${USERS.senior.id}`)).toBeVisible()
      await expect(page.getByTestId(`user-row-${USERS.junior.id}`)).toBeVisible()
    })

    test('row contains user info + relative date', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const row = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(row).toBeVisible()
      // Display name visible
      await expect(row.getByText('Senior Dev')).toBeVisible()
      // Email visible in row meta
      await expect(row.getByText('senior@cheekycheese.dev')).toBeVisible()
      // Role badge
      const uk = await loadMessages('uk')
      await expect(row.getByText(assertInCatalog(uk, 'Сеньйор'))).toBeVisible()
    })

    test('a SENIOR row renders role chips as individual pills, never the stack', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      const row = page.getByTestId(`user-row-${USERS.senior.id}`)
      // A SENIOR is described by its technical roles; the stack column is for the other
      // roles, and this fixture's stale `techStack` must not surface. One chip per role,
      // not a single bracket-wrapped string — the stringified-array bug this test was
      // written for. The stack side of that guard lives in UserRow.test.tsx, which
      // asserts each pill of a JUNIOR's stack on its own.
      // The first role is named in the row; «+1» names the one that does not fit.
      const uk = await loadMessages('uk')
      const backend = assertInCatalog(uk, 'Бекенд-розробник')
      const frontend = assertInCatalog(uk, 'Фронтенд-розробник')
      await expect(row.getByTestId('user-chip')).toHaveText([backend])
      await expect(
        row.getByRole('button', { name: `Ще 1: ${frontend}`, exact: true }),
      ).toBeVisible()
      await expect(row.getByText('TypeScript', { exact: true })).toHaveCount(0)
    })

    test('self-row marked with "Вы" label', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const row = page.getByTestId(`user-row-${USERS.admin.id}`)
      await expect(row.getByText('Ви', { exact: true })).toBeVisible()
    })

    test('archive button is disabled on own row (cannot archive self)', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.admin.id}`).click()
      const button = page.getByTestId(`user-row-archive-${USERS.admin.id}`)
      await expect(button).toBeDisabled()
    })

    test('clicking row navigates to profile', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const row = page.getByTestId(`user-row-${USERS.senior.id}`)
      // The row uses an opacity transition (hover-reveal pattern): clicking
      // during the CSS transition can race the React onClick navigation
      // handler and leave the URL unchanged. Ensure the row is fully visible
      // and in the viewport before dispatching the click.
      // Promise.all ties the waitForURL to the click atomically so Playwright
      // awaits the navigation rather than racing a separate toHaveURL assert.
      // (No explicit scrollIntoViewIfNeeded: the list re-mounts once its data settles, which
      // detached the row mid-call — "Element is not attached to the DOM", ~1 run in 8.
      // `click()` re-resolves the locator and scrolls by itself.)
      await expect(row).toBeVisible()
      await Promise.all([
        page.waitForURL(new RegExp(`/profile/${USERS.senior.id}`)),
        row.getByText('Senior Dev').click(),
      ])
    })

    test('clicking edit icon does NOT navigate (stopPropagation)', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const editBtn = page.getByTestId(`user-row-edit-${USERS.senior.id}`)
      await editBtn.click()
      // Stays on /users
      await expect(page).toHaveURL(/\/users$|\/users\?/)
      // Edit dialog opened
      await expect(page.getByTestId('user-dialog')).toBeVisible()
    })

    test('clicking archive icon does NOT navigate (stopPropagation)', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      const archiveBtn = page.getByTestId(`user-row-archive-${USERS.senior.id}`)
      await archiveBtn.click()
      await expect(page).toHaveURL(/\/users$|\/users\?/)
      // Archive dialog opened
      await expect(page.getByTestId('archive-confirm-dialog')).toBeVisible()
    })
  })

  // ut-18: sort relocated from column headers to filter bar.
  test.describe('Sort indicators', () => {
    test('direction toggle: asc → desc → asc', async ({ asAdmin: page }) => {
      await page.goto('/users')
      // The desktop table sorts from its column headers; the direction is the header's `aria-sort`.
      const header = page.getByRole('columnheader', { name: 'Користувач' })
      const dir = header.getByRole('button')
      // Default direction is asc.
      await expect(header).toHaveAttribute('aria-sort', 'ascending')
      // Click → desc
      await dir.click()
      await expect(header).toHaveAttribute('aria-sort', 'descending')
      // Click again → asc
      await dir.click()
      await expect(header).toHaveAttribute('aria-sort', 'ascending')
    })

    test('changing sort key in dropdown updates selection', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const uk = await loadMessages('uk')
      // The sort key is the column header that carries `aria-sort`.
      const role = page.getByRole('columnheader', { name: assertInCatalog(uk, 'Роль') })
      await role.getByRole('button').click()
      await expect(role).toHaveAttribute('aria-sort', 'ascending')
      await expect(page.getByRole('columnheader', { name: 'Користувач' })).toHaveAttribute(
        'aria-sort',
        'none',
      )
    })
  })

  test.describe('Sectioned dialogs', () => {
    test('Create dialog shows its sections step by step', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      await openCreateForm(page)
      const dialog = page.getByTestId('user-dialog')
      await expect(dialog).toBeVisible()
      const section = (title: string) =>
        dialog.getByRole('heading', { level: 3, name: assertInCatalog(uk, title), exact: true })
      await expect(section('Контакти')).toBeVisible()
      await fillPerson(page)
      await toStep(page, 2)
      await expect(section('Професія')).toBeVisible()
      // "Команда" is only there for SENIOR/JUNIOR. Default role is JUNIOR.
      await expect(section('Команда')).toBeVisible()
      await toStep(page, 3)
      await expect(section('Фінанси')).toBeVisible()
      await expect(section('Реквізити для виплат')).toBeVisible()
      await expect(section('Дані для контракту')).toBeVisible()
    })

    test('Edit dialog email is editable and shows OAuth warning on save (ut-9)', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
      const emailInput = page.getByTestId('user-dialog-email')
      // Email input is rendered (ut-9 made it editable) and pre-filled with the
      // current value.
      await expect(emailInput).toBeVisible()
      await expect(emailInput).toHaveValue('senior@cheekycheese.dev')
      // A new address is confirmed before the save (it may break his Google sign-in).
      await expect(emailInput).toBeEnabled()
      await emailInput.fill('senior-changed@cheekycheese.dev')
      await page.getByTestId('user-dialog-submit').click()
      await expect(page.getByTestId('email-change-warning')).toBeVisible()
      // Not confirmed: the address does not wait in the form for a later save.
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('email-change-warning')).toHaveCount(0)
      await expect(emailInput).toHaveValue('senior@cheekycheese.dev')
    })

    test('Create SENIOR shows the HR multiselect (ut-16)', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      await openCreateForm(page)
      // Switch role to SENIOR
      await pickRole(page, assertInCatalog(uk, 'Сеньйор'))
      // ut-16: container test-id preserved for both Create and Edit.
      await expect(page.getByTestId('user-dialog-hr-multiselect')).toBeVisible()
    })

    test('Edit SENIOR keeps HR editable', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
      await expect(page.getByTestId('user-dialog-hr-multiselect')).toBeVisible()
    })

    // PR #1571 (CR5-L-1): `hrIds` is sent only when the selection changed. The fixture's one HR is
    // already on the senior's team (a locked chip), so an untouched submit omits it; the changed case
    // is covered by `payloads.edit-team.test.ts`.
    test('Edit SENIOR PATCH omits unchanged hrIds and accountantId', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.senior.id}`).click()
      // Wait for the seed from the team data, so "unchanged" is measured against the seeded team.
      await expect(page.getByTestId(`user-dialog-hr-chip-${USERS.hr.id}`)).toBeVisible()

      const patchReq = page.waitForRequest(
        (req) => req.url().includes(`/api/users/${USERS.senior.id}`) && req.method() === 'PATCH',
      )
      await page.getByTestId('user-dialog-submit').click()
      const req = await patchReq
      const body = JSON.parse(req.postData() ?? '{}') as Record<string, unknown>
      expect(body).not.toHaveProperty('hrIds')
      expect(body).not.toHaveProperty('accountantId')
    })

    test('Edit JUNIOR shows read-only projects + manage link', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-edit-${USERS.junior.id}`).click()
      // JUNIOR Edit shows read-only project list
      const projects = page.getByTestId('user-dialog-junior-projects')
      // May be empty since fixtures have minimal project data. Asserted as
      // "every rendered row is visible" rather than `if (count > 0) expect(
      // visible)` (task-lint-teeth): the branch form checked nothing at all on
      // the empty path, while this holds on both — and a present-but-hidden
      // list, the actual defect worth catching, still fails.
      const projectsCount = await projects.count()
      expect(await projects.filter({ visible: true }).count()).toBe(projectsCount)
      // Link to /projects always present
      await expect(
        page.getByRole('dialog').getByRole('link', { name: /Керувати в розділі «Проєкти»/ }),
      ).toBeVisible()
    })
  })

  test.describe('Archive flow', () => {
    test('Archive JUNIOR shows warning with projectsCount + name confirmation', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.junior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.junior.id}`).click()
      const dlg = page.getByTestId('archive-confirm-dialog')
      await expect(dlg).toBeVisible()
      // Warning text variant for JUNIOR
      await expect(dlg.getByTestId('archive-warning-junior')).toBeVisible()
      // Confirm button disabled until exact name match
      const submit = page.getByTestId('archive-confirm-submit')
      await expect(submit).toBeDisabled()
      // Type name
      await page.getByTestId('archive-confirm-name-input').fill('Junior Dev')
      await expect(submit).toBeEnabled()
    })

    test('Archive SENIOR warning mentions team + projects (pair)', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.senior.id}`).click()
      const warning = page.getByTestId('archive-warning-senior')
      await expect(warning).toBeVisible()
      await expect(warning).toContainText(/Alpha Team/i)
      await expect(warning).toContainText(/пов.язана пара/i)
    })

    test('Archive HR warning mentions teams count', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.hr.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.hr.id}`).click()
      await expect(page.getByTestId('archive-warning-hr')).toBeVisible()
    })

    test('Archive submit sends DELETE request', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.junior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.junior.id}`).click()
      await page.getByTestId('archive-confirm-name-input').fill('Junior Dev')

      const deleteReq = page.waitForRequest(
        (req) => req.url().includes(`/api/users/${USERS.junior.id}`) && req.method() === 'DELETE',
      )
      await page.getByTestId('archive-confirm-submit').click()
      expect((await deleteReq).method()).toBe('DELETE')
    })

    test('Enter in name input submits when name matches', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId(`user-row-menu-${USERS.junior.id}`).click()
      await page.getByTestId(`user-row-archive-${USERS.junior.id}`).click()
      const input = page.getByTestId('archive-confirm-name-input')
      await input.fill('Junior Dev')
      const deleteReq = page.waitForRequest(
        (req) => req.url().includes(`/api/users/${USERS.junior.id}`) && req.method() === 'DELETE',
      )
      await input.press('Enter')
      expect((await deleteReq).method()).toBe('DELETE')
    })
  })

  // Optional USERS_SCREENSHOTS_DIR saves the confirm, its pending state and the snackbar per width.
  test.describe('Plain archive with undo', () => {
    const phone = (width: number) => width < 640
    const openConfirm = async (page: Page, width: number, user: { id: string }) => {
      if (phone(width)) {
        // The phone row opens its actions by a long press; the context-menu gesture is the same.
        await page.getByTestId(`user-row-${user.id}`).click({ button: 'right' })
        await page.getByRole('button', { name: 'Архівувати' }).click()
      } else {
        await page.getByTestId(`user-row-menu-${user.id}`).click()
        await page.getByTestId(`user-row-archive-${user.id}`).click()
      }
      // Under 640 px the confirm is a bottom sheet (users.md §2.9).
      const dialog = phone(width)
        ? page.getByRole('alertdialog', { name: 'Архівувати', exact: true })
        : page.getByTestId('archive-confirm-dialog')
      await expect(dialog).toBeVisible()
      if (phone(width)) await expect(dialog).toHaveAttribute('data-presentation', 'bottom')
      await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      return dialog
    }

    for (const width of [320, 375, 1280, 1440]) {
      test(`the confirm keeps its size while pending, then one undo restores (${width})`, async ({
        asAdmin: page,
      }) => {
        await page.setViewportSize({ width, height: phone(width) ? 812 : 900 })
        const shot = async (name: string) => {
          const dir = process.env['USERS_SCREENSHOTS_DIR']
          if (dir) await page.screenshot({ path: `${dir}/${name}-${width}.png` })
        }
        const uk = await loadMessages('uk')
        await page.route(new RegExp(`${API_RE}/users/${USERS.hr.id}/archive-impact$`), (r) =>
          jsonValid(r, archiveImpactSchema, {
            type: 'user',
            role: 'HR',
            teamsCount: 0,
            pendingTransactions: [],
          }),
        )
        let finishDelete: () => void = () => {}
        // Made before the request: an answer allowed early must not be lost.
        const allowed = new Promise<void>((resolve) => (finishDelete = resolve))
        const deletes: string[] = []
        const restores: string[] = []
        await page.route(new RegExp(`${API_RE}/users/${USERS.hr.id}$`), async (r) => {
          if (r.request().method() !== 'DELETE') return r.fallback()
          deletes.push(r.request().url())
          await allowed
          // Raw: the API answers with the `users` row, which no @crm/shared schema covers.
          return r.fulfill({ json: {} })
        })
        page.on('request', (r) => {
          if (r.url().endsWith(`/users/${USERS.hr.id}/unarchive`)) restores.push(r.url())
        })

        await page.goto('/users')
        const dialog = await openConfirm(page, width, USERS.hr)
        await expect(page.getByTestId('archive-plain-confirm')).toBeVisible()
        await expect(page.getByTestId('archive-confirm-name-input')).toHaveCount(0)
        const submit = page.getByTestId('archive-confirm-submit')
        const boxes = async () => [await dialog.boundingBox(), await submit.boundingBox()]
        const before = await boxes()
        await shot('archive-confirm')

        await answerable(page)
        await submit.click()
        await expect(submit).toHaveAttribute('aria-busy', 'true')
        await expect(submit).toHaveText(assertInCatalog(uk, 'Архівувати'))
        expect(await boxes()).toEqual(before)
        await submit.click({ force: true })
        await shot('archive-pending')
        // On a phone the snackbar takes the bar's place: a mouse left there would pause its timer.
        await page.mouse.move(0, 0)
        finishDelete()

        await expect(dialog).toHaveCount(0)
        const toast = page.getByRole('group', { name: `Архівовано: ${USERS.hr.displayName}` })
        await expect(toast).toBeVisible()
        await expect(page.getByTestId('toast-timer')).toBeVisible()
        await shot('archive-undo-toast')
        expect(deletes).toHaveLength(1)

        await toast.getByRole('button', { name: assertInCatalog(uk, 'Відновити') }).click()
        await expect(toast).toHaveCount(0)
        await expect(
          page.locator('[data-feedback]').getByText(assertInCatalog(uk, 'Користувача відновлено')),
        ).toBeVisible()
        expect(restores).toHaveLength(1)
      })
    }

    test('a screen reader hears of the archive once, also while the dialog closes', async ({
      asAdmin: page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.route(new RegExp(`${API_RE}/users/${USERS.hr.id}/archive-impact$`), (r) =>
        jsonValid(r, archiveImpactSchema, {
          type: 'user',
          role: 'HR',
          teamsCount: 0,
          pendingTransactions: [],
        }),
      )
      await page.route(new RegExp(`${API_RE}/users/${USERS.hr.id}$`), (r) =>
        // Raw: the API answers with the `users` row, which no @crm/shared schema covers.
        r.request().method() === 'DELETE' ? r.fulfill({ json: {} }) : r.fallback(),
      )
      await page.goto('/users')
      const dialog = await openConfirm(page, 1280, USERS.hr)
      await answerable(page)
      const heard = await page.getByTestId('feedback-live').evaluateHandle((live) => {
        const said: { text: string; hidden: boolean }[] = []
        new MutationObserver(() => {
          if (live.textContent)
            said.push({
              text: live.textContent,
              hidden: live.closest('[aria-hidden="true"]') !== null,
            })
        }).observe(live, { childList: true, characterData: true, subtree: true })
        return said
      })
      await page.getByTestId('archive-confirm-submit').click()
      await expect(dialog).toHaveCount(0)
      const once = [{ text: `Архівовано: ${USERS.hr.displayName}`, hidden: false }]
      await expect.poll(() => heard.jsonValue()).toEqual(once)
      // Long enough for a second one.
      await page.waitForTimeout(500)
      expect(await heard.jsonValue()).toEqual(once)
    })

    for (const width of [320, 375, 1280]) {
      test(`an impact that changed sends nothing and asks again in place (${width})`, async ({
        asAdmin: page,
      }) => {
        await page.setViewportSize({ width, height: phone(width) ? 812 : 900 })
        const uk = await loadMessages('uk')
        let teams = 1
        await page.route(new RegExp(`${API_RE}/users/${USERS.hr.id}/archive-impact$`), (r) =>
          jsonValid(r, archiveImpactSchema, { type: 'user', role: 'HR', teamsCount: teams }),
        )
        const deletes: string[] = []
        page.on('request', (r) => {
          if (r.method() === 'DELETE') deletes.push(r.url())
        })
        await page.goto('/users')
        const dialog = await openConfirm(page, width, USERS.hr)
        const submit = page.getByTestId('archive-confirm-submit')
        await page.getByTestId('archive-confirm-name-input').fill(USERS.hr.displayName)
        // On a phone the folded impact unfolds again, so there the sheet grows upwards.
        const boxes = async () => [
          phone(width) ? null : await dialog.boundingBox(),
          await submit.boundingBox(),
        ]
        const before = await boxes()
        teams = 2
        await submit.click()
        const notice = dialog.getByText(
          assertInCatalog(uk, 'Дані змінилися. Перевірте їх і підтвердьте ще раз.'),
        )
        await expect(notice).toBeVisible()
        const input = page.getByTestId('archive-confirm-name-input')
        await expect(input).toHaveValue('')
        expect(await boxes()).toEqual(before)
        const field = (await input.boundingBox())!
        expect(field.y + field.height).toBeLessThanOrEqual((await notice.boundingBox())!.y)
        expect(deletes).toEqual([])
        const dir = process.env['USERS_SCREENSHOTS_DIR']
        if (dir) await page.screenshot({ path: `${dir}/archive-changed-${width}.png` })
      })
    }

    // Short enough for the impact to scroll under the bar. The keyboard is the visual viewport
    // reporting less height, which is what the sheet listens to.
    for (const width of [320, 375]) {
      test(`the phone sheet keeps the name field and its bar above the keyboard (${width})`, async ({
        asAdmin: page,
      }) => {
        await page.setViewportSize({ width, height: 667 })
        const shot = async (name: string) => {
          const dir = process.env['USERS_SCREENSHOTS_DIR']
          if (dir) await page.screenshot({ path: `${dir}/${name}-${width}.png` })
        }
        const keyboard = (height: number) =>
          page.evaluate((visible) => {
            const viewport = window.visualViewport!
            Object.defineProperty(viewport, 'height', { configurable: true, get: () => visible })
            viewport.dispatchEvent(new Event('resize'))
          }, 667 - height)
        const pendingTransactions = ['2026-06', '2026-07'].map((salaryMonth, at) => ({
          id: `b0000000-0000-4000-8000-00000000000${at}`,
          type: 'SALARY',
          salaryMonth,
          txDate: null,
          amount: '1250.00',
          currency: 'USD',
        }))
        await page.route(new RegExp(`${API_RE}/users/${USERS.senior.id}/archive-impact$`), (r) =>
          jsonValid(r, archiveImpactSchema, {
            type: 'user',
            role: 'SENIOR',
            teamName: 'Alpha',
            projectsCount: 3,
            projectNames: ['Vertex', 'Lumen', 'Orbit'],
            hrAccountantsOnTeam: 1,
            juniorsAffected: 3,
            pendingTransactions,
          }),
        )
        await page.route(new RegExp(`${API_RE}/users/${USERS.senior.id}$`), (r) =>
          r.request().method() === 'DELETE' ? new Promise<void>(() => {}) : r.fallback(),
        )
        await page.goto('/users')
        const dialog = await openConfirm(page, width, USERS.senior)
        const input = page.getByTestId('archive-confirm-name-input')
        const submit = page.getByTestId('archive-confirm-submit')
        // «Скасувати», and «Закрити» while the request runs.
        const cancel = dialog.getByRole('button', { name: /^(Скасувати|Закрити)$/ })
        await expect(page.getByTestId('archive-warning-senior')).toBeVisible()
        await expect(input).not.toBeFocused()
        await shot('archive-sheet-full')

        // A real press: the sheet must not slide from under the pointer and read it as outside.
        await input.scrollIntoViewIfNeeded()
        const field = (await input.boundingBox())!
        await page.mouse.move(field.x + 40, field.y + field.height / 2)
        await page.mouse.down()
        await page.waitForTimeout(150)
        await page.mouse.up()
        await expect(input).toBeFocused()
        await expect(page.getByTestId('archive-impact-summary')).toBeVisible()

        await keyboard(300)
        for (const part of [cancel, input, submit]) {
          await expect(async () => {
            const box = (await part.boundingBox())!
            expect(box.y).toBeGreaterThanOrEqual(0)
            expect(box.y + box.height).toBeLessThanOrEqual(367)
          }).toPass({ timeout: 3_000 })
          const box = (await part.boundingBox())!
          expect(box.height).toBeGreaterThanOrEqual(44)
        }
        await shot('archive-sheet-keyboard')
        await page.keyboard.type(USERS.senior.displayName)
        await expect(submit).not.toHaveAttribute('aria-disabled')
        await submit.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
        await shot('archive-sheet-typed')

        const bar = async () => [
          await dialog.boundingBox(),
          (await cancel.boundingBox())?.y,
          await submit.boundingBox(),
        ]
        const before = await bar()
        await submit.click()
        await expect(submit).toHaveAttribute('aria-busy', 'true')
        expect(await bar()).toEqual(before)
        // The bar may follow the keyboard down, the impact does not unfold over the running request.
        await expect(page.getByTestId('archive-impact-summary')).toBeVisible()
        await shot('archive-sheet-pending')
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0)
        // Closed while it runs: the list says so instead of losing it.
        await cancel.click()
        await expect(dialog).toHaveCount(0)
        await expect(page.getByTestId('user-write-archive-pending')).toBeVisible()
      })
    }
  })

  test.describe('Toggle archived users', () => {
    // ut-44: «Показать архивных» checkbox replaced with «Все | Активные | Архив»
    // tabs. The Archive tab keeps `users-toggle-archived` testid so historical
    // selectors stay valid; switching to Archive still pushes `?archived=true`
    // onto the URL.
    test('clicking Archive tab adds archived=true to URL', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await page.getByTestId('users-toggle-archived').click()
      // The status lives in the address as `status=archived`; old `archived=true` links still open.
      await expect(page).toHaveURL(/status=archived/)
    })

    test('switching away from Archive tab removes archived from URL', async ({ asAdmin: page }) => {
      await page.goto('/users?archived=true')
      const archiveTab = page.getByTestId('users-toggle-archived')
      await expect(archiveTab).toHaveAttribute('aria-checked', 'true')
      // Click «Активні» to switch the status.
      await page.getByRole('radio', { name: 'Активні', exact: true }).click()
      await expect(page).not.toHaveURL(/archived=true|status=archived/)
    })
  })

  test.describe('Archived row UI', () => {
    test('archived row shows badge and Unarchive button instead of edit/archive', async ({
      page,
    }) => {
      await mockAuthAs(page, USERS.admin)
      // Midday UTC: the same calendar day in every time zone a run can have.
      const archivedSenior = { ...USERS.senior, archivedAt: '2026-01-01T12:00:00.000Z' }
      // task-e2e-origin-agnostic: this used to be TWO registrations — a
      // hardcoded 'http://localhost:3001/...' one (dead: never matched, so
      // Playwright fell through to the second, origin-agnostic regex below,
      // which is what actually made this test pass) and this regex. Same
      // "two descriptions of the same thing" defect the task backlog flags
      // for `users-refactor.spec.ts:566` below — removed the dead duplicate.
      await page.route(/\/api\/users\?archived=true.*/, (r) => answerUsersList(r, [archivedSenior]))
      await page.goto('/users?archived=true')
      const row = page.getByTestId(`user-row-${USERS.senior.id}`)
      await expect(row).toHaveAttribute('data-archived', 'true')
      const uk = await loadMessages('uk')
      // The archive view marks the row with its archive date column, under the «Архівовано» header.
      await expect(
        page.getByRole('columnheader', { name: assertInCatalog(uk, 'Архівовано') }),
      ).toBeVisible()
      await expect(row.getByTestId('user-archived')).toHaveText('01.01.2026')
      // Unarchive icon button rendered, edit/archive not
      await expect(page.getByTestId(`user-row-unarchive-${USERS.senior.id}`)).toBeVisible()
      await expect(page.getByTestId(`user-row-edit-${USERS.senior.id}`)).toHaveCount(0)
      await expect(page.getByTestId(`user-row-archive-${USERS.senior.id}`)).toHaveCount(0)
      // No «more» menu at all: a closed menu would hide an Archive entry from the line above.
      await expect(page.getByTestId(`user-row-menu-${USERS.senior.id}`)).toHaveCount(0)
    })

    test('Unarchive click sends POST /unarchive', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      const archivedJunior = { ...USERS.junior, archivedAt: '2026-01-01T00:00:00.000Z' }
      await page.route(/\/api\/users\?archived=true.*/, (r) => answerUsersList(r, [archivedJunior]))
      await page.goto('/users?archived=true')
      const unarchiveReq = page.waitForRequest(
        (req) =>
          req.url().includes(`/api/users/${USERS.junior.id}/unarchive`) && req.method() === 'POST',
      )
      await page.getByTestId(`user-row-unarchive-${USERS.junior.id}`).click()
      expect((await unarchiveReq).method()).toBe('POST')
    })
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Interaction tests (keyboard / a11y) — task-fix-pr33-polish.md #11–#16
  // ─────────────────────────────────────────────────────────────────────────
  test.describe('Interaction tests', () => {
    // backlog #124: `mode: 'serial'` removed. The original comment claimed
    // these tests "share browser state" and race against "concurrent tests
    // in other workers" — neither holds: every test here uses the `asAdmin`/
    // `page` fixture, which Playwright creates as a brand-new browser context
    // per TEST (not per worker, not shared) — see `apps/e2e/tests/fixtures.ts`
    // `test.extend()`, which wraps the stock `page` fixture without changing
    // its scope. And CI already runs E2E with `workers: 1`
    // (playwright.config.ts), so "another worker" touching the same DOM
    // cannot happen there regardless of serial/parallel mode.
    // What serial mode DID do: turn one flaky test into eight. Root-caused
    // "Modal Escape closes dialog" (line below) to a genuine, load-dependent
    // race in Radix's cross-component DismissableLayer "highest layer"
    // bookkeeping (a transient Tooltip mounted by the nav sidebar right after
    // route load can still be mid-unmount when Escape is pressed, so our
    // dialog isn't the topmost dismissable layer and Radix silently ignores
    // Escape) — see task-fix-flaky-modal-escape write-up. Serial mode meant
    // that one rare product-level race took out all 7 siblings ("did not
    // run") on every occurrence. Each test below is independent (own
    // navigation, own dialog open, own assertions), so removing serial only
    // removes that cascade — it does not change what any single test does.
    test('Modal Escape closes dialog and returns focus to trigger button', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      // Let the list settle first: a click/Enter on «Добавить» before the page has finished
      // loading can be lost (the dialog never opens) — the flake class behind the
      // «Modal Escape» / TechAutocomplete reds.
      await expect(page.getByTestId('users-list')).toBeVisible()
      const triggerBtn = page.getByTestId('users-create-button')
      // Use keyboard activation so Radix knows the trigger and can later
      // restore focus on close.
      await triggerBtn.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      // Focus must return to either the trigger button (preferred — Radix
      // does this automatically when the dialog is opened via the trigger)
      // OR remain on a sensible element inside <body> (NOT <body> itself,
      // which would mean focus was lost). We assert focus.id / testid matches
      // the trigger via JS to avoid Playwright's stricter `toBeFocused` check
      // which is racy in headless mode.
      await expect
        .poll(async () => page.evaluate(() => document.activeElement?.getAttribute('data-testid')))
        .toBe('users-create-button')
    })

    test('Tab order traverses sections sequentially in create dialog', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await openCreateForm(page)
      await expect(page.getByRole('dialog')).toBeVisible()

      // The first field takes the focus on open, then the source order.
      await expect(page.getByTestId('user-dialog-name')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('user-dialog-email')).toBeFocused()
      // §4.4 — create only, checked against the work email right above it.
      await page.keyboard.press('Tab')
      await expect(page.getByTestId('user-dialog-personal-email')).toBeFocused()
      // Walk on to «Далі» (the focus trap stays inside the dialog, so 30 presses are enough).
      const nextBtn = page.getByTestId('wizard-next-btn')
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab')
        if (await nextBtn.evaluate((el) => el === document.activeElement)) break
      }
      await expect(nextBtn).toBeFocused()
    })

    // Split into isolated tests so each owns one fresh dialog open — no
    // sequential state carried over, no intra-test goto() races under load.
    //
    // Root-cause of the original flakiness (fixed in #199):
    //   fill() → immediate expect(listbox).toBeVisible() raced against
    //   useDeferredValue: React schedules suggestions recompute as a deferred
    //   render pass, so the <ul role="listbox"> might not exist yet at the
    //   moment of the assertion. aria-expanded="true" on the input is a
    //   deterministic signal emitted in the same React commit that mounts the
    //   listbox — waiting for it eliminates the race (verified 20/20 locally).

    test('TechAutocomplete: Escape never closes the dialog from the field; from another field it does', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await openCreateForm(page)
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await fillPerson(page)
      const name = dialog.getByTestId('user-dialog-name')
      await name.fill('Escape keeps me')
      await toStep(page, 2)
      const techInput = dialog.locator('input[placeholder*="вводити"]').first()
      await techInput.focus()
      await techInput.fill('Re')

      // Deterministic gate: aria-expanded="true" confirms deferred render done
      // and listbox is mounted in the same commit.
      await expect(techInput).toHaveAttribute('aria-expanded', 'true')
      const listbox = page.getByRole('listbox')
      await expect(listbox).toBeVisible()

      // First Escape — must close only the dropdown, not the dialog.
      await page.keyboard.press('Escape')
      await expect(techInput).toHaveAttribute('aria-expanded', 'false')
      await expect(listbox).toHaveCount(0)
      // The dialog must still be OPEN, not merely on screen: a closing one stays visible during
      // its exit animation, so `toBeVisible` alone passed while the form was being lost.
      await expect(dialog).toHaveAttribute('data-state', 'open')

      // Second Escape in the now empty field: still not the dialog's.
      await page.keyboard.press('Escape')
      // Once no animation runs any more, a dialog that had started to close would be gone.
      await expect.poll(() => dialog.evaluate((el) => el.getAnimations().length)).toBe(0)
      await expect(dialog).toHaveAttribute('data-state', 'open')
      await expect(name).toHaveValue('Escape keeps me')

      // From any other field Escape closes the dialog; with a person typed it asks first.
      await page.getByTestId('user-dialog-role-trigger').focus()
      await page.keyboard.press('Escape')
      await page.getByTestId('user-dialog-leave-act').click()
      await expect(page.getByTestId('user-dialog')).toBeHidden()
    })

    test('TechAutocomplete: ArrowDown navigates and Enter commits a suggestion', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      await openCreateForm(page)
      await expect(page.getByRole('dialog')).toBeVisible()

      await fillPerson(page)
      await toStep(page, 2)
      const techSection = page.getByRole('dialog').locator('input[placeholder*="вводити"]').first()
      await techSection.focus()
      await techSection.fill('Re')

      // Wait for aria-expanded="true" before asserting the listbox: the
      // attribute and the <ul role="listbox"> are rendered in the same React
      // commit, so this gate is fully deterministic under useDeferredValue.
      await expect(techSection).toHaveAttribute('aria-expanded', 'true')
      const listbox = page.getByRole('listbox')
      await expect(listbox).toBeVisible()

      // ArrowDown highlights the second suggestion.
      await page.keyboard.press('ArrowDown')
      // Enter commits the highlighted suggestion as a chip.
      await page.keyboard.press('Enter')
      // After commit: input is cleared and listbox is hidden.
      await expect(techSection).toHaveValue('')
      await expect(listbox).toHaveCount(0)
    })

    test('TechAutocomplete: Tab commits the highlighted suggestion', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateForm(page)
      await expect(page.getByRole('dialog')).toBeVisible()

      await fillPerson(page)
      await toStep(page, 2)
      const techSection = page.getByRole('dialog').locator('input[placeholder*="вводити"]').first()
      await techSection.focus()
      await techSection.fill('Ja')

      // Deterministic gate: aria-expanded="true" confirms deferred render done.
      await expect(techSection).toHaveAttribute('aria-expanded', 'true')
      await expect(page.getByRole('listbox')).toBeVisible()

      // Tab commits the highlighted suggestion (first match for "Ja").
      await page.keyboard.press('Tab')
      await expect(techSection).toHaveValue('')
    })

    test('PhoneInput shows inline error on blur for invalid number', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await openCreateForm(page)
      await expect(page.getByRole('dialog')).toBeVisible()

      // PhoneInput is `react-phone-number-input` — the underlying text input
      // has placeholder "Номер телефону". Focus it, type partial digits, blur.
      const phoneInput = page.getByRole('dialog').getByPlaceholder('Номер телефону')
      await phoneInput.focus()
      await phoneInput.fill('123')
      // Tab moves focus away → triggers onBlur validator.
      await page.keyboard.press('Tab')

      // Inline validation error text within the Phone field. Text now comes
      // from the shared zod-error catalog (fix-round 1, COPY-M-8/SR-M-1) —
      // assert against the compiled uk catalog entry, not a hardcoded
      // literal that drifts the moment copy-review changes the wording
      // (fix-round 2, CI-3/CR-H-1).
      const messages = await loadMessages('uk')
      const dialog = page.getByRole('dialog')
      await expect(dialog.getByText(messages['zod-error.PHONE_INVALID']!)).toBeVisible()
      // PhoneInput receives `[&_input]:border-destructive` on its wrapper —
      // Tailwind's child-combinator applies `border-destructive` to the inner
      // <input> at runtime, but the literal class string is on the wrapper.
      // Asserting the visible inline error message (above) is the most
      // reliable user-facing signal — keep that as the primary assertion.
    })

    // ut-16: HR is no longer a native checkbox — interaction is via chip ×
    // (remove) or the searchable "Добавить HR" popover. We assert the
    // popover-driven add flow works end-to-end when ≥2 HRs are seeded.
    test('HR add popover opens and lists remaining HRs (ut-16)', async ({ asAdmin: page }) => {
      const uk = await loadMessages('uk')
      await withSecondHr(page)
      await page.goto('/users')
      await openCreateForm(page)
      // Switch role to SENIOR to surface HR multiselect.
      await pickRole(page, assertInCatalog(uk, 'Сеньйор'))

      const addTrigger = page.getByTestId('user-dialog-hr-add-trigger')
      await addTrigger.click()
      await expect(
        page.getByPlaceholder(assertInCatalog(uk, 'Пошук за ім’ям або email')),
      ).toBeVisible()
      await expect(page.getByTestId(`user-dialog-hr-option-${SECOND_HR.id}`)).toBeVisible()
    })

    test('Sort direction button toggles via keyboard (ut-18)', async ({ asAdmin: page }) => {
      await page.goto('/users')
      const header = page.getByRole('columnheader', { name: 'Користувач' })
      const dir = header.getByRole('button')

      // Default direction is asc.
      await expect(header).toHaveAttribute('aria-sort', 'ascending')

      await dir.focus()
      await expect(dir).toBeFocused()

      // Enter — should toggle direction to desc.
      await page.keyboard.press('Enter')
      await expect(header).toHaveAttribute('aria-sort', 'descending')

      // Space — should toggle back to asc.
      await page.keyboard.press('Space')
      await expect(header).toHaveAttribute('aria-sort', 'ascending')
    })
  })

  test.describe('AdminActionsMenu unarchive', () => {
    test('archived user profile shows Восстановить из архива action', async ({ page }) => {
      await mockAuthAs(page, USERS.admin)
      const body = buildAdminViewingUser(USERS.junior) as { user: Record<string, unknown> }
      // On the built body: the builder writes its own `archivedAt: null` over the one of its user.
      const archived = {
        ...body,
        user: { ...body.user, archivedAt: '2026-01-01T00:00:00.000Z' },
      }
      // Override /users/:id to return archived profile (UserWithPermissionsResponse shape)
      await page.route(new RegExp(`${API_RE}/users/${USERS.junior.id}$`), (r) =>
        jsonValid(r, userWithPermissionsResponseSchema, archived),
      )
      await page.goto(`/profile/${USERS.junior.id}`)
      // Open the actions menu
      await page.getByTestId('admin-actions-trigger').click()
      await expect(page.getByTestId('admin-actions-unarchive')).toBeVisible()
    })
  })
})

// ---------------------------------------------------------------------------
// Desktop table geometry (review round 2): what jsdom cannot compute. Bounding boxes with a 1 px
// tolerance; the list request is held so the loading state can be measured first.
// ---------------------------------------------------------------------------

/** Holds every `GET /api/users` list request until the returned function is called. */
async function holdUsersList(page: Page) {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\/api\/users(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    await gate
    return route.fallback()
  })
  return release
}

const box = async (target: Locator) => {
  const b = await target.boundingBox()
  if (!b) throw new Error('element has no box')
  return b
}
/** The distance between the tops of the first two rows. */
const rowPitch = async (rows: Locator) => (await box(rows.nth(1))).y - (await box(rows.nth(0))).y
const TOOLBAR = [
  'users-desk-search-field',
  'users-status-tabs',
  'users-role-chip',
  'users-sort-slot',
]
const toolbarBoxes = (page: Page) =>
  Promise.all(TOOLBAR.map(async (id) => ({ id, ...(await box(page.getByTestId(id))) })))

/** Loading first, then loaded: the skeleton rows and the loaded rows have one pitch. */
async function expectSkeletonPitchOfLoadedRows(page: Page, url: string) {
  const release = await holdUsersList(page)
  await page.goto(url)
  const skeleton = page.getByTestId('users-skeleton-row')
  await expect(skeleton.first()).toBeVisible()
  const loadingPitch = await rowPitch(skeleton)
  release()
  await expect(page.getByTestId('users-list')).toBeVisible()
  const loadedPitch = await rowPitch(page.getByTestId('users-list').getByRole('row'))
  expect(Math.abs(loadedPitch - loadingPitch)).toBeLessThanOrEqual(1)
  return loadedPitch
}

test.describe('Users desktop table geometry', () => {
  test.describe('fine pointer, 1024', () => {
    test.use({ viewport: { width: 1024, height: 768 } })

    test('skeleton rows have the pitch of loaded rows', async ({ asAdmin: page }) => {
      expect(await expectSkeletonPitchOfLoadedRows(page, '/users')).toBeCloseTo(49, 0)
    })

    test('skeleton rows have the pitch of loaded rows with the email under the name', async ({
      asAdmin: page,
    }) => {
      expect(await expectSkeletonPitchOfLoadedRows(page, '/users?status=all')).toBeCloseTo(63, 0)
      await expect(page.getByTestId('users-desk-table')).toHaveAttribute('data-density', 'stacked')
    })

    test('toolbar controls do not move when the data arrives', async ({ asAdmin: page }) => {
      const release = await holdUsersList(page)
      await page.goto('/users')
      await expect(page.getByTestId('users-skeleton-row').first()).toBeVisible()
      await expect(page.getByTestId('users-count')).toBeEmpty()
      // The fallback font has other widths than the web font.
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const loading = await toolbarBoxes(page)
      release()
      await expect(page.getByTestId('users-count')).not.toBeEmpty()
      const loaded = await toolbarBoxes(page)
      for (const [at, before] of loading.entries()) {
        const after = loaded[at]!
        expect(Math.abs(after.x - before.x), `${before.id} x`).toBeLessThanOrEqual(1)
        expect(Math.abs(after.width - before.width), `${before.id} width`).toBeLessThanOrEqual(1)
      }
      // The count ends with the card. Not with the table: that one leaves room for the scrollbar.
      const count = await box(page.getByTestId('users-count'))
      const card = await box(page.getByTestId('users-desk-table').locator('..'))
      expect(Math.abs(count.x + count.width - (card.x + card.width))).toBeLessThanOrEqual(1)
    })

    test('the scroll area keeps its scrollbar gutter, so a long list measures like a short one', async ({
      asAdmin: page,
    }) => {
      await page.goto('/users')
      const table = page.getByTestId('users-desk-table')
      await expect(table).toBeVisible()
      expect(
        await table.evaluate((el) => getComputedStyle(el.parentElement!).scrollbarGutter),
      ).toBe('stable')
    })
  })

  // SENIOR rows carry the long role names, the others their stack; the last has none.
  const TECH_ROWS = [
    { role: 'SENIOR', technicalRoles: ['FULLSTACK_ENGINEER', 'BACKEND_ENGINEER'] },
    { role: 'SENIOR', technicalRoles: ['BUSINESS_APPLICATIONS_ENGINEER'] },
    {
      role: 'SENIOR',
      technicalRoles: ['SOFTWARE_ENGINEER', 'FRONTEND_ENGINEER', 'ANDROID_ENGINEER'],
    },
    { role: 'JUNIOR', techStack: ['Go', 'Rust'] },
    { role: 'JUNIOR', techStack: ['WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW', 'Go'] },
    { role: 'JUNIOR', techStack: ['React', 'TypeScript', 'Node.js', 'PostgreSQL', 'Docker'] },
    // The longest role name of the uk catalog, 147 px on two lines.
    { role: 'SENIOR', technicalRoles: ['SECURITY_ANALYST', 'QA_ENGINEER'] },
    { role: 'JUNIOR', techStack: [] },
  ]
  const serveTechRows = (page: Page, rows: ReadonlyArray<Record<string, unknown>>) =>
    page.route(/\/api\/users(\?.*)?$/, (route) =>
      route.request().method() === 'GET'
        ? answerUsersList(
            route,
            rows.map((row, at) => ({
              ...USERS.junior,
              technicalRoles: [],
              displayName: `Користувач ${at + 1}`,
              email: `oleksandr.kovalenko${at}@example.com`,
              ...row,
              id: `a0000000-0000-4000-8000-0000000000e${at}`,
            })),
          )
        : route.fallback(),
    )
  /** The left edge and the width of every cell of one table row, rounded to a tenth of a pixel. */
  const cellEdges = (row: Locator) =>
    row.locator(':scope > td, :scope > th').evaluateAll((cells) =>
      cells.map((cell) => {
        const { left, width } = cell.getBoundingClientRect()
        return [left, width].map((n) => Math.round(n * 10) / 10)
      }),
    )
  const shootTable = async (page: Page, name: string) => {
    const dir = process.env['USERS_SCREENSHOTS_DIR']
    if (dir) await page.screenshot({ path: `${dir}/${name}.png` })
  }

  /**
   * 1246 stands for the room of a 1280 px window beside two classic scrollbars, 34 px at most. Where
   * the scrollbars do take room, as on CI, the window is that much wider: they are not counted twice.
   */
  const giveRoomOf1246 = async (page: Page) => {
    await page.goto('/users')
    const taken = await page.getByTestId('users-desk-table').evaluate((table) => {
      let sum = 0
      for (let up = table.parentElement; up; up = up.parentElement) {
        const { borderLeftWidth, borderRightWidth } = getComputedStyle(up)
        sum +=
          up.offsetWidth -
          up.clientWidth -
          parseFloat(borderLeftWidth) -
          parseFloat(borderRightWidth)
      }
      return Math.round(sum)
    })
    await page.setViewportSize({ width: 1246 + taken, height: 800 })
  }
  for (const width of [1246, 1280, 1440, 1920]) {
    test.describe(`fine pointer, ${width}`, () => {
      test.use({ viewport: { width, height: 800 } })

      test('every row with technologies names at least one, inside its cell', async ({
        asAdmin: page,
      }) => {
        await serveTechRows(page, TECH_ROWS)
        if (width === 1246) await giveRoomOf1246(page)
        await page.goto('/users')
        await expect(page.getByTestId('users-list')).toBeVisible()
        const cells = page.getByTestId('user-tech')
        await expect(cells).toHaveCount(TECH_ROWS.length)
        // The chips are fitted to the measured text, so once more when the web font replaces the fallback.
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        )
        // Collected, then asserted once: which chips are cut and which rows fold depends on the width.
        const broken: string[] = []
        for (const [row, cell] of (await cells.all()).slice(0, -1).entries()) {
          const bounds = await box(cell)
          const inside = (b: { x: number; width: number }) =>
            b.x + b.width <= bounds.x + bounds.width - 11
          const chips = await cell.getByTestId('user-chip').all()
          expect(chips.length).toBeGreaterThan(0)
          for (const chip of chips) {
            const own = await box(chip)
            const whole = await chip.evaluate((el) => el.scrollWidth <= el.clientWidth)
            // A role name takes two lines at most; only the unbroken 32 letters may take a third.
            const lines = Math.round((own.height - 2) / 16)
            const allowed = TECH_ROWS[row]!.role === 'SENIOR' ? 2 : 3
            if (!whole || lines > allowed || !inside(own))
              broken.push(`row ${row}: ${await chip.innerText()}, ${lines} lines`)
          }
          for (const more of await cell.getByRole('button', { name: /^Ще \d+/ }).all()) {
            const target = await box(more)
            if (target.width < 44 || target.height < 44 || !inside(target))
              broken.push(`row ${row}: ${await more.innerText()}`)
            // The visible pill keeps the 6 px rhythm of the chips, beside the last one or under it.
            const last = await box(chips.at(-1)!)
            const pill = await box(more.locator('span'))
            const under = pill.y >= last.y + last.height
            const gap = under ? pill.x - last.x : pill.x - (last.x + last.width)
            if (Math.abs(gap - (under ? 0 : 6)) > 0.5) broken.push(`row ${row}: gap ${gap}`)
          }
        }
        expect(broken).toEqual([])
        // OD-7: nothing in the table is cut with an ellipsis.
        expect(
          await page.getByTestId('users-desk-table').evaluate((table) =>
            Array.from(table.querySelectorAll('*'))
              .filter(
                (el) =>
                  getComputedStyle(el).textOverflow === 'ellipsis' &&
                  el.scrollWidth > el.clientWidth,
              )
              .map((el) => el.textContent),
          ),
        ).toEqual([])
        await expect(cells.last()).toHaveText('Немає')
        const scroller = page.getByTestId('users-desk-table').locator('xpath=..')
        expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
        await shootTable(page, `table-${width}`)
      })

      test('the columns keep their edges while loading, loaded and without technologies', async ({
        asAdmin: page,
      }) => {
        const table = page.getByTestId('users-desk-table')
        const head = table.locator('thead tr')
        let rows: ReadonlyArray<Record<string, unknown>> = TECH_ROWS
        await serveTechRows(page, rows)
        if (width === 1246) await giveRoomOf1246(page)
        const release = await holdUsersList(page)
        await page.goto('/users')
        const skeleton = page.getByTestId('users-skeleton-row').first()
        await expect(skeleton).toBeVisible()
        const edges = await cellEdges(head)
        expect(await cellEdges(skeleton)).toEqual(edges)
        await shootTable(page, `table-skeleton-${width}`)
        release()
        await expect(page.getByTestId('user-tech')).toHaveCount(rows.length)
        expect(await cellEdges(head)).toEqual(edges)
        for (const row of await table.locator('[data-testid^="user-row-a0"]').all())
          expect(await cellEdges(row)).toEqual(edges)
        rows = [{ role: 'JUNIOR', techStack: [] }]
        await serveTechRows(page, rows)
        await page.reload()
        await expect(page.getByTestId('user-tech')).toHaveText(['Немає'])
        expect(await cellEdges(head)).toEqual(edges)
        expect(await cellEdges(table.locator('[data-testid^="user-row-a0"]'))).toEqual(edges)
        await shootTable(page, `table-no-technologies-${width}`)
      })
    })
  }

  // R2-DS-L-2: under 768 px the contacts are a second line, and the skeleton has it too.
  for (const width of [640, 700, 767, 768, 899])
    test(`${width}: loading rows stand where the loaded ones do`, async ({ asAdmin: page }) => {
      await page.setViewportSize({ width, height: 1024 })
      await serveTechRows(
        page,
        TECH_ROWS.map((row) => ({
          ...row,
          role: 'JUNIOR',
          techStack: ['React'],
          // One line everywhere: a long address wraps at 768, and its row is higher.
          email: 'anna@example.com',
        })),
      )
      const release = await holdUsersList(page)
      await page.goto('/users')
      const skeleton = page.getByTestId('users-skeleton-row')
      await expect(skeleton.first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const loading = await Promise.all([box(skeleton.nth(0)), box(skeleton.nth(1))])
      release()
      const rows = page.locator('[data-testid^="user-row-a0"]')
      await expect(rows.first()).toBeVisible()
      const loaded = await Promise.all([box(rows.nth(0)), box(rows.nth(1))])
      for (const at of [0, 1]) {
        expect(Math.abs(loaded[at]!.y - loading[at]!.y), `top ${at}`).toBeLessThanOrEqual(1)
        expect(
          Math.abs(loaded[at]!.height - loading[at]!.height),
          `height ${at}`,
        ).toBeLessThanOrEqual(1)
      }
    })

  test('768: the first technology name wraps and «+N» follows it', async ({ asAdmin: page }) => {
    await page.setViewportSize({ width: 768, height: 1024 })
    await serveTechRows(page, TECH_ROWS)
    await page.goto('/users')
    await expect(page.getByTestId('users-list')).toBeVisible()
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const rows = await page.locator('[data-testid^="user-row-a0"]').all()
    expect(rows).toHaveLength(TECH_ROWS.length)
    const broken: string[] = []
    for (const [at, row] of rows.entries()) {
      const contacts = await box(row.getByTestId('user-contacts'))
      const bounds = await box(row)
      const chips = await row.getByTestId('user-chip').all()
      if (chips.length === 0 && at < rows.length - 1) broken.push(`row ${at}: no name`)
      for (const chip of chips) {
        const own = await box(chip)
        const whole = await chip.evaluate((el) => el.scrollWidth <= el.clientWidth)
        const lines = Math.round((own.height - 2) / 16)
        const allowed = TECH_ROWS[at]!.role === 'SENIOR' ? 2 : 3
        if (!whole || lines > allowed || own.x + own.width > contacts.x + contacts.width + 0.5)
          broken.push(`row ${at}: ${await chip.innerText()}, ${lines} lines`)
      }
      for (const more of await row.getByRole('button', { name: /^Ще \d+/ }).all()) {
        const target = await box(more)
        if (
          target.width < 44 ||
          target.height < 44 ||
          target.y < bounds.y ||
          target.y + target.height > bounds.y + bounds.height
        )
          broken.push(`row ${at}: ${await more.innerText()}`)
      }
    }
    expect(broken).toEqual([])
    await shootTable(page, 'list-tech-768')
  })

  test('at 1024 the technologies stay out of the table, so the email keeps its width', async ({
    asAdmin: page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 768 })
    await serveTechRows(page, TECH_ROWS)
    await page.goto('/users')
    await expect(page.getByTestId('user-email')).toHaveCount(TECH_ROWS.length)
    await expect(page.getByTestId('user-tech')).toHaveCount(0)
    await shootTable(page, 'table-1024')
  })

  test.describe('coarse pointer, 1024', () => {
    test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true })

    test('skeleton rows have the pitch of loaded rows', async ({ asAdmin: page }) => {
      expect(await expectSkeletonPitchOfLoadedRows(page, '/users')).toBeCloseTo(105, 0)
      await expect(page.getByTestId('users-desk-table')).toHaveAttribute(
        'data-density',
        'touch-stacked',
      )
    })

    test('row actions are 44 px targets', async ({ asAdmin: page }) => {
      await page.goto('/users')
      await expect(page.getByTestId('users-list')).toBeVisible()
      for (const id of [`user-row-menu-${USERS.senior.id}`, `user-row-edit-${USERS.senior.id}`]) {
        const target = await box(page.getByTestId(id))
        expect(target.width, id).toBeGreaterThanOrEqual(44)
        expect(target.height, id).toBeGreaterThanOrEqual(44)
      }
      await page.getByTestId(`user-row-menu-${USERS.senior.id}`).tap()
      const menu = page.getByRole('menu')
      await expect(menu).toBeVisible()
      // The menu scales in: measure once its animation is over.
      await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      for (const item of await page.getByRole('menuitem').all()) {
        expect((await box(item)).height).toBeGreaterThanOrEqual(44)
      }
    })
  })

  // DS-L-4 (PR #1857): the docked form took its whole 480 px from the list on every screen.
  for (const [width, most] of [
    [1440, 480],
    [1920, 240],
  ] as const) {
    test.describe(`the docked form at ${width}`, () => {
      test.use({ viewport: { width, height: 900 } })

      test('covers nothing of the list and takes no more than it needs', async ({
        asAdmin: page,
      }) => {
        await page.goto('/users')
        const table = page.getByTestId('users-desk-table')
        await expect(table).toBeVisible()
        const alone = await box(table)
        await page.getByTestId('users-create-button').click()
        const form = page.getByTestId('user-dialog')
        await expect(form).toBeVisible()
        await form.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
        const beside = await box(table)
        expect(beside.x).toBeCloseTo(alone.x, 0)
        expect(beside.x + beside.width).toBeLessThanOrEqual((await box(form)).x)
        expect(alone.width - beside.width).toBeLessThanOrEqual(most)
        await shootTable(page, `docked-${width}`)
      })
    })
  }

  // SP-H-1 (PR #1857): spec §2.3, two panes from 900 px.
  test.describe('tablet, 960: two panes', () => {
    test.use({ viewport: { width: 960, height: 720 }, hasTouch: true, isMobile: true })

    test('a picked user opens beside the list with one profile request', async ({
      asAdmin: page,
    }) => {
      const uk = await loadMessages('uk')
      const asked: string[] = []
      page.on('request', (req) => {
        const { pathname } = new URL(req.url())
        if (/\/api\/users(\/[^/]+)?$/.test(pathname)) asked.push(pathname)
      })
      await page.goto('/users')
      await expect(page.getByTestId('user-pane-empty')).toBeVisible()
      const row = page.getByTestId(`user-row-${USERS.junior.id}`)
      await expect(row).toBeVisible()
      expect(asked).toEqual(['/api/users'])
      // Until Inter has come the wider fallback font may give the filter pills a second line (52 px).
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const place = await box(row)
      expect(place.width).toBeLessThanOrEqual(360)
      await row.getByRole('button').first().tap()
      const pane = page.getByTestId('user-pane')
      await expect(
        pane.getByRole('link', { name: assertInCatalog(uk, 'Відкрити профіль') }),
      ).toBeVisible()
      expect(asked).toEqual(['/api/users', `/api/users/${USERS.junior.id}`])
      expect(await box(row)).toEqual(place)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true)
      for (const button of await pane.getByRole('button').all())
        expect((await box(button)).height).toBeGreaterThanOrEqual(44)
      await shootTable(page, 'two-panes-960')
      // Narrower than 900 px it is one list again, and nothing is asked a second time.
      await page.setViewportSize({ width: 768, height: 1024 })
      await expect(pane).toBeHidden()
      await expect(row).toBeVisible()
      expect(asked).toHaveLength(2)
    })
  })

  // SP-M-2 (PR #1857): spec §2.2, the swipe of a phone row.
  test.describe('phone, 375: swipe', () => {
    test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })

    test('to the left it opens the actions, a tap closes them and stays on the list', async ({
      asAdmin: page,
    }) => {
      const uk = await loadMessages('uk')
      await page.goto('/users')
      const row = page.getByTestId(`user-row-${USERS.junior.id}`)
      const { x, y, width, height } = await box(row)
      // A swipe the browser takes for a fling eats the next tap, on Linux, Windows and Android but
      // not on a Mac: a failure names the events that came.
      await row.evaluate((el) => {
        const seen: string[] = []
        Object.assign(window, { swipeEvents: seen })
        for (const type of [
          'pointerdown',
          'pointerup',
          'pointercancel',
          'touchstart',
          'touchend',
          'touchcancel',
          'click',
          'contextmenu',
        ])
          window.addEventListener(
            type,
            (e) =>
              seen.push(
                `${Math.round(e.timeStamp)} ${type} detail ${(e as UIEvent).detail} in the row ${el.contains(e.target as Node)}`,
              ),
            true,
          )
      })
      const touch = await page.context().newCDPSession(page)
      const at = (px: number) => ({ touchPoints: [{ x: px, y: y + height / 2 }] })
      const actions = row.getByTestId('user-swipe-actions')
      const content = row.getByTestId('user-swipe-content')
      const swipe = async () => {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(x + width - 80) })
        for (const step of [100, 130, 170, 210, 250])
          await touch.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            ...at(x + width - step),
          })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await content.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      }
      await swipe()
      expect((await box(content)).x).toBeCloseTo(x - 176, 0)
      await expect(actions.getByText(assertInCatalog(uk, 'Змінити'), { exact: true })).toBeVisible()
      await shootTable(page, 'swipe-375')
      await page.touchscreen.tap(x + 60, y + height / 2)
      await expect
        .poll(async () =>
          (await actions.isHidden())
            ? 'hidden'
            : page.evaluate(() => (window as unknown as { swipeEvents: string[] }).swipeEvents),
        )
        .toBe('hidden')
      await expect(page).toHaveURL(/\/users$/)
      // The buttons answer right after the swipe too.
      await content.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      await swipe()
      await actions.getByText(assertInCatalog(uk, 'Змінити'), { exact: true }).tap()
      await expect(page.getByTestId('user-dialog-name')).toBeVisible()
    })
  })
})
