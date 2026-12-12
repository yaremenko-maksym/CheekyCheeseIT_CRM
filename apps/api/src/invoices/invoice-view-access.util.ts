import { HttpStatus } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { Transaction } from '../database/schema'
import { getCounterpartyId } from './invoice-counterparty.util'

/**
 * RBAC for `getInvoice`: ADMIN see everything; everyone else
 * must be the counterparty. Throws 403 with a Russian message.
 * Issue #1615 group 5: a MANAGER also opens the invoice of a row in his snapshot scope
 * (`inManagerScope`, probed by the caller with `managerSnapshotScope`); no other role reads it.
 */
export function assertCanViewInvoice(
  viewer: SessionUser,
  tx: Transaction,
  inManagerScope = false,
): void {
  if (viewer.role === 'ADMIN') return
  if (getCounterpartyId(tx) === viewer.id) return
  if (viewer.role === 'MANAGER' && inManagerScope) return
  throw apiError('INVOICE_ACCESS_DENIED', HttpStatus.FORBIDDEN)
}
