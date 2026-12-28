import { describe, expect, it, vi } from 'vitest'
import type { ClaimedRun } from '../ownership/job-run-ledger'
import { ContextRefusedError } from './collection-context'
import { JobRunWorker, type RunReport, endingOf } from './job-run-worker'

/**
 * Backlog 343 (i): a tick reads only the fetch profile's `routinePages`; a sweep reads every page.
 * The cap itself is the context's (`collection-context.spec.ts`, "the routine page cap"); here, how
 * the worker ends a capped run, and which passes are capped at all.
 */
const S = ['sekrit-key']
const open = { closed: null, banCode: null, unrecordedBan: null } as const
const capped = { ...open, pageCapped: true } as const
const refusedAtCap = new ContextRefusedError(
  'PAGE_CAP',
  'the run reached its routine cap of 2 pages',
)

describe('endingOf: a run stopped at its routine page cap', () => {
  it('ends SUCCEEDED with PARTIAL coverage, whatever the adapter made of the refusal', () => {
    const want = { outcome: 'SUCCEEDED', errorCode: null, coverage: 'PARTIAL' }
    expect(endingOf({ kind: 'THREW', error: refusedAtCap }, capped, S)).toEqual(want)
    const batch = {
      stop: 'ERROR',
      stopCode: 'PAGE_CAP',
      requests: [{ errorCode: 'PAGE_CAP' }],
    } as never
    expect(endingOf({ kind: 'BATCH', batch }, capped, S)).toEqual(want)
  })

  it('the same refusal without the cap latch is not a success (the latch, not the code, decides)', () => {
    expect(endingOf({ kind: 'THREW', error: refusedAtCap }, open, S).outcome).not.toBe('SUCCEEDED')
  })

  it('a ban, a fence and a deadline still win over the cap', () => {
    const threw = { kind: 'THREW', error: refusedAtCap } as const
    expect(endingOf(threw, { ...capped, closed: 'BANNED' }, S).outcome).toBe('FAILED')
    expect(endingOf(threw, { ...capped, closed: 'FENCED' }, S)).toMatchObject({
      errorCode: 'RUN_FENCED',
    })
    expect(endingOf(threw, { ...capped, closed: 'DEADLINE' }, S)).toMatchObject({
      outcome: 'PARTIAL',
      errorCode: 'DEADLINE',
    })
  })
})

describe('JobRunWorker.startDue: only the tick is capped', () => {
  const run = {
    runId: 'run-1',
    sourceId: 'src-1',
    sourceType: 'ARBEITNOW_API',
  } as never as ClaimedRun
  const report = { runId: 'run-1', outcome: 'SUCCEEDED' } as never as RunReport

  function build() {
    const worker = new JobRunWorker(
      {
        ledger: {
          claimDue: vi.fn().mockResolvedValue({ claimed: [run], refused: [] }),
          claimSource: vi.fn().mockResolvedValue({ kind: 'CLAIMED', run }),
          recoverExpired: vi.fn().mockResolvedValue(0),
          options: { leaseMs: 6_000, runMaxAgeMs: 60_000 },
        },
      } as never,
      {
        owner: 'spec',
        poolSize: 3,
        heartbeatMs: 1_000,
        runDeadlineMs: 5_000,
        deadlineGraceMs: 500,
      },
    )
    const runClaimed = vi.spyOn(worker, 'runClaimed').mockResolvedValue(report)
    return { worker, runClaimed }
  }

  it('the tick (a pass marked routine) runs its claims routine', async () => {
    const { worker, runClaimed } = build()
    await (
      await worker.startDue({ cycleId: 'cyc', routine: true })
    ).settled
    expect(runClaimed).toHaveBeenCalledWith(run, undefined, true, expect.any(Number))
  })

  it('an unmarked pass (the daily HTML window) runs its claims uncapped', async () => {
    const { worker, runClaimed } = build()
    await (
      await worker.startDue({ cycleId: 'cyc' })
    ).settled
    expect(runClaimed).toHaveBeenCalledWith(run, undefined, false, expect.any(Number))
  })

  it('a sweep runs its claims uncapped', async () => {
    const { worker, runClaimed } = build()
    await (
      await worker.startDue({ cycleId: 'cyc', sweep: { cycleId: 'cyc', skipIds: [] } })
    ).settled
    expect(runClaimed).toHaveBeenCalledWith(run, undefined, false, expect.any(Number))
  })

  it('a detail pass runs its claims uncapped', async () => {
    const { worker, runClaimed } = build()
    await (
      await worker.startDue({ cycleId: 'cyc', detailPass: {} as never })
    ).settled
    expect(runClaimed).toHaveBeenCalledWith(run, undefined, false, expect.any(Number))
  })

  it('a run of one source started by hand is uncapped', async () => {
    const { worker, runClaimed } = build()
    await worker.runSource({ cycleId: 'cyc', sourceId: 'src-1', actor: 'admin-1' })
    expect(runClaimed).toHaveBeenCalledWith(run, undefined, false, expect.any(Number))
  })
})

describe('JobRunWorker.runClaimed: uncapped unless the caller marks the run routine', () => {
  const run = {
    runId: 'run-1',
    sourceId: 'src-1',
    sourceType: 'ARBEITNOW_API',
  } as never as ClaimedRun
  const report = { runId: 'run-1', outcome: 'SUCCEEDED' } as never as RunReport

  it('a run claimed without the routine flag (the manual path) executes uncapped', async () => {
    const ledger = { options: { leaseMs: 6_000, runMaxAgeMs: 60_000 } }
    const worker = new JobRunWorker({ ledger } as never, {
      owner: 'spec',
      poolSize: 3,
      heartbeatMs: 1_000,
      runDeadlineMs: 5_000,
      deadlineGraceMs: 500,
    })
    const execute = vi
      .spyOn(worker as never as { execute: () => Promise<RunReport> }, 'execute')
      .mockResolvedValue(report)
    await expect(worker.runClaimed(run)).resolves.toBe(report)
    expect(execute).toHaveBeenCalledWith(run, undefined, false, expect.any(Number))
  })
})
