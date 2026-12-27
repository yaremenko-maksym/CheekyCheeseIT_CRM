/**
 * The `tx.select` double of `lockJoiningUsers` and `lockJoinedTeam` (#1690, SR-L-1 / SR-H-1).
 * Test-only.
 * `locks` records each locked user row in order: the lock strength, then the id. `archivedAt` is what the locked
 * rows read: set it to a date to archive the users between the caller's first read and the lock;
 * `archivedId` narrows that to one user.
 * `roles` is the role a locked row reads, by user id. Default: the one the strength is for, SENIOR
 * under `no key update` and HR under `share`.
 * `teamLocks` and `teamArchivedAt` are the same two for the team row.
 * `memberLocks` records a locked membership read, which answers `activeTeams`.
 * `activeTeams` answers the active-membership read of the senior under the lock: none by default.
 * `activeProjects` answers the active-project read of a JUNIOR under the lock: none by default.
 * `innerJoin` answers the active-senior read under the team lock: the team has none.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

export function makeJoinLock(roles: Record<string, string> = {}) {
  const lock = {
    archivedAt: null as Date | null,
    archivedId: null as string | null,
    roles,
    locks: [] as unknown[][],
    teamArchivedAt: null as Date | null,
    teamLocks: [] as unknown[][],
    memberLocks: [] as unknown[][],
    activeTeams: [] as unknown[],
    activeProjects: [] as unknown[],
    where: (cond: SQL) =>
      Object.assign(Promise.resolve(lock.activeTeams), {
        limit: async () => lock.activeProjects,
        for: async (strength: string) => {
          const { sql, params } = new PgDialect().sqlToQuery(cond)
          if (sql.startsWith('"teams"')) {
            lock.teamLocks.push([strength, ...params])
            return [{ archivedAt: lock.teamArchivedAt }]
          }
          // An `and(...)` of several columns: the SQL starts with a bracket.
          if (sql.includes('"team_members"."user_id"')) {
            lock.memberLocks.push([strength, ...params])
            return lock.activeTeams
          }
          const id = params[0] as string
          lock.locks.push([strength, id])
          const role = lock.roles[id] ?? (strength === 'no key update' ? 'SENIOR' : 'HR')
          const archivedAt = (lock.archivedId ?? id) === id ? lock.archivedAt : null
          return [{ role, archivedAt }]
        },
      }),
    select: () => ({
      from: () => ({ where: lock.where, innerJoin: () => ({ where: async () => [] }) }),
    }),
  }
  return lock
}
