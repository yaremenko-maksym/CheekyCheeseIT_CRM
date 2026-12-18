import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import type { Env } from '../config/env'
import {
  runDevLiveDbPreflight,
  SHELL_DEV_LIVE_DB_OVERRIDE,
  SHELL_NODE_ENV,
} from './dev-live-db-preflight'
import { decideLiveDbBoot, SHELL_API_LIVE_DB_CONFIRM } from './live-db-boot-guard'
import * as schema from './schema'

export const APP_PG_OPTIONS = '-c jit=off'

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name)
  private pool!: Pool
  db!: NodePgDatabase<typeof schema>

  constructor(private config: ConfigService<Env>) {}

  async onModuleInit() {
    this.pool = new Pool({
      connectionString: this.config.get('DATABASE_URL', { infer: true }),
      options: APP_PG_OPTIONS,
    })
    // An error on an IDLE client is emitted on the pool; with no listener Node treats it as an
    // unhandled 'error' event and kills the process (a database restart then crash-loops the API).
    // pg already discards the broken client and opens a fresh one on the next query, so the
    // listener only has to make the event visible. The SQLSTATE rides in the message because the
    // production log alert matches on it (e.g. 42501).
    this.pool.on('error', (err: Error & { code?: string }) => {
      const sqlstate = err.code ? ` sqlstate=${err.code}` : ''
      this.logger.error(`Postgres pool idle-client error${sqlstate}: ${err.message}`, err.stack)
    })
    // One round-trip shared by both checks below.
    let dbName: Promise<string> | undefined
    const queryDbName = (): Promise<string> =>
      (dbName ??= this.pool
        .query<{ name: string }>('SELECT current_database() AS name')
        .then((result) => result.rows[0]?.name ?? ''))
    // Backlog 247: any non-production boot on the live database refuses, however it was started.
    // Production never queries. A failed query propagates and fails the boot.
    if (SHELL_NODE_ENV !== 'production') {
      const decision = decideLiveDbBoot({
        currentDatabase: await queryDbName(),
        nodeEnv: SHELL_NODE_ENV,
        confirmEnv: SHELL_API_LIVE_DB_CONFIRM,
      })
      if (decision !== 'ok') {
        this.logger.error(decision.refuse)
        process.exit(1)
      }
    }
    // Before `db` exists, so nothing can use an unverified pool (backlog 240).
    await runDevLiveDbPreflight({
      env: process.env,
      shellNodeEnv: SHELL_NODE_ENV,
      shellOverride: SHELL_DEV_LIVE_DB_OVERRIDE,
      queryDbName,
      logger: this.logger,
      exit: (code) => process.exit(code),
    })
    this.db = drizzle(this.pool, { schema })
  }

  async onModuleDestroy() {
    await this.pool.end()
  }
}
