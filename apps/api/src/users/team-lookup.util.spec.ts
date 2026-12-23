/**
 * Review round 3 on PR #1559 (SO-R2-3..6): each team lookup is pinned as rendered SQL — which rows
 * it admits, how it orders them, that it takes one — so the mutation gate sees every predicate.
 * The real-Postgres behaviour is proven in users.team-lookups.integration.spec.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { dropTeamIdOf, seniorEditTeamId, seniorRegularTeamId } from './team-lookup.util'

const dialect = new PgDialect()
const render = (s: SQL) => {
  const q = dialect.sqlToQuery(s)
  return { sql: q.sql, params: q.params }
}

type Seen = {
  fields: string[]
  from: string
  join: { table: string; on: { sql: string; params: unknown[] } }
  where: { sql: string; params: unknown[] }
  order: { sql: string; params: unknown[] }[]
  limit: number
}

function recordingDb(rows: unknown[]) {
  const seen = {} as Seen
  const chain = {
    from: (t: Table) => ((seen.from = getTableName(t)), chain),
    innerJoin: (t: Table, on: SQL) => (
      (seen.join = { table: getTableName(t), on: render(on) }),
      chain
    ),
    where: (w: SQL) => ((seen.where = render(w)), chain),
    orderBy: (...o: SQL[]) => ((seen.order = o.map(render)), chain),
    limit: (n: number) => ((seen.limit = n), Promise.resolve(rows)),
  }
  const db = {
    select: (fields: Record<string, unknown>) => ((seen.fields = Object.keys(fields)), chain),
  }
  return { db: db as never, seen }
}

const JOIN = { table: 'teams', on: { sql: '"teams"."id" = "team_members"."team_id"', params: [] } }
const ACTIVE = '"team_members"."user_id" = $1 and "team_members"."left_at" is null'
const BY_ID = { sql: '"teams"."id" asc', params: [] }
const LAST_ARCHIVED_FIRST = { sql: '"teams"."archived_at" desc', params: [] }
const LIVE_FIRST = { sql: '"teams"."archived_at" is not null asc', params: [] }

describe('seniorRegularTeamId', () => {
  it('archive / preview: his live non-DROP team, the first by id', async () => {
    const { db, seen } = recordingDb([{ teamId: 't1' }, { teamId: 't2' }])
    expect(await seniorRegularTeamId(db, 's1', false)).toBe('t1')
    expect(seen).toEqual({
      fields: ['teamId'],
      from: 'team_members',
      join: JOIN,
      where: {
        sql: `(${ACTIVE} and ("teams"."type" <> $2 and "teams"."archived_at" is null))`,
        params: ['s1', 'DROP'],
      },
      order: [LAST_ARCHIVED_FIRST, BY_ID],
      limit: 1,
    })
  })

  it('pair-unarchive: his archived non-DROP team, the last archived first', async () => {
    const { db, seen } = recordingDb([{ teamId: 't3' }])
    expect(await seniorRegularTeamId(db, 's1', true)).toBe('t3')
    expect(seen.where).toEqual({
      sql: `(${ACTIVE} and ("teams"."type" <> $2 and "teams"."archived_at" is not null))`,
      params: ['s1', 'DROP'],
    })
    expect(seen.order).toEqual([LAST_ARCHIVED_FIRST, BY_ID])
  })

  it('no row -> null', async () => {
    expect(await seniorRegularTeamId(recordingDb([]).db, 's1', false)).toBeNull()
  })
})

describe('seniorEditTeamId', () => {
  // Review round 5 on PR #1559 (SO-R4-1): regular before DROP first, then live before archived.
  it('any active team: regular before DROP, live before archived, then by id', async () => {
    const { db, seen } = recordingDb([{ teamId: 't1' }])
    expect(await seniorEditTeamId(db, 's1')).toBe('t1')
    expect(seen).toEqual({
      fields: ['teamId'],
      from: 'team_members',
      join: JOIN,
      where: { sql: `(${ACTIVE})`, params: ['s1'] },
      order: [{ sql: '"teams"."type" = $1 asc', params: ['DROP'] }, LIVE_FIRST, BY_ID],
      limit: 1,
    })
  })

  it('no row -> null', async () => {
    expect(await seniorEditTeamId(recordingDb([]).db, 's1')).toBeNull()
  })
})

describe('dropTeamIdOf', () => {
  it('his DROP-type team, live before archived, the last archived first, then by id', async () => {
    const { db, seen } = recordingDb([{ teamId: 'd1' }])
    expect(await dropTeamIdOf(db, 'u1')).toBe('d1')
    expect(seen).toEqual({
      fields: ['teamId'],
      from: 'team_members',
      join: JOIN,
      where: { sql: `(${ACTIVE} and "teams"."type" = $2)`, params: ['u1', 'DROP'] },
      order: [LAST_ARCHIVED_FIRST, BY_ID],
      limit: 1,
    })
  })

  it('no row -> null', async () => {
    expect(await dropTeamIdOf(recordingDb([]).db, 'u1')).toBeNull()
  })
})
