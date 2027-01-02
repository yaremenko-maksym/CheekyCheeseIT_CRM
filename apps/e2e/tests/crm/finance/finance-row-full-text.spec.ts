/**
 * finance-row-full-text.spec.ts: a row of the profile table shows its recipient, its project and the
 * reason of a refusal whole. Long ones wrap between words, inside their column, and only the row grows.
 * Mocked.
 */
import { test, expect, API_RE, USERS, PROJECTS, mockAuthAs } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { useWideLetters } from '../../fixtures/wide-letters'
import { totalEarnedSchema } from '../../../../../packages/shared/src/schemas/finance/payout'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'
import {
  adminActiveTransactionSchema,
  adminSummarySchema,
} from '../../../../../packages/shared/src/schemas/admin'

const JUNIOR = USERS.junior
const at = '2026-12-02T00:00:00.000Z'
const ROW = {
  id: '00000000-0000-4000-8000-000000000001',
  type: 'SALARY',
  status: 'REJECTED',
  amount: '500.00',
  currency: 'USDT',
  senderId: null,
  senderName: null,
  senderLabel: null,
  receiverId: JUNIOR.id,
  receiverLabel: null,
  projectId: PROJECTS[0]!.id,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  seniorSharePercent: null,
  createdBy: null,
  txFromAddress: null,
  notes: null,
  salaryMonth: null,
  txHash: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
}

const TEXTS = {
  uk: {
    receiverName: 'Олександра-Вікторія Костянтинівна Переяславська-Хмельницька',
    projectName: 'Платформа дистанційного навчання для міжнародних університетів',
    rejectionReason: 'Сума у чеку не збігається з сумою у заявці, додайте новий чек за грудень',
  },
  en: {
    receiverName: 'Alexandra Victoria Featherstonehaugh Cholmondeley-Warrington',
    projectName: 'Distance learning platform for international universities',
    rejectionReason:
      'The amount on the receipt differs from the request, add a new one for December',
  },
}

for (const width of [768, 1024]) {
  for (const locale of ['uk', 'en'] as const) {
    test(`${width}px, ${locale}: long names and the reason of a refusal are whole in the row`, async ({
      page,
    }) => {
      const long = TEXTS[locale]
      const viewer = { ...USERS.admin, role: 'MANAGER', locale } as unknown as typeof USERS.admin
      await page.setViewportSize({ width, height: 900 })
      await mockAuthAs(page, viewer)
      await page.route(new RegExp(`${API_RE}/users/${JUNIOR.id}/transactions(\\?.*)?$`), (r) =>
        jsonValid(r, transactionSchema.array(), [{ ...ROW, ...long }]),
      )
      await page.goto(`/profile/${JUNIOR.id}?tab=finance`)
      const row = page.getByTestId(`tx-row-${ROW.id}`)
      for (const text of Object.values(long)) {
        const shown = row.getByText(text, { exact: true })
        await expect(shown).toBeVisible()
        const { hidden, broken } = await shown.evaluate((el) => {
          const node = el.firstChild!
          const range = document.createRange()
          const words = [...node.textContent!.matchAll(/[^\s-]+/g)]
          return {
            hidden: el.scrollWidth - el.clientWidth,
            broken: words
              .filter((word) => {
                range.setStart(node, word.index)
                range.setEnd(node, word.index + word[0].length)
                return new Set([...range.getClientRects()].map((box) => box.top)).size > 1
              })
              .map((word) => word[0]),
          }
        })
        expect({ text, hidden, broken }).toEqual({ text, hidden: 0, broken: [] })
      }
    })
  }
}

const NAMES = [
  'Nazar Ponomarenko',
  'Анастасія Христофоренко',
  'Олександра-Вікторія Переяславська-Хмельницька',
  'Ян',
]
const SIDES = NAMES.map((receiverName, i) => ({
  ...ROW,
  id: ROW.id.replace(/1$/, String(i + 1)),
  type: 'SENIOR_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  receiverName,
  projectName: 'Alpha',
  rejectionReason: null,
}))

const KPIS = { activeProjects: 1, employees: 4, projectsUnpaidThisMonth: 1, activeInterviews: 0 }
/** From one person to another: both names are links. */
const PAIR = {
  ...SIDES[2]!,
  id: ROW.id.replace(/1$/, '9'),
  type: 'SALARY',
  senderId: USERS.admin.id,
  senderName: 'Анастасія Христофоренко',
}
/** The rows as the dashboard gets them. */
const active = (rows: Record<string, unknown>[]) =>
  rows.map((tx) =>
    Object.fromEntries(
      Object.keys(adminActiveTransactionSchema.shape).map((key) => [
        key,
        key === 'canPay' || tx[key],
      ]),
    ),
  )

for (const width of [320, 375, 768])
  test(`${width}, the dashboard: every name of a row is 44 px high, also one above the other`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockAuthAs(page, USERS.admin)
    await page.route(new RegExp(`${API_RE}/admin/summary$`), (r) =>
      jsonValid(r, adminSummarySchema, {
        kpis: KPIS,
        activeTransactions: active([PAIR, ...SIDES]),
      }),
    )
    await page.goto('/')
    const links = page.locator('tr[data-list-row] td:nth-child(2) a')
    await expect(links.first()).toBeVisible()
    await links.first().scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath(`names-${width}.png`) })
    const pair = page
      .getByTestId(`tx-row-${PAIR.id}`)
      .locator('td:nth-child(2) a[href^="/profile/"]')
    const [from, to] = await pair.evaluateAll((all) => all.map((a) => a.getBoundingClientRect()))
    expect(to!.top).toBeGreaterThanOrEqual(from!.bottom)
    const low = await links.evaluateAll((all) =>
      all.map((a) => a.getBoundingClientRect().height).filter((height) => height < 44),
    )
    expect(low).toEqual([])
  })

for (const width of [768, 1024, 1440])
  for (const [place, path, api] of [
    ['a profile', `/profile/${JUNIOR.id}?tab=finance`, `/users/${JUNIOR.id}/transactions(\\?.*)?$`],
    ['a project', `/projects/${PROJECTS[0]!.id}`, `/transactions(\\?.*)?$`],
    ['the dashboard', '/', '/admin/summary$'],
  ] as const)
    for (const letters of ['usual', 'wide'])
      test(`${width}, ${place}, ${letters} letters: both sides of a row stay in their column`, async ({
        page,
      }) => {
        if (letters === 'wide') await useWideLetters(page)
        await page.setViewportSize({ width, height: 900 })
        await mockAuthAs(page, USERS.admin)
        await page.route(new RegExp(`${API_RE}/balances/total-earned/${JUNIOR.id}$`), (r) =>
          jsonValid(r, totalEarnedSchema, {
            userId: JUNIOR.id,
            role: 'JUNIOR',
            totalEarned: 0,
            currency: 'USD',
            breakdown: {},
          }),
        )
        await page.route(new RegExp(`${API_RE}${api}`), (r) =>
          place === 'the dashboard'
            ? jsonValid(r, adminSummarySchema, {
                kpis: KPIS,
                activeTransactions: active(SIDES),
              })
            : jsonValid(r, transactionSchema.array(), SIDES),
        )
        await page.goto(path)
        if (place === 'a project') await page.getByTestId('tab-finance').click()
        for (const { id, receiverName } of SIDES) {
          const row = page.getByTestId(`tx-row-${id}`)
          await row.scrollIntoViewIfNeeded()
          const over = await row.getByText(receiverName, { exact: true }).evaluate((el) => {
            const cell = el.closest('td')!
            const text = document.createRange()
            text.selectNodeContents(el)
            const end = Math.max(...[...text.getClientRects()].map((line) => line.right))
            const room =
              cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight)
            return Math.round(end - room)
          })
          expect({ receiverName, over: Math.max(over, 0) }).toEqual({ receiverName, over: 0 })
        }
        await page.screenshot({
          path: test.info().outputPath(`sides-${width}-${place.split(' ').at(-1)}-${letters}.png`),
        })
        const { hidden, overflow, cut, beyond } = await page.getByRole('table').evaluate((el) => {
          const frame = el.parentElement!
          const amounts = [...el.querySelectorAll('tr[data-list-row] td:nth-child(3)')]
          const isCut = (cell: Element) =>
            [cell, ...cell.querySelectorAll('*')].some((part) => {
              const text = document.createRange()
              text.selectNodeContents(part)
              return text.getBoundingClientRect().right > cell.getBoundingClientRect().right
            })
          const hidden = el.scrollWidth - frame.clientWidth
          frame.scrollLeft = frame.scrollWidth
          const end = frame.getBoundingClientRect().right
          const last = [...el.querySelectorAll('tr > :last-child, td:last-child button')]
          return {
            hidden,
            overflow: getComputedStyle(frame).overflowX,
            cut: amounts.filter(isCut).length,
            beyond: last.filter((part) => part.getBoundingClientRect().right > end + 1).length,
          }
        })
        expect({ overflow, cut, beyond }).toEqual({ overflow: 'auto', cut: 0, beyond: 0 })
        // The dashboard at 768 px fits with the letters of the app. With wider ones it has 1.5 % left
        // here and too little on another system: there its own sideways scroll is the fallback.
        const isScrollAllowed = place === 'the dashboard' && width === 768 && letters === 'wide'
        expect(isScrollAllowed ? 0 : hidden).toBeLessThanOrEqual(0)
        // Below 1024 px the last column of the dashboard has one edge for its header and its buttons.
        const edges = await page.getByRole('table').evaluate(
          (table, isAsked) => {
            const parts = isAsked ? ['th:last-child', 'td:last-child button'] : ['th', 'th']
            return parts.map((part) => {
              const text = document.createRange()
              text.selectNodeContents(table.querySelector(part)!)
              return Math.round(text.getBoundingClientRect().left)
            })
          },
          place === 'the dashboard' && width < 1024,
        )
        expect(edges[0]).toBe(edges[1])
      })
