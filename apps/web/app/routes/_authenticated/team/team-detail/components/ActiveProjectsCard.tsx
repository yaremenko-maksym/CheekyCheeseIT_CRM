import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { Trans } from '@lingui/react/macro'
import type { ProjectDto, Role, TeamDto } from '@crm/shared'
import { ProjectLogo } from '@/components/projects/ProjectLogo'
import { SectionEmpty } from '@/components/user-profile/ProfileStates'
import { RecordList, RecordSection, ROW_LINK } from '@/components/user-profile/RecordSection'
import { cn } from '@/lib/utils'
import { TEAM_ROW } from './MembersCard'

/** The active projects of the team, one row each: the project, the company, the junior. */
export function ActiveProjectsCard({
  visibleProjects,
  viewerRole,
  members,
}: {
  visibleProjects: ProjectDto[]
  viewerRole: Role | undefined
  members: TeamDto['members']
}) {
  return (
    <RecordSection title={<Trans>Активні проєкти</Trans>} testId="team-projects">
      {visibleProjects.length === 0 ? (
        <SectionEmpty>
          <Trans>Немає активних проєктів</Trans>
        </SectionEmpty>
      ) : (
        <RecordList>
          {visibleProjects.map((project) => {
            const assigned = project.members?.find((m) => m.role === 'JUNIOR' && m.leftAt === null)
            // RBAC rule #1: a SENIOR sees that there is a junior, not who it is.
            const hidden = viewerRole === 'SENIOR'
            const junior =
              assigned && !hidden ? members.find((m) => m.userId === assigned.userId) : undefined
            return (
              <li key={project.id} data-list-row className="flex">
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: project.id }}
                  // Stryker disable next-line StringLiteral: layout only; happy-dom computes no layout
                  className={cn(ROW_LINK, TEAM_ROW, 'grid-cols-[36px_minmax(0,1fr)_16px]')}
                >
                  <ProjectLogo
                    documentId={project.logoDocumentId}
                    externalUrl={project.logoExternalUrl}
                    companyName={project.companyName}
                    fallback={project.companyName.slice(0, 2).toUpperCase()}
                    avatarClassName="size-9 rounded-[10px] [&_[data-slot=avatar-fallback]]:rounded-[10px] [&_[data-slot=avatar-fallback]]:bg-primary/15 [&_[data-slot=avatar-fallback]]:text-[13px] [&_[data-slot=avatar-fallback]]:text-primary"
                  />
                  <span className="block min-w-0 [overflow-wrap:anywhere]">
                    <span className="block text-base leading-6 font-medium text-foreground">
                      {project.name}
                    </span>
                    <span className="block">{project.companyName}</span>
                    {junior ? (
                      <span data-testid="project-junior-slot" className="block">
                        {junior.displayName}
                      </span>
                    ) : assigned && hidden ? (
                      <span className="block">
                        <Trans>Джуніора призначено</Trans>
                      </span>
                    ) : (
                      <span className="block text-amber-500">
                        <Trans>Джуніора не призначено</Trans>
                      </span>
                    )}
                  </span>
                  <ChevronRight aria-hidden className="mt-1 size-4" />
                </Link>
              </li>
            )
          })}
        </RecordList>
      )}
    </RecordSection>
  )
}
