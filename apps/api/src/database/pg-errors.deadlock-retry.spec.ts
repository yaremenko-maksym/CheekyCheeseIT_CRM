import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import { PG_DEADLOCK_DETECTED, RestartTransaction, withDeadlockRetry } from './pg-errors'

/**
 * PR #1623 fix round 4 (owner decision 2026-12-12): the archive / share writers re-run their
 * WHOLE transaction when Postgres kills it with 40P01, and answer 409 — never 500 — once the
 * bounded attempts run out.
 */

/** The shape drizzle-orm surfaces: the SQLSTATE lives on `.cause`, not on the top-level error. */
const deadlock = () =>
  Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED }),
  })

const noSleep = () => vi.fn(async (_ms: number) => {})

describe('withDeadlockRetry', () => {
  it('returns the first result and never sleeps when the transaction commits at once', async () => {
    const run = vi.fn(async () => 'committed')
    const sleep = noSleep()

    await expect(withDeadlockRetry(run, { sleep })).resolves.toBe('committed')

    expect(run).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('re-runs the whole transaction after a deadlock and returns the later success', async () => {
    const run = vi.fn<() => Promise<string>>()
    run.mockRejectedValueOnce(deadlock()).mockResolvedValueOnce('second attempt')
    const sleep = noSleep()

    await expect(withDeadlockRetry(run, { sleep })).resolves.toBe('second attempt')

    expect(run).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  it('re-runs it after a serialization failure too', async () => {
    const failure = Object.assign(new Error('could not serialize access'), { code: '40001' })
    const run = vi.fn<() => Promise<string>>()
    run.mockRejectedValueOnce(failure).mockResolvedValueOnce('second attempt')

    await expect(withDeadlockRetry(run, { sleep: noSleep() })).resolves.toBe('second attempt')
  })

  it('stops after 3 attempts by default and answers 409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', async () => {
    const run = vi.fn(async () => {
      throw deadlock()
    })
    const sleep = noSleep()

    const err = await captureRejection(() => withDeadlockRetry(run, { sleep }))

    expect(run).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(409)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
    })
  })

  // CR-H-1 of #1712: the body found, behind a lock, a row it had to lock earlier.
  it('runs again after RestartTransaction, within the same bound', async () => {
    const run = vi.fn<() => Promise<string>>()
    run.mockRejectedValueOnce(new RestartTransaction('x')).mockResolvedValueOnce('second attempt')
    await expect(withDeadlockRetry(run, { sleep: noSleep() })).resolves.toBe('second attempt')

    const always = vi.fn(async () => {
      throw new RestartTransaction('x')
    })
    const err = await captureRejection(() => withDeadlockRetry(always, { sleep: noSleep() }))
    expect(always).toHaveBeenCalledTimes(3)
    expect((err as HttpException).getStatus()).toBe(409)
  })

  it('honours a custom attempt count', async () => {
    const run = vi.fn(async () => {
      throw deadlock()
    })

    await captureRejection(() => withDeadlockRetry(run, { attempts: 2, sleep: noSleep() }))

    expect(run).toHaveBeenCalledTimes(2)
  })

  it('re-throws any other error unchanged on the first attempt', async () => {
    const other = Object.assign(new Error('unique'), { code: '23505' })
    const run = vi.fn(async () => {
      throw other
    })
    const sleep = noSleep()

    const err = await captureRejection(() => withDeadlockRetry(run, { sleep }))

    expect(err).toBe(other)
    expect(run).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('really waits on the default timer before the next attempt', async () => {
    vi.useFakeTimers()
    try {
      const run = vi.fn<() => Promise<string>>()
      run.mockRejectedValueOnce(deadlock()).mockResolvedValueOnce('after the pause')

      const result = withDeadlockRetry(run, { random: () => 0 })
      await vi.advanceTimersByTimeAsync(9)
      expect(run).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)

      await expect(result).resolves.toBe('after the pause')
      expect(run).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits a jittered 10-49 ms between attempts', async () => {
    const run = vi.fn(async () => {
      throw deadlock()
    })
    const sleep = noSleep()
    const random = vi.fn<() => number>().mockReturnValueOnce(0).mockReturnValueOnce(0.999)

    await captureRejection(() => withDeadlockRetry(run, { sleep, random }))

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([10, 49])
  })
})
