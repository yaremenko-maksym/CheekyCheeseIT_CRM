import { ForbiddenException, HttpStatus } from '@nestjs/common'
import type { Role, SessionUser } from '@crm/shared'
import type { DrizzleTx } from '../database/types'
import { apiError } from './api-error'
import { asLockedUser } from './as-locked-user'
import { lockUserRowsFirst } from './lock-order'

/**
 * The first lock of a write that decides on the caller's role: every `users` row it needs in one
 * ascending pass, the session user (and the ADMIN behind an impersonation) with them, so his role
 * holds until the commit. The checks made before the lock used his session role, so the locked one
 * must be the same: archived, or a role outside `allowed`, is a 403, another allowed role a 409.
 * After this call the role of `actor` is the locked one. An actor who is also one of the `others` is
 * locked once, in the stronger of the two. Returns the locked rows. `refusal` is the 403 of a role
 * outside `allowed`, for a write that has its own code for it.
 */
export async function lockSessionActor(
  tx: DrizzleTx,
  actor: SessionUser,
  others: ReadonlyArray<readonly [userId: string, strength: 'share' | 'no key update' | 'update']>,
  allowed: readonly Role[],
  refusal: () => Error = () => new ForbiddenException(),
): ReturnType<typeof lockUserRowsFirst> {
  const locked = await lockUserRowsFirst(tx, [
    [actor.id, 'share'],
    [actor.impersonatorId ?? actor.id, 'share'],
    ...others,
  ])
  const { role } = asLockedUser(actor, locked)
  if (!allowed.includes(role)) throw refusal()
  if (role !== actor.role) {
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
  }
  return locked
}
