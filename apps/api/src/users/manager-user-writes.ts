import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull, or } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { isExclusivelyMine, type ScopeDb } from '../common/manager-scope'
import type { Role } from '@crm/shared'
import { projectMembers, projects, teamMembers, teams, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * Manager-role plan PR 3, part 2a (design §5 "Edit / archive users, user-level defaults"): the
 * `PATCH /users/:id` keys a MANAGER may send. Everything else is refused 403 — the login email,
 * payout requisites (plan "Not granted here"), the senior's HR wiring, and any key
 * added to `adminUpdateUserSchema` later (default-deny).
 */
export const MANAGER_EDITABLE_USER_FIELDS: ReadonlySet<string> = new Set([
  'displayName',
  'role',
  'telegram',
  'phone',
  'avatarUrl',
  'avatarDocumentId',
  'techStack',
  'technicalRoles',
  'seniorSharePercent',
  'dropSharePercent',
  'monthlySalary',
  'salaryCurrency',
  'legalFullName',
  'registrationAddress',
  // Not a column: the check that the form is not older than the person.
  'expectedUpdatedAt',
])

/** A key that is present (`!== undefined`) and not editable by a MANAGER is a 403. */
export function assertManagerEditableFields(dto: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(dto)) {
    if (value !== undefined && !MANAGER_EDITABLE_USER_FIELDS.has(key)) {
      throw apiError('MANAGER_FIELD_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
  }
}

/** Design §5: a MANAGER writes only an exclusively-his user (never an ADMIN, a MANAGER or himself). */
export async function assertManagerMayWriteUser(
  db: ScopeDb,
  managerId: string,
  userId: string,
): Promise<void> {
  if (!(await isExclusivelyMine(db, managerId, userId))) {
    throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
  }
}

/**
 * Design §5 / plan AC 5: archive refuses when the cascade in `UserArchiveService.archive` would
 * touch a row outside his scope. The cascade ends every active team / project membership of the
 * user and archives the live projects where he is the senior or the drop (and, for a senior or a
 * drop, the team he is an active member of). Every such row must sit on a live team / project of
 * his — an active membership of an archived team or project counts as out of scope (owner Q1).
 * Then the user himself must be exclusively his.
 */
export async function assertArchiveCascadeInScope(
  db: ScopeDb,
  managerId: string,
  userId: string,
): Promise<void> {
  const [teamRows, memberRows, ownedRows] = await Promise.all([
    db.db
      .select({ managerId: teams.managerId, archivedAt: teams.archivedAt })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt))),
    db.db
      .select({ managerId: projects.managerId, archivedAt: projects.archivedAt })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(and(eq(projectMembers.userId, userId), isNull(projectMembers.leftAt))),
    db.db
      .select({ managerId: projects.managerId, archivedAt: projects.archivedAt })
      .from(projects)
      .where(
        and(
          or(eq(projects.seniorId, userId), eq(projects.dropId, userId)),
          isNull(projects.archivedAt),
        ),
      ),
  ])
  if (!isCascadeInScope(managerId, [...teamRows, ...memberRows, ...ownedRows])) {
    throw apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
  await assertManagerMayWriteUser(db, managerId, userId)
}

/**
 * #1615 g3 (owner 2026-12-10): a MANAGER unarchive (team unarchive, project unarchive with cascade)
 * brings back the user and the team he is an active member of (`UserArchiveService.unarchivePairTx`).
 * Every such team must be his — archived or not, since the unarchive is what revives it — and there
 * must be one: a user on no team of his is not his to bring back. Projects stay archived.
 */
export async function assertUnarchiveCascadeInScope(
  db: ScopeDb,
  managerId: string,
  userId: string,
): Promise<void> {
  const teamRows = await db.db
    .select({ managerId: teams.managerId })
    .from(teamMembers)
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt)))
  if (!isUnarchiveCascadeInScope(managerId, teamRows)) {
    throw apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', HttpStatus.FORBIDDEN)
  }
}

/** At least one active team, and every one of them his. */
export function isUnarchiveCascadeInScope(
  managerId: string,
  rows: readonly { managerId: string | null }[],
): boolean {
  return rows.length > 0 && rows.every((r) => r.managerId === managerId)
}

/** Every row the archive cascade touches is a live team / project of his. */
export function isCascadeInScope(
  managerId: string,
  rows: readonly { managerId: string | null; archivedAt: Date | null }[],
): boolean {
  return rows.every((r) => r.managerId === managerId && r.archivedAt === null)
}

/** The writing actor as a service sees it (review round 1 on PR #1559, CR-M-2). */
export type WriteActor = { id: string; role: Role; impersonatorId?: string | undefined }

/**
 * Review round 1 on PR #1559 (CR-M-2, design §5 "Two gates"): the service re-runs the controller's
 * MANAGER gate, so no caller writes outside his scope. An ADMIN passes. The actor is required
 * (review round 2): a caller that forgets it does not compile, so no write skips the gate silently.
 */
export async function assertActorMayWriteUser(
  db: ScopeDb,
  actor: WriteActor,
  userId: string,
): Promise<void> {
  if (actor.role === 'MANAGER') await assertManagerMayWriteUser(db, actor.id, userId)
}

/**
 * Review round 2 on PR #1559 (SR-L-1): the MANAGER gate again, inside the write's transaction and
 * after a row lock on the target user, the way `UserArchiveService.archive` does it. The check
 * before the transaction answers 403 before anything is read; this one closes the gap between that
 * check and the write. An ADMIN write takes no extra lock. Returns the target's role read under the
 * lock (`undefined` for an ADMIN), so a gate that depends on it sees a concurrent role change
 * (round 4, SO-R3-2).
 */
export async function lockAndAssertActorMayWriteUser(
  tx: DrizzleTx,
  actor: WriteActor,
  userId: string,
): Promise<Role | undefined> {
  if (actor.role !== 'MANAGER') return undefined
  const [locked] = await tx
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .for('update')
  await assertManagerMayWriteUser({ db: tx }, actor.id, userId)
  // Stryker disable next-line OptionalChaining: equivalent — with no row the user is not exclusively
  // his, so the assertion above has already thrown and `?.` vs `.` is never observed.
  return locked?.role
}

/**
 * Owner 2026-12-01 (CR-M-1): a MANAGER may move his own drop out of the DROP role, as the ADMIN may.
 * The ADMIN path clears no tie, so while the user is still the drop of a live project or an active
 * member of a DROP team, the MANAGER change is refused instead of leaving the tie dangling.
 */
export async function assertManagerDropRoleChange(
  db: ScopeDb,
  actor: WriteActor,
  userId: string,
  currentRole: Role | undefined,
  nextRole: Role | undefined,
): Promise<void> {
  if (actor.role !== 'MANAGER' || currentRole !== 'DROP') return
  if (nextRole === undefined || nextRole === 'DROP') return
  const [dropProjects, dropTeams] = await Promise.all([
    db.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.dropId, userId), isNull(projects.archivedAt))),
    db.db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(
        and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt), eq(teams.type, 'DROP')),
      ),
  ])
  if (dropProjects.length > 0 || dropTeams.length > 0) {
    throw apiError('MANAGER_DROP_ROLE_LIVE_TIES', HttpStatus.CONFLICT)
  }
}
