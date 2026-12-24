import { test, expect, USERS, API_RE } from './fixtures'
import type { Page } from './fixtures'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { jsonValid } from './fixtures/route-helpers'
import { transactionSchema } from '../../../packages/shared/src/schemas/finance/transaction'

/**
 * PR #1213 (SPEC-M-2 / AC6) — ADMIN edits a transaction's business date.
 *
 * Mocked API (no backend): the PATCH handler below plays the server's date policy
 * exactly as docs/business + the PR define it — a changed day older than 31 days
 * needs `backdateReason` (FINANCE_TX_DATE_EDIT_REASON_REQUIRED), and a row with a
 * claimed tx_hash is locked (FINANCE_TX_DATE_LOCKED_ROW). The real policy is covered
 * by admin-edit-tx-date.integration.spec.ts; this spec pins what the OPERATOR sees.
 */

const WINDOW_DAYS = 31
const DAY_MS = 86_400_000

/** Local calendar day `n` days ago as `YYYY-MM-DD` (the picker works in local time). */
function dayAgo(n: number): string {
  const d = new Date(Date.now() - n * DAY_MS)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}
function daysSince(day: string): number {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const today = new Date()
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((todayUtc - Date.UTC(y, m - 1, d)) / DAY_MS)
}

// The envelope `message` the API sends is the English fallback of the code; the dialog
// translates by `code` (CR-M-6), so the banner must show the uk catalog text instead.
const LOCKED_MESSAGE =
  "The date can't be changed: the payment is tied to an on-chain transfer, was paid from the former company account, or already has settlements"
const REASON_REQUIRED_MESSAGE =
  'This date is too far back — enter a reason in the “Reason for changing the date” field'

const STORED_DAY = dayAgo(10)
const IN_WINDOW_DAY = dayAgo(15)
const OUT_OF_WINDOW_DAY = dayAgo(60)

function expenseRow(id: string, extra: object = {}): Record<string, unknown> {
  return {
    id,
    type: 'EXPENSE',
    status: 'PAID',
    amount: '200.00',
    currency: 'USD',
    senderId: USERS.admin.id,
    senderName: USERS.admin.displayName,
    senderLabel: null,
    receiverId: null,
    receiverName: null,
    receiverLabel: 'Прочее',
    projectId: null,
    projectName: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    seniorSharePercent: null,
    createdBy: USERS.admin.id,
    txFromAddress: null,
    notes: 'AWS monthly',
    salaryMonth: null,
    txHash: null,
    rejectionReason: null,
    payoutRequestId: null,
    validatedBy: null,
    validatedAt: null,
    txDate: `${STORED_DAY}T12:00:00.000Z`,
    createdAt: `${dayAgo(11)}T08:00:00.000Z`,
    updatedAt: `${dayAgo(11)}T08:00:00.000Z`,
    ...extra,
  }
}

interface EditPatch {
  txDate?: string
  backdateReason?: string
}

/** Mocks the list + the admin-edit PATCH with the server's date rules; returns the PATCH bodies seen. */
async function mockEdit(page: Page, row: Record<string, unknown>): Promise<EditPatch[]> {
  const patches: EditPatch[] = []
  const json = (status: number, body: unknown) => ({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    r.fulfill(json(200, [row])),
  )
  await page.route(new RegExp(`${API_RE}/transactions/${row['id'] as string}$`), (r) =>
    r.fulfill(json(200, row)),
  )
  await page.route(new RegExp(`${API_RE}/transactions/${row['id'] as string}/admin-edit$`), (r) => {
    const body = r.request().postDataJSON() as EditPatch
    patches.push(body)
    if (body.txDate && body.txDate !== (row['txDate'] as string).slice(0, 10)) {
      if (row['txHash']) {
        return r.fulfill(
          json(400, {
            statusCode: 400,
            code: 'FINANCE_TX_DATE_LOCKED_ROW',
            message: LOCKED_MESSAGE,
            params: {},
          }),
        )
      }
      if (daysSince(body.txDate) > WINDOW_DAYS && !body.backdateReason) {
        return r.fulfill(
          json(400, {
            statusCode: 400,
            code: 'FINANCE_TX_DATE_EDIT_REASON_REQUIRED',
            message: REASON_REQUIRED_MESSAGE,
            params: {},
          }),
        )
      }
      row['txDate'] = `${body.txDate}T12:00:00.000Z`
    }
    return r.fulfill(json(200, row))
  })
  return patches
}

/** Opens the date popover and picks `day`, paging back from the stored day's month. */
async function pickDate(page: Page, fromDay: string, day: string) {
  await page.getByTestId('admin-edit-tx-date').click()
  const calendar = page.getByRole('grid')
  await expect(calendar).toBeVisible()
  const [fy, fm] = fromDay.split('-').map(Number) as [number, number]
  const [ty, tm, td] = day.split('-').map(Number) as [number, number, number]
  const back = (fy - ty) * 12 + (fm - tm)
  for (let i = 0; i < back; i++) {
    await page
      .locator('[data-radix-popper-content-wrapper] button:has(svg.lucide-chevron-left)')
      .click()
  }
  await calendar
    .locator('[role="gridcell"]:not([data-outside="true"]) button')
    .filter({ hasText: new RegExp(`^${td}$`) })
    .click()
  await expect(calendar).toBeHidden()
}

async function openEdit(page: Page) {
  await page.goto('/finance')
  // Each test mocks a single row. Its actions live in the detail on phone and tablet (§3.4), in
  // the row's «…» menu on desktop (§6.3).
  if (page.viewportSize()!.width < 1024) {
    await page.getByTestId('finance-list-row').getByRole('button').first().click()
    await page.getByTestId('row-action-edit').click()
  } else {
    await page
      .getByTestId(/^tx-row-menu-/)
      .first()
      .click()
    await page.getByTestId(/^tx-row-admin-edit-/).click()
  }
  const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('admin-edit-save') })
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('Finance — admin edit of the transaction date (ADMIN)', () => {
  test('a day inside the window saves without a reason; the dialog closes and the new day is stored', async ({
    asAdmin,
  }) => {
    const patches = await mockEdit(asAdmin, expenseRow('tx-date-ok'))
    const dialog = await openEdit(asAdmin)
    await expect(dialog.getByTestId('admin-edit-tx-date-reason')).toHaveCount(0)

    await pickDate(asAdmin, STORED_DAY, IN_WINDOW_DAY)
    // The reason field opens as soon as the day differs from the stored one.
    await expect(dialog.getByTestId('admin-edit-tx-date-reason-input')).toBeVisible()

    await dialog.getByTestId('admin-edit-save').click()
    await expect(dialog).toBeHidden()
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({ txDate: IN_WINDOW_DAY })
    expect(patches[0]).not.toHaveProperty('backdateReason')

    // Re-open: the picker now shows the stored new day.
    const reopened = await openEdit(asAdmin)
    await expect(reopened.getByTestId('admin-edit-tx-date')).toContainText(
      String(Number(IN_WINDOW_DAY.slice(8))).padStart(2, '0'),
    )
  })

  test('a day older than 31 days without a reason shows the reason-required error and keeps the dialog open', async ({
    asAdmin,
  }) => {
    const patches = await mockEdit(asAdmin, expenseRow('tx-date-noreason'))
    const dialog = await openEdit(asAdmin)

    await pickDate(asAdmin, STORED_DAY, OUT_OF_WINDOW_DAY)
    await dialog.getByTestId('admin-edit-save').click()

    const uk = await loadMessages('uk')
    // The form knows the window itself, so nothing is sent. The message is shown once, inline under
    // the reason field (announced via role=alert).
    const message = assertInCatalog(uk, 'Вкажіть причину зміни дати')
    const reasonInput = dialog.getByTestId('admin-edit-tx-date-reason-input')
    await expect(dialog.getByTestId('admin-edit-tx-date-reason-error')).toHaveText(message)
    await expect(dialog.getByRole('alert')).toHaveCount(1)
    await expect(dialog.getByRole('alert')).toHaveText(message)
    await expect(dialog.getByTestId('admin-edit-tx-date-reason-error')).toHaveAttribute(
      'role',
      'alert',
    )
    await expect(dialog.getByText(message)).toHaveCount(1)
    await expect(reasonInput).toHaveAttribute('aria-invalid', 'true')
    await expect(reasonInput).toBeFocused()
    await expect(dialog.getByText(REASON_REQUIRED_MESSAGE)).toHaveCount(0)
    await expect(dialog).toBeVisible()
    expect(patches).toHaveLength(0)
  })

  test('the same older day WITH a reason saves and sends the trimmed reason', async ({
    asAdmin,
  }) => {
    const patches = await mockEdit(asAdmin, expenseRow('tx-date-reason'))
    const dialog = await openEdit(asAdmin)

    await pickDate(asAdmin, STORED_DAY, OUT_OF_WINDOW_DAY)
    await dialog
      .getByTestId('admin-edit-tx-date-reason-input')
      .fill('  late receipt from the vendor  ')
    await dialog.getByTestId('admin-edit-save').click()

    await expect(dialog).toBeHidden()
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({
      txDate: OUT_OF_WINDOW_DAY,
      backdateReason: 'late receipt from the vendor',
    })
  })

  test('a locked row (claimed tx_hash) shows the lock error and the dialog stays open', async ({
    asAdmin,
  }) => {
    const patches = await mockEdit(
      asAdmin,
      expenseRow('tx-date-locked', { txHash: `0x${'ab'.repeat(32)}` }),
    )
    const dialog = await openEdit(asAdmin)

    await pickDate(asAdmin, STORED_DAY, IN_WINDOW_DAY)
    await dialog.getByTestId('admin-edit-save').click()

    const uk = await loadMessages('uk')
    await expect(dialog.getByText(uk['api-error.FINANCE_TX_DATE_LOCKED_ROW']!)).toBeVisible()
    await expect(dialog.getByText(LOCKED_MESSAGE)).toHaveCount(0)
    await expect(dialog).toBeVisible()
    expect(patches).toHaveLength(1)
  })

  test('a row flagged isDateLocked disables the date, explains why, and still saves other fields', async ({
    asAdmin,
  }) => {
    const patches = await mockEdit(
      asAdmin,
      expenseRow('tx-date-flag-locked', { txHash: `0x${'cd'.repeat(32)}`, isDateLocked: true }),
    )
    const dialog = await openEdit(asAdmin)

    await expect(dialog.getByTestId('admin-edit-tx-date')).toBeDisabled()
    await expect(dialog.getByTestId('admin-edit-tx-date-locked-note')).toBeVisible()
    await expect(dialog.getByTestId('admin-edit-tx-date-reason')).toHaveCount(0)

    await dialog.getByLabel('Опис').fill('Оренда сервера')
    await dialog.getByTestId('admin-edit-save').click()
    await expect(dialog).toBeHidden()
    expect(patches).toEqual([{ notes: 'Оренда сервера' }])
  })

  test('a notes-only save does not send txDate at all', async ({ asAdmin }) => {
    const patches = await mockEdit(asAdmin, expenseRow('tx-date-untouched'))
    const dialog = await openEdit(asAdmin)

    await dialog.getByLabel('Опис').fill('Оренда сервера')
    await dialog.getByTestId('admin-edit-save').click()
    await expect(dialog).toBeHidden()
    // Neither `txDate` nor `backdateReason`: only what changed is sent.
    expect(patches).toEqual([{ notes: 'Оренда сервера' }])
  })
})

// PR #1715, fix round 1: Save used to turn grey while the link was still being typed, with no reason.
test.describe('Admin edit: a malformed transaction link', () => {
  for (const size of [
    { width: 320, height: 568 },
    { width: 375, height: 667 },
    { width: 768, height: 1024 },
    { width: 1440, height: 900 },
  ]) {
    test(`a click on Save shows the reason under the field at ${size.width}x${size.height}`, async ({
      asAdmin,
    }) => {
      await asAdmin.setViewportSize(size)
      const patches = await mockEdit(asAdmin, expenseRow('tx-malformed-link'))
      const dialog = await openEdit(asAdmin)
      const uk = await loadMessages('uk')
      const save = dialog.getByTestId('admin-edit-save')

      await dialog.getByTestId('receipt-input-mode-url').click()
      const field = dialog.getByTestId('receipt-input-url-field')
      await field.fill('https://etherscan.io/tx/0xabc')
      await expect(field).toBeFocused()
      await expect(save).toBeEnabled()

      await save.click()
      const reason = dialog.getByRole('alert')
      await expect(reason).toHaveText(
        assertInCatalog(
          uk,
          'Вкажіть повне посилання на транзакцію, наприклад https://etherscan.io/tx/0x…',
        ),
      )
      await expect(reason).toBeInViewport({ ratio: 0.95 })
      await expect(save).toBeEnabled()
      expect(patches).toHaveLength(0)

      await field.fill(`https://etherscan.io/tx/0x${'ab'.repeat(32)}`)
      await expect(reason).toHaveCount(0)
      await save.click()
      await expect(dialog).toBeHidden()
      expect(patches).toHaveLength(1)
    })
  }
})

// Task 1.3, slice 3: an edit has no key and is never repeated by itself, so a lost answer is settled
// by reading the row. The API is mocked; the clock is the page's, so the server limit passes at once.
test.describe('Admin edit: the answer of a save is lost', () => {
  const SERVER_LIMIT_MS = 75_000

  /** The PATCH never answers. `onSave` is what the server did with it before the connection broke. */
  async function loseAnswers(page: Page, row: Record<string, unknown>, onSave: () => void) {
    await page.clock.install()
    await mockEdit(page, row)
    const sent: Record<string, unknown>[] = []
    const url = new RegExp(`${API_RE}/transactions/${row['id'] as string}/admin-edit$`)
    await page.route(url, (r) => {
      sent.push(r.request().postDataJSON() as Record<string, unknown>)
      onSave()
      return r.abort('connectionreset')
    })
    return { sent, answerAgain: () => page.unroute(url) }
  }
  const store = (row: Record<string, unknown>, notes: string) =>
    Object.assign(row, { notes, updatedAt: new Date().toISOString() })

  test('it was saved: the form closes and nothing is sent again', async ({ asAdmin }) => {
    const row = expenseRow('tx-lost-saved')
    const { sent } = await loseAnswers(asAdmin, row, () => store(row, 'Оренда сервера'))
    const dialog = await openEdit(asAdmin)
    await dialog.getByLabel('Опис').fill('Оренда сервера')
    await dialog.getByTestId('admin-edit-save').click()

    await expect(dialog).toBeHidden()
    await expect(asAdmin.getByTestId('edit-pill')).toHaveCount(0)
    expect(sent).toEqual([{ notes: 'Оренда сервера' }])
  })

  test('it was not saved: the row stays held until the check, then the typed text is sent again', async ({
    asAdmin,
  }) => {
    const row = expenseRow('tx-lost-unsaved')
    const { sent, answerAgain } = await loseAnswers(asAdmin, row, () => {})
    const dialog = await openEdit(asAdmin)
    await dialog.getByLabel('Опис').fill('Оренда сервера')
    await dialog.getByTestId('admin-edit-save').click()

    // Without an answer the form closes by itself and the pill keeps the question.
    await expect(dialog).toHaveCount(0)
    const pill = asAdmin.getByTestId('edit-pill')
    await expect(pill).toHaveAttribute('data-phase', 'unknown')
    await pill.click()
    const outcome = dialog.getByTestId('edit-outcome')
    await expect(outcome).toHaveAttribute('data-phase', 'unknown')
    await expect(dialog.getByTestId('admin-edit-save')).toBeDisabled()

    // Hiding the form does not lift the hold: the pill brings back the same question.
    await dialog.getByTestId('admin-edit-cancel').click()
    await expect(dialog).toHaveCount(0)
    await expect(pill).toHaveAttribute('data-phase', 'unknown')
    await pill.click()
    await expect(outcome).toHaveAttribute('data-phase', 'unknown')

    await asAdmin.clock.runFor(SERVER_LIMIT_MS + 1000)
    await expect(outcome).toHaveAttribute('data-phase', 'unchanged')
    await expect(dialog.getByLabel('Опис')).toHaveValue('Оренда сервера')
    expect(sent).toHaveLength(1)

    await answerAgain()
    await dialog.getByTestId('admin-edit-save').click()
    await expect(dialog).toBeHidden()
  })

  test('someone else changed the row: their value is shown before it can be overwritten', async ({
    asAdmin,
  }) => {
    const row = expenseRow('tx-lost-conflict')
    const { sent } = await loseAnswers(asAdmin, row, () => store(row, 'Змінив інший партнер'))
    const dialog = await openEdit(asAdmin)
    await dialog.getByLabel('Опис').fill('Оренда сервера')
    await dialog.getByTestId('admin-edit-save').click()

    await expect(dialog).toHaveCount(0)
    const pill = asAdmin.getByTestId('edit-pill')
    await expect(pill).toHaveAttribute('data-phase', 'unknown')
    await asAdmin.clock.runFor(SERVER_LIMIT_MS + 1000)
    await expect(pill).toHaveAttribute('data-phase', 'check')
    await pill.click()
    await expect(dialog.getByTestId('edit-outcome')).toHaveAttribute('data-phase', 'check')
    await expect(dialog.getByLabel('Опис')).toHaveValue('Змінив інший партнер')
    await expect(dialog.getByTestId('edit-entered')).toContainText('Оренда сервера')
    expect(sent).toHaveLength(1)
  })
})

// The findings round of slice 3 (CR-H-1, CR-M-1, CR-M-4).
test.describe('Admin edit: beside somebody else', () => {
  const NOTES = 'Оренда сервера'
  const store = (row: Record<string, unknown>, notes: string) =>
    Object.assign(row, { notes, updatedAt: new Date().toISOString() })
  async function storeEdits(page: Page, row: Record<string, unknown>) {
    await mockEdit(page, row)
    const sent: Record<string, unknown>[] = []
    await page.route(
      new RegExp(`${API_RE}/transactions/${row['id'] as string}/admin-edit$`),
      (r) => {
        const body = r.request().postDataJSON() as { notes: string }
        sent.push(body)
        return jsonValid(r, transactionSchema, store(row, body.notes))
      },
    )
    return sent
  }

  test('an undo never puts the old text over a newer one', async ({ asAdmin }) => {
    const row = expenseRow('e2000000-0000-4000-8000-000000000021')
    const sent = await storeEdits(asAdmin, row)
    const dialog = await openEdit(asAdmin)
    await dialog.getByLabel('Опис').fill(NOTES)
    await dialog.getByTestId('admin-edit-save').click()
    await expect(dialog).toBeHidden()

    store(row, 'Змінив інший партнер')
    await asAdmin.getByRole('button', { name: 'Скасувати' }).click()
    const pill = asAdmin.getByTestId('edit-pill')
    await expect(pill).toHaveAttribute('data-phase', 'check')
    await expect(pill).toContainText('Транзакцію вже змінили')
    expect(sent).toEqual([{ notes: NOTES }])
    await pill.click()
    await expect(dialog.getByLabel('Опис')).toHaveValue('Змінив інший партнер')
  })

  test('a save without a change sends nothing', async ({ asAdmin }) => {
    const sent = await storeEdits(asAdmin, expenseRow('e2000000-0000-4000-8000-000000000022'))
    const dialog = await openEdit(asAdmin)
    await dialog.getByTestId('admin-edit-save').click()
    await expect(dialog).toBeHidden()
    expect(sent).toEqual([])
  })

  test('the row of the docked, changed form gives that form the focus', async ({ asAdmin }) => {
    await asAdmin.setViewportSize({ width: 1440, height: 900 })
    await storeEdits(asAdmin, expenseRow('e2000000-0000-4000-8000-000000000023'))
    const dialog = await openEdit(asAdmin)
    await dialog.getByLabel('Опис').fill(NOTES)
    // The menu that opened the form fades out for 150 ms and still takes a press as one outside it;
    // no person presses «…» again that fast.
    await expect(asAdmin.getByRole('menu')).toHaveCount(0)
    await asAdmin
      .getByTestId(/^tx-row-menu-/)
      .first()
      .click()
    await asAdmin.getByTestId(/^tx-row-admin-edit-/).click()
    await expect(asAdmin.getByTestId('admin-edit')).toBeFocused()
    await expect(asAdmin.getByTestId('edit-dirty-close')).toHaveCount(0)
    await expect(dialog.getByLabel('Опис')).toHaveValue(NOTES)
  })
})
