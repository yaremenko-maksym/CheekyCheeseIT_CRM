import { HttpStatus } from '@nestjs/common'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { activeAdminWhere } from '../common/active-admins'
import { apiError } from '../common/api-error'

export interface SoleAdmin {
  id: string
  walletUsdtErc20: string | null
}

/**
 * The one active ADMIN who carries every former company obligation and payout after the company
 * account is removed (company-account removal S2, design note D3). Exactly one active ADMIN must
 * exist; zero or two-plus refuses with 409 `FINANCE_SOLE_ADMIN_REQUIRED`. There is deliberately no
 * fallback to "the first admin": a second admin means the owner has not decided who carries the
 * money, and guessing would book it on the wrong person.
 *
 * Lock: the row is read `FOR SHARE`, not `FOR UPDATE` (task file "Concurrency design"). A
 * transaction that already holds `FOR KEY SHARE` on this user (`lockUserRowFirst`, or implicitly an
 * FK insert that references the admin) would deadlock against a twin if it upgraded to
 * `FOR UPDATE`. `FOR SHARE` is compatible with `FOR KEY SHARE` and with itself, and still blocks
 * every `UPDATE` of the row (role change, archive, wallet change) until the caller commits, so the
 * admin and wallet read here stay true for the whole write.
 *
 * Call order: inside the write transaction, call this before the transaction takes any
 * `FOR UPDATE` / `FOR NO KEY UPDATE` lock on the admin's row and before the manager write lock.
 * Calling it after FK inserts that reference the admin is fine (not an upgrade conflict).
 *
 * A null wallet is returned as is: the payout path that needs a wallet throws its existing
 * wallet-not-set error.
 */
export async function resolveSoleAdmin(tx: DrizzleTx): Promise<SoleAdmin> {
  const rows = await tx
    .select({ id: users.id, walletUsdtErc20: users.walletUsdtErc20 })
    .from(users)
    .where(activeAdminWhere())
    .orderBy(users.id)
    // Two rows are enough to tell "exactly one" from "more than one".
    .limit(2)
    .for('share')
  const [admin, another] = rows
  if (!admin || another) {
    throw apiError('FINANCE_SOLE_ADMIN_REQUIRED', HttpStatus.CONFLICT)
  }
  return admin
}
