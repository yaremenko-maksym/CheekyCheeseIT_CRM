import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { UpdateVacancy, Vacancy, VacancyTranslationLocale } from '@crm/shared'
import { createVacancySchema, updateVacancySchema, VACANCY_TRANSLATION_LOCALES } from '@crm/shared'
import {
  buildVacancyDto,
  computeVacancySubmitErrors,
  valuesFromVacancy,
  type VacancyFormValues,
} from './constants'

type Payload = ReturnType<typeof buildVacancyDto>

/** One amount without its currency means nothing, so the range is changed and compared as a whole. */
const SALARY_KEYS = ['salaryMin', 'salaryMax', 'salaryCurrency', 'salaryPeriod'] as const
const SINGLE_KEYS = [
  'title',
  'slug',
  'descriptionMd',
  'domain',
  'employmentType',
  'skills',
  'experienceMonths',
  'qualifications',
  'responsibilities',
  'jobBenefits',
  'workHours',
] as const

/** What two people can change over each other: a field, the salary range, one translation. */
export type VacancyUnit =
  (typeof SINGLE_KEYS)[number] | 'salary' | `translations.${VacancyTranslationLocale}`

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const storedPayload = (vacancy: Vacancy): Payload => buildVacancyDto(valuesFromVacancy(vacancy))

function unitValue(payload: Payload, unit: VacancyUnit): unknown {
  if (unit === 'salary') return SALARY_KEYS.map((key) => payload[key])
  const locale = VACANCY_TRANSLATION_LOCALES.find((one) => unit === `translations.${one}`)
  return locale ? payload.translations?.[locale] : payload[unit as keyof Payload]
}

const UNITS: readonly VacancyUnit[] = [
  ...SINGLE_KEYS,
  'salary',
  ...VACANCY_TRANSLATION_LOCALES.map((locale) => `translations.${locale}` as const),
]

export interface VacancyEdit {
  /** Only what the user changed; translations come whole, with the newest text of the others. */
  dto: UpdateVacancy
  /** Changed here and, to something else, on the server since the form was filled. */
  conflicts: VacancyUnit[]
}

/**
 * An edit sends what the user changed against `base`, the vacancy the form was filled from, and
 * leaves the rest to the server. `current` is the vacancy as the server has it now.
 */
export function planVacancyEdit(
  values: VacancyFormValues,
  base: Vacancy,
  current: Vacancy,
): VacancyEdit {
  const mine = buildVacancyDto(values)
  const was = storedPayload(base)
  const now = storedPayload(current)
  const changed = UNITS.filter((unit) => !same(unitValue(mine, unit), unitValue(was, unit)))
  const conflicts = changed.filter(
    (unit) =>
      !same(unitValue(was, unit), unitValue(now, unit)) &&
      !same(unitValue(mine, unit), unitValue(now, unit)),
  )

  const dto: Record<string, unknown> = {}
  for (const key of SINGLE_KEYS) if (changed.includes(key)) dto[key] = mine[key]
  if (changed.includes('salary')) for (const key of SALARY_KEYS) dto[key] = mine[key]
  const locales = VACANCY_TRANSLATION_LOCALES.filter((locale) =>
    changed.includes(`translations.${locale}`),
  )
  if (locales.length > 0) {
    const next = { ...now.translations }
    for (const locale of locales) {
      const text = mine.translations?.[locale]
      if (text) next[locale] = text
      else delete next[locale]
    }
    dto.translations = Object.keys(next).length > 0 ? next : null
  }
  return { dto: dto as UpdateVacancy, conflicts }
}

/** Whether the vacancy carries everything an edit asked for. */
export function editLanded(dto: UpdateVacancy, vacancy: Vacancy): boolean {
  const now = storedPayload(vacancy) as Record<string, unknown>
  return Object.entries(dto).every(([key, wanted]) =>
    key === 'translations'
      ? VACANCY_TRANSLATION_LOCALES.every((locale) =>
          same(
            (wanted as Vacancy['translations'])?.[locale],
            (now.translations as Vacancy['translations'])?.[locale],
          ),
        )
      : same(wanted, now[key]),
  )
}

/** The values the form gets when the newer text of `units` is taken over what was typed. */
export function takeCurrent(
  values: VacancyFormValues,
  units: readonly VacancyUnit[],
  current: Vacancy,
): VacancyFormValues {
  const fresh = valuesFromVacancy(current)
  const next: VacancyFormValues = { ...values, translations: { ...values.translations } }
  for (const unit of units) {
    if (unit === 'salary') {
      for (const key of SALARY_KEYS) Object.assign(next, { [key]: fresh[key] })
      continue
    }
    const locale = VACANCY_TRANSLATION_LOCALES.find((one) => unit === `translations.${one}`)
    if (locale) next.translations[locale] = fresh.translations[locale]
    else Object.assign(next, { [unit]: fresh[unit as keyof VacancyFormValues] })
  }
  return next
}

/**
 * The form moved onto `current`: what the user did not touch becomes the newest text, and what two
 * people changed stays theirs (`keepMine`) or becomes the newer one. `current` is the base from here.
 */
export function rebaseValues(
  values: VacancyFormValues,
  base: Vacancy,
  current: Vacancy,
  keepMine: boolean,
): VacancyFormValues {
  const mine = buildVacancyDto(values)
  const was = storedPayload(base)
  const { conflicts } = planVacancyEdit(values, base, current)
  const untouched = UNITS.filter((unit) => same(unitValue(mine, unit), unitValue(was, unit)))
  return takeCurrent(values, keepMine ? untouched : [...untouched, ...conflicts], current)
}

const REQUIRED_AMOUNT = msg`Вкажіть суму`
const HALF_TRANSLATION = msg`Заповніть назву й опис або очистьте обидва`

/**
 * What stops a submit, by field. On top of the schema: a range is typed whole and a stored one is
 * never emptied, because the server would keep the old amount without a word; a translation with only
 * one of its two texts would not be sent at all.
 */
export function vacancySubmitErrors(
  values: VacancyFormValues,
  base: Vacancy | null,
): Record<string, string> | null {
  const schema = base ? updateVacancySchema : createVacancySchema
  const errors = { ...computeVacancySubmitErrors(values, schema)?.fields }
  const amounts = ['salaryMin', 'salaryMax'] as const
  if (!base || amounts.some((key) => values[key].trim() || base[key] != null)) {
    for (const key of amounts) if (!values[key].trim()) errors[key] = i18n._(REQUIRED_AMOUNT)
  }
  for (const locale of VACANCY_TRANSLATION_LOCALES) {
    const { title, description } = values.translations[locale]
    if (Boolean(title.trim()) === Boolean(description.trim())) continue
    errors[`translations.${locale}.${title.trim() ? 'description' : 'title'}`] =
      i18n._(HALF_TRANSLATION)
  }
  return Object.keys(errors).length > 0 ? errors : null
}

/** The language tab an error of the submit stands in, the first one in the order of the tabs. */
export const localeOfError = (
  errors: Record<string, string>,
): VacancyTranslationLocale | undefined =>
  VACANCY_TRANSLATION_LOCALES.find((locale) =>
    Object.keys(errors).some((path) => path.startsWith(`translations.${locale}.`)),
  )
