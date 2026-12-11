/**
 * manager-invoices.spec.ts — issue #1615 group 5, the MANAGER INVOICE tab on /documents.
 *
 * Owner decisions 2026-12-11:
 *   D1 — he sees the counterparty and signer names on a scope invoice;
 *   D2 — no PDF on a scope invoice that is not his own (`pdfAvailable: false`, `documentId: null`);
 *   D3 — the INVOICE tab is fed by `GET /api/invoices`; he signs only his own invoices.
 *
 * Mock-based, at a mobile (375) and a large (1440) width. The backend scope and the PDF 404 are
 * proved over real HTTP by `invoices.manager-scope.rbac.integration.spec.ts`.
 */

import { test, expect, type Page } from '@playwright/test'
import { USERS, mockAuthAs, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import type { MockUser } from './fixtures/mock-data'

const MANAGER = {
  ...USERS.junior,
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@cheekycheese.dev',
  displayName: 'Manager User',
  role: 'MANAGER',
} as unknown as MockUser

const OWN_TX = 'b0000000-0000-4000-8000-000000000001'
const SCOPE_TX = 'b0000000-0000-4000-8000-000000000002'
const OWN_DOC = 'c0000000-0000-4000-8000-000000000001'

const COMPANY_SIGNATURE = {
  signerId: USERS.admin.id,
  signerName: USERS.admin.displayName,
  signerRole: 'COMPANY',
  method: 'AUTO_COMPANY',
  signedAt: '2026-12-01T12:00:00.000Z',
  pdfHashShort: 'abc12345',
}

const INVOICES: Record<string, object> = {
  // His own manager-income invoice: PDF available, he signs it.
  [OWN_TX]: {
    transactionId: OWN_TX,
    documentId: OWN_DOC,
    pdfAvailable: true,
    status: 'PENDING',
    type: 'SENIOR_INCOME',
    amount: '1200.00',
    currency: 'USDT',
    counterpartyId: MANAGER.id,
    counterpartyName: MANAGER.displayName,
    projectName: 'AI Platform v2',
    salaryMonth: null,
    signatures: [COMPANY_SIGNATURE],
    createdAt: '2026-12-01T12:00:00.000Z',
  },
  // A scope invoice of his senior, already signed by the senior: names shown, PDF withheld.
  [SCOPE_TX]: {
    transactionId: SCOPE_TX,
    documentId: null,
    pdfAvailable: false,
    status: 'SIGNED',
    type: 'SENIOR_INCOME',
    amount: '3700.00',
    currency: 'USDT',
    counterpartyId: USERS.senior.id,
    counterpartyName: USERS.senior.displayName,
    projectName: 'AI Platform v2',
    salaryMonth: null,
    signatures: [
      COMPANY_SIGNATURE,
      {
        signerId: USERS.senior.id,
        signerName: USERS.senior.displayName,
        signerRole: 'COUNTERPARTY',
        method: 'MANUAL_CLICK',
        signedAt: '2026-12-02T09:00:00.000Z',
        pdfHashShort: 'def67890',
      },
    ],
    createdAt: '2026-12-02T08:00:00.000Z',
  },
}

async function mockInvoices(page: Page): Promise<void> {
  await page.route(new RegExp(`${API_RE}/invoices/([^/?]+)$`), (r) => {
    const tx = new URL(r.request().url()).pathname.split('/').at(-1) ?? ''
    const dto = INVOICES[tx]
    return dto
      ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(dto) })
      : r.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
  await page.route(new RegExp(`${API_RE}/invoices(\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        Object.values(INVOICES).map((dto) => {
          const d = dto as Record<string, unknown>
          return {
            transactionId: d['transactionId'],
            status: d['status'],
            type: d['type'],
            amount: d['amount'],
            currency: d['currency'],
            counterpartyName: d['counterpartyName'],
            createdAt: d['createdAt'],
          }
        }),
      ),
    }),
  )
  // His own invoice's inline PDF preview; unmocked it 401s and logs him out.
  await page.route(new RegExp(`${API_RE}/documents/([^/?]+)/(preview|download)$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        url: 'http://localhost:9000/invoices/mock.pdf',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  )
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
}

for (const width of [375, 1440] as const) {
  test.describe(`MANAGER INVOICE tab (#1615 g5) at ${width}px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockAuthAs(page, MANAGER)
      await mockInvoices(page)
    })

    test('the feed lists his own and his scope invoices with the counterparty names', async ({
      page,
    }) => {
      await page.goto('/documents?category=INVOICE')
      const feed = page.getByTestId('documents-invoice-feed')
      await expect(feed).toBeVisible()
      await expect(page.getByTestId(`invoice-card-${OWN_TX}`)).toBeVisible()
      await expect(page.getByTestId(`invoice-card-${SCOPE_TX}`)).toBeVisible()
      await expect(feed).toContainText(USERS.senior.displayName)
      await expectNoHorizontalOverflow(page)
    })

    test('a scope invoice shows the signer but no PDF and no sign button', async ({ page }) => {
      const uk = await loadMessages('uk')
      await page.goto(`/documents?category=INVOICE&openTx=${SCOPE_TX}`)
      const dialog = page.getByTestId('invoice-detail-dialog')
      await expect(dialog).toBeVisible()
      await expect(page.getByTestId('invoice-pdf-unavailable')).toContainText(
        assertInCatalog(uk, 'PDF бачать лише контрагент і адмін'),
      )
      await expect(page.getByTestId('signature-row-counterparty')).toContainText(
        USERS.senior.displayName,
      )
      await expect(page.getByTestId('invoice-detail-sign-button')).toHaveCount(0)
      await expect(page.getByTestId('invoice-pdf-preview')).toHaveCount(0)
      await expectNoHorizontalOverflow(page)
    })

    test('his own invoice keeps the PDF and offers the sign button', async ({ page }) => {
      await page.goto(`/documents?category=INVOICE&openTx=${OWN_TX}`)
      await expect(page.getByTestId('invoice-detail-dialog')).toBeVisible()
      await expect(page.getByTestId('invoice-detail-sign-button')).toBeVisible()
      await expect(page.getByTestId('invoice-pdf-unavailable')).toHaveCount(0)
      await expectNoHorizontalOverflow(page)
    })
  })
}
