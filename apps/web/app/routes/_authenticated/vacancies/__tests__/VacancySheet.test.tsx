import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { Vacancy } from '@crm/shared'
import { createVacancySchema, updateVacancySchema } from '@crm/shared'
import { i18n } from '@lingui/core'
import { clearWrites } from '@/lib/object-writes'
import { ENTERED_AMOUNTS, enterAmount, expectAmountSent } from '@/test/enter-amount'
import { loadCatalog } from '@/test/i18n'
import {
  VAC_0,
  VAC_1,
  VAC_NEW,
  api,
  held,
  makeVacancy,
  noAnswer,
  refusal,
  renderWithClient,
  resetServer,
  server,
  setOnline,
  silentRefusal,
} from './fake-api'

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}))
vi.mock('@/lib/axios', async () => ({ api: (await import('./fake-api')).api }))
vi.mock('@/context/auth', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' }, isLoading: false }),
}))
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => ({ status: 'idle' }) }))
const spies = vi.hoisted(() => ({ snackbar: vi.fn(), tracking: vi.fn(), markSubmitted: vi.fn() }))
vi.mock('@/lib/undo-toast', () => ({ snackbar: spies.snackbar }))
vi.mock('@/lib/telemetry', () => ({
  useFormAbandonTracking: (...args: unknown[]) => {
    spies.tracking(...args)
    return { markSubmitted: spies.markSubmitted }
  },
}))

import { VacancySheet } from '../components/VacancySheet'
import { useVacancyWrites } from '../use-vacancy-writes'

const onClose = vi.fn()
const onDirtyChange = vi.fn()

function Harness({ vacancy, open = true }: { vacancy: Vacancy | null; open?: boolean }) {
  const writes = useVacancyWrites()
  return (
    <VacancySheet
      vacancy={vacancy}
      open={open}
      writes={writes}
      onClose={onClose}
      onDirtyChange={onDirtyChange}
    />
  )
}
const open = (vacancy: Vacancy | null) => renderWithClient(<Harness vacancy={vacancy} />)

const field = (name: string) => screen.getByTestId(`vacancy-form-${name}`)
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const submit = () => fireEvent.click(screen.getByTestId('vacancy-sheet-submit'))
/** What the snackbar said, in the language of the interface. */
const said = () => spies.snackbar.mock.calls.map(([entry]) => i18n._(entry.message))
const fillNew = () => {
  type('title', '  Senior Go Engineer  ')
  type('description', 'A long enough description for validation.')
  type('salary-min', '3000')
  type('salary-max', '5000')
}

beforeEach(async () => {
  await loadCatalog('uk')
  clearWrites()
  setOnline(true)
  resetServer()
  onClose.mockReset()
  onDirtyChange.mockReset()
  vi.mocked(toast.error).mockReset()
  for (const spy of Object.values(spies)) spy.mockReset()
})

describe('the address of a new vacancy', () => {
  it('follows a latin title until it is typed by hand', () => {
    open(null)
    type('title', 'Senior React Developer')
    expect(field('slug')).toHaveValue('senior-react-developer')
    type('slug', 'my-own')
    type('title', 'Senior React Developer II')
    expect(field('slug')).toHaveValue('my-own')
  })

  it('stays empty for a Cyrillic title', () => {
    open(null)
    expect(field('slug')).toHaveAccessibleDescription('Латиниця, цифри, дефіс.')
    type('title', 'Старший розробник')
    expect(field('slug')).toHaveValue('')
  })

  it('a stored one never follows the title', () => {
    open(makeVacancy({ slug: 'stored' }))
    expect(field('slug')).toHaveAccessibleDescription(
      /старі посилання на вакансію не працюватимуть/,
    )
    type('title', 'Renamed')
    expect(field('slug')).toHaveValue('stored')
  })
})

describe('create', () => {
  it('sends one trimmed draft, tells the caller to close', async () => {
    const { client } = open(null)
    client.setQueryData(['vacancies'], [makeVacancy()])
    expect(screen.getByRole('heading', { name: 'Нова вакансія' })).toBeInTheDocument()
    expect(field('title')).toBeVisible()
    const button = screen.getByTestId('vacancy-sheet-submit')
    expect(button).toHaveTextContent(/^Створити чернетку/)
    expect(button).toHaveAttribute('data-track', 'vacancy-create')
    fillNew()
    expect(spies.tracking).toHaveBeenLastCalledWith('vacancy', { open: true, isDirty: true })
    submit()
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post).toHaveBeenCalledWith(
      '/vacancies',
      expect.objectContaining({
        title: 'Senior Go Engineer',
        slug: 'senior-go-engineer',
        seniority: 'SENIOR',
        location: 'Remote',
        salaryMin: 3000,
        salaryMax: 5000,
        salaryCurrency: 'USDT',
        salaryPeriod: 'MONTH',
      }),
    )
    // The answer shows in the list at once, and the screen says so.
    expect(client.getQueryData<Vacancy[]>(['vacancies'])?.map((v) => v.id)).toEqual([
      VAC_NEW,
      VAC_1,
    ])
    expect(said()).toEqual(['Чернетку створено'])
    expect(spies.markSubmitted).toHaveBeenCalledTimes(1)
  })

  it('a title is one line of text: Enter adds none, and a pasted break is a space', () => {
    open(null)
    const title = field('title')
    expect(fireEvent.keyDown(title, { key: 'Enter' })).toBe(false)
    expect(fireEvent.keyDown(title, { key: 'a' })).toBe(true)
    type('title', 'Senior  \n\n Go Engineer')
    expect(title).toHaveValue('Senior Go Engineer')
    type('title', 'Go\nEngineer')
    expect(title).toHaveValue('Go Engineer')
  })

  it('the title leaves the keys that send the form to the form', async () => {
    open(null)
    // `true`: nobody took the key; ⌘ is not the key of this system
    expect(fireEvent.keyDown(field('title'), { key: 'Enter', metaKey: true })).toBe(true)
    fireEvent.keyDown(field('title'), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(field('title')).toHaveAttribute('aria-invalid', 'true'))
  })

  it('nothing goes out without a title or a salary, and the fields say why', async () => {
    open(null)
    submit()
    await waitFor(() => expect(field('title')).toHaveFocus())
    expect(field('title')).toHaveAccessibleDescription('Мінімум 3 символи')
    expect(field('salary-min')).toHaveAccessibleDescription('Вкажіть суму')
    expect(field('salary-max')).toHaveAccessibleDescription('Вкажіть суму')
    // one id: another press replaces the message
    expect(toast.error).toHaveBeenCalledWith('Перевірте поля форми. Є помилки.', {
      id: 'vacancy-form-invalid',
    })
    expect(api.post).not.toHaveBeenCalled()
    type('salary-min', '3000')
    expect(field('salary-min')).not.toHaveAttribute('aria-invalid', 'true')
    expect(field('salary-max')).toHaveAttribute('aria-invalid', 'true')
  })

  it('a bound over the limit is explained at its field, which takes the focus', async () => {
    open(null)
    fillNew()
    type('salary-max', '10000001')
    submit()
    await waitFor(() => expect(field('salary-max')).toHaveFocus())
    expect(field('salary-max')).toHaveAccessibleDescription(
      /^Сума не може перевищувати 10\s000\s000$/,
    )
    expect(api.post).not.toHaveBeenCalled()
  })

  it.each(ENTERED_AMOUNTS)('the salary minimum %s, %s: sends %s', async (text, how, sent) => {
    open(null)
    fillNew()
    await enterAmount(field('salary-min'), text, how)
    await enterAmount(field('salary-max'), '5000,75', how)
    submit()
    await expectAmountSent(api.post, 'salaryMin', sent)
  })

  it('offline: refused at the press, the text stays', async () => {
    open(null)
    fillNew()
    setOnline(false)
    submit()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Немає з’єднання. Нічого не надіслано.'),
    )
    expect(api.post).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(field('title')).toHaveValue('  Senior Go Engineer  ')
  })

  it('the body is checked before the write begins, so a bad one is never «no answer»', async () => {
    const checks = [createVacancySchema, updateVacancySchema].map((s) => vi.spyOn(s, 'parse'))
    setOnline(false)
    const { rerender } = open(null)
    fillNew()
    submit()
    await waitFor(() => expect(checks[0]).toHaveBeenCalledTimes(1))
    server.vacancies = [makeVacancy()]
    rerender(<Harness key="edit" vacancy={makeVacancy()} />)
    type('title', 'Mine')
    submit()
    await waitFor(() => expect(checks[1]).toHaveBeenCalledTimes(1))
    expect(api.post).not.toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
    for (const check of checks) check.mockRestore()
  })

  it('an answer outside the contract is no answer: the form stays and says so', async () => {
    open(null)
    fillNew()
    api.post.mockResolvedValueOnce({ data: { id: VAC_NEW } })
    submit()
    expect(await screen.findByTestId('write-unanswered')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(said()).toEqual([])
  })

  it('a refusal keeps the form open for another try', async () => {
    api.post.mockRejectedValueOnce(refusal(409))
    open(null)
    fillNew()
    submit()
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(onClose).not.toHaveBeenCalled()
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('a refusal without a text of its own is said in the words of the screen', async () => {
    api.post.mockRejectedValueOnce(silentRefusal())
    open(null)
    fillNew()
    submit()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося створити вакансію. Спробуйте ще раз.'),
    )
  })

  it('without an answer nothing is sent again; a check that finds the draft closes the form', async () => {
    api.post.mockImplementationOnce(async (_url, dto) => {
      server.vacancies = [
        makeVacancy({
          title: String(dto.title),
          slug: String(dto.slug),
          descriptionMd: String(dto.descriptionMd),
          id: VAC_NEW,
        }),
        makeVacancy(),
      ]
      throw noAnswer()
    })
    open(null)
    fillNew()
    submit()
    const notice = await screen.findByTestId('write-unanswered')
    // «Зберегти» is far below it
    expect(notice).toHaveFocus()
    submit()
    expect(api.post).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(notice).not.toBeInTheDocument()
    expect(spies.markSubmitted).toHaveBeenCalledTimes(1)
  })

  it('a vacancy that was there before the press does not count as the new one', async () => {
    const twin = makeVacancy({
      title: 'Senior Go Engineer',
      slug: 'senior-go-engineer',
      descriptionMd: 'A long enough description for validation.',
    })
    resetServer([twin])
    api.post.mockRejectedValueOnce(noAnswer())
    const { client } = open(null)
    client.setQueryData(['vacancies'], [twin])
    fillNew()
    submit()
    await screen.findByTestId('write-unanswered')
    fireEvent.click(screen.getByRole('button', { name: 'Перевірити' }))
    expect(await screen.findByText(/^Змін поки немає/)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('translations', () => {
  const more = () => fireEvent.click(screen.getByTestId('vacancy-form-more'))
  const tab = (locale: string) =>
    userEvent.click(screen.getByTestId(`vacancy-translation-tab-${locale}`))
  const text = (locale: string, part: string) =>
    screen.getByTestId(`vacancy-translation-${locale}-${part}`)

  it('the second step hides the first and comes back to it with everything typed', () => {
    open(null)
    type('title', 'Senior Go Engineer')
    expect(screen.getByTestId('vacancy-form-step-more')).not.toBeVisible()
    more()
    expect(screen.getByTestId('vacancy-form-step-main')).not.toBeVisible()
    expect(screen.getByTestId('vacancy-form-step-more')).toBeVisible()
    fireEvent.click(screen.getByTestId('vacancy-form-back'))
    expect(field('title')).toBeVisible()
    expect(field('title')).toHaveValue('Senior Go Engineer')
  })

  it('an error behind a closed tab: the step and the tab open, the field takes the focus', async () => {
    open(null)
    fillNew()
    more()
    await tab('ru')
    fireEvent.change(text('ru', 'title'), { target: { value: 'ab' } })
    fireEvent.change(text('ru', 'description'), { target: { value: 'Long enough a text.' } })
    await tab('uk')
    fireEvent.click(screen.getByTestId('vacancy-form-back'))
    submit()
    await waitFor(() => expect(text('ru', 'title')).toHaveFocus())
    expect(screen.getByTestId('vacancy-form-step-more')).toBeVisible()
    expect(text('ru', 'title')).toHaveAccessibleDescription('Мінімум 3 символи')
    expect(screen.getByTestId('vacancy-translation-tab-ru')).toHaveAccessibleName(
      'Російська: помилка',
    )
    expect(api.post).not.toHaveBeenCalled()
  })

  it('half a translation is not dropped in silence', async () => {
    open(null)
    fillNew()
    more()
    fireEvent.change(text('uk', 'title'), { target: { value: 'Інженер' } })
    submit()
    await waitFor(() => expect(text('uk', 'description')).toHaveFocus())
    expect(text('uk', 'description')).toHaveAccessibleDescription(
      'Заповніть назву й опис або очистьте обидва',
    )
    expect(api.post).not.toHaveBeenCalled()
  })

  it('an error of the first step wins over one of the second', async () => {
    open(null)
    more()
    fireEvent.change(text('uk', 'title'), { target: { value: 'Інженер' } })
    submit()
    await waitFor(() => expect(field('title')).toHaveFocus())
    expect(screen.getByTestId('vacancy-form-step-main')).toBeVisible()
  })

  it('a salary that is only missed at the press brings back the first step too', async () => {
    open(null)
    fillNew()
    type('salary-min', '')
    more()
    submit()
    await waitFor(() => expect(field('salary-min')).toHaveFocus())
    expect(screen.getByTestId('vacancy-form-step-main')).toBeVisible()
  })

  it('one wrong field of the first step is enough to come back to it, and the language stays', async () => {
    open(null)
    fillNew()
    type('title', 'ab')
    more()
    await tab('ru')
    submit()
    await waitFor(() => expect(field('title')).toHaveFocus())
    expect(screen.getByTestId('vacancy-form-step-main')).toBeVisible()
    more()
    expect(screen.getByTestId('vacancy-translation-tab-ru')).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('a skill that is too long is explained at the list, until the list is changed', async () => {
    open(null)
    fillNew()
    type('skills', `Go, ${'x'.repeat(61)}`)
    submit()
    await waitFor(() => expect(field('skills')).toHaveFocus())
    expect(screen.getByTestId('vacancy-form-step-more')).toBeVisible()
    expect(field('skills')).toHaveAttribute('aria-invalid', 'true')
    type('skills', 'Go')
    expect(field('skills')).not.toHaveAttribute('aria-invalid', 'true')
  })
})

describe('edit', () => {
  const stored = () => makeVacancy({ seniority: 'LEAD', location: 'Львів' })

  it('sends only what was changed, never the level or the place', async () => {
    resetServer([stored()])
    open(stored())
    expect(screen.getByRole('heading', { name: 'Редагування' })).toBeInTheDocument()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    type('title', 'Updated Title')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.patch.mock.calls).toEqual([[`/vacancies/${VAC_1}`, { title: 'Updated Title' }]])
    expect(said()).toEqual(['Вакансію оновлено'])
  })

  it('a refusal without a text of its own is said in the words of the screen', async () => {
    resetServer([stored()])
    api.patch.mockRejectedValueOnce(silentRefusal())
    open(stored())
    type('title', 'Mine')
    submit()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Не вдалося оновити вакансію. Спробуйте ще раз.'),
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    ['carries the edit: the form closes', [{ title: 'Mine' }], 1],
    ['has the old text: the form stays', [{}], 0],
    ['has no such vacancy any more: the form stays', [], 0],
  ])('without an answer, and the server %s', async (_name, left, closes) => {
    const other = makeVacancy({ id: VAC_0, title: 'Mine' })
    resetServer([other, stored()])
    api.patch.mockImplementationOnce(async () => {
      server.vacancies = [
        { ...other, title: closes ? 'Other' : 'Mine' },
        ...left.map((change) => ({ ...stored(), ...change })),
      ]
      throw noAnswer()
    })
    open(stored())
    type('title', 'Mine')
    submit()
    fireEvent.click(await screen.findByRole('button', { name: 'Перевірити' }))
    await waitFor(() =>
      expect([onClose.mock.calls.length, screen.queryAllByText(/^Змін поки немає/).length]).toEqual(
        [closes, 1 - closes],
      ),
    )
    await act(async () => {})
    expect(onClose).toHaveBeenCalledTimes(closes)
  })

  it('nothing changed: closes without a request', async () => {
    resetServer([stored()])
    open(stored())
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.get).not.toHaveBeenCalled()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('an old vacancy without a salary can still be edited; one bound alone cannot be saved', async () => {
    const old = makeVacancy({
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
    })
    resetServer([old])
    open(old)
    type('salary-min', '3000')
    submit()
    await waitFor(() => expect(field('salary-max')).toHaveAccessibleDescription('Вкажіть суму'))
    expect(api.patch).not.toHaveBeenCalled()
    type('salary-min', '')
    type('title', 'Updated Title')
    submit()
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith(`/vacancies/${VAC_1}`, { title: 'Updated Title' }),
    )
  })

  it('a stored bound cannot be emptied', async () => {
    resetServer([stored()])
    open(stored())
    type('salary-min', '')
    submit()
    await waitFor(() => expect(field('salary-min')).toHaveAccessibleDescription('Вкажіть суму'))
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('the same field changed by somebody else: asks, and «mine» overwrites only that field', async () => {
    resetServer([stored()])
    open(stored())
    type('title', 'Mine')
    server.vacancies = [{ ...stored(), title: 'Theirs', workHours: '20 h' }]
    submit()
    const conflict = await screen.findByTestId('vacancy-conflict')
    expect(conflict).toHaveTextContent('Назва')
    // It stands above the fields, out of sight of the button that was pressed.
    expect(conflict).toHaveFocus()
    expect(conflict).toHaveAttribute('tabindex', '-1')
    expect(api.patch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('vacancy-conflict-mine'))
    expect(screen.getByTestId('vacancy-sheet-submit')).toHaveFocus()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.patch.mock.calls).toEqual([[`/vacancies/${VAC_1}`, { title: 'Mine' }]])
  })

  it('names every part that differs, the languages too', async () => {
    const mine = makeVacancy({
      skills: ['Go'],
      experienceMonths: 12,
      qualifications: 'Mine',
      responsibilities: 'Mine',
      jobBenefits: 'Mine',
      workHours: 'Mine',
    })
    resetServer([mine])
    open(mine)
    type('title', 'Changed title')
    type('slug', 'changed')
    type('description', 'A changed text of the description.')
    type('salary-min', '3100')
    type('skills', 'Rust')
    type('experience-months', '24')
    for (const [name, option] of [
      ['domain', 'FinTech'],
      ['employment-type', 'Часткова зайнятість'],
    ] as const) {
      await userEvent.click(field(name))
      await userEvent.click(await screen.findByRole('option', { name: option }))
    }
    for (const name of ['qualifications', 'responsibilities', 'job-benefits', 'work-hours'])
      type(name, 'Changed')
    fireEvent.click(screen.getByTestId('vacancy-form-more'))
    for (const part of ['title', 'description'])
      fireEvent.change(screen.getByTestId(`vacancy-translation-uk-${part}`), {
        target: { value: 'Змінений довгий текст.' },
      })
    server.vacancies = [
      {
        ...mine,
        title: 'Theirs',
        slug: 'theirs',
        descriptionMd: 'Their own text of the description.',
        salaryMin: '3200.00',
        skills: ['Java'],
        experienceMonths: 6,
        domain: 'EDTECH',
        employmentType: 'CONTRACT',
        qualifications: 'Theirs',
        responsibilities: 'Theirs',
        jobBenefits: 'Theirs',
        workHours: 'Theirs',
        translations: { uk: { title: 'Їхня назва', description: 'Їхній довгий текст.' } },
      },
    ]
    submit()
    expect(await screen.findByTestId('vacancy-conflict')).toHaveTextContent(
      'Поки ви редагували, вакансію змінили. Відрізняється: ' +
        'Назва, Адреса на сайті, Опис, Напрям, Зайнятість, Навички, Необхідний досвід, Кваліфікація, Обов’язки, ' +
        'Бенефіти, Робочі години, Зарплата, Переклад: Українська',
    )
  })

  it('while «mine» is on its way a press of the button sends nothing more', async () => {
    resetServer([stored()])
    open(stored())
    type('title', 'Mine')
    server.vacancies = [{ ...stored(), title: 'Theirs' }]
    submit()
    fireEvent.click(await screen.findByTestId('vacancy-conflict-mine'))
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    // One read before the question, one after the answer to it.
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.patch).toHaveBeenCalledTimes(1)
  })

  it('«theirs» fills the form with the newer text and keeps the rest of mine', async () => {
    resetServer([stored()])
    open(stored())
    type('title', 'Mine')
    type('work-hours', '30 h')
    server.vacancies = [{ ...stored(), title: 'Theirs' }]
    submit()
    fireEvent.click(await screen.findByTestId('vacancy-conflict-theirs'))
    expect(field('title')).toHaveValue('Theirs')
    expect(field('work-hours')).toHaveValue('30 h')
    expect(screen.queryByTestId('vacancy-conflict')).toBeNull()
    expect(screen.getByTestId('vacancy-sheet-submit')).toHaveFocus()
    await act(async () => {})
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.patch).not.toHaveBeenCalled()
    submit()
    await waitFor(() =>
      expect(api.patch.mock.calls).toEqual([[`/vacancies/${VAC_1}`, { workHours: '30 h' }]]),
    )
  })

  it('another field changed by somebody else is no conflict and is left alone', async () => {
    resetServer([stored()])
    open(stored())
    type('title', 'Mine')
    server.vacancies = [{ ...stored(), workHours: '20 h' }]
    submit()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.patch.mock.calls).toEqual([[`/vacancies/${VAC_1}`, { title: 'Mine' }]])
  })

  it('deleted meanwhile, or not to be checked: nothing is sent and the text stays', async () => {
    resetServer([makeVacancy({ id: VAC_0 })])
    open(stored())
    type('title', 'Mine')
    submit()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Вакансію вже видалено. Нічого не надіслано.'),
    )
    api.get.mockRejectedValueOnce(noAnswer())
    submit()
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Не вдалося перевірити вакансію. Нічого не надіслано.',
      ),
    )
    expect(api.patch).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(field('title')).toHaveValue('Mine')
  })

  it('while the newest text is read the button says so and a second press does nothing', async () => {
    resetServer([stored()])
    const read = held(async () => ({ data: [stored()] }))
    api.get.mockImplementationOnce(read.answer)
    open(stored())
    type('title', 'Mine')
    submit()
    await waitFor(() =>
      expect(screen.getByTestId('vacancy-sheet-submit')).toHaveAttribute('aria-disabled', 'true'),
    )
    expect(screen.getByTestId('vacancy-sheet-submit')).toHaveTextContent('Зберегти')
    expect(screen.getByTestId('vacancy-sheet-submit')).toHaveAttribute('aria-busy', 'true')
    submit()
    // The keys send the form past the button.
    fireEvent.keyDown(field('title'), { key: 'Enter', ctrlKey: true, metaKey: true })
    await act(async () => {})
    expect(api.get).toHaveBeenCalledTimes(1)
    await act(async () => read.release())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(api.patch).toHaveBeenCalledTimes(1)
  })
})
