import { afterEach, expect, it, vi } from 'vitest'

/**
 * Backlog 232 — the use of `withAppendOnlyTriggersDisabled` in seed.ts, not the helper itself (that
 * is seed-append-only-triggers.spec.ts). `seed.ts` runs `main()` on import, so every phase module,
 * the pool and the dotenv loader are stubbed: nothing here opens a connection or reads a .env.
 */

const { log, phase } = vi.hoisted(() => {
  const log: string[] = []
  const phase = (name: string) => async () => {
    log.push(name)
  }
  return { log, phase }
})

vi.mock('pg', () => ({
  Pool: class {
    end = phase('pool.end')
  },
}))
vi.mock('drizzle-orm/node-postgres', () => ({ drizzle: () => ({}) }))
vi.mock('./load-env-quietly', () => ({ loadEnvQuietly: () => undefined }))
vi.mock('./seed-db-guard', () => ({
  assertSeedTargetIsDisposable: () => void log.push('assertSeedTargetIsDisposable'),
}))
vi.mock('./seed-append-only-triggers', () => ({
  withAppendOnlyTriggersDisabled: async (_pool: unknown, work: () => Promise<unknown>) => {
    log.push('triggers off')
    await work()
    log.push('triggers on')
  },
}))
vi.mock('./seed/users', () => ({ seedUsers: phase('seedUsers') }))
vi.mock('./seed/teams', () => ({ seedTeams: phase('seedTeams') }))
vi.mock('./seed/projects', () => ({ seedProjects: phase('seedProjects') }))
vi.mock('./seed/interviews', () => ({ seedInterviews: phase('seedInterviews') }))
vi.mock('./seed/finance', () => ({ seedFinance: phase('seedFinance') }))
vi.mock('./seed/onboarding', () => ({ seedOnboarding: phase('seedOnboarding') }))
vi.mock('./seed/job-queue', () => ({ seedJobQueue: phase('seedJobQueue') }))
vi.mock('./seed/verify', () => ({ verifySeed: phase('verifySeed') }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('switches the TRUNCATE guards off only around the truncate step, after the disposable-name check', async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://nobody:nopass@127.0.0.1:1/crm_unit')
  vi.spyOn(console, 'log').mockImplementation(() => undefined)

  await import('./seed')
  await vi.waitFor(() => expect(log).toContain('pool.end'))

  expect(log.slice(0, 5)).toEqual([
    'assertSeedTargetIsDisposable',
    'triggers off',
    'seedUsers',
    'triggers on',
    'seedTeams',
  ])
})
