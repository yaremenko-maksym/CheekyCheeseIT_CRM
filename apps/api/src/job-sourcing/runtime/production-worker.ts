import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import type { Env } from '../../config/env'
import { logLostConnections } from '../../database/log-lost-connections'
import {
  installPrivilegeDeniedReporter,
  privilegeDeniedSink,
} from '../../database/privilege-denied-reporter'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- drizzle() takes the whole schema; a raw `transactions` read stays banned by the syntax selectors
import * as schema from '../../database/schema'
import { detailTailPortFactory } from '../availability/detail-gone-closure'
import type { MeterDb } from '../metering/account-meter.store'
import { JobRunLedger } from '../ownership/job-run-ledger'
import { keyProvisioned, type QuotaEnvKey, secretsForType } from '../quota-credentials'
import type { JobSourceRegistry } from '../registry/job-source-registry'
import { recordHostBan } from '../scheduling/host-state'
import { JobRunWorker, type WorkerDeps, type WorkerOptions } from './job-run-worker'
import { productionLedgerCatalog } from './production-catalog'

/**
 * The worker the application runs with (r5 Task 2.5 T7): the ledger over the app's pool, its
 * heartbeat on a pool of ONE connection reserved for it (pool `N + 1`, ADR "Lease, heartbeat and
 * page writes"), the generated production catalog, T8's `recordHostBan`, and the types'
 * credentials as secrets.
 *
 * `config` is required to RUN, not to construct: the module builds the worker at boot, and a
 * context without `ConfigService` (a wiring spec) never runs one. The heartbeat pool is opened on
 * the first heartbeat.
 *
 * !! PROVIDING THIS MAKES NO SOURCE RUNNABLE. The cron handlers (`JobSourcingCronService`) drive
 * it; the ledger claims only an enabled source whose registered REPORTING adapter carries its
 * `REPORTING_WIRING` entry (T6, the hosts the transport is pinned to) and whose manifest entry is
 * ready (`claimGate`). DOU is refused `NOT_ACTIVATABLE` (it stays on the legacy loop).
 */
/**
 * The app's database, read at the moment of each call. `DatabaseService` opens its pool and sets
 * `db` in `onModuleInit`, which Nest runs AFTER every factory provider; a factory that read
 * `database.db` directly captured `undefined` (PR #1162: the admin reset answered 500). Every
 * property is fetched from the live `db` on use, methods bound to it.
 */
export function lateBoundDb(database: { readonly db: unknown }): MeterDb {
  return new Proxy({} as MeterDb, {
    get(_target, property) {
      const db = database.db as Record<PropertyKey, unknown>
      const value = db[property]
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(db)
        : value
    },
  })
}

/** Half the heartbeat interval: a beat with no answer frees the one connection before the next. */
export const HEARTBEAT_TIMEOUT_MS = 30_000

/**
 * The heartbeat's reserved pool (one connection, pool `N + 1`), guarded like `DatabaseService`'s own
 * pool (T7 CR-H-1 / SR-M-1): a lost connection (a Postgres restart, a terminated backend, a dropped
 * link) is logged and does not end the API process. A missed heartbeat degrades through the local
 * lease (SR-L-22). A refused privilege is reported as on the main pool.
 */
export function createHeartbeatPool(connectionString: string, logger: Pick<Logger, 'error'>): Pool {
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: HEARTBEAT_TIMEOUT_MS,
    query_timeout: HEARTBEAT_TIMEOUT_MS,
  })
  logLostConnections(pool, 'Run-worker heartbeat pool', logger)
  installPrivilegeDeniedReporter(pool, privilegeDeniedSink)
  return pool
}

/**
 * The production ledger: the app's database, the registry, the generated production catalog.
 * `config` absent (a wiring spec) = no key provisioned, so every `KEY_REQUIRED` stands.
 */
export function createProductionLedger(
  db: MeterDb,
  registry: JobSourceRegistry,
  config?: ConfigService<Env, true>,
): JobRunLedger {
  // Stryker disable next-line ObjectLiteral,BooleanLiteral: `infer` only types the value; the key read is asserted in production-worker.spec
  const read = (key: QuotaEnvKey) => config?.get(key, { infer: true })
  return new JobRunLedger(
    db,
    registry,
    productionLedgerCatalog((type) => keyProvisioned(type, read)),
  )
}

export function createProductionWorker(
  ledger: JobRunLedger,
  db: MeterDb,
  registry: JobSourceRegistry,
  config: ConfigService<Env, true> | undefined,
  options: Partial<Omit<WorkerOptions, 'owner'>> = {},
  onRunEnded?: WorkerDeps['onRunEnded'],
): JobRunWorker {
  const requireConfig = (): ConfigService<Env, true> => {
    if (config === undefined) throw new Error('the run worker needs ConfigService to run')
    return config
  }
  const catalog = ledger.catalog
  const logger = new Logger(JobRunWorker.name)
  let heartbeatPool: Pool | null = null
  let heartbeatLedger: JobRunLedger | null = null
  const heartbeats = (): JobRunLedger => {
    if (heartbeatLedger === null) {
      heartbeatPool = createHeartbeatPool(
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: `infer` only types the value; the URL read is asserted by the port-1 refusal in production-worker.spec
        requireConfig().get('DATABASE_URL', { infer: true }),
        logger,
      )
      // Stryker disable next-line ObjectLiteral: the heartbeat runs one raw SQL statement; the schema option shapes the drizzle type, not the statement
      heartbeatLedger = new JobRunLedger(drizzle(heartbeatPool, { schema }), registry, catalog)
    }
    return heartbeatLedger
  }
  return new JobRunWorker(
    {
      ledger,
      heartbeat: (h) => heartbeats().heartbeat(h),
      registry,
      catalog,
      db,
      recordBan: (ban) => recordHostBan(db, ban),
      onRunEnded,
      secretsFor: (type) =>
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: `infer` only types the value; the key read is asserted in production-worker.spec
        secretsForType(type, (key) => requireConfig().get(key, { infer: true })),
      close: async () => {
        await heartbeatPool?.end()
      },
      logger,
      // S8g: the detail-GONE closure port, dark behind its flag (OFF = the U10 port). Read once at
      // construction; a context without config gets OFF.
      detailTailPortFactory: detailTailPortFactory(
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: `infer` only types the value; the flag read is asserted in production-worker.spec
        config?.get('JOB_DETAIL_GONE_CLOSURE_ENABLED', { infer: true }) === true,
      ),
    },
    { owner: `api-${process.pid}`, ...options },
  )
}
