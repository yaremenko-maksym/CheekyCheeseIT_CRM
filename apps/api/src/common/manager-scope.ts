import { and, eq, inArray, isNotNull, isNull, notExists, or } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { projectMembers, projects, teamMembers, teams, users } from '../database/schema'

/**
 * A MANAGER's scope (manager-role plan PR 3, design §5): the users he may read.
 *
 * `readableUserIds`: the active members (`leftAt IS NULL`) of my non-archived teams (`teams.managerId
 * = me`), plus the senior, the drop and the active members of my non-archived projects
 * (`projects.managerId = me`; owner Q1: archived ones are out of scope, drafts included). Himself
 * excluded. His own `team_members` row grants nothing (`TEAMMATE_ROLES` excludes MANAGER).
 * Owner Q7 (2026-11-30): plus the users he created (`createdById = me`) who have no tie at all —
 * the same "no tie" `isExclusivelyMine` uses, so whom he reads matches whom he writes.
 */
/** A database handle or a transaction (review round 1 on PR #1559: the checks also run in a tx). */
export type ScopeDb = { db: DatabaseService['db'] | DrizzleTx }

export type ManagerScope = {
  readableUserIds: Set<string>
}

export async function getManagerScope(
  db: DatabaseService,
  managerId: string,
): Promise<ManagerScope> {
  const [myProjects, myTeams] = await Promise.all([
    db.db
      .select({
        id: projects.id,
        seniorId: projects.seniorId,
        dropId: projects.dropId,
        archivedAt: projects.archivedAt,
      })
      .from(projects)
      .where(eq(projects.managerId, managerId)),
    db.db
      .select({ id: teams.id, archivedAt: teams.archivedAt })
      .from(teams)
      .where(eq(teams.managerId, managerId)),
  ])
  const liveProjects = myProjects.filter(isLive)
  const liveTeamIds = myTeams.filter(isLive).map((t) => t.id)
  const liveProjectIds = liveProjects.map((p) => p.id)

  const [teamRows, memberRows, createdRows] = await Promise.all([
    liveTeamIds.length
      ? db.db
          .select({ userId: teamMembers.userId })
          .from(teamMembers)
          .where(and(inArray(teamMembers.teamId, liveTeamIds), isNull(teamMembers.leftAt)))
      : Promise.resolve([]),
    liveProjectIds.length
      ? db.db
          .select({ userId: projectMembers.userId })
          .from(projectMembers)
          .where(
            and(inArray(projectMembers.projectId, liveProjectIds), isNull(projectMembers.leftAt)),
          )
      : Promise.resolve([]),
    createdUntiedUsers(db, managerId),
  ])
  return {
    readableUserIds: buildReadableUserIds(managerId, liveProjects, [
      ...teamRows,
      ...memberRows,
      ...createdRows,
    ]),
  }
}

/** Owner Q7: users he created with no active tie (no live team, no live project as senior / drop / member). */
function createdUntiedUsers(db: DatabaseService, managerId: string): Promise<{ userId: string }[]> {
  return db.db
    .select({ userId: users.id })
    .from(users)
    .where(
      and(
        eq(users.createdById, managerId),
        notExists(
          db.db
            .select()
            .from(teamMembers)
            .innerJoin(teams, eq(teams.id, teamMembers.teamId))
            .where(
              and(
                eq(teamMembers.userId, users.id),
                isNull(teamMembers.leftAt),
                isNull(teams.archivedAt),
              ),
            ),
        ),
        notExists(
          db.db
            .select()
            .from(projects)
            .where(
              and(
                or(eq(projects.seniorId, users.id), eq(projects.dropId, users.id)),
                isNull(projects.archivedAt),
              ),
            ),
        ),
        notExists(
          db.db
            .select()
            .from(projectMembers)
            .innerJoin(projects, eq(projects.id, projectMembers.projectId))
            .where(
              and(
                eq(projectMembers.userId, users.id),
                isNull(projectMembers.leftAt),
                isNull(projects.archivedAt),
              ),
            ),
        ),
      ),
    )
}

/**
 * Owner Q3 (2026-11-30): the projects whose finance a MANAGER reads — `projects.managerId = me`.
 * #1615 g3 (owner 2026-12-10, supersedes Q1): archived ones included, read-only — his project
 * read admits them too; every write checks the archived state itself.
 */
export async function getManagerProjectIds(
  db: Pick<DatabaseService, 'db'>,
  managerId: string,
): Promise<string[]> {
  const rows = await db.db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.managerId, managerId))
  return rows.map((r) => r.id)
}

/**
 * Design §5 "exclusively mine": the user has at least one active tie (an active membership of a
 * non-archived team; or a non-archived project where he is the senior, the drop or an active
 * member) and every one of them is in my scope; or he has none and I created him. An ADMIN or a
 * MANAGER target is never mine.
 */
export async function isExclusivelyMine(
  db: ScopeDb,
  managerId: string,
  userId: string,
): Promise<boolean> {
  const [target] = await db.db
    .select({ role: users.role, createdById: users.createdById })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!target || !isPlaceableTarget(target.role)) return false

  const [teamTies, ownedProjects, memberProjects] = await Promise.all([
    db.db
      .select({ managerId: teams.managerId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt), isNull(teams.archivedAt)),
      ),
    db.db
      .select({ managerId: projects.managerId })
      .from(projects)
      .where(
        and(
          or(eq(projects.seniorId, userId), eq(projects.dropId, userId)),
          isNull(projects.archivedAt),
        ),
      ),
    db.db
      .select({ managerId: projects.managerId })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          eq(projectMembers.userId, userId),
          isNull(projectMembers.leftAt),
          isNull(projects.archivedAt),
        ),
      ),
  ])
  return decideExclusive(managerId, target, [...teamTies, ...ownedProjects, ...memberProjects])
}

/**
 * `isExclusivelyMine` for a set of users in four queries instead of four per user (CR-M-1 on PR
 * #1593: the board selector). Same predicate; the write gates keep the single-user form.
 */
export async function exclusivelyMineIds(
  db: ScopeDb,
  managerId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const targets = (
    await db.db
      .select({ id: users.id, role: users.role, createdById: users.createdById })
      .from(users)
      .where(inArray(users.id, [...userIds]))
  ).filter((t) => isPlaceableTarget(t.role))
  if (targets.length === 0) return new Set()
  const ids = targets.map((t) => t.id)

  const [teamTies, ownedProjects, memberProjects] = await Promise.all([
    db.db
      .select({ userId: teamMembers.userId, managerId: teams.managerId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(inArray(teamMembers.userId, ids), isNull(teamMembers.leftAt), isNull(teams.archivedAt)),
      ),
    db.db
      .select({
        seniorId: projects.seniorId,
        dropId: projects.dropId,
        managerId: projects.managerId,
      })
      .from(projects)
      .where(
        and(
          or(inArray(projects.seniorId, ids), inArray(projects.dropId, ids)),
          isNull(projects.archivedAt),
        ),
      ),
    db.db
      .select({ userId: projectMembers.userId, managerId: projects.managerId })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(
        and(
          inArray(projectMembers.userId, ids),
          isNull(projectMembers.leftAt),
          isNull(projects.archivedAt),
        ),
      ),
  ])
  const ties = groupTies([
    ...teamTies,
    ...ownedProjects.flatMap((p) => [
      { userId: p.seniorId, managerId: p.managerId },
      { userId: p.dropId, managerId: p.managerId },
    ]),
    ...memberProjects,
  ])
  return new Set(
    targets.filter((t) => decideExclusive(managerId, t, ties.get(t.id) ?? [])).map((t) => t.id),
  )
}

/**
 * Design §5 "Assignment": a new project of a team's senior / drop gets that team's manager. The
 * managers of the non-archived teams the senior and the drop are active members of; exactly one
 * distinct manager is the answer, none or two different ones give NULL (ADMIN assigns).
 */
export async function resolveTeamManagerId(
  conn: DatabaseService['db'] | DrizzleTx,
  userIds: (string | null | undefined)[],
): Promise<string | null> {
  const ids = userIds.filter((id): id is string => !!id)
  if (!ids.length) return null
  const rows = await conn
    .selectDistinct({ managerId: teams.managerId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(
      and(
        inArray(teamMembers.userId, ids),
        isNull(teamMembers.leftAt),
        isNull(teams.archivedAt),
        isNotNull(teams.managerId),
      ),
    )
  return singleManager(rows)
}

// ── Pure decisions (CR-H-1): unit-tested directly in `manager-scope.unit.spec.ts` ──

/** Not archived. */
export function isLive(row: { archivedAt: Date | null }): boolean {
  return row.archivedAt === null
}

/** An ADMIN or a MANAGER is never "mine". */
export function isPlaceableTarget(role: string): boolean {
  return role !== 'ADMIN' && role !== 'MANAGER'
}

/** His live projects' senior and drop, plus the active members of his live teams and projects; never himself. */
export function buildReadableUserIds(
  managerId: string,
  liveProjects: readonly { seniorId: string; dropId: string | null }[],
  memberRows: readonly { userId: string }[],
): Set<string> {
  const readable = new Set(memberRows.map((r) => r.userId))
  for (const p of liveProjects) {
    readable.add(p.seniorId)
    if (p.dropId) readable.add(p.dropId)
  }
  readable.delete(managerId)
  return readable
}

/** At least one active tie and every one is his; no tie at all: only a user he created. */
export function decideExclusive(
  managerId: string,
  target: { createdById: string | null },
  ties: readonly { managerId: string | null }[],
): boolean {
  if (ties.length === 0) return target.createdById === managerId
  return ties.every((t) => t.managerId === managerId)
}

/** Tie rows per user (a row without a user — a project with no drop — is dropped). */
export function groupTies(
  rows: readonly { userId: string | null; managerId: string | null }[],
): Map<string, { managerId: string | null }[]> {
  const byUser = new Map<string, { managerId: string | null }[]>()
  for (const r of rows) {
    if (r.userId === null) continue
    byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), { managerId: r.managerId }])
  }
  return byUser
}

/** Exactly one distinct manager is the answer; none or several give NULL (ADMIN assigns). */
export function singleManager(rows: readonly { managerId: string | null }[]): string | null {
  // Stryker disable next-line OptionalChaining: equivalent — under length === 1 rows[0] always exists; `?.` only satisfies noUncheckedIndexedAccess
  return rows.length === 1 ? (rows[0]?.managerId ?? null) : null
}
