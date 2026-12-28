/**
 * What a MANAGER archive locks before its scope check. The races are proven in
 * `users.locked-decisions.realdb.integration.spec.ts`; these doubles pin the rows, the order and the
 * strength for the mutation gate.
 */
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '../database/schema'
import { lockArchiveScope, lockTeamsOf, lockTiesOf } from './archive-scope-lock.util'
import { dropTeamIdOf } from './team-lookup.util'

vi.mock('./team-lookup.util')

const dialect = new PgDialect()
const sqlOf = (x: unknown) => dialect.sqlToQuery(x as SQL)

/** Records each locking read as one entry, in the order they are awaited. */
function makeTx() {
  const reads: Record<string, unknown>[] = []
  const tx = {
    select: (fields: object) => ({
      from: (table: Table) => ({
        where: (w: unknown) => ({
          orderBy: (order: unknown) => ({
            for: async (strength: string) => {
              reads.push({
                fields: Object.keys(fields),
                table: getTableName(table),
                where: sqlOf(w).sql,
                params: sqlOf(w).params,
                order: sqlOf(order).sql,
                strength,
              })
            },
          }),
        }),
      }),
    }),
  }
  return { tx: tx as never, reads }
}

const MINE =
  '"teams"."id" in (select "team_members"."team_id" from "team_members" where "team_members"."user_id" = $1 and "team_members"."left_at" is null)'
const teamsRead = (where: string, params: string[], strength = 'share') => ({
  fields: ['id'],
  table: 'teams',
  where,
  params,
  order: '"teams"."id" asc',
  strength,
})
const memberOf = (n: number) =>
  `"projects"."id" in (select "project_members"."project_id" from "project_members" where "project_members"."user_id" = $${n} and "project_members"."left_at" is null)`
const projectsRead = (ties: string, params: string[]) => ({
  fields: ['id'],
  table: 'projects',
  where: `("projects"."archived_at" is null and ${ties})`,
  params,
  order: '"projects"."id" asc',
  strength: 'share',
})

beforeEach(() => {
  vi.mocked(dropTeamIdOf).mockReset()
  vi.mocked(dropTeamIdOf).mockResolvedValue(null)
})

describe('lockTeamsOf', () => {
  it('every team of an active membership, by ascending id, in the given strength', async () => {
    const h = makeTx()
    await lockTeamsOf(h.tx, 'u1', 'no key update')
    expect(h.reads).toEqual([teamsRead(MINE, ['u1'], 'no key update')])
  })
})

describe('lockArchiveScope: the teams, then the live projects, FOR SHARE', () => {
  const OTHER_TEAMS = teamsRead(`(${MINE} and "teams"."id" <> $2)`, ['u1', 't9'])
  const SENIOR_OR_MEMBER = projectsRead(`("projects"."senior_id" = $1 or ${memberOf(2)})`, [
    'u1',
    'u1',
  ])
  const ANY_TIE = projectsRead(
    `("projects"."senior_id" = $1 or "projects"."drop_id" = $2 or ${memberOf(3)})`,
    ['u1', 'u1', 'u1'],
  )

  it.each<[string, User['role'], string | null, unknown[]]>([
    ['HR: every team and every tie', 'HR', null, [teamsRead(MINE, ['u1']), ANY_TIE]],
    [
      'SENIOR: the drop teams, and the projects of others',
      'SENIOR',
      null,
      [
        teamsRead(`(${MINE} and "teams"."type" = $2)`, ['u1', 'DROP']),
        projectsRead(`("projects"."drop_id" = $1 or ${memberOf(2)})`, ['u1', 'u1']),
      ],
    ],
    ['JUNIOR: the teams only', 'JUNIOR', null, [teamsRead(MINE, ['u1'])]],
    [
      'DROP without a drop team: every team and every tie',
      'DROP',
      null,
      [teamsRead(MINE, ['u1']), ANY_TIE],
    ],
    [
      'DROP with a drop team: the other teams, not the projects as the drop',
      'DROP',
      't9',
      [OTHER_TEAMS, SENIOR_OR_MEMBER],
    ],
  ])('%s', async (_name, role, dropTeamId, expected) => {
    vi.mocked(dropTeamIdOf).mockResolvedValue(dropTeamId)
    const h = makeTx()
    await lockArchiveScope(h.tx, 'u1', role)
    expect(h.reads).toEqual(expected)
  })

  it('only a DROP is asked for a drop team', async () => {
    const h = makeTx()
    vi.mocked(dropTeamIdOf).mockResolvedValue('t9')
    await lockArchiveScope(h.tx, 'u1', 'HR')
    expect(dropTeamIdOf).not.toHaveBeenCalled()
    expect(h.reads[1]).toEqual(ANY_TIE)
    await lockArchiveScope(h.tx, 'u1', 'DROP')
    expect(vi.mocked(dropTeamIdOf).mock.calls).toEqual([[h.tx, 'u1']])
  })
})

describe('lockTiesOf', () => {
  const memberOf = (table: 'team' | 'project', column: string) =>
    `${column} in (select "${table}_members"."${table}_id" from "${table}_members" where "${table}_members"."user_id" in ($`

  it('locks every team, then every project the people are tied to, archived ones too', async () => {
    const { tx, reads } = makeTx()
    await lockTiesOf(tx, ['hr-1', 'hr-2'])

    expect(reads).toEqual([
      {
        fields: ['id'],
        table: 'teams',
        where: `${memberOf('team', '"teams"."id"')}1, $2) and "team_members"."left_at" is null)`,
        params: ['hr-1', 'hr-2'],
        order: '"teams"."id" asc',
        strength: 'share',
      },
      {
        fields: ['id'],
        table: 'projects',
        where: `("projects"."senior_id" in ($1, $2) or "projects"."drop_id" in ($3, $4) or ${memberOf('project', '"projects"."id"')}5, $6) and "project_members"."left_at" is null))`,
        params: ['hr-1', 'hr-2', 'hr-1', 'hr-2', 'hr-1', 'hr-2'],
        order: '"projects"."id" asc',
        strength: 'share',
      },
    ])
  })

  it('reads nothing for nobody', async () => {
    const { tx, reads } = makeTx()
    await lockTiesOf(tx, [])

    expect(reads).toEqual([])
  })
})
