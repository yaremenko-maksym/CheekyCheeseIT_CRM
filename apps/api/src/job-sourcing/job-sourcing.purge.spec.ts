import { drizzle } from 'drizzle-orm/node-postgres'
import type { Pool } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../database/schema'
import { JobSourcingService } from './job-sourcing.service'
import { JobSourceRegistry } from './registry/job-source-registry'

/**
 * The cutoff `purgeStalePostings` sends, read off the emitted statement. The rows it deletes are
 * tested against Postgres in `job-sourcing.integration.spec.ts`.
 */
const NOW = new Date('2026-06-30T12:00:00.000Z')

async function sentCutoff(): Promise<unknown> {
  const query = vi.fn(async (_statement: unknown, _params: unknown[]) => ({ rows: [] }))
  const db = drizzle({ client: { query } as unknown as Pool, schema })
  const service = new JobSourcingService({ db } as never, {} as never, new JobSourceRegistry([]))
  await service.purgeStalePostings(NOW)
  expect(query).toHaveBeenCalledTimes(1)
  return query.mock.calls[0]![1][0]
}

describe('purgeStalePostings: the cutoff', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('is 60 days before the given clock while vacancy retention is on', async () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'true')
    expect(await sentCutoff()).toBe('2026-05-01T12:00:00.000Z')
  })

  it('is 90 days before the given clock while vacancy retention is off', async () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'false')
    expect(await sentCutoff()).toBe('2026-04-01T12:00:00.000Z')
  })
})
