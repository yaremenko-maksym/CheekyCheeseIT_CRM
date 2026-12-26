/**
 * Backlog 554: `GET /teams/hr-options`. The mutation gate runs unit specs only, so this spec reads
 * the SQL the service sends and the roles of the route; the real-DB proof with the 403 of every
 * other role is `teams.hr-options.rbac.integration.spec.ts`.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { describe, expect, it, vi } from 'vitest'
import { ROLES_KEY } from '../common/decorators/roles.decorator'
import * as schema from '../database/schema'
import { TeamsController } from './teams.controller'
import { TeamsService } from './teams.service'

vi.mock('../job-sourcing/dirty-producers')

const HR_ID = 'b1c2d3e4-f5a6-4008-bc00-000000000001'

describe('GET /teams/hr-options', () => {
  it('reads id and name of the active HR users only, in name order', async () => {
    const query = vi.fn((_q: { text: string }, _params: unknown[]) =>
      Promise.resolve({ rows: [[HR_ID, 'Olena HR']] }),
    )
    const db = drizzle({ query } as never, { schema })
    const service = new TeamsService({ db } as never, {} as never, {} as never, {} as never)
    const controller = new TeamsController(service, {} as never)

    expect(await controller.hrOptions()).toEqual([{ id: HR_ID, displayName: 'Olena HR' }])

    const [sent, params] = query.mock.calls[0]!
    expect(sent.text).toBe(
      'select "id", "display_name" from "users" where ("users"."role" = $1 and "users"."archived_at" is null) order by "users"."display_name" asc, "users"."id" asc',
    )
    expect(params).toEqual(['HR'])
  })

  it('is open to a SENIOR only', () => {
    expect(Reflect.getMetadata(ROLES_KEY, TeamsController.prototype.hrOptions)).toEqual(['SENIOR'])
  })
})
