import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../../database/database.service'
import { MODEL_HEALTH_SERVER_TIMEOUT_MS, MODEL_HEALTH_WRITE_TIMEOUT_MS } from './model-health'
import { createDrizzleModelHealthStore } from './model-health-store'

const LONGEST_QUEUE_MS = MODEL_HEALTH_WRITE_TIMEOUT_MS - MODEL_HEALTH_SERVER_TIMEOUT_MS

/** A database whose pool hands out its connection only after `queueMs`. */
function busyDb(queueMs: number) {
  const where = vi.fn(async () => undefined)
  const execute = vi.fn(async () => undefined)
  const tx = { execute, update: () => ({ set: () => ({ where }) }) }
  const db = {
    transaction: async (work: (t: typeof tx) => Promise<unknown>) => {
      await new Promise((resolve) => setTimeout(resolve, queueMs))
      return work(tx)
    },
  } as unknown as DatabaseService['db']
  return { db, where, execute }
}

describe('a health write queued for a pool connection (backlog 367)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.advanceTimersByTime(60_000) // the monotonic clock does not start at 0 in a running process
  })
  afterEach(() => vi.useRealTimers())

  it('never runs when the connection came too late to end inside the handler wait', async () => {
    const { db, where, execute } = busyDb(LONGEST_QUEUE_MS + 1)
    const refused = createDrizzleModelHealthStore(db)
      .clearFlag('MODEL_UNREACHABLE')
      .catch((err: unknown) => err)
    await vi.runAllTimersAsync()
    expect(await refused).toMatchObject({
      message: 'model health write waited too long for a connection',
    })
    expect(execute).not.toHaveBeenCalled()
    expect(where).not.toHaveBeenCalled()
  })

  it('runs when the server timeout still fits inside that wait', async () => {
    const { db, where } = busyDb(LONGEST_QUEUE_MS)
    const written = createDrizzleModelHealthStore(db).clearFlag('MODEL_UNREACHABLE')
    await vi.runAllTimersAsync()
    await written
    expect(where).toHaveBeenCalledOnce()
  })

  it.each([
    ['forward', 3_600_000, 1, true],
    ['back', -3_600_000, LONGEST_QUEUE_MS + 1, false],
  ])('a wall clock set %s during the wait decides nothing', async (_l, shiftMs, queueMs, runs) => {
    const { db, where } = busyDb(queueMs)
    const settled = createDrizzleModelHealthStore(db)
      .clearFlag('MODEL_UNREACHABLE')
      .catch(() => undefined)
    vi.setSystemTime(Date.now() + shiftMs)
    await vi.runAllTimersAsync()
    await settled
    expect(where).toHaveBeenCalledTimes(runs ? 1 : 0)
  })
})
