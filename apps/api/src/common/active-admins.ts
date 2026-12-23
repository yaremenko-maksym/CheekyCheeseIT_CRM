/**
 * The single definition of "an active admin": a user whose role is ADMIN and who is not archived.
 *
 * Three consumers share it so the definition cannot drift:
 *  - source-health messages (ADR 2026-10-25 section 11): the immediate alert and the Monday report
 *    go to `activeAdminIds`, so "who receives operational data" has one place to review;
 *  - finance (company-account removal S2, design note D2/D3): `resolveSoleAdmin` locks the one row
 *    matching `activeAdminWhere()`;
 *  - the public contact form: `ContactService.submit` sends the visitor's request to them.
 */
import { and, eq, isNull } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'

export function activeAdminWhere(): SQL {
  // `and()` of two defined conditions never returns undefined; the type says it can.
  return and(eq(users.role, 'ADMIN'), isNull(users.archivedAt)) as SQL
}

export async function activeAdminIds(q: Pick<DrizzleTx, 'select'>): Promise<string[]> {
  const rows = await q.select({ id: users.id }).from(users).where(activeAdminWhere())
  return rows.map((r) => r.id)
}
