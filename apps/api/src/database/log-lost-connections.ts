import type { Logger } from '@nestjs/common'
import type { Pool, PoolClient } from 'pg'

/**
 * Keeps the process alive when Postgres drops a connection of `pool`, and logs it. An `'error'`
 * event without a listener is an uncaught exception, and pg-pool listens (and re-emits on the pool)
 * only while a client is IDLE: a client checked out for a transaction needs its own listener.
 *
 * A lost client that is checked out is also released here, at once. Nobody else does it in every
 * case: drizzle runs BEGIN before its `try`, so a BEGIN that fails never releases the client, and
 * after `max` of those every query waits for ever. The caller still gets the error from its query.
 * Its own release comes later and must do nothing, because pg-pool throws on a second one.
 *
 * One line per lost connection: a client emits the server's FATAL message and then the closed
 * socket, and an idle one also reaches the pool. The line holds the SQLSTATE when the error has one.
 */
export function logLostConnections(pool: Pool, label: string, logger: Pick<Logger, 'error'>): void {
  const lost = new WeakSet<PoolClient>()
  const report = (err: Error & { code?: string }, client: PoolClient): void => {
    if (lost.has(client)) return
    lost.add(client)
    const sqlstate = err.code ? ` sqlstate=${err.code}` : ''
    logger.error(`${label} client error${sqlstate}: ${err.message}`, err.stack)
  }
  const checkedOut = new WeakSet<PoolClient>()
  pool.on('error', report)
  pool.on('acquire', (client) => void checkedOut.add(client))
  pool.on('release', (_err, client) => void checkedOut.delete(client))
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      report(err, client)
      if (!checkedOut.has(client)) return
      client.release(err)
      client.release = () => undefined
    })
  })
}
