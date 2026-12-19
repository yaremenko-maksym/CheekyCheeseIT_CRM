/**
 * Backlog 163 (owner decision): a DROP viewer must not receive a project's `rate`,
 * `notesGeneral` or `members[].email` from `GET /projects`.
 *
 * Runs through the real `ProjectsService.findAll` (the method `GET /projects` calls) with the
 * real access/read collaborators; only the database is a stub. The DROP-scope filter, the
 * team-overrides load and `mapProjectToDto` all execute as in production. A SENIOR viewer of
 * the same project is the control that the masking is DROP-specific.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { ProjectsService } from './projects.service'

const D = new Date('2026-01-01T00:00:00.000Z')
const SENIOR_ID = 'sen-uuid-0001'
const DROP_ID = 'drop-uuid-0001'

function viewer(id: string, role: SessionUser['role']): SessionUser {
  return {
    id,
    role,
    email: `${id}@x.test`,
    displayName: id,
    avatarUrl: null,
    seniorSharePercent: 0,
    legalFullName: null,
  } as SessionUser
}

const project = {
  id: 'proj-1',
  name: 'Proj',
  companyName: 'Acme',
  domain: 'acme.io',
  logoDocumentId: null,
  logoExternalUrl: null,
  startDate: D,
  seniorId: SENIOR_ID,
  dropId: DROP_ID,
  managerId: null,
  rate: 5000,
  currency: 'USDT',
  seniorSharePercentOverride: null,
  dropSharePercentOverride: null,
  techStack: null,
  teamSize: null,
  benefits: null,
  paymentType: null,
  salaryReview: null,
  corpTech: null,
  notesGeneral: 'internal note',
  status: 'ACTIVE',
  archivedAt: null,
  createdAt: D,
  updatedAt: D,
  senior: {
    id: SENIOR_ID,
    role: 'SENIOR',
    displayName: 'Senior',
    email: 'senior@x.test',
    seniorSharePercent: 40,
  },
  drop: { id: DROP_ID, role: 'DROP', displayName: 'Drop', dropSharePercent: 5 },
  legend: null,
  members: [
    {
      id: 'm1',
      userId: 'hr-uuid-0001',
      joinedAt: D,
      leftAt: null,
      user: {
        role: 'HR',
        displayName: 'Hr Person',
        email: 'hr@x.test',
        avatarUrl: null,
        avatarDocumentId: null,
      },
    },
  ],
}

function buildService() {
  const db = {
    db: {
      query: {
        projects: { findMany: async () => [{ ...project }] },
        // SENIOR scope looks up a drop-team; none here, so only owned projects remain.
        teamMembers: { findFirst: async () => null, findMany: async () => [] },
      },
    },
  }
  const approvals = {
    listSubjectIdsForApprover: vi.fn(async () => new Set<string>()),
    getRejectionReasons: vi.fn(async () => new Map()),
    getPendingApproverIds: vi.fn(async () => new Map()),
  }
  return new ProjectsService(
    db as never,
    {} as never,
    {} as never,
    new HrAccessService(db as never),
    approvals as never,
    makeNotificationsStub(),
  )
}

describe('GET /projects as DROP (backlog 163)', () => {
  it('DROP gets no rate, no notesGeneral, no member email for its own project', async () => {
    const [dto] = await buildService().findAll(viewer(DROP_ID, 'DROP'))
    expect(dto, 'DROP must see its own project').toBeDefined()
    expect(dto!.rate).toBeNull()
    expect(dto!.notesGeneral).toBeNull()
    expect(dto!.members.map((m) => m.email)).toEqual([''])
    // Not over-masked: the DROP's own widgets still get their data.
    expect(dto!.dropId).toBe(DROP_ID)
    expect(dto!.currency).toBe('USDT')
    expect(dto!.members[0]!.displayName).toBe('Hr Person')
  })

  it('SENIOR on the same project still gets rate, notesGeneral and member email', async () => {
    const [dto] = await buildService().findAll(viewer(SENIOR_ID, 'SENIOR'))
    expect(dto!.rate).toBe(5000)
    expect(dto!.notesGeneral).toBe('internal note')
    expect(dto!.members[0]!.email).toBe('hr@x.test')
  })
})
