/**
 * The `tx.select` double of `lockJoiningUsers` and `lockJoinedTeam` (#1690, SR-L-1 / SR-H-1).
 * Test-only.
 * `locks` records each call: the lock strength, then the user ids. `archivedAt` is what the locked
 * rows read: set it to a date to archive the users between the caller's first read and the lock.
 * `roles` is the role a locked row reads, by user id. Default: the one the strength is for, SENIOR
 * under `no key update` and HR under `share`.
 * `teamLocks` and `teamArchivedAt` are the same two for the team row (no `orderBy` there).
 * `activeTeams` answers the active-membership read of the senior under the lock: none by default.
 * `innerJoin` answers the active-senior read under the team lock: the team has none.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

export function makeJoinLock() {
  const lock = {
    archivedAt: null as Date | null,
    roles: {} as Record<string, string>,
    locks: [] as unknown[][],
    teamArchivedAt: null as Date | null,
    teamLocks: [] as unknown[][],
    activeTeams: [] as unknown[],
    where: (cond: SQL) =>
      Object.assign(Promise.resolve(lock.activeTeams), {
        for: async (strength: string) => {
          lock.teamLocks.push([strength, ...new PgDialect().sqlToQuery(cond).params])
          return [{ archivedAt: lock.teamArchivedAt }]
        },
        orderBy: () => ({
          for: async (strength: string) => {
            const ids = new PgDialect().sqlToQuery(cond).params as string[]
            lock.locks.push([strength, ...ids])
            const role = strength === 'no key update' ? 'SENIOR' : 'HR'
            return ids.map((id) => ({
              role: lock.roles[id] ?? role,
              archivedAt: lock.archivedAt,
            }))
          },
        }),
      }),
    select: () => ({
      from: () => ({ where: lock.where, innerJoin: () => ({ where: async () => [] }) }),
    }),
  }
  return lock
}
