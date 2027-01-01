import type { TransactionDto } from '@crm/shared'
import { expect, it } from 'vitest'
import { partiesFor } from '../transaction-row/tx-parties'

const VIEWER = { id: 'mgr', displayName: 'Ірина', role: 'MANAGER' }
const payout = (over: Partial<TransactionDto> = {}) =>
  ({ type: 'MANAGER_PAYOUT', receiverId: null, receiverName: null, ...over }) as TransactionDto

it('a MANAGER is the receiver of his own payout that names none, by id and by name', () => {
  expect(partiesFor(payout(), VIEWER, 'Компанія')?.to).toMatchObject({ id: 'mgr', name: 'Ірина' })
})

it('a receiver that is named stays', () => {
  const named = payout({ receiverId: 'x', receiverName: 'Олег' })
  expect(partiesFor(named, VIEWER, 'Компанія')?.to).toMatchObject({ id: 'x', name: 'Олег' })
})
