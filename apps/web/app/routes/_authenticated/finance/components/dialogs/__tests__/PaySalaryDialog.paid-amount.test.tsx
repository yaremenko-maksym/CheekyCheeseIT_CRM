/**
 * task-salary-pay-amount — PaySalaryDialog: converted amount + custom paid sum.
 *
 * Pins (AC1 / AC2 / AC5):
 *   1. A salary owed in one currency and settled in another shows the amount
 *      DUE in the payment currency, derived from the NBU rate, and prefills the
 *      editable field with it.
 *   2. The field is editable and what the ADMIN typed is what gets sent as
 *      `paidAmount` — a manual figure is never overwritten by a later re-render
 *      (rates arriving, account switching).
 *   3. A deviation beyond the shared threshold WARNS but does NOT block: the
 *      mutation still fires with the entered amount. Both sides of the
 *      threshold are asserted, because a guard that always fires is as useless
 *      as one that never does.
 *   4. An unusable amount (zero / above the BIZ-13 ceiling) DOES block — that
 *      is validity, not plausibility.
 *
 * Strategy mirrors the sibling PaySalaryDialog.test.tsx: keep the REAL
 * react-query hooks, mock only the API boundary. The currency Select is Radix
 * (not driveable in this environment), so cross-currency cases are set up via
 * the transaction's own currency + the dialog's USDT currency default rather
 * than by clicking the picker. Every submitting case picks a payer first: the
 * dialog refuses to send without one.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import {
  ENTERED_AMOUNTS,
  enterAmount,
  expectAmountSent,
  expectHalfTypedAmountRefused,
} from '@/test/enter-amount'
import { afterQuietStart } from '@/test/quiet-start'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { i18n } from '@lingui/core'
import { kyivToday } from '@crm/shared'

// task-i18n-stage4-task4: the live amount validity check now runs
// `transactionAmountError`'s `zod.<CODE>` result through `translateZodMessage`
// (`i18n._` under the hood) — an activated locale is required, same pattern
// as `axios-utils.spec.ts`'s own envelope tests (an empty compiled catalog
// still resolves through the descriptor's own `message`, the uk source text).
beforeAll(() => {
  i18n.load('uk', {})
  i18n.activate('uk')
})

const RATES = { usdUah: '41.50', usdtUah: '41.50', eurUah: '45.00', date: '20260805' }

vi.mock('@/lib/axios', () => ({
  api: {
    get: vi.fn().mockImplementation((url: string) => {
      if (url.includes('/finance/exchange-rate')) return Promise.resolve({ data: RATES })
      return Promise.resolve({ data: [] })
    }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
  },
}))

const paySalaryMock = vi.fn().mockResolvedValue({})
vi.mock('../../../api', () => ({
  financeApi: {
    paySalary: (...args: unknown[]) => paySalaryMock(...args),
    getCashParties: () => Promise.resolve([{ id: 'maksym-id', displayName: 'Максим' }]),
  },
}))

// The calendar as a plain field: the tests below only need to choose a day.
vi.mock('@/components/ui/date-picker', () => ({
  DatePickerField: ({
    value,
    onChange,
    'data-testid': dataTestId,
  }: {
    value: string
    onChange: (value: string) => void
    'data-testid'?: string
  }) => (
    <input
      type="date"
      value={value}
      data-testid={dataTestId}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

import { api } from '@/lib/axios'
import { PaySalaryDialog } from '../PaySalaryDialog'

/** Salary owed in UAH; the dialog's default payment currency is USDT. */
const TX_UAH = {
  id: 'salary-tx-uah',
  type: 'SALARY',
  status: 'PENDING',
  amount: '30000',
  currency: 'UAH',
  receiverName: 'HR Person',
  salaryMonth: '2026-08',
  createdAt: '2026-08-01T00:00:00.000Z',
} as never

/** Salary owed in USD — settled in USDT, which is a 1:1 relabel, not a conversion. */
const TX_USD = {
  ...(TX_UAH as object),
  id: 'salary-tx-usd',
  amount: '500',
  currency: 'USD',
} as never

// 30 000 UAH ÷ 41.50 = 722.891566… → the field is prefilled to 2 decimals.
const EXPECTED_USDT = '722,89'

// task-i18n-stage3a (Task 1) blast-radius: `PaySalaryDialog` renders the
// shared `AmountCurrencyInput` (`components/ui/`), which now calls
// `useLocale()`/`useLingui()` — outside this file's own perimeter
// (`_authenticated/finance/**` migrates in a later wave).
beforeEach(async () => {
  await loadCatalog('uk')
})

function renderDialog(tx: unknown = TX_UAH) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <PaySalaryDialog tx={tx as never} onClose={() => {}} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

/**
 * The amount <input> inside the shared AmountCurrencyInput.
 *
 * Queried structurally rather than by role ON PURPOSE: the shared component's
 * input `type` is being changed number→text in PR #481 (mobile keyboards),
 * which flips its ARIA role spinbutton↔textbox. This dialog must not care —
 * it does not own that decision.
 */
function amountInput(): HTMLInputElement {
  const field = screen.getByTestId('pay-salary-amount-field')
  // `within(...)` rather than `field.querySelector('input')` (task-lint-teeth).
  // Both roles are tried so this keeps the role-agnosticism the comment above
  // asks for: type=number exposes `spinbutton`, type=text exposes `textbox`,
  // and this dialog must not care which PR #481 settles on.
  const input = within(field).queryByRole('spinbutton') ?? within(field).queryByRole('textbox')
  if (!input) throw new Error('amount input not found inside pay-salary-amount-field')
  return input as HTMLInputElement
}

const rateRequests = () =>
  vi
    .mocked(api.get)
    .mock.calls.map(([url]) => url)
    .filter((url) => url.startsWith('/finance/exchange-rate'))

/** Picks the ADMIN payer and fills the receipt — the two fields every submit needs. */
async function fillPayment() {
  fireEvent.click(await screen.findByTestId('pay-salary-account-admin-maksym-id'))
  fireEvent.change(await screen.findByTestId('receipt-input-url-field'), {
    target: { value: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}` },
  })
}

async function lastPayload(): Promise<Record<string, unknown>> {
  await waitFor(() => expect(paySalaryMock).toHaveBeenCalledTimes(1))
  const [, payload] = paySalaryMock.mock.calls[0] as [string, Record<string, unknown>]
  return payload
}

describe('PaySalaryDialog — converted amount (AC1)', () => {
  beforeEach(() => paySalaryMock.mockClear())

  it('shows the obligation in its own currency AND the amount due in the payment currency', async () => {
    renderDialog()
    // The obligation stays visible, untouched, in the currency it was created in.
    expect(await screen.findByTestId('pay-salary-obligation')).toHaveTextContent('30')
    expect(screen.getByTestId('pay-salary-obligation')).toHaveTextContent('UAH')

    // …and the converted figure due in USDT is spelled out.
    const expected = await screen.findByTestId('pay-salary-expected-amount')
    expect(expected).toHaveTextContent('722,89')
    expect(expected).toHaveTextContent('USDT')
  })

  it('prefills the editable amount with the rate-derived figure', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
  })

  it('shows the applied rate (delegated to the shared AmountCurrencyInput hint)', async () => {
    renderDialog()
    // The USDT peg line is what the shared input renders for a USDT payment —
    // proof the conversion hint is wired, not re-implemented here.
    expect(await screen.findByText('1 USDT = 1 USD')).toBeInTheDocument()
  })

  it('without a rate the field is emptied, not left with the hryvnia figure as USDT', async () => {
    const get = vi.mocked(api.get)
    const served = get.getMockImplementation()!
    get.mockImplementation((url: string) =>
      url.includes('/finance/exchange-rate') ? Promise.reject(new Error('no rate')) : served(url),
    )
    try {
      renderDialog()
      const pick = async (from: string, to: string) => {
        const trigger = screen.getAllByRole('combobox').find((el) => el.textContent === from)
        fireEvent.click(trigger!)
        fireEvent.click(await screen.findByRole('option', { name: to }))
      }
      await pick('USDT', 'UAH')
      await waitFor(() => expect(amountInput().value).toBe('30000,00'))
      await pick('UAH', 'USDT')
      await waitFor(() => expect(amountInput().value).toBe(''))
    } finally {
      get.mockImplementation(served)
    }
  })

  it('an empty amount without a rate: the submit names the missing rate until it comes', async () => {
    const get = vi.mocked(api.get)
    const served = get.getMockImplementation()!
    let arrive = () => {}
    const late = new Promise<{ data: unknown }>((resolve) => {
      arrive = () => resolve({ data: RATES })
    })
    get.mockImplementation((url: string) =>
      url.includes('/finance/exchange-rate') ? late : served(url),
    )
    try {
      renderDialog()
      fireEvent.click(screen.getByTestId('pay-salary-submit'))
      expect(await screen.findByTestId('pay-salary-amount-error')).toHaveTextContent(
        'Вкажіть суму виплати: курсу валют зараз немає, тому її не розраховано.',
      )
      arrive()
      await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
      expect(screen.queryByTestId('pay-salary-amount-error')).not.toBeInTheDocument()
    } finally {
      get.mockImplementation(served)
    }
  })

  it('a rate that arrives after the amount was typed leaves the typed amount', async () => {
    const get = vi.mocked(api.get)
    const served = get.getMockImplementation()!
    let arrive = () => {}
    const late = new Promise<{ data: unknown }>((resolve) => {
      arrive = () => resolve({ data: RATES })
    })
    get.mockImplementation((url: string) =>
      url.includes('/finance/exchange-rate') ? late : served(url),
    )
    try {
      renderDialog()
      fireEvent.change(amountInput(), { target: { value: '700' } })
      arrive()
      expect(await screen.findByTestId('pay-salary-expected-amount')).toHaveTextContent('722,89')
      expect(amountInput().value).toBe('700')
    } finally {
      get.mockImplementation(served)
    }
  })

  it.each([
    [
      { rateDate: '20260731' },
      'На 05.08.2026 курс НБУ недоступний, застосовано курс за 31.07.2026',
    ],
    [{ stale: true }, 'На 05.08.2026 курс НБУ недоступний, застосовано приблизний курс'],
    [{ rateDate: '20260805' }, null],
  ])('the payout day has the rate %j: the note is %s', async (extra, note) => {
    const get = vi.mocked(api.get)
    const served = get.getMockImplementation()!
    get.mockImplementation((url: string) =>
      url.includes('/finance/exchange-rate')
        ? Promise.resolve({ data: { ...RATES, usdUah: '40.00', usdtUah: '40.00', ...extra } })
        : served(url),
    )
    try {
      renderDialog()
      fireEvent.change(screen.getByTestId('pay-salary-txdate'), {
        target: { value: '2026-08-05' },
      })
      await waitFor(() => expect(amountInput().value).toBe('750,00'))
      expect(screen.queryByTestId('pay-salary-rate-date-note')?.textContent ?? null).toBe(note)
    } finally {
      get.mockImplementation(served)
    }
  })

  it('the hint under the amount uses the rate of the payout day too, with no request for today', async () => {
    const get = vi.mocked(api.get)
    renderDialog()
    fireEvent.change(screen.getByTestId('pay-salary-txdate'), { target: { value: '2026-08-05' } })
    get.mockClear()
    fireEvent.click(screen.getAllByRole('combobox').find((el) => el.textContent === 'USDT')!)
    fireEvent.click(await screen.findByRole('option', { name: 'UAH' }))
    expect(await screen.findByText(/≈/)).toBeInTheDocument()
    // The dialog has already asked for that day, so the hint reads the same answer.
    expect(rateRequests()).toEqual([])
  })

  it('without a salary no rate is asked for', () => {
    vi.mocked(api.get).mockClear()
    renderDialog(null)
    expect(rateRequests()).toEqual([])
  })

  it('an emptied payout day asks for no rate', () => {
    renderDialog()
    vi.mocked(api.get).mockClear()
    fireEvent.change(screen.getByTestId('pay-salary-txdate'), { target: { value: '' } })
    expect(screen.getByTestId('pay-salary-txdate')).toHaveValue('')
    expect(rateRequests()).toEqual([])
  })

  it('an amount that is not converted has no note about the rate', async () => {
    const get = vi.mocked(api.get)
    const served = get.getMockImplementation()!
    get.mockImplementation((url: string) =>
      url.includes('/finance/exchange-rate')
        ? Promise.resolve({ data: { ...RATES, stale: true } })
        : served(url),
    )
    try {
      renderDialog(TX_USD)
      fireEvent.click(screen.getAllByRole('combobox').find((el) => el.textContent === 'USDT')!)
      fireEvent.click(await screen.findByRole('option', { name: 'USD' }))
      expect(await screen.findByText('1 USD = 1 USD')).toBeInTheDocument()
      expect(screen.queryByTestId('pay-salary-rate-date-note')).not.toBeInTheDocument()
    } finally {
      get.mockImplementation(served)
    }
  })

  it('a backdated payment is calculated at the rate of its own day (backlog 283)', async () => {
    const get = vi.mocked(api.get)
    const served = get.getMockImplementation()!
    get.mockImplementation((url: string) =>
      url.endsWith('/finance/exchange-rate?date=20260805')
        ? Promise.resolve({ data: { ...RATES, usdUah: '40.00', usdtUah: '40.00' } })
        : served(url),
    )
    try {
      renderDialog()
      await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
      expect(get).toHaveBeenCalledWith(
        `/finance/exchange-rate?date=${kyivToday().replace(/-/g, '')}`,
      )
      fireEvent.change(screen.getByTestId('pay-salary-txdate'), {
        target: { value: '2026-08-05' },
      })
      // 30 000 UAH ÷ 40.00
      await waitFor(() => expect(amountInput().value).toBe('750,00'))
    } finally {
      get.mockImplementation(served)
    }
  })

  it('omits the conversion row when paying a USD obligation in USDT (1:1 relabel)', async () => {
    renderDialog(TX_USD)
    await waitFor(() => expect(amountInput().value).toBe('500,00'))
    expect(screen.queryByTestId('pay-salary-expected-amount')).not.toBeInTheDocument()
  })
})

describe('PaySalaryDialog — custom paid amount (AC2)', () => {
  beforeEach(() => paySalaryMock.mockClear())

  it('sends the prefilled amount as paidAmount when left untouched', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await lastPayload()).toEqual({
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: 'maksym-id',
      currency: 'USDT',
      paidAmount: 722.89,
      txDate: kyivToday(),
      receiptDocumentId: null,
      receiptExternalUrl: `https://etherscan.io/tx/0x${'abc123'.padEnd(64, '0')}`,
      notes: null,
    })
  })

  it('sends the ADMIN’s own figure, and never overwrites it afterwards', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))

    fireEvent.change(amountInput(), { target: { value: '700' } })
    // A re-render triggered by other state (receipt) must not restore the
    // suggestion over what the ADMIN typed.
    await fillPayment()
    expect(amountInput().value).toBe('700')

    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect((await lastPayload()).paidAmount).toBe(700)
  })

  it.each(ENTERED_AMOUNTS)('%s, %s: sends %s', async (text, how, sent) => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    await enterAmount(amountInput(), text, how)
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    await expectAmountSent(paySalaryMock, 'paidAmount', sent)
  })

  it('one mouse click names a half-typed amount', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    await fillPayment()
    await afterQuietStart()
    await expectHalfTypedAmountRefused(
      amountInput(),
      screen.getByTestId('pay-salary-submit'),
      paySalaryMock,
    )
  })

  it('accepts a comma as the decimal separator (read by the shared parser)', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    // The text stays as typed; «700,5» must mean 700.5, never 7005.
    fireEvent.change(amountInput(), { target: { value: '700,5' } })
    expect(amountInput().value).toBe('700,5')
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect((await lastPayload()).paidAmount).toBe(700.5)
  })

  it('refuses to guess an ambiguous «1,000» instead of silently paying 1', async () => {
    // «1,000» can be 1000 or 1.0. `parseFloat` would have truncated it to 1 — a thousand-fold underpayment
    // that closes the obligation in full. It must be rejected, not guessed.
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '1,000' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-amount-error')).toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('offers the suggestion only while the field shows another figure', async () => {
    renderDialog()
    const offer = () => screen.queryByTestId('pay-salary-reset-amount')
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    expect(offer()).not.toBeInTheDocument()
    fireEvent.change(amountInput(), { target: { value: '700' } })
    expect(offer()).toBeInTheDocument()
    fireEvent.change(amountInput(), { target: { value: EXPECTED_USDT } })
    expect(offer()).not.toBeInTheDocument()
  })

  it('can restore the suggestion after a manual edit', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '700' } })
    fireEvent.click(screen.getByTestId('pay-salary-reset-amount'))
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
  })
})

describe('PaySalaryDialog — deviation warning (AC5)', () => {
  beforeEach(() => paySalaryMock.mockClear())

  it('stays silent within tolerance (a plausible bank rate)', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    // ~2.4% off the NBU-derived figure — an ordinary spread.
    fireEvent.change(amountInput(), { target: { value: '740' } })
    expect(screen.queryByTestId('pay-salary-amount-warning')).not.toBeInTheDocument()
  })

  it('warns on an order-of-magnitude slip — and still lets the payment through', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '72' } })

    const warning = await screen.findByTestId('pay-salary-amount-warning')
    expect(warning).toHaveTextContent('90%')

    // NOT a block: the submit button is enabled and the mutation fires with the
    // entered amount (the owner may know something we do not).
    expect(screen.getByTestId('pay-salary-submit')).not.toBeDisabled()
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect((await lastPayload()).paidAmount).toBe(72)
  })
})

describe('PaySalaryDialog — amount validity (blocks, unlike the warning)', () => {
  beforeEach(() => paySalaryMock.mockClear())

  it('blocks an empty amount and asks for it', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '' } })
    expect(screen.queryByTestId('pay-salary-amount-error')).not.toBeInTheDocument()
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect((await screen.findByTestId('pay-salary-amount-error')).textContent).toBe(
      'Вкажіть суму виплати',
    )
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('an amount that is there is not asked for when the payer is missing', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByText('Виберіть рахунок, з якого оплачено')).toBeInTheDocument()
    expect(screen.queryByTestId('pay-salary-amount-error')).not.toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('blocks a zero amount', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '0' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-amount-error')).toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  // security-review PR #485 (MED-1): an amount the numeric(18,6) column would
  // round to 0.000000 must never reach the server — it would close the
  // obligation in full with a payment recorded as ZERO.
  it('blocks an amount too small to be stored (would be written as 0.000000)', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '0.0000001' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-amount-error')).toHaveTextContent('занадто мала')
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('accepts exactly the smallest storable amount (other side of the same boundary)', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '0.000001' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect((await lastPayload()).paidAmount).toBe(0.000001)
  })

  it('blocks more decimals than the column keeps, rather than rounding silently', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '100.1234567' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-amount-error')).toHaveTextContent(
      'знаків після коми',
    )
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('blocks an amount above the BIZ-13 ceiling', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '500001' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-amount-error')).toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('surfaces the amount AND receipt errors together, neither gating the other', async () => {
    // Regression guard: an earlier version checked the amount first and
    // returned, so the receipt error could only ever appear once the amount
    // happened to be valid — making one required field's feedback depend on
    // another field's async prefill (and on the E2E timing that pins it).
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '' } })
    fireEvent.click(screen.getByTestId('pay-salary-submit'))

    expect(await screen.findByTestId('pay-salary-amount-error')).toBeInTheDocument()
    expect(screen.getByTestId('pay-salary-error-receipt')).toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })

  it('marks the payers only when the payment was tried without one', async () => {
    renderDialog()
    const payer = await screen.findByTestId('pay-salary-account-admin-maksym-id')
    expect(payer).not.toHaveAttribute('data-invalid')
    const pay = screen.getByRole('button', { name: 'Позначити як оплачено' })
    fireEvent.click(pay)
    expect(payer).toHaveAttribute('data-invalid', 'true')
    fireEvent.click(payer)
    expect(payer).not.toHaveAttribute('data-invalid')
  })

  it('blocks an empty amount', async () => {
    renderDialog()
    await waitFor(() => expect(amountInput().value).toBe(EXPECTED_USDT))
    fireEvent.change(amountInput(), { target: { value: '' } })
    await fillPayment()
    fireEvent.click(screen.getByTestId('pay-salary-submit'))
    expect(await screen.findByTestId('pay-salary-amount-error')).toBeInTheDocument()
    expect(paySalaryMock).not.toHaveBeenCalled()
  })
})
