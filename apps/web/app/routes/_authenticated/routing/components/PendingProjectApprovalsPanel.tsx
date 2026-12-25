import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Clock } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'
import { toast } from 'sonner'

import { formatPercent } from '@/components/stats/format-percent'
import { useLocale } from '@/lib/i18n'
import { resolveProposer } from '@/components/pending/pending-title'
import { ProjectApprovalActions } from '@/components/projects/ProjectApprovalActions'
import type { usePendingItems } from '@/hooks/use-pending-items'
import { cn } from '@/lib/utils'
import {
  keepFocusOnPage,
  RetryButton,
  useOnline,
} from '@/routes/_authenticated/stats/components/StatsStates'
import { HOME_BOX, HomeSection } from './HomeSection'
import { isWaiting } from './HomeStates'

/** The card stands on the tracks of the tiles beside it; `wide` is a cell that takes all but the last. */
const TRACKS = {
  // Stryker disable next-line ObjectLiteral: layout only, no test can tell these classes from none.
  3: {
    // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
    card: 'sm:grid-cols-3',
    // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
    wide: 'sm:max-lg:col-span-2',
    actions:
      // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
      'max-lg:mt-1 sm:max-lg:col-span-full lg:col-start-3 lg:row-span-2 lg:row-start-1 lg:self-center',
  },
  // Stryker disable next-line ObjectLiteral: layout only, no test can tell these classes from none.
  4: {
    // Two columns up to 1279 px: a quarter of the row has no room for a name beside its label.
    // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
    card: 'sm:grid-cols-2 xl:grid-cols-4',
    // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
    wide: '',
    actions:
      // Stryker disable next-line StringLiteral: layout only, no test can tell these classes from none.
      'max-xl:mt-1 sm:max-xl:col-span-full xl:col-span-2 xl:col-start-3 xl:row-span-2 xl:row-start-1 xl:self-center',
  },
}

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex gap-3 text-[13px] leading-[18px]">
      <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/**
 * Projects that wait for the viewer's decision on their share. A DROP cannot open /projects, so this
 * is their only place to answer. Nothing is drawn when nothing waits.
 *
 * It reads `GET /pending`, not the project list: a pending item carries only the viewer's own share,
 * a project would bring the rate, notes and e-mails along. The server lists an item only while this
 * viewer's own answer is missing.
 */
export function PendingProjectApprovalsPanel({
  items,
  columns,
}: {
  /** Asked by the dashboard, which waits for it: a second reader mounted later would ask again. */
  items: ReturnType<typeof usePendingItems>
  /** The tiles of «Зведення» beside it: the parts of a card stand on the same tracks. */
  columns: 3 | 4
}) {
  const { i18n, t } = useLingui()
  const locale = useLocale()
  const { mine, isError, isFetching, refetch } = items
  const online = useOnline()
  const pending = mine.filter((item) => item.kind === 'PROJECT_APPROVAL')
  // Answered here: gone at once, before the list is fetched again. By proposal, not by project: the same
  // project proposed again is a new question.
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (dismissedIds.size > 0) keepFocusOnPage()
  }, [dismissedIds])

  // A reason typed for one proposal must not reject the next one: its form left with the old card.
  const openForm = useRef<(typeof pending)[number] | null>(null)
  useEffect(() => {
    const open = openForm.current
    const current = open && pending.find((item) => item.subjectId === open.subjectId)
    if (!open || current?.approvalId === open.approvalId) return
    openForm.current = null
    const { projectName } = open.titleParams
    toast.warning(
      current
        ? t`Пропозицію щодо проєкту «${projectName}» замінено новою. Форму відхилення закрито.`
        : t`Пропозиція щодо проєкту «${projectName}» більше не чекає на ваше рішення. Форму відхилення закрито.`,
    )
    keepFocusOnPage()
  })

  const visible = pending.filter((item) => !dismissedIds.has(item.approvalId))
  // Silence would say that nobody waits for the viewer. Cards already on screen stay: one may hold a
  // reason half typed, and the dashboard says that the refresh failed.
  if ((isError || items.data === undefined) && visible.length === 0) {
    // The page itself says that there is no connection, or that a first answer is on its way.
    if (!online || isWaiting(items)) return null
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-[13px] leading-[18px] text-foreground"
        data-testid="pending-project-approvals-error"
      >
        <p>
          <Trans>Не вдалося перевірити, чи чекає на вас рішення щодо проєкту.</Trans>
        </p>
        <RetryButton onRetry={refetch} busy={isFetching} testId="pending-project-approvals-retry" />
      </div>
    )
  }

  if (visible.length === 0) return null

  const tracks = TRACKS[columns]
  return (
    <HomeSection
      title={<Trans>Очікують вашого рішення</Trans>}
      icon={<Clock className="size-4" aria-hidden="true" />}
      waits
      testId="pending-project-approvals-panel"
    >
      <ul className="space-y-3">
        {visible.map((item) => {
          const proposer = resolveProposer(i18n, item.proposedBy)
          return (
            <li
              key={item.approvalId}
              className={cn(
                HOME_BOX,
                // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                'grid gap-x-3 gap-y-2 border-orange-500/30 py-4 *:px-4',
                tracks.card,
              )}
              data-testid={`pending-project-approval-${item.subjectId}`}
            >
              <h3
                className={cn(
                  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                  'text-[15px] leading-5 font-semibold [overflow-wrap:anywhere] sm:self-end',
                  tracks.wide,
                )}
              >
                <Trans>Проєкт «{item.titleParams.projectName}»</Trans>
              </h3>
              <div className="self-center sm:row-span-2">
                {/* A missing figure gets a sentence: a dash in its place reads as a value. */}
                {item.viewerSharePercent == null ? (
                  <p className="text-[13px] leading-[18px]">
                    <Trans>Частка невідома. Оновіть сторінку</Trans>
                  </p>
                ) : (
                  <>
                    <p className="text-[13px] leading-[18px] text-muted-foreground">
                      <Trans>Ваша частка</Trans>
                    </p>
                    <p className="text-[22px] leading-7 font-semibold tabular-nums">
                      {formatPercent(item.viewerSharePercent, locale)}
                    </p>
                  </>
                )}
              </div>
              <dl
                className={cn(
                  // Stryker disable next-line StringLiteral: layout and colour only, no test can tell these classes from none.
                  'space-y-1 sm:col-start-1 sm:row-start-2',
                  tracks.wide,
                )}
              >
                {proposer && <Fact label={<Trans>Пропонує</Trans>}>{proposer}</Fact>}
                {item.seniorName && <Fact label={<Trans>Сеньйор</Trans>}>{item.seniorName}</Fact>}
              </dl>
              <ProjectApprovalActions
                wide
                projectId={item.subjectId}
                companyName={item.titleParams.projectName}
                onActed={() => setDismissedIds((prev) => new Set(prev).add(item.approvalId))}
                onRejectOpenChange={(open) => {
                  if (open) openForm.current = item
                  // A late answer for another card must not forget the form that is open now.
                  else if (openForm.current?.approvalId === item.approvalId) openForm.current = null
                }}
                className={tracks.actions}
              />
            </li>
          )
        })}
      </ul>
    </HomeSection>
  )
}
