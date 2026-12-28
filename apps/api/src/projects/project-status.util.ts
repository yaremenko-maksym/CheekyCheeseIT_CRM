/**
 * project-status.util — the fused fetch+check choke point for "does this
 * project accept transactions yet". task-project-draft-status, decision D2:
 *
 * "At the service level, as one fused "fetch + check" pair in a single call,
 * following transaction-visibility.util.ts. The reason is exactly the one in the
 * comment to the transactions ban: a separate fetch and check allow the bypass
 * "delete only the check", and it was demonstrated on PR #456."
 *
 * `assertProjectActive` takes the RESULT of a fetch (already awaited) and
 * returns the narrowed, non-null project — the caller writes
 * `const project = assertProjectActive(await db.query.projects.findFirst(...))`
 * as ONE statement. Deleting only the status check would require deleting
 * the whole statement, which also removes the `project` binding every line
 * after it depends on — there is no longer a line to delete that removes
 * ONLY the guard while the fetch (and the rest of the function) keeps
 * compiling, the same shape `assertFoundAndVisible` uses for transactions.
 */
import { HttpStatus } from '@nestjs/common'
import type { ProjectStatus } from '@crm/shared'
import { apiError } from '../common/api-error'

/**
 * Fused not-found + status guard. `status` is checked because a project only
 * accepts transactions once it is `ACTIVE` (decision D2) — a `DRAFT` was never agreed
 * to and a `REJECTED` one was explicitly declined; money must not move
 * against either.
 *
 * CR-H-1/SPEC-M-1 (code-review + spec-review PR #701 round 1): this used to
 * throw a bare `BadRequestException` with a Russian literal
 * (`PROJECT_NOT_ACTIVE_MESSAGE`) — migrated to `PROJECT_NOT_ACTIVE` like the
 * `PROJECT_NOT_FOUND` branch two lines above it. Blast radius: the one
 * cross-module consumer, `apps/api/src/finance/project-draft-transaction-guard.unit.spec.ts`
 * (Task 2, `finance`), asserted on the removed message string — updated to
 * assert on `code`/`statusCode` in the same commit (see that file's own
 * comment).
 */
export function assertProjectActive<T extends { status: ProjectStatus }>(
  project: T | undefined | null,
): T {
  if (!project) throw apiError('PROJECT_NOT_FOUND', HttpStatus.NOT_FOUND)
  if (project.status !== 'ACTIVE') {
    throw apiError('PROJECT_NOT_ACTIVE', HttpStatus.BAD_REQUEST)
  }
  return project
}
