import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEV_LIVE_DB_OVERRIDE_ENV, runDevLiveDbPreflight } from './dev-live-db-preflight'

/**
 * Backlog 240: an agent-started dev API must refuse to serve a non-disposable database, because
 * `pre:bash:live-db-guard` sees only the command text and misses a DATABASE_URL / PGDATABASE
 * inherited from the session. Every input is injected: these tests never read the ambient
 * environment (this very run has CLAUDECODE=1) and never open a socket.
 */
const AGENT_ENV = { NODE_ENV: 'development', CLAUDECODE: '1' } as NodeJS.ProcessEnv

function harness(dbName: string | Error) {
  const queryDbName = vi.fn(async () => {
    if (dbName instanceof Error) throw dbName
    return dbName
  })
  const logger = { error: vi.fn(), warn: vi.fn() }
  const exit = vi.fn()
  return { queryDbName, logger, exit }
}

async function run(
  env: NodeJS.ProcessEnv,
  dbName: string | Error,
  shellOverride: string | undefined = undefined,
) {
  const h = harness(dbName)
  await runDevLiveDbPreflight({ env, shellOverride, ...h })
  return h
}

describe('runDevLiveDbPreflight', () => {
  it('continues on a disposable database under an agent', async () => {
    const h = await run(AGENT_ENV, 'crm_qa')
    expect(h.queryDbName).toHaveBeenCalledTimes(1)
    expect(h.exit).not.toHaveBeenCalled()
    expect(h.logger.error).not.toHaveBeenCalled()
  })

  it('exits 1, naming the database, on the live database under an agent (an inherited DATABASE_URL / PGDATABASE resolves to it)', async () => {
    const h = await run(AGENT_ENV, 'crm_db')
    expect(h.exit).toHaveBeenCalledWith(1)
    expect(h.logger.error).toHaveBeenCalledTimes(1)
    const message = String(h.logger.error.mock.calls[0]?.[0])
    expect(message).toContain("'crm_db'")
    expect(message).toContain(DEV_LIVE_DB_OVERRIDE_ENV)
  })

  it('exits 1 on any non-disposable name, not only crm_db', async () => {
    const h = await run(AGENT_ENV, 'postgres')
    expect(h.exit).toHaveBeenCalledWith(1)
  })

  it('treats AGENT_ID as an agent marker too', async () => {
    const h = await run({ NODE_ENV: 'development', AGENT_ID: 'a-123' }, 'crm_db')
    expect(h.exit).toHaveBeenCalledWith(1)
  })

  it('continues on the live database when the shell override names it exactly', async () => {
    const h = await run(AGENT_ENV, 'crm_db', 'crm_db')
    expect(h.exit).not.toHaveBeenCalled()
    expect(h.logger.warn).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a different name', 'crm_qa'],
    ['an on/off flag', '1'],
    ['an empty value', ''],
  ])('exits 1 when the override is %s', async (_label, override) => {
    const h = await run(AGENT_ENV, 'crm_db', override)
    expect(h.exit).toHaveBeenCalledWith(1)
  })

  it('an empty override cannot confirm an empty database name', async () => {
    const h = await run(AGENT_ENV, '', '')
    expect(h.exit).toHaveBeenCalledWith(1)
  })

  it('fails closed (exit 1) when the database name cannot be read', async () => {
    const h = await run(AGENT_ENV, new Error('connect ECONNREFUSED 127.0.0.1:5432'))
    expect(h.exit).toHaveBeenCalledWith(1)
    expect(String(h.logger.error.mock.calls[0]?.[0])).toContain('ECONNREFUSED')
  })

  it.each([
    ['no marker at all', { NODE_ENV: 'development' }],
    ['CLAUDECODE set to something other than 1', { NODE_ENV: 'development', CLAUDECODE: '0' }],
    ['an empty AGENT_ID', { NODE_ENV: 'development', AGENT_ID: '' }],
  ])('does not query or exit outside an agent session (%s)', async (_label, env) => {
    const h = await run(env, 'crm_db')
    expect(h.queryDbName).not.toHaveBeenCalled()
    expect(h.exit).not.toHaveBeenCalled()
  })

  it('never queries in production, even under an agent', async () => {
    const h = await run({ NODE_ENV: 'production', CLAUDECODE: '1', AGENT_ID: 'x' }, 'crm_db')
    expect(h.queryDbName).not.toHaveBeenCalled()
    expect(h.exit).not.toHaveBeenCalled()
  })
})

/**
 * The refusal text IS the operator's way out, so it is pinned verbatim: the override's exact env
 * name and value to type, why .env does not count, and what usually causes the refusal.
 */
describe('runDevLiveDbPreflight messages', () => {
  const refusal = (shown: string, typed: string) =>
    `[dev-live-db-preflight] REFUSED: an agent-started dev API will not serve database ` +
    `'${shown}'. It does not look disposable (expected a 'crm_'-prefixed scratch/QA name, not ` +
    `exactly 'crm_db'). An inherited DATABASE_URL or PGDATABASE usually causes this: set ` +
    `DATABASE_URL inline to a scratch database. To serve this database on purpose, type ` +
    `CRM_ALLOW_LIVE_DB_DEV=${typed} inline for this run (a value in apps/api/.env is ignored).`

  it('names the database and the exact override to type for it', async () => {
    const h = await run(AGENT_ENV, 'crm_db')
    expect(h.logger.error.mock.calls).toEqual([[refusal('crm_db', 'crm_db')]])
    expect(h.logger.warn).not.toHaveBeenCalled()
  })

  it('shows a placeholder instead of an empty override value when the name is empty', async () => {
    const h = await run(AGENT_ENV, '')
    expect(h.logger.error.mock.calls).toEqual([[refusal('', '<exact db name>')]])
    expect(h.exit).toHaveBeenCalledWith(1)
  })

  it('warns, naming the override and the database, when the override confirms it', async () => {
    const h = await run(AGENT_ENV, 'crm_db', 'crm_db')
    expect(h.logger.warn.mock.calls).toEqual([
      ["[dev-live-db-preflight] CRM_ALLOW_LIVE_DB_DEV confirms serving 'crm_db' — proceeding."],
    ])
    expect(h.logger.error).not.toHaveBeenCalled()
  })

  it('says why it failed closed and how to fix it when the name cannot be read', async () => {
    const h = await run(AGENT_ENV, new Error('connect ECONNREFUSED 127.0.0.1:5432'))
    expect(h.logger.error.mock.calls).toEqual([
      [
        `[dev-live-db-preflight] REFUSED: could not read current_database() before serving ` +
          `(connect ECONNREFUSED 127.0.0.1:5432). Start the database or point DATABASE_URL at ` +
          `a 'crm_'-prefixed scratch database, inline.`,
      ],
    ])
  })
})

describe('SHELL_DEV_LIVE_DB_OVERRIDE', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('is captured at import, so a value written into process.env later (apps/api/.env via ConfigModule) is not seen', async () => {
    vi.stubEnv(DEV_LIVE_DB_OVERRIDE_ENV, 'from_shell')
    vi.resetModules()
    const mod = await import('./dev-live-db-preflight')
    vi.stubEnv(DEV_LIVE_DB_OVERRIDE_ENV, 'from_dotenv')
    expect(mod.SHELL_DEV_LIVE_DB_OVERRIDE).toBe('from_shell')
  })
})
