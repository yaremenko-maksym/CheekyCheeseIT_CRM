import { describe, expect, it } from 'vitest'
import { parseDiceListing } from './dice.provider'

/**
 * Stopwatch half of the hostile-page guarantee (backlog 278): this 100 ms budget is a wall-clock
 * assertion, excluded from the default unit run and run alone in the dedicated Timing specs CI
 * job. The deterministic half — same hostile input, exact parse result — stays in
 * `dice.provider.spec.ts` and gates every push.
 */
describe('parseDiceListing timing on hostile pages', () => {
  it('parses 4 MiB of repeated push openers in linear time (NU-M-1)', () => {
    const opener = '<script>self.__next_f.push(['
    const adversarial = opener.repeat(Math.ceil((4 * 1024 * 1024) / opener.length))
    const started = performance.now()
    expect(parseDiceListing(adversarial)).toEqual({ ok: false, message: '0 search job lists' })
    // The lazy regex took 45 s on this input; a linear scan takes a few ms.
    expect(performance.now() - started).toBeLessThan(100)
  })
})
