/**
 * The `tx.select` double of `lockJoiningUsers` (#1690, SR-L-1). Test-only.
 * `locks` records each call: the lock strength, then the user ids. `archivedAt` is what the locked
 * rows read: set it to a date to archive the users between the caller's first read and the lock.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

export function makeJoinLock() {
  const lock = {
    archivedAt: null as Date | null,
    locks: [] as unknown[][],
    where: (cond: SQL) => ({
      orderBy: () => ({
        for: async (strength: string) => {
          lock.locks.push([strength, ...new PgDialect().sqlToQuery(cond).params])
          return [{ archivedAt: lock.archivedAt }]
        },
      }),
    }),
    select: () => ({ from: () => ({ where: lock.where }) }),
  }
  return lock
}
