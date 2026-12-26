/**
 * `GET /teams/rejoin-options`. The mutation gate runs unit specs only, so this spec reads the SQL the
 * service sends and the roles of the route; the real-DB proof that the list and the rejoin itself
 * agree is `teams.rejoin-options.rbac.integration.spec.ts`.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { describe, expect, it, vi } from 'vitest'
import { ROLES_KEY } from '../common/decorators/roles.decorator'
import * as schema from '../database/schema'
import { TeamsController } from './teams.controller'
import { TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')

const TEAM_ID = 'b1c2d3e4-f5a6-4010-bc00-000000000001'
const SENIOR_ID = 'b1c2d3e4-f5a6-4010-bc00-000000000002'

describe('GET /teams/rejoin-options', () => {
  it('reads id and name of the live, free drop teams the caller left as SENIOR', async () => {
    const query = vi.fn((_q: { text: string }, _params: unknown[]) =>
      Promise.resolve({ rows: [[TEAM_ID, 'Drop team']] }),
    )
    const db = drizzle({ query } as never, { schema })
    const service = new TeamsService({ db } as never, {} as never, {} as never, {} as never)
    const controller = new TeamsController(service, {} as never)

    expect(await controller.rejoinOptions({ id: SENIOR_ID } as never)).toEqual([
      { id: TEAM_ID, name: 'Drop team' },
    ])

    const [sent, params] = query.mock.calls[0]!
    expect(sent.text).toBe(
      [
        'select "id", "name" from "teams" where ("teams"."type" = $1 and "teams"."archived_at" is null',
        'and exists (select "id" from "team_audit_log" where ("team_audit_log"."target_id" = "teams"."id"',
        `and "team_audit_log"."action" = $2 and "team_audit_log"."changes" -> 'userId' ->> 'before' = $3`,
        `and "team_audit_log"."changes" -> 'role' ->> 'before' = 'SENIOR'))`,
        'and not exists (select "team_members"."id" from "team_members"',
        'inner join "users" on "users"."id" = "team_members"."user_id"',
        'where ("team_members"."team_id" = "teams"."id" and "users"."role" = $4',
        'and "team_members"."left_at" is null))',
        'and not exists (select "id" from "team_members"',
        'where ("team_members"."user_id" = $5 and "team_members"."left_at" is null)))',
        'order by "teams"."name" asc, "teams"."id" asc',
      ].join(' '),
    )
    expect(params).toEqual(['DROP', 'team_member_removed', SENIOR_ID, 'SENIOR', SENIOR_ID])
  })

  it('is open to a SENIOR only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, TeamsController.prototype.rejoinOptions)).toEqual([
      'SENIOR',
    ])
  })
})
