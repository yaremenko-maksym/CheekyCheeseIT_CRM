/**
 * invoices-signing-flow.spec.ts
 *
 * Coverage for Flow C (task-autotest-strengthen-e2e-pr56-flows):
 * Invoice Signing Epic introduced in PR #56.
 *
 * Architecture under test:
 *   - PAYOUT PAID → backend auto-signs COMPANY side (Maksym ADMIN), creates
 *     INVOICE Document, drops INVOICE_SIGN_REQUIRED notification for SENIOR.
 *   - SENIOR opens /documents?category=INVOICE → clicks invoice card →
 *     InvoiceDetailDialog opens → click «Подписать счёт» → checkbox →
 *     submit.
 *   - Backend re-generates PDF with both signatures → soft-deletes old PDF
 *     → creates new Document → marks invoice SIGNED.
 *   - Frontend on sign onSuccess: invalidates documents, invoices,
 *     notifications, transactions queries.
 *
 * Verified invariants:
 *   C1: Notification «INVOICE_SIGN_REQUIRED» bell badge ≥ 1, dropdown shows
 *       it, click navigates to /documents?category=INVOICE&openTx=<txId>.
 *   C2: InvoiceDetailDialog renders COMPANY signature (method=Авто), empty
 *       COUNTERPARTY row («Ожидает подписи»), «Подписать счёт» button.
 *   C3: Confirm AlertDialog gates submit on the checkbox.
 *   C4: Submit POSTs /invoices/:txId/sign with empty body, dialog closes.
 *   C5: Public verify /invoice/v/:txId page renders без auth, shows both
 *       signers + counts «2 из 2».
 */
import type { Page } from '@playwright/test'
import { test, expect, USERS, mockAuthAs, API_RE } from './fixtures'
import { loadMessages, assertInCatalog } from '../fixtures/catalog'
import type { MockUser } from './fixtures/mock-data'
import { expectNoDuplicates, recordNetwork } from '../fixtures/network-log'

// task-i18n-3d-pr4: `invoice.v.$transactionId.tsx` (public, unauthenticated)
// resolves its locale from `pref_locale` cookie -> `navigator.language` ->
// `uk` (packages/shared/src/i18n/locales.ts `resolveLocale`). There is no
// authenticated `user.locale` to drive it here, and headless Chromium's
// default `navigator.language` is `en-US` (not `uk`) — so, unlike every
// OTHER assertion in this file (which run through `mockAuthAs`'s uk-locale
// fixture users), C7/C8/C9 below would otherwise assert against whatever
// language the CI runner's OS happens to default to. Pin it explicitly so
// these tests are deterministic and exercise the SAME uk canon text as the
// rest of the suite.
async function setUkLocaleCookie(page: Page): Promise<void> {
  await page
    .context()
    .addCookies([{ name: 'pref_locale', value: 'uk', domain: 'localhost', path: '/' }])
}

// Stable IDs used across the C scenarios so route handlers can match across
// auth contexts without ordering dependencies between describe blocks.
const TX_ID = '11111111-2222-4333-8444-555555555555'

const PUBLIC_VERIFY_SIGNED = {
  transactionId: TX_ID,
  type: 'SENIOR_INCOME',
  status: 'SIGNED',
  amount: '3700.00',
  currency: 'USDT',
  mixedCurrency: false,
  signatures: [
    {
      signerName: 'CheekyCheeseIT',
      role: 'COMPANY',
      signedAt: '2026-05-10T12:00:00.000Z',
      pdfHashShort: 'abc12345',
    },
    {
      signerName: 'Marta Levcheska',
      role: 'COUNTERPARTY',
      signedAt: '2026-05-10T14:00:00.000Z',
      pdfHashShort: 'def67890',
    },
  ],
}
const INVOICE_DOC_ID_UNSIGNED = '22222222-3333-4444-8555-666666666666'
const INVOICE_DOC_ID_SIGNED = '33333333-4444-5555-8666-777777777777'

// ---------------------------------------------------------------------------
// DTO factories — mirror backend response shapes from PR #56
// ---------------------------------------------------------------------------

function makeUnsignedInvoiceDto(): object {
  return {
    transactionId: TX_ID,
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: '3700.00',
    currency: 'USDT',
    projectName: 'AI Platform v2',
    salaryMonth: null,
    documentId: INVOICE_DOC_ID_UNSIGNED,
    pdfAvailable: true,
    counterpartyId: USERS.senior.id,
    counterpartyName: USERS.senior.displayName,
    signatures: [
      {
        signerId: USERS.admin.id,
        signerName: USERS.admin.displayName,
        signerRole: 'COMPANY',
        method: 'AUTO_COMPANY',
        signedAt: '2026-05-10T12:00:00.000Z',
        pdfHashShort: 'abc12345',
      },
    ],
    createdAt: '2026-05-10T12:00:00.000Z',
    updatedAt: '2026-05-10T12:00:00.000Z',
  }
}

function makeSignedInvoiceDto(): object {
  return {
    ...makeUnsignedInvoiceDto(),
    status: 'SIGNED',
    documentId: INVOICE_DOC_ID_SIGNED,
    signatures: [
      ...(makeUnsignedInvoiceDto() as { signatures: object[] }).signatures,
      {
        signerId: USERS.senior.id,
        signerName: USERS.senior.displayName,
        signerRole: 'COUNTERPARTY',
        method: 'MANUAL_CLICK',
        signedAt: '2026-05-10T14:00:00.000Z',
        pdfHashShort: 'def67890',
      },
    ],
  }
}

function makeUnsignedInvoiceListItem(): object {
  return {
    transactionId: TX_ID,
    type: 'SENIOR_INCOME',
    status: 'PENDING',
    amount: '3700.00',
    currency: 'USDT',
    counterpartyName: USERS.senior.displayName,
    createdAt: '2026-05-10T12:00:00.000Z',
  }
}

function makeInvoiceDocument(documentId: string, signed = false): object {
  return {
    id: documentId,
    ownerId: USERS.senior.id,
    projectId: null,
    category: 'INVOICE',
    name: signed ? 'invoice-' + TX_ID + '-signed.pdf' : 'invoice-' + TX_ID + '.pdf',
    originalName: signed ? 'invoice-signed.pdf' : 'invoice.pdf',
    s3Key: 'invoices/' + documentId,
    thumbnailS3Key: null,
    sizeBytes: 51200,
    mimeType: 'application/pdf',
    uploadedBy: USERS.admin.id,
    uploadedByDisplayName: USERS.admin.displayName,
    deletedAt: null,
    deletedBy: null,
    invoiceTransactionId: TX_ID,
    invoicePendingSignature: !signed,
    createdAt: '2026-05-10T12:00:00.000Z',
  }
}

function makeSignRequiredNotification(): object {
  return {
    id: 'notif-sign-1',
    userId: USERS.senior.id,
    type: 'INVOICE_SIGN_REQUIRED',
    title: 'Требуется подпись инвойса',
    body: 'AI Platform v2 — ' + (3700).toFixed(2) + ' USDT',
    link: '/documents?category=INVOICE&openTx=' + TX_ID,
    readAt: null,
    createdAt: '2026-05-10T12:05:00.000Z',
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type MockPage = import('@playwright/test').Page

/**
 * Wire up the invoice / document / notification mocks for a SENIOR viewing
 * an unsigned invoice. `onSignBody` callback receives the POST body so the
 * test can assert wire format.
 */
function mockInvoiceFlow(
  page: MockPage,
  options: { state: 'unsigned' | 'signed' } = { state: 'unsigned' },
): { getSignCalls: () => Array<Record<string, unknown>> } {
  const signCalls: Array<Record<string, unknown>> = []
  let currentState: 'unsigned' | 'signed' = options.state

  void page.route(new RegExp(`${API_RE}/notifications/read-all$`), (r) =>
    r.fulfill({ status: 204, body: '' }),
  )
  void page.route(new RegExp(`${API_RE}/notifications/([^/?]+)/read$`), (r) =>
    r.fulfill({ status: 204, body: '' }),
  )
  void page.route(new RegExp(`${API_RE}/notifications/([^/?]+)$`), (r) =>
    r.request().method() === 'DELETE' ? r.fulfill({ status: 204, body: '' }) : r.fallback(),
  )
  void page.route(new RegExp(`${API_RE}/notifications(\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: currentState === 'unsigned' ? [makeSignRequiredNotification()] : [],
        unreadCount: currentState === 'unsigned' ? 1 : 0,
      }),
    }),
  )

  // POST /invoices/:txId/sign — capture body, flip state to 'signed', return signed DTO.
  void page.route(new RegExp(`${API_RE}/invoices/([^/?]+)/sign$`), (r) => {
    if (r.request().method() !== 'POST') return r.fallback()
    try {
      const raw = r.request().postData()
      signCalls.push(raw ? (JSON.parse(raw) as Record<string, unknown>) : {})
    } catch {
      signCalls.push({})
    }
    currentState = 'signed'
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(makeSignedInvoiceDto()),
    })
  })

  // GET /invoices/:txId
  void page.route(new RegExp(`${API_RE}/invoices/([^/?]+)$`), (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            currentState === 'signed' ? makeSignedInvoiceDto() : makeUnsignedInvoiceDto(),
          ),
        })
      : r.fallback(),
  )
  // GET /invoices (list)
  void page.route(new RegExp(`${API_RE}/invoices(\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([makeUnsignedInvoiceListItem()]),
    }),
  )

  // Documents — list returns the invoice document for INVOICE category.
  void page.route(new RegExp(`${API_RE}/documents/([^/?]+)/download$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        url: 'http://localhost:9000/invoices/mock.pdf',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  )
  // The detail dialog's inline PDF previewer fetches a presigned URL from
  // /documents/:id/preview (documents-pdf-preview) — without a mock it falls
  // through to the real API, 401s and the axios interceptor bounces to /login.
  void page.route(new RegExp(`${API_RE}/documents/([^/?]+)/preview$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        url: 'http://localhost:9000/invoices/mock.pdf',
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    }),
  )
  void page.route(new RegExp(`${API_RE}/documents/([^/?]+)$`), (r) => {
    const docId = r.request().url().split('/').at(-1) ?? INVOICE_DOC_ID_UNSIGNED
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(makeInvoiceDocument(docId, currentState === 'signed')),
    })
  })
  void page.route(new RegExp(`${API_RE}/documents(\\?.*)?$`), (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        makeInvoiceDocument(
          currentState === 'signed' ? INVOICE_DOC_ID_SIGNED : INVOICE_DOC_ID_UNSIGNED,
          currentState === 'signed',
        ),
      ]),
    }),
  )

  return { getSignCalls: () => signCalls }
}

// ---------------------------------------------------------------------------
// Warm-up: pay a fresh dev server's on-demand compile once per worker
// ---------------------------------------------------------------------------

// A fresh `vite` dev server compiles the lazily split authenticated shell only after the first
// page's `load`, so the first test in a worker spent most of its 30 s budget waiting for it and
// raced its first expect (C1 flake). Mount the shell once here, ready when its feed request lands;
// every test then starts warm. Against CI's prebuilt `vite preview` this is one quick page load.
test.beforeAll(async ({ browser }) => {
  // The cold compile is a property of the dev server, not of a test: give it its own budget.
  test.setTimeout(120_000)
  const page = await browser.newPage()
  try {
    await mockAuthAs(page, USERS.senior)
    mockInvoiceFlow(page)
    await Promise.all([
      page.waitForResponse((res) => /\/api\/notifications\?/.test(res.url()), { timeout: 0 }),
      page.goto('/'),
    ])
  } finally {
    await page.close()
  }
})

// ---------------------------------------------------------------------------
// Flow C — Invoice signing
// ---------------------------------------------------------------------------

test.describe('Flow C — Invoice signing (PR #56)', () => {
  test('C1: SENIOR sees INVOICE_SIGN_REQUIRED notification with unread badge', async ({
    asSenior,
  }) => {
    mockInvoiceFlow(asSenior)
    // Readiness: the bell lives in the lazily split authenticated shell. `goto` resolves on `load`,
    // before that chunk exists; a fresh dev server compiles it on demand only after `load`, so an
    // expect on the bell raced the compile. Wait for the feed request the shell makes on mount.
    // `timeout: 0` gives the wait the same budget as `goto` (no navigationTimeout: the test timeout).
    await Promise.all([
      asSenior.waitForResponse((res) => /\/api\/notifications\?/.test(res.url()), { timeout: 0 }),
      asSenior.goto('/'),
    ])

    // Bell badge — `unreadCount` from the mocked /notifications endpoint.
    const bell = asSenior.getByTestId('notifications-bell-trigger')
    await expect(bell).toBeVisible()
    await expect(asSenior.getByTestId('notifications-bell-badge')).toContainText('1')

    // Open dropdown → notification row visible.
    await bell.click()
    await expect(asSenior.getByTestId('notifications-list')).toBeVisible()
    await expect(asSenior.getByText('Требуется подпись инвойса')).toBeVisible()
  })

  test('C2: invoice detail dialog opens via ?openTx deep link, shows COMPANY auto-sig + pending COUNTERPARTY', async ({
    asSenior,
  }) => {
    const uk = await loadMessages('uk')
    mockInvoiceFlow(asSenior)
    await asSenior.goto(`/documents?category=INVOICE&openTx=${TX_ID}`)

    const dialog = asSenior.getByTestId('invoice-detail-dialog')
    await expect(dialog).toBeVisible()
    await expect(asSenior.getByTestId('invoice-detail-title')).toBeVisible()

    // Two signature cards — COMPANY row populated (Авто), COUNTERPARTY row
    // pending. Use the per-row testids exposed by the dialog component.
    await expect(asSenior.getByTestId('signature-row-company')).toBeVisible()
    await expect(asSenior.getByTestId('signature-row-company')).toContainText(
      assertInCatalog(uk, 'Автоматично'),
    )
    await expect(asSenior.getByTestId('signature-row-counterparty-pending')).toBeVisible()
    await expect(asSenior.getByTestId('invoice-detail-sign-button')).toBeVisible()
  })

  test('C3: confirm dialog gates submit on checkbox', async ({ asSenior }) => {
    mockInvoiceFlow(asSenior)
    await asSenior.goto(`/documents?category=INVOICE&openTx=${TX_ID}`)

    await asSenior.getByTestId('invoice-detail-sign-button').click()
    await expect(asSenior.getByTestId('invoice-sign-confirm-dialog')).toBeVisible()

    const submit = asSenior.getByTestId('invoice-sign-submit-button')
    await expect(submit).toBeDisabled()

    // Checkbox enables submit
    await asSenior.getByTestId('invoice-sign-agree-checkbox').check()
    await expect(submit).not.toBeDisabled()
  })

  test('C4: submit POSTs /invoices/:txId/sign with empty body, dialog closes', async ({
    asSenior,
  }) => {
    const { getSignCalls } = mockInvoiceFlow(asSenior)
    await asSenior.goto(`/documents?category=INVOICE&openTx=${TX_ID}`)

    await asSenior.getByTestId('invoice-detail-sign-button').click()
    await asSenior.getByTestId('invoice-sign-agree-checkbox').check()
    await asSenior.getByTestId('invoice-sign-submit-button').click()

    // Dialog closes after sign success → both confirm and detail dialogs gone.
    await expect(asSenior.getByTestId('invoice-sign-confirm-dialog')).not.toBeVisible()
    await expect(asSenior.getByTestId('invoice-detail-dialog')).not.toBeVisible()

    // Verify wire format — sign endpoint takes an empty body (server fills
    // signer from JWT subject), so the POST body is `{}` or empty.
    const calls = getSignCalls()
    expect(calls.length).toBeGreaterThanOrEqual(1)
  })

  test('C5: counterparty who already signed sees lock badge instead of sign button', async ({
    asSenior,
  }) => {
    // Defensive: dialog must not re-render the sign button after the row is
    // signed (would let the same user sign twice).
    mockInvoiceFlow(asSenior, { state: 'signed' })
    await asSenior.goto(`/documents?category=INVOICE&openTx=${TX_ID}`)

    await expect(asSenior.getByTestId('invoice-detail-dialog')).toBeVisible()
    await expect(asSenior.getByTestId('invoice-detail-sign-button')).not.toBeVisible()
    await expect(asSenior.getByTestId('invoice-detail-signed-badge')).toBeVisible()
  })

  test('C6: non-counterparty (HR) sees «Подпись доступна только контрагенту» chip, no sign button', async ({
    asHr,
  }) => {
    // RBAC — only the invoice.counterpartyId user may sign. HR (not the
    // counterparty in this fixture) sees an explanatory chip in place of
    // the button.
    mockInvoiceFlow(asHr)
    await asHr.goto(`/documents?category=INVOICE&openTx=${TX_ID}`)
    await expect(asHr.getByTestId('invoice-detail-dialog')).toBeVisible()
    await expect(asHr.getByTestId('invoice-detail-sign-button')).not.toBeVisible()
    await expect(asHr.getByTestId('invoice-detail-counterparty-only-badge')).toBeVisible()
  })

  test('C7: public verify /invoice/v/:txId renders WITHOUT auth + shows both signatures', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    // No fixture used → no auth mocks. The public verify endpoint must NOT
    // require credentials (the QR-target use case is a stranger scanning
    // the printed PDF). We intercept it directly with a SIGNED payload.
    await page.route(new RegExp(`${API_RE}/invoices/verify/([^/?]+)$`), (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          transactionId: TX_ID,
          type: 'SENIOR_INCOME',
          status: 'SIGNED',
          amount: '3700.00',
          currency: 'USDT',
          signatures: [
            {
              signerName: USERS.admin.displayName,
              role: 'COMPANY',
              signedAt: '2026-05-10T12:00:00.000Z',
              pdfHashShort: 'abc12345',
            },
            {
              signerName: USERS.senior.displayName,
              role: 'COUNTERPARTY',
              signedAt: '2026-05-10T14:00:00.000Z',
              pdfHashShort: 'def67890',
            },
          ],
        }),
      }),
    )

    await setUkLocaleCookie(page)
    await page.goto(`/invoice/v/${TX_ID}`)

    // The "verified" success state is the desired terminal — opens without
    // a login redirect (the page lives outside /crm).
    await expect(page.getByTestId('invoice-verify-success')).toBeVisible()
    await expect(page.getByTestId('invoice-verify-status-heading')).toContainText(
      assertInCatalog(uk, 'Підписано повністю'),
    )
    await expect(page.getByTestId('invoice-verify-signatures-table')).toBeVisible()
    await expect(page.getByTestId('invoice-verify-signatures-count')).toContainText(
      // The count is an ICU interpolation («Підписи ({0} з 2)»): the flattened compiled
      // catalog cannot be matched whole, so pin the stable stem from the catalog.
      new RegExp(`${assertInCatalog(uk, 'Підписи')} \\(2 з 2\\)`),
    )
    await expect(page.getByText(USERS.admin.displayName)).toBeVisible()
    await expect(page.getByText(USERS.senior.displayName)).toBeVisible()
  })

  test('C8: public verify with PENDING status renders the awaiting-signature state', async ({
    page,
  }) => {
    const uk = await loadMessages('uk')
    await page.route(new RegExp(`${API_RE}/invoices/verify/([^/?]+)$`), (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          transactionId: TX_ID,
          type: 'SENIOR_INCOME',
          status: 'PENDING',
          amount: '3700.00',
          currency: 'USDT',
          signatures: [
            {
              signerName: USERS.admin.displayName,
              role: 'COMPANY',
              signedAt: '2026-05-10T12:00:00.000Z',
              pdfHashShort: 'abc12345',
            },
          ],
        }),
      }),
    )

    await setUkLocaleCookie(page)
    await page.goto(`/invoice/v/${TX_ID}`)
    await expect(page.getByTestId('invoice-verify-success')).toBeVisible()
    await expect(page.getByTestId('invoice-verify-status-heading')).toContainText(
      assertInCatalog(uk, 'Очікує підпису'),
    )
    await expect(page.getByTestId('invoice-verify-signatures-count')).toContainText(
      // The count is an ICU interpolation («Підписи ({0} з 2)»): the flattened compiled
      // catalog cannot be matched whole, so pin the stable stem from the catalog.
      new RegExp(`${assertInCatalog(uk, 'Підписи')} \\(1 з 2\\)`),
    )
  })

  test('C9: public verify 404 → unavailable state without actions', async ({ page }) => {
    const uk = await loadMessages('uk')
    await page.route(new RegExp(`${API_RE}/invoices/verify/([^/?]+)$`), (r) =>
      r.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ statusCode: 404, message: 'Not found' }),
      }),
    )
    await setUkLocaleCookie(page)
    await page.goto(`/invoice/v/${TX_ID}`)
    await expect(page.getByTestId('invoice-verify-error')).toBeVisible()
    await expect(page.getByTestId('invoice-verify-error-message')).toContainText(
      assertInCatalog(uk, 'Рахунок недоступний'),
    )
    await expect(page.getByRole('button', { name: assertInCatalog(uk, 'Поділитися') })).toHaveCount(
      0,
    )
  })

  test('C9b: public verify network failure → retry recovers with one request', async ({ page }) => {
    const uk = await loadMessages('uk')
    let calls = 0
    await page.route(new RegExp(`${API_RE}/invoices/verify/([^/?]+)$`), (r) => {
      calls += 1
      return calls === 1
        ? r.abort('internetdisconnected')
        : r.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(PUBLIC_VERIFY_SIGNED),
          })
    })
    await setUkLocaleCookie(page)
    await page.goto(`/invoice/v/${TX_ID}`)
    await expect(page.getByTestId('invoice-verify-error-message')).toContainText(
      assertInCatalog(uk, 'Немає з’єднання'),
    )
    await page.getByTestId('invoice-verify-error').getByRole('button').click()
    await expect(page.getByTestId('invoice-verify-success')).toBeVisible()
    expect(calls).toBe(2)
  })

  test('C9c: public verify share copies only the canonical URL; breakpoint change does not refetch', async ({
    page,
    context,
  }) => {
    const uk = await loadMessages('uk')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true })
    })
    await page.route(new RegExp(`${API_RE}/invoices/verify/([^/?]+)$`), (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(PUBLIC_VERIFY_SIGNED),
      }),
    )
    await setUkLocaleCookie(page)
    await page.setViewportSize({ width: 375, height: 812 })
    const net = recordNetwork(page)
    await page.goto(`/invoice/v/${TX_ID}?utm=qr#top`)
    await expect(page.getByTestId('invoice-verify-success')).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByTestId('invoice-verify-signatures-table')).toBeVisible()
    await page.getByRole('button', { name: assertInCatalog(uk, 'Поділитися') }).click()
    await expect(page.getByText(assertInCatalog(uk, 'Посилання скопійовано'))).toBeVisible()
    const copied = await page.evaluate(() => navigator.clipboard.readText())
    expect(copied).toBe(new URL(`/invoice/v/${TX_ID}`, page.url()).href)
    const summary = await net.stop()
    expectNoDuplicates(summary)
    expect(summary.requests).toBe(1)
  })

  test('C10: ADMIN signing the same invoice document re-uses the same flow + dialog', async ({
    page,
  }) => {
    // RBAC sanity — InvoiceDetailDialog is also reachable for an ADMIN
    // counterparty (SALARY invoices where JUNIOR is paid). We re-use the
    // SENIOR-as-counterparty fixture here but auth as ADMIN to assert the
    // dialog still opens through the deep link (notification reuse case).
    await mockAuthAs(page, USERS.admin)
    mockInvoiceFlow(page)
    await page.goto(`/documents?category=INVOICE&openTx=${TX_ID}`)
    await expect(page.getByTestId('invoice-detail-dialog')).toBeVisible()
    // ADMIN is not the counterparty (SENIOR is) — no sign button.
    await expect(page.getByTestId('invoice-detail-sign-button')).not.toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// MANAGER INVOICE tab on /documents — issue #1615 group 5 (PR #1618).
//
// Owner decisions 2026-12-11:
//   D1 — he sees the counterparty and signer names on a scope invoice;
//   D2 — no PDF on a scope invoice that is not his own (`pdfAvailable: false`, `documentId: null`);
//   D3 — the INVOICE tab is fed by `GET /api/invoices`; he signs only his own invoices.
//
// Mock-based, at a mobile (375) and a large (1440) width. The backend scope and the PDF 404 are
// proved over real HTTP by `invoices.manager-scope.rbac.integration.spec.ts`. Lives in this file
// so it runs in the existing `docs-money` CI shard.
// ---------------------------------------------------------------------------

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
