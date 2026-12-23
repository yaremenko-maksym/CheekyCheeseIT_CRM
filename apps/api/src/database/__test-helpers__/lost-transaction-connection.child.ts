/**
 * Child process of `database.service.integration.spec.ts`: loses connections of the real
 * `DatabaseService` pool at every point of a transaction. A process of its own, because one defect
 * it guards against ends the process, and vitest catches uncaught exceptions itself.
 *
 * Every point loses more connections than the pool holds: one that is never given back takes a
 * slot, and with all slots taken every later query waits for ever.
 */
import { spawnSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ConfigService } from '@nestjs/config'
import { sql } from 'drizzle-orm'
import type { Env } from '../../config/env'
import { DatabaseService } from '../database.service'

type Db = DatabaseService['db']

const url = process.env.DATABASE_URL
const pidOf = async (db: Pick<Db, 'execute'>): Promise<number> =>
  Number((await db.execute(sql`select pg_backend_pid() as pid`)).rows[0]?.pid)

let killed = 0
/** Synchronous, so this process has not yet read the FATAL message when its next query starts. */
function kill(pid: number): void {
  const script = `const c = new (require('pg').Client)({ connectionString: process.env.DATABASE_URL })
    c.connect().then(() => c.query('select pg_terminate_backend(${pid}, 5000) as ok'))
      .then((r) => { console.log(r.rows[0].ok); return c.end() })`
  if (spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout === 'true\n')
    killed++
}

const LOSSES: Record<string, (db: Db) => Promise<unknown>> = {
  begin: async (db) => {
    kill(await pidOf(db))
    await db.transaction((tx) => pidOf(tx))
  },
  statement: (db) =>
    db.transaction(async (tx) => {
      const pid = await pidOf(tx)
      const running = tx.execute(sql`select pg_sleep(5)`)
      setTimeout(() => kill(pid), 50)
      await running
    }),
  betweenStatements: (db) =>
    db.transaction(async (tx) => {
      kill(await pidOf(tx))
      await sleep(50)
      await tx.execute(sql`select 1`)
    }),
  commit: (db) => db.transaction(async (tx) => kill(await pidOf(tx))),
  rollback: (db) =>
    db.transaction(async (tx) => {
      kill(await pidOf(tx))
      throw new Error('business error')
    }),
}

/** A query that waits for a pool slot for ever must fail the spec, not block it. */
const inTime = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    sleep(3000).then(() => {
      throw new Error('no answer in time')
    }),
  ])

async function main(): Promise<void> {
  const results: Record<string, unknown> = {}
  for (const [point, lose] of Object.entries(LOSSES)) {
    const service = new DatabaseService({ get: () => url } as unknown as ConfigService<Env>)
    await service.onModuleInit()
    const pool = service['pool']
    killed = 0
    let rejected = 0
    for (let i = 0; i <= pool.options.max; i++) {
      await inTime(lose(service.db)).catch(() => rejected++)
      await sleep(20) // the closed socket reaches the pool
    }
    const next = await inTime(service.db.execute(sql`select 1 as one`)).then(
      ({ rows }) => rows[0]?.one,
      (err: Error) => err.message,
    )
    results[point] = { killed, rejected, next, inUse: pool.totalCount - pool.idleCount }
  }
  // Not `onModuleDestroy`: it waits for every client, so a leaked one would hide the result.
  process.stdout.write(`RESULT ${JSON.stringify(results)}\n`, () => process.exit(0))
}

void main()
