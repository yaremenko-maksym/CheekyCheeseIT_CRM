import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { BriefcaseBusiness } from 'lucide-react'
import { z } from 'zod'
import type { ProjectDto } from '@crm/shared'
import { Skeleton } from '@/components/ui/skeleton'
import { useJuniorProjects } from '@/hooks/use-junior-projects'
import { useOnline } from '@/hooks/use-online'
import { useRoutePending } from '@/hooks/use-route-pending'
import { cn } from '@/lib/utils'
import { DOCK_ROOM } from '@/routes/_authenticated/projects/components/ProjectFormPanel'
import {
  ProjectsNotice,
  StateBlock,
} from '@/routes/_authenticated/projects/components/ProjectsState'
import { ProjectLoadError } from '@/routes/_authenticated/projects/ProjectNotFound'
import { ProjectPicker } from './ProjectPicker'

/** `/project` and `/legend` speak of the same project: the choice goes along in the address. */
export const myProjectSearchSchema = z.object({ project: z.string().optional().catch(undefined) })

// Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
export const COLUMN = 'flex min-w-0 flex-col gap-3'

/**
 * The frame of the two pages a JUNIOR has for a project: which one, and what to say when there is
 * none, no answer or no connection. The content is drawn for the chosen project only.
 */
export function MyProjectPage({
  title,
  testId,
  notice,
  wanted,
  onPick,
  formOpen,
  children,
}: {
  title: ReactNode
  testId: string
  /** What the notices of the page speak of: only one of the two pages has passwords. */
  notice: 'mine' | 'project'
  wanted: string | undefined
  onPick: (projectId: string) => void
  /** A form of the chosen project is open: the page makes room and keeps the project. */
  formOpen?: boolean | undefined
  children: (project: ProjectDto) => ReactNode
}) {
  const { t } = useLingui()
  const online = useOnline()
  const query = useJuniorProjects()
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  const { pending, showSkeleton } = useRoutePending(query.isLoading && query.errorUpdateCount === 0)
  const retry = () => void query.refetch()

  const projects = query.data
  const project = projects?.find((p) => p.id === wanted) ?? projects?.[0]

  const content = () => {
    if (pending) {
      return showSkeleton ? (
        <div role="status" aria-label={t`Завантаження проєкту`} className={COLUMN}>
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-52 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      ) : null
    }
    if (!projects) {
      return <ProjectLoadError online={online} busy={query.isFetching} onRetry={retry} />
    }
    return (
      <>
        <ProjectsNotice
          of={notice}
          online={online}
          failed={query.isError}
          busy={query.isFetching}
          onRetry={retry}
        />
        {project ? (
          <>
            <div inert={formOpen} className="empty:hidden">
              <ProjectPicker projects={projects} value={project.id} onChange={onPick} />
            </div>
            {children(project)}
          </>
        ) : (
          <StateBlock
            icon={BriefcaseBusiness}
            testId="my-project-none"
            title={<Trans>Вас ще не додали до проєкту</Trans>}
            text={<Trans>Зв’яжіться з вашим HR, щоб він додав вас до проєкту.</Trans>}
          />
        )}
      </>
    )
  }

  return (
    <div
      className="h-full min-h-0 overflow-y-auto"
      data-testid={testId}
      aria-busy={pending || undefined}
    >
      <div
        data-testid={`${testId}-column`}
        className={cn(
          COLUMN,
          // In rem as `lg` is: a px variant sorts before it and would lose to it.
          // Stryker disable next-line StringLiteral: happy-dom computes no layout; the E2E measures it
          'max-w-[680px] px-4 pb-6 pt-3 lg:max-w-[760px] lg:pt-5 min-[90rem]:max-w-none',
          formOpen && DOCK_ROOM,
        )}
      >
        <h1 className="text-[28px] font-bold leading-9 sm:sr-only">{title}</h1>
        {content()}
      </div>
    </div>
  )
}
