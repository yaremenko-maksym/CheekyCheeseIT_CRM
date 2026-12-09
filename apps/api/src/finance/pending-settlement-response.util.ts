import { HttpException, HttpStatus } from '@nestjs/common'
import type {
  PendingObligationDto,
  SessionUser,
  SettleObligationResponseDto,
  TransactionDto,
} from '@crm/shared'
import type { Transaction } from '../database/schema'
import { toTransactionDto } from './pending-settlement-mapper.util'

/**
 * The response a settle returns, built after the settlement has committed.
 *
 * ADMIN gets the obligation and the settled rows as they are.
 *
 * A MANAGER (PR #1603 fix round 9):
 * - gets the obligation without `creditorUserId`, `debtorUserId` and `payoutRequestId`
 *   (SO8 SO-3 / QA-MED-1 / SR-M-1): he never sees the IOU's parties or its payout link. It is
 *   built from an explicit field list (fix round 10, SR-L-2), so a field the DTO gains later
 *   reaches him only once it is added here;
 * - gets each settled row through `readForManager` — his own finance-list view, so a kept
 *   receipt never reaches him (fix round 8, SO7 SO-1). When that read-back refuses a row
 *   (403 out of scope, 404 gone), the settlement has still committed: he gets
 *   `created: []` and the server logs a warning (SO8 SO-2 / SR-L-1), instead of an error
 *   that would tell him the settle failed. Any other failure is rethrown.
 */
export async function settleResponseFor(input: {
  actorRole: SessionUser['role']
  obligation: PendingObligationDto
  created: Transaction[]
  readForManager: (id: string) => Promise<TransactionDto>
  warn: (message: string) => void
}): Promise<SettleObligationResponseDto> {
  const { actorRole, obligation, created, readForManager, warn } = input
  if (actorRole !== 'MANAGER') {
    return { obligation, created: created.map((c) => toTransactionDto(c)) }
  }
  const masked: SettleObligationResponseDto['obligation'] = {
    id: obligation.id,
    creditorUserId: null,
    debtorType: obligation.debtorType,
    debtorUserId: null,
    sourceTransactionId: obligation.sourceTransactionId,
    closingTransactionId: obligation.closingTransactionId,
    amount: obligation.amount,
    currency: obligation.currency,
    status: obligation.status,
    payoutRequestId: null,
    createdAt: obligation.createdAt,
    updatedAt: obligation.updatedAt,
  }
  try {
    return {
      obligation: masked,
      created: await Promise.all(created.map((c) => readForManager(c.id))),
    }
  } catch (err) {
    if (!isScopeRefusal(err)) throw err
    warn(
      `settleByCompany: MANAGER read-back of the settled rows refused (${err.getStatus()}) for obligation=${obligation.id}; returning created: []`,
    )
    return { obligation: masked, created: [] }
  }
}

function isScopeRefusal(err: unknown): err is HttpException {
  if (!(err instanceof HttpException)) return false
  const status = err.getStatus()
  return status === HttpStatus.FORBIDDEN || status === HttpStatus.NOT_FOUND
}
