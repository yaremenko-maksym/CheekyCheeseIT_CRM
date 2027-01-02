import type { Pool, PoolClient } from 'pg'

/**
 * Stages a lock race on a real Postgres: a raw session holds one row, the services queue behind
 * it in a known order, and each step waits for the queue Postgres itself reports. No sleeps.
 * `appName` is the `application_name` of the services' pool, so another spec's blocked backend is
 * never counted.
 */
export function lockRace(raw: Pool, appName: string) {
  /** Resolves once `count` of the services' sessions wait for a lock; bounded, so it can fail. */
  async function untilQueued(count: number): Promise<void> {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const { rows } = await raw.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND application_name = $1
            AND cardinality(pg_blocking_pids(pid)) > 0`,
        [appName],
      )
      if (rows[0]!.n >= count) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error(`${count} session(s) never queued behind a lock`)
  }

  /** Runs `body` while a raw transaction holds whatever `statement` locked. */
  async function whileHolding(
    statement: string,
    params: unknown[],
    body: (release: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const client: PoolClient = await raw.connect()
    let held = true
    const release = async () => {
      if (!held) return
      held = false
      await client.query('ROLLBACK')
    }
    try {
      await client.query('BEGIN')
      await client.query(statement, params)
      await body(release)
    } finally {
      await release()
      client.release()
    }
  }

  return { untilQueued, whileHolding }
}

/**
 * The operations a race starts. `settle` leaves none of them running, also when the race fails, so
 * a cleanup never meets one; and the failure then says how each ended, because an operation that
 * rejects before it queues is the real cause of a "never queued".
 */
export function trackOperations() {
  let started: Promise<unknown>[] = []

  function start<T>(running: Promise<T>): Promise<T> {
    // It can reject before `settle` listens.
    running.catch(() => undefined)
    started.push(running)
    return running
  }

  async function settle(race: () => Promise<void>): Promise<PromiseSettledResult<unknown>[]> {
    let failure: { cause: unknown } | undefined
    try {
      await race()
    } catch (cause) {
      failure = { cause }
    }
    const settled = await Promise.allSettled(started)
    started = []
    if (failure) {
      const ended = outcomes(settled).join('; ')
      const suffix = ended && `. The operations ended: ${ended}`
      throw new Error(`${String(failure.cause)}${suffix}`, failure)
    }
    return settled
  }

  return { start, settle }
}

/** 'ok' or the reason with its Postgres cause, so a deadlock is named in the failure. */
export function outcomes(settled: readonly PromiseSettledResult<unknown>[]): string[] {
  return settled.map((result) => {
    if (result.status === 'fulfilled') return 'ok'
    const reason = result.reason as { cause?: unknown }
    return `${String(reason)} ${String(reason.cause ?? '')}`
  })
}
