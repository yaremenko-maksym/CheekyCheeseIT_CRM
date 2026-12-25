import { Link, useNavigate } from '@tanstack/react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import type { ProjectDto } from '@crm/shared'
import { formatDate } from '@crm/shared'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocale } from '@/lib/i18n'
import { getInitialsBySpaceSplit } from '@/lib/initials'
import { cn } from '@/lib/utils'
import { projectLinkId } from '../constants'
import { activeJuniors, projectRate, type ProjectsViewer } from '../projects-list'
import { ApprovalNote, DropPill, StatusPills } from './ProjectMarks'
import { LOGO_TILE } from './ProjectsTouchList'

const TH =
  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
  'h-9 whitespace-nowrap border-b border-border px-3 text-left text-xs font-semibold text-muted-foreground'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const TD = 'border-b border-border/70 px-3 py-2.5 align-top text-sm leading-5'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const NUM = 'whitespace-nowrap text-right tabular-nums'
/** «Джуніори» and «Старт» need a wide table: they go at 1024 px and beside a docked panel. */
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const WIDE = 'hidden @min-[1000px]:table-cell'
// Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout, the E2E measures it
const WIDE_COL = 'hidden @min-[1000px]:table-column'

function DeskRow({
  project,
  viewer,
  reasonPending,
}: {
  project: ProjectDto
  viewer: ProjectsViewer
  reasonPending: boolean
}) {
  const locale = useLocale()
  const navigate = useNavigate()
  const juniors = activeJuniors(project)
  const names = juniors.map((m) => m.displayName).join(', ')
  return (
    <tr
      data-testid={`project-row-${project.id}`}
      data-project-id={project.id}
      data-project-status={project.status}
      data-archived={project.archivedAt ? 'true' : undefined}
      // A press anywhere in the row opens the project; the company link is the keyboard and screen
      // reader way. The reject dialog lives in a portal but bubbles through React, so only presses
      // inside the row count.
      onClick={(e) => {
        const target = e.target as Element
        if (e.currentTarget.contains(target) && !target.closest('a, button')) {
          void navigate({ to: '/projects/$projectId', params: { projectId: project.id } })
        }
      }}
      className="cursor-pointer hover:bg-accent/50"
    >
      <td className={TD}>
        <div className="flex items-start gap-2.5">
          <span aria-hidden>
            <ProjectLogo
              documentId={project.logoDocumentId}
              externalUrl={project.logoExternalUrl}
              companyName={project.companyName}
              fallback={getInitialsBySpaceSplit(project.companyName)}
              // Stryker disable next-line StringLiteral: size and font only
              avatarClassName={cn(LOGO_TILE, 'size-8 text-xs')}
            />
          </span>
          <div className="min-w-0">
            <Link
              id={projectLinkId(project.id)}
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              className="rounded-sm font-semibold wrap-anywhere hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {project.companyName}
            </Link>
            <p className="text-[13px] leading-[18px] text-muted-foreground wrap-anywhere">
              {project.name}
            </p>
          </div>
        </div>
      </td>
      <td
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        className={cn(TD, 'wrap-anywhere')}
      >
        {project.seniorId === null ? null : (
          <Link
            to="/profile/$userId"
            params={{ userId: project.seniorId }}
            data-testid={`project-row-${project.id}-senior-link`}
            className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:inline-flex pointer-coarse:min-h-11"
          >
            {project.seniorName}
          </Link>
        )}
      </td>
      <td
        data-testid={`project-row-${project.id}-juniors`}
        title={names || undefined}
        className={cn(TD, NUM, WIDE)}
      >
        {juniors.length}
        {names ? <span className="sr-only">: {names}</span> : null}
      </td>
      <td data-testid={`project-row-${project.id}-rate`} className={cn(TD, NUM)}>
        {projectRate(project, locale)}
      </td>
      <td
        // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
        className={cn(TD, WIDE, 'whitespace-nowrap tabular-nums text-muted-foreground')}
      >
        {formatDate(project.startDate, locale)}
      </td>
      <td className={TD}>
        <div className="flex flex-col items-start gap-1">
          <StatusPills project={project} viewer={viewer} />
          <DropPill project={project} viewer={viewer} />
          <ApprovalNote project={project} viewer={viewer} reasonPending={reasonPending} />
        </div>
      </td>
    </tr>
  )
}

const SKELETON_WIDTHS = 'w-[220px] w-40 w-[190px] w-[220px] w-40'.split(' ')

/** The desktop table (spec §3.3). Fixed tracks: loading, loaded and filtered rows share one grid. */
export function ProjectsDeskTable({
  projects,
  loading,
  viewer,
  reasonPending,
}: {
  projects: ProjectDto[]
  /** Draws skeleton rows in the same tracks. */
  loading: boolean
  viewer: ProjectsViewer
  reasonPending: boolean
}) {
  const { t } = useLingui()
  return (
    <table
      aria-label={t`Проєкти`}
      data-testid={loading ? 'projects-skeleton' : 'projects-list'}
      className="w-full table-fixed border-separate border-spacing-0"
    >
      <colgroup>
        <col />
        <col className="w-[168px]" />
        <col
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          className={cn(WIDE_COL, 'w-24')}
        />
        <col className="w-28" />
        <col
          // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
          className={cn(WIDE_COL, 'w-26')}
        />
        {/* Fits the widest answer button, «Підтвердити» with its icon. */}
        <col className="w-44" />
      </colgroup>
      <thead className="sticky top-0 z-[3] bg-card">
        <tr>
          <th scope="col" className={TH}>
            <Trans>Проєкт</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Сеньйор</Trans>
          </th>
          <th
            scope="col"
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            className={cn(TH, WIDE, 'text-right')}
          >
            <Trans>Джуніори</Trans>
          </th>
          <th
            scope="col"
            // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
            className={cn(TH, 'text-right')}
          >
            <Trans>Ставка</Trans>
          </th>
          <th scope="col" className={cn(TH, WIDE)}>
            <Trans>Старт</Trans>
          </th>
          <th scope="col" className={TH}>
            <Trans>Статус</Trans>
          </th>
        </tr>
      </thead>
      <tbody aria-hidden={loading || undefined}>
        {loading
          ? SKELETON_WIDTHS.map((width, i) => (
              <tr key={i} className="h-[59px]">
                <td className={TD}>
                  <div className="flex items-start gap-2.5">
                    <Skeleton className="size-8 shrink-0 rounded-[10px]" />
                    <div className="min-w-0 flex-1 space-y-2 pt-1">
                      <Skeleton
                        // Stryker disable next-line StringLiteral: the size of a grey bar, no layout in happy-dom
                        className={cn('h-3 max-w-full', width)}
                      />
                      <Skeleton className="h-2.5 w-32 max-w-full" />
                    </div>
                  </div>
                </td>
                <td className={TD}>
                  <Skeleton className="mt-1 h-3 w-[110px]" />
                </td>
                <td className={cn(TD, WIDE)}>
                  <Skeleton className="ml-auto mt-1 h-3 w-4" />
                </td>
                <td className={TD}>
                  <Skeleton className="ml-auto mt-1 h-3 w-[60px]" />
                </td>
                <td className={cn(TD, WIDE)}>
                  <Skeleton className="mt-1 h-3 w-[60px]" />
                </td>
                <td className={TD}>
                  <Skeleton className="mt-1 h-3 w-[70px]" />
                </td>
              </tr>
            ))
          : projects.map((project) => (
              <DeskRow
                key={project.id}
                project={project}
                viewer={viewer}
                reasonPending={reasonPending}
              />
            ))}
      </tbody>
    </table>
  )
}
