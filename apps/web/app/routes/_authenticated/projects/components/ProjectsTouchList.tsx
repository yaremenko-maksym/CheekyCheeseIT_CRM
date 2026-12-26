import { Link } from '@tanstack/react-router'
import { User, Users } from 'lucide-react'
import { Plural, Trans } from '@lingui/react/macro'
import type { ProjectDto } from '@crm/shared'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { cn } from '@/lib/utils'
import { projectLinkId } from '../constants'
import { activeJuniors, projectRate, type ProjectsViewer } from '../projects-list'
import { ApprovalNote, DropPill, StatusPills } from './ProjectMarks'

/** Tile, text, amount. The same tracks in every row and in the skeleton. */
const ROW =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'relative grid min-h-18 grid-cols-[36px_minmax(0,1fr)_max-content] items-start gap-x-2.5 gap-y-0.5 p-3 after:absolute after:bottom-0 after:left-[58px] after:right-0 after:h-px after:bg-border/70 min-[360px]:grid-cols-[40px_minmax(0,1fr)_max-content] min-[360px]:gap-x-3 min-[360px]:px-4 min-[360px]:after:left-[68px]'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const TILE = 'size-9 min-[360px]:size-10'
export const LOGO_TILE =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'shrink-0 rounded-[10px] border border-border bg-surface *:rounded-[inherit] *:bg-surface'

function TouchRow({
  project,
  viewer,
  reasonPending,
}: {
  project: ProjectDto
  viewer: ProjectsViewer
  reasonPending: boolean
}) {
  const locale = useLocale()
  const rate = projectRate(project, locale)
  const juniors = activeJuniors(project).length
  return (
    <li
      data-testid={`project-row-${project.id}`}
      data-project-id={project.id}
      data-project-status={project.status}
      data-archived={project.archivedAt ? 'true' : undefined}
      className={ROW}
    >
      <span aria-hidden className="row-span-3">
        <ProjectLogo
          documentId={project.logoDocumentId}
          externalUrl={project.logoExternalUrl}
          companyName={project.companyName}
          fallback={getInitialsBySpaceSplit(project.companyName)}
          // Stryker disable next-line StringLiteral: size and font only
          avatarClassName={cn(TILE, LOGO_TILE, 'text-[15px]')}
        />
      </span>
      {/* The sum goes under the company when its longest word leaves no room beside it. */}
      <span className="col-span-2 flex min-w-0 flex-wrap justify-end gap-x-2.5 min-[360px]:gap-x-3">
        <Link
          id={projectLinkId(project.id)}
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          // The link covers the whole row; its text is the company, so that is its name.
          className="max-w-full flex-1 text-base font-semibold leading-[22px] wrap-break-word before:absolute before:inset-0 before:z-[1] before:content-[''] active:before:bg-accent/40 focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring"
        >
          {project.companyName}
        </Link>
        <span
          data-testid={`project-row-${project.id}-rate`}
          className="whitespace-nowrap text-right text-[15px] leading-[22px] tabular-nums"
        >
          {rate}
        </span>
      </span>
      {/* On a narrow phone the name takes the column of the amount too, the marks stand below. */}
      <span
        data-testid={`project-row-${project.id}-name`}
        className="min-w-0 text-sm leading-5 text-muted-foreground wrap-anywhere max-[375px]:col-span-2"
      >
        {project.name}
      </span>
      <span className="flex min-h-5 flex-col items-end gap-1 max-[375px]:col-span-2 max-[375px]:col-start-2 max-[375px]:flex-row max-[375px]:flex-wrap max-[375px]:empty:hidden">
        <StatusPills project={project} viewer={viewer} />
      </span>
      <span className="col-span-2 col-start-2 flex min-h-5 min-w-0 items-center gap-3 text-[13px] leading-[18px] text-muted-foreground">
        {/* No id: the name is the persona a JUNIOR gets, or an admin the viewer may not open. */}
        {project.seniorId !== null ? (
          <span
            data-testid={`project-row-${project.id}-senior`}
            className="inline-flex min-w-0 items-center gap-1"
          >
            <User aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">
              <Trans>Сеньйор</Trans>
            </span>
            <span className="wrap-anywhere">{project.seniorName}</span>
          </span>
        ) : null}
        <span
          data-testid={`project-row-${project.id}-juniors`}
          className="inline-flex shrink-0 items-center gap-1 tabular-nums"
        >
          <Users aria-hidden className="size-3.5" />
          <span aria-hidden>{juniors}</span>
          <span className="sr-only">
            <Plural
              value={juniors}
              one="# джуніор"
              few="# джуніори"
              many="# джуніорів"
              other="# джуніора"
            />
          </span>
        </span>
        <DropPill project={project} viewer={viewer} />
      </span>
      <ApprovalNote
        project={project}
        viewer={viewer}
        reasonPending={reasonPending}
        // Stryker disable next-line StringLiteral: place in the grid only
        className="col-span-2 col-start-2 pt-1"
      />
    </li>
  )
}

export function ProjectsTouchList({
  projects,
  viewer,
  reasonPending,
}: {
  projects: ProjectDto[]
  viewer: ProjectsViewer
  reasonPending: boolean
}) {
  return (
    <ul data-testid="projects-list">
      {projects.map((project) => (
        <TouchRow
          key={project.id}
          project={project}
          viewer={viewer}
          reasonPending={reasonPending}
        />
      ))}
    </ul>
  )
}

const SKELETON_WIDTHS = 'w-[150px] w-[120px] w-[170px] w-[150px] w-[120px]'.split(' ')

/** Five rows in the tracks and the height of real ones, so nothing moves when they arrive. */
export function ProjectsTouchSkeleton() {
  return (
    <div aria-hidden data-testid="projects-skeleton">
      {SKELETON_WIDTHS.map((width, i) => (
        <div key={i} className={ROW}>
          <Skeleton
            // Stryker disable next-line StringLiteral: the size of a grey bar, no layout in happy-dom
            className={cn(TILE, 'row-span-3 rounded-[10px]')}
          />
          <span className="flex h-[22px] items-center">
            <Skeleton
              // Stryker disable next-line StringLiteral: the size of a grey bar, no layout in happy-dom
              className={cn('h-3.5 max-w-full', width)}
            />
          </span>
          <span className="flex h-[22px] items-center">
            <Skeleton className="h-3 w-16" />
          </span>
          <span className="flex h-5 items-center">
            <Skeleton className="h-3 w-40 max-w-full" />
          </span>
          <span />
          <span className="col-span-2 flex h-5 items-center">
            <Skeleton className="h-2.5 w-[150px]" />
          </span>
        </div>
      ))}
    </div>
  )
}
