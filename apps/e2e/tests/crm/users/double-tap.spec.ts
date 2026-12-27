/**
 * Real taps on a phone: what comes up under the finger does not take the second tap of a double one.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect, TEAMS, USERS, API_RE, mockAuthAs } from '../../fixtures'
import { keepSelfWrites, keepTeamWrites } from '../../fixtures/kept-writes'
import { jsonValid } from '../../fixtures/route-helpers'
import { answerUsersList } from '../../fixtures/user-form'
import { loadMessages, assertInCatalog } from '../../../fixtures/catalog'
import { archiveImpactSchema } from '../../../../../packages/shared/src/schemas/projects'

const HR = USERS.hr

let uk: Record<string, string>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true })

/** Two taps on the same place of the glass, whatever stands there at the second one. */
async function doubleTap(page: Page, target: Locator, gap: number) {
  await expect(target).toBeInViewport({ ratio: 1 })
  const { x, y, width, height } = (await target.boundingBox())!
  const at = [x + width / 2, y + height / 2] as const
  await page.touchscreen.tap(...at)
  // The time between the two taps is what the case is about.
  await page.waitForTimeout(gap)
  await page.touchscreen.tap(...at)
}

function writesOf(page: Page, of = 'users') {
  const writes: { method: string; body: unknown }[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes(`/api/${of}/`))
      writes.push({ method: r.method(), body: r.postDataJSON() })
  })
  return writes
}

const mockNothingAttached = (page: Page) =>
  page.route(new RegExp(`${API_RE}/users/${HR.id}/archive-impact$`), (r) =>
    jsonValid(r, archiveImpactSchema, {
      type: 'user',
      role: 'HR',
      teamsCount: 0,
      pendingTransactions: [],
    }),
  )

for (const gap of [0, 100, 250, 450]) {
  test(`the question about the archive is not answered by a second tap after ${gap} ms`, async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.admin)
    await mockNothingAttached(page)
    const writes = writesOf(page)
    await page.goto('/users')
    await page
      .getByTestId(`user-row-${HR.id}`)
      .getByRole('link')
      .first()
      .dispatchEvent('contextmenu')
    const item = page.getByRole('button', { name: assertInCatalog(uk, 'Архівувати користувача') })
    // The sheet of actions stands still before it is pressed.
    await item.click({ trial: true })
    await doubleTap(page, item, gap)

    const submit = page.getByTestId('archive-confirm-submit')
    await expect(page.getByTestId('archive-plain-confirm')).toBeVisible()
    await page.waitForTimeout(600)
    expect(writes).toEqual([])
    await expect(submit).toBeVisible()
    await submit.tap()
    await expect.poll(() => writes.map(({ method }) => method)).toEqual(['DELETE'])
  })
}

for (const [width, height] of [
  [320, 800],
  [375, 760],
  [390, 760],
] as const) {
  for (const gap of [0, 100, 250, 450]) {
    test(`${width} x ${height}: a second tap ${gap} ms later just above the sheet changes nothing, the next press archives`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      await mockAuthAs(page, USERS.admin)
      await mockNothingAttached(page)
      const writes = writesOf(page)
      await page.goto('/users')
      const sheet = page.getByRole('alertdialog')
      const row = page.getByTestId(`user-row-${HR.id}`)
      const touch = await page.context().newCDPSession(page)
      const openBySwipe = async () => {
        const content = row.getByTestId('user-swipe-content')
        const box = (await content.boundingBox())!
        const at = (px: number) => ({
          touchPoints: [{ x: box.x + box.width - px, y: box.y + box.height / 2 }],
        })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(40) })
        for (const px of [70, 110, 150, 190, 220])
          await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(px) })
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await content.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
        const archive = row
          .getByTestId('user-swipe-actions')
          .getByText(assertInCatalog(uk, 'Архівувати'), { exact: true })
        const { x, width: w } = (await archive.boundingBox())!
        await archive.tap()
        return x + w / 2
      }
      // Where the sheet comes to rest.
      await openBySwipe()
      await expect(page.getByTestId('archive-plain-confirm')).toBeVisible()
      await page.waitForTimeout(600)
      const { y } = (await sheet.boundingBox())!
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)

      const x = await openBySwipe()
      await page.waitForTimeout(gap)
      // So near, the browser gives the tap to the sheet itself.
      await page.touchscreen.tap(x, y - 9)
      await page.waitForTimeout(600)
      await expect(sheet).toBeVisible()
      await page.getByTestId('archive-confirm-submit').tap()
      await expect.poll(() => writes.map(({ method }) => method)).toEqual(['DELETE'])
    })
  }
}

for (const gap of [100, 250, 450]) {
  test(`a second tap on «Зберегти» after ${gap} ms does not take the save back`, async ({
    page,
  }) => {
    await mockAuthAs(page, USERS.junior)
    await keepSelfWrites(page, USERS.junior)
    const writes = writesOf(page)
    await page.goto('/profile')
    await page.getByRole('button', { name: assertInCatalog(uk, 'Змінити контакти') }).tap()
    await page.getByLabel('Telegram').fill('@e2e_double_tap')
    const save = page.getByTestId('section-edit-save')
    await save.click({ trial: true })
    await doubleTap(page, save, gap)

    const undo = page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') })
    await expect(page.getByText(assertInCatalog(uk, 'Telegram збережено')).last()).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.waitForTimeout(600)
    expect(writes).toEqual([{ method: 'PATCH', body: { telegram: '@e2e_double_tap' } }])
    await undo.tap()
    await expect.poll(() => writes.length).toBe(2)
  })
}

for (const gap of [100, 250, 450]) {
  test(`320 px: a second tap on «Зберегти» of a team after ${gap} ms does not take the save back`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await mockAuthAs(page, USERS.admin)
    await keepTeamWrites(page, TEAMS[0]!)
    const writes = writesOf(page, 'teams')
    await page.goto(`/team/${TEAMS[0]!.id}`)
    await page.getByTestId('team-edit-button').tap()
    await page.getByPlaceholder(assertInCatalog(uk, 'Назва команди')).fill('Omega')
    const save = page.getByTestId('team-edit-dialog-submit')
    await save.click({ trial: true })
    await doubleTap(page, save, gap)

    const undo = page.getByRole('button', { name: assertInCatalog(uk, 'Скасувати') })
    await expect(page.getByTestId('team-edit-dialog')).toHaveCount(0)
    await expect(undo).toBeVisible()
    await page.waitForTimeout(600)
    expect(writes.map(({ method }) => method)).toEqual(['PATCH'])
    await undo.tap()
    await expect.poll(() => writes.length).toBe(2)
  })
}

for (const [width, by] of [
  [320, 'tap'],
  [375, 'tap'],
  [768, 'tap'],
  [1440, 'mouse'],
] as const) {
  for (const gap of [100, 250, 450]) {
    test(`${width} px, ${by}: the archive of a profile takes one answer for two presses ${gap} ms apart`, async ({
      page,
    }) => {
      const twice = async (target: Locator) => {
        await target.click({ trial: true })
        if (by === 'tap') return doubleTap(page, target, gap)
        const { x, y, width: w, height: h } = (await target.boundingBox())!
        await page.mouse.click(x + w / 2, y + h / 2)
        await page.waitForTimeout(gap)
        await page.mouse.click(x + w / 2, y + h / 2)
      }
      await page.setViewportSize({ width, height: 812 })
      await mockAuthAs(page, USERS.admin)
      await mockNothingAttached(page)
      const writes = writesOf(page)
      await page.goto(`/profile/${HR.id}`)
      await page.getByTestId('admin-actions-trigger').click()
      await twice(page.getByRole('menuitem', { name: assertInCatalog(uk, 'Архівувати') }))

      const submit = page.getByTestId('archive-confirm-submit')
      await expect(page.getByTestId('archive-plain-confirm')).toBeVisible()
      await page.waitForTimeout(600)
      expect(writes).toEqual([])
      await expect(page.getByRole('alertdialog')).toBeVisible()

      await twice(submit)
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      const undo = page.getByRole('button', { name: assertInCatalog(uk, 'Відновити') })
      await expect(undo).toBeVisible()
      await page.waitForTimeout(600)
      expect(writes.map(({ method }) => method)).toEqual(['DELETE'])
      await undo.click()
      await expect.poll(() => writes.map(({ method }) => method)).toEqual(['DELETE', 'POST'])
    })
  }
}

const TWO = [HR, USERS.junior]

/** Two archives, so two messages with an undo stand in the corner: the newest one on top. */
async function archiveTwo(page: Page, width: number) {
  await page.setViewportSize({ width, height: 812 })
  await mockAuthAs(page, USERS.admin)
  await page.route(new RegExp(`${API_RE}/users/[^/]+/archive-impact$`), (r) =>
    jsonValid(r, archiveImpactSchema, {
      type: 'user',
      role: 'HR',
      teamsCount: 0,
      pendingTransactions: [],
    }),
  )
  const undone: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/unarchive'))
      undone.push(r.url().split('/').at(-2)!)
  })
  await page.goto('/users')
  const undo = page.getByRole('button', { name: assertInCatalog(uk, 'Відновити'), exact: true })
  for (const [at, { id }] of TWO.entries()) {
    await page.getByTestId(`user-row-${id}`).getByRole('link').first().dispatchEvent('contextmenu')
    await page.getByRole('button', { name: assertInCatalog(uk, 'Архівувати користувача') }).tap()
    await expect(page.getByTestId('archive-plain-confirm')).toBeVisible()
    await page.waitForTimeout(600)
    await page.getByTestId('archive-confirm-submit').tap()
    await expect(undo).toHaveCount(at + 1)
  }
  await page.waitForTimeout(600)
  return { undone, undo }
}

for (const width of [320, 375]) {
  for (const contact of [80, 400]) {
    test(`${width} px: a finger held ${contact} ms that goes up over a message that came down undoes nothing more`, async ({
      page,
    }) => {
      const { undone, undo } = await archiveTwo(page, width)
      const { x, y, width: w, height: h } = (await undo.last().boundingBox())!
      const touch = await page.context().newCDPSession(page)
      // The finger comes down while both messages stand.
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: x + w / 2, y: y + h / 2 }],
      })
      // The first tap of the double one is answered only now.
      await undo.last().evaluate((el: HTMLElement) => el.click())
      await expect(undo).toHaveCount(1)
      const heard = page.evaluate(
        () =>
          new Promise<string>((resolve) =>
            window.addEventListener(
              'click',
              (e) => resolve((e.target as Element).closest('button')?.textContent ?? ''),
              { capture: true, once: true },
            ),
          ),
      )
      // The contact time is what the case is about.
      await page.waitForTimeout(contact)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      // The browser does give the click to the other message.
      expect(await heard).toBe(assertInCatalog(uk, 'Відновити'))
      await page.waitForTimeout(600)
      expect(undone).toEqual([TWO[0]!.id])

      await undo.tap()
      await expect.poll(() => undone).toEqual(TWO.map(({ id }) => id))
    })
  }

  for (const gap of [0, 100, 250, 450]) {
    test(`${width} px: two taps ${gap} ms apart on the lower of two undo messages undo one archive`, async ({
      page,
    }) => {
      const { undone, undo } = await archiveTwo(page, width)

      // The newest message is on top; the lower one is of the first archive.
      const lower = (await undo.last().boundingBox())!
      await doubleTap(page, undo.last(), gap)
      await expect(undo).toHaveCount(1)
      // The upper message has come down: its button is where the finger was.
      const came = (await undo.boundingBox())!
      expect(came.y).toBeLessThanOrEqual(lower.y + lower.height / 2)
      expect(came.y + came.height).toBeGreaterThanOrEqual(lower.y + lower.height / 2)
      await page.waitForTimeout(600)
      expect(undone).toEqual([TWO[0]!.id])

      await undo.tap()
      await expect.poll(() => undone).toEqual(TWO.map(({ id }) => id))
    })
  }
}

// On a slow phone the second finger is down before the first message has left.
for (const [first, second] of [
  [80, 80],
  [80, 400],
  [400, 400],
] as const) {
  test(`375 px, a slow phone: two taps of ${first} and ${second} ms on the lower of two undo messages undo one archive`, async ({
    page,
  }) => {
    const { undone, undo } = await archiveTwo(page, 375)
    const { x, y, width, height } = (await undo.last().boundingBox())!
    const at = [{ x: x + width / 2, y: y + height / 2 }]
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 8 })
    const sent: Promise<unknown>[] = []
    // Not awaited one by one: fingers do not wait for the page to keep up.
    const touch = (type: 'touchStart' | 'touchEnd') =>
      sent.push(
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : at }),
      )
    touch('touchStart')
    await page.waitForTimeout(first)
    touch('touchEnd')
    touch('touchStart')
    await page.waitForTimeout(second)
    touch('touchEnd')
    await Promise.all(sent)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await expect(undo).toHaveCount(1)
    await page.waitForTimeout(600)
    expect(undone).toEqual([TWO[0]!.id])

    await undo.tap()
    await expect.poll(() => undone).toEqual(TWO.map(({ id }) => id))
  })
}

/** The archive of the mock server: who is brought back is gone from its next answer. */
async function mockArchive(page: Page) {
  const archived = ['Анна Архівна', 'Богдан Архівний', 'Віра Архівна'].map((displayName, at) => ({
    ...HR,
    id: `00000000-0000-4000-8000-0000000000a${at}`,
    email: `archived.${at}@example.com`,
    displayName,
    archivedAt: '2026-12-01T10:00:00.000Z',
  }))
  const back: string[] = []
  await page.route(/\/api\/users\?archived=true/, (route) =>
    answerUsersList(
      route,
      archived.filter(({ id }) => !back.includes(id)),
    ),
  )
  await page.route(/\/api\/users\/[^/]+\/unarchive$/, (route) => {
    back.push(route.request().url().split('/').at(-2)!)
    return route.fallback()
  })
  return { archived, back }
}

for (const [width, by] of [
  [320, 'tap'],
  [375, 'tap'],
  [768, 'tap'],
  [1440, 'mouse'],
] as const) {
  for (const gap of [100, 250, 450, 700]) {
    test(`${width} px, ${by}: two presses ${gap} ms apart bring one person back, the next one waits`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 })
      await mockAuthAs(page, USERS.admin)
      const { archived, back } = await mockArchive(page)
      const [first, second] = archived
      await page.goto('/users?status=archived')
      const row = (id: string) => page.getByTestId(`user-row-${id}`)
      const button = (id: string) => row(id).getByRole('button', { name: /^Відновити з архіву/ })
      await expect(row(first!.id)).toBeVisible()
      await row(first!.id).hover()
      const before = await Promise.all(
        archived.map(async ({ id }) => (await row(id).boundingBox())!.y),
      )
      const { x, y, width: w, height: h } = (await button(first!.id).boundingBox())!
      const press = () =>
        by === 'tap'
          ? page.touchscreen.tap(x + w / 2, y + h / 2)
          : page.mouse.click(x + w / 2, y + h / 2)
      await press()
      await page.waitForTimeout(gap)
      await press()
      await page.waitForTimeout(600)
      expect(back).toEqual([first!.id])

      await expect(row(first!.id)).toContainText(assertInCatalog(uk, 'Відновлено'))
      // The words are twice on the page: in the corner and for a screen reader.
      await expect(
        page
          .locator('[data-feedback]')
          .getByText(`Користувача відновлено: ${first!.displayName}`, { exact: true }),
      ).toBeVisible()
      await expect(button(first!.id)).toHaveCount(0)
      const after = await Promise.all(
        archived.map(async ({ id }) => (await row(id).boundingBox())!.y),
      )
      expect(after).toEqual(before)

      // A press of its own works at once.
      if (by === 'mouse') await row(second!.id).hover()
      await button(second!.id).click()
      await expect.poll(() => back).toEqual([first!.id, second!.id])

      // The list asked for anew has only who is left.
      await page.getByRole('searchbox').first().fill('Архівн')
      await expect(row(first!.id)).toHaveCount(0)
      await expect(row(archived[2]!.id)).toBeVisible()
    })
  }
}

for (const width of [320, 375]) {
  for (const gap of [100, 250, 450]) {
    test(`${width} px: two taps ${gap} ms apart take off one technology`, async ({ page }) => {
      await page.setViewportSize({ width, height: 812 })
      await mockAuthAs(page, USERS.junior)
      const writes = writesOf(page)
      await page.goto('/profile')
      await page.getByTestId('profile-edit-work').tap()
      // Technologies of equal width: the crosses stand in the same place.
      const tech = page.getByTestId('tech-chip-remove')
      const input = page.getByPlaceholder(assertInCatalog(uk, 'Почніть вводити: React, Node.js'))
      await expect(input).toBeVisible()
      while (await tech.count()) {
        await tech.first().tap()
        await page.waitForTimeout(600)
      }
      for (const tag of ['zza', 'zzb', 'zzc']) {
        await input.fill(tag)
        await input.press('Enter')
      }
      await expect(tech).toHaveCount(3)
      await page.waitForTimeout(600)
      await doubleTap(page, tech.first(), gap)
      await page.waitForTimeout(600)
      await page.getByTestId('section-edit-save').tap()
      await expect
        .poll(() => writes)
        .toEqual([{ method: 'PATCH', body: { techStack: ['zzb', 'zzc'] } }])
    })

    test(`${width} px: two taps ${gap} ms apart add one role, take off one chip`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 })
      await mockAuthAs(page, USERS.senior)
      const writes = writesOf(page)
      await page.goto('/profile')
      await page.getByTestId('profile-edit-work').tap()
      const chips = page.getByTestId(/^roles-section-chip-/)
      await expect(chips).toHaveCount(2)
      await page.waitForTimeout(600)

      // The cross of the first chip: the second chip comes in its place.
      await doubleTap(page, page.getByTestId(/^roles-section-remove-/).first(), gap)
      await expect(chips).toHaveCount(1)
      await page.waitForTimeout(600)
      await expect(chips).toHaveCount(1)

      // A row of the list stays where it is, and says that it is chosen.
      await page.getByTestId('roles-section-add-trigger').tap()
      const option = page.getByTestId('roles-section-option-BACKEND_ENGINEER')
      await option.click({ trial: true })
      const before = await option.boundingBox()
      await doubleTap(page, option, gap)
      await expect(option).toContainText(assertInCatalog(uk, 'вже обрано'))
      expect(await option.boundingBox()).toEqual(before)
      await page.waitForTimeout(600)
      await option.tap()
      await expect(option).not.toContainText(assertInCatalog(uk, 'вже обрано'))
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('roles-section-popover')).toHaveCount(0)

      await page.getByTestId('section-edit-save').tap()
      await expect
        .poll(() => writes)
        .toEqual([{ method: 'PATCH', body: { technicalRoles: ['FRONTEND_ENGINEER'] } }])
    })

    test(`${width} px: two taps ${gap} ms apart save the availability once`, async ({ page }) => {
      await page.setViewportSize({ width, height: 812 })
      await mockAuthAs(page, USERS.senior)
      const writes = writesOf(page)
      await page.goto('/profile')
      const save = page.getByTestId('senior-availability-save')
      await page.getByTestId('senior-availability-status-busy').tap()
      await save.scrollIntoViewIfNeeded()
      await save.click({ trial: true })
      await doubleTap(page, save, gap)
      await expect(page.getByTestId('feedback-live')).toHaveText(
        assertInCatalog(uk, 'Доступність збережено'),
      )
      await page.waitForTimeout(600)
      expect(writes.map(({ method }) => method)).toEqual(['PUT'])
    })
  }
}
