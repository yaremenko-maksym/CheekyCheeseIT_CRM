import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import {
  COLUMN,
  MyProjectPage,
  myProjectSearchSchema,
  TWO_COLUMNS,
} from '@/components/my-project/MyProjectPage'
import {
  MyHr,
  MyPayouts,
  MySalary,
  PersonaSenior,
  ProjectFacts,
} from '@/components/my-project/MyProjectBlocks'
import { ProjectCredentialsSection } from '@/components/projects/ProjectCredentialsSection'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { Skeleton } from '@/components/ui/skeleton'
import { useAuth } from '@/context/auth'
import { useRoleGuard } from '@/hooks/use-role-guard'
import { getInitialsBySpaceSplit } from '@/lib/initials'

export const Route = createFileRoute('/_authenticated/project')({
  validateSearch: (search) => myProjectSearchSchema.parse(search),
  component: MyProjectRoute,
})

/** Keyed by the account: nothing of the one who left meets the one who came. */
function MyProjectRoute() {
  const { user } = useAuth()
  const { denied } = useRoleGuard(['JUNIOR'])
  return denied || !user ? null : <MyProject key={user.id} />
}

const SKELETON = (
  <>
    <Skeleton className="h-15 w-full rounded-xl" />
    <div className={TWO_COLUMNS} data-testid="project-blocks-loading">
      <div className={COLUMN}>
        <Skeleton className="h-52 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
      </div>
      <div className={COLUMN}>
        <Skeleton className="h-28 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    </div>
  </>
)

/** The project as its JUNIOR knows it: no rate, no shares, no real name of the senior. */
function MyProject() {
  const { project: wanted } = Route.useSearch()
  const navigate = useNavigate()
  return (
    <MyProjectPage
      testId="junior-hub"
      notice="mine"
      title={<Trans>Мій проєкт</Trans>}
      wanted={wanted}
      skeleton={SKELETON}
      onPick={(project) => void navigate({ to: '/project', search: { project }, replace: true })}
    >
      {(project) => (
        <>
          <header data-testid="project-identity" className="flex items-start gap-3.5 pb-1">
            <ProjectLogo
              documentId={project.logoDocumentId}
              externalUrl={project.logoExternalUrl}
              companyName={project.companyName}
              fallback={getInitialsBySpaceSplit(project.companyName)}
              avatarClassName="size-14 shrink-0 rounded-[14px] border border-border bg-surface *:rounded-[inherit] *:bg-surface"
            />
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="text-[17px] font-medium leading-6">{project.name}</p>
              <p className="text-[13px] leading-[18px] text-muted-foreground">
                {project.companyName}
              </p>
            </div>
          </header>
          <div className={TWO_COLUMNS} data-testid="project-blocks">
            <div className={COLUMN}>
              <ProjectFacts project={project} />
              <PersonaSenior projectId={project.id} />
              <MyHr projectId={project.id} />
            </div>
            <div className={COLUMN}>
              <MySalary />
              <MyPayouts />
              {/* Another project is another block: a password shown for the first one is gone. */}
              <ProjectCredentialsSection
                key={project.id}
                projectId={project.id}
                canEdit={false}
                canAdd
              />
            </div>
          </div>
        </>
      )}
    </MyProjectPage>
  )
}
