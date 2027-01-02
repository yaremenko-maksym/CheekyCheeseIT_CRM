import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { Locale } from '@crm/shared'

import type { ChartPeriod } from './chart-months'

// The API returns only the months that have data, so «12 months» may span more than a year.
const LAST: MessageDescriptor = msg`за {count, plural, =1 {останній місяць} one {останній # місяць} few {останні # місяці} many {останні # місяців} other {останні # місяця}} з даними`
const ALL: MessageDescriptor = msg`за {count, plural, one {# місяць} few {# місяці} many {# місяців} other {# місяця}} з даними`
const COUNT: MessageDescriptor = msg`{count, plural, one {# місяць} few {# місяці} many {# місяців} other {# місяця}} з даними`

/** «за останні 12 місяців з даними»: which months the figures of the period cover. */
export const periodLabel = (i18n: I18n, period: ChartPeriod, count: number): string =>
  i18n._((period === 'all' ? ALL : LAST).id, { count })

/** «12 місяців з даними», beside a heading that already names the period. */
export const monthCountLabel = (i18n: I18n, count: number): string => i18n._(COUNT.id, { count })

/**
 * A `YYYY-MM` month inside a sentence: «травня 2026», "May 2026". uk needs the genitive («проти
 * травня 2026»); Intl gives it only next to a day, so the day is formatted and dropped.
 */
export const monthInSentence = (month: string, locale: Locale): string =>
  new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
    .formatToParts(new Date(`${month}-01T00:00:00Z`))
    .filter((p) => p.type === 'month' || p.type === 'year')
    .map((p) => p.value)
    .join(' ')
