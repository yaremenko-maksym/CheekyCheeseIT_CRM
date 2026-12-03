import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import type { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'

/**
 * Manager-role plan PR 3b (part 2): a MANAGER runs sourcing only for the people he reads
 * (`getManagerScope.readableUserIds` — his live teams' active members, his live projects' senior,
 * drop and active members, and the untied users he created). True when at least one of `userIds`
 * is readable; an empty list is never in scope.
 */
export async function managerReadsAnyOf(
  db: DatabaseService,
  managerId: string,
  userIds: readonly string[],
): Promise<boolean> {
  const { readableUserIds } = await getManagerScope(db, managerId)
  return userIds.some((id) => readableUserIds.has(id))
}

/** Marks a sourcing WRITE; `hidden` is a by-id write's own not-found error. */
export type SourcingWrite = { hidden?: Error }

/** The write marker with no by-id row to hide; a by-id write spreads it and adds its `hidden`. */
export const SOURCING_WRITE: Readonly<SourcingWrite> = Object.freeze({})

/**
 * The MANAGER branch of `JobSourcingService.assertCanAccessSenior`. A senior he does not read is
 * the coded 403, or `write.hidden` for a by-id row, so a foreign id answers like a missing one
 * (PR #1579 S6-1). A write also needs an exclusively-his user of role SENIOR, else 403
 * `MANAGER_USER_NOT_EXCLUSIVE` (S6-4, the #1559 write pattern). Checked before the write, outside
 * its transaction (Concurrency design CD-1).
 */
export async function assertManagerSourcingAccess(
  db: DatabaseService,
  managerId: string,
  seniorId: string,
  write?: SourcingWrite,
): Promise<void> {
  if (!(await managerReadsAnyOf(db, managerId, [seniorId]))) {
    throw write?.hidden ?? apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
  }
  if (!write) return
  const [target] = await db.db
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, seniorId))
    .limit(1)
  if (target?.role !== 'SENIOR' || !(await isExclusivelyMine(db, managerId, seniorId))) {
    throw apiError('MANAGER_USER_NOT_EXCLUSIVE', HttpStatus.FORBIDDEN)
  }
}
