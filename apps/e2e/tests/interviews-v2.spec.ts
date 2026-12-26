/**
 * Redesigned Interviews screen, desktop board (≥1024 px), in Chromium and webkit-iphone.
 *
 * Mocked API (`mockAuthAs` + the stateful `mockBoard`), no live database. Covers create, the
 * read view → edit form → unsaved-changes question, moves from the «Дії» menu, the detail and a
 * pointer drag, undo from the snackbar, rollback of a failed move, the hire paths (ADMIN / HR
 * project dialog with exactly one move carrying `project`, SENIOR confirm), delete, the senior
 * filter, and the network contract: no duplicate board requests on load and no refetch when the
 * viewport crosses the 1024 px breakpoint. Phone flows live in `interviews-v2-phone.spec.ts`.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect, mockAuthAs, API_RE, INTERVIEWS, USERS } from './fixtures'
import type { MockUser } from './fixtures/mock-data'
import { mockBoard, nextMove, NEW_INTERVIEW_ID, type BoardMock } from './fixtures/interviews-board'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { recordNetwork, expectNoDuplicates } from '../fixtures/network-log'
import { settled } from '../fixtures/settled'

let uk: Awaited<ReturnType<typeof loadMessages>>
test.beforeAll(async () => {
  uk = await loadMessages('uk')
})
const L = (text: string) => assertInCatalog(uk, text)

const DESKTOP = { width: 1280, height: 800 }

function stages(page: Page) {
  return page.getByRole('list', { name: L('Стадії') })
}
function column(page: Page, label: string) {
  return stages(page).getByRole('listitem', { name: L(label), exact: true })
}
function snackbar(page: Page) {
  return page
    .getByRole('status')
    .filter({ hasText: L('Перенесено на стадію «label»').replace('«label»', '').trim() })
}

async function openBoard(page: Page, user: MockUser): Promise<BoardMock> {
  await page.setViewportSize(DESKTOP)
  await mockAuthAs(page, user)
  const board = await mockBoard(page)
  await page.goto('/interviews')
  await expect(column(page, 'HR-скринінг').getByText('Acme Corp')).toBeVisible()
  return board
}

async function openDetail(page: Page, company: string) {
  await stages(page).getByText(company, { exact: true }).click()
  const sheet = page.getByTestId('interview-detail-sheet')
  await expect(sheet.getByRole('heading', { name: company })).toBeVisible()
  return sheet
}

async function pickStage(page: Page, label: string) {
  const picker = page.getByRole('dialog', { name: L('Перемістити на стадію') })
  await expect(picker).toBeVisible()
  await picker.getByRole('button', { name: L(label), exact: true }).click()
}

async function moveFromMenu(page: Page, company: string, label: string) {
  await page.getByRole('button', { name: L('Дії: title').replace('title', company) }).click()
  await page.getByRole('menuitem', { name: L('Перемістити') }).click()
  await pickStage(page, label)
}

function stageRow(sheet: Locator) {
  return sheet.getByRole('button', { name: new RegExp(`^${L('Стадія')} `) })
}

test.describe('Interviews v2 — desktop board', () => {
  test('SENIOR creates an interview: default stage posts once, another stage adds one move', async ({
    page,
  }) => {
    const board = await openBoard(page, USERS.senior)

    await page.getByRole('button', { name: L('Нова співбесіда') }).click()
    let dialog = page.getByRole('dialog', { name: L('Нова співбесіда') })
    await dialog.getByPlaceholder(L('Наприклад, Northwind Pay')).fill('Gamma Labs')
    await dialog.getByRole('button', { name: L('Створити'), exact: true }).click()

    await expect(column(page, 'HR-скринінг').getByText('Gamma Labs')).toBeVisible()
    expect(board.creates).toEqual([
      { seniorId: USERS.senior.id, companyName: 'Gamma Labs', vacancyUrl: null, callUrl: null },
    ])
    expect(board.moves).toEqual([])

    // A stage other than the default is a second request: the API creates every card in HR_SCREEN.
    board.cards = board.cards.filter((c) => c.id !== NEW_INTERVIEW_ID)
    await page.getByRole('button', { name: L('Нова співбесіда') }).click()
    dialog = page.getByRole('dialog', { name: L('Нова співбесіда') })
    await dialog.getByPlaceholder(L('Наприклад, Northwind Pay')).fill('Delta Soft')
    await dialog.getByRole('combobox', { name: L('Стадія') }).click()
    await page.getByRole('option', { name: L('Технічна'), exact: true }).click()
    const move = nextMove(page)
    await dialog.getByRole('button', { name: L('Створити'), exact: true }).click()
    expect((await move).postDataJSON()).toEqual({
      stage: 'TECH_INTERVIEW',
      position: Number.MAX_SAFE_INTEGER,
    })
    await expect(column(page, 'Технічна').getByText('Delta Soft')).toBeVisible()
    expect(board.creates).toHaveLength(2)
  })

  test('edit: read view first, then the form; a dirty close asks, «Не зберігати» sends nothing, «Зберегти» saves', async ({
    page,
  }) => {
    const board = await openBoard(page, USERS.senior)
    const sheet = await openDetail(page, 'Acme Corp')

    // Read view: no form fields, the edit entry point instead.
    const company = sheet.getByRole('textbox', { name: L('Компанія') })
    await expect(company).toHaveCount(0)
    await expect(sheet.getByRole('link', { name: L('Відкрити вакансію') })).toHaveAttribute(
      'href',
      'https://jobs.acme.com/senior-dev',
    )
    await sheet.getByRole('button', { name: L('Редагувати') }).click()
    await expect(company).toHaveValue('Acme Corp')
    // the form's footer belongs to the dialog, outside the detail body
    const detail = page.getByRole('dialog', { name: L('Співбесіда') })
    await expect(detail.getByRole('button', { name: L('Зберегти'), exact: true })).toBeDisabled()

    await company.fill('Acme Holdings')
    await page.keyboard.press('Escape')
    const unsaved = page.getByTestId('confirm-unsaved-dialog')
    await expect(unsaved).toBeVisible()
    await unsaved.getByTestId('discard-button').click()
    await expect(sheet).toBeHidden()
    expect(board.edits).toEqual([])
    await expect(stages(page).getByText('Acme Corp', { exact: true })).toBeVisible()

    const again = await openDetail(page, 'Acme Corp')
    await again.getByRole('button', { name: L('Редагувати') }).click()
    await again.getByRole('textbox', { name: L('Компанія') }).fill('Acme Holdings')
    await detail.getByRole('button', { name: L('Зберегти'), exact: true }).click()
    await expect(page.getByText(L('Співбесіду збережено'))).toBeVisible()
    expect(board.edits).toHaveLength(1)
    expect(board.edits[0]).toMatchObject({
      id: INTERVIEWS[0]!.id,
      body: { companyName: 'Acme Holdings' },
    })
    // back in the read view, which still covers the board
    await expect(again.getByRole('heading', { name: 'Acme Holdings' })).toBeVisible()
  })

  test('«Дії» menu moves a card; the snackbar undo sends it back to where it was', async ({
    page,
  }) => {
    const board = await openBoard(page, USERS.senior)

    await moveFromMenu(page, 'Acme Corp', 'Англійська')
    await expect(column(page, 'Англійська').getByText('Acme Corp')).toBeVisible()
    // the card that moved keeps the focus, not the page body
    await expect(column(page, 'Англійська').locator(':focus')).toContainText('Acme Corp')
    const toast = snackbar(page)
    await expect(toast).toContainText(
      L('Перенесено на стадію «label»').replace('label', L('Англійська')),
    )
    // polled: the board changes before the request reaches the mock
    await expect
      .poll(() => board.moves)
      .toEqual([{ id: INTERVIEWS[0]!.id, body: { stage: 'ENGLISH_CHECK', position: 0 } }])

    await toast.getByRole('button', { name: L('Скасувати') }).click()
    await expect(column(page, 'HR-скринінг').getByText('Acme Corp')).toBeVisible()
    await expect(column(page, 'Англійська').getByText('Acme Corp')).toHaveCount(0)
    await expect.poll(() => board.moves).toHaveLength(2)
    expect(board.moves[1]).toEqual({
      id: INTERVIEWS[0]!.id,
      body: { stage: 'HR_SCREEN', position: 0 },
    })
  })

  test('detail stage row moves a card through the stage picker', async ({ page }) => {
    const board = await openBoard(page, USERS.senior)
    const sheet = await openDetail(page, 'Acme Corp')
    const row = stageRow(sheet)
    await expect(row).toHaveAccessibleName(`${L('Стадія')} ${L('HR-скринінг')}`)
    await row.click()
    await pickStage(page, 'Фінальна')
    await expect(row).toHaveAccessibleName(`${L('Стадія')} ${L('Фінальна')}`)
    // «Final Stage Corp» already sits in «Фінальна»: the card goes last, at 1.
    await expect
      .poll(() => board.moves)
      .toEqual([{ id: INTERVIEWS[0]!.id, body: { stage: 'FINAL_INTERVIEW', position: 1 } }])
  })

  test('a failed move shows on the board first, then rolls back with an error', async ({
    page,
  }) => {
    const board = await openBoard(page, USERS.senior)
    board.failNextMove()
    const release = board.holdNextMove()

    await moveFromMenu(page, 'Acme Corp', 'Англійська')
    // Optimistic: the card is in its new column while the request is still in flight.
    await expect(column(page, 'Англійська').getByText('Acme Corp')).toBeVisible()
    await expect(column(page, 'HR-скринінг').getByText('Acme Corp')).toHaveCount(0)
    await expect.poll(() => board.moves).toHaveLength(1)

    // The refetch after the failure never answers: only the client's own snapshot can bring the card back.
    await page.route(new RegExp(`${API_RE}/interviews(\\?.*)?$`), (route) =>
      route.request().method() === 'GET' ? new Promise<void>(() => {}) : route.fallback(),
    )
    release()
    await expect(column(page, 'HR-скринінг').getByText('Acme Corp')).toBeVisible()
    await expect(column(page, 'Англійська').getByText('Acme Corp')).toHaveCount(0)
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toBeVisible()
    await expect(snackbar(page)).toHaveCount(0)
  })

  // A SENIOR moves only through «Дії» / the detail: his cards are not draggable (canDragCard).
  test('ADMIN pointer drag drops a card into another column', async ({ page }) => {
    const board = await openBoard(page, USERS.admin)
    const card = column(page, 'HR-скринінг').getByRole('button').filter({ hasText: 'Acme Corp' })
    // over «Beta Startup», the card already in «Технічна»: a column's own centre may sit below the fold
    const target = column(page, 'Технічна').getByRole('button').filter({ hasText: 'Beta Startup' })
    const from = await card.boundingBox()
    const to = await target.boundingBox()
    if (!from || !to) throw new Error('board not laid out')

    const move = nextMove(page)
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    // past the PointerSensor's 8 px activation distance, then across to the column
    await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2, { steps: 4 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()

    expect((await move).postDataJSON()).toMatchObject({ stage: 'TECH_INTERVIEW' })
    await expect(column(page, 'Технічна').getByText('Acme Corp')).toBeVisible()
    await expect(column(page, 'Технічна').locator(':focus')).toContainText('Acme Corp')
    expect(board.moves).toHaveLength(1)
  })

  for (const viewer of ['ADMIN', 'HR'] as const) {
    test(`${viewer} hire: the project dialog opens before any move, then one move carries the project`, async ({
      page,
    }) => {
      const board = await openBoard(page, viewer === 'ADMIN' ? USERS.admin : USERS.hr)

      const sheet = page.getByTestId('interview-detail-sheet')
      if (viewer === 'ADMIN') {
        await moveFromMenu(page, 'Acme Corp', 'Найнято')
      } else {
        await openDetail(page, 'Acme Corp')
        await stageRow(sheet).click()
        await pickStage(page, 'Найнято')
      }

      const dialog = page.getByTestId('create-project-from-hired-dialog')
      await expect(dialog).toBeVisible()
      expect(board.moves).toEqual([])

      await dialog.getByTestId('amount-currency-amount-input').fill('1500')
      await dialog.getByRole('button', { name: L('Створити проєкт') }).click()
      await expect(dialog).toBeHidden()
      // HR still has the detail open, which keeps the board behind it inert: its stage row reads it
      const hired =
        viewer === 'ADMIN'
          ? column(page, 'Найнято').getByText('Acme Corp')
          : sheet.getByRole('button', { name: `${L('Стадія')} ${L('Найнято')}`, exact: true })
      await expect(hired).toBeVisible()
      await settled(page)

      expect(board.moves).toHaveLength(1)
      expect(board.moves[0]!.body).toMatchObject({ stage: 'HIRED', position: 1 })
      expect(board.moves[0]!.body.project).toMatchObject({ rate: 1500 })
    })
  }

  test('the hire project dialog: every control is 44px on touch widths (backlog 552)', async ({
    page,
  }) => {
    await openBoard(page, USERS.admin)
    await moveFromMenu(page, 'Acme Corp', 'Найнято')
    const dialog = page.getByTestId('create-project-from-hired-dialog')
    await expect(dialog).toBeVisible()
    await settled(page)

    const smallControls = () =>
      dialog.locator('button:visible, input:visible, select:visible').evaluateAll((controls) => [
        controls.length,
        controls
          .map((el) => ({ el, box: el.getBoundingClientRect() }))
          .filter(({ box }) => box.height < 44 || box.width < 44)
          .map(({ el, box }) => `${el.outerHTML.slice(0, 90)} ${box.width}x${box.height}`),
      ]) as Promise<[number, string[]]>

    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 800 })
      const [count, small] = await smallControls()
      expect(count).toBeGreaterThan(5)
      expect(small, `controls under 44px at ${width}`).toEqual([])
    }
    // Desktop keeps the compact sizes.
    await page.setViewportSize(DESKTOP)
    expect((await smallControls())[1]).not.toEqual([])
  })

  test('SENIOR hire: a confirm dialog, no project dialog, one plain move', async ({ page }) => {
    const board = await openBoard(page, USERS.senior)
    await moveFromMenu(page, 'Acme Corp', 'Найнято')

    const confirm = page.getByRole('alertdialog', { name: L('Перемістити на стадію «Найнято»?') })
    await expect(confirm).toBeVisible()
    await expect(page.getByTestId('create-project-from-hired-dialog')).toHaveCount(0)
    expect(board.moves).toEqual([])

    await confirm.getByRole('button', { name: L('Перемістити'), exact: true }).click()
    await expect(column(page, 'Найнято').getByText('Acme Corp')).toBeVisible()
    await expect
      .poll(() => board.moves)
      .toEqual([{ id: INTERVIEWS[0]!.id, body: { stage: 'HIRED', position: 1 } }])
  })

  test('ADMIN delete asks first and removes the card', async ({ page }) => {
    const board = await openBoard(page, USERS.admin)
    const sheet = await openDetail(page, 'Acme Corp')
    await sheet.getByRole('button', { name: L('Видалити співбесіду') }).click()
    const confirm = page.getByTestId('confirm-delete-dialog')
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: L('Видалити'), exact: true }).click()

    await expect(stages(page).getByText('Acme Corp', { exact: true })).toHaveCount(0)
    await expect(stages(page).getByText('Beta Startup', { exact: true })).toBeVisible()
    expect(board.deletes).toEqual([INTERVIEWS[0]!.id])
  })

  test('ADMIN «Сеньйор: усі» asks for every board; choosing a senior asks for his', async ({
    page,
  }) => {
    const board = await openBoard(page, USERS.admin)
    await expect(page.getByText(L('Сеньйор: усі'))).toBeVisible()
    expect(new URL(board.boardGets[0]!).searchParams.get('seniorId')).toBe('all')

    await page.getByRole('combobox', { name: L('Сеньйор') }).selectOption(USERS.senior.id)
    await expect(page).toHaveURL(new RegExp(`seniorId=${USERS.senior.id}`))
    await expect(
      page.getByText(L('Сеньйор: name').replace('name', USERS.senior.displayName)),
    ).toBeVisible()
    await expect
      .poll(() => board.boardGets.map((u) => new URL(u).searchParams.get('seniorId')))
      .toContain(USERS.senior.id)
  })
})

test.describe('Interviews v2 — network contract', () => {
  for (const width of [375, 1440]) {
    test(`load at ${width}px issues no duplicate API request`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockAuthAs(page, USERS.admin)
      const board = await mockBoard(page)
      const log = recordNetwork(page)
      await page.goto('/interviews')
      await expect(page.getByText('Acme Corp').first()).toBeVisible()
      await settled(page)
      const summary = await log.stop()

      // read before judged: the board was asked for exactly once
      expect(board.boardGets).toHaveLength(1)
      expect(summary.requests).toBeGreaterThan(0)
      expectNoDuplicates(summary)
    })
  }

  test('crossing the 1024 px breakpoint does not refetch the board', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await mockAuthAs(page, USERS.senior)
    const board = await mockBoard(page)
    await page.goto('/interviews')
    const chips = page.getByRole('radiogroup', { name: L('Стадія') })
    await expect(chips).toBeVisible()
    await settled(page)
    const loaded = board.boardGets.length
    expect(loaded).toBeGreaterThan(0)

    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(column(page, 'HR-скринінг').getByText('Acme Corp')).toBeVisible()
    await expect(chips).toHaveCount(0)
    await settled(page)

    await page.setViewportSize({ width: 375, height: 812 })
    await expect(chips).toBeVisible()
    await expect(stages(page)).toHaveCount(0)
    await settled(page)

    expect(board.boardGets).toHaveLength(loaded)
  })
})
