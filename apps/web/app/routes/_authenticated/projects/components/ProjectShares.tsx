import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDetailDto } from '@crm/shared'
import {
  CancelPendingShareButton,
  pendingShareAudience,
} from '@/components/pending-share/cancel-pending-share'
import { seniorShareInForce } from '@/components/projects/senior-share-in-force'
import { ProjectPill } from './ProjectMarks'

/** Where a percent comes from, in words beside it: a tooltip does not open under a finger. */
function Origin({ testId, children }: { testId?: string; children: ReactNode }) {
  return (
    <span data-testid={testId} className="text-[13px] text-muted-foreground">
      {children}
    </span>
  )
}

/**
 * The senior's share in force, where it comes from (`seniorShareInForce`, as the API resolved it; no
 * words when the source is not known) and the proposal that waits, if there is one. The number is
 * always the one in force: a proposal stands beside it and never replaces it.
 */
export function ProjectShareInfo({
  project,
  testId = 'project-senior-share',
  badgeTestId = 'project-senior-share-override-badge',
  canCancelPendingShare = false,
  viewerId,
}: {
  project: Pick<
    ProjectDetailDto,
    | 'id'
    | 'companyName'
    | 'seniorSharePercentOverride'
    | 'seniorSharePercentDefault'
    | 'effectiveSeniorSharePercent'
    | 'effectiveSeniorShareSource'
    | 'pendingSeniorShare'
  >
  /** The widget stands on the page more than once. */
  testId?: string
  badgeTestId?: string
  /** ADMIN, the same role that may propose. The API refuses everyone else. */
  canCancelPendingShare?: boolean
  viewerId?: string | null | undefined
}) {
  const { t } = useLingui()
  const usual = project.seniorSharePercentDefault ?? 40
  const { percent: inForce, source } = seniorShareInForce(project)
  const pending = project.pendingSeniorShare ?? null
  const proposed = pending ? (pending.percent ?? pending.effectivePercentAfterApproval) : 0
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col items-start gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular-nums">{inForce === null ? t`Невідомо` : `${inForce}%`}</span>
        {source === 'PROJECT' ? (
          <Origin testId={badgeTestId}>
            <Trans>для цього проєкту, за замовчуванням {usual}%</Trans>
          </Origin>
        ) : source === 'TEAM' ? (
          <Origin>{t`частка команди`}</Origin>
        ) : source === null ? null : (
          <Origin>{t`за замовчуванням`}</Origin>
        )}
      </div>
      {pending ? (
        <>
          <ProjectPill tone="warn" testId="project-senior-share-pending-badge">
            {t`Запропоновано ${proposed}%`}
          </ProjectPill>
          {/* The one who has to answer reads it in the banner above, addressed to them. */}
          {pendingShareAudience(viewerId, pending) === 'observer' ? (
            <p className="text-[13px] leading-[18px] text-muted-foreground">
              {inForce === null ? (
                <Trans>Підтверджує {pending.approverName}. До того діє нинішня частка.</Trans>
              ) : (
                <Trans>
                  Підтверджує {pending.approverName}. Поки діє {inForce}%.
                </Trans>
              )}
            </p>
          ) : null}
          {canCancelPendingShare ? (
            <CancelPendingShareButton
              scope="project"
              id={project.id}
              subject={project.companyName}
              currentPercent={inForce}
              pendingPercent={proposed}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** The drop's share as the API resolved it: the project's own number, else the drop's usual one. */
export function dropShareInForce(
  project: Pick<
    ProjectDetailDto,
    'dropSharePercentOverride' | 'dropSharePercentDefault' | 'effectiveDropSharePercent'
  >,
): number {
  return (
    project.effectiveDropSharePercent ??
    project.dropSharePercentOverride ??
    project.dropSharePercentDefault ??
    5
  )
}

export function ProjectDropShareInfo({
  project,
}: {
  project: Pick<
    ProjectDetailDto,
    'dropSharePercentOverride' | 'dropSharePercentDefault' | 'effectiveDropSharePercent'
  >
}) {
  const own = project.dropSharePercentOverride ?? null
  const usual = project.dropSharePercentDefault ?? 5
  return (
    <div data-testid="project-drop-share" className="flex flex-wrap items-baseline gap-x-2">
      <span className="tabular-nums">{dropShareInForce(project)}%</span>
      {own === null ? (
        <Origin>
          <Trans>за замовчуванням</Trans>
        </Origin>
      ) : (
        <Origin testId="project-drop-share-override-badge">
          <Trans>для цього проєкту, за замовчуванням {usual}%</Trans>
        </Origin>
      )}
    </div>
  )
}
