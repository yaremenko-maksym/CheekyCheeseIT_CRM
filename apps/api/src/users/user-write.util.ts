import { HttpStatus } from '@nestjs/common'
import { and, eq, gt, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { hasMonthlySalary, isMonthlySalaryMissing, SALARY_REQUIRED_ROLES } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import { users, type User } from '../database/schema'
import {
  ARCHIVED_ENTITLEMENT_CODE,
  changedEntitlementFields,
  type EntitlementSnapshot,
} from './archived-entitlement'

/** The role and salary the row ends up with once `set` is applied over `row`. */
function salaryOutcome(
  row: { role?: unknown; monthlySalary?: unknown },
  set: Record<string, unknown>,
) {
  return {
    role: String('role' in set ? set['role'] : row.role),
    monthlySalary: 'monthlySalary' in set ? set['monthlySalary'] : row.monthlySalary,
  }
}

/**
 * Owner decision: every JUNIOR and HR has a monthly salary (`isMonthlySalaryMissing`). The check
 * against `existing` runs in `updateUserRow`; this is its second layer, re-stated against the
 * committed row so a role or salary change landing after the read cannot slip a JUNIOR / HR past
 * the rule. Undefined when the write cannot break the rule whatever the row holds now.
 */
function salaryRulePredicate(set: Record<string, unknown>): SQL | undefined {
  const touchesSalary = 'monthlySalary' in set
  if (touchesSalary && hasMonthlySalary(set['monthlySalary'])) return undefined
  // QA-L-2: a written missing salary is allowed only over that same stored value (NULL stays NULL,
  // 0 stays 0), so NULL -> 0 or 0 -> NULL landing on a JUNIOR / HR is a change and refused.
  const noSalary = sql`${users.monthlySalary} is not distinct from ${set['monthlySalary'] ?? null}::numeric`
  if ('role' in set) {
    const role = String(set['role']) as User['role']
    if (!SALARY_REQUIRED_ROLES.has(role)) return undefined
    // Without a salary in the write, the committed row must still be this role (legacy, already
    // allowed) or still hold a salary. With a cleared one, only an unpaid holder of the role may.
    return touchesSalary
      ? and(eq(users.role, role), noSalary)
      : or(eq(users.role, role), gt(users.monthlySalary, '0'))
  }
  return or(notInArray(users.role, [...SALARY_REQUIRED_ROLES] as User['role'][]), noSalary)
}

/**
 * task-archived-user-completeness (AC2) — the single write path for every
 * UPDATE that can move an entitlement column, and the only place the
 * archived-user refusal is spelled out.
 *
 * ## Why one choke point instead of a check per endpoint
 *
 * The defect this closes is not one missing `if`. `changeRole` and
 * `adminUpdateUser` are two doors into the SAME state (`PATCH /:id/role`
 * and the `role` field of `PATCH /:id`), and `changeSalary` is a third into
 * the money half of it — the reported chain (JUNIOR → HR → archive →
 * JUNIOR) walks through them precisely because they do not agree with each
 * other. Five copies of the same `if` agree only until someone edits one of
 * them, and the next door added to this service starts out with zero. Here
 * the decision (which columns, which message, actual-change semantics) is
 * stated ONCE in `archived-entitlement.ts` and every writer inherits it by
 * calling this function rather than by remembering a rule.
 *
 * The honest limit of a choke point: it protects writers that USE it. A
 * future method reaching for `this.db.db.update(users)` directly is not
 * covered — which is why this is not the only layer (see below), and why the
 * set of direct writers is a CHECKED inventory rather than a claim in this
 * comment.
 *
 * Two of them bypass this function on purpose (`updateProfile`,
 * `updateRequisites`). They are safe not because they look harmless but
 * because the `set` object they build contains no entitlement column, and
 * `archived-entitlement.unit.spec.ts` asserts exactly that by capturing what
 * they hand to Drizzle. The rest (`setAdminNote`, `archive`,
 * `unarchivePairTx`, `updateGoogleId`, `archiveDrop`, and
 * `TeamsService.archiveDropTeam`) write only `admin_note` / `archived_at` /
 * `google_id`, none of which decide what anyone is owed.
 *
 * Do NOT trust that list as prose — an earlier revision of this docblock
 * promised that a third direct writer would turn the spec red, and security
 * review measured that it did not: the spec named two methods one by one and
 * was structurally blind to a third. It is now ENUMERATING — it scans every
 * non-spec file under `apps/api/src`, collects the enclosing method of every
 * `.update(users)`, and diffs the whole set against an explicit inventory.
 * A new writer anywhere in the API fails that test by name. That is the only
 * form in which this paragraph is worth reading — and it too has stated
 * limits (the scan is line-based, so its coverage of a multi-line call rests
 * on the prettier gate); they are listed on the check itself, not paraphrased
 * here, so there is one place to keep honest.
 *
 * ## Two layers, not one
 *
 * `existing` is read BEFORE this call (its callers need it for their own
 * guards), so on its own it is a TOCTOU window: an archive committing
 * between that read and this UPDATE would let the change through. When the
 * write actually moves an entitlement column, the refusal is therefore
 * ALSO expressed as `archived_at IS NULL` inside the statement, where
 * Postgres re-evaluates it against the committed row. Same two-layer shape
 * `SalaryPaymentService` already uses for the salary receiver
 * (`assertSalaryReceiverNotArchived` + `salaryReceiverNotArchivedFilter`).
 *
 * When nothing entitlement-bearing changes, no predicate is added: the
 * statement stays exactly what it was, so settlement-time edits (requisites,
 * contacts, a resubmitted unchanged role) are untouched.
 */
export async function updateUserRow(
  db: DatabaseService['db'] | DrizzleTx,
  id: string,
  existing: EntitlementSnapshot,
  set: Record<string, unknown>,
): Promise<User> {
  const changed = changedEntitlementFields(existing, set)
  if (changed.length > 0 && existing.archivedAt) {
    throw apiError(ARCHIVED_ENTITLEMENT_CODE, HttpStatus.BAD_REQUEST)
  }
  // A write that touches neither role nor salary leaves `next` equal to the stored row: never refused.
  const next = salaryOutcome(existing, set)
  if (isMonthlySalaryMissing(next.role, next.monthlySalary, salaryOutcome(existing, {})))
    throw apiError('MONTHLY_SALARY_REQUIRED', HttpStatus.BAD_REQUEST)
  const salaryRule = 'role' in set || 'monthlySalary' in set
  const salaryPredicate = salaryRule ? salaryRulePredicate(set) : undefined

  // Senior roles: only a SENIOR holds technical roles, so a role write away from SENIOR clears them
  // in the same UPDATE; a stale list would otherwise come back silently on a re-promotion.
  const write = 'role' in set && set['role'] !== 'SENIOR' ? { ...set, technicalRoles: [] } : set

  // SR-L-2: the same two-layer shape as the archival predicate. `existing` was read before this
  // call, so a roles write carries the role it was READ as; when the statement does not set the
  // role itself, re-check it here, where Postgres evaluates it against the committed row. A write
  // that sets `role` needs no re-check: SENIOR is written by this statement, and any other role
  // already had its roles cleared above. Mirrors the self-edit path (SR2-L-1).
  const roles = write['technicalRoles']
  const recheckSenior = !('role' in write) && Array.isArray(roles) && roles.length > 0
  const predicates = [eq(users.id, id)]
  if (changed.length > 0) predicates.push(isNull(users.archivedAt))
  if (recheckSenior) predicates.push(eq(users.role, 'SENIOR'))
  const rows = await db
    .update(users)
    .set(write)
    .where(and(...predicates, salaryPredicate))
    .returning()

  const updated = rows[0]
  if (updated) return updated

  // Zero rows with the archival predicate attached is ambiguous by itself —
  // the row may be missing, or it may have been archived since `existing`
  // was read. Re-read (same executor, so it sees this transaction's own
  // writes) rather than guess, so the operator gets the true reason.
  if (changed.length > 0 || recheckSenior || salaryPredicate) {
    const [current] = await db
      .select({
        archivedAt: users.archivedAt,
        role: users.role,
        monthlySalary: users.monthlySalary,
      })
      .from(users)
      .where(eq(users.id, id))
    if (changed.length > 0 && current?.archivedAt)
      throw apiError(ARCHIVED_ENTITLEMENT_CODE, HttpStatus.BAD_REQUEST)
    // The row survives but is no longer the SENIOR it was read as: a demotion committed after
    // `existing` was read, so the roles belong to nobody. Same refusal as the self-edit path.
    if (recheckSenior && current && current.role !== 'SENIOR')
      throw apiError('TECHNICAL_ROLES_SENIOR_ONLY', HttpStatus.BAD_REQUEST)
    // The row survives but a role or salary change committed after the read: re-judge against it.
    if (salaryPredicate && current) {
      const next = salaryOutcome(current, set)
      if (isMonthlySalaryMissing(next.role, next.monthlySalary, salaryOutcome(current, {})))
        throw apiError('MONTHLY_SALARY_REQUIRED', HttpStatus.BAD_REQUEST)
    }
  }
  throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
}
