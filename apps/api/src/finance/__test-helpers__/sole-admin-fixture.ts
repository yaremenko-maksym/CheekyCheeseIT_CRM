import { and, inArray, ne, sql } from 'drizzle-orm'

import { activeAdminWhere } from '../../common/active-admins'
import { users } from '../../database/schema'
import type { DrizzleTx } from '../../database/types'

/**
 * TEST-ONLY (company-account removal S2, design note D11). Integration specs share one database
 * and many of them insert their own ADMIN users, so a code path that reaches `resolveSoleAdmin`
 * would refuse with `FINANCE_SOLE_ADMIN_REQUIRED` because of another file's leftovers.
 *
 * Archives every active ADMIN except `adminId` in one `UPDATE … RETURNING` and returns
 * `restore()`, which un-archives exactly those rows and nothing else: an ADMIN that was already
 * archived before the call stays archived. Call it in `beforeEach` (or around the test) and
 * `restore()` in `afterEach`.
 */
export async function isolateSoleAdmin(
  db: Pick<DrizzleTx, 'update'>,
  adminId: string,
): Promise<() => Promise<void>> {
  const archived = await db
    .update(users)
    .set({ archivedAt: sql`now()` })
    .where(and(activeAdminWhere(), ne(users.id, adminId)))
    .returning({ id: users.id })
  const ids = archived.map((r) => r.id)
  return async () => {
    if (ids.length === 0) return
    await db.update(users).set({ archivedAt: null }).where(inArray(users.id, ids))
  }
}
