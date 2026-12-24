import type { ProjectDto, ProjectMemberDto } from '@crm/shared'

/** One project of the list as the API sends it to an ADMIN; the id doubles as the company name. */
export function project(id: string, over: Partial<ProjectDto> = {}): ProjectDto {
  return {
    id,
    name: `${id} app`,
    companyName: id,
    domain: 'SaaS',
    logoDocumentId: null,
    logoExternalUrl: null,
    startDate: '2026-01-01T00:00:00.000Z',
    seniorId: 'senior-anna',
    seniorName: 'Anna Kit',
    managerId: null,
    dropId: null,
    dropName: null,
    dropSharePercent: null,
    rate: 1000,
    currency: 'USD',
    seniorSharePercentOverride: null,
    seniorSharePercentDefault: 26,
    members: [],
    techStack: null,
    teamSize: null,
    benefits: null,
    paymentType: null,
    salaryReview: null,
    corpTech: null,
    notesGeneral: null,
    status: 'ACTIVE',
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

export function member(name: string, over: Partial<ProjectMemberDto> = {}): ProjectMemberDto {
  return {
    id: `member-${name}`,
    userId: `user-${name}`,
    displayName: name,
    email: `${name.toLowerCase()}@x.io`,
    avatarUrl: null,
    avatarDocumentId: null,
    role: 'JUNIOR',
    joinedAt: '2026-01-01T00:00:00.000Z',
    leftAt: null,
    ...over,
  }
}
