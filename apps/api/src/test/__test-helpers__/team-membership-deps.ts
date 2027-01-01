/**
 * Shared doubles of the `addTeamMember` / `removeTeamMember` unit specs
 * (`team-membership.util.spec.ts`, `team-membership.drop-slot.util.spec.ts`). Test-only.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { type Mock, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { projectMembers } from '../../database/schema'
import type { TeamMembershipDeps } from '../../teams/team-membership.util'

export const dialect = new PgDialect()
export const render = (cond: SQL) => dialect.sqlToQuery(cond)

export const admin = { id: 'admin-1', role: 'ADMIN' } as unknown as SessionUser
export const manager = { id: 'mgr-1', role: 'MANAGER' } as unknown as SessionUser

export interface M {
  userId: string
  role: string | null
  leftAt?: Date | null
  id?: string
}
export const LEFT = new Date('2026-01-02T03:04:05.000Z')

export function team(rows: M[], name = 'Team A', managerId: string | null = null) {
  return {
    id: 'T1',
    name,
    managerId,
    archivedAt: null as Date | null,
    members: rows.map((r) => ({
      id: r.id ?? `row-${r.userId}`,
      userId: r.userId,
      leftAt: r.leftAt ?? null,
      user: r.role === null ? null : { id: r.userId, role: r.role },
    })),
  }
}
export const dropTeam = (rows: M[], managerId: string | null = null) => ({
  ...team(rows, 'Drop A', managerId),
  type: 'DROP' as const,
})

export function makeDeps(opts: {
  team?: unknown
  user?: unknown
  existing?: unknown
  /** Active `team_members` rows of the target anywhere (the one-active-team check). */
  activeRows?: unknown[]
  /** Active `project_members` rows of the target (the JUNIOR one-project check, `.limit(1)`). */
  projectRows?: unknown[]
  /** Rows of each `tx.select` in order (the in-transaction drop-team guard). */
  txRows?: unknown[][]
  /** The members an add reads again under the team lock: the active ones of `team` by default. */
  lockedMembers?: unknown[]
  /**
   * The `users` rows a removal locks, by id, over the defaults: the shared `admin` and `manager`,
   * `hr-1`, and `imp-as`, an ADMIN whom the ADMIN `real-op` acts as.
   */
  lockedUsers?: Record<string, { role: string; archivedAt?: Date }>
  /** Another add brought the member back first: the reactivation changes no row. */
  alreadyBack?: boolean
}) {
  const activeWhere: SQL[] = []
  const joins: Array<{ table: unknown; on: SQL }> = []
  // Each pre-transaction `select` records its table and filter; `project_members` reads end in `.limit`.
  const reads: Array<{ table: unknown; where?: SQL }> = []
  const where = (w: SQL) => {
    activeWhere.push(w)
    return Promise.resolve(opts.activeRows ?? [])
  }
  const select = vi.fn(() => ({
    from: (table: unknown) => ({
      where: (w: SQL) => {
        reads.push({ table, where: w })
        if (table !== projectMembers) return where(w)
        return { limit: () => Promise.resolve(opts.projectRows ?? []) }
      },
      innerJoin: (table: unknown, on: SQL) => {
        joins.push({ table, on })
        return { where }
      },
    }),
  }))
  const teamsFind: Mock = vi.fn().mockResolvedValue(opts.team)
  const usersFind: Mock = vi.fn().mockResolvedValue(opts.user)
  const membersFind: Mock = vi.fn().mockResolvedValue(opts.existing)
  const updates: Array<{ table: unknown; set: unknown; where: SQL }> = []
  const inserts: Array<{ table: unknown; values: unknown }> = []
  // Each `tx.select` takes the next `txRows` entry; `txSelects` records what it read and how.
  const txSelects: Array<{
    fields: string[]
    table: unknown
    join?: unknown
    where?: SQL
    lock?: string
    lockOf?: unknown
    order?: unknown
  }> = []
  const txQueue = [...(opts.txRows ?? [])]
  const lockedUsers: Record<string, { role: string; archivedAt?: Date }> = {
    'admin-1': { role: 'ADMIN' },
    'mgr-1': { role: 'MANAGER' },
    'hr-1': { role: 'HR' },
    'imp-as': { role: 'ADMIN' },
    'real-op': { role: 'ADMIN' },
    ...opts.lockedUsers,
  }
  const txSelect = vi.fn((fields?: Record<string, unknown>) => ({
    from: (table: unknown) => {
      const s: (typeof txSelects)[number] = { fields: Object.keys(fields ?? {}), table }
      txSelects.push(s)
      // The locked user row has the role of `opts.user` unless the case names another.
      const isUserLock = s.fields.join() === 'role,archivedAt'
      const role = (opts.user as { role?: string } | undefined)?.role
      const rows = Promise.resolve(
        (txQueue.shift() ?? []).map((row) => (isUserLock ? { role, ...(row as object) } : row)),
      )
      const tail = (w: SQL) => {
        s.where = w
        const lockRows = (lock: string, cfg?: { of?: unknown }) => {
          s.lock = lock
          if (cfg) s.lockOf = cfg.of
          const known = lockedUsers[render(w).params[0] as string]
          if (isUserLock && lock === 'share' && known) {
            return Promise.resolve([{ archivedAt: null, ...known }])
          }
          return rows
        }
        return {
          // Awaited directly (`assertSeniorOnNoActiveTeam` on the tx, round 7, SO-R6-E1).
          then: rows.then.bind(rows),
          for: lockRows,
          orderBy: (order: unknown) => {
            s.order = order
            return { for: lockRows }
          },
          limit: () => rows,
        }
      }
      return {
        where: tail,
        innerJoin: (join: unknown) => {
          s.join = join
          return { where: tail }
        },
      }
    },
  }))
  const members = (opts.team as { members?: Array<{ leftAt: Date | null }> } | undefined)?.members
  const txMembersFind: Mock = vi
    .fn()
    .mockResolvedValue(opts.lockedMembers ?? (members ?? []).filter((m) => m.leftAt === null))
  const tx = {
    marker: 'tx',
    query: { teams: { findFirst: teamsFind }, teamMembers: { findMany: txMembersFind } },
    select: txSelect,
    update: (table: unknown) => ({
      set: (set: unknown) => ({
        where: (where: SQL) => {
          updates.push({ table, set, where })
          return {
            returning: async (fields?: Record<string, unknown>) => {
              // Postgres refuses the statement that an empty column list gives.
              if (fields && Object.keys(fields).length === 0) throw new Error('syntax error')
              return opts.alreadyBack ? [] : [{ id: 'row' }]
            },
          }
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: unknown) => {
        inserts.push({ table, values })
      },
    }),
  }
  const transaction = vi.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx))
  const sp = { marker: 'sp' }
  const emitInTx = vi.fn(async (_tx: unknown, cb: (s: unknown) => Promise<void>) => cb(sp))
  const createManyInTx: Mock = vi.fn().mockResolvedValue(undefined)
  const record: Mock = vi.fn().mockResolvedValue(undefined)
  const deps = {
    db: {
      query: {
        teams: { findFirst: teamsFind },
        users: { findFirst: usersFind },
        teamMembers: { findFirst: membersFind },
      },
      select,
      transaction,
    },
    teamAuditLogService: { record },
    notifications: { emitInTx, createManyInTx },
  } as unknown as TeamMembershipDeps
  return {
    deps,
    teamsFind,
    usersFind,
    membersFind,
    updates,
    inserts,
    transaction,
    tx,
    sp,
    emitInTx,
    createManyInTx,
    record,
    select,
    reads,
    activeWhere,
    joins,
    txSelects,
    txMembersFind,
  }
}

export const refusal = (status: number, code: string) => ({ status, response: { code } })
