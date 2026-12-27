/**
 * AdminEditTransactionDialog — MED-2 regression
 * (fix/external-receipt-rendering round 2, security-review PR #470).
 *
 * The form pre-fills the tx's EXISTING receipt into `ReceiptInput` even when
 * the admin is only editing amount/notes. The write schema tightened to
 * https-only for `receiptExternalUrl` (round 1) — without this fix, resending
 * an untouched legacy `http://` value on every save would 400 an edit the
 * admin never asked to make.
 *
 * Pins:
 * 1. Editing only the amount on a tx with a legacy http:// receipt succeeds —
 *    the payload omits receiptDocumentId/receiptExternalUrl entirely
 *    (undefined = "leave unchanged" server-side).
 * 2. Explicitly typing a NEW http:// value DOES include it in the payload —
 *    the tightening still applies to anything actually entered (the 400
 *    itself is server-side, covered by finance.receipts.spec.ts).
 *
 * Strategy: real `@tanstack/react-query` hooks, mock only the API boundary
 * (`@/lib/axios` for the exchange-rate fetch + `../../../api` for the
 * mutation) — mirrors PaySalaryDialog.test.tsx.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import {
  ENTERED_AMOUNTS,
  enterAmount,
  expectAmountSent,
  expectHalfTypedAmountRefused,
} from '@/test/enter-amount'
import { spyOnScroll } from '@/test/scroll-spy'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { adminUpdateTransactionSchema } from '@crm/shared'

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const adminUpdateTransactionMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    adminUpdateTransaction: (...args: unknown[]) => adminUpdateTransactionMock(...args),
  },
}))

import { AdminEditTransactionDialog } from '../AdminEditTransactionDialog'

const LEGACY_HTTP_TX = {
  id: 'tx-legacy-http',
  type: 'ADMIN_INCOME',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: 'http://legacy-partner.example/receipt.jpg',
  notes: null,
  receiverLabel: null,
  salaryMonth: null,
  payoutRequestId: null,
} as unknown as TransactionDto

// task-i18n-stage3a (Task 1) blast-radius: `AdminEditTransactionDialog`
// renders the shared `AmountCurrencyInput` (`components/ui/`), which now
// calls `useLocale()`/`useLingui()` — outside this file's own perimeter
// (`_authenticated/finance/**` migrates in a later wave).
beforeEach(async () => {
  await loadCatalog('uk')
})

function renderDialog(tx: TransactionDto | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <AdminEditTransactionDialog tx={tx} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('AdminEditTransactionDialog — MED-2: unchanged legacy http:// receipt does not block an edit', () => {
  beforeEach(() => {
    adminUpdateTransactionMock.mockClear()
  })

  it('a stored transaction link typed away and back shows no error, a changed one does', () => {
    renderDialog({ ...LEGACY_HTTP_TX, receiptExternalUrl: 'https://etherscan.io/tx/0xold' })
    const link = screen.getByTestId('receipt-input-url-field')
    const typeAndLeave = (value: string) => {
      fireEvent.change(link, { target: { value } })
      fireEvent.blur(link)
    }
    typeAndLeave('https://etherscan.io/tx/0xnew')
    expect(link).toHaveAttribute('aria-invalid', 'true')
    typeAndLeave('https://etherscan.io/tx/0xold')
    expect(link).toHaveAttribute('aria-invalid', 'false')
  })

  it('editing only the amount succeeds — receipt fields are omitted from the payload', async () => {
    renderDialog(LEGACY_HTTP_TX)

    const amountInput = screen.getByPlaceholderText('0.00')
    fireEvent.change(amountInput, { target: { value: '600' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))

    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    const [id, payload] = adminUpdateTransactionMock.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(id).toBe('tx-legacy-http')
    expect(payload.amount).toBe(600)
    expect(payload).not.toHaveProperty('receiptDocumentId')
    expect(payload).not.toHaveProperty('receiptExternalUrl')
  })

  it('editing only the notes sends only the notes, so another person’s new amount stays', async () => {
    renderDialog(LEGACY_HTTP_TX)
    fireEvent.change(screen.getByPlaceholderText('Додаткова інформація…'), {
      target: { value: 'checked' },
    })
    fireEvent.click(screen.getByTestId('admin-edit-save'))

    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toEqual({ notes: 'checked' })
  })

  it('a NEW http:// receipt is refused at its field and not sent', () => {
    renderDialog(LEGACY_HTTP_TX)
    const link = screen.getByTestId('receipt-input-url-field')
    fireEvent.change(link, { target: { value: 'http://still-not-https.example/new-receipt.jpg' } })
    // The press leaves the focus in the field (`keepFieldFocus`), so the click is not lost.
    expect(fireEvent.mouseDown(screen.getByTestId('admin-edit-save'))).toBe(false)
    fireEvent.click(screen.getByTestId('admin-edit-save'))

    expect(link).toHaveAttribute('aria-invalid', 'true')
    expect(
      screen.getByText('Введіть повне посилання, яке починається з https://'),
    ).toBeInTheDocument()
    expect(adminUpdateTransactionMock).not.toHaveBeenCalled()
  })

  it('invalidates every finance cache affected by a successful admin edit', async () => {
    const invalidateSpy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    renderDialog(LEGACY_HTTP_TX)

    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '601' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))

    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: ['company-account'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['invoices'] })
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['documents'] })
    invalidateSpy.mockRestore()
  })
})

const NEW_EXPENSE_TX = {
  id: 'tx-expense-new',
  type: 'EXPENSE',
  status: 'PENDING',
  amount: '100',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  notes: null,
  receiverLabel: null,
  salaryMonth: null,
  payoutRequestId: null,
} as unknown as TransactionDto

const IMPORTED_EXPENSE_TX = {
  ...NEW_EXPENSE_TX,
  id: 'tx-expense-imported',
  receiverLabel: 'RumpUp service',
} as unknown as TransactionDto

// fix-round PR #734 (FIX-UX-H-1) — a raw Russian `EXPENSE_CATEGORIES` value
// must never appear in the field for a uk/en operator: no Russian default on
// open, and a chip click inserts its TRANSLATED label, not the raw code.
// Imported prod rows (16 of them) keep rendering their stored value verbatim.
describe('AdminEditTransactionDialog — expense category (fix-round FIX-UX-H-1)', () => {
  it('a row with no stored category opens with an EMPTY field, not the raw Russian default', () => {
    renderDialog(NEW_EXPENSE_TX)
    expect(screen.getByTestId('admin-edit-expense-category-input')).toHaveValue('')
  })

  it('clicking a chip fills the field with the TRANSLATED text, not the raw Russian code', () => {
    renderDialog(NEW_EXPENSE_TX)
    fireEvent.click(screen.getByTestId('admin-edit-expense-category-suggestion-1'))
    expect(screen.getByTestId('admin-edit-expense-category-input')).toHaveValue('Банківський збір')
  })

  it('an imported row keeps its stored value verbatim (dословно), untouched by translation', () => {
    renderDialog(IMPORTED_EXPENSE_TX)
    expect(screen.getByTestId('admin-edit-expense-category-input')).toHaveValue('RumpUp service')
  })

  // fix-round PR #734 (mutation-gate survivors) — typing directly into the
  // free-text field must still work (imported "RumpUp service"-style edits).
  it('typing into the free-text input overrides any chip selection', () => {
    renderDialog(NEW_EXPENSE_TX)
    const input = screen.getByTestId('admin-edit-expense-category-input')
    fireEvent.change(input, { target: { value: 'Custom category' } })
    expect(input).toHaveValue('Custom category')
  })

  it('sends a changed category alone, and an untouched one not at all', async () => {
    adminUpdateTransactionMock.mockClear()
    renderDialog(NEW_EXPENSE_TX)
    const input = screen.getByTestId('admin-edit-expense-category-input')
    fireEvent.change(input, { target: { value: 'Custom category' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toEqual({ category: 'Custom category' })
  })

  it('does not save a stored category that was cleared, and takes a new one without its spaces', async () => {
    adminUpdateTransactionMock.mockClear()
    renderDialog({ ...NEW_EXPENSE_TX, receiverLabel: 'RumpUp service' })
    const input = screen.getByTestId('admin-edit-expense-category-input')
    fireEvent.change(input, { target: { value: '  ' } })
    expect(input).toHaveAttribute('aria-invalid', 'false')
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Вкажіть категорію витрати')
    await waitFor(() => expect(input).toHaveFocus())
    expect(adminUpdateTransactionMock).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: ' Оренда ' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toEqual({ category: 'Оренда' })
  })

  it('saves another field of an old expense that has no category', async () => {
    adminUpdateTransactionMock.mockClear()
    renderDialog({ ...NEW_EXPENSE_TX, receiverLabel: null })
    fireEvent.change(screen.getByTestId('admin-edit-expense-category-input'), {
      target: { value: ' ' },
    })
    fireEvent.change(screen.getByPlaceholderText('Додаткова інформація…'), {
      target: { value: 'Нова нотатка' },
    })
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toEqual({ notes: 'Нова нотатка' })
  })

  // fix-round PR #734 (mutation-gate survivors) — the empty-field placeholder
  // must be the REAL uk copy, not any non-empty stand-in.
  it('shows the "Категорія витрати" placeholder while the field is empty', () => {
    renderDialog(NEW_EXPENSE_TX)
    expect(screen.getByPlaceholderText('Категорія витрати')).toBeInTheDocument()
  })

  // fix-round PR #734 (mutation-gate survivors) — chips always carry the base
  // pill classes, active or not.
  it('every chip keeps its base pill styling regardless of selection', () => {
    renderDialog(NEW_EXPENSE_TX)
    expect(screen.getByTestId('admin-edit-expense-category-suggestion-0')).toHaveClass(
      'rounded-full',
    )
  })

  // fix-round PR #734 (mutation-gate survivors) — ONLY the clicked chip gets
  // the active look; checking just the selected one would still pass an
  // "always active" mutant, so an unselected chip is checked too.
  it('clicking a chip marks ONLY that chip active — others stay unmarked', () => {
    renderDialog(NEW_EXPENSE_TX)
    fireEvent.click(screen.getByTestId('admin-edit-expense-category-suggestion-1'))
    expect(screen.getByTestId('admin-edit-expense-category-suggestion-1')).toHaveClass(
      'border-primary',
    )
    expect(screen.getByTestId('admin-edit-expense-category-suggestion-0')).not.toHaveClass(
      'border-primary',
    )
  })
})

// SR-M-1 (PR #1093 round 1): `salaryMonthSchema` now rejects a month outside
// 01-12. A legacy row can hold an odd stored month (e.g. `2026-13`); the form
// pre-fills it, so resending it untouched would 400 an edit of an unrelated
// field. The payload must carry `salaryMonth` ONLY when the operator changed it.
const LEGACY_ODD_MONTH_SALARY_TX = {
  id: 'tx-salary-odd-month',
  type: 'SALARY',
  status: 'PENDING',
  amount: '500',
  currency: 'USD',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  notes: null,
  receiverLabel: null,
  salaryMonth: '2026-13',
  payoutRequestId: null,
} as unknown as TransactionDto

describe('AdminEditTransactionDialog — SR-M-1: salaryMonth is sent only when changed', () => {
  beforeEach(() => {
    adminUpdateTransactionMock.mockClear()
  })

  it('editing the amount of a row stored with month 2026-13 omits salaryMonth from the payload', async () => {
    renderDialog(LEGACY_ODD_MONTH_SALARY_TX)
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '600' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))

    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    const [, payload] = adminUpdateTransactionMock.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(payload.amount).toBe(600)
    expect(payload).not.toHaveProperty('salaryMonth')
    // the payload the server sees must pass the stricter schema
    expect(adminUpdateTransactionSchema.safeParse(payload).success).toBe(true)
  })

  it('changing the month sends the new value', async () => {
    renderDialog(LEGACY_ODD_MONTH_SALARY_TX)
    fireEvent.change(screen.getByPlaceholderText('2025-03'), { target: { value: '2026-12' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))

    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    const [, payload] = adminUpdateTransactionMock.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(payload.salaryMonth).toBe('2026-12')
  })
})

describe('AdminEditTransactionDialog — a malformed transaction link', () => {
  const MALFORMED = 'https://etherscan.io/tx/0xabc'
  const type = (value: string) =>
    fireEvent.change(screen.getByTestId('receipt-input-url-field'), { target: { value } })

  beforeEach(() => {
    adminUpdateTransactionMock.mockClear()
  })

  // The field is still focused here: no blur has judged the value yet.
  it('is refused on a click: the error is announced under the field and nothing is sent', async () => {
    renderDialog(LEGACY_HTTP_TX)
    const field = screen.getByTestId('receipt-input-url-field')
    type(MALFORMED)
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('admin-edit-save')).toBeEnabled()

    fireEvent.click(screen.getByTestId('admin-edit-save'))
    expect(screen.getByRole('alert')).toHaveTextContent(/Вкажіть повне посилання на транзакцію/)
    expect(field).toHaveAccessibleDescription(/Вкажіть повне посилання на транзакцію/)
    expect(field).toBeInvalid()
    // A request would leave on a later tick.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(adminUpdateTransactionMock).not.toHaveBeenCalled()
    expect(screen.getByTestId('admin-edit-save')).toBeEnabled()

    const fixed = `https://etherscan.io/tx/0x${'ab'.repeat(32)}`
    type(fixed)
    expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toMatchObject({
      receiptExternalUrl: fixed,
    })
  })

  it('every press on the button brings the error into view, leaving the field does not', async () => {
    const scrolled = spyOnScroll()
    renderDialog(LEGACY_HTTP_TX)
    type(MALFORMED)
    fireEvent.blur(screen.getByTestId('receipt-input-url-field'))
    expect(await scrolled()).toEqual([])

    for (const _press of [1, 2]) {
      fireEvent.click(screen.getByTestId('admin-edit-save'))
      expect(await scrolled()).toEqual([[screen.getByRole('alert'), { block: 'nearest' }]])
    }

    type(`https://etherscan.io/tx/0x${'ab'.repeat(32)}`)
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(await scrolled()).toEqual([])
  })

  it.each(['0', ''])(
    'does not scroll past an amount of "%s", which is reported first',
    async (amount) => {
      const scrolled = spyOnScroll()
      renderDialog(LEGACY_HTTP_TX)
      fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: amount } })
      type(MALFORMED)
      fireEvent.click(screen.getByTestId('admin-edit-save'))
      expect(await screen.findByText('Вкажіть коректну суму')).toBeInTheDocument()
      // The amount field is brought into view; the link is not marked yet.
      expect(await scrolled()).toEqual([[screen.getByPlaceholderText('0.00'), { block: 'center' }]])
      expect(screen.queryByTestId('receipt-input-error')).not.toBeInTheDocument()
      expect(adminUpdateTransactionMock).not.toHaveBeenCalled()
    },
  )

  it('does not break the dialog when it closes with the error on screen', () => {
    const { rerender } = renderDialog(LEGACY_HTTP_TX)
    type(MALFORMED)
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    expect(screen.getByRole('alert')).toBeInTheDocument()

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <AdminEditTransactionDialog tx={null} onClose={() => {}} />
      </QueryClientProvider>,
    )
    expect(screen.queryByTestId('admin-edit-save')).not.toBeInTheDocument()
  })

  it('is refused on an EXPENSE row too', () => {
    renderDialog({ ...LEGACY_HTTP_TX, type: 'EXPENSE' } as TransactionDto)
    type(MALFORMED)
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    expect(screen.getByRole('alert')).toHaveTextContent(/Вкажіть повне посилання на транзакцію/)
  })

  it('that is stored and untouched does not stop an edit of another field', async () => {
    renderDialog({ ...LEGACY_HTTP_TX, receiptExternalUrl: MALFORMED })
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '600' } })
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).not.toHaveProperty('receiptExternalUrl')
  })
})

describe('AdminEditTransactionDialog — the entered amount is the stored one', () => {
  beforeEach(() => adminUpdateTransactionMock.mockClear())

  it.each(ENTERED_AMOUNTS)('%s, %s: sends %s', async (text, how, sent) => {
    renderDialog(LEGACY_HTTP_TX)
    await enterAmount(screen.getByPlaceholderText('0.00'), text, how)
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await expectAmountSent(adminUpdateTransactionMock, 'amount', sent)
  })

  it('one mouse click names a half-typed amount', async () => {
    renderDialog(LEGACY_HTTP_TX)
    await expectHalfTypedAmountRefused(
      screen.getByPlaceholderText('0.00'),
      screen.getByTestId('admin-edit-save'),
      adminUpdateTransactionMock,
    )
  })

  it('a stored 45.125 opens as readable text and is not sent back', async () => {
    renderDialog({ ...LEGACY_HTTP_TX, amount: '45.125000' })
    expect(screen.getByPlaceholderText('0.00')).toHaveValue('45.1250')
    fireEvent.click(screen.getByTestId('admin-edit-save'))
    await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
    expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toEqual({})
  })
})

describe('AdminEditTransactionDialog — a refused amount', () => {
  beforeEach(() => {
    adminUpdateTransactionMock.mockClear()
  })

  it.each([
    ['', 'Вкажіть коректну суму'],
    ['600000', 'Сума не може перевищувати 500 000'],
    ['1.1234567', 'Не більше 6 знаків після крапки — інакше суму буде округлено'],
  ])(
    '"%s" is refused on its field, and the error goes with the first edit',
    async (text, message) => {
      renderDialog(LEGACY_HTTP_TX)
      const amount = screen.getByPlaceholderText('0.00')
      fireEvent.change(amount, { target: { value: text } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()

      fireEvent.click(screen.getByTestId('admin-edit-save'))
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      expect(amount).toHaveAccessibleDescription(message)
      await waitFor(() => expect(amount).toHaveFocus())
      expect(adminUpdateTransactionMock).not.toHaveBeenCalled()

      fireEvent.change(amount, { target: { value: '500000' } })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('admin-edit-save'))
      await waitFor(() => expect(adminUpdateTransactionMock).toHaveBeenCalledTimes(1))
      expect(adminUpdateTransactionMock.mock.calls[0]?.[1]).toMatchObject({ amount: 500000 })
    },
  )
})
