import type { ReactNode } from 'react'
import { useAllUsers } from './manager-attribution'

/**
 * Shows an action only for the salary of a JUNIOR: an HR salary has no manager. A receiver the list
 * does not name (archived, or the list did not load) keeps the action: the API decides.
 */
export function JuniorSalaryOnly({
  receiverId,
  children,
}: {
  receiverId: string | null
  children: ReactNode
}) {
  const { data: users, isPending } = useAllUsers()
  const receiver = users?.find((u) => u.id === receiverId)
  return isPending || (receiver && receiver.role !== 'JUNIOR') ? null : children
}
