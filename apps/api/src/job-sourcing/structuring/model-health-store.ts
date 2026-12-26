import { and, eq, isNull, ne, or, sql } from 'drizzle-orm'
import type { DatabaseService } from '../../database/database.service'
import { jobModelHealthFlags, jobModelRouteDaily } from '../../database/schema'
import {
  MODEL_HEALTH_SERVER_TIMEOUT_MS,
  MODEL_HEALTH_WRITE_TIMEOUT_MS,
  type ModelHealthStore,
} from './model-health'

type Tx = Parameters<Parameters<DatabaseService['db']['transaction']>[0]>[0]

/** The §5.3 tables behind the handler's port. */
export function createDrizzleModelHealthStore(db: DatabaseService['db']): ModelHealthStore {
  const flags = jobModelHealthFlags
  const write = <T>(work: (tx: Tx) => Promise<T>) => {
    // Monotonic: a wall clock corrected during the wait must neither refuse nor admit a write.
    const askedAt = performance.now()
    return db.transaction(async (tx) => {
      // Backlog 367: the wait for a pool connection has no limit of its own. A write that got its
      // connection too late to end inside the handler's wait must not commit after it: a late
      // `clearFlag` would clear the flag the next cycle raised.
      if (
        performance.now() - askedAt >
        MODEL_HEALTH_WRITE_TIMEOUT_MS - MODEL_HEALTH_SERVER_TIMEOUT_MS
      ) {
        throw new Error('model health write waited too long for a connection')
      }
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${`${MODEL_HEALTH_SERVER_TIMEOUT_MS}ms`}, true)`,
      )
      return work(tx)
    })
  }
  return {
    async addRouteCounts(rows) {
      await write((tx) =>
        tx
          .insert(jobModelRouteDaily)
          .values(rows)
          .onConflictDoUpdate({
            target: [jobModelRouteDaily.day, jobModelRouteDaily.route, jobModelRouteDaily.code],
            set: { count: sql`${jobModelRouteDaily.count} + excluded.count` },
          }),
      )
    },
    async raiseFlag(flag) {
      await write((tx) =>
        tx
          .insert(flags)
          .values({ flag })
          .onConflictDoUpdate({
            target: flags.flag,
            // Still raised keeps its first raised_at, so the row says how long it has been down.
            set: {
              raisedAt: sql`CASE WHEN ${flags.clearedAt} IS NULL THEN ${flags.raisedAt} ELSE now() END`,
              clearedAt: null,
            },
          }),
      )
    },
    async clearFlag(flag) {
      await write((tx) =>
        tx
          .update(flags)
          .set({ clearedAt: sql`now()` })
          .where(and(eq(flags.flag, flag), isNull(flags.clearedAt))),
      )
    },
    // One statement, so two processes in one cycle cannot both claim a flag.
    async claimEmissions(cycleId) {
      const rows = await write((tx) =>
        tx
          .update(flags)
          .set({ lastEmittedCycleId: cycleId })
          .where(
            and(
              isNull(flags.clearedAt),
              or(isNull(flags.lastEmittedCycleId), ne(flags.lastEmittedCycleId, cycleId)),
            ),
          )
          .returning({ flag: flags.flag }),
      )
      return rows.map((r) => r.flag)
    },
  }
}
