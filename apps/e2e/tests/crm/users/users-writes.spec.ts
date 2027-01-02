/**
 * A write of the Users screen whose container was closed (spec `users.md` §2.9.1, §2.9.2): the
 * banner above the list, the dot in the navigation, «Перевірити» and what it can find.
 */
import type { Page, Route } from '@playwright/test'
import { test, expect, ALL_USERS, USERS } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { lowContrast, onEveryWidth as checkScreen } from '../../fixtures/screen-check'
import { answerUsersList, fillPerson, openCreateForm, toStep } from '../../fixtures/user-form'
import { buildAdminViewingUser } from '../../fixtures/view-builders'
import { apiErrorEnvelopeSchema } from '../../../../../packages/shared/src/schemas/api-errors'
import { userWithPermissionsResponseSchema } from '../../../../../packages/shared/src/schemas/users'

const JUNIOR = USERS.junior
const HR = USERS.hr
const NEW = { email: 'daryna@example.com', name: 'Дарина Ярошенко' }
const SHOTS = process.env['USERS_SCREENSHOTS_DIR']

/** Holds the next `method` request to `url` until it is told how to end. */
async function hold(page: Page, method: string, url: RegExp) {
  let end!: (how: (route: Route) => Promise<void>) => void
  const how = new Promise<(route: Route) => Promise<void>>((resolve) => (end = resolve))
  let held = false
  await page.route(url, async (route) => {
    if (held || route.request().method() !== method) return route.fallback()
    held = true
    return (await how)(route)
  })
  const sent = page.waitForRequest((r) => r.method() === method && url.test(r.url()))
  return { end, sent }
}
const lose = (route: Route) => route.abort('connectionreset')
const refuse = (route: Route) =>
  jsonValid(
    route,
    apiErrorEnvelopeSchema,
    { statusCode: 403, code: 'FORBIDDEN_INSUFFICIENT_ROLE', message: 'English' },
    403,
  )

const banner = (page: Page, kind: string, state: string) =>
  page.getByTestId(`user-write-${kind}-${state}`)
const act = (page: Page) => page.getByTestId('user-write-act').first()
const dot = (page: Page) => page.getByTestId('nav-attention-dot').filter({ visible: true })

/** The banners on every device class, with targets a finger can hit. */
const onEveryWidth = (page: Page, name: string) =>
  checkScreen(page, name, page.getByTestId('user-write-banners'), async (width) => {
    const region = page.getByTestId('user-write-banners')
    // They stand off the edges of the page, not on them.
    const first = await region.locator('> *').first().boundingBox()
    expect(first?.x).toBeGreaterThanOrEqual(16)
    expect((first?.x ?? 0) + (first?.width ?? 0)).toBeLessThanOrEqual(width - 16)
    const box = await page.getByTestId('user-write-hide').first().boundingBox()
    expect(box?.height).toBeGreaterThanOrEqual(width < 1024 ? 44 : 36)
  })

/** Renames the junior and closes the form while the save runs. */
async function closeEdit(page: Page) {
  const save = await hold(page, 'PATCH', new RegExp(`/api/users/${JUNIOR.id}$`))
  await page.goto('/users')
  await page.getByTestId(`user-row-edit-${JUNIOR.id}`).click()
  await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
  await page.getByTestId('user-dialog-name').fill('Junior Renamed')
  await page.getByTestId('user-dialog-submit').click()
  await save.sent
  await page.getByTestId('user-dialog-cancel').click()
  await expect(page.getByTestId('user-dialog')).toHaveCount(0)
  return save
}

const profileIs = (page: Page, over: object) =>
  page.route(new RegExp(`/api/users/${JUNIOR.id}$`), (route) =>
    route.request().method() === 'GET'
      ? jsonValid(
          route,
          userWithPermissionsResponseSchema,
          buildAdminViewingUser({ ...JUNIOR, ...over }),
        )
      : route.fallback(),
  )

/** So long after the send that the server is done with the request (H-1). */
const later = (page: Page) => page.clock.setFixedTime(new Date(Date.now() + 80_000))
const STILL = 'Сервер ще може обробляти запит. Перевірте ще раз за хвилину.'
const HELD = 'Сервер ще може обробляти попередній запит. Спробуйте ще раз за хвилину.'

test.describe('Users: a write closed before its answer', () => {
  test('a lost create: pending, unknown, not in the list, then again with every value', async ({
    asAdmin: page,
  }) => {
    const create = await hold(page, 'POST', /\/api\/users$/)
    await page.goto('/users')
    await openCreateForm(page)
    await fillPerson(page, NEW)
    await toStep(page, 3)
    await page.getByTestId('user-dialog-legal-full-name').fill('Ярошенко Дарина Іванівна')
    await page.getByTestId('user-dialog-payment-method-USDT_ERC20').click()
    await page.getByTestId('user-dialog-wallet').fill('0x' + '0'.repeat(40))
    await page.getByTestId('amount-currency-amount-input').fill('1000')
    await page.getByTestId('user-dialog-submit').click()
    await create.sent
    await page.getByTestId('user-dialog-cancel').click()

    await expect(banner(page, 'create', 'pending')).toContainText(
      `Створюємо користувача: ${NEW.email}`,
    )
    await expect(dot(page)).toHaveCount(1)
    create.end(lose)
    await expect(banner(page, 'create', 'unknown')).toContainText(
      `Невідомо, чи створено ${NEW.email}`,
    )
    await onEveryWidth(page, 'banner-create-unknown')

    await act(page).click()
    await expect(banner(page, 'create', 'unchanged')).toContainText('у списку немає')
    await expect(act(page)).toHaveText('Створити знову')
    await act(page).click()
    await expect(page.getByTestId('wizard-stepper')).toHaveAttribute('data-step', '1')
    await expect(page.getByTestId('user-dialog-email')).toHaveValue(NEW.email)
    await expect(page.getByTestId('user-write-banners')).toHaveCount(0)
    await toStep(page, 3)
    await expect(page.getByTestId('amount-currency-amount-input')).toHaveValue(/^1.?000$/)
  })

  test('a lost edit that landed: «Перевірити» says it is saved', async ({ asAdmin: page }) => {
    const save = await closeEdit(page)
    await expect(banner(page, 'edit', 'pending')).toContainText('Зберігаємо зміни')
    save.end(lose)
    await expect(banner(page, 'edit', 'unknown')).toBeVisible()
    await profileIs(page, { displayName: 'Junior Renamed' })
    await act(page).click()
    await expect(page.getByText('Зміни збережено: Junior Renamed')).toBeVisible()
    await expect(page.getByTestId('user-write-banners')).toHaveCount(0)
    await expect(dot(page)).toHaveCount(0)
  })

  // H-1: the first PATCH may still land after the check has read the old values.
  test('a check too early keeps the form shut; the same person opens the same edit', async ({
    asAdmin: page,
  }) => {
    const sent: string[] = []
    page.on('request', (r) => {
      if (r.method() === 'PATCH') sent.push(r.url())
    })
    const save = await closeEdit(page)
    await page.getByTestId(`user-row-edit-${JUNIOR.id}`).click()
    const name = page.getByTestId('user-dialog-name')
    await expect(name).toHaveValue('Junior Renamed')
    await expect(name).toBeDisabled()
    save.end(lose)
    await expect(page.getByTestId('user-edit-unknown')).toBeVisible()
    await page.getByTestId('user-dialog-check').click()
    await expect(page.getByTestId('user-edit-unknown')).toContainText(STILL)
    await expect(name).toBeDisabled()
    await checkScreen(page, 'edit-still-running', page.getByTestId('user-dialog'))

    await page.getByTestId('user-dialog-cancel').click()
    await page.getByTestId('user-dialog-leave-act').click()
    await expect(banner(page, 'edit', 'unknown')).toContainText(STILL)
    await onEveryWidth(page, 'banner-still-running')

    await later(page)
    await act(page).click()
    await expect(banner(page, 'edit', 'unchanged')).toBeVisible()
    await act(page).click()
    await expect(name).toBeEnabled()
    await expect(name).toHaveValue('Junior Renamed')
    expect(sent).toHaveLength(1)
  })

  test('someone else changed the name meanwhile: compare, then save by hand', async ({
    asAdmin: page,
  }) => {
    const save = await closeEdit(page)
    save.end(lose)
    await expect(banner(page, 'edit', 'unknown')).toBeVisible()
    await profileIs(page, { displayName: 'Junior Elsewhere' })
    await act(page).click()
    await expect(banner(page, 'edit', 'conflict')).toContainText('Профіль змінили')
    await act(page).click()
    await expect(page.getByTestId('user-edit-conflict')).toBeVisible()
    await expect(page.getByTestId('user-dialog-name')).toHaveValue('Junior Elsewhere')
    await expect(page.getByTestId('field-note-displayName')).toHaveText('Ваше: Junior Renamed')
    await checkScreen(page, 'edit-conflict', page.getByTestId('user-dialog'))
    await page.getByTestId('user-dialog-name').fill('Junior Renamed')
    // R4-H-6: the first PATCH may still land, so the difference is shown and the save waits.
    let early = 0
    page.on('request', (r) => {
      if (r.method() === 'PATCH') early++
    })
    await page.getByTestId('user-dialog-submit').click()
    await expect(page.getByTestId('user-edit-held')).toContainText(HELD)
    await checkScreen(page, 'edit-held', page.getByTestId('user-dialog'))
    expect(early).toBe(0)
    await later(page)
    const again = page.waitForRequest((r) => r.method() === 'PATCH')
    await page.getByTestId('user-dialog-submit').click()
    expect(JSON.parse((await again).postData() ?? '{}')).toMatchObject({
      displayName: 'Junior Renamed',
    })
  })

  test('hiding the banner does not open the next edit early, and neither does a reload', async ({
    asAdmin: page,
  }) => {
    const save = await closeEdit(page)
    save.end(lose)
    await expect(banner(page, 'edit', 'unknown')).toBeVisible()
    await page.getByTestId('user-write-hide').click()
    const sure = page.getByTestId('user-write-hide-confirm-act')
    await sure.click()
    await expect(page.getByTestId('user-write-banners')).toHaveCount(0)
    const name = page.getByTestId('user-dialog-name')
    for (const reload of [false, true]) {
      if (reload) await page.reload()
      await page.getByTestId(`user-row-edit-${JUNIOR.id}`).click()
      await expect(page.getByTestId('user-edit-held')).toContainText(HELD)
      await expect(name).toHaveCount(0)
      if (!reload) await checkScreen(page, 'edit-held-waiting', page.getByTestId('user-dialog'))
    }
    await later(page)
    await page.getByTestId('user-dialog-open-fresh').click()
    await expect(name).toBeEnabled()
    await expect(page.getByTestId('user-edit-held')).toHaveCount(0)
  })

  test('refused behind a closed form: the banner brings the typed values back', async ({
    asAdmin: page,
  }) => {
    const save = await closeEdit(page)
    save.end(refuse)
    await expect(banner(page, 'edit', 'failed')).toContainText('Не вдалося зберегти зміни')
    await onEveryWidth(page, 'banner-edit-failed')

    // Hiding would lose them, so it asks.
    await page.getByTestId('user-write-hide').click()
    await expect(page.getByTestId('user-write-hide-confirm')).toContainText(
      'Приховати й забути введене?',
    )
    await expect(page.getByTestId('user-write-hide-confirm-safe')).toBeFocused()
    expect(await lowContrast(page.getByTestId('user-write-hide-confirm'))).toEqual([])
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/banner-hide-confirm-1280.png` })
    await expect(page.getByTestId('user-write-hide-confirm-act')).toBeEnabled()
    await page.getByTestId('user-write-hide-confirm-safe').click()

    await act(page).click()
    await expect(page.getByTestId('user-dialog-name')).toHaveValue('Junior Renamed')
    await expect(page.getByTestId('user-edit-failed')).toBeVisible()
  })

  test('the dot stays on another page; leaving with typed values asks first', async ({
    asAdmin: page,
  }) => {
    const save = await closeEdit(page)
    save.end(refuse)
    await expect(banner(page, 'edit', 'failed')).toBeVisible()
    await page.getByRole('link', { name: 'Проєкти' }).first().click()
    await expect(page.getByTestId('user-dialog-leave')).toBeVisible()
    await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
    await page.getByTestId('user-dialog-leave-safe').click()
    await expect(page).toHaveURL(/\/users$/)

    const archive = await hold(page, 'DELETE', new RegExp(`/api/users/${HR.id}$`))
    await page.getByTestId('user-write-hide').click()
    await page.getByTestId('user-write-hide-confirm-act').click()
    await page.getByTestId(`user-row-menu-${HR.id}`).click()
    await page.getByTestId(`user-row-archive-${HR.id}`).click()
    const name = page.getByTestId('archive-confirm-name-input')
    if (await name.isVisible({ timeout: 2_000 }).catch(() => false)) await name.fill(HR.displayName)
    await page.getByTestId('archive-confirm-submit').click()
    await archive.sent
    await page.getByRole('button', { name: 'Закрити' }).last().click()
    // Its outcome is told only here, so while it runs the way out asks (M-1).
    await expect(banner(page, 'archive', 'pending')).toBeVisible()
    await page.getByRole('link', { name: 'Проєкти' }).first().click()
    await expect(page.getByTestId('user-dialog-leave')).toContainText('Запит ще виконується')
    await expect(page.getByTestId('user-dialog-leave-act')).toBeEnabled()
    await page.getByTestId('user-dialog-leave-safe').click()
    await expect(page).toHaveURL(/\/users$/)
    archive.end(lose)
    await expect(banner(page, 'archive', 'unknown')).toBeVisible()
    // Nothing typed waits here: the way out is free.
    await page.getByRole('link', { name: 'Проєкти' }).first().click()
    await expect(page).toHaveURL(/\/projects$/)
    await expect(dot(page)).toHaveCount(1)
    await expect(
      page.getByRole('link', { name: 'Користувачі: є невирішені повідомлення' }),
    ).toBeVisible()
  })

  test('a reload keeps the question, without any name in the storage', async ({
    asAdmin: page,
  }) => {
    const save = await closeEdit(page)
    save.end(lose)
    await expect(banner(page, 'edit', 'unknown')).toBeVisible()
    const stored = await page.evaluate(() => sessionStorage.getItem('users-writes'))
    expect(stored).toContain(JUNIOR.id)
    expect(stored).not.toContain(JUNIOR.displayName)
    expect(stored).not.toContain('Renamed')
    page.on('dialog', (dialog) => void dialog.accept())
    await page.reload()
    const box = banner(page, 'edit', 'unknown')
    await expect(box).toContainText(JUNIOR.displayName)
    await expect(box).toContainText('Сторінку перезавантажено.')
    await onEveryWidth(page, 'banner-reloaded')
    // The values are lost, so only the time is left to wait for (H-1).
    await act(page).click()
    const waiting = page.getByTestId('user-edit-waiting')
    await expect(waiting).toContainText('Невідомо, чи зміни збережено')
    await page.getByTestId('user-dialog-open-fresh').click()
    await expect(waiting).toContainText(HELD)
    await checkScreen(page, 'edit-waiting', page.getByTestId('user-dialog'))
    await later(page)
    await page.getByTestId('user-dialog-open-fresh').click()
    await expect(page.getByTestId('user-dialog-name')).toHaveValue(JUNIOR.displayName)
    await expect(page.getByTestId('user-dialog-submit')).toBeEnabled()
  })

  // M-2: no other control of the screen opens the edit form of an archived person.
  test('a restored edit of a person who is archived now leads to the profile', async ({
    asAdmin: page,
  }) => {
    await page.route(/\/api\/users\?archived=all$/, (route) =>
      answerUsersList(
        route,
        ALL_USERS.map((user) =>
          user.id === JUNIOR.id ? { ...user, archivedAt: '2026-12-20T10:00:00.000Z' } : user,
        ),
      ),
    )
    await page.goto('/users?status=all')
    await page.evaluate(
      ([viewer, userId]) =>
        sessionStorage.setItem(
          'users-writes',
          JSON.stringify({ viewer, writes: [{ kind: 'edit', userId, failed: true }] }),
        ),
      [USERS.admin.id, JUNIOR.id] as const,
    )
    await page.reload()
    await expect(banner(page, 'edit', 'failed')).toContainText(JUNIOR.displayName)
    await act(page).click()
    await expect(page).toHaveURL(new RegExp(`/profile/${JUNIOR.id}\\?`))
    await expect(page.getByTestId('user-dialog')).toHaveCount(0)
  })

  test('three at once: two are shown, the third names itself', async ({ asAdmin: page }) => {
    await page.goto('/users')
    const rows = ALL_USERS.filter((user) => user.id !== USERS.admin.id).slice(0, 3)
    await page.evaluate(
      ([viewer, ids]) =>
        sessionStorage.setItem(
          'users-writes',
          JSON.stringify({
            viewer,
            writes: (ids as string[]).map((userId, at) => ({
              kind: at === 0 ? 'edit' : 'archive',
              userId,
              failed: at === 1,
            })),
          }),
        ),
      [USERS.admin.id, rows.map((user) => user.id)] as const,
    )
    await page.reload()
    await expect(banner(page, 'edit', 'unknown')).toBeVisible()
    await expect(banner(page, 'archive', 'failed')).toBeVisible()
    await expect(page.getByTestId('user-write-more')).toContainText('Ще 1:')
    await onEveryWidth(page, 'banners-stack')
    await page.getByTestId('user-write-more').click()
    await expect(banner(page, 'archive', 'unknown')).toBeVisible()
  })
})
