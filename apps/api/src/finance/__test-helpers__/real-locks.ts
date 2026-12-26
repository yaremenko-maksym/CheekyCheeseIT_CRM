/** Real Postgres lock waits and deadlocks for `*.integration.spec.ts`: facts from the server, no sleeps. */
import type { Pool, PoolClient } from 'pg'
import { expect, vi } from 'vitest'

import type { DatabaseService } from '../../database/database.service'
import { isDeadlock } from '../../database/pg-errors'

/** The rejection reason, or null when the promise fulfilled. */
export const outcomeOf = (running: Promise<unknown>): Promise<unknown> =>
  running.then(
    () => null,
    (err: unknown) => err,
  )

/**
 * Returns once at least `backends` backends wait in a lock chain rooted at `client`'s transaction:
 * a fact, not a sleep. The chain is transitive because Postgres queues a second waiter for the same
 * row behind the first waiter's tuple lock, so only the first names `client` as its blocker. A race
 * between N contenders passes N, so every one of them is queued behind the rival.
 */
export async function waitUntilBlockedBy(
  pool: Pool,
  client: PoolClient,
  backends = 1,
): Promise<void> {
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
  await expect
    .poll(
      async () =>
        (
          await pool.query(
            `WITH RECURSIVE chain(pid) AS (
               SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
               UNION
               SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
             ) SELECT pid FROM chain`,
            [rows[0]!.pid],
          )
        ).rowCount,
      { timeout: 5_000, interval: 25 },
    )
    .toBeGreaterThanOrEqual(backends)
}

type LockedRow = { table: 'transactions' | 'payout_requests' | 'users' | 'projects'; id: string }

/**
 * One real 40P01 with the service as the victim. The rival holds the row the service locks
 * second, waits until the service blocks on it, then asks for the row the service already
 * holds. The rival's own `deadlock_timeout` is raised, so the service's check fires first and
 * Postgres aborts the service transaction.
 */
export async function runIntoDeadlock(
  conn: { pool: Pool; db: DatabaseService['db'] },
  rows: { lockedFirst: LockedRow; lockedSecond: LockedRow },
  action: () => Promise<unknown>,
): Promise<void> {
  const lock = (client: PoolClient, row: LockedRow) =>
    client.query(`SELECT 1 FROM ${row.table} WHERE id = $1 FOR UPDATE`, [row.id])
  const transactionSpy = vi.spyOn(conn.db, 'transaction')
  const rival = await conn.pool.connect()
  try {
    await rival.query('BEGIN')
    await rival.query(`SET LOCAL deadlock_timeout = '20s'`)
    await lock(rival, rows.lockedSecond)
    const running = outcomeOf(action())
    await waitUntilBlockedBy(conn.pool, rival)
    // Granted only after Postgres has aborted the service transaction.
    await lock(rival, rows.lockedFirst)
    await rival.query('ROLLBACK')
    expect(await running).toBeNull()
    // The first attempt really died of 40P01; a plain lock wait would prove nothing.
    const firstAttempt = await outcomeOf(transactionSpy.mock.results[0]!.value)
    expect(isDeadlock(firstAttempt)).toBe(true)
    expect(transactionSpy).toHaveBeenCalledTimes(2)
  } finally {
    // Destroyed, not reused: a failed step must not hand an open transaction to the pool.
    rival.release(true)
    transactionSpy.mockRestore()
  }
}
