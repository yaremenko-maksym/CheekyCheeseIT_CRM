import { ForbiddenException } from '@nestjs/common'
import type { Role } from '@crm/shared'

/**
 * The session user (the impersonated one, under impersonation) with the role of his locked `users`
 * row, so a gate after the lock decides on the role he has until the commit. An archived user has no
 * rights left. `locked`: what `lockUserRowsFirst` returned for a list that names him.
 */
export function asLockedUser<T extends { id: string; role: Role }>(
  user: T,
  locked: Array<{ id: string; role: Role; archivedAt: Date | null }>,
): T {
  const row = locked.find((u) => u.id === user.id)
  if (!row || row.archivedAt) throw new ForbiddenException()
  return { ...user, role: row.role }
}
