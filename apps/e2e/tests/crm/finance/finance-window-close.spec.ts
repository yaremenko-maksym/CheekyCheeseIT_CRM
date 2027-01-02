/**
 * finance-window-close.spec.ts: a finance window goes away as it was. It keeps its text, its size and
 * its place until it is gone. Every frame between the press on «Закрити» and the end is measured.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import { jsonValid } from '../../fixtures/route-helpers'
import {
  payoutRequestSchema,
  transactionSchema,
} from '../../../../../packages/shared/src/schemas/finance/transaction'

const ROW = '00000000-0000-4000-8000-000000000001'
const PAYOUT = '00000000-0000-4000-8000-000000000501'
const at = '2026-12-01T00:00:00.000Z'

const BASE = {
  id: ROW,
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '2150.00',
  currency: 'USDT',
  senderId: null,
  senderName: null,
  senderLabel: 'Клієнт',
  receiverId: USERS.senior.id,
  receiverName: 'Сеньйор із довгим іменем та прізвищем',
  receiverLabel: null,
  projectId: null,
  projectName: null,
  receiptDocumentId: null,
  receiptExternalUrl: null,
  seniorSharePercent: null,
  createdBy: USERS.senior.id,
  txFromAddress: null,
  notes: 'Примітка до запису',
  salaryMonth: null,
  txHash: null,
  rejectionReason: null,
  payoutRequestId: null,
  validatedBy: null,
  validatedAt: null,
  txDate: at,
  createdAt: at,
  updatedAt: at,
}
const WINDOWS = [
  ['ValidateDialog', 'validate', {}],
  ['DeleteTransactionDialog', 'delete', { type: 'EXPENSE', status: 'PAID' }],
  ['RestoreTransactionDialog', 'restore', { type: 'EXPENSE', status: 'PAID', deletedAt: at }],
  [
    'SettleSeniorPayoutDialog',
    'settle',
    { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' },
  ],
  ['PaySalaryDialog', 'salary', { type: 'SALARY', currency: 'USD', salaryMonth: '2026-11' }],
  [
    'PayoutDetailDialog',
    'manual-confirm',
    { type: 'PAYOUT', status: 'PENDING_PAYMENT', payoutRequestId: PAYOUT },
  ],
] as const

interface Frame {
  text: string
  width: number
  height: number
  x: number
  y: number
}

for (const width of [320, 1440]) {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    for (const [name, action, over] of WINDOWS) {
      test(`${name}, ${width}px, motion ${reducedMotion}`, async ({ page }) => {
        const row = { ...BASE, ...over }
        await page.emulateMedia({ reducedMotion })
        await page.setViewportSize({ width, height: 800 })
        await mockAuthAs(page, USERS.admin)
        await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
          jsonValid(r, transactionSchema.array(), [row]),
        )
        await page.route(new RegExp(`${API_RE}/transactions/${ROW}$`), (r) =>
          jsonValid(r, transactionSchema, row),
        )
        await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT}$`), (r) =>
          jsonValid(r, payoutRequestSchema, {
            id: PAYOUT,
            seniorId: USERS.senior.id,
            seniorName: USERS.senior.displayName,
            incomeAmount: '4300.00',
            payableAmount: '2150.00',
            contractAddress: `0x${'a'.repeat(40)}`,
            txHash: null,
            txFromAddress: null,
            status: 'PENDING',
            transactions: [],
            createdAt: at,
            updatedAt: at,
          }),
        )
        await page.goto('/finance')
        const line = page.getByTestId('finance-list-row').getByRole('button')
        await page.getByTestId(`tx-row-${ROW}`).or(line).first().click()
        const details = page.getByTestId('detail-head')
        await details.waitFor()
        const entry = page.getByTestId(`row-action-${action}`)
        const more = page.getByTestId('row-action-more')
        await expect(entry.or(more).first()).toBeVisible()
        if (!(await entry.isVisible())) await more.click()
        await entry.click()

        const dialog = page.getByRole('dialog').filter({ hasNot: details }).last()
        await expect(dialog.getByTestId('dialog-close')).toBeVisible()
        await page.waitForLoadState('networkidle')
        await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))

        const frames = await dialog.evaluate(
          (el: HTMLElement) =>
            new Promise<Frame[]>((resolve) => {
              const seen: Frame[] = []
              const look = () => {
                if (!el.isConnected) return resolve(seen)
                const box = el.getBoundingClientRect()
                seen.push({
                  text: el.innerText,
                  width: el.offsetWidth,
                  height: el.offsetHeight,
                  x: Math.round(box.x + box.width / 2),
                  y: Math.round(box.y + box.height / 2),
                })
                requestAnimationFrame(look)
              }
              look()
              el.querySelector<HTMLElement>('[data-testid=dialog-close]')!.click()
            }),
        )
        const first = frames[0]!
        expect(first.text).not.toBe('')
        for (const frame of frames) {
          expect({ ...frame, x: 0, y: 0 }).toEqual({ ...first, x: 0, y: 0 })
          expect(Math.abs(frame.x - first.x)).toBeLessThanOrEqual(1)
          expect(Math.abs(frame.y - first.y)).toBeLessThanOrEqual(1)
        }
      })
    }
  }
}
