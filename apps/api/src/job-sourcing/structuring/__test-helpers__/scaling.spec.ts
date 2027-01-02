import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cpuMs, expectScaling } from './scaling'

/** The helper is an oracle for the ReDoS specs, so it is tested like one: it must be able to fail. */
describe('expectScaling (test helper)', () => {
  it('times each side exactly three times, the small side first, when the bound holds', () => {
    const calls: string[] = []
    expectScaling(
      () => calls.push('small'),
      () => calls.push('big'),
      8,
    )
    expect(calls).toEqual(['small', 'small', 'small', 'big', 'big', 'big'])
  })

  // CPU milliseconds, not wall clock: on a loaded host a wall-clock spin gets a fraction of a core
  // and could cost less than the slack, so these cases would stop proving anything.
  const burn = (ms: number): number => {
    const started = process.cpuUsage()
    let spins = 0
    while (process.cpuUsage(started).user < ms * 1000) spins += 1
    return spins
  }

  it('fails when the big side costs more than factor x small + slack in every round', () => {
    let runs = 0
    const big = (): void => {
      runs += 1
      burn(200)
    }
    expect(() => expectScaling(() => undefined, big, 8)).toThrow()
    expect(runs).toBe(9)
  })

  it('times another round after a miss, so a busy moment does not fail linear work', () => {
    let runs = 0
    const big = (): void => {
      runs += 1
      if (runs <= 3) burn(200)
    }
    expectScaling(() => undefined, big, 8)
    expect(runs).toBe(6)
  })

  describe('on a CPU clock that moves in 16 ms steps, as on Windows', () => {
    const STEP_US = 16_000
    let spentUs = 0
    const work = (ms: number) => (): void => {
      spentUs += ms * 1000
    }
    beforeEach(() => {
      spentUs = 0
      vi.spyOn(process, 'cpuUsage').mockImplementation((since) => {
        spentUs += 1 // so that a loop that waits for the next step ends
        const user = Math.floor(spentUs / STEP_US) * STEP_US
        return { user: user - (since?.user ?? 0), system: 0 }
      })
    })
    afterEach(() => vi.restoreAllMocks())

    it('passes work within the factor although the small side reads 0', () => {
      expect(() => expectScaling(work(14), work(7 * 14), 8)).not.toThrow()
    })

    it('still fails work that is quadratic on a 4x input', () => {
      expect(() => expectScaling(work(14), work(16 * 14), 8)).toThrow()
    })
  })

  it('counts CPU time, not time the process spends descheduled', () => {
    // A 300 ms block costs (almost) no CPU, so it must not read as 300 ms: this is what keeps a
    // loaded host, which deschedules the long side more often than the short one, out of the ratio.
    const blocked = cpuMs(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300))
    expect(blocked).toBeLessThan(50)
    let spins = 0
    const spent = cpuMs(() => {
      const started = process.cpuUsage()
      while (process.cpuUsage(started).user < 100_000) spins += 1
    })
    expect(spent).toBeGreaterThanOrEqual(100)
    expect(spins).toBeGreaterThan(0)
  })
})
