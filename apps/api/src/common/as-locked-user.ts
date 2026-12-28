import { HttpStatus } from '@nestjs/common'
import type { Role } from '@crm/shared'
import { apiError } from './api-error'

const forbidden = () => apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)

/**
 * The session user (the impersonated one, under impersonation) with the role of his locked `users`
 * row, so a gate after the lock decides on the role he has until the commit. An archived user has no
 * rights left, and an impersonation ends with the ADMIN behind it. `locked`: what `lockUserRowsFirst`
 * returned for a list that names both.
 */
export function asLockedUser<
  T extends { id: string; role: Role; impersonatorId?: string | undefined },
>(user: T, locked: Array<{ id: string; role: Role; archivedAt: Date | null }>): T {
  const lockedRole = (id: string): Role => {
    const row = locked.find((u) => u.id === id.toLowerCase()) // the lock returns lower-case ids
    if (!row || row.archivedAt) throw forbidden()
    return row.role
  }
  if (user.impersonatorId && lockedRole(user.impersonatorId) !== 'ADMIN') {
    throw forbidden()
  }
  return { ...user, role: lockedRole(user.id) }
}
