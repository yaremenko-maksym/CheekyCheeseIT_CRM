import { afterEach, describe, expect, it, vi } from 'vitest'
import { NoOpenCycleError } from '../ownership/job-run-ledger'
import {
  CLOSE_GRACE_MS,
  SWEEP_RETRIED,
  type WindowDeps,
  runCollectionWindow,
} from './collection-window'

/**
 * r5 Task 2.5 T5 — the window loop over fakes (real timers, tens of milliseconds). The real
 * Postgres cases (claims, fencing, cycle rows) are in `collection-window.integration.spec.ts`.
 */
const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() }

function deps(over: {
  recoverExpired?: () => Promise<number>
  closeCycle?: () => Promise<boolean>
  countDue?: () => Promise<number>
  startDue?: (
    ...args: Parameters<WindowDeps['worker']['startDue']>
  ) => Promise<Omit<Awaited<ReturnType<WindowDeps['worker']['startDue']>>, 'refused'>>
  active?: () => number
}) {
  const ledger = {
    recoverExpired: vi.fn(over.recoverExpired ?? (() => Promise.resolve(0))),
    closeCycle: vi.fn(over.closeCycle ?? (() => Promise.resolve(true))),
    countDue: vi.fn<WindowDeps['ledger']['countDue']>(over.countDue ?? (() => Promise.resolve(0))),
  }
  const worker = {
    startDue: vi.fn(
      over.startDue ?? (() => Promise.resolve({ claimed: 0, settled: Promise.resolve([]) })),
    ),
    get activeRuns() {
      return over.active?.() ?? 0
    },
  }
  return { ledger, worker, logger } as unknown as WindowDeps & {
    ledger: typeof ledger
    worker: typeof worker
  }
}

const input = { cycleId: 'c1', types: ['ARBEITNOW_API' as const], windowMs: 400, intervalMs: 20 }

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('runCollectionWindow', () => {
  it('ends DRAINED when nothing is claimable and nothing runs, and closes the cycle', async () => {
    const d = deps({})
    const summary = await runCollectionWindow(d, input)
    expect(summary).toMatchObject({
      ended: 'DRAINED',
      iterations: 1,
      claimed: 0,
      cycleClosed: true,
    })
    expect(d.ledger.closeCycle).toHaveBeenCalledWith('c1')
    // strict: an absent `onlyIds` is an absent key, not `onlyIds: undefined`
    expect(d.worker.startDue.mock.calls[0]?.[0]).toStrictEqual({
      cycleId: 'c1',
      onlyTypes: ['ARBEITNOW_API'],
    })
    const count = d.ledger.countDue.mock.calls[0]?.[0] as { lookaheadMs: number }
    expect(count).toStrictEqual({ onlyTypes: ['ARBEITNOW_API'], lookaheadMs: expect.any(Number) })
    // the look-ahead is what is left of the window: a gap opening inside it keeps the window open
    expect(count.lookaheadMs).toBeGreaterThan(input.windowMs - 100)
    expect(count.lookaheadMs).toBeLessThanOrEqual(input.windowMs)
  })

  it('calls recoverExpired on EVERY iteration (SR-M-19)', async () => {
    let n = 0
    const d = deps({
      startDue: () => {
        n += 1
        return Promise.resolve({ claimed: n <= 3 ? 1 : 0, settled: Promise.resolve([]) })
      },
      active: () => 0,
    })
    // claimed 1,1,1 keep it going (active is 0 but claimedNow > 0); the 4th pass drains.
    const summary = await runCollectionWindow(d, input)
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 4, claimed: 3 })
    expect(d.ledger.recoverExpired).toHaveBeenCalledTimes(4)
  })

  it('a throwing or rejecting step does not stop the later steps, and nothing is rethrown', async () => {
    const d = deps({
      recoverExpired: () => Promise.reject(new Error('db down')),
      startDue: () => Promise.reject(new Error('claim down')),
      closeCycle: () => Promise.reject(new Error('close down')),
    })
    const summary = await runCollectionWindow(d, input)
    expect(summary).toMatchObject({ ended: 'DRAINED', cycleClosed: false })
    expect(d.worker.startDue).toHaveBeenCalledTimes(1)
    expect(d.ledger.closeCycle).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('recoverExpired failed (Error)'),
    )
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('closing the cycle failed'))
  })

  it('AC 5: ends at the window even while work is claimed on every pass and a run never ends', async () => {
    const d = deps({
      startDue: () => Promise.resolve({ claimed: 1, settled: new Promise(() => undefined) }),
      active: () => 1,
    })
    const t0 = performance.now()
    const summary = await runCollectionWindow(d, input)
    const elapsed = performance.now() - t0
    expect(summary.ended).toBe('WINDOW')
    expect(summary.cycleClosed).toBe(true)
    expect(elapsed).toBeGreaterThanOrEqual(input.windowMs - 5)
    expect(elapsed).toBeLessThan(input.windowMs + 150)
  })

  it('AC 12: a hung claim and a hung recoverExpired cannot stretch the window', async () => {
    const d = deps({
      recoverExpired: () => new Promise(() => undefined),
      startDue: () => new Promise(() => undefined),
      active: () => 1,
    })
    const t0 = performance.now()
    const summary = await runCollectionWindow(d, input)
    expect(summary.ended).toBe('WINDOW')
    expect(performance.now() - t0).toBeLessThan(input.windowMs + 150)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('did not settle within the window'),
    )
  })

  it('wakes early when a run finishes, instead of sleeping the whole interval', async () => {
    let n = 0
    let running = 0
    const d = deps({
      startDue: () => {
        n += 1
        if (n === 1) {
          running = 1
          return Promise.resolve({
            claimed: 1,
            settled: new Promise((r) =>
              setTimeout(() => {
                running = 0
                r([])
              }, 30),
            ),
          })
        }
        return Promise.resolve({ claimed: 0, settled: Promise.resolve([]) })
      },
      active: () => running,
    })
    const t0 = performance.now()
    const summary = await runCollectionWindow(d, { ...input, intervalMs: 5_000, windowMs: 10_000 })
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 2 })
    expect(performance.now() - t0).toBeLessThan(1_000)
  })

  it('keeps waiting while sources of the set are still due behind a busy host, then drains', async () => {
    let due = 3
    const d = deps({ countDue: () => Promise.resolve(due--) })
    const summary = await runCollectionWindow(d, input)
    // due reads 3, 2, 1, then 0: the fourth empty pass ends the window
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 4, claimed: 0 })
  })

  it('a failed due count counts as nothing due: a sick database ends the window', async () => {
    const d = deps({ countDue: () => Promise.reject(new Error('db down')) })
    const summary = await runCollectionWindow(d, input)
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 1 })
  })

  it('passes the spec seam onlyIds to both the claim and the count', async () => {
    const d = deps({})
    await runCollectionWindow(d, { ...input, onlyIds: ['id-1'] })
    expect(d.worker.startDue.mock.calls[0]?.[0]).toStrictEqual({
      cycleId: 'c1',
      onlyTypes: ['ARBEITNOW_API'],
      onlyIds: ['id-1'],
    })
    expect(d.ledger.countDue).toHaveBeenCalledWith({
      onlyTypes: ['ARBEITNOW_API'],
      onlyIds: ['id-1'],
      lookaheadMs: expect.any(Number),
    })
  })

  it('a window already over at the start claims nothing and still closes the cycle', async () => {
    const d = deps({})
    const summary = await runCollectionWindow(d, {
      ...input,
      startedAt: performance.now() - 10_000,
    })
    expect(summary).toMatchObject({ ended: 'WINDOW', iterations: 0, cycleClosed: true })
    expect(d.worker.startDue).not.toHaveBeenCalled()
  })

  it('a window with exactly 0 ms left runs no pass (the boundary is exclusive)', async () => {
    const d = deps({})
    const summary = await runCollectionWindow(
      { ...d, monotonicNow: () => 100 },
      { ...input, windowMs: 100, startedAt: 0 },
    )
    expect(summary.iterations).toBe(0)
    expect(d.worker.startDue).not.toHaveBeenCalled()
  })

  it('names the step that failed or hung, and logs how the window ended', async () => {
    const d = deps({
      startDue: () => Promise.reject(new Error('x')),
      countDue: () => Promise.reject(new Error('y')),
    })
    await runCollectionWindow(d, input)
    expect(logger.error).toHaveBeenCalledWith('collection window: claim failed (Error)')
    expect(logger.error).toHaveBeenCalledWith('collection window: countDue failed (Error)')
    expect(logger.log).toHaveBeenCalledWith(
      'collection window DRAINED: iterations=1, claimed=0, running=0',
    )
    const hung = deps({ recoverExpired: () => new Promise(() => undefined), active: () => 1 })
    await runCollectionWindow(hung, { ...input, windowMs: 60 })
    expect(logger.warn).toHaveBeenCalledWith(
      'collection window: recoverExpired did not settle within the window',
    )
    expect(logger.log).toHaveBeenCalledWith(expect.stringContaining('collection window WINDOW:'))
  })

  it('leaves no timer behind once it has returned', async () => {
    vi.useFakeTimers()
    const d = deps({})
    await runCollectionWindow(d, { ...input, windowMs: 10_000 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not spin on a run that has already finished (the pending set is pruned)', async () => {
    let n = 0
    const d = deps({
      startDue: () => {
        n += 1
        return Promise.resolve({
          claimed: n === 1 ? 1 : 0,
          settled: Promise.resolve([]),
        })
      },
      active: () => 1, // something (another claim) keeps the window open
    })
    const summary = await runCollectionWindow(d, { ...input, windowMs: 300, intervalMs: 50 })
    expect(summary.ended).toBe('WINDOW')
    expect(summary.iterations).toBeGreaterThanOrEqual(3)
    expect(summary.iterations).toBeLessThan(12) // ~ 300 / 50, not thousands
  })

  it('CR-M-1: a closeCycle that never settles is given CLOSE_GRACE_MS, then logged; the handler returns', async () => {
    vi.useFakeTimers()
    const d = deps({ closeCycle: () => new Promise(() => undefined) })
    let done = false
    const run = runCollectionWindow(d, { ...input, windowMs: 10_000 }).then((r) => {
      done = true
      return r
    })
    await vi.advanceTimersByTimeAsync(CLOSE_GRACE_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const summary = await run
    expect(summary.cycleClosed).toBe(false)
    expect(logger.warn).toHaveBeenCalledWith(
      'collection window: closing the cycle did not settle within its grace',
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes the cycle even after the window is spent (the grace is on top of it)', async () => {
    const d = deps({ startDue: () => new Promise(() => undefined), active: () => 1 })
    const summary = await runCollectionWindow(d, { ...input, windowMs: 50 })
    expect(summary).toMatchObject({ ended: 'WINDOW', cycleClosed: true })
  })

  it('a claim that reports the shared cycle closed ends the window at once, without counting or polling', async () => {
    const d = deps({ startDue: () => Promise.reject(new NoOpenCycleError()) })
    const summary = await runCollectionWindow(d, { ...input, windowMs: 10_000 })
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 1 })
    expect(d.ledger.countDue).not.toHaveBeenCalled()
    // a different failure does not: the count decides
    const other = deps({ startDue: () => Promise.reject(new RangeError('invalid cycle id')) })
    await runCollectionWindow(other, input)
    expect(other.ledger.countDue).toHaveBeenCalledTimes(1)
    const generic = deps({ startDue: () => Promise.reject(new Error('no open cycle')) })
    await runCollectionWindow(generic, input)
    expect(generic.ledger.countDue).toHaveBeenCalledTimes(1)
    // backlog 341 (a): the class decides, never the text -- a bare RangeError with the same words
    // is an ordinary claim failure
    const lookalike = deps({
      startDue: () => Promise.reject(new RangeError('no open cycle with that id')),
    })
    await runCollectionWindow(lookalike, input)
    expect(lookalike.ledger.countDue).toHaveBeenCalledTimes(1)
  })

  it('backlog 404: a closed cycle is an expected end, never logged as `claim failed (RangeError)`', async () => {
    logger.error.mockClear()
    const d = deps({ startDue: () => Promise.reject(new NoOpenCycleError()) })
    await runCollectionWindow(d, { ...input, windowMs: 10_000 })
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.log).toHaveBeenCalledWith(
      'collection window: the cycle is no longer open; nothing more to claim',
    )
  })
})

describe('runCollectionWindow, sweep mode (source fetch strategy U3)', () => {
  it('claims and counts with the sweep scope; a refused source is skipped for the rest of the window', async () => {
    let pass = 0
    const d = deps({
      startDue: () => {
        pass += 1
        return Promise.resolve({
          claimed: 0,
          refused:
            pass === 1
              ? [
                  { sourceId: 's-blocked', reason: 'NOT_ACTIVATABLE' as const },
                  { sourceId: 's-busy', reason: 'HOST_BUSY' as const },
                  { sourceId: 's-gap', reason: 'HOST_RATE_GAP' as const },
                ]
              : [],
          settled: Promise.resolve([]),
        })
      },
      countDue: () => Promise.resolve(pass < 2 ? 1 : 0),
    })
    const summary = await runCollectionWindow(d, { ...input, sweep: true })
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 2 })
    expect(d.worker.startDue.mock.calls[0]?.[0]).toStrictEqual({
      cycleId: 'c1',
      onlyTypes: ['ARBEITNOW_API'],
      sweep: { cycleId: 'c1', skipIds: [] },
    })
    // the persistent refusal is skipped; the busy host and the rate gap are tried again
    expect(d.worker.startDue.mock.calls[1]?.[0]).toMatchObject({
      sweep: { cycleId: 'c1', skipIds: ['s-blocked'] },
    })
    expect(d.ledger.countDue.mock.calls[0]?.[0]).toMatchObject({
      sweep: { cycleId: 'c1', skipIds: ['s-blocked'] },
    })
  })

  it('outside sweep mode a refusal is never skipped and no sweep scope is sent', async () => {
    const d = deps({
      startDue: () =>
        Promise.resolve({
          claimed: 0,
          refused: [{ sourceId: 's-blocked', reason: 'NOT_ACTIVATABLE' as const }],
          settled: Promise.resolve([]),
        }),
    })
    await runCollectionWindow(d, input)
    expect(d.worker.startDue.mock.calls[0]?.[0]).not.toHaveProperty('sweep')
    expect(d.ledger.countDue.mock.calls[0]?.[0]).not.toHaveProperty('sweep')
  })

  it('SWEEP_RETRIED is exactly the two refusals another run or an open gap ends', () => {
    expect([...SWEEP_RETRIED].sort()).toEqual(['HOST_BUSY', 'HOST_RATE_GAP'])
  })
})

describe('runCollectionWindow, detail pass (SFS U10, ADR 6a step 3)', () => {
  it('CR-M-2: a detail-pass source refused with a non-retriable reason is skipped for the rest of the window, and stops being counted', async () => {
    let pass = 0
    const d = deps({
      startDue: () => {
        pass += 1
        return Promise.resolve({
          claimed: 0,
          refused:
            pass === 1
              ? [
                  { sourceId: 's-blocked', reason: 'NOT_ACTIVATABLE' as const },
                  { sourceId: 's-busy', reason: 'HOST_BUSY' as const },
                  { sourceId: 's-gap', reason: 'HOST_RATE_GAP' as const },
                ]
              : [],
          settled: Promise.resolve([]),
        })
      },
      // Without the skip set the refused source would keep counting as due and the window would
      // re-pick it every interval for the whole pass; once skipped, the count falls to 0 and drains.
      countDue: () => Promise.resolve(pass < 2 ? 1 : 0),
    })
    const summary = await runCollectionWindow(d, { ...input, detailPass: true })
    expect(summary).toMatchObject({ ended: 'DRAINED', iterations: 2 })
    // first claim: the detail-pass scope with an empty skip set, and the DETAIL_ONLY run scope
    expect(d.worker.startDue.mock.calls[0]?.[0]).toStrictEqual({
      cycleId: 'c1',
      onlyTypes: ['ARBEITNOW_API'],
      detailPass: { cycleId: 'c1', skipIds: [] },
      scope: 'DETAIL_ONLY',
    })
    // second claim and the count both carry the persistent refusal; the busy host and gap are retried
    expect(d.worker.startDue.mock.calls[1]?.[0]).toMatchObject({
      detailPass: { cycleId: 'c1', skipIds: ['s-blocked'] },
    })
    expect(d.ledger.countDue.mock.calls[0]?.[0]).toMatchObject({
      detailPass: { cycleId: 'c1', skipIds: ['s-blocked'] },
    })
  })

  it('outside detail-pass mode no detailPass scope is sent', async () => {
    const d = deps({
      startDue: () =>
        Promise.resolve({
          claimed: 0,
          refused: [{ sourceId: 's-blocked', reason: 'NOT_ACTIVATABLE' as const }],
          settled: Promise.resolve([]),
        }),
    })
    await runCollectionWindow(d, input)
    expect(d.worker.startDue.mock.calls[0]?.[0]).not.toHaveProperty('detailPass')
    expect(d.ledger.countDue.mock.calls[0]?.[0]).not.toHaveProperty('detailPass')
  })

  it('backlog 343a: only a routine window marks its claims routine (the page cap)', async () => {
    const d = deps({})
    await runCollectionWindow(d, { ...input, routine: true })
    expect(d.worker.startDue.mock.calls[0]?.[0]).toMatchObject({ routine: true })
    const plain = deps({})
    await runCollectionWindow(plain, input)
    expect(plain.worker.startDue.mock.calls[0]?.[0]).not.toHaveProperty('routine')
  })
})
