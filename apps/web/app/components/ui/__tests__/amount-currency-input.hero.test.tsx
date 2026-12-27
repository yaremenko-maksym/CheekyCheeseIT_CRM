/** `AmountCurrencyInput variant="hero"`: the large amount of the add-transaction sheet. */
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { I18nTestProvider, loadCatalog } from '@/test/i18n'

const { get } = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ api: { get } }))

import { AmountCurrencyInput } from '../amount-currency-input'

const RATES = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '20261220' }

function hero(over: Partial<Parameters<typeof AmountCurrencyInput>[0]> = {}) {
  const props = {
    amount: '',
    currency: 'USD' as const,
    onAmountChange: vi.fn(),
    onCurrencyChange: vi.fn(),
    ...over,
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <AmountCurrencyInput variant="hero" {...props} />
    </QueryClientProvider>,
    { wrapper: I18nTestProvider },
  )
  return props
}
const field = () => screen.getByTestId('amount-currency-amount-input')

beforeEach(async () => {
  await loadCatalog('uk')
  get.mockReset().mockResolvedValue({ data: RATES })
})

describe('hero amount', () => {
  it('is named «Сума», shows 0,00 while empty and opens the decimal keyboard', () => {
    hero()
    expect(screen.getByLabelText('Сума')).toBe(field())
    expect(field()).toHaveAttribute('placeholder', '0,00')
    expect(field()).toHaveAttribute('inputMode', 'decimal')
    expect(field()).not.toHaveAttribute('aria-invalid')
    expect(field()).not.toHaveAttribute('aria-describedby')
  })

  it('the first press takes the whole amount, the next one is the browser’s (QA-M-4)', () => {
    hero({ amount: '1060.5' })
    expect(fireEvent.mouseDown(field())).toBe(false)
    expect(field()).toHaveFocus()
    const { selectionStart, selectionEnd } = field() as HTMLInputElement
    expect([selectionStart, selectionEnd]).toEqual([0, 6])
    expect(fireEvent.mouseDown(field())).toBe(true)
  })

  it('Tab and Shift+Tab into a filled amount replace it, not add to it (QA-M-4)', async () => {
    const user = userEvent.setup()
    hero({ amount: '1060.5' })
    for (const shift of [false, true]) {
      act(() => (shift ? screen.getByRole('combobox') : document.body).focus())
      await user.tab({ shift })
      expect(field()).toHaveFocus()
      expect(field()).toHaveValue('1060.5')
      const { selectionStart, selectionEnd } = field() as HTMLInputElement
      expect([selectionStart, selectionEnd]).toEqual([0, 6])
    }
  })

  it('back in the window the amount is not selected anew: only the window lost the focus', () => {
    hero({ amount: '1060.5' })
    act(() => field().focus())
    ;(field() as HTMLInputElement).setSelectionRange(6, 6)
    // The browser blurs the field of a window that is left, and it stays the active element.
    fireEvent.blur(field())
    expect(field()).toHaveValue('1060.5')
    fireEvent.focus(field())
    const { selectionStart, selectionEnd } = field() as HTMLInputElement
    expect([selectionStart, selectionEnd]).toEqual([6, 6])
  })

  it.each(['1,5', '1.5', '1,000', '-5', ' 12 '])('hands «%s» over as it was entered', (text) => {
    const { onAmountChange } = hero()
    expect(fireEvent.keyDown(field(), { key: '-' })).toBe(true)
    fireEvent.change(field(), { target: { value: text } })
    expect(onAmountChange).toHaveBeenCalledWith(text)
  })

  it.each([
    ['uk', '1250.5', '1 250,50', '0,00'],
    ['uk', '1250,5', '1 250,50', '0,00'],
    ['en', '1250,5', '1,250.50', '0.00'],
    ['en', '1 250.5', '1,250.50', '0.00'],
    ['uk', '7', '7,00', '0,00'],
    ['uk', '45.1250', '45,125', '0,00'],
    ['uk', '0.12345678', '0,12345678', '0,00'],
    ['en', '.5', '0.50', '0.00'],
  ] as const)(
    '%s: %s reads «%s» at rest, as typed with the focus',
    async (locale, amount, text, zero) => {
      await loadCatalog(locale)
      hero({ amount })
      expect((field() as HTMLInputElement).value.replace(/\s/g, ' ')).toBe(text)
      expect(field()).toHaveAttribute('placeholder', zero)
      fireEvent.focus(field())
      expect(field()).toHaveValue(amount)
      fireEvent.blur(field())
      expect((field() as HTMLInputElement).value.replace(/\s/g, ' ')).toBe(text)
    },
  )

  it.each(['', ' '])('«%s» is empty: no text and no error', (amount) => {
    hero({ amount })
    expect(field()).toHaveValue(amount)
    expect(field()).not.toHaveAttribute('aria-invalid')
  })

  it.each([
    ['1,000', 'Суму «1,000» можна прочитати по-різному. Напишіть 1000 або 1.'],
    [
      '-5',
      'Напишіть лише число, наприклад 1000,50 або 1 000,50. Без мінуса й валюти. Тисячі відділяйте пробілом.',
    ],
  ])(
    '«%s» stays as it is and says how to write it, before any error of the form',
    (amount, why) => {
      hero({ amount, error: 'Вкажіть суму' })
      expect(field()).toHaveValue(amount)
      expect(field()).toHaveAttribute('aria-invalid', 'true')
      expect(field()).toHaveAccessibleDescription(why)
    },
  )

  it('reports the blur', () => {
    const onAmountBlur = vi.fn()
    hero({ onAmountBlur })
    fireEvent.blur(field())
    expect(onAmountBlur).toHaveBeenCalledTimes(1)
  })

  it('an error is tied to the field', () => {
    hero({ error: 'Вкажіть суму', errorTestId: 'amount-error' })
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(field()).toHaveAccessibleDescription('Вкажіть суму')
    expect(screen.getByTestId('amount-error')).toHaveTextContent('Вкажіть суму')
  })

  it('the currency names itself; a locked one says so and cannot open', () => {
    hero({ currency: 'USDT', disableCurrency: true })
    const trigger = screen.getByRole('combobox', { name: 'Валюта: USDT, змінити не можна' })
    expect(trigger).toBeDisabled()
    expect(screen.getByTestId('amount-currency-lock')).toBeInTheDocument()
  })

  it('disabled closes the amount and the currency', () => {
    hero({ disabled: true })
    expect(field()).toBeDisabled()
    expect(screen.getByRole('combobox')).toBeDisabled()
  })

  it('an open currency has no lock', () => {
    hero()
    expect(screen.queryByTestId('amount-currency-lock')).not.toBeInTheDocument()
  })

  it('another currency is reported', () => {
    const { onCurrencyChange } = hero()
    fireEvent.click(screen.getByRole('combobox', { name: 'Валюта: USD' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'USDT',
      'USD',
      'EUR',
      'UAH',
    ])
    fireEvent.click(screen.getByRole('option', { name: 'EUR' }))
    expect(onCurrencyChange).toHaveBeenCalledWith('EUR')
  })

  it('UAH: the NBU rate, and the sum in dollars once it is typed', async () => {
    hero({ currency: 'UAH', amount: '400' })
    expect(await screen.findByText('Курс НБУ на 20.12.2026: 1 USD = 40,00 UAH')).toBeVisible()
    expect(screen.getByText(/^≈ 10,00\sUSD$/)).toBeInTheDocument()
  })

  it('EUR without an amount: the rate alone', async () => {
    hero({ currency: 'EUR' })
    expect(await screen.findByText('Курс НБУ на 20.12.2026: 1 EUR = 1,1000 USD')).toBeVisible()
    expect(screen.queryByText(/≈/)).not.toBeInTheDocument()
  })

  it('the rate is a placeholder until it comes', () => {
    get.mockReturnValue(new Promise(() => {}))
    hero({ currency: 'EUR' })
    expect(screen.getByTestId('amount-rate-loading')).toBeInTheDocument()
  })

  it('a rate that did not come leaves the amount usable', async () => {
    get.mockRejectedValue(new Error('no rate'))
    hero({ currency: 'EUR', amount: '5' })
    await waitFor(() => expect(screen.queryByTestId('amount-rate-loading')).not.toBeInTheDocument())
    expect(field()).toHaveValue('5,00')
    expect(screen.queryByText(/Курс НБУ|≈/)).not.toBeInTheDocument()
  })

  it.each(['USD', 'USDT'] as const)('%s needs no rate line', (currency) => {
    hero({ currency, amount: '5' })
    expect(screen.queryByText(/Курс НБУ/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('amount-rate-loading')).not.toBeInTheDocument()
  })
})

describe('typing into the hero amount', () => {
  /** The form around it: keeps the plain text and hands it back. */
  function form(start = '') {
    let kept = start
    function Form() {
      const [amount, setAmount] = useState(start)
      kept = amount
      return (
        <AmountCurrencyInput
          variant="hero"
          amount={amount}
          currency="USD"
          onAmountChange={setAmount}
          onCurrencyChange={() => {}}
        />
      )
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Form />
      </QueryClientProvider>,
      { wrapper: I18nTestProvider },
    )
    return () => kept
  }
  const input = () => field() as HTMLInputElement
  const caretAt = (n: number) => ({ initialSelectionStart: n, initialSelectionEnd: n })

  it.each(['uk', 'en'] as const)(
    '%s: every key stays as typed, and the form gets the same text',
    async (locale) => {
      await loadCatalog(locale)
      const user = userEvent.setup()
      const kept = form()
      for (const [keys, text] of [
        ['1250,', '1250,'],
        ['505', '1250,505'],
        ['.', '1250,505.'],
        ['a', '1250,505.a'],
      ] as const) {
        await user.type(field(), keys)
        expect([input().value, kept()]).toEqual([text, text])
      }
    },
  )

  it('a pasted «1,000» is not guessed, whatever stood there before', async () => {
    const user = userEvent.setup()
    const kept = form('1.5')
    await user.tripleClick(field())
    await user.paste('1,000')
    expect([input().value, kept()]).toEqual(['1,000', '1,000'])
  })

  it('an amount left without a blur handler reads like every other amount', async () => {
    const user = userEvent.setup()
    form()
    await user.type(field(), '1250,5')
    await user.tab()
    expect(input().value).toBe('1\u00a0250,50')
  })

  it.each([
    ['blur', '{Tab}'],
    ['Enter', '{Enter}'],
  ])('an unfinished group is an error on %s only, not while typing', async (_how, key) => {
    const user = userEvent.setup()
    form()
    await user.type(field(), '1 0{ArrowLeft}{ArrowRight}')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await user.keyboard(key)
    expect(screen.getByRole('alert')).toHaveTextContent(/^Напишіть лише число/)
    await user.type(field(), '0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a key typed in the middle leaves the caret there', async () => {
    const user = userEvent.setup()
    form('1250')
    await user.click(field())
    await user.type(field(), '.', caretAt(2))
    expect(field()).toHaveValue('12.50')
    expect([input().selectionStart, input().selectionEnd]).toEqual([3, 3])
  })
})

it('a field without the focus is not selected: in Safari that would open the keyboard', async () => {
  const select = vi.spyOn(HTMLInputElement.prototype, 'select')
  hero({ amount: '1060.5' })
  expect(select).not.toHaveBeenCalled()
  act(() => field().focus())
  expect(select).toHaveBeenCalled()
  select.mockClear()
  act(() => field().blur())
  expect(select).not.toHaveBeenCalled()
  select.mockRestore()
})
