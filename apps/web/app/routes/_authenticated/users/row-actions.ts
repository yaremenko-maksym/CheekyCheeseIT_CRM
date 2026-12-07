import type { UserProfileDto } from '@crm/shared'

/**
 * The users-list row gates, moved verbatim from the legacy `UserRow` (ut-10, ut-11) so every
 * layout (phone swipe and action sheet, tablet and desktop «⋯» menu, desktop pencil) reads one
 * source. UI gates only: the server re-checks every write.
 *
 * - `archive: 'disabled'` is the self row: drawn disabled with «Не можна архівувати себе».
 * - Another ADMIN's row has no action at all (the reserved slot stays empty, spec §2.1).
 * - An archived row offers restore and nothing else, for every role, as the legacy row did.
 */
export type UserRowActions = {
  isSelf: boolean
  edit: boolean
  archive: 'enabled' | 'disabled' | 'hidden'
  restore: boolean
}

export function getUserRowActions(
  user: Pick<UserProfileDto, 'id' | 'role' | 'archivedAt'>,
  currentUserId: string | null | undefined,
): UserRowActions {
  const isSelf = user.id === currentUserId
  if (user.archivedAt) return { isSelf, edit: false, archive: 'hidden', restore: true }
  const isOtherAdmin = user.role === 'ADMIN' && !isSelf
  return {
    isSelf,
    edit: !isOtherAdmin,
    archive: isOtherAdmin ? 'hidden' : isSelf ? 'disabled' : 'enabled',
    restore: false,
  }
}

/**
 * The page's own fallback gate («Доступ лише для адміністратора»). The real gate is the
 * authenticated layout's `route-access` redirect, which this does not replace.
 */
export function canOpenUsersScreen(role: UserProfileDto['role']): boolean {
  return role === 'ADMIN'
}
