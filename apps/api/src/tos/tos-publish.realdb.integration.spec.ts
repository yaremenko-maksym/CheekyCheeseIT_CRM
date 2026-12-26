import { eq, inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { TosService } from './tos.service'

const ADMIN_ID = 'f1900000-0000-4000-8000-000000000001'

describe.skipIf(!hasDatabaseUrl())('TosService.publish (real DB)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let service: TosService
  let previousActiveId: string | undefined
  const published: string[] = []
  const publish = async (bodyMarkdown: string) => {
    const row = await service.publish({ bodyMarkdown, createdByUserId: ADMIN_ID })
    published.push(row.id)
    return row
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'tos_versions', column: 'body_markdown' }])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    service = new TosService({ db } as unknown as DatabaseService)
    previousActiveId = (await service.getCurrent())?.id
    await db
      .insert(schema.users)
      .values({
        id: ADMIN_ID,
        email: 'tos-publish-admin@example.test',
        displayName: 'Tos Publish Admin',
        role: 'ADMIN',
      })
      .onConflictDoNothing()
  })

  afterAll(async () => {
    if (!pool) return
    await db.delete(schema.tosAcceptances).where(eq(schema.tosAcceptances.userId, ADMIN_ID))
    if (published.length > 0) {
      await db.delete(schema.tosVersions).where(inArray(schema.tosVersions.id, published))
    }
    if (previousActiveId) {
      await db
        .update(schema.tosVersions)
        .set({ isActive: true })
        .where(eq(schema.tosVersions.id, previousActiveId))
    }
    await db.delete(schema.users).where(eq(schema.users.id, ADMIN_ID))
    await pool.end()
  })

  it('refuses the text of the active version, takes a changed one and an older text again', async () => {
    const first = await publish('# publish spec: one')
    await expect(publish('# publish spec: one')).rejects.toMatchObject({
      status: 409,
      response: { code: 'TOS_TEXT_UNCHANGED' },
    })
    expect(await service.getCurrent()).toMatchObject({ id: first.id, version: first.version })

    const second = await publish('# publish spec: two')
    expect(second.version).toBe(first.version + 1)
    expect((await publish('# publish spec: one')).version).toBe(first.version + 2)
  })

  it('a refused publish keeps the shown version acceptable, a changed text asks for the new one', async () => {
    const shown = await publish('# publish spec: three')
    const accept = (tosVersionId: string) =>
      service.accept({
        userId: ADMIN_ID,
        ip: null,
        userAgent: null,
        impersonatorId: null,
        input: { userId: ADMIN_ID, tosVersionId },
      })
    await expect(publish('# publish spec: three')).rejects.toMatchObject({ status: 409 })
    expect(await accept(shown.id)).toMatchObject({ tosVersionId: shown.id })

    const changed = await publish('# publish spec: four')
    await expect(accept(shown.id)).rejects.toMatchObject({
      status: 409,
      response: { code: 'TOS_VERSION_CHANGED' },
    })
    expect(await accept(changed.id)).toMatchObject({ tosVersionId: changed.id })
  })
})
