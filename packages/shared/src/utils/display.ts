import type { Role } from '../types/roles'

/**
 * Returns up to 2 uppercase initials from a display name.
 * Used as Avatar fallback when photo is unavailable.
 */
export function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
}

const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Admin',
  SENIOR: 'Senior',
  JUNIOR: 'Junior',
  HR: 'HR',
  DROP: 'Drop',
  MANAGER: 'Manager',
}

/** Converts a role enum value to a human-readable label. */
export function formatRole(role: Role): string {
  return ROLE_LABELS[role]
}
