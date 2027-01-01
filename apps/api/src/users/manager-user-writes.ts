import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull, or } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { isExclusivelyMine, type ScopeDb } from '../common/manager-scope'
import { asLockedUser } from '../common/as-locked-user'
import { lockUserRowsFirst } from '../common/lock-order'
import type { Role } from '@crm/shared'
import { projectMembers, projects, teamMembers, teams, type User } from '../database/schema'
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
 * The first statement of a user write: locks the actor (the impersonated user, under impersonation),
 * the real operator and `others` in one id order, and returns the rows. Refuses with `refusal` when
 * the actor's row no longer has the role the gates before the transaction passed him on; an archived
 * actor, and a real operator who is no active ADMIN any more, as `asLockedUser` does. The caller runs
 * its access gate before this, so a refused actor locks nobody, and once more after it. A write
 * on the actor himself locks him once, in the stronger of the two.
 */
export async function lockWriteActor(
  tx: DrizzleTx,
  actor: WriteActor,
  others: ReadonlyArray<readonly [userId: string, strength: 'share' | 'no key update' | 'update']>,
  refusal:
    | 'FORBIDDEN_INSUFFICIENT_ROLE'
    | 'DROP_ARCHIVE_ADMIN_ONLY'
    | 'DROP_CREATE_ADMIN_ONLY' = 'FORBIDDEN_INSUFFICIENT_ROLE',
): Promise<Array<Pick<User, 'id' | 'role' | 'archivedAt'>>> {
  const locked = await lockUserRowsFirst(tx, [
    [actor.id, 'share'],
    [actor.impersonatorId ?? actor.id, 'share'],
    ...others,
  ])
  if (asLockedUser(actor, locked).role !== actor.role) throw apiError(refusal, HttpStatus.FORBIDDEN)
  return locked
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
