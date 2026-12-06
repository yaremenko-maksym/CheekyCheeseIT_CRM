import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { apiError } from './api-error'
import type { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'

/**
 * Manager-role plan PR 3 (SPEC-M-1, AC 4; design §5 "Set `projects.managerId`, change
 * `teams.managerId`": ADMIN yes, MANAGER no). The ADMIN-only setter behind the optional `managerId`
 * of the project and team update bodies. `undefined` (key absent) = no change; `null` clears; an id
 * must name an active MANAGER. Every other role is refused, whatever the value.
 */
export async function resolveManagerAssignment(
  db: Pick<DatabaseService, 'db'>,
  managerId: string | null | undefined,
  actor: Pick<SessionUser, 'role'>,
): Promise<string | null | undefined> {
  if (managerId === undefined) return undefined
  if (actor.role !== 'ADMIN') throw apiError('MANAGER_ASSIGN_ADMIN_ONLY', HttpStatus.FORBIDDEN)
  if (managerId === null) return null
  await assertAssignableManager(db, managerId)
  // R10-L-3: a body uuid may be uppercase; callers compare it with the stored (lowercase) manager id.
  return managerId.toLowerCase()
}

/** 400 `MANAGER_ASSIGN_NOT_A_MANAGER` unless the id names an active MANAGER. */
export async function assertAssignableManager(
  db: Pick<DatabaseService, 'db'>,
  managerId: string,
): Promise<void> {
  const [target] = await db.db
    .select({ role: users.role, archivedAt: users.archivedAt })
    .from(users)
    .where(eq(users.id, managerId))
    .limit(1)
  if (!isAssignableManager(target)) {
    throw apiError('MANAGER_ASSIGN_NOT_A_MANAGER', HttpStatus.BAD_REQUEST)
  }
}

/** An existing, non-archived MANAGER. */
export function isAssignableManager(
  target: { role: string; archivedAt: Date | null } | undefined,
): boolean {
  return target !== undefined && target.role === 'MANAGER' && target.archivedAt === null
}
