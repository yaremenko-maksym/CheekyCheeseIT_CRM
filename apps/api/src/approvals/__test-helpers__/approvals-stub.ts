/**
 * A stand-in for `ApprovalsService.proposeInTx`, for specs that construct the
 * producer services directly.
 *
 * QA-H-1 (manual-qa round 3, #664). Before that round the stand-ins were written as
 * `vi.fn(async () => [])` or even `async () => undefined`: nobody looked at the
 * return value, so a stand-in could misreport the database at no cost. Now the
 * producer takes the id of the approval row that was just OPENED from the return
 * value and puts it into the notification. So the stand-in must answer with what
 * Postgres answers with: one row per approver, in the same order
 * (`insert(...).values(approverUserIds.map(...)).returning()`).
 *
 * It lives next to the service for the same reason as `notifications-stub.ts`:
 * the next change to this surface is made in one place, not in ten specs.
 */
import { vi } from 'vitest'

export type ProposeInTxStubInput = { approverUserIds: string[] }

/**
 * `idPrefix` lets a spec that cares about a SPECIFIC id in the notification data
 * name that id instead of guessing it.
 */
export function makeProposeInTxStub(idPrefix = 'approval') {
  return vi.fn(async (_tx: unknown, input: ProposeInTxStubInput) =>
    input.approverUserIds.map((approverUserId, index) => ({
      id: `${idPrefix}-${index + 1}`,
      approverUserId,
    })),
  )
}
