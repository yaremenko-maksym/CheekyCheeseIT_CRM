import { ConflictException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common'
import { and, desc, eq, sql } from 'drizzle-orm'
import { apiError } from '../common/api-error'
import { denyUnderImpersonation } from '../common/impersonation-denial'
import { DatabaseService } from '../database/database.service'
import { isUniqueViolation } from '../database/pg-errors'
import { tosAcceptances, tosVersions } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * Onboarding Phase 6A — Terms of Service.
 *
 * Single active version globally (partial unique index `WHERE is_active = true`).
 * `publish` atomically deactivates the previous active row and inserts a new
 * row with `version = max + 1`, `isActive = true`.
 *
 * `accept` is idempotent via `INSERT … ON CONFLICT (user_id, tos_version_id) DO NOTHING`.
 * This is race-safe: even if two concurrent requests pass the pre-check simultaneously,
 * only one INSERT wins and the other gets an empty RETURNING — we then fetch the
 * existing row. The UNIQUE constraint on (user_id, tos_version_id) is the source of truth.
 */

@Injectable()
export class TosService {
  constructor(private readonly db: DatabaseService) {}

  async getCurrent() {
    const row = await this.db.db.query.tosVersions.findFirst({
      where: (tbl, { eq }) => eq(tbl.isActive, true),
    })
    return row ?? null
  }

  async listAll() {
    return this.db.db.query.tosVersions.findMany({
      orderBy: (tbl, { desc }) => desc(tbl.version),
    })
  }

  async publish({
    bodyMarkdown,
    createdByUserId,
  }: {
    bodyMarkdown: string
    createdByUserId: string
  }) {
    return this.db.db.transaction(async (tx: DrizzleTx) => {
      const rows = (await tx
        .select({ max: sql<number | null>`MAX(${tosVersions.version})` })
        .from(tosVersions)
        .execute()) as Array<{ max: number | null }>
      const nextVersion = (rows[0]?.max ?? 0) + 1

      await tx.update(tosVersions).set({ isActive: false }).where(eq(tosVersions.isActive, true))

      let inserted: typeof tosVersions.$inferSelect | undefined
      try {
        ;[inserted] = await tx
          .insert(tosVersions)
          .values({
            version: nextVersion,
            bodyMarkdown,
            isActive: true,
            createdByUserId,
          })
          .returning()
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          // Concurrent publish already inserted an active row — surface as 409
          // instead of a raw 500. The deactivate+insert dance is atomic per tx,
          // but two simultaneous callers can still race past the deactivate step.
          throw new ConflictException('DUPLICATE_ACTIVE_TOS')
        }
        throw err
      }

      if (!inserted) throw new Error('Failed to insert ToS version')
      return inserted
    })
  }

  /**
   * Returns the latest ToS acceptance for a given user, joined with the
   * version number. Returns null if the user has never accepted any ToS.
   *
   * Used by the profile endpoint to surface tosAcceptedAt / tosVersion
   * to ADMIN viewers (PR-1 Documents redesign).
   */
  async getLatestAcceptanceForUser(
    userId: string,
  ): Promise<{ acceptedAt: Date; tosVersion: number } | null> {
    const rows = await this.db.db
      .select({
        acceptedAt: tosAcceptances.acceptedAt,
        tosVersion: tosVersions.version,
      })
      .from(tosAcceptances)
      .innerJoin(tosVersions, eq(tosAcceptances.tosVersionId, tosVersions.id))
      .where(eq(tosAcceptances.userId, userId))
      .orderBy(desc(tosAcceptances.acceptedAt))
      .limit(1)
    const row = rows[0]
    if (!row) return null
    return { acceptedAt: row.acceptedAt, tosVersion: row.tosVersion }
  }

  async accept({
    userId,
    ip,
    userAgent,
    impersonatorId,
    openedByUserId,
    tosVersionId,
  }: {
    userId: string
    ip: string | null
    userAgent: string | null
    /**
     * Fix-раунд 3 (task-680, SR-M-3). Set from `SessionUser.impersonatorId`
     * at the controller — mirrors the identical guard closed for contract
     * signing (`SignedContractsService.sign`, SR-M-2): an ADMIN under
     * «войти как» must not be able to record the impersonated employee's
     * ToS acceptance for them — the row would carry the ADMIN's IP /
     * user-agent as proof of a consent the employee never gave. Checked
     * FIRST, before `getCurrent()` or any DB write, so an impersonated
     * accept attempt leaves zero trace in `tos_acceptances` (backlog 215:
     * only the denial row in `user_audit_log`).
     *
     * Required, not optional (SR-M-2 pattern) — a future caller that
     * forgets to pass it fails to compile instead of silently passing the
     * guard. The sole caller (`TosController.accept`) already resolves
     * `user.impersonatorId ?? null`.
     */
    impersonatorId: string | null
    /** #1730 QA-L-4: whose wizard sent this (`acceptTosSchema`); not read under impersonation. */
    openedByUserId: string | undefined
    /** The version that was on the screen; undefined from an older web client. */
    tosVersionId: string | undefined
  }) {
    if (impersonatorId) {
      return denyUnderImpersonation(this.db, {
        code: 'TOS_ACCEPT_IMPERSONATION',
        actorId: impersonatorId,
        targetId: userId,
        path: 'POST /tos/accept',
      })
    }

    if (openedByUserId?.toLowerCase() !== userId) {
      throw apiError('TOS_ACCEPT_ACCOUNT_CHANGED', HttpStatus.CONFLICT)
    }

    const active = await this.getCurrent()
    if (!active) throw new NotFoundException('No active ToS version')

    // Atomic idempotent upsert: INSERT … ON CONFLICT (user_id, tos_version_id) DO NOTHING.
    // Race-safe: concurrent requests compete at the DB level; the UNIQUE constraint
    // guarantees only one row is ever inserted. If RETURNING is empty, the row already
    // existed — fetch it explicitly.
    const acceptedVersionId = tosVersionId ?? active.id
    const insert = (db: Pick<DrizzleTx, 'insert'>) =>
      db
        .insert(tosAcceptances)
        .values({
          userId,
          tosVersionId: acceptedVersionId,
          acceptedIp: ip,
          acceptedUserAgent: userAgent,
        })
        .onConflictDoNothing()
        .returning()

    // FOR SHARE: `publish` updates the active row, so a publication either waits for this commit or is
    // seen here (read committed checks the condition again after the wait). FOR KEY SHARE would not do.
    const [inserted] = tosVersionId
      ? await this.db.db.transaction(async (tx) => {
          const [shown] = await tx
            .select({ id: tosVersions.id })
            .from(tosVersions)
            .where(and(eq(tosVersions.id, tosVersionId), eq(tosVersions.isActive, true)))
            .for('share')
          if (!shown) throw apiError('TOS_VERSION_CHANGED', HttpStatus.CONFLICT)
          return insert(tx)
        })
      : await insert(this.db.db)

    if (inserted) return inserted

    // Row already existed (conflict suppressed) — return the existing acceptance.
    const existing = await this.db.db.query.tosAcceptances.findFirst({
      where: and(
        eq(tosAcceptances.userId, userId),
        eq(tosAcceptances.tosVersionId, acceptedVersionId),
      ),
    })
    if (!existing) throw new Error('Failed to resolve ToS acceptance after conflict')
    return existing
  }
}
