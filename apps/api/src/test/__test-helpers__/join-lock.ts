/**
 * The `tx.select` double of `lockJoiningUsers` and `lockJoinedTeam` (#1690, SR-L-1 / SR-H-1).
 * Test-only.
 * `locks` records each call: the lock strength, then the user ids. `archivedAt` is what the locked
 * rows read: set it to a date to archive the users between the caller's first read and the lock.
 * `teamLocks` and `teamArchivedAt` are the same two for the team row (no `orderBy` there).
 * `innerJoin` answers the active-senior read under that lock: the team has none.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

export function makeJoinLock() {
  const lock = {
    archivedAt: null as Date | null,
    locks: [] as unknown[][],
    teamArchivedAt: null as Date | null,
    teamLocks: [] as unknown[][],
    where: (cond: SQL) => ({
      for: async (strength: string) => {
        lock.teamLocks.push([strength, ...new PgDialect().sqlToQuery(cond).params])
        return [{ archivedAt: lock.teamArchivedAt }]
      },
      orderBy: () => ({
        for: async (strength: string) => {
          lock.locks.push([strength, ...new PgDialect().sqlToQuery(cond).params])
          return [{ archivedAt: lock.archivedAt }]
        },
      }),
    }),
    select: () => ({
      from: () => ({ where: lock.where, innerJoin: () => ({ where: async () => [] }) }),
    }),
  }
  return lock
}
