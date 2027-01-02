/**
 * finance-list-phone.spec.ts: the layout of the phone list that no unit test can see. The search field
 * stays while the list scrolls (M14), the day header stops under it, and the detail of a salary keeps
 * its actions in three rows. Mocked: only the layout is asked.
 */
import { test, expect, API_RE, USERS, mockAuthAs } from '../../fixtures'
import type { Locator, Page } from '@playwright/test'
import { jsonValid } from '../../fixtures/route-helpers'
import { transactionSchema } from '../../../../../packages/shared/src/schemas/finance/transaction'

const DAY_MS = 86_400_000
const at = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY_MS).toISOString()

function row(i: number, over: object = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    type: 'EXPENSE',
    status: 'PAID',
    amount: '200.00',
    currency: 'USD',
    senderId: USERS.admin.id,
    senderName: USERS.admin.displayName,
    senderLabel: null,
    receiverId: null,
    receiverName: null,
    receiverLabel: `Витрата ${i}`,
    projectId: null,
    projectName: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    seniorSharePercent: null,
    createdBy: USERS.admin.id,
    txFromAddress: null,
    notes: null,
    salaryMonth: null,
    txHash: null,
    rejectionReason: null,
    payoutRequestId: null,
    validatedBy: null,
    validatedAt: null,
    txDate: at(Math.floor(i / 3)),
    createdAt: at(Math.floor(i / 3)),
    updatedAt: at(Math.floor(i / 3)),
    ...over,
  }
}

async function openList(page: Page, rows: object[]) {
  await mockAuthAs(page, USERS.admin)
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), rows),
  )
  await page.route(new RegExp(`${API_RE}/transactions/[0-9a-f-]{36}$`), (r) =>
    jsonValid(r, transactionSchema, rows[0]),
  )
  await page.goto('/finance')
  await expect(page.getByTestId('finance-list-row').first()).toBeVisible()
}

const box = async (l: Locator) => (await l.boundingBox())!

for (const size of [
  { width: 320, height: 640 },
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
]) {
  test(`${size.width}: the search field stays, and a day header stops under it`, async ({
    page,
  }) => {
    await page.setViewportSize(size)
    await openList(
      page,
      Array.from({ length: 45 }, (_, i) => row(i + 1)),
    )
    const list = page.getByTestId('finance-list')
    const search = page.getByTestId('finance-list-search')
    const field = page.getByRole('searchbox')
    const before = await box(field)

    await page.getByTestId('finance-list-row').nth(20).scrollIntoViewIfNeeded()
    await page.mouse.move(size.width / 2, size.height / 2)
    await page.mouse.wheel(0, 400)
    await expect.poll(async () => (await box(list)).y).toBeLessThan(-300)

    await expect(field).toBeInViewport({ ratio: 1 })
    const pinned = await box(search)
    expect((await box(field)).y).toBeLessThanOrEqual(before.y)
    // The header of a day in view stands exactly at the lower edge of the pinned block. The day is
    // placed 40 px past that edge first: at the seam of two days the next header pushes this one up.
    const day = list.locator('[data-slot="section-header"]').nth(9)
    const top = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().top)
    const edge = pinned.y + pinned.height
    await page.mouse.wheel(0, (await top(day.locator('..'))) - edge + 40)
    await expect.poll(() => top(day.locator('..'))).toBeLessThan(edge - 30)
    expect(Math.abs((await top(day)) - edge)).toBeLessThanOrEqual(1)
    // Nothing shows through above the field, and the page never scrolls sideways.
    expect(
      await field.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y - 4)
        return !!hit?.closest('[data-testid="finance-list-row"]')
      }),
    ).toBe(false)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
  })
}

test('375: the detail of a salary keeps the money below and the rest above, 44 px each', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openList(page, [
    row(1, {
      type: 'SALARY',
      status: 'PENDING',
      receiverId: USERS.junior.id,
      receiverName: USERS.junior.displayName,
      receiverLabel: null,
      salaryMonth: '2026-11',
    }),
  ])
  await page.getByTestId('finance-list-row').getByRole('button').first().click()
  const actions = page.getByTestId('row-action-buttons')
  await expect(actions.getByRole('button')).toHaveCount(2)
  // Polled: the sheet opens with a scale animation, and a box measured inside it is smaller.
  for (const button of await actions.getByRole('button').all())
    await expect.poll(async () => (await box(button)).height).toBeGreaterThanOrEqual(44)
  // The receipt is offered once, in its own section.
  await expect(page.getByTestId('row-action-receipt')).toHaveCount(1)
  await expect(page.getByTestId('detail-attach-receipt')).toHaveCount(0)
  const header = page.getByTestId('detail-header')
  await header.getByTestId('row-action-more').click()
  await expect(page.getByRole('menuitem')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await header.getByTestId('row-action-edit').click()
  await expect(page.getByTestId('admin-edit-save')).toBeVisible()
})
