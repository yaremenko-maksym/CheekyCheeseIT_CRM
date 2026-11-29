export const ROLES = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'] as const
export type Role = (typeof ROLES)[number]
