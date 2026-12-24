import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDto } from '@crm/shared'
import { ProjectApprovalActions } from '@/components/projects/ProjectApprovalActions'
import { projectStatusBadge } from '@/components/projects/ProjectStatusBadge'
import { resolveProjectApprovalCaption } from '@/components/projects/project-approval-caption'
import { cn } from '@/lib/utils'
import { listedSeniorShare, owesDecision, showsDrop, type ProjectsViewer } from '../projects-list'

// Stryker disable next-line ObjectLiteral: colour only; the word of the pill carries the state
const TONE = {
  // Stryker disable next-line StringLiteral,ObjectLiteral: colour only; the word of the pill carries the state
  neutral: 'border-border bg-surface text-foreground',
  // Stryker disable next-line StringLiteral,ObjectLiteral: colour only; the word of the pill carries the state
  warn: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  // Stryker disable next-line StringLiteral,ObjectLiteral: colour only; the word of the pill carries the state
  error: 'border-destructive/40 bg-destructive/15 text-red-300',
}

/** 20 px high, one word or two, never wrapped. */
export function ProjectPill({
  // Stryker disable next-line StringLiteral: colour only, see above
  tone = 'neutral',
  testId,
  children,
}: {
  tone?: keyof typeof TONE
  testId?: string
  children: ReactNode
}) {
  return (
    <span
      data-testid={testId}
      className={cn(
        // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
        'inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-md border px-1.5 text-xs font-medium',
        TONE[tone],
      )}
    >
      {children}
    </span>
  )
}

/** The state of a project that is not simply active, and the senior's own share in it. */
export function StatusPills({ project, viewer }: { project: ProjectDto; viewer: ProjectsViewer }) {
  const { status, label } = projectStatusBadge(project)
  const share = listedSeniorShare(project, viewer.role)
  return (
    <>
      {status === 'ACTIVE' ? null : (
        <ProjectPill
          // Stryker disable next-line StringLiteral,ConditionalExpression,EqualityOperator: colour only, see above
          tone={status === 'DRAFT' ? 'warn' : status === 'REJECTED' ? 'error' : 'neutral'}
          testId={`project-row-${project.id}-status-${status === 'DRAFT' ? 'pending' : status.toLowerCase()}`}
        >
          {label}
        </ProjectPill>
      )}
      {share === null ? null : (
        <ProjectPill testId={`project-row-${project.id}-senior-share`}>
          <Trans>Частка {share}%</Trans>
        </ProjectPill>
      )}
    </>
  )
}

export function DropPill({ project, viewer }: { project: ProjectDto; viewer: ProjectsViewer }) {
  if (!showsDrop(project, viewer.role)) return null
  return (
    <ProjectPill testId={`project-row-${project.id}-drop`}>
      <Trans>З дропом</Trans>
    </ProjectPill>
  )
}

/** Whether a row has anything to say or do about its approval; the space exists only then. */
export function hasApprovalNote(project: ProjectDto): boolean {
  return !project.archivedAt && project.status !== 'ACTIVE'
}

/**
 * Who still has to confirm, or why it was refused, and the two answers for the one who owes them.
 * Text is never cut: a second name or the end of a reason is the point of the line.
 */
export function ApprovalNote({
  project,
  viewer,
  reasonPending,
  className,
}: {
  project: ProjectDto
  viewer: ProjectsViewer
  /** The list is being read again, so a missing reason may still arrive. */
  reasonPending: boolean
  className?: string
}) {
  const { t } = useLingui()
  if (!hasApprovalNote(project)) return null
  const caption = resolveProjectApprovalCaption(project, viewer.id)
  // Only an ADMIN ever receives a reason, so only an ADMIN waits for one.
  const waits = project.status === 'REJECTED' && !caption && viewer.role === 'ADMIN'
  const acts = owesDecision(project, viewer.id)
  // Whoever owes the answer always has a caption: it names the ones the project waits for.
  if (!caption && !(waits && reasonPending)) return null
  return (
    <div
      data-testid={`project-row-${project.id}-approval`}
      // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
      className={cn('flex min-w-0 max-w-full flex-col items-start gap-1.5', className)}
    >
      {caption ? (
        <p
          data-testid={`project-row-${project.id}-status-caption`}
          className="max-w-full text-[13px] leading-[18px] text-muted-foreground wrap-anywhere"
        >
          {caption}
        </p>
      ) : (
        <p
          data-testid={`project-row-${project.id}-status-reason-loading`}
          className="text-[13px] leading-[18px] text-muted-foreground"
        >
          {t`Причина завантажується`}
        </p>
      )}
      {acts ? (
        <div
          // The buttons lie above the row's link. 44 px wherever a finger may press them.
          className="relative z-[2] max-w-full [&_button]:h-11 lg:pointer-fine:[&_button]:h-8"
        >
          <ProjectApprovalActions
            projectId={project.id}
            companyName={project.companyName}
            // Stryker disable next-line StringLiteral: side of the pair only
            className="justify-start"
          />
        </div>
      ) : null}
    </div>
  )
}
