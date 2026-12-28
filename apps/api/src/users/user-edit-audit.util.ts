import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { AuditLogService } from './audit-log.service'
import type { WriteActor } from './manager-user-writes'

export type UserEditAction =
  | 'profile_edit'
  | 'role_change'
  | 'requisites_edit'
  | 'note_set'
  | 'salary_change'

/** The person's row as this transaction sees it: call it under the row lock. */
export async function readUserRow(tx: DrizzleTx, id: string): Promise<User> {
  const [row] = await tx.select().from(users).where(eq(users.id, id))
  if (!row) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
  return row
}

/**
 * The record of a user edit, on the transaction of the write, so the two commit or fail together:
 * the diff of the locked row and the row the edit left, nothing when they match. A change of the
 * legal name has a record of its own too. Under impersonation the actor is the real operator.
 */
export async function recordUserEdit(
  tx: DrizzleTx,
  audit: Pick<AuditLogService, 'diff' | 'record'>,
  action: UserEditAction,
  actor: WriteActor,
  before: User,
  after: User,
): Promise<void> {
  const changes = audit.diff(before, after)
  if (Object.keys(changes).length === 0) return
  const marker = actor.impersonatorId ? { __impersonation: { before: null, after: true } } : {}
  const record = (recorded: typeof action | 'legal_name_change', what: typeof changes) =>
    audit.record(
      {
        actorId: actor.impersonatorId ?? actor.id,
        targetId: after.id,
        action: recorded,
        changes: { ...what, ...marker },
      },
      tx,
    )
  const legalFullName = changes['legalFullName']
  if (legalFullName) await record('legal_name_change', { legalFullName })
  await record(action, changes)
}
