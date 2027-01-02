/**
 * amount-currency-input.test.tsx — task-mobile-keyboards.md AC2.
 *
 * `type="number"` silently discards a comma-decimal value in uk locales
 * (the field just goes blank, no error) or truncates it. The field is a text
 * input that never rewrites what was entered: `parseStrictAmount` reads it,
 * and text it cannot read is explained under the field.
 */
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { kyivToday } from '@crm/shared'
import { AmountCurrencyInput, type Currency } from '@/components/ui/amount-currency-input'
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
  error,
  initialAmount = '',
}: {
  onAmountChange: (v: string) => void
  wholeNumber: boolean
  error?: string | undefined
  initialAmount?: string | undefined
}) {
  const [amount, setAmount] = useState(initialAmount)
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
      error={error}
    />
  )
}

function renderInput(
  onAmountChange: (v: string) => void,
  wholeNumber = false,
  error?: string,
  initialAmount?: string,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AmountHarness
        onAmountChange={onAmountChange}
        wholeNumber={wholeNumber}
        error={error}
        initialAmount={initialAmount}
      />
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

  it.each(['1,5', '1,000', '1,000.50', '-5', ' 12 '])(
    '%j reaches the caller unchanged, typed and pasted alike',
    async (text) => {
      const user = userEvent.setup()
      const onAmountChange = vi.fn()
      renderInput(onAmountChange)

      const input = screen.getByTestId('amount-currency-amount-input')
      await user.type(input, text)
      expect(onAmountChange).toHaveBeenLastCalledWith(text)
      await user.clear(input)
      await user.paste(text)
      expect(onAmountChange).toHaveBeenLastCalledWith(text)
      expect(input).toHaveValue(text)
    },
  )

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
    // Nothing after it: a separator would end the row when the rate wraps.
    expect(converted).toHaveTextContent(/^≈ 10,84 USD$/)
    // Without a rate day: the current rate, and the day the answer names.
    expect(mockApiGet).toHaveBeenLastCalledWith('/finance/exchange-rate')
    expect(screen.getByText('01.01.2026')).toBeInTheDocument()
  })

  function renderFor(rateDay: string, currency: Currency = 'UAH') {
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AmountCurrencyInput
          amount="4000"
          currency={currency}
          rateDay={rateDay}
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
  }

  it('with a rate day the hint asks for the rate of that day and names the day of the rate', async () => {
    mockApiGet.mockClear()
    mockApiGet.mockResolvedValueOnce({
      data: {
        usdUah: '40',
        usdtUah: '40',
        eurUah: '45',
        date: '20260805',
        rateDate: '20260731',
      },
    })
    renderFor('2026-08-05')
    expect(await screen.findByText(/≈/)).toHaveTextContent('≈ 100,00 USD')
    expect(mockApiGet.mock.calls).toEqual([['/finance/exchange-rate?date=20260805']])
    expect(screen.getByText(/31\.07\.2026/)).toBeInTheDocument()
    expect(screen.queryByText('приблизний курс')).not.toBeInTheDocument()
  })

  it('a rate of an earlier day names that day, not an approximate rate', async () => {
    mockApiGet.mockResolvedValueOnce({
      data: {
        usdUah: '40',
        usdtUah: '40',
        eurUah: '45',
        date: '20260805',
        rateDate: '20260731',
        stale: true,
      },
    })
    renderFor('2026-08-05')
    expect(await screen.findByText(/31\.07\.2026/)).toBeInTheDocument()
    expect(screen.queryByText('приблизний курс')).not.toBeInTheDocument()
  })

  it('a rate without a day of its own is named approximate, not the rate of the asked day', async () => {
    mockApiGet.mockResolvedValueOnce({
      data: { usdUah: '40', usdtUah: '40', eurUah: '45', date: '20260805', stale: true },
    })
    renderFor('2026-08-05')
    expect(await screen.findByText(/≈/)).toHaveTextContent('≈ 100,00 USD')
    expect(screen.queryByText(/05\.08\.2026/)).not.toBeInTheDocument()
    expect(screen.getByText('приблизний курс')).toBeInTheDocument()
  })

  it('names the approximate rate in English too', async () => {
    await loadCatalog('en')
    mockApiGet.mockResolvedValueOnce({
      data: { usdUah: '40', usdtUah: '40', eurUah: '45', date: '20260805', stale: true },
    })
    renderFor('2026-08-05')
    expect(await screen.findByText('approximate rate')).toBeInTheDocument()
  })

  it('USD converts 1 to 1, so its hint names neither a day nor an approximate rate', async () => {
    mockApiGet.mockResolvedValueOnce({
      data: { usdUah: '40', usdtUah: '40', eurUah: '45', date: '20260805', stale: true },
    })
    renderFor('2026-08-05', 'USD')
    expect(await screen.findByText('1 USD = 1 USD')).toBeInTheDocument()
    expect(screen.queryByText(/приблизний курс|05\.08\.2026/)).not.toBeInTheDocument()
  })

  it.each([
    ['UAH', '1 USD = 40.00 UAH', 'text-muted-foreground'],
    ['USD', '1 USD = 1 USD', 'font-medium'],
  ] as const)('the %s hint wraps between its parts', async (currency, rate, tone) => {
    mockApiGet.mockResolvedValueOnce({
      data: { usdUah: '40', usdtUah: '40', eurUah: '45', date: '20260805', rateDate: '20260805' },
    })
    renderFor('2026-08-05', currency)
    const part = await screen.findByText(rate)
    expect(part).toHaveClass('whitespace-nowrap', tone)
    // eslint-disable-next-line testing-library/no-node-access -- the hint box has no role or test id
    expect(part.parentElement).toHaveClass('flex', 'flex-wrap', 'text-blue-400')
    expect(screen.queryAllByText(/≈/)).toHaveLength(currency === 'USD' ? 0 : 1)
  })

  it('an emptied day field asks for no rate', () => {
    mockApiGet.mockClear()
    renderFor('')
    expect(mockApiGet).not.toHaveBeenCalled()
  })

  it.each(['UAH', 'EUR'] as const)('%s with an unusable rate: no hint', async (currency) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(['exchange-rate', kyivToday()], {
      usdUah: '0',
      usdtUah: '0',
      eurUah: '45.0',
      date: '20260101',
    })
    render(
      <QueryClientProvider client={queryClient}>
        <AmountCurrencyInput
          amount="10"
          currency={currency}
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.queryByText(/≈|Infinity|1 (USD|EUR) =/)).not.toBeInTheDocument()
    // No text: no empty bar under the amount either.
    // eslint-disable-next-line testing-library/no-node-access -- the hint box has no role or test id
    expect(document.querySelector('div:empty')).toBeNull()
  })

  it('while the rate loads, its place is held', () => {
    mockApiGet.mockReturnValueOnce(new Promise(() => {}))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AmountCurrencyInput
          amount="10"
          currency="UAH"
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    // eslint-disable-next-line testing-library/no-node-access -- the skeleton has no role or test id
    expect(document.querySelector('.border-border\\/50 > .animate-pulse')).toBeInTheDocument()
  })
})

describe('AmountCurrencyInput — wholeNumber', () => {
  it('has a keyboard without separators, and leaves the message to the caller', async () => {
    const onAmountChange = vi.fn()
    renderInput(onAmountChange, true)
    const input = screen.getByTestId('amount-currency-amount-input')
    expect(input).toHaveAttribute('inputMode', 'numeric')
    await userEvent.setup().type(input, '1,000')
    expect(onAmountChange).toHaveBeenLastCalledWith('1,000')
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it.each([
    ['1.000', 0],
    ['10', 1],
    [' 10 ', 1],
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

describe('AmountCurrencyInput — a thousands group still being typed (CR-L-2)', () => {
  const NOT_A_NUMBER =
    'Напишіть лише число, наприклад 1000,50 або 1 000,50 — без мінуса й валюти. Тисячі відділяйте пробілом.'

  it('typing «1 000» never shows an error, neither its own nor the one of the caller', async () => {
    const user = userEvent.setup()
    renderInput(() => {}, false, 'Enter an amount')
    const input = screen.getByTestId('amount-currency-amount-input')
    await user.type(input, '1 ')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an amount')
    for (const [key, text] of [
      ['0', '1 0'],
      ['0', '1 00'],
    ] as const) {
      await user.type(input, key)
      expect(input).toHaveValue(text)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    }
    await user.type(input, '0')
    expect(input).toHaveValue('1 000')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an amount')
  })

  it.each([
    ['blur', '{Tab}'],
    ['Enter', '{Enter}'],
  ])('an unfinished group is an error on %s, and typing on hides it again', async (_how, key) => {
    const user = userEvent.setup()
    renderInput(() => {})
    const input = screen.getByTestId('amount-currency-amount-input')
    await user.type(input, '1 0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.keyboard(key)
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_A_NUMBER)
    await user.type(input, '0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a click elsewhere that leaves the focus in the field makes an unfinished group an error', async () => {
    const user = userEvent.setup()
    renderInput(() => {})
    const input = screen.getByTestId('amount-currency-amount-input')
    await user.type(input, '1 0')
    // A click in the field moves the cursor: the person is still typing.
    await user.click(input)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // No press before it, so no blur: the way a button with `keepFieldFocus` clicks.
    fireEvent.click(document.body)
    expect(input).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_A_NUMBER)
  })

  it('a press on the label keeps the focus in the field, so no error line moves the label away', async () => {
    renderInput(() => {})
    // `false`: the press was cancelled, so the browser does not blur the field.
    expect(fireEvent.mouseDown(screen.getByText('Сума'))).toBe(false)
  })

  it('stops listening for clicks when it is gone', () => {
    const removed = vi.spyOn(document, 'removeEventListener')
    renderInput(() => {})
    cleanup()
    expect(removed.mock.calls.filter(([type]) => type === 'click')).toHaveLength(1)
    removed.mockRestore()
  })

  it('a space before an unfinished group does not make it an error', async () => {
    const user = userEvent.setup()
    renderInput(() => {})
    const input = screen.getByTestId('amount-currency-amount-input')
    await user.type(input, ' 1 0')
    expect(input).toHaveValue(' 1 0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('moving the cursor inside an unfinished group does not make it an error', async () => {
    const user = userEvent.setup()
    renderInput(() => {})
    await user.type(screen.getByTestId('amount-currency-amount-input'), '1 0{ArrowLeft}')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('an unfinished group nobody is typing is an error from the start', () => {
    renderInput(() => {}, false, undefined, '1 0')
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_A_NUMBER)
  })

  it('other unreadable text is an error at once', async () => {
    const user = userEvent.setup()
    renderInput(() => {})
    await user.type(screen.getByTestId('amount-currency-amount-input'), '-5')
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_A_NUMBER)
  })
})

describe('AmountCurrencyInput — error is announced on the amount input (QA-M-1)', () => {
  function renderWithError(error?: string, amount = '', currency: Currency = 'USDT') {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AmountCurrencyInput
          amount={amount}
          currency={currency}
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

  it.each([
    ['1,000', 'Суму «1,000» можна прочитати по-різному. Напишіть 1000 або 1.'],
    ['1.000', 'Суму «1.000» можна прочитати по-різному. Напишіть 1000 або 1.'],
    ['45,500', 'Суму «45,500» можна прочитати по-різному. Напишіть 45500 або 45,5.'],
    // Not «45.125» again: that is the text being refused.
    ['45.125', 'Суму «45.125» можна прочитати по-різному. Напишіть 45125 або 45.1250.'],
    // A transaction takes at most 500000.
    ['600,000', 'Суму «600,000» можна прочитати по-різному. Напишіть 600 або суму до 500000.'],
    [
      '12,345,678',
      'Напишіть лише число, наприклад 1000,50 або 1 000,50 — без мінуса й валюти. Тисячі відділяйте пробілом.',
    ],
    [
      '-5',
      'Напишіть лише число, наприклад 1000,50 або 1 000,50 — без мінуса й валюти. Тисячі відділяйте пробілом.',
    ],
  ])('%s is explained by the field itself, before the error of the caller', (amount, message) => {
    const input = renderWithError('Enter an amount', amount)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription(message)
    expect(screen.getByTestId('amount-error')).toHaveTextContent(message)
  })

  // CR-L-5: `99999999999` is over the limit of the caller, and a converted figure beside the refusal reads as an accepted amount.
  it.each([
    [undefined, '10', 1],
    ['Too large', '99999999999', 0],
    [undefined, '1,000', 0],
    [undefined, '0', 0],
  ])('error %s, amount %s: %i conversions shown', async (error, amount, hints) => {
    mockApiGet.mockResolvedValueOnce({
      data: { usdUah: '41.5', usdtUah: '41.5', eurUah: '45.0', date: '20260101' },
    })
    renderWithError(error, amount, 'EUR')
    await screen.findByText('1 EUR = 1.0843 USD')
    expect(screen.queryAllByText(/≈/)).toHaveLength(hints)
  })

  it('sizes the amount and the currency alike', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AmountCurrencyInput
          amount=""
          currency="USDT"
          onAmountChange={() => {}}
          onCurrencyChange={() => {}}
          inputClassName="min-h-[44px]"
        />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    expect(screen.getByTestId('amount-currency-amount-input')).toHaveClass('min-h-[44px]')
    expect(screen.getByRole('combobox')).toHaveClass('min-h-[44px]')
  })

  it('is announced when it appears', () => {
    renderWithError('Enter an amount')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an amount')
  })

  it('carries no invalid state and no description without an error', () => {
    const input = renderWithError()
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-describedby')
  })
})
