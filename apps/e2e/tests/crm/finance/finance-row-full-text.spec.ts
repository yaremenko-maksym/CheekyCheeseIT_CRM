/**
 * finance-row-full-text.spec.ts: a row of the profile table shows its recipient, its project and the
 * reason of a refusal whole. Long ones wrap between words and only the row grows. Mocked.
 */
import { test, expect, API_RE, USERS, PROJECTS, mockAuthAs } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'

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
