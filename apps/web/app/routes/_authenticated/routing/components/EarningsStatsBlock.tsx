import { Trans, useLingui } from '@lingui/react/macro'
import { formatMoney, type SeniorEarningsStatsDto } from '@crm/shared'

import { formatPercent } from '@/components/stats/format-percent'
import { OVERLINE } from '@/routes/_authenticated/stats/components/KpiGroup'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { EarningsBars } from './EarningsBars'
import { HOME_BOX, HomeSection } from './HomeSection'

interface EarningsStatsBlockProps {
  stats: SeniorEarningsStatsDto
  /** The senior's share for all time. */
  totalEarned: number
  thisMonthEarned: number
  activeProjects: { id: string; name: string; companyName: string; sharePercent: number }[]
}

/** «Мій заробіток» while it loads: the same block, line for line, so its neighbours stay in place. */
export function EarningsSkeleton() {
  return (
    <HomeSection title={<Trans>Мій заробіток</Trans>} testId="earnings-loading">
      <div aria-hidden="true" className={HOME_BOX}>
        <div className="p-4">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            <Trans>Усього зароблено за весь час</Trans>
          </p>
          <Skeleton className="mt-1 h-9 w-44 motion-reduce:animate-none" />
          <Skeleton className="mt-4 h-[82px] w-full motion-reduce:animate-none" />
        </div>
        <div className="border-t border-border p-4">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            <Trans>Надходження від компаній за цей місяць</Trans>
          </p>
          <Skeleton className="mt-2 h-1.5 w-full rounded-full motion-reduce:animate-none" />
        </div>
        <div className="border-t border-border p-4">
          <p className={OVERLINE}>
            <Trans>Мої проєкти</Trans>
          </p>
          <Skeleton className="mt-3 h-[38px] w-full motion-reduce:animate-none" />
        </div>
      </div>
    </HomeSection>
  )
}

const OVERLINE_ROW =
  // Stryker disable next-line StringLiteral: layout and colour only; the browser spec drop-routing-hub measures it.
  `flex justify-between gap-3 ${OVERLINE}`

/** «Мій заробіток» of a SENIOR: the total, the months, which companies paid this month, the shares. */
export function EarningsStatsBlock({
  stats,
  totalEarned,
  thisMonthEarned,
  activeProjects,
}: EarningsStatsBlockProps) {
  const { received, total } = stats.companyIncomeProgress
  const { t } = useLingui()
  const locale = useLocale()
  const percent = total > 0 ? Math.round((received / total) * 100) : 0

  return (
    <HomeSection title={<Trans>Мій заробіток</Trans>} testId="earnings-stats-grid">
      <div className={HOME_BOX}>
        <div className="p-4">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            <Trans>Усього зароблено за весь час</Trans>
          </p>
          <p
            className="mt-1 text-2xl leading-9 font-bold tracking-tight whitespace-nowrap tabular-nums min-[360px]:text-[28px]"
            data-testid="earnings-total-value"
          >
            {formatMoney(totalEarned, 'USD', locale)}
          </p>
          {thisMonthEarned > 0 && (
            <p
              className="text-[13px] leading-[18px] font-medium text-green-400 tabular-nums"
              data-testid="earnings-total-month-badge"
            >
              <Trans>+{formatMoney(thisMonthEarned, 'USD', locale)} цього місяця</Trans>
            </p>
          )}
          <div className="mt-4">
            <EarningsBars data={stats.monthlyHistory} />
          </div>
        </div>

        <div className="border-t border-border p-4" data-testid="earnings-company-progress">
          <div className="flex items-baseline justify-between gap-3 text-[13px] leading-[18px]">
            <span className="text-muted-foreground">
              <Trans>Надходження від компаній за цей місяць</Trans>
            </span>
            <span
              className="font-medium whitespace-nowrap tabular-nums"
              data-testid="earnings-progress-fraction"
            >
              <Trans>
                {received} з {total}
              </Trans>
            </span>
          </div>
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={received}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-label={t`Надходження від компаній за цей місяць`}
          >
            <div
              className="h-full rounded-full bg-green-500"
              style={{ width: `${percent}%` }}
              data-testid="earnings-progress-bar-fill"
            />
          </div>
        </div>

        <div className="border-t border-border p-4">
          <div className={OVERLINE_ROW}>
            <h3>
              <Trans>Мої проєкти</Trans>
            </h3>
            {activeProjects.length > 0 && (
              <span>
                <Trans>Ваша частка</Trans>
              </span>
            )}
          </div>
          {activeProjects.length === 0 ? (
            <p className="mt-2 text-[15px] leading-[22px]" data-testid="senior-projects-empty">
              <Trans>Немає активних проєктів</Trans>
            </p>
          ) : (
            <ul>
              {activeProjects.map((project) => (
                <li
                  key={project.id}
                  className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 [overflow-wrap:anywhere]"
                  data-testid={`senior-project-row-${project.id}`}
                >
                  <span className="text-[15px] leading-5 font-medium">{project.name}</span>
                  <span className="text-[15px] leading-5 font-medium whitespace-nowrap tabular-nums">
                    {formatPercent(project.sharePercent, locale)}
                  </span>
                  <span className="text-[13px] leading-[18px] text-muted-foreground">
                    {project.companyName}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </HomeSection>
  )
}
