export const ROLES = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] as const
export type Role = (typeof ROLES)[number]
