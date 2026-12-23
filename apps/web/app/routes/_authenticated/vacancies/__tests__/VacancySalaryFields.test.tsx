/**
 * task-i18n-stage3c-pr2 (CI-MUT, fix-round A) — `VacancySalaryFields`'s own
 * `validateAmount`/cross-field-min-max validators had ZERO direct coverage
 * before this round (only exercised through `VacancySheet.test.tsx`'s
 * happy-path fill, which never touches an invalid value at all) — the
 * mutation gate found 14 surviving mutants here: the amount-validity
 * boundary (empty / zero / negative / non-numeric / positive), the
 * max-below-min cross-check, and the error-state `text-destructive` label
 * class on both fields.
 */
import { render, screen, fireEvent } from '@testing-library/react'
import { describe, expect, it, beforeEach } from 'vitest'
import { useForm } from '@tanstack/react-form'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { VacancySalaryFields } from '../components/VacancySalaryFields'

beforeEach(async () => {
  await loadCatalog('uk')
})

function Harness({ salaryMin = '', salaryMax = '' }: { salaryMin?: string; salaryMax?: string }) {
  const form = useForm({
    defaultValues: { salaryMin, salaryMax, salaryCurrency: 'USDT', salaryPeriod: 'MONTH' },
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same AnyForm pattern VacancyFormFields.tsx itself uses
  return <VacancySalaryFields form={form as any} />
}

function renderHarness(props: { salaryMin?: string; salaryMax?: string } = {}) {
  return render(
    <I18nTestProvider>
      <Harness {...props} />
    </I18nTestProvider>,
  )
}

describe('VacancySalaryFields — validateAmount boundary (CI-MUT, fix-round A)', () => {
  it('empty value on blur: no error (a legacy vacancy can genuinely have no salary yet)', () => {
    renderHarness()
    const min = screen.getByTestId('vacancy-form-salary-min')
    fireEvent.blur(min)
    expect(screen.queryByText('Введіть додатне число')).not.toBeInTheDocument()
  })

  it('zero on blur: error "Введіть додатне число", label turns text-destructive', () => {
    renderHarness()
    const min = screen.getByTestId('vacancy-form-salary-min')
    fireEvent.change(min, { target: { value: '0' } })
    fireEvent.blur(min)
    expect(screen.getByText('Введіть додатне число')).toBeInTheDocument()
    expect(screen.getByText('Мінімум').className).toMatch(/text-destructive/)
    expect(screen.getByText('Мінімум').className).toMatch(/text-xs/)
  })

  it.each([
    ['1,000', 'Суму «1,000» можна прочитати по-різному. Напишіть 1000 або 1.'],
    [
      '-5',
      'Напишіть лише число, наприклад 1000,50 або 1 000,50 — без мінуса й валюти. Тисячі відділяйте пробілом.',
    ],
    ['1000.555', 'Не більше 2 знаків після крапки — інакше суму буде округлено'],
    ['10000000.01', 'Сума не може перевищувати 10 000 000'],
  ])('%s on blur stays in the field and is refused with its reason', (text, message) => {
    renderHarness()
    const min = screen.getByTestId('vacancy-form-salary-min')
    fireEvent.change(min, { target: { value: text } })
    fireEvent.blur(min)
    expect(min).toHaveValue(text)
    expect(screen.getByText(message)).toBeInTheDocument()
  })

  it.each([
    [
      'uk',
      'Суму «20.125» можна прочитати по-різному. Напишіть 20125 або число, де не більше 2 знаків після крапки.',
    ],
    ['en', '“20.125” can be read two ways. Write 20125, or a number with no more than 2 decimals.'],
  ] as const)('%s: the hint offers only amounts this field takes', async (locale, message) => {
    await loadCatalog(locale)
    renderHarness()
    const min = screen.getByTestId('vacancy-form-salary-min')
    fireEvent.change(min, { target: { value: '20.125' } })
    fireEvent.blur(min)
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    for (const offered of ['20125', '20.12']) {
      fireEvent.change(min, { target: { value: offered } })
      fireEvent.blur(min)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    }
  })

  it('the largest amount the API takes is accepted', () => {
    renderHarness()
    const min = screen.getByTestId('vacancy-form-salary-min')
    fireEvent.change(min, { target: { value: '10000000' } })
    fireEvent.blur(min)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a positive value on blur: no error, label stays the plain class', () => {
    renderHarness()
    const min = screen.getByTestId('vacancy-form-salary-min')
    fireEvent.change(min, { target: { value: '3000' } })
    fireEvent.blur(min)
    expect(screen.queryByText('Введіть додатне число')).not.toBeInTheDocument()
    expect(screen.getByText('Мінімум').className).not.toMatch(/text-destructive/)
  })
})

describe('VacancySalaryFields — names and errors for a screen reader (CR-L-1)', () => {
  it('names the group and every control by its visible label', () => {
    renderHarness()
    expect(screen.getByRole('group', { name: 'Вилка зарплати' })).toBeInTheDocument()
    expect(screen.getByLabelText('Мінімум')).toBe(screen.getByTestId('vacancy-form-salary-min'))
    expect(screen.getByLabelText('Максимум')).toBe(screen.getByTestId('vacancy-form-salary-max'))
    expect(screen.getByRole('combobox', { name: 'Валюта' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Період' })).toBeInTheDocument()
  })

  it.each(['min', 'max'])('links the error to the %s input and announces it', (bound) => {
    renderHarness()
    const input = screen.getByTestId(`vacancy-form-salary-${bound}`)
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-describedby')
    fireEvent.change(input, { target: { value: '0' } })
    fireEvent.blur(input)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Введіть додатне число')
    expect(screen.getByRole('alert')).toHaveTextContent('Введіть додатне число')
  })
})

describe('VacancySalaryFields — max-below-min cross-check (CI-MUT, fix-round A)', () => {
  it('max less than an already-filled min: "Максимум не може бути меншим за мінімум", label red', () => {
    renderHarness({ salaryMin: '5000' })
    const max = screen.getByTestId('vacancy-form-salary-max')
    fireEvent.change(max, { target: { value: '3000' } })
    fireEvent.blur(max)
    expect(screen.getByText('Максимум не може бути меншим за мінімум')).toBeInTheDocument()
    expect(screen.getByText('Максимум').className).toMatch(/text-destructive/)
    expect(screen.getByText('Максимум').className).toMatch(/text-xs/)
  })

  it.each([
    ['1000,75', '1000,50', 1],
    ['1000,50', '1000,75', 0],
    ['1000,50', '1000.5', 0],
    ['1,000', '5', 0],
  ])('min %s, max %s: %i cross-check errors', (salaryMin, text, count) => {
    renderHarness({ salaryMin })
    const max = screen.getByTestId('vacancy-form-salary-max')
    fireEvent.change(max, { target: { value: text } })
    fireEvent.blur(max)
    expect(screen.queryAllByText('Максимум не може бути меншим за мінімум')).toHaveLength(count)
  })

  it('max greater than min: no cross-check error', () => {
    renderHarness({ salaryMin: '3000' })
    const max = screen.getByTestId('vacancy-form-salary-max')
    fireEvent.change(max, { target: { value: '5000' } })
    fireEvent.blur(max)
    expect(screen.queryByText('Максимум не може бути меншим за мінімум')).not.toBeInTheDocument()
  })

  it('min left empty: max alone is validated for positivity only, no cross-check crash', () => {
    renderHarness()
    const max = screen.getByTestId('vacancy-form-salary-max')
    fireEvent.change(max, { target: { value: '5000' } })
    fireEvent.blur(max)
    expect(screen.queryByText('Максимум не може бути меншим за мінімум')).not.toBeInTheDocument()
    expect(screen.queryByText('Введіть додатне число')).not.toBeInTheDocument()
  })
})

describe('VacancySalaryFields — a corrected amount', () => {
  const field = (bound: 'min' | 'max') => screen.getByTestId(`vacancy-form-salary-${bound}`)
  const type = (bound: 'min' | 'max', value: string) =>
    fireEvent.change(field(bound), { target: { value } })

  it.each(['min', 'max'] as const)('%s: the error goes while the user types', (bound) => {
    renderHarness()
    type(bound, '0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.blur(field(bound))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    type(bound, '3000')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // The next value is judged on blur again.
    type(bound, '0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a lower minimum clears the error of the maximum', () => {
    renderHarness({ salaryMin: '5000' })
    type('max', '3000')
    fireEvent.blur(field('max'))
    expect(screen.getByRole('alert')).toHaveTextContent('Максимум не може бути меншим за мінімум')
    type('min', '4000')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    type('min', '2000')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
