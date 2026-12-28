import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import { users, type User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { AuditLogService } from './audit-log.service'
import { updateUserRow } from './user-write.util'
import { assertRoleUnchangedUnderLock } from './admin-user-update.service'
import { assertActorMayWriteUser, lockWriteActor, type WriteActor } from './manager-user-writes'

/** Helpers owned by the `UsersService` facade / sibling collaborators, passed in as bound callbacks. */
export interface SalaryHelpers {
  findById(id: string): Promise<User | undefined>
  diff: AuditLogService['diff']
  recordAudit: AuditLogService['record']
  proposeSeniorShareChangeInTx(
    tx: DrizzleTx,
    existing: Pick<User, 'id' | 'archivedAt' | 'seniorSharePercent'>,
    requestedPercent: number,
    actorId: string,
  ): Promise<{ pendingSeniorSharePercent: number | null } | null>
}

/**
 * `changeSalary`, extracted verbatim from `UsersService` (behavior-preserving leaf move).
 * `@Roles` stays on the controller handler; the `salary_change` record is written here, in the
 * write's transaction. Every `users` write goes through the shared `updateUserRow` choke point.
 */
export class SalaryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly helpers: SalaryHelpers,
  ) {}

  async changeSalary(
    id: string,
    data: {
      monthlySalary?: number | null
      salaryCurrency?: 'USDT' | 'USD' | 'EUR' | 'UAH'
      seniorSharePercent?: number
    },
    // Only consulted (and required) when `data.seniorSharePercent`
    // is actually present — every OTHER call of this method (monthlySalary /
    // salaryCurrency only) is unaffected and does not need to supply one.
    actorId: string | undefined,
    actor: WriteActor,
  ): Promise<User> {
    // Review round 1 on PR #1559 (CR-M-2): the MANAGER scope gate, also here in the service.
    await assertActorMayWriteUser(this.db, actor, id)
    const set: Record<string, unknown> = { updatedAt: new Date() }
    if (data.monthlySalary !== undefined)
      set.monthlySalary = data.monthlySalary != null ? String(data.monthlySalary) : null
    if (data.salaryCurrency !== undefined) set.salaryCurrency = data.salaryCurrency
    // task-pending-share (position 5): `seniorSharePercent` is DELIBERATELY
    // excluded from `set` — this was a second, un-gated direct-write door
    // onto the same column `adminUpdateUser` already routes through
    // proposal+confirmation (this endpoint had no role check at all, unlike
    // that one — closing it here, not widening it). See
    // `proposeSeniorShareChangeInTx`'s doc for the full reasoning.
    // Before the transaction: a missing user and a share with no requester are refused without a
    // lock. The role read here decides if a share is asked for; the write decides on the locked row.
    const existing = await this.helpers.findById(id)
    if (!existing) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    // task-648-fix-round-4 (SR-L-5): the same role gate `adminUpdateUser`
    // applies to its own propose (`effectiveRole === 'SENIOR'`). This
    // endpoint carries no `role` field, so the effective role is simply the
    // target's current one. Without this line the second door onto this
    // column opened a `USER_SENIOR_SHARE` proposal against a DROP/JUNIOR
    // target — a confirmation row for a share that role does not have,
    // hanging fail-closed forever because the client never offers those
    // buttons. Nothing was exploitable; the two doors onto one column simply
    // disagreed, which is the shape every finding on this path started as.
    //
    // Ignoring the field rather than 400-ing is deliberate: it is exactly
    // what `adminUpdateUser` does with the same input (its
    // `requestedSeniorSharePercent` ternary), and a gate that answers
    // differently depending on which endpoint you knock at is the drift this
    // is closing.
    const requestedSeniorSharePercent: number | undefined =
      existing.role === 'SENIOR' ? data.seniorSharePercent : undefined
    if (requestedSeniorSharePercent !== undefined && !actorId) {
      throw apiError('SHARE_CHANGE_REQUESTER_REQUIRED', HttpStatus.BAD_REQUEST)
    }
    return withDeadlockRetry(() =>
      this.db.db.transaction(async (tx) => {
        // Review round 2 on PR #1559 (SR-L-1): the MANAGER gate again, under the row lock.
        await lockWriteActor(tx, actor, [[id, 'no key update']])
        await assertActorMayWriteUser({ db: tx }, actor, id)
        const [before] = await tx.select().from(users).where(eq(users.id, id))
        if (!before) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
        // A share is asked for or not by the role read before the lock.
        if (data.seniorSharePercent !== undefined) {
          assertRoleUnchangedUnderLock(before.role, existing.role)
        }
        // `updateUserRow` compares against this row: archived, and what really changes.
        const updated = await updateUserRow(tx, id, before, set)
        // A role that moved since the first read is refused (409) by the propose itself.
        if (requestedSeniorSharePercent !== undefined && actorId) {
          const shareChangeResult = await this.helpers.proposeSeniorShareChangeInTx(
            tx,
            before,
            requestedSeniorSharePercent,
            actorId,
          )
          // Same stale-response fix as adminUpdateUser — see proposeSeniorShareChangeInTx's own doc.
          // task-648-fix-round-1 (SR-H-1): non-null for BOTH propose/cancel now.
          if (shareChangeResult)
            updated.pendingSeniorSharePercent = shareChangeResult.pendingSeniorSharePercent
        }
        await this.recordSalaryChange(tx, before, updated, actor)
        return updated
      }),
    )
  }

  /** The shape `AuditInterceptor` gives a user edit: one record per real change. */
  private async recordSalaryChange(
    tx: DrizzleTx,
    before: User,
    after: User,
    actor: WriteActor,
  ): Promise<void> {
    const changes = this.helpers.diff(before, after)
    if (Object.keys(changes).length === 0) return
    await this.helpers.recordAudit(
      {
        actorId: actor.impersonatorId ?? actor.id,
        targetId: after.id,
        action: 'salary_change',
        changes: actor.impersonatorId
          ? { ...changes, __impersonation: { before: null, after: true } }
          : changes,
      },
      tx,
    )
  }
}
