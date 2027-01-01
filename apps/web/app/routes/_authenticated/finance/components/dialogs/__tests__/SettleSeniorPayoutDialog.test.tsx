/**
 * task-senior-settle-owner — SettleSeniorPayoutDialog tests.
 *
 * Pins that paying a senior IOU now mirrors the SALARY pay flow (shared
 * FundingSourceFields):
 * 1. The account selector shows every ADMIN partner's personal account — the
 *    company account is gone, and nothing is preselected for a viewer with no
 *    default payer (this suite mocks no viewer; the ADMIN self-default is pinned
 *    in SettleSeniorPayoutDialog.manager.test.tsx).
 * 2. Submitting without a payer makes no call and shows an inline error.
 * 3. Submitting with a partner calls settleSeniorPayoutFromTransaction with
 *    { fundingSource: 'ADMIN_PERSONAL', payerAdminId: <partner>, txDate, receipt* }
 *    (+ `currency` for a DROP settle only).
 * 4. task-remove-settle-currency: a SENIOR settle renders no currency Select —
 *    a senior obligation is always denominated in USDT.
 * 5. task-receipts-frontend: the receipt is MANDATORY — submit is blocked
 *    without it (explorer-only for USDT, file/url toggle otherwise).
 *
 * Strategy: keep the REAL `@tanstack/react-query` hooks (wrapped in a fresh
 * `QueryClientProvider` per render) so `mutation.mutate()` genuinely invokes
 * the component's own `mutationFn` — globally mocking `useMutation` is unsafe
 * here because `ReceiptInput` also calls `useMutation` internally
 * (`useUploadDocument`), and a single captured-fn stub cannot distinguish the
 * two instances (mirrors `CreateTransactionDialog.usdt-income.test.tsx` /
 * `PaySalaryDialog.test.tsx`). Only the API boundary is mocked.
 */
import { resetRowWrites } from '../../../row-writes'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { afterQuietStart } from '@/test/quiet-start'
import { spyOnScroll } from '@/test/scroll-spy'
import { getApiErrorMessage } from '@/lib/axios-utils'

// task-drop-payout-currency: fixed NBU-rate fixture — both the dialog itself
// (expectedAmount) and the inner AmountCurrencyInput fetch this same
// endpoint/cache-key, so a single mock covers both call sites.
const FAKE_RATES = { usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '20260801' }
// Toggled by ONE test (rates-unavailable) to prove the amount field falls
// back to an EMPTY string, never a placeholder, when the NBU rate can't be
// loaded for a genuine cross-currency conversion. Reset in that test's own
// cleanup so it never leaks into the rest of the suite.
let exchangeRateShouldFail = false
// owner addendum (2026-08): toggled by ONE test to prove a graceful, DATED
// fallback (`rateDate` differs from the requested date) surfaces a note to
// the operator. `null` (default) → every OTHER test's plain FAKE_RATES
// response, unaffected. Reset in that test's own cleanup.
let rateDateOverride: string | null = null

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockImplementation((url: string) => {
      if (url.startsWith('/finance/exchange-rate')) {
        if (exchangeRateShouldFail) return Promise.reject(new Error('rates unavailable'))
        if (rateDateOverride && url.includes('?date='))
          return Promise.resolve({ data: { ...FAKE_RATES, rateDate: rateDateOverride } })
        return Promise.resolve({ data: FAKE_RATES })
      }
      return Promise.resolve({ data: [] })
    }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN', displayName: 'Admin' } }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const settleMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    settleSeniorPayoutFromTransaction: (...args: unknown[]) => settleMock(...args),
    getCashParties: () =>
      Promise.resolve([
        { id: 'maksym-id', displayName: 'Максим' },
        { id: 'kostya-id', displayName: 'Костя' },
      ]),
  },
}))

import { toast } from 'sonner'
import { clearSnackbars } from '@/lib/undo-toast'
import { toldNow } from '@/test/told'
import { api } from '@/lib/axios'
import { SettleSeniorPayoutDialog } from '../SettleSeniorPayoutDialog'

const TX = {
  id: 'senior-pending-1',
  type: 'SENIOR_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  amount: '560',
  currency: 'USDT',
  receiverName: 'Senior Person',
  projectName: 'Drop Project',
  createdAt: '2026-06-01T00:00:00.000Z',
} as never

// settle-drop-btn: SAME shape as TX above, only type flips to DROP_PENDING_PAYOUT.
// Used to pin that the dialog is REUSED as-is for the drop mirror — only the
// recipient-facing copy adapts.
const DROP_TX = {
  id: 'drop-pending-1',
  type: 'DROP_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  amount: '420',
  currency: 'USDT',
  receiverName: 'Drop Person',
  projectName: 'USDT Project',
  dropCascadeOrigin: false,
  createdAt: '2026-06-01T00:00:00.000Z',
} as never

// A cascade-originated drop obligation (`dropCascadeOrigin: true`). It used to
// be the one shape that had to settle from a personal account; now every shape
// does, and it stays here to pin that the payer guard holds for it too.
const CASCADE_DROP_TX = {
  id: 'cascade-drop-pending-1',
  type: 'DROP_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  amount: '50',
  currency: 'USDT',
  receiverName: 'Cascade Drop Person',
  projectName: 'Drop Project',
  payoutRequestId: 'payout-req-1',
  dropCascadeOrigin: true,
  createdAt: '2026-07-27T00:00:00.000Z',
} as never

// task-drop-payout-currency: a DROP obligation denominated in UAH. It opens in
// its own UAH (no conversion); picking USDT in the currency Select is a REAL
// conversion: 4150 UAH / 41.50 = exactly 100 USDT (FAKE_RATES).
const UAH_DROP_TX = {
  id: 'uah-drop-pending-1',
  type: 'DROP_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  amount: '4150',
  currency: 'UAH',
  receiverName: 'UAH Drop Person',
  projectName: 'Drop Project',
  dropCascadeOrigin: false,
  createdAt: '2026-08-01T00:00:00.000Z',
} as never

beforeEach(async () => {
  resetRowWrites()
  clearSnackbars()
  await loadCatalog('uk')
})

function renderDialog(tx: unknown = TX) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <I18nTestProvider>
      <QueryClientProvider client={qc}>
        <SettleSeniorPayoutDialog tx={tx as never} onClose={() => {}} />
      </QueryClientProvider>
    </I18nTestProvider>,
  )
}

// task-receipts-frontend: fills the explorer-only receipt url field (USDT
// settles) so submit isn't blocked.
async function fillReceipt(url = `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`) {
  fireEvent.change(await screen.findByTestId('receipt-input-url-field'), { target: { value: url } })
}

// Fills the receipt through the url tab — a non-USDT settle offers file/url.
async function fillReceiptViaUrlTab(url = 'https://drive.google.com/file/uahdrop') {
  fireEvent.click(await screen.findByTestId('receipt-input-mode-url'))
  fireEvent.change(screen.getByTestId('receipt-input-url-field'), { target: { value: url } })
}

// The company account is gone and this suite's viewer has no default payer: pick one before every submit.
async function pickPayer(id = 'maksym-id') {
  fireEvent.click(await screen.findByTestId(`settle-senior-account-admin-${id}`))
}

// Picks a DROP settle currency in the Radix Select, as PaySalaryDialog.manager.test.tsx does.
async function pickCurrency(code: string) {
  const amountField = await screen.findByTestId('settle-senior-amount-field')
  fireEvent.click(within(amountField).getByRole('combobox'))
  fireEvent.click(await screen.findByRole('option', { name: code }))
  await waitFor(() => expect(within(amountField).getByRole('combobox')).toHaveTextContent(code))
}

async function lastPayload(): Promise<[string, Record<string, unknown>]> {
  await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
  return settleMock.mock.calls[0] as [string, Record<string, unknown>]
}

const ACCOUNT_ERROR = 'Виберіть рахунок, з якого оплачено'

describe('SettleSeniorPayoutDialog — account + currency selectors (salary-style)', () => {
  beforeEach(() => {
    settleMock.mockClear()
  })

  it('renders every ADMIN partner as an account option — no company account', async () => {
    renderDialog()
    expect(await screen.findByTestId('settle-senior-account-admin-maksym-id')).toBeInTheDocument()
    expect(screen.getByTestId('settle-senior-account-admin-kostya-id')).toBeInTheDocument()
    expect(screen.queryByTestId('settle-senior-account-company')).not.toBeInTheDocument()
    expect(screen.queryByTestId('settle-senior-company-balance-hint')).not.toBeInTheDocument()
    // Non-admins must NOT appear as a payer account.
    expect(screen.queryByTestId('settle-senior-account-admin-hr-id')).not.toBeInTheDocument()
  })

  it('submitting with no payer picked makes no call and shows the account error', async () => {
    renderDialog()
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(settleMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('settle-senior-error-account')).toHaveTextContent(ACCOUNT_ERROR)
  })

  it('marks the payers only when the payout was tried without one', async () => {
    renderDialog()
    const payer = await screen.findByTestId('settle-senior-account-admin-maksym-id')
    expect(payer).not.toHaveAttribute('data-invalid')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(payer).toHaveAttribute('data-invalid', 'true')
  })

  it.each([
    [
      'a malformed transaction link',
      'https://etherscan.io/tx/0xabc',
      /Вкажіть повне посилання на транзакцію/,
    ],
    ['a bare hash', `0x${'ab'.repeat(32)}`, /Вкажіть повне посилання на транзакцію/],
    ['a link to another site', 'https://example.com/tx/0xabc', /Посилання має вести на etherscan/],
  ])('%s is refused under the field and nothing is sent', async (_case, value, text) => {
    renderDialog()
    await pickPayer()
    await fillReceipt(value)
    // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
    expect(fireEvent.mouseDown(screen.getByTestId('settle-senior-submit'))).toBe(false)
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(screen.getByTestId('settle-senior-error-receipt')).toHaveTextContent(text)
    expect(screen.getByTestId('receipt-input-url-field')).toHaveAccessibleDescription(text)
    expect(settleMock).not.toHaveBeenCalled()
  })

  it('every press brings the first field to correct into view and gives it the focus', async () => {
    const scrolled = spyOnScroll()
    renderDialog()
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [payer] = screen.getAllByTestId(/^settle-senior-account-admin-/)
    expect(await scrolled()).toEqual([[payer, { block: 'center' }]])
    expect(payer).toHaveFocus()

    await pickPayer()
    await scrolled()
    for (const _press of [1, 2]) {
      fireEvent.click(screen.getByTestId('settle-senior-submit'))
      expect(await scrolled()).toEqual([
        [screen.getByTestId('receipt-input-url-field'), { block: 'center' }],
      ])
      expect(screen.getByTestId('receipt-input-url-field')).toHaveFocus()
    }
  })

  it('blocks submit and shows an inline error when the receipt is missing', async () => {
    renderDialog()
    await pickPayer()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(settleMock).not.toHaveBeenCalled()
    // fix-round 2 (CI-5/CR-H-2/SR-M-7): only asserting the testid's PRESENCE
    // leaves `translateZodMessage(err) ?? err` unobserved — a mutant
    // flipping `??` to `&&` renders the raw `zod.RECEIPT_REQUIRED` key
    // instead of translated text. Pin the actual translated uk text.
    expect(screen.getByTestId('settle-senior-error-receipt')).toHaveTextContent(
      'Чек обов’язковий: додайте файл або посилання',
    )
  })

  it('submitting with a partner → settle(ADMIN_PERSONAL, payerAdminId set, no currency)', async () => {
    renderDialog()
    await pickPayer('kostya-id')
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [id, payload] = await lastPayload()
    expect(id).toBe('senior-pending-1')
    // task-remove-settle-currency: a SENIOR payload never carries a currency —
    // the backend defaults it to the obligation's own (USDT).
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'kostya-id',
      txDate: '2026-06-01',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
    })
  })

  // task-remove-settle-currency: a SENIOR settle still has no amount/currency
  // field at all — a senior obligation is always denominated in USDT, so
  // there is nothing to pick. Checked before and after picking a partner.
  // task-drop-payout-currency: a DROP settle is different — see below.
  it('SENIOR: does not render an amount/currency field at all', async () => {
    renderDialog(TX)
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    expect(screen.queryByTestId('settle-senior-amount-field')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByTestId('settle-senior-account-admin-maksym-id'))
    expect(screen.queryByTestId('settle-senior-amount-field')).not.toBeInTheDocument()
  })
})

// settle-drop-btn: pins that the dialog is REUSED as-is for DROP_PENDING_PAYOUT
// rows — same funding picker + same generic settle-admin mutation as the
// senior branch above, only the recipient-facing copy (title / toast) adapts.
describe('SettleSeniorPayoutDialog — reused for DROP_PENDING_PAYOUT (settle-drop-btn mirror)', () => {
  beforeEach(() => {
    settleMock.mockClear()
    clearSnackbars()
  })

  it('shows «Розрахунок із сеньйором» title for a SENIOR_PENDING_PAYOUT tx', () => {
    renderDialog(TX)
    expect(screen.getByText('Розрахунок із сеньйором')).toBeInTheDocument()
  })

  it('renders the tx date in the dd.MM.yyyy style ("01.06.2026")', () => {
    // The label is the row's business day (QA-MED-1): with no txDate, the Kyiv
    // day of createdAt. Midday UTC on 1 Jun is 1 Jun in Kyiv.
    renderDialog({ ...(TX as object), createdAt: '2026-06-01T12:00:00.000Z' })
    expect(screen.getByText('01.06.2026')).toBeInTheDocument()
  })

  // QA-MED-1 (PR #1159): the "Дата" label names the row's business day — the
  // KYIV day of createdAt for a NULL-txDate row — the same day as the table
  // cell and the picker minimum, in every browser zone. 21:30Z on 21 Oct is
  // 00:30 on 22 Oct in Kyiv (EEST). Runs under default, Kyiv and Los Angeles.
  it('the "Дата" label is the Kyiv business day of createdAt, same as the picker default', async () => {
    renderDialog({
      ...(TX as object),
      txDate: null,
      createdAt: '2026-10-21T21:30:00.000Z',
    } as never)
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    // The label row has no testid; its parent holds the label and the value.
    expect(screen.getByText('Дата').parentElement?.textContent).toBe('Дата22.10.2026')
    expect(screen.getByTestId('settle-senior-txdate')).toHaveTextContent('22 жовт')
  })

  it('shows «Розрахунок із дропом» title for a DROP_PENDING_PAYOUT tx', () => {
    renderDialog(DROP_TX)
    expect(screen.getByText('Розрахунок із дропом')).toBeInTheDocument()
    expect(screen.queryByText('Розрахунок із сеньйором')).not.toBeInTheDocument()
  })

  it('still surfaces the recipient name (drop) via the shared «Получатель» row', () => {
    renderDialog(DROP_TX)
    expect(screen.getByText('Drop Person')).toBeInTheDocument()
  })

  it('submitting a DROP_PENDING_PAYOUT settle still calls the SAME generic endpoint', async () => {
    renderDialog(DROP_TX)
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [id, payload] = await lastPayload()
    expect(id).toBe('drop-pending-1')
    // task-drop-payout-currency: a DROP settle DOES send `currency` — the
    // default is the obligation's own (USDT here). A SENIOR settle omits it.
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      currency: 'USDT',
      txDate: '2026-06-01',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
    })
  })

  it('another currency removes the error of the old receipt rule', async () => {
    renderDialog(DROP_TX)
    await pickPayer()
    await fillReceipt('https://drive.google.com/file/1')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(screen.getByTestId('settle-senior-error-receipt')).toHaveTextContent(/etherscan\.io/)
    await pickCurrency('UAH')
    expect(screen.queryByTestId('settle-senior-error-receipt')).not.toBeInTheDocument()
  })

  it('submitting a DROP settle shows the drop-specific success toast', async () => {
    renderDialog(DROP_TX)
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() =>
      expect(toldNow()).toEqual([expect.stringMatching(/^Розрахунок проведено: /)]),
    )
  })

  // security-review PR #521 round 3 (LOW-2): when the response DOES carry
  // the flipped row (the real API shape — `settleMock` in the OTHER tests
  // above only stubs `{}`, which never exercises this branch at all), the
  // toast shows the ACTUALLY RECORDED amount, not just a generic "done".
  it('submitting a DROP settle shows the ACTUAL recorded amount in the success toast, when the response carries it', async () => {
    renderDialog(DROP_TX)
    settleMock.mockResolvedValueOnce({
      obligation: { status: 'PAID' },
      created: [{ amount: '420', currency: 'USDT' }],
    })
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() =>
      expect(toldNow()).toEqual([expect.stringContaining('Розрахунок проведено:')]),
    )
    const [message] = toldNow()
    expect(message).toContain('420')
    expect(message).toContain('USDT')
  })

  it('an obligation with nothing left to pay is told as closed, with no amount', async () => {
    renderDialog({ ...(TX as object), amount: '0' })
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() =>
      expect(toldNow()).toEqual(['Зобов’язання закрито без розрахунку: Senior Person']),
    )
  })

  it('submitting a SENIOR settle still shows the original success toast', async () => {
    renderDialog(TX)
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() =>
      expect(toldNow()).toEqual([expect.stringMatching(/^Розрахунок проведено: /)]),
    )
  })

  it('shows the exact DROP dialog description ("Розрахунок за частку дропа")', () => {
    renderDialog(DROP_TX)
    expect(screen.getByText('Розрахунок за частку дропа')).toBeInTheDocument()
  })

  it('shows the exact SENIOR dialog description ("Розрахунок за частку сеньйора")', () => {
    renderDialog(TX)
    expect(screen.getByText('Розрахунок за частку сеньйора')).toBeInTheDocument()
  })

  it('shows the API-derived message inline (role=alert), not a toast, when settle rejects (§9.2)', async () => {
    renderDialog(TX)
    // §9.2: a definite failure is a real 4xx; a response without a status is an unknown outcome.
    settleMock.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          statusCode: 409,
          code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING',
          message: 'Boom',
        },
      },
    })
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(await screen.findByTestId('settle-senior-error')).toHaveTextContent(
      'Транзакція, з якої виникло зобов’язання, вже не очікує виплати. Оновіть сторінку',
    )
    expect(screen.getByTestId('settle-senior-error')).toHaveAttribute('role', 'alert')
    expect(toast.error).not.toHaveBeenCalled()
  })
})

// Company account removed: every settle names a personal payer. A viewer with
// no default payer (neither ADMIN nor MANAGER) gets a submit without a pick
// refused client-side for every obligation shape — a SENIOR, a plain DROP and a
// cascade DROP alike.
describe('SettleSeniorPayoutDialog — a viewer with no default must pick a personal payer', () => {
  beforeEach(() => {
    settleMock.mockClear()
  })

  it.each([
    ['SENIOR', TX],
    ['DROP', DROP_TX],
    ['cascade DROP', CASCADE_DROP_TX],
  ])(
    '%s: no pick → no call and the account error, even with a valid receipt',
    async (_name, tx) => {
      renderDialog(tx)
      await screen.findByTestId('settle-senior-account-admin-maksym-id')
      await fillReceipt()
      fireEvent.click(screen.getByTestId('settle-senior-submit'))
      expect(settleMock).not.toHaveBeenCalled()
      expect(screen.getByTestId('settle-senior-error-account')).toHaveTextContent(ACCOUNT_ERROR)
    },
  )

  it('picking a partner clears the error and settles ADMIN_PERSONAL with the full payload', async () => {
    renderDialog(CASCADE_DROP_TX)
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(screen.getByTestId('settle-senior-error-account')).toBeInTheDocument()

    await pickPayer()
    expect(screen.queryByTestId('settle-senior-error-account')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [id, payload] = await lastPayload()
    expect(id).toBe('cascade-drop-pending-1')
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      currency: 'USDT',
      txDate: '2026-07-27',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
    })
  })

  // The pick belongs to one row: the SAME dialog instance handed another row
  // (the parent reuses it) starts with no payer again.
  it('a new row in the same dialog instance starts with no payer (rerender, not remount)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={TX as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await pickPayer('kostya-id')
    view.rerender(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={DROP_TX as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    await screen.findByText('Розрахунок із дропом')
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(settleMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('settle-senior-error-account')).toHaveTextContent(ACCOUNT_ERROR)
  })
})

// task-drop-payout-currency — «Выплатить дропу» can now be settled in any of
// the four currencies (USDT/USD/UAH/EUR); the amount field stays fully
// disabled (owner decision — it only shows the server-recalculated figure).
// Cross-currency behaviour is exercised by picking a currency in the Radix
// Select (`pickCurrency`) against the obligation's own currency.
describe('SettleSeniorPayoutDialog — drop payout currency (task-drop-payout-currency)', () => {
  beforeEach(() => {
    settleMock.mockClear()
    // Two tests below assert on api.get's OWN call history (call count /
    // which URLs) — must start from a clean slate, not accumulate calls
    // from earlier describe blocks in this file.
    vi.mocked(api.get).mockClear()
  })

  // AC1: the amount field exists ONLY for a DROP settle, is disabled, and the
  // currency it sits next to is a real, enabled choice — before and after a
  // payer is picked (no funding source locks it any more).
  it('AC1: amount input is disabled; currency selector is always enabled', async () => {
    renderDialog(DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    expect(within(amountField).getByTestId('amount-currency-amount-input')).toBeDisabled()
    expect(within(amountField).getByRole('combobox')).not.toBeDisabled()

    await pickPayer()
    expect(within(amountField).getByTestId('amount-currency-amount-input')).toBeDisabled()
    expect(within(amountField).getByRole('combobox')).not.toBeDisabled()
  })

  // AC1: a SENIOR settle never renders this field at all (unaffected).
  it('AC1: SENIOR settle renders no amount/currency field', () => {
    renderDialog(TX)
    expect(screen.queryByTestId('settle-senior-amount-field')).not.toBeInTheDocument()
  })

  it('the DROP amount field carries the exact "Сума розрахунку" label', async () => {
    renderDialog(DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    expect(within(amountField).getByText('Сума розрахунку')).toBeInTheDocument()
  })

  it('the receipt field carries the exact "Чек / підтвердження *" label', async () => {
    renderDialog(TX)
    await screen.findByTestId('settle-senior-submit')
    expect(screen.getByText('Чек / підтвердження *')).toBeInTheDocument()
  })

  // AC2 (default — no recalculation): the obligation's own currency shows the
  // obligation amount verbatim, no NBU round-trip needed.
  it('AC2: defaults to the obligation currency — shown amount equals the obligation, unconverted', async () => {
    renderDialog(DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    // DROP_TX: amount 420, currency USDT — the no-conversion path.
    expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue('420,00')
  })

  // AC2 (recalculation happens): picking another currency for a UAH
  // obligation converts the shown figure, proving the field recomputes with
  // the currency context instead of a frozen value.
  it('AC2: switching currency recalculates the shown amount', async () => {
    renderDialog(UAH_DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    // Default: the obligation's own UAH → the obligation figure, unconverted.
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue(
        '4150,00',
      ),
    )
    // USDT → 4150 UAH / 41.50 = 100 USDT.
    await pickCurrency('USDT')
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue('100,00'),
    )
  })

  // AC3 (backend cross-check lives in pending-settlement.drop-currency.spec.ts
  // and the real-DB integration spec) — the frontend half of that invariant:
  // whatever figure is SHOWN is exactly what gets SENT (no separate, silently
  // divergent amount channel — there is no amount field in the payload at
  // all, see AC5 below).
  it('AC3: the shown figure and the settle payload agree on currency (server derives the amount from it)', async () => {
    renderDialog(UAH_DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    await pickPayer()
    await pickCurrency('USDT')
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue('100,00'),
    )
    await fillReceipt(`https://etherscan.io/tx/0x${'71'.padEnd(64, '0')}`)
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [, payload] = await lastPayload()
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      currency: 'USDT',
      txDate: '2026-08-01',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'71'.padEnd(64, '0')}`,
    })
  })

  // AC4: `currency` is sent on EVERY drop settle — including the default,
  // same-currency case (DROP_TX, tested above in the "reused for
  // DROP_PENDING_PAYOUT" describe block) — never omitted the way a SENIOR
  // settle omits it.
  it('AC4/AC5: the payload carries exactly {fundingSource, payerAdminId, currency, txDate, receipt*} — no amount, no rate, nothing else for the client to spoof', async () => {
    renderDialog(UAH_DROP_TX)
    await screen.findByTestId('settle-senior-amount-field')
    await pickPayer()
    await fillReceiptViaUrlTab('https://drive.google.com/file/uahdrop2')
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [, payload] = await lastPayload()
    // owner addendum (2026-08): `txDate` is the operator-selected settle date
    // (defaults to the obligation's own creation date). No amount and no
    // exchangeRate/rate field exist on the client at all — the server computes
    // both (pending-settlement.service.ts), never trusting a client figure.
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      currency: 'UAH',
      txDate: '2026-08-01',
      receiptDocumentId: null,
      receiptExternalUrl: 'https://drive.google.com/file/uahdrop2',
    })
  })

  // CR-809-H-1 = SR-809-M-2 — the picker's upper bound is `max(kyivToday(),
  // sourceDate)`, mirroring the service. These two cases pin WHICH of the two the
  // clamp picks, by opening the calendar and asking whether a specific day is
  // selectable. Asserting the rendered default value cannot distinguish them:
  // the default is `minDate` either way.
  //
  // The clock is frozen because both cases turn on where the source date sits
  // relative to "today". `vi.setSystemTime` only (no `useFakeTimers`), so Radix
  // Popover's real rAF positioning and userEvent's internals are untouched —
  // the same arrangement `date-picker.test.tsx` documents.
  describe('date picker upper bound (CR-809-H-1)', () => {
    const FROZEN_TODAY = new Date(2026, 5, 15, 12, 0, 0) // 15 June 2026

    afterEach(() => {
      vi.useRealTimers()
    })

    it('a PAST-dated source still allows settling as of today', async () => {
      vi.setSystemTime(FROZEN_TODAY)
      const user = userEvent.setup({ delay: null })
      renderDialog(TX) // createdAt 2026-06-01, i.e. before the frozen today
      await screen.findByTestId('settle-senior-account-admin-maksym-id')

      await afterQuietStart()
      await user.click(screen.getByTestId('settle-senior-txdate'))
      // The settle dialog is ITSELF role="dialog", so scope to the calendar
      // grid the popover renders — otherwise the query is ambiguous.
      const panel = within(await screen.findByRole('grid'))
      // maxDate must be TODAY here, not the source date — a clamp that always
      // returned the source date would grey today out and strand the operator
      // on a day they cannot record.
      expect(panel.getByRole('button', { name: /, 15-е червня 2026/ })).not.toBeDisabled()
    })

    it('a FUTURE-dated source can still be settled on its own day — the lock-out case', async () => {
      vi.setSystemTime(FROZEN_TODAY)
      const user = userEvent.setup({ delay: null })
      // Source dated 10 days AFTER the frozen today. Before this fix `maxDate`
      // was a bare `kyivToday()`, so max < min and the calendar offered NOTHING.
      renderDialog({ ...(TX as object), txDate: '2026-06-25T00:00:00.000Z' })
      await screen.findByTestId('settle-senior-account-admin-maksym-id')

      await afterQuietStart()
      await user.click(screen.getByTestId('settle-senior-txdate'))
      // The settle dialog is ITSELF role="dialog", so scope to the calendar
      // grid the popover renders — otherwise the query is ambiguous.
      const panel = within(await screen.findByRole('grid'))
      expect(panel.getByRole('button', { name: /, 25-е червня 2026/ })).not.toBeDisabled()
    })
  })

  it('date picker: renders for a SENIOR settle and sends the source business date', async () => {
    renderDialog(TX)
    await pickPayer()
    expect(screen.getByTestId('settle-senior-txdate')).toHaveTextContent('01 черв')
    await fillReceipt(`https://etherscan.io/tx/0x${'72'.padEnd(64, '0')}`)
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [, payload] = await lastPayload()
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      txDate: '2026-06-01',
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'72'.padEnd(64, '0')}`,
    })
  })

  it('two fast presses settle the payout once', async () => {
    settleMock.mockReturnValueOnce(new Promise(() => {}))
    renderDialog()
    await pickPayer()
    await fillReceipt()
    const submit = screen.getByTestId('settle-senior-submit')
    // Both presses come before the render that disables the button.
    act(() => {
      submit.click()
      submit.click()
    })
    // The pending button keeps its focus, so it is busy, not `disabled`.
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'))
    expect(settleMock).toHaveBeenCalledTimes(1)
  })

  // Backlog 338: with no txDate, `settleMinDate` (and so the default and the
  // payload) is the KYIV day of createdAt — the floor PendingSettlementService
  // enforces. 21:30Z on 1 Jun is already 2 Jun in Kyiv (EEST), in every zone.
  it('date picker: a NULL-txDate row defaults to, and sends, the Kyiv day of createdAt', async () => {
    renderDialog({
      ...(TX as object),
      txDate: null,
      createdAt: '2026-06-01T21:30:00.000Z',
    } as never)
    await pickPayer()
    expect(screen.getByTestId('settle-senior-txdate')).toHaveTextContent('02 черв')
    await fillReceipt(`https://etherscan.io/tx/0x${'73'.padEnd(64, '0')}`)
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload['txDate']).toBe('2026-06-02')
  })

  // CR-M-1 (PR #1159) / backlog 338 item (e): an unparseable createdAt must not
  // throw a RangeError from the creation-date label. The label falls back to
  // `—`, the picker has no bound, and the empty date is what gets sent.
  it('an unparseable createdAt is said to be unknown and sends an empty date', async () => {
    renderDialog({ ...(TX as object), txDate: null, createdAt: 'not-a-date' } as never)
    await pickPayer()
    // The label row has no testid; its parent holds the label and the value.
    expect(screen.getByText('Дата').parentElement?.textContent).toBe('ДатаНевідомо')
    await fillReceipt(`https://etherscan.io/tx/0x${'74'.padEnd(64, '0')}`)
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload['txDate']).toBe('')
  })

  // owner addendum (2026-08): defaults to the obligation's own creation date
  // («по умолчанию — дата создания»), and that default is exactly what
  // lands in the settle payload untouched.
  it('date picker: for a DROP payout, defaults to the obligation creation date, and that default is what gets sent', async () => {
    renderDialog(UAH_DROP_TX) // DROP, createdAt = 2026-08-01
    const picker = await screen.findByTestId('settle-senior-txdate')
    expect(picker).toHaveTextContent('01 серп') // dd MMM (uk locale) of the default

    await pickPayer()
    await fillReceiptViaUrlTab()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(settleMock).toHaveBeenCalledTimes(1))
    const [, payload] = settleMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload['txDate']).toBe('2026-08-01')
  })

  // Refined MED-2 (owner addendum): the operator sees which day's rate is
  // actually behind the preview WHEN it differs from the requested date —
  // surfaced next to the amount, before submit.
  it('shows a note when the applied rate came from a different date than requested (graceful fallback)', async () => {
    rateDateOverride = '20260731'
    renderDialog(UAH_DROP_TX) // requests 2026-08-01, gets data dated 2026-07-31
    await screen.findByTestId('settle-senior-amount-field')
    // The exact space before the applied date matters — a mutant that drops
    // it would concatenate "за" straight into "31.07.2026" with no separator.
    expect(await screen.findByTestId('settle-senior-rate-date-note')).toHaveTextContent(
      'за 31.07.2026',
    )
    rateDateOverride = null
  })

  it('does NOT show the note when rates.rateDate EQUALS the requested date (real, non-fallback rate)', async () => {
    // Distinct from "rateDateOverride = null" (every OTHER test's shape,
    // where rates.rateDate is entirely absent) — here it IS present but
    // matches the request exactly, the only scenario that actually
    // distinguishes `rateDateDiffers`'s own `!==` comparison from a mutant
    // that forces it (or its dates-differ operand) unconditionally true.
    rateDateOverride = '20260801' // UAH_DROP_TX's own default txDate
    renderDialog(UAH_DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    // Wait for the rate query to actually RESOLVE (USDT is a real UAH→USDT
    // conversion, 4150/41.50) before checking the note's absence — otherwise
    // this would trivially pass just because `rates` hadn't loaded yet,
    // regardless of any mutation.
    await pickCurrency('USDT')
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue('100,00'),
    )
    expect(screen.queryByTestId('settle-senior-rate-date-note')).not.toBeInTheDocument()
    rateDateOverride = null
  })

  it('does NOT show the note at all for a normal rate response with no rateDate field (every non-fallback fixture in this suite)', async () => {
    renderDialog(UAH_DROP_TX)
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    await pickCurrency('USDT')
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue('100,00'),
    )
    expect(screen.queryByTestId('settle-senior-rate-date-note')).not.toBeInTheDocument()
  })

  // Receipt currency-awareness: a DROP settle in a non-USDT currency is NOT
  // explorer-only (mirrors PaySalaryDialog) — the owner can attach a bank
  // receipt file/url instead of an on-chain hash.
  it('receipt offers file/url for a non-USDT currency, and is explorer-only once USDT is picked', async () => {
    renderDialog(UAH_DROP_TX)
    // Default: the obligation's own UAH → the file/url toggle is offered.
    expect(await screen.findByTestId('receipt-input-mode-file')).toBeInTheDocument()

    await pickCurrency('USDT')
    await waitFor(() =>
      expect(screen.queryByTestId('receipt-input-mode-file')).not.toBeInTheDocument(),
    )
  })

  it('submits successfully in the obligation-own (UAH) currency via ADMIN_PERSONAL, with the receipt filled through the url tab', async () => {
    renderDialog(UAH_DROP_TX)
    await pickPayer('kostya-id')
    await fillReceiptViaUrlTab()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    const [, payload] = await lastPayload()
    expect(payload).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'kostya-id',
      currency: 'UAH',
      txDate: '2026-08-01',
      receiptDocumentId: null,
      receiptExternalUrl: 'https://drive.google.com/file/uahdrop',
    })
  })

  // Defensive: every hook in this component (useState/useEffect/useMemo/
  // useQuery) runs BEFORE the `if (!tx) return null` early return (Rules of
  // Hooks), so a tx===null render is NOT a no-op at the hook level — it is
  // the only render where `tx.currency`/`tx.amount`/`tx.id` accessed without
  // a null-guard would throw. Renders cleanly here; nothing crashes.
  it('renders nothing and does not throw when tx is null', () => {
    expect(() => renderDialog(null)).not.toThrow()
    expect(screen.queryByTestId('settle-senior-dialog')).not.toBeInTheDocument()
  })

  // AC1 corollary: the exchange-rate query is genuinely GATED on isDropPayout
  // — a SENIOR settle (which never shows the currency-conversion field) must
  // not fetch it at all.
  it('SENIOR settle never fetches /finance/exchange-rate', async () => {
    renderDialog(TX)
    await screen.findByTestId('settle-senior-account-admin-maksym-id')
    const rateCalls = vi
      .mocked(api.get)
      .mock.calls.filter(([url]) => (url as string).startsWith('/finance/exchange-rate'))
    expect(rateCalls).toHaveLength(0)
  })

  // The dialog's own rate query and AmountCurrencyInput's internal one use
  // the IDENTICAL react-query key (calendar-day scoped) so TanStack Query
  // dedupes them into ONE network call, not two — pins the cache-sharing
  // comment above the `useQuery` call.
  //
  // DROP_TX (USDT, the default) is NOT a valid probe here: AmountCurrencyInput
  // gates its OWN internal query on `needsRate` (true only for EUR/UAH/USD),
  // so for USDT its query is disabled and there is only ever ONE fetch
  // regardless of whether the two queryKeys actually match — a wrong key on
  // the dialog's side would go undetected. UAH_DROP_TX via an ADMIN partner
  // (currency=UAH) makes BOTH queries genuinely active at once, which is the
  // only way a queryKey mismatch (→ two separate fetches) is observable.
  // owner addendum (2026-08): the dialog's own rate query is now DATE-scoped
  // (`?date=<selected date>`, defaulting to the obligation's creation date —
  // NOT today). The hint of `AmountCurrencyInput` gets the same day, so both
  // read one answer.
  it('DROP settle (non-USDT currency): the dialog and the hint share ONE rate, that of the selected day', async () => {
    renderDialog(UAH_DROP_TX)
    fireEvent.click(await screen.findByTestId('settle-senior-account-admin-maksym-id'))
    await waitFor(() =>
      expect(
        within(screen.getByTestId('settle-senior-amount-field')).getByTestId(
          'amount-currency-amount-input',
        ),
      ).toHaveValue('4150,00'),
    )
    const rateCalls = vi
      .mocked(api.get)
      .mock.calls.filter(([url]) => (url as string).startsWith('/finance/exchange-rate'))
      .map(([url]) => url as string)
    // The dialog's own query — scoped to the obligation's creation date
    // (UAH_DROP_TX.createdAt = 2026-08-01), the picker's default.
    expect(rateCalls).toEqual(['/finance/exchange-rate?date=20260801'])
  })

  // The mount-sync effect is keyed on `tx?.id` so it re-runs when the SAME
  // mounted dialog instance is handed a DIFFERENT obligation (the parent
  // reuses one dialog component across rows) — proven via `rerender`, not a
  // fresh mount, so an EMPTY dependency array (which would only run once)
  // is genuinely distinguishable.
  it('re-syncs the currency default when the SAME dialog instance receives a DIFFERENT tx (rerender, not remount)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={DROP_TX as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    const amountField = await screen.findByTestId('settle-senior-amount-field')
    fireEvent.click(await screen.findByTestId('settle-senior-account-admin-maksym-id'))
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue('420,00'),
    )

    rerender(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={UAH_DROP_TX as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    // If the effect re-ran (unmutated): currency → UAH_DROP_TX's own (UAH) →
    // 4150.00, unconverted. If it did NOT (mutant `[]`): currency stays the
    // STALE 'USDT' from the first tx → shows the USDT-CONVERTED figure, 100.00.
    await waitFor(() =>
      expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue(
        '4150,00',
      ),
    )
  })

  // owner addendum (2026-08): the SAME rerender pattern as above, but for
  // the date-of-record default AND its date-scoped rate query. Proves BOTH
  // that the mount-sync effect re-runs on a tx CHANGE (not just once — the
  // `[]`-deps mutant) and that the rate query is genuinely keyed per date
  // (not a static key that would silently keep serving the FIRST tx's
  // cached response for a SECOND, different date — the queryKey mutant).
  it('re-syncs the date-of-record default AND re-fetches at the NEW date when the SAME dialog instance receives a DIFFERENT tx (rerender, not remount)', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={DROP_TX as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    // DROP_TX.createdAt = 2026-06-01 — the picker's initial default.
    await waitFor(() =>
      expect(screen.getByTestId('settle-senior-txdate')).toHaveTextContent('01 черв'),
    )
    expect(
      vi.mocked(api.get).mock.calls.some(([url]) => (url as string).includes('date=20260601')),
    ).toBe(true)

    rerender(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={UAH_DROP_TX as never} onClose={() => {}} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    // UAH_DROP_TX.createdAt = 2026-08-01 — a genuinely DIFFERENT date. If the
    // mount-sync effect had empty deps (mutant), the picker would stay stuck
    // on June. If the query key were static (mutant), react-query would
    // never issue a NEW fetch for August at all.
    await waitFor(() =>
      expect(screen.getByTestId('settle-senior-txdate')).toHaveTextContent('01 серп'),
    )
    await waitFor(() =>
      expect(
        vi.mocked(api.get).mock.calls.some(([url]) => (url as string).includes('date=20260801')),
      ).toBe(true),
    )
  })

  // AC2 corollary: when the rate genuinely cannot be loaded for a real
  // conversion, the field shows NOTHING (empty), never a placeholder string.
  it('shows an empty amount (not a placeholder) when the NBU rate cannot be loaded for a real cross-currency conversion', async () => {
    exchangeRateShouldFail = true
    try {
      renderDialog(UAH_DROP_TX)
      const amountField = await screen.findByTestId('settle-senior-amount-field')
      // USDT against a UAH obligation — a GENUINE conversion that needs the
      // (failing) rate.
      await pickCurrency('USDT')
      await waitFor(() =>
        expect(within(amountField).getByTestId('amount-currency-amount-input')).toHaveValue(''),
      )
    } finally {
      exchangeRateShouldFail = false
    }
  })
})

describe('SettleSeniorPayoutDialog — outcomes (mutation round 4)', () => {
  function renderWith(onClose = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nTestProvider>
        <QueryClientProvider client={qc}>
          <SettleSeniorPayoutDialog tx={TX as never} onClose={onClose} />
        </QueryClientProvider>
      </I18nTestProvider>,
    )
    return onClose
  }
  beforeEach(() => {
    settleMock.mockReset()
    resetRowWrites()
  })

  it('an unknown outcome closes the dialog', async () => {
    settleMock.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 504 } }))
    const onClose = renderWith()
    await pickPayer()
    await fillReceipt()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('no error before a failure; a definite failure shows the resolved message', async () => {
    const err = Object.assign(new Error('Сервер відмовив'), {
      response: {
        status: 400,
        data: { statusCode: 400, code: 'GENERIC', message: 'Сервер відмовив' },
      },
    })
    settleMock.mockRejectedValue(err)
    const onClose = renderWith()
    await pickPayer()
    await fillReceipt()
    expect(screen.queryByText(getApiErrorMessage(null))).toBeNull()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(await screen.findByText(getApiErrorMessage(err))).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('the date has a name, and a missing account is announced', async () => {
    renderDialog()
    expect(await screen.findByLabelText('Дата розрахунку')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('settle-senior-submit'))
    expect(await screen.findByTestId('settle-senior-error-account')).toHaveAttribute(
      'role',
      'alert',
    )
  })
})
