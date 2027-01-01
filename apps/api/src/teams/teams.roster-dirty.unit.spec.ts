import type { SessionUser } from '@crm/shared'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { projects, teamMembers, users } from '../database/schema'
import { markSeniorsDirty } from '../job-sourcing/dirty-producers'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { TeamsService } from './teams.service'

// r5 4.6 S5 (CR-M-6): the producer is inert here; its own behaviour is proven in its own specs.
vi.mock('../job-sourcing/dirty-producers')

/**
 * r5 Task 4.6 S5 fix round 2 (CR-M-6): the two DROP-team roster hooks of `TeamsService` that no
 * unit spec drove — the senior detach in `archiveDropTeam` and the senior swap in `rotateSenior` —
 * against a queue-driven mock, so the mutation gate covers them (the real-DB proof of
 * `rotateSenior` is `dirty-producers.services.integration.spec.ts`).
 */
const admin = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const TEAM = { id: 'team-1', name: 'D', type: 'DROP', archivedAt: null }
/**
 * `rotateSenior`'s first reads (SR-M-3, SR-L-4, PR #1620): the team, the new senior and his teams
 * unlocked, then the users rows of the session user and the senior locked before the team row (SR-L-1).
 */
const SENIOR = [{ role: 'SENIOR', archivedAt: null }]
const ACTOR = [{ role: 'ADMIN', archivedAt: null }]
const ROTATE_READS = [[TEAM], SENIOR, [], ACTOR, SENIOR, [TEAM]]

/** A handle whose every select resolves to the next queued result; writes resolve to `written`. */
function handle(selects: unknown[][], written: unknown[] = [TEAM]) {
  const queue = [...selects]
  const writes: string[] = []
  // Every select's table, lock mode and where clause, in call order.
  const reads: Array<{ fields?: unknown; from?: string; lock?: string; where?: SQL }> = []
  // Every update's table, where clause and returned columns, in call order.
  const updates: typeof reads = []
  const chain = (result: () => unknown, read?: (typeof reads)[number]): Record<string, unknown> => {
    const c: Record<string, unknown> = {}
    for (const m of ['innerJoin', 'limit', 'orderBy', 'set', 'values']) c[m] = () => c
    c['from'] = (t: unknown) => (read && (read.from = tableName(t)), c)
    c['for'] = (lock: string) => (read && (read.lock = lock), c)
    c['where'] = (w: SQL) => (read && (read.where = w), c)
    c['returning'] = (fields?: unknown) => {
      if (read) read.fields = fields
      return Promise.resolve(result())
    }
    c['then'] = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve(result()).then(ok, ko)
    return c
  }
  const h: Record<string, unknown> = {
    select: (fields?: unknown) => {
      const read = { fields }
      reads.push(read)
      return chain(() => queue.shift() ?? [], read)
    },
    update: (t: unknown) => {
      const update = { from: tableName(t) }
      updates.push(update)
      writes.push(`update:${update.from}`)
      return chain(() => written, update)
    },
    insert: (t: unknown) => (writes.push(`insert:${tableName(t)}`), chain(() => [TEAM])),
  }
  h['transaction'] = (cb: (t: unknown) => unknown) => cb(h)
  return { h, writes, reads, updates }
}

const tableName = (t: unknown) =>
  String((t as Record<symbol, unknown>)[Symbol.for('drizzle:Name')] ?? '?')

function service(h: unknown, audit = { record: vi.fn().mockResolvedValue(undefined) }) {
  const users = { cancelShareProposalsInTx: vi.fn() }
  return new TeamsService(
    { db: h } as never,
    users as never,
    audit as never,
    makeNotificationsStub(),
  )
}

describe('TeamsService DROP-team roster hooks (S5)', () => {
  beforeEach(() => {
    vi.mocked(markSeniorsDirty).mockClear()
  })

  it('archiveDropTeam marks the detached senior dirty on the caller transaction', async () => {
    const { h, writes } = handle([[], [TEAM], [], [{ id: 'tm-1', userId: 'sn-1' }]])
    await expect(service(h).archiveDropTeam('team-1', h as never)).resolves.toEqual({
      archivedProjects: 0,
    })
    expect(vi.mocked(markSeniorsDirty).mock.calls).toEqual([[h, ['sn-1'], 'senior.team']])
    expect(writes).toEqual(['update:team_members', 'update:teams'])
  })

  // SR-M-3 (security review of PR #1690): a drop team can hold several active seniors (an HR made a
  // SENIOR while on it). Each one leaves, with an audit row and a dirty mark of his own.
  const TWO_SENIORS = [
    { id: 'tm-1', userId: 'sn-1' },
    { id: 'tm-2', userId: 'sn-2' },
  ]
  const removed = (userId: string) => ({
    actorId: null,
    targetId: 'team-1',
    action: 'team_member_removed',
    changes: {
      userId: { before: userId, after: null },
      role: { before: 'SENIOR', after: null },
    },
  })

  it('archiveDropTeam detaches EVERY active senior: one write, one audit row and one mark each', async () => {
    const { h, writes } = handle([[], [TEAM], [], TWO_SENIORS])
    const audit = { record: vi.fn().mockResolvedValue(undefined) }
    await expect(service(h, audit).archiveDropTeam('team-1', h as never)).resolves.toEqual({
      archivedProjects: 0,
    })
    expect(writes).toEqual(['update:team_members', 'update:team_members', 'update:teams'])
    expect(audit.record.mock.calls).toEqual([
      [removed('sn-1'), h],
      [removed('sn-2'), h],
    ])
    expect(vi.mocked(markSeniorsDirty).mock.calls).toEqual([[h, ['sn-1', 'sn-2'], 'senior.team']])
  })

  it('rotateSenior detaches EVERY active senior of the team before the new one joins', async () => {
    const { h, writes } = handle([...ROTATE_READS, [], TWO_SENIORS])
    const audit = { record: vi.fn().mockResolvedValue(undefined) }
    await service(h, audit).rotateSenior('team-1', 'new-1', admin)
    expect(writes).toEqual([
      'update:team_members',
      'update:team_members',
      'insert:team_members',
      'update:teams',
    ])
    expect(audit.record.mock.calls.slice(0, 2)).toEqual([
      [{ ...removed('sn-1'), actorId: 'admin-1' }, h],
      [{ ...removed('sn-2'), actorId: 'admin-1' }, h],
    ])
    expect(vi.mocked(markSeniorsDirty).mock.calls).toEqual([
      [h, ['sn-1', 'sn-2', 'new-1'], 'senior.team'],
    ])
  })

  // R9-M-1: every row write of the drop cascade comes before the senior's advisory lock, so every
  // path is rows -> lock (a concurrent senior archive locks the same projects in that order).
  it('archiveDropTeam marks the senior dirty only after every row write (rows, then the lock)', async () => {
    const { h, writes } = handle(
      [
        [{ id: 'd-1' }],
        [{ id: 'p-1' }],
        [TEAM],
        [{ userId: 'd-1' }],
        [{ id: 'tm-1', userId: 'sn-1' }],
      ],
      [{ id: 'p-1' }],
    )
    vi.mocked(markSeniorsDirty).mockImplementationOnce(async () => {
      writes.push('mark')
      return 1
    })
    await service(h).archiveDropTeam('team-1', h as never)
    expect(writes).toEqual([
      'update:team_members',
      'update:projects',
      'update:users',
      'update:teams',
      'mark',
    ])
  })

  // R10-L-3: the archive route id may be an uppercase uuid while the stored drop id is lowercase; the
  // expected id is compared in lowercase, so the same drop archives instead of answering 409.
  it('archiveDropTeam accepts an uppercase expectedDropId of the same drop', async () => {
    const { h } = handle([[{ id: 'd-1' }], [], [TEAM], [{ userId: 'd-1' }], []], [])
    await expect(service(h).archiveDropTeam('team-1', h as never, 'D-1')).resolves.toEqual({
      archivedProjects: 0,
    })
  })

  // Round 5 on PR #1559 (SO-R4-3 / SR-R5-L-1): the drop's user row is locked before the team row,
  // the order `archiveDrop` and the drop guard of `addTeamMember` take; the projects are written after.
  it('archiveDropTeam locks the active drop user row first, then the team row', async () => {
    const { h, reads, updates } = handle(
      [[{ id: 'd-1' }], [], [TEAM], [{ userId: 'd-1', role: 'DROP' }], []],
      [],
    )
    await expect(service(h).archiveDropTeam('team-1', h as never)).resolves.toMatchObject({
      archivedProjects: 0,
    })
    expect(reads.map((r) => `${r.from}:${r.lock ?? '-'}`)).toEqual([
      'users:update',
      'projects:-', // the live projects whose pending share proposals end, before the team row
      'teams:update',
      'team_members:-',
      'team_members:-',
    ])
    // The same projects are read for the cancel and archived, and compared by id.
    for (const query of [reads[1]!, updates[0]!]) {
      expect(query).toMatchObject({ from: 'projects', fields: { id: projects.id } })
      expect(new PgDialect().sqlToQuery(query.where!)).toMatchObject({
        sql: '("projects"."drop_id" = $1 and "projects"."archived_at" is null)',
        params: ['d-1'],
      })
    }
    // One column is enough to lock the row; an empty projection would be invalid SQL.
    expect(reads[0]!.fields).toEqual({ id: users.id })
    // Round 6 (SO-R5-3): the drop read names the member's user id, the value matched to the lock.
    expect(reads[3]!.fields).toEqual({ userId: teamMembers.userId })
    const q = new PgDialect().sqlToQuery(reads[0]!.where!)
    expect(q).toEqual({
      sql: '("users"."role" = $1 and "users"."id" in (select "team_members"."user_id" from "team_members" where "team_members"."team_id" = $2 and "team_members"."left_at" is null))',
      params: ['DROP', 'team-1'],
      typings: expect.anything(),
    })
  })

  // Round 6 on PR #1559 (SO-R5-3/4): the drop the cascade acts on is the one locked first, the only
  // active one, and the one the caller archives; otherwise nothing is written.
  it.each([
    [
      'the drop read is not among the rows locked first',
      [],
      undefined,
      409,
      'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
    ],
    [
      'another drop is locked, not the one read',
      [{ id: 'd-9' }],
      undefined,
      409,
      'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
    ],
    [
      'the drop is not the one the caller archives',
      [{ id: 'd-1' }],
      'd-2',
      409,
      'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
    ],
    [
      'a second locked drop has left the team since',
      [{ id: 'd-1' }, { id: 'd-2' }],
      'd-1',
      409,
      'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
    ],
  ])('archiveDropTeam refuses when %s', async (_l, locked, expected, status, code) => {
    const { h, writes } = handle([locked, ...locked.map(() => []), [TEAM], [{ userId: 'd-1' }], []])
    await expect(service(h).archiveDropTeam('team-1', h as never, expected)).rejects.toMatchObject({
      status,
      response: { code },
    })
    expect(writes).toEqual([])
  })

  it('archiveDropTeam refuses when the only locked drop has left the team since: 409, nothing written', async () => {
    const { h, writes } = handle([[{ id: 'd-1' }], [], [TEAM], [], []])
    await expect(service(h).archiveDropTeam('team-1', h as never)).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
    expect(writes).toEqual([])
  })

  it('archiveDropTeam refuses a team with two active drops (legacy data): 400, nothing written', async () => {
    const { h, writes } = handle([
      [{ id: 'd-1' }, { id: 'd-2' }],
      [],
      [],
      [TEAM],
      [{ userId: 'd-1' }, { userId: 'd-2' }],
      [],
    ])
    await expect(service(h).archiveDropTeam('team-1', h as never, 'd-1')).rejects.toMatchObject({
      status: 400,
      response: { code: 'TEAM_ALREADY_HAS_DROP' },
    })
    expect(writes).toEqual([])
  })

  it('archiveDropTeam with the expected locked drop, or with no drop and none expected: archived', async () => {
    const one = handle([[{ id: 'd-1' }], [], [TEAM], [{ userId: 'd-1' }], []], [])
    await service(one.h).archiveDropTeam('team-1', one.h as never, 'd-1')
    expect(one.writes.at(-1)).toBe('update:teams')
    const none = handle([[], [TEAM], [], []])
    await service(none.h).archiveDropTeam('team-1', none.h as never)
    expect(none.writes).toEqual(['update:teams'])
  })

  it('archiveDropTeam without a senior marks nobody', async () => {
    const { h } = handle([[], [TEAM], [], []])
    await expect(service(h).archiveDropTeam('team-1', h as never)).resolves.toMatchObject({})
    expect(vi.mocked(markSeniorsDirty).mock.calls).toEqual([[h, [], 'senior.team']])
  })

  it('rotateSenior marks BOTH seniors dirty in one call on its transaction', async () => {
    const { h, writes } = handle([...ROTATE_READS, [], [{ id: 'tm-1', userId: 'old-1' }]])
    await expect(service(h).rotateSenior('team-1', 'new-1', admin)).resolves.toMatchObject(TEAM)
    expect(vi.mocked(markSeniorsDirty).mock.calls).toEqual([[h, ['old-1', 'new-1'], 'senior.team']])
    expect(writes).toEqual(['update:team_members', 'insert:team_members', 'update:teams'])
  })

  // Review round 7 on PR #1559 (SR-R7-L-1): the team row before the seniors' advisory locks, the
  // order `archiveDropTeam` takes them in, so the two cannot deadlock on one drop team.
  it('rotateSenior writes the team row before it marks the seniors dirty', async () => {
    const { h, writes } = handle([...ROTATE_READS, [], []])
    vi.mocked(markSeniorsDirty).mockImplementationOnce(async () => {
      writes.push('dirty')
      return 1
    })
    await service(h).rotateSenior('team-1', 'new-1', admin)
    expect(writes.slice(-2)).toEqual(['update:teams', 'dirty'])
  })

  it('rotateSenior into a team with no current senior marks only the new one', async () => {
    const { h } = handle([...ROTATE_READS, [], []])
    await service(h).rotateSenior('team-1', 'new-1', admin)
    expect(vi.mocked(markSeniorsDirty).mock.calls).toEqual([[h, ['new-1'], 'senior.team']])
  })
})
