import type { ProjectDetailDto, ProjectMemberDto, Role } from '@crm/shared'

export interface TeamPerson {
  key: string
  /** `undefined` when the API keeps the profile of this person from the viewer. */
  userId: string | undefined
  displayName: string
  avatarUrl: string | null
  role: Extract<Role, 'SENIOR' | 'DROP' | 'HR' | 'JUNIOR'>
  /** The membership an ADMIN may end. A senior, a drop and a team HR hold none. */
  member?: ProjectMemberDto
}

export interface ProjectTeam {
  current: TeamPerson[]
  /** Some HR of the list come from the senior's current team, not from this project. */
  hasTeamHr: boolean
  hasSenior: boolean
  hasJunior: boolean
  left: ProjectMemberDto[]
}

const person = (member: ProjectMemberDto, role: TeamPerson['role']): TeamPerson => ({
  key: member.id,
  userId: member.userId,
  displayName: member.displayName,
  avatarUrl: member.avatarUrl,
  role,
  member,
})

/**
 * Everyone on the project, one row a person: senior, drop, HR, juniors. HR are those added to the
 * project and those of the senior's current team (`effectiveTeam`, worked out by the API for every
 * read). A SENIOR never gets a drop or a junior and a JUNIOR never gets a drop: the API leaves them
 * out, and this is the second lock.
 */
export function projectTeam(project: ProjectDetailDto, viewerRole: Role | undefined): ProjectTeam {
  const effective = project.effectiveTeam
  const seesJuniors = viewerRole !== 'SENIOR'
  const seesDrop = viewerRole !== 'SENIOR' && viewerRole !== 'JUNIOR'
  const active = project.members.filter((m) => m.leftAt === null)

  const senior: TeamPerson[] = effective?.senior
    ? [
        {
          key: `senior-${effective.senior.id}`,
          // An admin who leads a project: the viewer may read the name, not the profile.
          userId: effective.senior.profileNavigable === false ? undefined : effective.senior.id,
          displayName: effective.senior.displayName,
          avatarUrl: effective.senior.avatarUrl,
          role: 'SENIOR',
        },
      ]
    : project.seniorName !== null
      ? [
          {
            key: 'senior',
            userId: project.seniorId ?? undefined,
            displayName: project.seniorName,
            avatarUrl: null,
            role: 'SENIOR',
          },
        ]
      : []
  const drop: TeamPerson[] =
    effective?.drop && seesDrop
      ? [
          {
            key: `drop-${effective.drop.id}`,
            userId: effective.drop.id,
            displayName: effective.drop.displayName,
            avatarUrl: effective.drop.avatarUrl,
            role: 'DROP',
          },
        ]
      : []
  const ownHr = active.filter((m) => m.role === 'HR')
  const teamHr = (effective?.hrs ?? []).filter((hr) => !ownHr.some((m) => m.userId === hr.userId))
  const juniors = seesJuniors
    ? active.filter((m) => m.role === 'JUNIOR').map((m) => person(m, 'JUNIOR'))
    : []

  return {
    current: [
      ...senior,
      ...drop,
      ...ownHr.map((m) => person(m, 'HR')),
      ...teamHr.map((hr): TeamPerson => ({
        key: `team-hr-${hr.id}`,
        userId: hr.userId,
        displayName: hr.displayName,
        avatarUrl: hr.avatarUrl,
        role: 'HR',
      })),
      ...juniors,
    ],
    hasTeamHr: teamHr.length > 0,
    hasSenior: senior.length > 0,
    hasJunior: juniors.length > 0,
    left: project.members.filter((m) => m.leftAt !== null && (seesJuniors || m.role !== 'JUNIOR')),
  }
}
