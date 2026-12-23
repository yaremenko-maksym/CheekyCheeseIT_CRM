import { itDomainSchema } from '@crm/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as schema from '../schema'
import { seedInterviews } from './interviews'
import { seedProjects } from './projects'
import type { SeedDb } from './shared'

/** Every row the seed inserts into `table`. */
async function seededRows(run: (db: SeedDb) => Promise<unknown>, table: unknown) {
  const seeded: Record<string, unknown>[] = []
  const db = {
    insert: (target: unknown) => ({
      values: (values: Record<string, unknown> | Record<string, unknown>[]) => {
        if (target === table) seeded.push(...[values].flat())
        const rows = [{ id: 'row' }]
        return Object.assign(Promise.resolve(rows), { returning: () => Promise.resolve(rows) })
      },
    }),
  } as unknown as SeedDb
  await run(db)
  return seeded
}

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => undefined))
afterEach(() => vi.restoreAllMocks())

// The columns are free text; the web parses both against `IT_DOMAINS` and shows nothing on a miss.
it('seeds only domains the shared list knows', async () => {
  const interviews = await seededRows((db) => seedInterviews({ db }), schema.interviews)
  const projects = await seededRows((db) => seedProjects({ db }), schema.projects)

  expect(interviews).toHaveLength(12)
  expect(projects).toHaveLength(11)
  const domains = [
    ...interviews.map((row) => row.notesDomain),
    ...projects.map((row) => row.domain),
  ]
  expect(domains.filter((domain) => !itDomainSchema.safeParse(domain).success)).toEqual([])
})
