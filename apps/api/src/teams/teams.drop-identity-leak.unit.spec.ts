/**
 * SR-L-2 (PR #1690): a SENIOR must not learn who the DROP is from a member's name, email or avatar
 * on any teams surface.
 *
 * The WHOLE serialized payload is searched, not the fields a mapper is known to mask. The fixture is
 * the real shape, a team `createDropTeam` named after its drop, so the one allowed exception below
 * is a live one.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'
import { makePassThroughEmitInTx } from '../notifications/__test-helpers__/notifications-stub'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
import type {
  CreateNotificationInput,
  NotificationsService,
} from '../notifications/notifications.service'
import { TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')

const DROP_NAME = 'Zyxomir Dropenko'
const TEAM_NAME = `Команда ${DROP_NAME}`
const TEAM_ID = 'team-1'
const NOW = new Date('2026-12-01T00:00:00.000Z')

const person = (id: string, role: Role, displayName: string) => ({
  id,
  role,
  displayName,
  // An address and an avatar that spell the name out: they identify the drop just as well.
  email: `${displayName}@x.test`,
  avatarUrl: `https://cdn.test/${displayName}.png`,
  avatarDocumentId: `doc ${displayName}`,
  phone: `phone ${displayName}`,
  telegram: `@${displayName}`,
  techStack: [],
  technicalRoles: [],
  archivedAt: null,
})
const DROP = person('drop-1', 'DROP', DROP_NAME)
const SENIOR_MEMBER = person('senior-1', 'SENIOR', 'Senior One')
const HR_MEMBER = person('hr-1', 'HR', 'Hr One')
const NEW_HR = person('hr-2', 'HR', 'Hr Two')

const as = (id: string, role: Role) => ({ id, role }) as SessionUser
const ADMIN = as('admin-1', 'ADMIN')
const SENIOR = as('senior-1', 'SENIOR')

/**
 * Owner decision 2026-12-18 (PR #1690): a SENIOR keeps seeing the team's name, the drop's name in
 * it included. It is the ONLY field left out of the search: `name` of a team, `teamName` of a
 * notification.
 */
const teamPayload = ({ name, ...rest }: { name: string }) => {
  expect(name).toBe(TEAM_NAME)
  return JSON.stringify(rest)
}
const notificationPayload = ({ data, ...rest }: CreateNotificationInput) => {
  const { teamName, ...otherData } = data as Record<string, unknown>
  expect(teamName).toBe(TEAM_NAME)
  return JSON.stringify({ ...rest, data: otherData })
}

function harness(type: 'DROP' | 'SENIOR', people: (typeof DROP)[], added?: typeof DROP) {
  const team = {
    id: TEAM_ID,
    name: TEAM_NAME,
    type,
    managerId: null,
    telegram: null,
    telegramChannel: null,
    notes: null,
    seniorSharePercentOverride: null,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    members: people.map((user) => ({
      id: `tm-${user.id}`,
      userId: user.id,
      joinedAt: NOW,
      leftAt: null,
      user,
    })),
  }
  const sent: CreateNotificationInput[] = []
  const notifications = {
    createManyInTx: async (_tx: unknown, inputs: CreateNotificationInput[]) =>
      void sent.push(...inputs),
    emitInTx: makePassThroughEmitInTx(),
  } as unknown as NotificationsService
  const tx = {
    insert: () => ({ values: async () => undefined }),
    // `lockJoiningUsers` reads by `where`, `lockDropOfTeam` by `innerJoin`.
    select: () => ({
      from: () => ({
        where: makeJoinLock().where,
        innerJoin: () => ({ where: () => ({ for: async () => [] }) }),
      }),
    }),
  }
  const db = {
    db: {
      query: {
        teams: { findMany: async () => [team], findFirst: async () => team },
        projects: { findMany: async () => [] },
        users: { findFirst: async () => added },
        teamMembers: { findFirst: async () => undefined },
      },
      transaction: async (cb: (t: unknown) => Promise<unknown>) => cb(tx),
    },
  } as never
  const service = new TeamsService(db, {} as never, { record: vi.fn() } as never, notifications)
  return { service, sent }
}

describe('a SENIOR gets no member data of the DROP from the teams module (SR-L-2)', () => {
  // A drop sits on his drop team, and may sit on a regular team too.
  describe.each(['DROP', 'SENIOR'] as const)('%s team', (type) => {
    const people = [DROP, SENIOR_MEMBER, HR_MEMBER]

    it('GET /teams: absent for a SENIOR of the team, present for an ADMIN', async () => {
      const { service } = harness(type, people)
      const forSenior = await service.findAll(SENIOR)
      expect(forSenior).toHaveLength(1)
      expect(teamPayload(forSenior[0]!)).not.toContain(DROP_NAME)
      const forAdmin = await service.findAll(ADMIN)
      expect(teamPayload(forAdmin[0]!)).toContain(DROP_NAME)
    })

    it('GET /teams/:id: absent for a SENIOR of the team, present for an ADMIN', async () => {
      const { service } = harness(type, people)
      expect(teamPayload(await service.findOne(TEAM_ID, SENIOR))).not.toContain(DROP_NAME)
      expect(teamPayload(await service.findOne(TEAM_ID, ADMIN))).toContain(DROP_NAME)
    })
  })

  it('notifications: an HR joining the drop team is announced to the SENIOR without the DROP', async () => {
    const { service, sent } = harness('DROP', [DROP, SENIOR_MEMBER], NEW_HR)
    await service.addMember(TEAM_ID, NEW_HR.id, ADMIN)
    const toSenior = sent.filter((n) => n.userId === SENIOR_MEMBER.id)
    expect(toSenior.map((n) => n.type)).toEqual(['TEAM_NEW_MEMBER'])
    expect(notificationPayload(toSenior[0]!)).not.toContain(DROP_NAME)
  })

  it('notifications: the DROP joining is named to an ADMIN and an HR member, never to the SENIOR', async () => {
    const adminMember = person('admin-2', 'ADMIN', 'Admin Two')
    const { service, sent } = harness('SENIOR', [SENIOR_MEMBER, HR_MEMBER, adminMember], DROP)
    await service.addMember(TEAM_ID, DROP.id, ADMIN)
    const named = sent.filter((n) => notificationPayload(n).includes(DROP_NAME))
    expect(named.map((n) => n.userId)).toEqual([HR_MEMBER.id, adminMember.id])
    expect(sent.map((n) => n.userId)).not.toContain(SENIOR_MEMBER.id)
  })
})
