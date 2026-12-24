import { Trash2 } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Vacancy } from '@crm/shared'
import { formatDate, VACANCY_TRANSLATION_LOCALES } from '@crm/shared'
import { PostingMarkdown } from '@/components/job-sourcing/PostingMarkdown'
import { PendingButton } from '@/components/recruiting/PendingButton'
import { Clamped, FactRows, Section } from '@/components/recruiting/ReadView'
import { useLocale } from '@/lib/i18n'
import {
  DOMAIN_LABELS,
  EMPLOYMENT_TYPE_LABEL_MESSAGES,
  formatVacancySalary,
  getVacancyDeleteGate,
  SENIORITY_LABELS,
  VACANCY_LANGUAGE_MESSAGES,
} from '../constants'

/** «Деталі» (spec §4): what the vacancy says, to read; the form is where it changes. */
export function VacancyReadView({
  vacancy,
  blocked,
  onDelete,
}: {
  vacancy: Vacancy
  /** Its last write is not over, on its way or without an answer. */
  blocked: boolean
  onDelete: () => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const { canDelete, tooltip } = getVacancyDeleteGate(vacancy)

  const ready = (
    <span className="inline-flex h-5 items-center rounded-md border border-green-500/30 bg-green-500/10 px-1.5 text-xs font-medium text-green-400">
      <Trans>Готово</Trans>
    </span>
  )
  const missing = (
    <span className="text-muted-foreground">
      <Trans>Немає перекладу</Trans>
    </span>
  )

  return (
    <div data-testid="vacancy-read-view">
      <Section title={<Trans>Основне</Trans>}>
        <FactRows
          rows={[
            { label: t`Напрям`, value: DOMAIN_LABELS[vacancy.domain] },
            { label: t`Рівень`, value: SENIORITY_LABELS[vacancy.seniority] },
            {
              label: t`Зайнятість`,
              value: i18n._(EMPLOYMENT_TYPE_LABEL_MESSAGES[vacancy.employmentType]),
            },
            { label: t`Локація`, value: vacancy.location },
            { label: t`Зарплата`, value: formatVacancySalary(vacancy, locale, i18n) },
            // A draft has no date on the site; the day it was written stands in the same row.
            vacancy.publishedAt
              ? { label: t`Опубліковано`, value: formatDate(vacancy.publishedAt, locale, 'short') }
              : { label: t`Створено`, value: formatDate(vacancy.createdAt, locale, 'short') },
            { label: t`Відгуків`, value: vacancy.applicationsCount },
          ]}
        />
      </Section>
      <Section title={<Trans>Опис</Trans>}>
        <Clamped lines={5}>
          <PostingMarkdown
            markdown={vacancy.descriptionMd}
            testId="vacancy-description"
            className="text-[15px] leading-[22px]"
          />
        </Clamped>
      </Section>
      <Section title={<Trans>Переклади</Trans>}>
        <FactRows
          rows={[
            // The base text of the site is the vacancy itself.
            { label: i18n._(VACANCY_LANGUAGE_MESSAGES.en), value: ready },
            ...VACANCY_TRANSLATION_LOCALES.map((code) => ({
              label: i18n._(VACANCY_LANGUAGE_MESSAGES[code]),
              value: vacancy.translations?.[code] ? ready : missing,
            })),
          ]}
        />
      </Section>
      <div className="pt-6">
        <PendingButton
          variant="ghost"
          className="-ml-3 px-3 text-red-400 hover:text-red-400"
          blocked={blocked || !canDelete}
          onClick={onDelete}
          aria-describedby={canDelete ? undefined : 'vacancy-delete-reason'}
          data-testid="vacancy-detail-delete"
        >
          <Trash2 aria-hidden className="mr-2 size-4" />
          <Trans>Видалити вакансію</Trans>
        </PendingButton>
        {canDelete ? null : (
          <p
            id="vacancy-delete-reason"
            className="text-[13px] leading-[18px] text-muted-foreground"
          >
            {tooltip}
          </p>
        )}
      </div>
    </div>
  )
}
