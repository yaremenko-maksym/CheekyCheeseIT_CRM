import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { BookOpen } from 'lucide-react'
import { formatDate, formatNumber, type ProjectDto } from '@crm/shared'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { useLegend } from '@/hooks/use-legend'
import { useLocale } from '@/lib/i18n'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { InfoRow, NotSet, Section } from '@/routes/_authenticated/projects/components/Section'
import { Loaded } from './Loaded'
import { useHrContact, useSalaryMeta, useSalaryPayouts } from './use-my-project-data'

/** The quiet yellow action in the header of a card. */
export const HEADER_ACTION =
  // Stryker disable next-line StringLiteral: layout classes only, happy-dom computes no layout
  'inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-[15px] font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const EMPTY = 'border-t border-border/60 py-2.5 text-[15px] leading-5 text-muted-foreground'

/** The finger gets 44 px without a taller row: the link grows over the padding of its row. */
const CONTACT =
  // Stryker disable next-line StringLiteral: layout classes only, happy-dom computes no layout
  '-my-3 inline-flex min-h-11 items-center rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:pointer-fine:my-0 lg:pointer-fine:min-h-6'

function Person({
  name,
  note,
  avatarUrl,
  testId,
}: {
  name: ReactNode
  note?: ReactNode
  avatarUrl?: string | null | undefined
  testId: string
}) {
  const initials = typeof name === 'string' ? getInitialsBySpaceSplit(name) : ''
  return (
    <div className="flex items-center gap-3 border-t border-border/60 py-2.5">
      <Avatar className="size-10 shrink-0">
        <AvatarImage src={avatarUrl ?? undefined} alt="" />
        <AvatarFallback className="text-sm font-semibold">{initials}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 wrap-anywhere">
        <p className="text-[15px] leading-5" data-testid={`${testId}-fullname`}>
          {name}
        </p>
        {note ? (
          <p
            className="text-[13px] leading-[18px] text-muted-foreground"
            data-testid={`${testId}-role`}
          >
            {note}
          </p>
        ) : null}
      </div>
    </div>
  )
}

const personSkeleton = (
  <div className="flex h-[61px] items-center gap-3 border-t border-border/60">
    <Skeleton className="size-10 rounded-full" />
    <Skeleton className="h-4 w-40 max-w-full" />
  </div>
)

export function ProjectFacts({ project }: { project: ProjectDto }) {
  const { t } = useLingui()
  const locale = useLocale()
  return (
    <Section title={<Trans>Проєкт</Trans>} testId="project-info-card">
      <dl>
        <InfoRow label={<Trans>Компанія</Trans>}>{project.companyName}</InfoRow>
        <InfoRow label={<Trans>Домен</Trans>}>{project.domain || <NotSet />}</InfoRow>
        <InfoRow label={<Trans>Старт</Trans>}>{formatDate(project.startDate, locale)}</InfoRow>
        <InfoRow label={<Trans>Статус</Trans>}>
          <Badge variant={project.archivedAt ? 'status-closed' : 'status-active'}>
            {project.archivedAt ? t`В архіві` : t`Активний`}
          </Badge>
        </InfoRow>
      </dl>
    </Section>
  )
}

/** The senior a JUNIOR knows: the persona of the legend, never the real name. */
export function PersonaSenior({ projectId }: { projectId: string }) {
  const legend = useLegend(projectId)
  return (
    <Section
      title={<Trans>Сеньйор проєкту</Trans>}
      testId="persona-card"
      action={
        <Link
          to="/legend"
          search={{ project: projectId }}
          className={HEADER_ACTION}
          data-testid="persona-open-legend-btn"
        >
          <BookOpen aria-hidden className="size-4" />
          <Trans>Відкрити легенду</Trans>
        </Link>
      }
    >
      <Loaded query={legend} testId="persona" skeleton={personSkeleton}>
        {(data) => (
          <Person testId="persona" name={data?.fullName ?? <NotSet />} note={data?.presentedRole} />
        )}
      </Loaded>
    </Section>
  )
}

export function MyHr({ projectId }: { projectId: string }) {
  const contact = useHrContact(projectId)
  return (
    <Section title={<Trans>Ваш HR</Trans>} testId="hr-inline">
      <Loaded query={contact} testId="hr" skeleton={personSkeleton}>
        {(hr) =>
          hr && (hr.displayName || hr.telegram || hr.phone) ? (
            <>
              {hr.displayName ? (
                <Person testId="hr" name={hr.displayName} avatarUrl={hr.avatarUrl} />
              ) : null}
              <dl>
                {hr.telegram ? (
                  <InfoRow label={<Trans>Telegram</Trans>}>
                    <a
                      href={`https://t.me/${hr.telegram.replace(/^@/, '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={CONTACT}
                    >
                      {hr.telegram}
                    </a>
                  </InfoRow>
                ) : null}
                {hr.phone ? (
                  <InfoRow label={<Trans>Телефон</Trans>}>
                    <a href={`tel:${hr.phone}`} className={CONTACT}>
                      {hr.phone}
                    </a>
                  </InfoRow>
                ) : null}
              </dl>
            </>
          ) : (
            <p className={EMPTY}>
              <Trans>HR не призначений</Trans>
            </p>
          )
        }
      </Loaded>
    </Section>
  )
}

export function MySalary() {
  const { t } = useLingui()
  const locale = useLocale()
  const meta = useSalaryMeta()
  return (
    <Section title={<Trans>Моя зарплата</Trans>} testId="salary-snapshot-card">
      <Loaded query={meta} testId="salary" skeleton={<Skeleton className="mb-3 h-[58px] w-48" />}>
        {({ monthlySalary, salaryCurrency, changedAt }) =>
          monthlySalary == null ? (
            <p className={EMPTY} data-testid="salary-no-rate">
              <Trans>Ставку не призначено</Trans>
            </p>
          ) : (
            <div className="pb-3">
              <p className="flex flex-wrap items-baseline gap-x-2" data-testid="salary-rate-zone">
                <span
                  className="text-[28px] font-semibold leading-9 tabular-nums"
                  data-testid="salary-rate-amount"
                >
                  {formatNumber(Number(monthlySalary), locale)} {salaryCurrency ?? 'USD'}
                </span>
                <span className="text-[13px] text-muted-foreground">
                  <Trans>на місяць</Trans>
                </span>
              </p>
              <p
                className="text-[13px] leading-[18px] text-muted-foreground"
                data-testid="salary-changed-at"
              >
                {changedAt == null
                  ? t`Ставку ще не змінювали`
                  : t`Змінено ${formatDate(changedAt, locale)}`}
              </p>
            </div>
          )
        }
      </Loaded>
    </Section>
  )
}

export function MyPayouts() {
  const { t } = useLingui()
  const locale = useLocale()
  const payouts = useSalaryPayouts()
  return (
    <Section title={<Trans>Останні виплати</Trans>} testId="salary-tx-list">
      <Loaded query={payouts} testId="payouts" skeleton={<Skeleton className="mb-3 h-28 w-full" />}>
        {(rows) =>
          rows.length === 0 ? (
            <p className={EMPTY}>
              <Trans>Виплат ще не було</Trans>
            </p>
          ) : (
            <ul>
              {rows.map((tx) => {
                const paid = tx.status === 'PAID' || tx.status === 'VALIDATED'
                return (
                  <li
                    key={tx.id}
                    data-testid="salary-tx-row"
                    className="grid grid-cols-[minmax(0,1fr)_max-content_92px] items-center gap-x-3 border-t border-border/60 py-2.5 text-[15px] leading-5"
                  >
                    <span className="text-muted-foreground first-letter:uppercase">
                      {formatDate(
                        tx.salaryMonth ? `${tx.salaryMonth}-01` : tx.createdAt,
                        locale,
                        'monthYear',
                      )}
                    </span>
                    <span className="text-right tabular-nums">
                      {formatNumber(Number(tx.amount), locale)} {tx.currency}
                    </span>
                    <span className="text-right">
                      <Badge variant={paid ? 'paid' : 'pending'}>
                        {paid ? t`Виплачено` : t`Очікує`}
                      </Badge>
                    </span>
                  </li>
                )
              })}
            </ul>
          )
        }
      </Loaded>
    </Section>
  )
}
