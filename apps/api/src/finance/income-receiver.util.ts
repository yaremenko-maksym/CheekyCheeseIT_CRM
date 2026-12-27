import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import { projects, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertProjectActive } from '../projects/project-status.util'
import { LOCKED_PROJECT, type IncomeProject } from './admin-income-project.policy'

/**
 * The ADMIN-named income receiver rule (both income routes): any active ADMIN, or the
 * project's own active MANAGER (owner 2026-12-10 — the cash lands in his hands, so his holding
 * rises; the row's manager-share snapshot is unaffected). Any other MANAGER gets
 * FINANCE_INCOME_RECEIVER_NOT_ALLOWED; every other refusal keeps the historical
 * FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN.
 *
 * D-INCOME: a MANAGER actor (both routes; naming himself takes the self path, never this rule) may
 * name only an active partner — an ADMIN not archived and not demoted (`admin_until IS NULL`,
 * the `allowedCashPartySql` rule); anyone else, or an unknown user, is 403
 * FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED.
 */
export function namedIncomeReceiver(
  receiver:
    { id: string; role: string; archivedAt: Date | null; adminUntil: string | null } | undefined,
  projectManagerId: string | null,
  actorRole: SessionUser['role'],
): string {
  if (actorRole === 'MANAGER') {
    if (receiver?.role === 'ADMIN' && !receiver.archivedAt && !receiver.adminUntil) {
      return receiver.id
    }
    throw apiError('FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED', HttpStatus.FORBIDDEN)
  }
  if (receiver?.role === 'ADMIN' && !receiver.archivedAt) return receiver.id
  if (receiver?.role === 'MANAGER') {
    if (!receiver.archivedAt && receiver.id === projectManagerId) return receiver.id
    throw apiError('FINANCE_INCOME_RECEIVER_NOT_ALLOWED', HttpStatus.BAD_REQUEST)
  }
  throw apiError('FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN', HttpStatus.BAD_REQUEST)
}

/**
 * #1622 Concurrency design: the binding receiver check, run by `lockIncomeRows` inside the insert's own
 * transaction, before `resolveManagerShareSnapshot`. Lock order: the named receiver's `users`
 * row `FOR SHARE`, then the income's `projects` row `FOR SHARE` (users before projects, as the
 * other MANAGER write paths order them). Until commit, neither the receiver's role / archive
 * nor the project's `managerId` / `status` can change, so a MANAGER receiver is booked only while he is
 * the project's active manager, and the share snapshot reads the same locked project row. Returns that
 * row for the route's own project rules.
 */
async function lockNamedReceiverAndProject(
  dbtx: DrizzleTx,
  receiverId: string,
  projectId: string,
  actorRole: SessionUser['role'],
): Promise<IncomeProject> {
  const [receiver] = await dbtx
    .select({
      id: users.id,
      role: users.role,
      archivedAt: users.archivedAt,
      adminUntil: users.adminUntil,
    })
    .from(users)
    .where(eq(users.id, receiverId))
    .for('share')
  // SR-L-1: the pre-transaction status guard read the project unlocked; re-run the same
  // guard (same codes) on the locked row, before the receiver rule, as the pre-check orders them.
  const project = assertProjectActive(
    (
      await dbtx
        .select({ managerId: projects.managerId, ...LOCKED_PROJECT })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for('share')
    )[0],
  )
  namedIncomeReceiver(receiver, project.managerId, actorRole)
  return project
}

/**
 * First statement of the insert's transaction: every `users` row the income references `FOR SHARE`,
 * in one ascending id order, then the project (`lock-order.ts`; a person's archive takes them in the
 * same order). The checks made before the transaction run again on the locked rows: the named
 * receiver's rule, and `assertProjectActive` and the route's own `assertRouteProject` with or without
 * one. A MANAGER who receives the money himself is among the locked people, so
 * `assertManagerIncomeScope` reads his state under the lock.
 */
export async function lockIncomeRows(
  dbtx: DrizzleTx,
  project: Pick<typeof projects.$inferSelect, 'id' | 'seniorId' | 'dropId' | 'managerId'>,
  receiverId: string,
  namedReceiverId: string | null,
  currentUser: SessionUser,
  assertRouteProject: (locked: IncomeProject) => void,
): Promise<void> {
  const people = [
    receiverId,
    currentUser.id,
    currentUser.impersonatorId,
    project.seniorId,
    project.dropId,
    project.managerId,
  ]
  await lockUserRowsFirst(
    dbtx,
    people.flatMap((id) => (id ? [[id, 'share'] as const] : [])),
  )
  if (namedReceiverId) {
    assertRouteProject(
      await lockNamedReceiverAndProject(dbtx, namedReceiverId, project.id, currentUser.role),
    )
    return
  }
  const [locked] = await dbtx
    .select(LOCKED_PROJECT)
    .from(projects)
    .where(eq(projects.id, project.id))
    .for('share')
  assertRouteProject(assertProjectActive(locked))
}
