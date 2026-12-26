import { useRef, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { BriefcaseBusiness } from 'lucide-react'
import { z } from 'zod'
import type { ProjectDto } from '@crm/shared'
import { Button } from '@/components/ui/button'
import { useFocusOnLeave } from '@/hooks/use-focus-on-leave'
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
export const TWO_COLUMNS = 'grid grid-cols-1 items-start gap-3 min-[90rem]:grid-cols-2'

const HEADING_ID = 'my-project-heading'

/** The address names a project that is not in the list: nothing opens by itself. */
function Unavailable({
  projects,
  inert,
  onPick,
}: {
  projects: ProjectDto[]
  inert: boolean | undefined
  onPick: (projectId: string) => void
}) {
  const place = useRef<HTMLDivElement>(null)
  useFocusOnLeave(place, HEADING_ID)
  return (
    <div ref={place} inert={inert}>
      <StateBlock
        icon={BriefcaseBusiness}
        testId="my-project-unavailable"
        title={<Trans>Цей проєкт недоступний</Trans>}
        text={<Trans>Відкрийте один зі своїх проєктів.</Trans>}
      >
        <div className="mt-4 flex w-full max-w-80 flex-col gap-2">
          {projects.map((project) => (
            <Button
              key={project.id}
              type="button"
              variant="secondary"
              className="h-auto min-h-11 whitespace-normal wrap-anywhere"
              onClick={() => onPick(project.id)}
            >
              {project.companyName}
            </Button>
          ))}
        </div>
      </StateBlock>
    </div>
  )
}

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
  skeleton,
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
  /** The blocks of the page before the project is known, in the places they will take. */
  skeleton: ReactNode
  children: (project: ProjectDto) => ReactNode
}) {
  const { t } = useLingui()
  const online = useOnline()
  const query = useJuniorProjects()
  const projects = query.data
  const project = wanted === undefined ? projects?.[0] : projects?.find((p) => p.id === wanted)
  // Another try after a failed first load keeps the failure on the screen, with its button busy.
  // A list from before may not know the project of the address yet: the page waits for the new one.
  const { pending, showSkeleton } = useRoutePending(
    query.errorUpdateCount === 0 &&
      (query.isLoading || (!project && query.isFetching && !query.isFetchedAfterMount)),
  )
  const retry = () => void query.refetch()

  const content = () => {
    if (pending) {
      return showSkeleton ? (
        <div role="status" aria-label={t`Завантаження проєкту`} className={COLUMN}>
          {skeleton}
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
        ) : projects.length > 0 ? (
          <Unavailable projects={projects} inert={formOpen} onPick={onPick} />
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
        <h1
          id={HEADING_ID}
          tabIndex={-1}
          className="text-[28px] font-bold leading-9 outline-none sm:sr-only"
        >
          {title}
        </h1>
        {content()}
      </div>
    </div>
  )
}
