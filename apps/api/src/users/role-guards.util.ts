import { HttpStatus } from '@nestjs/common'
import { apiError } from '../common/api-error'
import type { User } from '../database/schema'

/**
 * Pure privilege-escalation guards extracted from `UsersService.changeRole`
 * and `UsersService.adminUpdateUser`. No db, no `this` — each function is a
 * predicate over its inputs that throws the same `apiError`s, in the same
 * order, as the inline blocks it replaced.
 *
 * The `changeRole` and `adminUpdateUser` variants are DELIBERATELY separate:
 * their actorId (non-null vs nullable) and role-change (unconditional vs
 * only-on-actual-change) semantics differ, so merging them would change
 * behavior.
 */

type Role = User['role']

/**
 * `changeRole` (1)+(2): the role being assigned must not be ADMIN (fixed
 * pool) or DROP (must go through POST /users/drops). Unconditional — runs
 * before the target is even loaded.
 */
export function assertAssignableRole(role: Role): void {
  // (1) ADMIN pool is fixed — elevation to ADMIN is always forbidden here.
  if (role === 'ADMIN') {
    throw apiError('ADMIN_ROLE_ASSIGNMENT_FORBIDDEN', HttpStatus.FORBIDDEN)
  }

  // (2) DROP must be created via the dedicated POST /users/drops endpoint
  // which provisions the associated drop-team atomically. Routing through
  // changeRole would leave the user without a team (broken invariant).
  if (role === 'DROP') {
    throw apiError('DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT', HttpStatus.FORBIDDEN)
  }

  // (3) manager-role PR 2: no transition into MANAGER is defined (teams, shares and projects of
  // the old role would carry over); a MANAGER is created as one, and Kostya moves by data migration.
  if (role === 'MANAGER') {
    throw apiError('MANAGER_ROLE_CHANGE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }
}

/**
 * `adminUpdateUser` variant of the assignable-role check: fires only on an
 * ACTUAL role change (`requestedRole !== currentRole`), so resubmitting the
 * current role (an ADMIN self-edit, editing a DROP user's other fields) is
 * unaffected.
 */
export function assertAssignableRoleOnChange(
  requestedRole: Role | undefined,
  currentRole: Role,
): void {
  if (requestedRole !== currentRole) {
    if (requestedRole === 'ADMIN') {
      throw apiError('ADMIN_ROLE_ASSIGNMENT_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    if (requestedRole === 'DROP') {
      throw apiError('DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT', HttpStatus.FORBIDDEN)
    }
    // manager-role PR 2: neither into nor out of MANAGER (see `assertAssignableRole`).
    if (requestedRole !== undefined && (requestedRole === 'MANAGER' || currentRole === 'MANAGER')) {
      throw apiError('MANAGER_ROLE_CHANGE_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
  }
}

/**
 * The SENIOR role floor (`SENIOR_MIN_ROLES`, senior roles PR 5): a SENIOR needs at least one
 * technical role. It replaced the technology floor removed with this review round. Callers invoke it
 * only on a write that creates a SENIOR, turns a user into one, or changes a SENIOR's roles, so an
 * unrelated edit of a legacy SENIOR with no roles keeps working. A no-op for every other role.
 */
export function assertSeniorRoleFloor(role: Role, roles: readonly string[] | null): void {
  if (role === 'SENIOR' && (roles ?? []).length === 0) {
    throw apiError('SENIOR_MIN_ROLES', HttpStatus.BAD_REQUEST)
  }
}

/**
 * Senior roles PR 2: technical roles are a SENIOR attribute. `role` is the EFFECTIVE role of the
 * write (after any role change in the same request). Absent or empty roles pass for every role.
 */
export function assertSeniorOnlyRoles(role: Role, roles: readonly string[] | undefined): void {
  if (role !== 'SENIOR' && roles !== undefined && roles.length > 0) {
    throw apiError('TECHNICAL_ROLES_SENIOR_ONLY', HttpStatus.BAD_REQUEST)
  }
}

/** Whether a write actually changes the stored roles, order-insensitive. */
export function rolesChanged(
  next: readonly string[] | undefined,
  current: readonly string[],
): boolean {
  if (next === undefined) return false
  const a = [...next].sort()
  const b = [...current].sort()
  return a.length !== b.length || a.some((role, i) => role !== b[i])
}

/**
 * `changeRole` (3)+(4): an ADMIN target's role can never be changed through
 * this endpoint — another actor gets CANNOT_EDIT_ANOTHER_ADMIN, the ADMIN
 * themself gets ADMIN_CANNOT_CHANGE_OWN_ROLE. `actorId` is always present.
 */
export function assertAdminTargetEditableForRoleChange(
  target: Pick<User, 'id' | 'role'>,
  actorId: string,
): void {
  // (3) Cannot change the role of any ADMIN (even to a lower role) unless
  // the actor is editing their own record — and even then self-demotion is
  // blocked by rule (4). Mirrors adminUpdateUser :410.
  if (target.role === 'ADMIN' && actorId !== target.id) {
    throw apiError('CANNOT_EDIT_ANOTHER_ADMIN', HttpStatus.FORBIDDEN)
  }

  // (4) An ADMIN cannot demote themselves via this endpoint.
  // Reaching here with an ADMIN target means actorId === target.id: check (3)
  // above already threw for every ADMIN target the actor is not.
  if (target.role === 'ADMIN') {
    throw apiError('ADMIN_CANNOT_CHANGE_OWN_ROLE', HttpStatus.FORBIDDEN)
  }
}

/**
 * `adminUpdateUser` ADMIN-target protection (ut-10/11): a null `actorId`
 * (system/internal caller) skips both checks; another ADMIN cannot be edited;
 * an ADMIN editing themself cannot change their own role away from ADMIN.
 */
export function assertAdminTargetEditableForUpdate(
  target: Pick<User, 'id' | 'role'>,
  requestedRole: Role | undefined,
  actorId: string | null,
): void {
  if (target.role === 'ADMIN' && actorId !== null && target.id !== actorId) {
    throw apiError('CANNOT_EDIT_ANOTHER_ADMIN', HttpStatus.FORBIDDEN)
  }
  if (
    requestedRole !== undefined &&
    target.role === 'ADMIN' &&
    // Stryker disable next-line ConditionalExpression: equivalent — a null actorId can never equal target.id, so the next operand already rejects it
    actorId !== null &&
    // Stryker disable next-line ConditionalExpression: equivalent — the first check above already threw for every non-null actorId differing from an ADMIN target's id
    target.id === actorId &&
    requestedRole !== 'ADMIN'
  ) {
    throw apiError('ADMIN_CANNOT_CHANGE_OWN_ROLE', HttpStatus.FORBIDDEN)
  }
}
