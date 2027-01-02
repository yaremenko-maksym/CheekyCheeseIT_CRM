/**
 * What every role does on an iPhone (WebKit, project `webkit-iphone`, mocked API):
 *   1. every page of its menu opens with its content, no sideways scroll and no uncaught error;
 *   2. its main write goes from opening the page to the changed page, and the request is the right one.
 *
 * How the phone menu itself reaches these pages is `shell-v2.spec.ts`. A mocked spec proves what the
 * UI sends and draws, never that the server accepts it.
 */
import type { Page, Request } from '@playwright/test'
import {
  documentSchema,
  presignedDownloadSchema,
} from '../../../packages/shared/src/schemas/documents'
import {
  payoutRequestSchema,
  transactionSchema,
} from '../../../packages/shared/src/schemas/finance/transaction'
import { invoiceSchema } from '../../../packages/shared/src/schemas/invoices'
import { assertInCatalog, loadMessages } from '../fixtures/catalog'
import { card, cardSenior, MOCK_IDS, mockJobQueue } from '../fixtures/job-queue'
import { settled } from '../fixtures/settled'
import { destinationsOf, SHELL, type ShellRole } from '../fixtures/shell-destinations'
import { API_RE, expect, test, uniqueExplorerTxUrl, USERS } from './fixtures'
import { MOCK_PAYOUT_REQUEST } from './fixtures/mock-routes-finance'
import { mockDocument } from './fixtures/mock-routes-misc'
import {
  mockRolePages,
  openRolePage,
  PAYOUT_REQUEST_ID,
  ROLE_ROW,
  ROLE_USERS,
} from './fixtures/role-pages'
import { jsonValid } from './fixtures/route-helpers'

const T0 = '2026-11-10T09:00:00.000Z'

test.describe('every page of the role opens on an iPhone', () => {
  for (const role of Object.keys(SHELL) as ShellRole[]) {
    for (const { path } of destinationsOf(role)) {
      test(`${role} ${path}`, async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(error.message))
        await mockRolePages(page, role)
        await openRolePage(page, role, path)
        await settled(page)
        const sideways = await page.evaluate(() =>
          [document.documentElement, document.querySelector('#app-content')].map((el) =>
            el ? el.scrollWidth - el.clientWidth : null,
          ),
        )
        expect(sideways, 'px of horizontal scroll: page, #app-content').toEqual([0, 0])
        expect(errors).toEqual([])
      })
    }
  }
})

/** The next write to `/api<path>`; await it after the tap that sends it. */
function nextWrite(page: Page, method: string, path: string): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === method && new URL(request.url()).pathname.endsWith(`/api${path}`),
  )
}

/** `/transactions` and `/transactions/<id>` answer `before`, and `after` once `write` was sent. */
async function rowsChangeAfter(
  page: Page,
  write: Promise<Request>,
  before: Record<string, unknown>[],
  after: Record<string, unknown>[],
): Promise<void> {
  let rows = before
  void write.then(
    () => (rows = after),
    () => undefined, // the test itself awaits `write` and reports the timeout
  )
  await page.route(new RegExp(`${API_RE}/transactions(\\?.*)?$`), (r) =>
    jsonValid(r, transactionSchema.array(), rows),
  )
  // The detail reads its own row: with the shared mock it would draw another transaction.
  await page.route(new RegExp(`${API_RE}/transactions/[0-9a-f-]{36}$`), (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop()
    const row = rows.find((candidate) => candidate['id'] === id)
    return row && r.request().method() === 'GET'
      ? jsonValid(r, transactionSchema, row)
      : r.fallback()
  })
}

async function mockPayoutRequest(page: Page): Promise<void> {
  const request = {
    ...MOCK_PAYOUT_REQUEST,
    id: PAYOUT_REQUEST_ID,
    payableAmount: '740.00',
    contractAddress: `0x${'c'.repeat(40)}`,
  }
  await page.route(new RegExp(`${API_RE}/payout-requests/${PAYOUT_REQUEST_ID}$`), (r) =>
    jsonValid(r, payoutRequestSchema, request),
  )
  await page.route(new RegExp(`${API_RE}/payout-requests$`), (r) =>
    r.request().method() === 'POST'
      ? jsonValid(r, payoutRequestSchema, request, 201)
      : jsonValid(r, payoutRequestSchema.array(), []),
  )
}

/** The row of a transaction in the phone list of `/finance`; its actions are in the detail it opens. */
const financeRow = (page: Page, id: string) =>
  page.locator(`[data-testid="finance-list-row"][data-tx-id="${id}"]`)

test.describe('the main write of the role on an iPhone', () => {
  test('ADMIN records a company expense', async ({ page }) => {
    await mockRolePages(page, 'ADMIN')
    const write = nextWrite(page, 'POST', '/transactions/expense')
    const expense = {
      ...ROLE_ROW.ADMIN,
      id: 'e2000000-0000-4000-8000-0000000000f2',
      type: 'EXPENSE',
      status: 'VALIDATED',
      amount: '321.50',
      senderLabel: null,
      receiverLabel: 'Tax office',
    }
    await rowsChangeAfter(page, write, [ROLE_ROW.ADMIN], [ROLE_ROW.ADMIN, expense])
    await openRolePage(page, 'ADMIN', '/finance')
    await expect(financeRow(page, ROLE_ROW.ADMIN.id)).toBeVisible()
    await expect(financeRow(page, expense.id)).toHaveCount(0)

    await page.getByTestId('finance-create-transaction-button').tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByTestId('create-transaction-kind-trigger').tap()
    await page.getByTestId('create-transaction-type-expense').tap()
    // The picker has closed: only the form is left, and `dialog` means it alone.
    await expect(dialog).toHaveCount(1)
    await dialog.getByTestId('amount-currency-amount-input').pressSequentially('321.5')
    await dialog.getByTestId('create-transaction-expense-category-input').fill('Tax office')
    await dialog.getByTestId('receipt-input-mode-url').tap()
    const receiptExternalUrl = 'https://drive.google.com/receipt.pdf'
    await dialog.getByTestId('receipt-input-url-field').fill(receiptExternalUrl)
    await dialog.getByTestId('create-transaction-submit').tap()

    expect((await write).postDataJSON()).toMatchObject({
      amount: 321.5,
      currency: 'USD',
      expenseScope: 'GENERAL',
      category: 'Tax office',
      receiptExternalUrl,
    })
    await expect(dialog).toBeHidden()
    await expect(financeRow(page, expense.id)).toContainText('321,50')
  })

  test('MANAGER pays a salary', async ({ page }) => {
    const uk = await loadMessages('uk')
    const salary = ROLE_ROW.MANAGER
    await mockRolePages(page, 'MANAGER')
    const write = nextWrite(page, 'PATCH', `/transactions/${salary.id}/pay`)
    await rowsChangeAfter(page, write, [salary], [{ ...salary, status: 'PAID' }])
    await openRolePage(page, 'MANAGER', '/finance')

    const row = financeRow(page, salary.id)
    await expect(row.getByTestId('tx-status-badge-pending')).toBeVisible()
    await row.locator('[data-slot="list-row"]').tap()
    await page.getByTestId('row-action-salary').tap()
    const dialog = page.getByTestId('pay-salary-dialog')
    const receiptExternalUrl = uniqueExplorerTxUrl()
    await dialog.getByTestId('receipt-input-url-field').fill(receiptExternalUrl)
    await dialog.getByRole('button', { name: assertInCatalog(uk, 'Позначити як оплачено') }).tap()

    expect((await write).postDataJSON()).toMatchObject({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: ROLE_USERS.MANAGER.id,
      receiptExternalUrl,
    })
    await expect(dialog).toBeHidden()
    // A paid row shows no status, and its detail offers no payment.
    await expect(row).toBeVisible()
    await expect(row.getByTestId(/^tx-status-badge-/)).toHaveCount(0)
    await expect(page.getByTestId('row-action-salary')).toHaveCount(0)
  })

  test('SENIOR pays the company share of its payout', async ({ page }) => {
    const payout = ROLE_ROW.SENIOR
    await mockRolePages(page, 'SENIOR')
    await mockPayoutRequest(page)
    const write = nextWrite(page, 'PATCH', `/payout-requests/${PAYOUT_REQUEST_ID}/pay`)
    await rowsChangeAfter(page, write, [payout], [{ ...payout, status: 'PAID' }])
    await openRolePage(page, 'SENIOR', '/finance')

    const row = financeRow(page, payout.id)
    await expect(row.getByTestId('tx-status-badge-pending_payment')).toBeVisible()
    await row.locator('[data-slot="list-row"]').tap()
    await page.getByTestId('row-action-pay').tap()
    const dialog = page
      .getByRole('dialog')
      .filter({ has: page.getByTestId('payout-detail-payable') })
    await expect(dialog.getByTestId('payout-detail-payable')).toContainText('740,00')
    const txHash = `0x${'a'.repeat(64)}`
    await dialog.getByTestId('payout-detail-tx-hash-input').fill(txHash)
    await dialog.getByTestId('payout-detail-submit').tap()

    expect((await write).postDataJSON()).toMatchObject({ txHash })
    await expect(dialog).toBeHidden()
    await expect(row).toBeVisible()
    await expect(row.getByTestId(/^tx-status-badge-/)).toHaveCount(0)
    await expect(page.getByTestId('row-action-pay')).toHaveCount(0)
  })

  test('HR submits a senior to a vacancy of the queue', async ({ page }) => {
    await mockRolePages(page, 'HR')
    const submission = {
      id: MOCK_IDS.submission,
      opportunityId: MOCK_IDS.opportunity,
      seniorId: MOCK_IDS.seniorA,
      state: 'TAKEN' as const,
      submittedAt: T0,
      cancelledAt: null,
      version: 1,
      submittedByName: 'HR',
    }
    await mockJobQueue(page, { cardAfterSubmit: card({}, [cardSenior({ submission })]) })
    const write = nextWrite(page, 'POST', `/job-queue/${MOCK_IDS.opportunity}/submissions`)
    await openRolePage(page, 'HR', '/job-queue')

    await page.getByTestId(`job-queue-row-${MOCK_IDS.opportunity}`).tap()
    const submit = page.getByTestId(`job-queue-submit-${MOCK_IDS.seniorA}`)
    await submit.tap()

    expect((await write).postDataJSON()).toMatchObject({ seniorId: MOCK_IDS.seniorA })
    await expect(submit).toHaveCount(0)
    await expect(page.getByTestId(`job-queue-senior-${MOCK_IDS.seniorA}`)).toBeVisible()
  })

  test('JUNIOR signs its salary invoice', async ({ page }) => {
    const txId = ROLE_ROW.JUNIOR.id
    const documentId = 'd5000000-0000-4000-8000-0000000000f2'
    const signature = (role: 'COMPANY' | 'COUNTERPARTY') => ({
      id: `d6000000-0000-4000-8000-00000000000${role === 'COMPANY' ? 1 : 2}`,
      transactionId: txId,
      signerRole: role,
      signerId: role === 'COMPANY' ? USERS.admin.id : USERS.junior.id,
      signerName: role === 'COMPANY' ? USERS.admin.displayName : USERS.junior.displayName,
      signedAt: T0,
      pdfHashShort: 'abc12345',
      method: role === 'COMPANY' ? 'AUTO_COMPANY' : 'MANUAL_CLICK',
    })
    const invoice = {
      transactionId: txId,
      documentId,
      pdfAvailable: true,
      status: 'PENDING',
      type: 'SALARY',
      amount: '560.00',
      currency: 'USDT',
      counterpartyId: USERS.junior.id,
      counterpartyName: USERS.junior.displayName,
      projectName: null,
      salaryMonth: '2026-11',
      signatures: [signature('COMPANY')],
      createdAt: T0,
    }
    const signed = {
      ...invoice,
      status: 'SIGNED',
      signatures: [signature('COMPANY'), signature('COUNTERPARTY')],
    }
    await mockRolePages(page, 'JUNIOR')
    const write = nextWrite(page, 'POST', `/invoices/${txId}/sign`)
    let isSigned = false
    void write.then(
      () => (isSigned = true),
      () => undefined,
    )
    await page.route(new RegExp(`${API_RE}/invoices/${txId}(/sign)?$`), (r) =>
      jsonValid(r, invoiceSchema, isSigned ? signed : invoice),
    )
    await page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
      jsonValid(r, documentSchema.array(), [
        {
          ...mockDocument(USERS.junior.id, documentId, 'invoice-2026-11.pdf'),
          category: 'INVOICE',
          invoiceTransactionId: txId,
          invoicePendingSignature: !isSigned,
        },
      ]),
    )
    await page.route(new RegExp(`${API_RE}/documents/${documentId}/preview$`), (r) =>
      jsonValid(r, presignedDownloadSchema, {
        url: 'http://localhost:9000/mock.pdf',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    )
    // the link of the «sign the invoice» notification
    await page.goto(`/documents?category=INVOICE&openTx=${txId}`)

    await page.getByTestId('invoice-detail-sign-button').tap()
    const submit = page.getByTestId('invoice-sign-submit-button')
    await expect(submit).toBeDisabled()
    await page.getByTestId('invoice-sign-agree-checkbox').tap()
    await submit.tap()

    // the server takes the signer from the session: the request names the invoice and nobody else
    expect((await write).postDataJSON() ?? {}).toEqual({})
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('document-row')).toHaveCount(1)
    await expect(page.getByTestId('document-row-pending-signature')).toHaveCount(0)
  })

  test('DROP requests its payout', async ({ page }) => {
    const income = ROLE_ROW.DROP
    await mockRolePages(page, 'DROP')
    await mockPayoutRequest(page)
    const write = nextWrite(page, 'POST', '/payout-requests')
    await rowsChangeAfter(
      page,
      write,
      [income],
      [{ ...income, payoutRequestId: PAYOUT_REQUEST_ID }],
    )
    await openRolePage(page, 'DROP', '/')

    await page.getByTestId(`drop-in-progress-payout-${income.id}`).tap()
    const modal = page.getByTestId('company-share-payout-modal')
    await modal.getByTestId('company-share-create-payout').tap()

    expect((await write).postDataJSON()).toMatchObject({ transactionIds: [income.id] })
    await expect(modal.getByTestId('company-share-created-notice')).toBeVisible()
    await expect(modal.getByTestId('payout-detail-payable')).toContainText('740,00')
    // The modal stays open and closing it refreshes the page anyway, so look at the page behind it:
    // the same income is still listed and can no longer be requested.
    await expect(page.getByTestId(`drop-in-progress-status-${income.id}`)).toBeVisible()
    await expect(page.getByTestId(`drop-in-progress-payout-${income.id}`)).toHaveCount(0)
  })
})
