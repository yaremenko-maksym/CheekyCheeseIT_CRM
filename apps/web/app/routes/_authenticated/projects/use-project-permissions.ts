import type { ProjectDetailDto, SessionUser } from '@crm/shared'

/**
 * Derived RBAC/visibility flags for the project-detail page. Pure (no React
 * state/effects) but named `use*` because the page calls it like a hook, in
 * the same position as the inline derivations it replaces — i.e. before the
 * `denied` early-return (Rules of Hooks).
 *
 * Expressions are moved verbatim from `$projectId.tsx`; the server remains
 * the source of truth for every one of these decisions.
 */
export interface ProjectPermissions {
  isAdmin: boolean
  canManage: boolean
  /** ADMIN/HR open the edit dialog (field-scoped RBAC on the backend). */
  canOpenEdit: boolean
  canRemoveMembers: boolean
  /** ADMIN/HR, and a MANAGER on his project (manager-role plan PR 3; the API scopes it). */
  canAddMembers: boolean
  /**
   * HR and JUNIOR do not see project finance (backend emits rate/currency/share
   * as null for them). ADMIN/SENIOR see everything (SENIOR read-only); a MANAGER
   * reads it on his own project.
   */
  canSeeProjectFinance: boolean
  canEditOverride: boolean
  /**
   * ADMIN, and a MANAGER (#1615 g3, owner 2026-12-10): he only ever opens his own project, and
   * the API refuses an archive / unarchive out of his scope.
   */
  canArchive: boolean
  /** Subject (seniorId / dropId) excluded; ADMIN/HR/JUNIOR get access. */
  canAccessLegend: boolean
  /** ADMIN/HR managers only; the component self-hides on a backend 403. */
  canManageCredentials: boolean
}

export function useProjectPermissions(
  user: SessionUser | null | undefined,
  project: Pick<ProjectDetailDto, 'seniorId' | 'dropId'> | null | undefined,
): ProjectPermissions {
  const isAdmin = user?.role === 'ADMIN'
  const canManage = user?.role === 'ADMIN' || user?.role === 'HR'
  const canOpenEdit = canManage
  const canRemoveMembers = isAdmin
  const canAddMembers = canManage || user?.role === 'MANAGER'
  // MANAGER reads it on his project (owner Q3, 2026-11-30); the API scopes the transactions
  const canSeeProjectFinance = user?.role !== 'HR' && user?.role !== 'JUNIOR'
  const canEditOverride = isAdmin
  const canArchive = isAdmin || user?.role === 'MANAGER'
  // Hoisted so the nullish-project guard is evaluated once; every optional chain
  // below is observable by a test (no mutation suppression needed).
  const dropId = project?.dropId
  const isSubject = user?.id === project?.seniorId || (dropId != null && user?.id === dropId)
  const canAccessLegend =
    !!project &&
    !isSubject &&
    (user?.role === 'ADMIN' || user?.role === 'HR' || user?.role === 'JUNIOR')
  const canManageCredentials = !!project && (user?.role === 'ADMIN' || user?.role === 'HR')

  return {
    isAdmin,
    canManage,
    canOpenEdit,
    canRemoveMembers,
    canAddMembers,
    canSeeProjectFinance,
    canEditOverride,
    canArchive,
    canAccessLegend,
    canManageCredentials,
  }
}
