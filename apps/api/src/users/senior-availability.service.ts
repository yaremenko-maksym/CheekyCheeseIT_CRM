import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { eq, sql } from 'drizzle-orm'
import { seniorAvailabilitySchema, type SeniorAvailabilityDto } from '@crm/shared'
import { apiError } from '../common/api-error'
import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import { DatabaseService } from '../database/database.service'
import { seniorAvailability, users, type SeniorAvailabilityRow } from '../database/schema'
import { AuditLogService } from './audit-log.service'
import { loadUserById } from './user-read.util'

/** The stored row as the wire shape; the CHECK pairs FREE with its day. */
export function toAvailabilityDto(
  row: Pick<SeniorAvailabilityRow, 'status' | 'availableFrom'> | undefined,
): SeniorAvailabilityDto | null {
  if (row === undefined) return null
  if (row.status === 'BUSY') return { status: 'BUSY' }
  return row.availableFrom === null ? null : { status: 'FREE', availableFrom: row.availableFrom }
}

/**
 * A senior's own availability (vacancy-queue design §5.2), set where the HR queue card reads it.
 *
 * RBAC, viewer → target (read and write alike):
 *   - SENIOR → self: allowed;
 *   - ADMIN → any active SENIOR: allowed (another role or an archived user: 404);
 *   - MANAGER → an active SENIOR (issue #1615 group 2, owner 2026-12-10 chat: read + write): read
 *     when the senior is in his read scope (`getManagerScope`), write only when the senior is
 *     exclusively his (`isExclusivelyMine`). Anything else is 403, the users module's answer to a
 *     MANAGER out of scope, and the same for a missing user, so it does not reveal existence.
 *     A write re-decides exclusivity inside its transaction under `lockExclusiveForManager` (the
 *     senior's `users` row FOR UPDATE, before the availability row) and re-validates the locked
 *     row (an active SENIOR, else 403); the check before the transaction is only the fast 403.
 *     ADMIN and SENIOR-self writes take the same `users` row FOR UPDATE first (one lock order);
 *   - every other pair (SENIOR → another senior, HR, JUNIOR, DROP → anyone): 403.
 * The 403 is decided from the viewer alone, before the target is read, so it says nothing about
 * whether the target exists. HR sees a senior's availability only on the queue card, inside its
 * own scope (`seniorRows`), never here. The viewer's role is read fresh, not taken from the token.
 *
 * Every change is audit-logged (`availability_change`) in the same transaction as the write. The
 * actor is the real operator (`impersonatorId ?? viewer`, as `AuditInterceptor` does), and an
 * impersonated write carries the same `__impersonation` marker. `record()` is called directly,
 * not via `@AuditLog`: that interceptor diffs the `users` row, which an availability write never
 * touches.
 */
@Injectable()
export class SeniorAvailabilityService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auditLog: AuditLogService,
  ) {}

  async get(viewerId: string, targetId: string): Promise<SeniorAvailabilityDto | null> {
    await this.authorize(viewerId, targetId, false)
    return this.read(this.db.db, targetId)
  }

  async set(
    viewerId: string,
    targetId: string,
    body: unknown,
    impersonatorId?: string,
  ): Promise<SeniorAvailabilityDto> {
    const dto = seniorAvailabilitySchema.parse(body)
    // the fast 403; a MANAGER's exclusivity is decided again under the lock below
    const viewer = await this.authorize(viewerId, targetId, true)
    const availableFrom = dto.status === 'FREE' ? dto.availableFrom : null
    await this.db.db.transaction(async (tx) => {
      // Concurrency design: every writer locks the senior's `users` row FOR UPDATE first, then the
      // availability row, then the audit insert. One order for all roles: no deadlock between a
      // MANAGER and an ADMIN / SENIOR writer, and the audit `before` is the value replaced.
      if (viewer.role === 'MANAGER') {
        const senior = await lockExclusiveForManager(tx, viewer, targetId)
        if (senior?.role !== 'SENIOR' || senior.archivedAt !== null) throw new ForbiddenException()
      } else {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, targetId)).for('update')
      }
      const before = await this.read(tx, targetId)
      await tx
        .insert(seniorAvailability)
        .values({ userId: targetId, status: dto.status, availableFrom })
        .onConflictDoUpdate({
          target: seniorAvailability.userId,
          set: { status: dto.status, availableFrom, updatedAt: sql`now()` },
        })
      if (JSON.stringify(before) === JSON.stringify(dto)) return
      await this.auditLog.record(
        {
          actorId: impersonatorId ?? viewerId,
          targetId,
          action: 'availability_change',
          changes: {
            availability: { before, after: dto },
            ...(impersonatorId ? { __impersonation: { before: null, after: true } } : {}),
          },
        },
        tx,
      )
    })
    return dto
  }

  private async read(
    conn: Pick<DatabaseService['db'], 'select'>,
    targetId: string,
  ): Promise<SeniorAvailabilityDto | null> {
    const rows = await conn
      .select({
        status: seniorAvailability.status,
        availableFrom: seniorAvailability.availableFrom,
      })
      .from(seniorAvailability)
      .where(eq(seniorAvailability.userId, targetId))
    return toAvailabilityDto(rows[0])
  }

  /** Returns the viewer it loaded, so a write can take the MANAGER lock with his fresh role. */
  private async authorize(
    viewerId: string,
    targetId: string,
    write: boolean,
  ): Promise<{ id: string; role: string }> {
    const viewer = await loadUserById(this.db.db, viewerId)
    if (viewer === undefined || viewer.archivedAt !== null) throw new ForbiddenException()
    if (viewer.role === 'SENIOR' && viewer.id === targetId) return viewer
    if (viewer.role === 'MANAGER') {
      await this.authorizeManager(viewer.id, targetId, write)
      return viewer
    }
    if (viewer.role !== 'ADMIN') throw new ForbiddenException()
    const target = await loadUserById(this.db.db, targetId)
    if (target === undefined || target.role !== 'SENIOR' || target.archivedAt !== null) {
      throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    }
    return viewer
  }

  private async authorizeManager(
    managerId: string,
    targetId: string,
    write: boolean,
  ): Promise<void> {
    const target = await loadUserById(this.db.db, targetId)
    if (target === undefined || target.role !== 'SENIOR' || target.archivedAt !== null) {
      throw new ForbiddenException()
    }
    const allowed = write
      ? await isExclusivelyMine(this.db, managerId, targetId)
      : (await getManagerScope(this.db, managerId)).readableUserIds.has(targetId)
    if (!allowed) throw new ForbiddenException()
  }
}
