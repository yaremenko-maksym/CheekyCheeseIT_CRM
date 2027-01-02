import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SeedDb } from './shared'
import { seedUsers } from './users'
import { verifySeed } from './verify'

vi.mock('./job-queue', () => ({ verifyJobQueueSeed: vi.fn() }))

const dialect = new PgDialect()

/** The SQL text a seed phase sends through `execute`; every statement answers no rows. */
async function executed(run: (db: SeedDb) => Promise<unknown>) {
  const texts: string[] = []
  const db = {
    execute: (query: SQL) => {
      const { sql, params } = dialect.sqlToQuery(query)
      expect(params).toEqual([])
      texts.push(sql)
      return Promise.resolve({ rows: [] })
    },
    insert: () => ({
      values: () =>
        Object.assign(Promise.resolve([]), { returning: () => Promise.resolve([{ id: 'row' }]) }),
    }),
  } as unknown as SeedDb
  await run(db)
  return texts
}

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => undefined))
afterEach(() => vi.restoreAllMocks())

it('empties the tables before the users are inserted', async () => {
  const texts = await executed((db) => seedUsers({ db }))
  expect(texts).toEqual([
    expect.stringMatching(
      /^TRUNCATE TABLE .*\bcompany_account, transactions\b.*, users RESTART IDENTITY CASCADE$/,
    ),
  ])
})

it('counts the users per role and those without a legal name', async () => {
  expect(await executed((db) => verifySeed({ db }))).toEqual([
    'SELECT role, count(*) FROM users GROUP BY role ORDER BY role',
    "SELECT count(*) FROM users WHERE legal_full_name IS NULL AND role <> 'ADMIN'",
  ])
})
