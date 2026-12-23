/**
 * Child process of `database.service.integration.spec.ts`: loses the connection of an open
 * transaction on the real `DatabaseService` pool. A process of its own, because the defect it
 * guards against ends the process, and vitest catches uncaught exceptions itself.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { ConfigService } from '@nestjs/config'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import type { Env } from '../../config/env'
import { DatabaseService } from '../database.service'

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL
  const service = new DatabaseService({ get: () => url } as unknown as ConfigService<Env>)
  await service.onModuleInit()
  const second = new Client({ connectionString: url })
  await second.connect()

  let killed: unknown
  const callerError = await service.db
    .transaction(async (tx) => {
      const { rows } = await tx.execute(sql`select pg_backend_pid() as pid`)
      const result = await second.query('select pg_terminate_backend($1, 5000) as ok', [
        rows[0]?.pid,
      ])
      killed = result.rows[0].ok
      // The transaction does other work (no query is active) while the FATAL message arrives.
      await sleep(500)
      await tx.execute(sql`select 1`)
    })
    .then(
      () => null,
      (err: Error) => err.message,
    )
  const next = await service.db.execute(sql`select 1 as one`)

  process.stdout.write(
    `RESULT ${JSON.stringify({ killed, callerError, next: next.rows[0]?.one })}\n`,
  )
  await second.end()
  await service.onModuleDestroy()
}

void main()
