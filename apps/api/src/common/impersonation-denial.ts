import { HttpStatus, Logger } from '@nestjs/common'
import type { AuditAction } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { userAuditLog } from '../database/schema'
import { apiError } from './api-error'

/** The consent paths that refuse a decision made under "log in as" (backlog 215). */
export type ImpersonationDenialCode =
  | 'CONTRACT_SIGN_IMPERSONATION'
  | 'INVOICE_SIGN_IMPERSONATION'
  | 'NOTIFICATION_PREFERENCES_IMPERSONATION'
  | 'PAYOUT_REQUEST_IMPERSONATION'
  | 'PROJECT_DECISION_IMPERSONATION'
  | 'TOS_ACCEPT_IMPERSONATION'
  | 'SHARE_DECISION_IMPERSONATION'
  | 'SHARE_APPROVE_IMPERSONATION_FORBIDDEN'
  | 'SHARE_REJECT_IMPERSONATION_FORBIDDEN'

export interface ImpersonationDenial {
  code: ImpersonationDenialCode
  /** The real operator (`SessionUser.impersonatorId`). */
  actorId: string
  /** The impersonated employee (`SessionUser.id`). */
  targetId: string
  /** The HTTP route that was refused, e.g. `POST /tos/accept`. */
  path: string
}

const logger = new Logger('ImpersonationDenial')

export const IMPERSONATION_DENIED_ACTION = 'impersonation_denied' satisfies AuditAction

/**
 * Backlog 215: writes one `user_audit_log` row for a refused consent decision
 * under "log in as", then throws the same 403 envelope the path always threw.
 *
 * Callers invoke it before opening any transaction, on the base db handle, so
 * the row persists although the request fails. A failed audit write is logged
 * and swallowed: the caller still gets the 403, never a 500. `database.db` is
 * read inside the try so even a missing handle cannot turn the 403 into a 500.
 */
export async function denyUnderImpersonation(
  database: { db: Pick<DatabaseService['db'], 'insert'> },
  denial: ImpersonationDenial,
): Promise<never> {
  try {
    await database.db.insert(userAuditLog).values({
      actorId: denial.actorId,
      targetId: denial.targetId,
      action: IMPERSONATION_DENIED_ACTION,
      changes: {
        code: { before: null, after: denial.code },
        path: { before: null, after: denial.path },
      },
    })
  } catch (err) {
    logger.error(
      JSON.stringify({
        event: 'impersonation_denial_audit_failed',
        code: denial.code,
        path: denial.path,
        actorId: denial.actorId,
        targetId: denial.targetId,
        error: err instanceof Error ? err.message : String(err),
      }),
    )
  }
  throw apiError(denial.code, HttpStatus.FORBIDDEN)
}
