import { useEffect, useState, type ReactNode } from 'react'
import { Clock } from 'lucide-react'
import { Trans, useLingui } from '@lingui/react/macro'

import { resolveProposer } from '@/components/pending/pending-title'
import { ProjectApprovalActions } from '@/components/projects/ProjectApprovalActions'
import { SHELL_CONTENT_ID } from '@/components/shell/shell-ids'
import type { usePendingItems } from '@/hooks/use-pending-items'
import { cn } from '@/lib/utils'
import { HOME_BOX, HomeSection } from './HomeSection'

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
  const { i18n } = useLingui()
  const { mine, isError, dataUpdatedAt } = items
  const pending = mine.filter((item) => item.kind === 'PROJECT_APPROVAL')
  // Answered here: gone at once, before the list is fetched again.
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(new Set())

  // A fresh list is the truth: a project rejected and proposed again comes back with the same id.
  useEffect(() => {
    setDismissedIds((prev) => {
      const stillPending = new Set(pending.map((p) => p.subjectId))
      const next = new Set([...prev].filter((id) => stillPending.has(id)))
      return next.size === prev.size ? prev : next
    })
    // Keyed on the fetch, not on `pending`, which is a new array on every render.
  }, [dataUpdatedAt])

  // The pressed button leaves with its card: focus goes on from the page, not from the document top.
  useEffect(() => {
    if (dismissedIds.size > 0 && document.activeElement === document.body)
      document.getElementById(SHELL_CONTENT_ID)?.focus({ preventScroll: true })
  }, [dismissedIds])

  const visible = pending.filter((item) => !dismissedIds.has(item.subjectId))
  // Silence would say that nobody waits for the viewer. Cards already on screen stay: one may hold a
  // reason half typed, and the dashboard says that the refresh failed.
  if (isError && visible.length === 0)
    return (
      <p
        role="status"
        className="text-[13px] leading-[18px] text-foreground"
        data-testid="pending-project-approvals-error"
      >
        <Trans>
          Не вдалося перевірити, чи чекає на вас рішення щодо проєкту. Оновіть сторінку.
        </Trans>
      </p>
    )

  if (visible.length === 0) return null

  const three = columns === 3
  return (
    <HomeSection
      title={<Trans>Очікують вашого рішення</Trans>}
      icon={<Clock className="size-4" aria-hidden="true" />}
      tone="warning"
      testId="pending-project-approvals-panel"
    >
      <ul className="space-y-3">
        {visible.map((item) => {
          const proposer = resolveProposer(i18n, item.proposedBy)
          return (
            <li
              key={item.subjectId}
              className={cn(
                HOME_BOX,
                'grid gap-x-3 gap-y-2 border-orange-500/30 py-4 *:px-4',
                three ? 'sm:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-4',
              )}
              data-testid={`pending-project-approval-${item.subjectId}`}
            >
              <h3
                className={cn(
                  'text-[15px] leading-5 font-semibold [overflow-wrap:anywhere] sm:self-end',
                  three && 'sm:max-lg:col-span-2',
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
                      {`${item.viewerSharePercent}\u00a0%`}
                    </p>
                  </>
                )}
              </div>
              <dl
                className={cn(
                  'space-y-1 sm:col-start-1 sm:row-start-2',
                  three && 'sm:max-lg:col-span-2',
                )}
              >
                {proposer && <Fact label={<Trans>Пропонує</Trans>}>{proposer}</Fact>}
                {item.seniorName && <Fact label={<Trans>Сеньйор</Trans>}>{item.seniorName}</Fact>}
              </dl>
              <ProjectApprovalActions
                wide
                projectId={item.subjectId}
                companyName={item.titleParams.projectName}
                onActed={() => setDismissedIds((prev) => new Set(prev).add(item.subjectId))}
                className={cn(
                  'max-lg:mt-1 sm:max-lg:col-span-full lg:col-start-3 lg:row-span-2 lg:row-start-1 lg:self-center',
                  !three && 'lg:col-span-2',
                )}
              />
            </li>
          )
        })}
      </ul>
    </HomeSection>
  )
}
