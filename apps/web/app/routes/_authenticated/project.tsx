import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { Trans } from '@lingui/react/macro'
import {
  COLUMN,
  MyProjectPage,
  myProjectSearchSchema,
  TWO_COLUMNS,
} from '@/components/my-project/MyProjectPage'
import { BarCard } from '@/components/my-project/BarCard'
import {
  BarRow,
  CONTACT_BAR,
  MyHr,
  MyPayouts,
  MySalary,
  PayoutBars,
  PersonaSenior,
  personSkeleton,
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

/** One card for each block below, in the same order and as high as the block is with the usual data. */
const SKELETON = (
  <>
    <div className="flex h-15 items-start gap-3.5">
      <Skeleton className="size-14 shrink-0 rounded-[14px]" />
      <div className="min-w-0 flex-1 space-y-2 pt-1">
        <Skeleton className="h-4 w-52 max-w-full" />
        <Skeleton className="h-3 w-28" />
      </div>
    </div>
    <div className={TWO_COLUMNS} data-testid="project-blocks-loading">
      <div className={COLUMN}>
        <BarCard testId="bar-facts">
          {/* The company: under its label on the narrowest phones. */}
          <BarRow className="h-[41.5px] max-[375px]:h-[65.5px]" />
          {[1, 2, 3].map((row) => (
            <BarRow key={row} className="h-[41.5px]" />
          ))}
        </BarCard>
        <BarCard testId="bar-persona">{personSkeleton}</BarCard>
        <BarCard testId="bar-hr">
          {personSkeleton}
          <BarRow className={CONTACT_BAR} />
          <BarRow className={CONTACT_BAR} />
        </BarCard>
      </div>
      <div className={COLUMN}>
        <BarCard testId="bar-salary">
          <BarRow className="h-[66px]" />
        </BarCard>
        <BarCard testId="bar-payouts">
          <PayoutBars />
        </BarCard>
        <BarCard testId="bar-passwords">
          <BarRow className="h-[60.5px]" />
          <BarRow className="h-[60.5px]" />
        </BarCard>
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
