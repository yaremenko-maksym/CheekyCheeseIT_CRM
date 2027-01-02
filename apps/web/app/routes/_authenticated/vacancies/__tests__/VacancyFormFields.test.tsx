import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useForm } from '@tanstack/react-form'
import { loadCatalog, I18nTestProvider } from '@/test/i18n'
import { VacancyFormFields, type VacancyFormStep } from '../components/VacancyFormFields'
import { emptyVacancyFormValues, type VacancyFormValues } from '../constants'

const onFieldEdited = vi.fn()
const seen: { values?: VacancyFormValues } = {}

function Harness({ errors, stored }: { errors: Record<string, string> | null; stored: boolean }) {
  const form = useForm({ defaultValues: emptyVacancyFormValues() })
  const [step, setStep] = useState<VacancyFormStep>('main')
  const [linked, setLinked] = useState(true)
  return (
    <>
      <VacancyFormFields
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the AnyForm pattern of the component
        form={form as any}
        step={step}
        onStepChange={setStep}
        stored={stored}
        slugAutoLinked={linked}
        onSlugAutoLinkedChange={setLinked}
        focusRequest={null}
        submitFieldErrors={errors}
        onFieldEdited={onFieldEdited}
      />
      <button type="button" onClick={() => setStep('main')}>
        An error on the first step
      </button>
      <form.Subscribe selector={(s) => s.values}>
        {(values) => {
          seen.values = values
          return null
        }}
      </form.Subscribe>
    </>
  )
}
const open = (errors: Record<string, string> | null = null, stored = false) =>
  render(
    <I18nTestProvider>
      <Harness errors={errors} stored={stored} />
    </I18nTestProvider>,
  )
const field = (name: string) => screen.getByTestId(`vacancy-form-${name}`)
const leave = (name: string, value: string) => {
  fireEvent.change(field(name), { target: { value } })
  fireEvent.blur(field(name))
}

beforeEach(async () => {
  await loadCatalog('uk')
  onFieldEdited.mockReset()
})

describe('VacancyFormFields', () => {
  it.each([
    ['title', 'ab', 'Мінімум 3 символи', 'Senior React Developer', ''],
    [
      'slug',
      'Bad-Slug',
      'Малі латинські літери, цифри та дефіс',
      'good-slug',
      'Латиниця, цифри, дефіс.',
    ],
    ['description', 'short', 'Мінімум 10 символів', 'A long enough text.', 'Підтримує Markdown'],
  ])(
    '%s: says what is wrong when left, and not once it is right',
    (name, bad, message, good, hint) => {
      open()
      expect(field(name)).toHaveAccessibleDescription(hint)
      leave(name, bad)
      expect(field(name)).toHaveAttribute('aria-invalid', 'true')
      expect(field(name).getAttribute('aria-describedby')).toBeTruthy()
      expect(screen.getByText(message)).toBeInTheDocument()
      leave(name, good)
      expect(field(name)).not.toHaveAttribute('aria-invalid', 'true')
      expect(screen.queryByText(message)).toBeNull()
    },
  )

  it('says where the address comes from once the title can give one', () => {
    open()
    fireEvent.change(field('title'), { target: { value: 'Senior Dev' } })
    expect(field('slug')).toHaveAccessibleDescription('Складається з назви, можна змінити.')
  })

  it('a stored address does not follow the title: says what a change of it does', () => {
    open(null, true)
    expect(field('slug')).toHaveAccessibleDescription(
      'Якщо змінити адресу, старі посилання на вакансію не працюватимуть.',
    )
  })

  it('the way to the other step and back starts at its top, with the focus in it', () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    const focused = vi.spyOn(HTMLElement.prototype, 'focus')
    open()
    expect(scrolled).not.toHaveBeenCalled()
    const more = field('more')
    more.focus()
    fireEvent.click(more)
    const next = screen.getByRole('group', { name: 'Переклади та SEO' })
    expect(next).toHaveFocus()
    expect(next).toHaveAttribute('tabindex', '-1')
    // The focus alone would scroll the step to the middle.
    expect(focused).toHaveBeenLastCalledWith({ preventScroll: true })
    expect(scrolled).toHaveBeenLastCalledWith({ block: 'start' })
    expect(scrolled.mock.contexts.at(-1)).toBe(next)
    fireEvent.click(field('back'))
    const main = screen.getByRole('group', { name: 'Вакансія' })
    expect(main).toHaveFocus()
    expect(main).toHaveAttribute('tabindex', '-1')
    expect(scrolled.mock.contexts.at(-1)).toBe(main)
    scrolled.mockRestore()
    focused.mockRestore()
  })

  it('a step that a failed submit turned leaves the focus to the error', () => {
    open()
    fireEvent.click(field('more'))
    fireEvent.click(screen.getByRole('button', { name: 'An error on the first step' }))
    expect(screen.getByRole('group', { name: 'Вакансія' })).not.toHaveFocus()
  })

  it.each([
    ['title', 'ab ', true],
    ['slug', ' good-slug ', false],
  ])('%s «%s»: judged without the spaces around it, as it is sent', (name, value, wrong) => {
    open()
    leave(name, value)
    expect(field(name).getAttribute('aria-invalid') === 'true').toBe(wrong)
  })

  it('the address that follows the title loses its old error too', () => {
    open()
    fireEvent.change(field('title'), { target: { value: 'Senior Dev' } })
    expect(field('slug')).toHaveValue('senior-dev')
    expect(onFieldEdited).toHaveBeenCalledWith('slug')
  })

  it('every label names its control', () => {
    open()
    for (const [label, name] of [
      ['Назва', 'title'],
      ['Адреса на сайті після /careers/', 'slug'],
      ['Опис', 'description'],
      ['Навички (через кому) (необов’язково)', 'skills'],
      ['Необхідний досвід (місяців) (необов’язково)', 'experience-months'],
      ['Кваліфікація (необов’язково)', 'qualifications'],
      ['Обов’язки (необов’язково)', 'responsibilities'],
      ['Бенефіти (необов’язково)', 'job-benefits'],
      ['Робочі години (необов’язково)', 'work-hours'],
    ] as const) {
      expect(field(name)).toHaveAccessibleName(label)
    }
    expect(field('work-hours')).toHaveAttribute('placeholder', '40 годин на тиждень')
    expect(field('title')).toHaveAttribute('placeholder', 'Наприклад, Senior Go Engineer')
    expect(field('slug')).toHaveAttribute('spellcheck', 'false')
  })

  it.each([
    ['domain', 'FinTech', 'domain', 'FINTECH'],
    ['employment-type', 'Часткова зайнятість', 'employmentType', 'PART_TIME'],
    ['salary-currency', 'EUR', 'salaryCurrency', 'EUR'],
    ['salary-period', 'Година', 'salaryPeriod', 'HOUR'],
  ] as const)('%s: a choice from the list goes into the form', async (name, label, key, value) => {
    open()
    await userEvent.click(field(name))
    await userEvent.click(await screen.findByRole('option', { name: label }))
    expect(seen.values?.[key]).toBe(value)
    expect(field(name)).toHaveTextContent(label)
  })

  it.each([
    ['title', 'title', 'title'],
    ['slug', 'slug', 'slug'],
    ['description', 'descriptionMd', 'descriptionMd'],
    ['salary-min', 'salaryMin', 'salaryMin'],
    ['salary-max', 'salaryMax', 'salaryMax'],
    ['skills', 'skills', 'skills.2'],
    ['experience-months', 'experienceMonths', 'experienceMonths'],
    ['qualifications', 'qualifications', 'qualifications'],
    ['responsibilities', 'responsibilities', 'responsibilities'],
    ['job-benefits', 'jobBenefits', 'jobBenefits'],
    ['work-hours', 'workHours', 'workHours'],
  ] as const)('%s: shows an error of the submit, reports the edit', (name, key, path) => {
    open({ [path]: 'Сервер каже ні' })
    expect(screen.getAllByText('Сервер каже ні')).toHaveLength(1)
    expect(field(name)).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(field(name), { target: { value: '12' } })
    expect(onFieldEdited).toHaveBeenCalledWith(key)
    expect(seen.values?.[key]).toBe('12')
  })

  it('without errors no field claims to be wrong', () => {
    open()
    expect(screen.queryByTestId('form-field-error-icon')).toBeNull()
  })
})
