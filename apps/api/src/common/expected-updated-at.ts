import { HttpStatus } from '@nestjs/common'
import { apiError } from './api-error'

/**
 * Refuses a form that was opened before a newer change of its row. `stored`: read under the row lock,
 * null when there is no row yet. `expected`: the `updatedAt` the form was opened with; undefined = no
 * check. Whole milliseconds: the column keeps microseconds, the answer the form read does not.
 */
export function assertNotChangedSince(
  stored: Date | null,
  expected: string | null | undefined,
): void {
  if (expected === undefined) return
  if ((stored?.getTime() ?? null) !== (expected === null ? null : Date.parse(expected))) {
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.CONFLICT)
  }
}
