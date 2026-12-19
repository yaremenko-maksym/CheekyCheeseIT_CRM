import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { CreateProjectDto, SessionUser, UpdateProjectDto } from '@crm/shared'
import { projectPaymentTypeSchema } from '@crm/shared'
import { apiError } from '../common/api-error'
import { getHrScope, hrScopeCoversProject } from '../common/hr-access.service'
import { lockUserRowFirst } from '../common/lock-order'
import { isExclusivelyMine } from '../common/manager-scope'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import type { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { projects, users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { markProjectEditDirty, touchesProjectClient } from '../job-sourcing/dirty-producers'
import { isManagersProject } from './project-access.service'

/**
 * Field-scoped RBAC shared by create() and update(): the senior / drop share
 * overrides and `paymentType` may only be sent by ADMIN (an
 * explicit `null` counts as "sent"). Checked BEFORE the role gate of the
 * caller so an HR caller gets the more specific 403.
 */
export function assertFinanceFieldsAllowed(
  data: Pick<
    CreateProjectDto | UpdateProjectDto,
    'seniorSharePercentOverride' | 'dropSharePercentOverride' | 'paymentType'
  >,
  role: SessionUser['role'],
): void {
  if (role === 'ADMIN') return
  if (data.seniorSharePercentOverride !== undefined) {
    throw apiError('SENIOR_SHARE_OVERRIDE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }
  if (data.dropSharePercentOverride !== undefined) {
    throw apiError('DROP_SHARE_OVERRIDE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }
  if (data.paymentType !== undefined) {
    throw apiError('PAYMENT_TYPE_CHANGE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }
}

/**
 * The finance-field gate of `create()` and `update()`. Manager-role design §4.3 / §5: on his own
 * project a MANAGER changes the senior share (on edit through the existing senior approval, as ADMIN
 * does) and the drop share; owner OQ-3 gives him the same two at create, stored as ADMIN's create
 * stores them. Only `paymentType` stays refused to him (OQ-2). Every other role keeps
 * `assertFinanceFieldsAllowed`.
 */
export function assertWriteFinanceFieldsAllowed(
  data: Pick<
    CreateProjectDto | UpdateProjectDto,
    'seniorSharePercentOverride' | 'dropSharePercentOverride' | 'paymentType'
  >,
  role: SessionUser['role'],
): void {
  assertFinanceFieldsAllowed(role === 'MANAGER' ? { paymentType: data.paymentType } : data, role)
}

/**
 * Loads the user a `dropId` points at and asserts it is an active DROP user
 * (keeps the FK invariant `projects.dropId` -> users WHERE role = DROP).
 * `undefined` / `null` = no drop (regular senior project) -> `null`.
 */
export async function resolveActiveDropId(
  db: DatabaseService['db'],
  dropId: string | null | undefined,
): Promise<string | null> {
  if (dropId === undefined || dropId === null) return null
  const drop = await db.query.users.findFirst({ where: eq(users.id, dropId) })
  assertActiveDrop(drop)
  return drop.id
}

function assertActiveDrop<T extends Pick<User, 'role' | 'archivedAt'>>(
  drop: T | undefined,
): asserts drop is T {
  if (!drop) throw apiError('DROP_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (drop.role !== 'DROP') throw apiError('USER_NOT_DROP', HttpStatus.BAD_REQUEST)
  if (drop.archivedAt) throw apiError('DROP_ARCHIVED', HttpStatus.BAD_REQUEST)
}

/**
 * Review round 4 on PR #1559 (SR-R4-L-1, closes the SR-L-5 gap): inside the write's transaction,
 * lock the drop's user row and re-check it is still an active DROP. Setting a project's drop then
 * serialises with the MANAGER drop role-change gate (`assertManagerDropRoleChange`), which reads
 * the drop's live projects under the same row lock. No-op without a drop. Round 5 (SO-R4-7): for a
 * MANAGER the drop must still be exclusively his under the lock (`assertManagerMayStaff` ran before
 * the transaction).
 */
export async function lockActiveDrop(
  tx: DrizzleTx,
  dropId: string | null,
  actor: Pick<SessionUser, 'id' | 'role'>,
): Promise<void> {
  if (dropId === null) return
  const [drop] = await tx
    .select({ role: users.role, archivedAt: users.archivedAt })
    .from(users)
    .where(eq(users.id, dropId))
    .for('update')
  assertActiveDrop(drop)
  if (actor.role === 'MANAGER' && !(await isExclusivelyMine({ db: tx }, actor.id, dropId))) {
    throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
  }
}

/**
 * Review round 6 on PR #1559 (SO-R5-E2): the user-row locks of a project create, in one order
 * (senior, then drop). For a MANAGER the senior is locked and must still be exclusively his under
 * the lock (`assertManagerMayStaff` ran before the transaction); then the drop, as `lockActiveDrop`.
 */
export async function lockProjectStaff(
  tx: DrizzleTx,
  seniorId: string,
  dropId: string | null,
  actor: Pick<SessionUser, 'id' | 'role'>,
): Promise<void> {
  if (actor.role === 'MANAGER') {
    const senior = await lockExclusiveForManager(tx, actor, seniorId)
    // Round 7 (SO-R6-E2): the senior is still what create accepted before the transaction, and live.
    if (!senior) throw apiError('SENIOR_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (senior.role !== 'SENIOR' && senior.role !== 'ADMIN')
      throw apiError('USER_NOT_SENIOR_OR_ADMIN', HttpStatus.BAD_REQUEST)
    if (senior.archivedAt)
      throw apiError('ARCHIVED_USER_CANNOT_JOIN_PROJECT', HttpStatus.BAD_REQUEST)
  }
  await lockActiveDrop(tx, dropId, actor)
}

/**
 * The project row lock of everything that changes who confirms a DRAFT or what they answered: approve,
 * reject and a change of the drop. Always taken after the `users` rows those writes reference and
 * before the approval rows, so the three serialise: the aggregate is never computed from a set of approvers another transaction is changing.
 */
export async function lockProjectDecision(
  tx: DrizzleTx,
  projectId: string,
): Promise<
  | Pick<
      typeof projects.$inferSelect,
      'status' | 'seniorId' | 'dropId' | 'managerId' | 'archivedAt'
    >
  | undefined
> {
  const [row] = await tx
    .select({
      status: projects.status,
      seniorId: projects.seniorId,
      dropId: projects.dropId,
      managerId: projects.managerId,
      archivedAt: projects.archivedAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('no key update')
  return row
}

/**
 * The scope `ProjectsService.update` checked before its transaction, on the locked row: while the
 * edit waited or before its retry the project may have gone to another MANAGER, left the HR's teams
 * or been archived. Same answers: out of scope is 403 when ACTIVE and 404 otherwise (`assertAccess`),
 * a MANAGER's own archived project is 400 (`assertManagerProjectNotArchived`). ADMIN has no scope.
 */
async function assertStillInScope(
  tx: DrizzleTx,
  project: NonNullable<Awaited<ReturnType<typeof lockProjectDecision>>>,
  actor: Pick<SessionUser, 'id' | 'role'>,
): Promise<void> {
  if (actor.role !== 'MANAGER' && actor.role !== 'HR') return
  const inScope =
    actor.role === 'HR'
      ? hrScopeCoversProject(await getHrScope({ db: tx }, actor.id), project)
      : isManagersProject(project, actor)
  if (!inScope) {
    if (project.status === 'ACTIVE') throw new ForbiddenException()
    throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
  }
  if (actor.role === 'MANAGER' && project.archivedAt) {
    throw apiError('PROJECT_ALREADY_ARCHIVED', HttpStatus.BAD_REQUEST)
  }
}

/**
 * The write of `ProjectsService.update`. An edit of a client-deriving column commits with its roster
 * dirty row (r5 4.6 S5); a new drop is locked and re-checked in the same transaction (round 4).
 * A re-sent unchanged `dropId` is left out of the write (round 5, SO-R4-5): it was read without a
 * lock, so writing it back could restore a drop a concurrent write had just changed.
 * Any change of the drop (a clear included) runs under the project row lock, taken after the `users`
 * rows its writes reference (ascending id, CR-H-1 of #1712); when the locked row is still a DRAFT, `onDraftDropChange` gets the drop it really replaces, after the write.
 * Under that lock the project must still be in the scope of a MANAGER or an HR (`assertStillInScope`). An edit that keeps the drop takes no project lock and does not repeat it.
 * Exception: a new `managerId` in the same patch takes KEY SHARE on the manager's `users` row after the project.
 * No cycle: no code that locks a MANAGER `FOR UPDATE` then locks or writes a project.
 */
export async function writeProjectUpdate(
  db: DatabaseService['db'],
  project: typeof projects.$inferSelect,
  patch: Partial<typeof projects.$inferInsert>,
  resolvedDropId: string | null | undefined,
  actor: Pick<SessionUser, 'id' | 'role' | 'impersonatorId'>,
  onDraftDropChange: (tx: DrizzleTx, oldDropId: string | null) => Promise<void>,
): Promise<void> {
  const { dropId, ...rest } = patch
  const updateData = dropId === project.dropId ? rest : patch
  const changesDrop = resolvedDropId !== undefined && resolvedDropId !== project.dropId
  if (!changesDrop && !touchesProjectClient(updateData, project)) {
    await db.update(projects).set(updateData).where(eq(projects.id, project.id))
    return
  }
  await withDeadlockRetry(() =>
    db.transaction(async (tx) => {
      if (changesDrop && resolvedDropId) {
        // The new approval row names both: the person who proposes and the drop who is asked.
        const proposerId = actor.impersonatorId ?? actor.id
        for (const userId of [proposerId, resolvedDropId].sort()) {
          if (userId === resolvedDropId) await lockActiveDrop(tx, resolvedDropId, actor)
          else await lockUserRowFirst(tx, userId)
        }
      }
      const locked = changesDrop ? await lockProjectDecision(tx, project.id) : undefined
      if (locked) await assertStillInScope(tx, locked, actor)
      await tx.update(projects).set(updateData).where(eq(projects.id, project.id))
      if (locked?.status === 'DRAFT' && locked.dropId !== resolvedDropId) {
        await onDraftDropChange(tx, locked.dropId)
      }
      await markProjectEditDirty(tx, project.id, project, updateData)
    }),
  )
}

/**
 * Builds the column patch for `ProjectsService.update`. Pure: the logo FK
 * validation and drop resolution happen in the caller BEFORE this runs.
 * `seniorSharePercentOverride` is deliberately NOT written here (it goes
 * through the pending-share proposal instead).
 */
export function buildProjectUpdateData(
  data: UpdateProjectDto,
  resolvedDropId: string | null | undefined,
  dropOverrideEffective: number | null | undefined,
): Partial<typeof projects.$inferInsert> {
  const updateData: Partial<typeof projects.$inferInsert> = {
    updatedAt: new Date(),
  }
  if (data.name !== undefined) updateData.name = data.name
  if (data.companyName !== undefined) updateData.companyName = data.companyName
  if (data.domain !== undefined) updateData.domain = data.domain
  if (data.logoDocumentId !== undefined) {
    updateData.logoDocumentId = data.logoDocumentId ?? null
    // XOR invariant: setting documentId clears externalUrl. Without this the DB
    // CHECK would block an update from "external set" to "doc set". When the
    // caller also sent externalUrl, the block below overwrites this null.
    if (data.logoDocumentId !== null) {
      updateData.logoExternalUrl = null
    }
  }
  if (data.logoExternalUrl !== undefined) {
    updateData.logoExternalUrl = data.logoExternalUrl ?? null
    // Mirror invariant — setting external clears doc id when caller didn't
    // pass it. Skip if logoDocumentId was already set above to non-null.
    if (data.logoExternalUrl !== null && data.logoDocumentId === undefined) {
      updateData.logoDocumentId = null
    }
  }
  if (data.rate !== undefined) updateData.rate = data.rate
  if (data.currency !== undefined) updateData.currency = data.currency
  if (dropOverrideEffective !== undefined) {
    updateData.dropSharePercentOverride = dropOverrideEffective
  }
  if (resolvedDropId !== undefined) {
    updateData.dropId = resolvedDropId
  }
  if (data.techStack !== undefined) updateData.techStack = data.techStack ?? null
  if (data.teamSize !== undefined) updateData.teamSize = data.teamSize ?? null
  if (data.benefits !== undefined) updateData.benefits = data.benefits ?? null
  // paymentType is a NOT NULL enum column — validate the loose write value and
  // only apply a real value (null is ignored: you cannot clear a NOT NULL enum).
  if (data.paymentType !== undefined && data.paymentType !== null) {
    updateData.paymentType = projectPaymentTypeSchema.parse(data.paymentType)
  }
  if (data.salaryReview !== undefined) updateData.salaryReview = data.salaryReview ?? null
  if (data.corpTech !== undefined) updateData.corpTech = data.corpTech ?? null
  if (data.notesGeneral !== undefined) updateData.notesGeneral = data.notesGeneral ?? null
  return updateData
}
