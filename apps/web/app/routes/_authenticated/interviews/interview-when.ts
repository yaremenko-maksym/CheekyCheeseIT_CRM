import { formatDate, type InterviewDto, type Locale } from '@crm/shared'

const INTL_TAG: Record<Locale, string> = { uk: 'uk-UA', en: 'en-GB' }

/**
 * The one date a card or a row shows: the scheduled call with its time («18.11, 14:00»), or the day
 * the card was created («14.11.2026») when no call is scheduled. Both in the reader's local time.
 */
export function formatInterviewWhen(
  interview: Pick<InterviewDto, 'scheduledAt' | 'createdAt'>,
  locale: Locale,
): string {
  if (!interview.scheduledAt) return formatDate(interview.createdAt, locale, 'shortYYYY')
  return new Intl.DateTimeFormat(INTL_TAG[locale], {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(interview.scheduledAt))
}
