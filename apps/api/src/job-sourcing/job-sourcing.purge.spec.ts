import { drizzle } from 'drizzle-orm/node-postgres'
import type { Pool } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../database/schema'
import { JobSourcingService } from './job-sourcing.service'
import { JobSourceRegistry } from './registry/job-source-registry'

/**
 * What `purgeStalePostings` sends, read off the emitted statement. The rows it deletes are
 * tested against Postgres in `job-sourcing.integration.spec.ts`.
 */
const NOW = new Date('2026-06-30T12:00:00.000Z')

async function purge(deletedIds: string[] = []) {
  const query = vi.fn(async (_statement: { text: string }, _params: unknown[]) => ({
    rows: deletedIds.map((id) => [id]),
  }))
  const db = drizzle({ client: { query } as unknown as Pool, schema })
  const service = new JobSourcingService({ db } as never, {} as never, new JobSourceRegistry([]))
  const deleted = await service.purgeStalePostings(NOW)
  expect(query).toHaveBeenCalledTimes(1)
  const [{ text }, params] = query.mock.calls[0]!
  return { deleted, text, params }
}

const sentCutoff = async () => (await purge()).params[0]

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

describe('purgeStalePostings: what it deletes', () => {
  it('deletes old NEW postings that no senior has applied to or rejected', async () => {
    const { text, params } = await purge()
    expect(text).toBe(
      'delete from "job_postings" where ("job_postings"."collected_at" < $1' +
        ' and "job_postings"."queue_status" = $2' +
        ' and not exists (select 1 from "job_suggestions"' +
        ' where ("job_suggestions"."posting_id" = "job_postings"."id"' +
        ' and "job_suggestions"."status" in ($3, $4)))) returning "id"',
    )
    expect(params.slice(1)).toEqual(['NEW', 'APPLIED', 'REJECTED'])
  })

  it('answers how many postings the database deleted', async () => {
    expect((await purge(['p-1', 'p-2'])).deleted).toBe(2)
  })
})
