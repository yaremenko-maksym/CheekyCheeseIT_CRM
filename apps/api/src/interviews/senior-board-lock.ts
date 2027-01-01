import { sql } from 'drizzle-orm'
import type { SqlExecutor } from '../job-sourcing/scheduling/host-state'

export interface LockedBoardCard {
  readonly id: string
  readonly stage: string
}

/**
 * Lock every card on one senior's interview board for the rest of the caller's transaction.
 *
 * Every writer that computes or renumbers a card `position` on the board takes this lock first,
 * in the same order and strength: `InterviewsService.move`, `InterviewsService.create` and the
 * sourcing queue's `createSubmittedInterviewCard`. Two of them on one board therefore run one
 * after the other, and the second reads the first one's committed positions. `update` and `remove`
 * take it too.
 *
 * PR #1580 round 3 (SR-M-R3-1): the one lock order of every board writer is the senior's `users`
 * row first, then the board, then the rows written. An interview write already holds that row from
 * its users pass (`lockBoardForWrite`; `FOR UPDATE` for a MANAGER); the sourcing queue's submit takes it `FOR NO KEY UPDATE`
 * through {@link lockSeniorRow} before the `FOR SHARE` of `assertSeniorEligible`, so it never
 * upgrades a share lock (two share holders upgrading on one row deadlock). No board writer ever
 * waits for the senior's row while holding the board, so the two locks never cross.
 *
 * Backlog 476: the senior's row is taken `FOR NO KEY UPDATE`, which conflicts with itself, so two
 * board writers of one senior run one after the other even on an empty board, where there are no
 * card rows to lock (two first-ever creates used to share position 0). It still does not conflict
 * with the `FOR KEY SHARE` a foreign-key insert in another table takes on the senior's row.
 *
 * Why the whole board and not only the target column: an empty target column has no rows to
 * lock, and the card being moved is not in the target column yet, so a column-scoped lock lets
 * two writers into one column at once. A move changes only `stage`, never the set of cards, so
 * the senior's whole set is a lock both writers are guaranteed to share.
 *
 * `id` order keeps two lockers from deadlocking. `FOR NO KEY UPDATE` (the strength
 * `meeting-recorder.service.ts` uses), not `FOR UPDATE`: it still conflicts with itself, but not
 * with the `FOR KEY SHARE` lock a foreign-key insert in another table takes on the referenced card.
 */
export async function lockSeniorBoard(
  tx: SqlExecutor,
  seniorId: string,
): Promise<LockedBoardCard[]> {
  await lockSeniorRow(tx, seniorId)
  const { rows } = await tx.execute(
    sql`SELECT id, stage FROM interviews
         WHERE senior_id = ${seniorId}::uuid
         ORDER BY id
           FOR NO KEY UPDATE`,
  )
  return rows.map((row) => ({ id: String(row['id']), stage: String(row['stage']) }))
}

/**
 * The senior's `users` row `FOR NO KEY UPDATE`: the first lock of every board writer (see
 * {@link lockSeniorBoard}). Exported for a caller that takes a weaker lock on the same row before
 * the board, so it holds this one first and never upgrades.
 */
export async function lockSeniorRow(tx: SqlExecutor, seniorId: string): Promise<void> {
  await tx.execute(sql`SELECT 1 FROM users WHERE id = ${seniorId}::uuid FOR NO KEY UPDATE`)
}
