import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import type { Vacancy } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import {
  emptyVacancyFormValues,
  formatVacancySalary,
  valuesFromVacancy,
  type VacancyFormValues,
} from '../constants'
import {
  editLanded,
  localeOfError,
  planVacancyEdit,
  rebaseValues,
  takeCurrent,
  vacancySubmitErrors,
} from '../vacancy-edit'
import { makeVacancy } from './fake-api'

const text = (title: string) => ({ title, description: `${title}, described.` })
const base = makeVacancy({
  skills: ['Go', 'SQL'],
  experienceMonths: 36,
  translations: { uk: text('Інженер'), es: text('Ingeniero') },
})
const typed = (over: Partial<VacancyFormValues> = {}, from: Vacancy = base) => ({
  ...valuesFromVacancy(from),
  ...over,
})
const translated = (over: Partial<VacancyFormValues['translations']>, from = base) =>
  typed({ translations: { ...valuesFromVacancy(from).translations, ...over } }, from)

beforeEach(() => loadCatalog('uk'))

describe('planVacancyEdit', () => {
  it('an untouched form sends nothing, whatever changed on the server', () => {
    const current = { ...base, title: 'Theirs', translations: null, salaryMin: '1.00' }
    expect(planVacancyEdit(typed(), base, current)).toEqual({ dto: {}, conflicts: [] })
  })

  it.each([
    [{ title: ' New ' }, { title: 'New' }],
    [{ slug: 'new-slug' }, { slug: 'new-slug' }],
    [{ descriptionMd: 'New text here' }, { descriptionMd: 'New text here' }],
    [{ domain: 'FINTECH' }, { domain: 'FINTECH' }],
    [{ employmentType: 'CONTRACT' }, { employmentType: 'CONTRACT' }],
    [{ skills: 'Go' }, { skills: ['Go'] }],
    [{ experienceMonths: '' }, { experienceMonths: null }],
    [{ qualifications: 'q' }, { qualifications: 'q' }],
    [{ responsibilities: 'r' }, { responsibilities: 'r' }],
    [{ jobBenefits: 'b' }, { jobBenefits: 'b' }],
    [{ workHours: 'w' }, { workHours: 'w' }],
  ] as [Partial<VacancyFormValues>, object][])('%j sends only itself', (over, dto) => {
    expect(planVacancyEdit(typed(over), base, base)).toEqual({ dto, conflicts: [] })
  })

  it.each([
    { salaryMin: '3500' },
    { salaryMax: '5500' },
    { salaryCurrency: 'EUR' },
    { salaryPeriod: 'HOUR' },
  ] as Partial<VacancyFormValues>[])('%j sends the whole range', (over) => {
    expect(planVacancyEdit(typed(over), base, base).dto).toEqual({
      salaryMin: Number(over.salaryMin ?? 3000),
      salaryMax: Number(over.salaryMax ?? 5000),
      salaryCurrency: over.salaryCurrency ?? 'USDT',
      salaryPeriod: over.salaryPeriod ?? 'MONTH',
    })
  })

  it('the same amount written another way is no change', () => {
    expect(planVacancyEdit(typed({ salaryMin: '3000,0' }), base, base).dto).toEqual({})
  })

  it('one translation goes out with the newest text of the others', () => {
    const current = { ...base, translations: { uk: text('Інженер'), es: text('Nuevo') } }
    expect(planVacancyEdit(translated({ uk: text('Розробник') }), base, current)).toEqual({
      dto: { translations: { uk: text('Розробник'), es: text('Nuevo') } },
      conflicts: [],
    })
  })

  it('a removed translation leaves the others; the last one removed leaves none', () => {
    const empty = { title: '', description: '' }
    expect(planVacancyEdit(translated({ uk: empty }), base, base).dto).toEqual({
      translations: { es: text('Ingeniero') },
    })
    expect(planVacancyEdit(translated({ uk: empty, es: empty }), base, base).dto).toEqual({
      translations: null,
    })
  })

  it('a conflict needs three different versions', () => {
    const mine = typed({ title: 'Mine' })
    const conflicts = (title: string) => planVacancyEdit(mine, base, { ...base, title }).conflicts
    expect(conflicts('Theirs')).toEqual(['title'])
    expect(conflicts('Mine')).toEqual([])
    expect(conflicts(base.title)).toEqual([])
  })

  it('names the range and the language that clash', () => {
    const mine = { ...translated({ es: text('Mío') }), salaryMin: '1' }
    const current = { ...base, salaryPeriod: 'HOUR', translations: { es: text('Suyo') } } as Vacancy
    expect(planVacancyEdit(mine, base, current).conflicts).toEqual(['salary', 'translations.es'])
  })
})

describe('takeCurrent and rebaseValues', () => {
  const current: Vacancy = {
    ...base,
    title: 'Theirs',
    workHours: '20 h',
    salaryMin: '1.00',
    translations: { uk: text('Їхній'), es: text('Ingeniero') },
  }

  it('takes the named units and nothing else', () => {
    const mine = typed({ title: 'Mine', salaryMin: '9' })
    expect(takeCurrent(mine, ['title'], current)).toEqual({ ...mine, title: 'Theirs' })
    expect(takeCurrent(mine, ['salary'], current)).toEqual({ ...mine, salaryMin: '1.00' })
    expect(takeCurrent(mine, ['translations.uk'], current)).toEqual({
      ...mine,
      translations: { ...mine.translations, uk: text('Їхній') },
    })
    expect(mine.translations.uk).toEqual(text('Інженер'))
  })

  it('«mine» keeps what I changed and takes the rest', () => {
    const mine = typed({ title: 'Mine', skills: 'Rust' })
    expect(rebaseValues(mine, base, current, true)).toEqual({
      ...valuesFromVacancy(current),
      title: 'Mine',
      skills: 'Rust',
    })
  })

  it('«theirs» gives up only what clashes', () => {
    const mine = typed({ title: 'Mine', skills: 'Rust' })
    expect(rebaseValues(mine, base, current, false)).toEqual({
      ...valuesFromVacancy(current),
      skills: 'Rust',
    })
  })
})

describe('editLanded', () => {
  it('every sent field must be there', () => {
    const dto = { title: 'New', workHours: '20 h' }
    expect(editLanded(dto, { ...base, ...dto })).toBe(true)
    expect(editLanded(dto, { ...base, title: 'New' })).toBe(false)
  })

  it('amounts are compared as numbers', () => {
    expect(editLanded({ salaryMin: 3000.5 }, { ...base, salaryMin: '3000.50' })).toBe(true)
  })

  it('translations are compared by language, not by their order', () => {
    const dto = { translations: { es: text('Ingeniero'), uk: text('Інженер') } }
    expect(editLanded(dto, base)).toBe(true)
    expect(editLanded(dto, { ...base, translations: { uk: text('Інженер') } })).toBe(false)
    expect(editLanded({ translations: null }, base)).toBe(false)
    expect(editLanded({ translations: null }, { ...base, translations: null })).toBe(true)
  })
})

describe('vacancySubmitErrors', () => {
  const full = typed()
  const OLD = makeVacancy({ salaryMin: null, salaryMax: null })

  it('a full form has none', () => {
    expect(vacancySubmitErrors(full, null)).toBeNull()
    expect(vacancySubmitErrors(full, base)).toBeNull()
  })

  it('an empty new form names every field it needs', () => {
    expect(vacancySubmitErrors(emptyVacancyFormValues(), null)).toEqual({
      title: 'Мінімум 3 символи',
      slug: expect.any(String),
      descriptionMd: 'Мінімум 10 символів',
      salaryMin: 'Вкажіть суму',
      salaryMax: 'Вкажіть суму',
    })
  })

  it('an old vacancy may stay without a range, but not with half of one', () => {
    const none = typed({ salaryMin: '', salaryMax: ' ' }, OLD)
    expect(vacancySubmitErrors(none, OLD)).toBeNull()
    expect(vacancySubmitErrors({ ...none, salaryMin: '5' }, OLD)).toEqual({
      salaryMax: 'Вкажіть суму',
    })
    expect(vacancySubmitErrors({ ...none, salaryMax: '5' }, OLD)).toEqual({
      salaryMin: 'Вкажіть суму',
    })
  })

  it.each(['salaryMin', 'salaryMax'] as const)('a stored %s cannot be emptied', (key) => {
    const other = key === 'salaryMin' ? 'salaryMax' : 'salaryMin'
    const stored = makeVacancy({ [other]: null })
    const errors = vacancySubmitErrors(typed({ salaryMin: '', salaryMax: '' }, stored), stored)
    expect(errors).toHaveProperty(key, 'Вкажіть суму')
  })

  it('half a translation is an error of its empty half', () => {
    const half = translated({
      ru: { title: 'Инженер', description: ' ' },
      pt: { title: '  ', description: 'Um texto.' },
    })
    const message = 'Заповніть назву й опис або очистьте обидва'
    const errors = vacancySubmitErrors(half, base)!
    expect(errors).toEqual({
      'translations.ru.description': message,
      'translations.pt.title': message,
    })
    expect(localeOfError(errors)).toBe('ru')
    expect(localeOfError({ title: 'x' })).toBeUndefined()
  })
})

describe('formatVacancySalary', () => {
  const show = (over: Partial<Vacancy>) =>
    formatVacancySalary(makeVacancy(over), 'uk', i18n).replace(/\s/g, ' ')

  it.each([
    [{}, /^3 000 ?– ?5 000 USDT$/],
    [{ salaryPeriod: 'HOUR' }, /^3 000 ?– ?5 000 USDT за годину$/],
    [{ salaryPeriod: 'DAY' }, /USDT за день$/],
    [{ salaryPeriod: 'WEEK' }, /USDT за тиждень$/],
    [{ salaryPeriod: 'YEAR' }, /USDT за рік$/],
    [{ salaryMax: '3000.00' }, /^3 000 USDT$/],
    [{ salaryMin: '20.55', salaryMax: '30.00' }, /^20,55 ?– ?30 USDT$/],
    [{ salaryMin: null }, /^Не вказано$/],
    [{ salaryMax: null }, /^Не вказано$/],
    [{ salaryCurrency: null }, /^Не вказано$/],
    [{ salaryPeriod: null }, /^Не вказано$/],
  ] as [Partial<Vacancy>, RegExp][])('%j', (over, expected) => {
    expect(show(over)).toMatch(expected)
  })
})
