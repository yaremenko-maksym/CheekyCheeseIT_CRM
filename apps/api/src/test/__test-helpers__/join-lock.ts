/**
 * The `tx.select` double of `lockJoiningUsers` and `lockJoinedTeam` (#1690, SR-L-1 / SR-H-1).
 * Test-only.
 * `locks` records each locked user row in order: the lock strength, then the id. `archivedAt` is what the locked
 * rows read: set it to a date to archive the users between the caller's first read and the lock.
 * `roles` is the role a locked row reads, by user id. Default: the one the strength is for, SENIOR
 * under `no key update` and HR under `share`.
 * `teamLocks` and `teamArchivedAt` are the same two for the team row.
 * `activeTeams` answers the active-membership read of the senior under the lock: none by default.
 * `activeProjects` answers the active-project read of a JUNIOR under the lock: none by default.
 * `innerJoin` answers the active-senior read under the team lock (the team has none) and, with
 * `teamHrIds`, the read of the HRs of the team before the locks.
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
    activeProjects: [] as unknown[],
    teamHrIds: [] as string[],
    where: (cond: SQL) =>
      Object.assign(Promise.resolve(lock.activeTeams), {
        limit: async () => lock.activeProjects,
        for: async (strength: string) => {
          const { sql, params } = new PgDialect().sqlToQuery(cond)
          if (sql.startsWith('"teams"')) {
            lock.teamLocks.push([strength, ...params])
            return [{ archivedAt: lock.teamArchivedAt }]
          }
          const id = params[0] as string
          lock.locks.push([strength, id])
          const role = lock.roles[id] ?? (strength === 'no key update' ? 'SENIOR' : 'HR')
          return [{ role, archivedAt: lock.archivedAt }]
        },
      }),
    whereJoined: async (cond: SQL) =>
      new PgDialect().sqlToQuery(cond).params.includes('HR')
        ? lock.teamHrIds.map((id) => ({ id }))
        : [],
    select: () => ({
      from: () => ({ where: lock.where, innerJoin: () => ({ where: lock.whereJoined }) }),
    }),
  }
  return lock
}
