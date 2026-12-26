import { useQuery } from '@tanstack/react-query'
import type { TransactionDto } from '@crm/shared'
import { api } from '@/lib/axios'
import { MANAGER_FIRST_WRITABLE_MONTH, type UserOption } from '../dialogs/create-transaction/shared'

/**
 * The rows `PATCH /transactions/:id/manager-attribution` takes, as far as the row itself tells: an
 * unpaid SALARY after the legacy months, or an expense shared with a manager. That the salary is a
 * junior's is not on the row, so the menu item reads it from the users list (`JuniorSalaryOnly`).
 */
export function isManagerAttributionRow(tx: TransactionDto): boolean {
  if (tx.type === 'EXPENSE') return tx.expenseScope === 'MANAGER_SETTLEMENT'
  return (
    tx.type === 'SALARY' &&
    tx.status !== 'PAID' &&
    !!tx.salaryMonth &&
    tx.salaryMonth >= MANAGER_FIRST_WRITABLE_MONTH
  )
}

/** The active users: the query the other finance dialogs keep under the same key. */
export function useAllUsers(enabled = true) {
  return useQuery<UserOption[]>({
    queryKey: ['users-all'],
    queryFn: () => api.get<UserOption[]>('/users').then((r) => r.data),
    enabled,
  })
}
