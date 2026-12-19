import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { users } from '../database/schema'
import { activeAdminIds, activeAdminWhere } from './active-admins'

const dialect = new PgDialect()
const ACTIVE_ADMIN_SQL = '("users"."role" = $1 and "users"."archived_at" is null)'

describe('activeAdminWhere', () => {
  it('is role = ADMIN and archived_at IS NULL', () => {
    const q = dialect.sqlToQuery(activeAdminWhere())
    expect(q.sql).toBe(ACTIVE_ADMIN_SQL)
    expect(q.params).toEqual(['ADMIN'])
  })
})

describe('activeAdminIds', () => {
  it('selects the id column of users with role ADMIN that are not archived, and returns the ids', async () => {
    let condition: SQL | undefined
    const select = vi.fn(() => ({
      from: () => ({
        where: async (c: SQL) => {
          condition = c
          return [{ id: 'a' }, { id: 'b' }]
        },
      }),
    }))
    const ids = await activeAdminIds({ select } as never)

    expect(ids).toEqual(['a', 'b'])
    expect(select).toHaveBeenCalledWith({ id: users.id })
    const q = dialect.sqlToQuery(condition!)
    expect(q.sql).toBe(ACTIVE_ADMIN_SQL)
    expect(q.params).toEqual(['ADMIN'])
  })
})
