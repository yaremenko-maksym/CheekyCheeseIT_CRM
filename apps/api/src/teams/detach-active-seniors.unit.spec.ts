import type { SQL } from 'drizzle-orm'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { detachActiveSeniors } from './team-membership.util'

// SR-M-3 of #1690 on a recorded handle; the same over a real DB is in
// `senior-one-team-race.realdb.integration.spec.ts`.
const compile = (cond: SQL) => {
  const { sql, params } = new PgDialect().sqlToQuery(cond)
  return { sql, params }
}

describe('detachActiveSeniors', () => {
  it('closes every active SENIOR membership of the team, one audit row each', async () => {
    const leftAt = new Date('2026-12-19T10:00:00Z')
    const read = vi.fn()
    const write = vi.fn()
    const record = vi.fn(async () => undefined)
    const handle = {
      // Answers what the projection asks for, like the DB does.
      select: (fields: Record<string, { name: string }>) => ({
        from: () => ({
          innerJoin: () => ({
            where: async (cond: SQL) => {
              read(compile(cond))
              return [
                { id: 'm1', user_id: 's1' },
                { id: 'm2', user_id: 's2' },
              ].map((row: Record<string, string>) =>
                Object.fromEntries(Object.entries(fields).map(([k, c]) => [k, row[c.name]])),
              )
            },
          }),
        }),
      }),
      update: (table: never) => ({
        set: (values: unknown) => ({
          where: async (cond: SQL) => write(getTableName(table), values, compile(cond)),
        }),
      }),
    }

    const left = await detachActiveSeniors(handle as never, { record } as never, 't1', 'a1', leftAt)

    expect(left).toEqual(['s1', 's2'])
    expect(read.mock.calls).toEqual([
      [
        {
          sql: '("team_members"."team_id" = $1 and "users"."role" = $2 and "team_members"."left_at" is null)',
          params: ['t1', 'SENIOR'],
        },
      ],
    ])
    expect(write.mock.calls).toEqual(
      ['m1', 'm2'].map((id) => [
        'team_members',
        { leftAt },
        { sql: '"team_members"."id" = $1', params: [id] },
      ]),
    )
    expect(record.mock.calls).toEqual(
      ['s1', 's2'].map((id) => [
        {
          actorId: 'a1',
          targetId: 't1',
          action: 'team_member_removed',
          changes: {
            userId: { before: id, after: null },
            role: { before: 'SENIOR', after: null },
          },
        },
        handle,
      ]),
    )
  })
})
