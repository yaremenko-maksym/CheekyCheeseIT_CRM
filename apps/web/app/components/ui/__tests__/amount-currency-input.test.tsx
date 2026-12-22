/**
 * amount-currency-input.test.tsx — task-mobile-keyboards.md AC2.
 *
 * `type="number"` silently discards a comma-decimal value in ru/uk locales
 * (the field just goes blank, no error) or truncates it — this pins the
 * fix at the component boundary (not just the `normalizeDecimalInput`
 * helper in isolation): typing `1,5` into the real rendered input must
 * reach `onAmountChange` as `"1.5"`, never `"15"` and never `""`.
 */
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { AmountCurrencyInput } from '@/components/ui/amount-currency-input'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'

// task-i18n-stage3a (Task 1) blast-radius: `AmountCurrencyInput` now calls
// `useLocale()` (`useLingui()` under the hood) for its date/money
// formatting — every render needs an `I18nTestProvider` ancestor.
beforeEach(async () => {
  await loadCatalog('uk')
})

const mockApiGet = vi.fn<(...args: unknown[]) => Promise<{ data: unknown }>>(() =>
  Promise.reject(new Error('not used by default — currency=USDT needs no rate')),
)
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => mockApiGet(...args) },
}))

/**
 * Controlled-input harness: mirrors every real call site (TanStack Form /
 * `useState`), where `onAmountChange` feeds back into the `amount` prop.
 * Rendering `<AmountCurrencyInput amount="" .../>` with a value that never
 * updates would make `userEvent.type` fire each keystroke against a DOM
 * value that keeps resetting to "" — not a real reproduction of the bug.
 */
function AmountHarness({
  onAmountChange,
  wholeNumber,
}: {
  onAmountChange: (v: string) => void
  wholeNumber: boolean
}) {
  const [amount, setAmount] = useState('')
  return (
    <AmountCurrencyInput
      amount={amount}
      currency="USDT"
      onAmountChange={(v) => {
        setAmount(v)
        onAmountChange(v)
      }}
      onCurrencyChange={() => {}}
      wholeNumber={wholeNumber}
    />
  )
}

function renderInput(onAmountChange: (v: string) => void, wholeNumber = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AmountHarness onAmountChange={onAmountChange} wholeNumber={wholeNumber} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
}

describe('AmountCurrencyInput — task-mobile-keyboards.md', () => {
  it('renders a text input with a decimal mobile keyboard, not type="number" (AC2)', () => {
    renderInput(() => {})
    const input = screen.getByTestId('amount-currency-amount-input')
    expect(input).toHaveAttribute('type', 'text')
    expect(input).toHaveAttribute('inputMode', 'decimal')
  })

  it('typing a comma decimal reaches onAmountChange as a dot decimal — not truncated, not emptied (AC2)', async () => {
    const user = userEvent.setup()
    const onAmountChange = vi.fn()
    renderInput(onAmountChange)

    const input = screen.getByTestId('amount-currency-amount-input')
    await user.type(input, '1,5')

    const calls = onAmountChange.mock.calls.map((c) => c[0] as string)
    // The final call must be the correctly-normalized value.
    expect(calls.at(-1)).toBe('1.5')
    // None of the intermediate calls corrupted the amount into "15" (the
    // comma silently stripped) or "" (type="number" rejecting the comma).
    expect(calls).not.toContain('15')
    expect(calls.every((v) => v !== '')).toBe(true)
  })

  it('pasting a thousands-grouped amount (e.g. copied from a bank statement) resolves to the correct value, not a ~1000x misread (AC2, PR #481 round 2)', async () => {
    const user = userEvent.setup()
    const onAmountChange = vi.fn()
    renderInput(onAmountChange)

    const input = screen.getByTestId('amount-currency-amount-input')
    await user.click(input)
    await user.paste('1,000.50')

    const calls = onAmountChange.mock.calls.map((c) => c[0] as string)
    expect(calls.at(-1)).toBe('1000.50')
    expect(calls).not.toContain('1.00050')
  })

  it('pasting a genuinely ambiguous thousands-only amount ("1,000") is left as-is — never silently resolved to 1 or guessed as 1000 (AC2, PR #481 round 3)', async () => {
    const user = userEvent.setup()
    const onAmountChange = vi.fn()
    renderInput(onAmountChange)

    const input = screen.getByTestId('amount-currency-amount-input')
    await user.click(input)
    await user.paste('1,000')

    const calls = onAmountChange.mock.calls.map((c) => c[0] as string)
    // The field shows exactly what was pasted — neither of the two
    // plausible-but-1000x-apart readings is silently picked.
    expect(calls.at(-1)).toBe('1,000')
    expect(calls).not.toContain('1.000')
    expect(calls).not.toContain('1')
    expect(calls).not.toContain('1000')
  })

  // MUT-1 (fix-round 2): the `label`/`currencyLabel` DEFAULTS were pinned
  // to the pre-migration Russian literals (`?? 'Сумма'` / `?? 'Валюта'`).
  // task-i18n-3d-pr2 fix-round (FIX-UX-H-1): that default leaked straight
  // through `EditSeniorIncomeDialog` (a caller INSIDE this wave's
  // perimeter) into the en/uk locales — the defaults are now resolved
  // against the catalog (`i18n._(msg\`...\`)`), same as every other
  // migrated label in this file. Pinned here so the resolution itself
  // (not just the absence of a crash) stays covered.
  it('resolves the default labels against the active catalog when label/currencyLabel are omitted', () => {
    renderInput(() => {})
    expect(screen.getByText('Сума')).toBeInTheDocument()
    expect(screen.getByText('Валюта')).toBeInTheDocument()
  })

  it('resolves the default labels in English when the active catalog is "en"', async () => {
    await loadCatalog('en')
    renderInput(() => {})
    expect(screen.getByText('Amount')).toBeInTheDocument()
    expect(screen.getByText('Currency')).toBeInTheDocument()
  })
})

describe('AmountCurrencyInput — USD conversion notice (MUT-1, fix-round 2)', () => {
  // Only StringLiteral/ObjectLiteral mutants on the conversion line itself —
  // `formatMoney(convertedUsd, 'USD', locale)` — none of the tests above
  // ever render a non-USD currency WITH a resolved exchange rate (the only
  // path that reaches this line at all).
  it('shows the converted USD amount, prefixed with "≈", for a non-USD currency once rates resolve', async () => {
    const mockRates = { usdUah: '41.5', usdtUah: '41.5', eurUah: '45.0', date: '20260101' }
    mockApiGet.mockResolvedValueOnce({ data: mockRates })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AmountCurrencyInput
          amount="10"
          currency="EUR"
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )

    // 10 EUR * (45.0 / 41.5) = 10.84 USD; uk locale renders it "10,84".
    const converted = await screen.findByText(/≈/)
    expect(converted).toHaveTextContent('≈ 10,84 USD')
  })
})

describe('AmountCurrencyInput — wholeNumber', () => {
  it.each([
    [true, '-5', '-5'],
    [true, '1,000', '1,000'],
    [false, '-5', '5'],
    [false, '1,5', '1.5'],
  ])(
    'wholeNumber=%s: the typed text %s reaches the caller as %s',
    async (wholeNumber, typed, got) => {
      const onAmountChange = vi.fn()
      renderInput(onAmountChange, wholeNumber)
      await userEvent.setup().type(screen.getByTestId('amount-currency-amount-input'), typed)
      expect(onAmountChange).toHaveBeenLastCalledWith(got)
    },
  )

  it.each([
    [false, '-', true],
    [false, '5', false],
    [true, '-', false],
  ])('wholeNumber=%s: the key %s is blocked: %s', (wholeNumber, key, blocked) => {
    renderInput(vi.fn(), wholeNumber)
    const notPrevented = fireEvent.keyDown(screen.getByTestId('amount-currency-amount-input'), {
      key,
    })
    expect(notPrevented).toBe(!blocked)
  })

  it.each([
    ['1.000', 0],
    ['10', 1],
  ])('converts digits only: %s gives %i conversion', async (amount, hints) => {
    mockApiGet.mockResolvedValueOnce({
      data: { usdUah: '41.5', usdtUah: '41.5', eurUah: '45.0', date: '20260101' },
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AmountCurrencyInput
          amount={amount}
          currency="EUR"
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
          wholeNumber
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    await screen.findByText('1 EUR = 1.0843 USD')
    expect(screen.queryAllByText(/≈/)).toHaveLength(hints)
  })
})

describe('AmountCurrencyInput — error is announced on the amount input (QA-M-1)', () => {
  function renderWithError(error?: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AmountCurrencyInput
          amount=""
          currency="USDT"
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
          error={error}
          errorTestId="amount-error"
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    return screen.getByTestId('amount-currency-amount-input')
  }

  it('marks the input invalid and describes it by the error, so focusFirstInvalid can find it', () => {
    const input = renderWithError('Enter an amount')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Enter an amount')
  })

  it('carries no invalid state and no description without an error', () => {
    const input = renderWithError()
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-describedby')
  })
})
