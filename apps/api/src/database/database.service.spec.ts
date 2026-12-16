import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { Pool } from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../config/env'
import { APP_PG_OPTIONS, DatabaseService } from './database.service'
import { AGENT_MARKER_ENVS } from './dev-live-db-preflight'

const URL = 'postgres://nobody:nopass@127.0.0.1:1/none'

// `pg.Pool` connects lazily, so initialising against an unreachable URL opens no socket;
// the test drives the pool's real `error` emitter, the same path an idle-client failure takes.
const configGet = vi.fn(() => URL)
const config = { get: configGet } as unknown as ConfigService<Env>

describe('DatabaseService pool error listener', () => {
  let service: DatabaseService
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    // Outside an agent session (as in CI), so the dev live-DB preflight stays out of this
    // describe even though the run itself carries agent markers; it has its own below.
    for (const marker of AGENT_MARKER_ENVS) vi.stubEnv(marker, '')
    configGet.mockClear()
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    service = new DatabaseService(config)
    await service.onModuleInit()
  })

  afterEach(async () => {
    await service.onModuleDestroy()
    errorSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  const pool = () => (service as unknown as { pool: import('pg').Pool }).pool

  it('builds its Pool from DATABASE_URL with JIT turned off', () => {
    expect(configGet).toHaveBeenCalledWith('DATABASE_URL', { infer: true })
    const { options } = pool() as unknown as {
      options: { connectionString: string; options: string }
    }
    expect(options.connectionString).toBe(URL)
    expect(APP_PG_OPTIONS).toBe('-c jit=off')
    expect(options.options).toBe(APP_PG_OPTIONS)
  })

  it('survives an idle-client error and logs the SQLSTATE', () => {
    const err = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
    })
    expect(() => pool().emit('error', err)).not.toThrow()
    expect(errorSpy).toHaveBeenCalledTimes(1)
    const [message, stack] = errorSpy.mock.calls[0]
    expect(message).toBe(
      'Postgres pool idle-client error sqlstate=57P01: terminating connection due to administrator command',
    )
    expect(stack).toBe(err.stack)
  })

  it('logs an error without a SQLSTATE and omits the sqlstate field', () => {
    const err = new Error('read ECONNRESET')
    expect(() => pool().emit('error', err)).not.toThrow()
    const [message, stack] = errorSpy.mock.calls[0]
    expect(message).toBe('Postgres pool idle-client error: read ECONNRESET')
    expect(stack).toBe(err.stack)
  })
})

// Backlog 240, the check on closing: an inherited DATABASE_URL / PGDATABASE that resolves to the
// live database makes an agent-started dev API fail loudly before the app can use the pool.
// The connection is stubbed (Pool.prototype.query): nothing here reaches a real database.
describe('DatabaseService dev live-DB preflight', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>
  let querySpy: ReturnType<typeof vi.spyOn>
  let service: DatabaseService

  const currentDatabaseIs = (name: string) =>
    querySpy.mockResolvedValue({ rows: [{ name }] } as never)

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('CLAUDECODE', '1')
    // Throws like the real process.exit never returns, so code after it cannot run.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
      throw new Error(`process.exit(${code})`)
    }) as never)
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    querySpy = vi.spyOn(Pool.prototype, 'query')
    service = new DatabaseService(config)
  })

  afterEach(async () => {
    await service.onModuleDestroy()
    querySpy.mockRestore()
    errorSpy.mockRestore()
    exitSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  it('asks the app pool for current_database() and exits 1 on the live name, before drizzle is built', async () => {
    currentDatabaseIs('crm_db')
    await expect(service.onModuleInit()).rejects.toThrow('process.exit(1)')
    expect(querySpy).toHaveBeenCalledWith('SELECT current_database() AS name')
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain("'crm_db'")
    expect(service.db).toBeUndefined()
  })

  it('treats an empty result as an empty name and refuses it, not as a read failure', async () => {
    querySpy.mockResolvedValue({ rows: [] } as never)
    await expect(service.onModuleInit()).rejects.toThrow('process.exit(1)')
    expect(errorSpy).toHaveBeenCalledTimes(1)
    const message = String(errorSpy.mock.calls[0]?.[0])
    expect(message).toContain("will not serve database ''.")
    expect(message).toContain('CRM_ALLOW_LIVE_DB_DEV=<exact db name>')
    expect(service.db).toBeUndefined()
  })

  it('continues on a disposable name', async () => {
    currentDatabaseIs('crm_qa')
    await service.onModuleInit()
    expect(exitSpy).not.toHaveBeenCalled()
    expect(service.db).toBeDefined()
  })

  it('does not query at all when the shell started it with NODE_ENV=production', async () => {
    // NODE_ENV is snapshotted at import, so the module is loaded afresh under the stubbed shell.
    vi.stubEnv('NODE_ENV', 'production')
    vi.resetModules()
    const { DatabaseService: FreshService } = await import('./database.service')
    service = new FreshService(config) // afterEach closes its pool
    await service.onModuleInit()
    expect(querySpy).not.toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('still refuses when NODE_ENV=production reached process.env only after import (apps/api/.env)', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    currentDatabaseIs('crm_db')
    await expect(service.onModuleInit()).rejects.toThrow('process.exit(1)')
    expect(querySpy).toHaveBeenCalledWith('SELECT current_database() AS name')
  })
})
