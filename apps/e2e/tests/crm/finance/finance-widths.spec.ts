/**
 * finance-widths.spec.ts: widths and heights no unit test can see. The company name of a DROP income
 * takes two lines at most, its row is as high as its skeleton and its amount is whole; the status filter shows its longest
 * label whole. Each is asked with an overlay scrollbar and with a classic one of 15 px. The hint of
 * the empty receipt slot has room above and below. Mocked.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { mockRolePages } from '../../fixtures/role-pages'
import { jsonValid } from '../../fixtures/route-helpers'
import { paginatedDropIncomesSchema } from '../../../../../packages/shared/src/schemas/finance/reports'

const NAME = 'Європейська Технологічна Компанія Партнер Дім' // 45 characters
const NOW = '2026-12-15T09:00:00.000Z'

// Playwright hides the scrollbars of a headless browser, and a hidden one takes no room.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

/**
 * The scrollbar of a desktop browser on Linux or Windows; macOS and phones lay it over the page.
 * The element that scrolls `inside` must really give it that room, or the case proves nothing.
 */
async function setGutter(page: Page, gutter: number, inside: Locator) {
  await page.addStyleTag({
    content: `*::-webkit-scrollbar { width: ${gutter}px; height: ${gutter}px; }`,
  })
  const room = await inside.evaluate((el) => {
    let scroller = el as HTMLElement
    while (getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement!
    return scroller.offsetWidth - scroller.clientWidth
  })
  expect(room, 'the room of the scrollbar').toBe(gutter)
  await page.evaluate(() => document.fonts.load('15px Inter', 'Європейська'))
}

test.describe('the incomes of a DROP by touch', () => {
  test.use({ hasTouch: true, isMobile: true })

  for (const gutter of [0, 15])
    for (const width of [320, 375, 768])
      test(`${width}, scrollbar ${gutter}: the name fits and only its second line moves a row on load`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 812 })
        await page.clock.setFixedTime(NOW)
        await mockRolePages(page, 'DROP')
        // Amounts that leave the type its one line even at 320 with a scrollbar. A wider one is not
        // cut either, but puts the type on a second line.
        const items = (
          [
            ['Atlas Shop', 'pending', 'USD', 1_234_567.89],
            [NAME, 'pending', 'UAH', 12_345.67],
            [NAME, 'paid', 'USDT', 1000],
            ['Atlas Shop', 'paid', 'UAH', 12_345.67],
          ] as const
        ).map(([companyName, status, currency, amount], i) => ({
          id: `e5000000-0000-4000-8000-00000000000${i}`,
          companyName,
          amount,
          currency,
          txDate: null,
          status,
          model: 'declared',
          createdAt: NOW,
        }))
        let answer = () => {}
        const answered = new Promise<void>((done) => (answer = done))
        await page.route(new RegExp(`${API_RE}/finance/drop/me/incomes(\\?.*)?$`), async (r) => {
          await answered
          await jsonValid(r, paginatedDropIncomesSchema, {
            items,
            total: items.length,
            page: 1,
            limit: 20,
          })
        })
        await page.goto('/finance')
        await expect(page.getByTestId('drop-incomes-skeleton')).toBeVisible()
        await setGutter(page, gutter, page.getByTestId('drop-finance-scroll'))

        // `clientHeight` leaves out the line between two rows, which the first one does not have.
        const measured = () =>
          page.getByTestId('drop-incomes-table').evaluate((list) =>
            [...list.querySelectorAll('li')].map((row) => ({
              top: Math.round(row.getBoundingClientRect().top - list.getBoundingClientRect().top),
              height: row.clientHeight,
            })),
          )
        const [first, second, third] = await measured()
        answer()
        const rows = page.locator('[data-testid^="drop-income-row-"]')
        await expect(rows).toHaveCount(items.length)
        const loaded = await measured()
        // A grey row has a name of one line; the long names take a second one of 20 px on a phone.
        const line = width === 768 ? 0 : 20
        expect(loaded.slice(0, 3)).toEqual([
          first,
          { top: second!.top, height: second!.height + line },
          { top: third!.top + line, height: third!.height + line },
        ])
        // One height per number of name lines, whatever the status is.
        const [short, long, longPaid, shortPaid] = loaded.map((row) => row.height)
        expect([longPaid, shortPaid]).toEqual([long, short])

        const names = await page.getByText(NAME, { exact: true }).evaluateAll((els) =>
          els.map((el) => {
            const text = el.firstChild!
            const range = document.createRange()
            const lines: string[] = []
            let last = NaN
            for (let i = 0; i < text.textContent!.length; i++) {
              range.setStart(text, i)
              range.setEnd(text, i + 1)
              const top = Math.round(range.getBoundingClientRect().top)
              if (top !== last) lines.push('')
              last = top
              lines[lines.length - 1] += text.textContent!.charAt(i)
            }
            return lines
          }),
        )
        expect(names).toHaveLength(2)
        // An amount with its currency stands on one line, whole and inside its row.
        const amounts = await rows.evaluateAll((els) =>
          els.map((row) => {
            const el = [...row.querySelectorAll('span')].find((x) =>
              x.textContent!.startsWith('+'),
            )!
            const range = document.createRange()
            range.selectNodeContents(el)
            const text = range.getBoundingClientRect()
            const box = el.parentElement!.getBoundingClientRect()
            const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size
            return { lines, cut: text.right - box.right > 1 }
          }),
        )
        expect(amounts).toEqual(items.map(() => ({ lines: 1, cut: false })))
        for (const lines of names) {
          expect(lines.length).toBeLessThanOrEqual(width === 768 ? 1 : 2)
          // A line ends at a space, never inside a word.
          for (const line of lines.slice(0, -1)) expect(line).toMatch(/ $/)
        }
        expect(
          await page
            .getByTestId('drop-finance-scroll')
            .evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBe(0)
      })
})

for (const { locale, all, longest } of [
  { locale: 'uk', all: 'Усі статуси', longest: 'Очікує підтвердження адміном (готівка)' },
  { locale: 'en', all: 'All statuses', longest: 'Awaiting admin confirmation (cash)' },
] as const)
  for (const gutter of [0, 15])
    test(`${locale}, scrollbar ${gutter}: the longest status is whole and the toolbar holds`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      // `MockUser` has the literal locale of its first entry; the app takes both.
      await mockAuthAs(page, { ...USERS.admin, locale } as typeof USERS.admin)
      await page.goto('/finance')
      const toolbar = page.getByTestId('finance-toolbar')
      await toolbar.getByRole('combobox').filter({ hasText: all }).click()
      await page.getByRole('option', { name: longest, exact: true }).click()
      const status = toolbar.getByRole('combobox').filter({ hasText: longest })
      await expect(status).toBeVisible()
      await setGutter(page, gutter, toolbar)

      for (const width of [1440, 1280, 1024]) {
        await page.setViewportSize({ width, height: 900 })
        const seen = await toolbar.evaluate((bar) => {
          const controls = [...bar.querySelectorAll('button, input')].filter(
            (el) => el.getBoundingClientRect().width > 1,
          )
          // The text of a list is clipped by its own box, so its need is read from the text itself.
          const cut = controls.filter((el) => {
            if (el.getAttribute('role') !== 'combobox') return el.scrollWidth - el.clientWidth > 1
            const label = el.querySelector('span')!
            const range = document.createRange()
            range.selectNodeContents(label)
            const need = [...range.getClientRects()].reduce((sum, r) => sum + r.width, 0)
            return need - label.getBoundingClientRect().width > 1
          })
          const middle = (el: Element) => {
            const r = el.getBoundingClientRect()
            return Math.round(r.top + r.height / 2)
          }
          return {
            cut: cut.map((el) => el.textContent),
            lines: new Set(controls.map(middle)).size,
            spill: bar.scrollWidth - bar.clientWidth,
          }
        })
        expect(seen, `${width}`).toEqual({ cut: [], lines: 1, spill: 0 })
      }
    })

for (const [name, touch] of [
  ['by touch', true],
  ['by mouse', false],
] as const)
  test.describe(`the receipt slot ${name}`, () => {
    test.use({ hasTouch: touch, isMobile: touch })

    for (const width of [320, 360, 375, 480, 768, 1440])
      test(`${width}: 8 px above and below its text, and a picked file moves nothing`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 812 })
        await mockRolePages(page, 'ADMIN')
        // The upload stays on its way: the slot shows the file.
        await page.route(new RegExp(`${API_RE}/documents(/.*)?$`), () => {})
        await page.goto('/finance')
        await page.getByTestId('finance-create-transaction-button').click()
        const block = page.getByTestId('receipt-block')
        await expect(block).toBeVisible()
        await page.evaluate(() => document.fonts.load('13px Inter', 'Перетягніть'))
        const room = await block.getByTestId('receipt-pick').evaluate((el) => {
          const slot = el.parentElement!.getBoundingClientRect()
          const text = document.createRange()
          text.selectNodeContents(el.lastElementChild!)
          const { top, bottom } = text.getBoundingClientRect()
          return Math.min(top - slot.top, slot.bottom - bottom)
        })
        expect(room).toBeGreaterThanOrEqual(8)
        const height = (await block.boundingBox())!.height
        await block.getByTestId('receipt-input-file').setInputFiles({
          name: 'receipt.png',
          mimeType: 'image/png',
          buffer: Buffer.from('receipt'),
        })
        await expect(block.getByTestId('receipt-file')).toBeVisible()
        expect((await block.boundingBox())!.height).toBe(height)
      })
  })
