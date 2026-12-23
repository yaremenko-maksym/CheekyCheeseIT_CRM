import { EventEmitter } from 'node:events'
import { Pool, type PoolClient } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { logLostConnections } from './log-lost-connections'

const fatal = () =>
  Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' })
const closed = () => new Error('Connection terminated unexpectedly')

// `pg.Pool` connects lazily, so no socket opens; the events are the ones pg-pool emits.
const setUp = () => {
  const pool = new Pool({ connectionString: 'postgres://nobody:nopass@127.0.0.1:1/none' })
  const error = vi.fn()
  logLostConnections(pool, 'Test pool', { error })
  const connect = (): PoolClient => {
    const client = new EventEmitter() as unknown as PoolClient
    pool.emit('connect', client)
    return client
  }
  return { pool, error, connect }
}

describe('logLostConnections', () => {
  it('a client lost while checked out is logged once with its SQLSTATE, not thrown', () => {
    const { error, connect } = setUp()
    const client = connect() as unknown as EventEmitter
    const err = fatal()

    expect(() => client.emit('error', err)).not.toThrow()
    expect(() => client.emit('error', closed())).not.toThrow()

    expect(error.mock.calls).toEqual([
      [
        'Test pool client error sqlstate=57P01: terminating connection due to administrator command',
        err.stack,
      ],
    ])
  })

  it('an idle client, which pg-pool also re-emits on the pool, is still one line', () => {
    const { pool, error, connect } = setUp()
    const client = connect()
    const err = fatal()

    ;(client as unknown as EventEmitter).emit('error', err)
    expect(() => pool.emit('error', err, client)).not.toThrow()

    expect(error).toHaveBeenCalledTimes(1)
  })

  it('every lost connection gets its own line, and one without a SQLSTATE says so plainly', () => {
    const { error, connect } = setUp()
    for (const client of [connect(), connect()]) {
      ;(client as unknown as EventEmitter).emit('error', closed())
    }

    expect(error.mock.calls.map(([message]) => message)).toEqual([
      'Test pool client error: Connection terminated unexpectedly',
      'Test pool client error: Connection terminated unexpectedly',
    ])
  })

  // As pg-pool does it: 'acquire' first, then `release` is set, and a second call of it throws.
  const checkOut = (pool: Pool, client: PoolClient) => {
    pool.emit('acquire', client)
    const release = vi.fn((err?: Error | boolean) => {
      if (release.mock.calls.length > 1) throw new Error('Release called on client twice')
      pool.emit('release', err as Error, client)
    })
    client.release = release
    return release
  }

  it('a client lost while checked out is released at once, and the later release does nothing', () => {
    const { pool, connect } = setUp()
    const client = connect()
    const release = checkOut(pool, client)
    const err = fatal()

    ;(client as unknown as EventEmitter).emit('error', err)
    ;(client as unknown as EventEmitter).emit('error', closed())
    expect(() => client.release()).not.toThrow()

    expect(release.mock.calls).toEqual([[err]])
  })

  it('a client that is not checked out is not released: never used, or already returned', () => {
    const { pool, connect } = setUp()
    const unused = connect()
    unused.release = vi.fn()
    const returned = connect()
    const release = checkOut(pool, returned)
    returned.release()

    for (const client of [unused, returned]) {
      ;(client as unknown as EventEmitter).emit('error', fatal())
    }

    expect(unused.release).not.toHaveBeenCalled()
    expect(release.mock.calls).toEqual([[]])
  })
})
