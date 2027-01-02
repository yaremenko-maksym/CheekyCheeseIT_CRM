import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto, SessionUser, TransactionDto } from '@crm/shared'
import { financeApi } from '@/routes/_authenticated/finance/api'
import { TransactionDetailDialog } from '@/routes/_authenticated/finance/components/dialogs/TransactionDetailDialog'
import { TransactionRow } from '@/routes/_authenticated/finance/components/TransactionRow'
import { type ExchangeRates } from '@/routes/_authenticated/finance/constants'
import { Skeleton } from '@/components/ui/skeleton'
import { useMediaQuery } from '@/hooks/use-device-class'
import { TABLE_QUERY } from './constants'
import { BlockFailure } from '@/components/projects/BlockFailure'
import { ProjectIncomeSplit } from './components/ProjectIncomeSplit'
import { ProjectShareInfo } from './components/ProjectShares'
import { ProjectTransactionList } from './components/ProjectTransactionList'
import { InfoRow, Section } from './components/Section'

/** The finance tab: how an income is divided (a project with a drop), then the transactions. */
export function ProjectTransactions({
  project,
  viewer,
  rates,
  canCancelPendingShare,
  busy,
  onRetry,
}: {
  project: ProjectDetailDto
  viewer: SessionUser
  rates: ExchangeRates | undefined
  canCancelPendingShare: boolean
  /** The project itself is asked for again. */
  busy: boolean
  onRetry: () => void
}) {
  const { t } = useLingui()
  const roomForTable = useMediaQuery(TABLE_QUERY)
  const [selected, setSelected] = useState<TransactionDto | null>(null)

  const list = useQuery({
    queryKey: ['transactions', { projectId: project.id }],
    queryFn: () => financeApi.getTransactions({ projectId: project.id }),
    staleTime: 30_000,
  })
  // No answer and none on its way. Another try keeps the failure on the screen, its button busy.
  const failed = !list.data && (list.errorUpdateCount > 0 || list.fetchStatus === 'paused')

  // ADMIN, the project's senior and its drop. Other roles read no split.
  const seesSplit =
    project.dropId !== null &&
    (viewer.role === 'ADMIN' ||
      (viewer.role === 'SENIOR' && project.seniorId === viewer.id) ||
      (viewer.role === 'DROP' && project.dropId === viewer.id))

  return (
    <>
      {seesSplit ? <ProjectIncomeSplit project={project} busy={busy} onRetry={onRetry} /> : null}
      <Section testId="project-transactions" title={<Trans>Транзакції проєкту</Trans>}>
        <dl data-testid="project-transactions-share-row">
          <InfoRow
            label={<Trans>Частка сеньйора</Trans>}
            stacked={Boolean(project.pendingSeniorShare)}
          >
            <ProjectShareInfo
              project={project}
              testId="project-transactions-senior-share"
              badgeTestId="project-transactions-senior-share-override-badge"
              canCancelPendingShare={canCancelPendingShare}
              viewerId={viewer.id}
            />
          </InfoRow>
        </dl>
        {failed || list.isError ? (
          <BlockFailure
            testId="project-transactions-error"
            busy={list.isFetching}
            onRetry={() => void list.refetch()}
          >
            {failed ? (
              <Trans>Не вдалося завантажити транзакції проєкту.</Trans>
            ) : (
              <Trans>Не вдалося оновити транзакції. Показано завантажені раніше.</Trans>
            )}
          </BlockFailure>
        ) : null}
        {failed ? null : !list.data ? (
          <div role="status" aria-label={t`Завантаження транзакцій`}>
            {[0, 1, 2].map((i) => (
              <div key={i} data-testid="tx-skeleton" className="border-t border-border/60 py-3">
                <Skeleton className="h-8 w-full" />
              </div>
            ))}
          </div>
        ) : list.data.length === 0 ? (
          <p className="border-t border-border/60 py-3 text-[15px] leading-5 text-muted-foreground">
            <Trans>Транзакцій за проєктом ще немає</Trans>
          </p>
        ) : !roomForTable ? (
          <ProjectTransactionList
            transactions={list.data}
            viewer={viewer}
            rates={rates}
            onOpen={setSelected}
          />
        ) : (
          <div className="-mx-4 overflow-x-auto border-t border-border/60">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border/60 text-xs text-muted-foreground">
                  <th scope="col" className="px-4 py-2 text-left font-medium">{t`Тип`}</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium">{t`Сторони`}</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium">{t`Сума`}</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium">{t`Дата`}</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium">{t`Статус`}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((tx) => (
                  <TransactionRow
                    key={tx.id}
                    tx={tx}
                    role={viewer.role}
                    rates={rates}
                    currentUserId={viewer.id}
                    onClick={setSelected}
                    hideActions
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <TransactionDetailDialog tx={selected} onClose={() => setSelected(null)} />
    </>
  )
}
