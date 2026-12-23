import type { Logger } from '@nestjs/common'
import type { Pool, PoolClient } from 'pg'

/**
 * Keeps the process alive when Postgres drops a connection of `pool`, and logs it. An `'error'`
 * event without a listener is an uncaught exception, and pg-pool listens (and re-emits on the pool)
 * only while a client is IDLE: a client checked out for a transaction needs its own listener.
 * pg discards the broken client and the caller gets the error from its query, so there is nothing
 * else to do here.
 *
 * One line per lost connection: a client emits the server's FATAL message and then the closed
 * socket, and an idle one also reaches the pool. The SQLSTATE rides in the message because the
 * production log alert matches on it (e.g. 42501).
 */
export function logLostConnections(pool: Pool, label: string, logger: Pick<Logger, 'error'>): void {
  const lost = new WeakSet<PoolClient>()
  const report = (err: Error & { code?: string }, client: PoolClient): void => {
    if (lost.has(client)) return
    lost.add(client)
    const sqlstate = err.code ? ` sqlstate=${err.code}` : ''
    logger.error(`${label} client error${sqlstate}: ${err.message}`, err.stack)
  }
  pool.on('error', report)
  pool.on('connect', (client) => {
    client.on('error', (err) => report(err, client))
  })
}
