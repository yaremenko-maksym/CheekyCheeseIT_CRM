import { ExternalLink, Pencil } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Vacancy } from '@crm/shared'
import { PendingButton } from '@/components/recruiting/PendingButton'
import { Button } from '@/components/ui/button'
import type { ObjectWriter } from '@/hooks/use-object-writer'
import type { DeviceClass } from '@/hooks/use-device-class'
import { useLocale } from '@/lib/i18n'
import { DOMAIN_LABELS, formatVacancySalary, vacancySiteUrl } from '../constants'
import type { VacancyActions } from '../use-vacancy-actions'
import { VacancyMenu, VacancyStatusPill } from './VacancyMarks'

/** The title block of a vacancy and what can be done with it (spec §3.1, §3.3). */
export function VacancyHead({
  vacancy,
  device,
  writer,
  actions,
  onEdit,
}: {
  vacancy: Vacancy
  device: DeviceClass
  writer: ObjectWriter
  actions: VacancyActions
  onEdit: () => void
}) {
  const { t, i18n } = useLingui()
  const locale = useLocale()
  const phone = device === 'mobile'
  const siteUrl = vacancySiteUrl(vacancy)
  return (
    <header>
      <h1 className="text-xl font-semibold leading-7 wrap-anywhere">{vacancy.title}</h1>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-sm leading-5 text-muted-foreground">
        <VacancyStatusPill status={vacancy.status} testId="vacancy-detail-status-badge" />
        <span>{DOMAIN_LABELS[vacancy.domain]}</span>
        <span className="tabular-nums">{formatVacancySalary(vacancy, locale, i18n)}</span>
      </div>
      <div className="flex items-center gap-2 pt-3">
        <PendingButton
          variant="secondary"
          className="px-4 max-sm:flex-1"
          onClick={onEdit}
          data-testid="vacancy-detail-edit"
        >
          <Pencil aria-hidden className="mr-2 size-4" />
          <Trans>Редагувати</Trans>
        </PendingButton>
        {siteUrl ? (
          <Button
            asChild
            variant={
              phone
                ? // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
                  'outline'
                : // Stryker disable next-line StringLiteral: presentational classes; the look is checked in the browser by vacancies-screen.spec.ts
                  'secondary'
            }
            className="h-11 px-4 max-sm:w-11 max-sm:shrink-0 max-sm:p-0 lg:pointer-fine:h-9"
          >
            <a
              href={siteUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={phone ? t`На сайті` : undefined}
              data-testid="vacancy-view-on-site"
            >
              <ExternalLink aria-hidden className="size-4" />
              {phone ? null : (
                <span className="ml-2">
                  <Trans>На сайті</Trans>
                </span>
              )}
            </a>
          </Button>
        ) : null}
        <VacancyMenu
          vacancy={vacancy}
          actions={actions}
          pending={writer.state === 'pending'}
          blocked={writer.blocked}
          className="shrink-0 border border-input lg:pointer-fine:size-9"
        />
      </div>
    </header>
  )
}
