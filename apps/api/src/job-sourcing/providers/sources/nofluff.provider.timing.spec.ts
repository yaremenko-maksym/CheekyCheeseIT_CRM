import { describe, expect, it, vi } from 'vitest'
import { parseNofluffListing } from './nofluff.provider'

// Backlog 341f: bounded-fetch resolves each hop's host before fetch; this spec only calls the pure
// parser, but the provider module is imported whole, so the egress lookup is stubbed as in the unit spec.
vi.mock('../../http/egress-lookup', () => ({ assertEgressAllowed: async () => undefined }))

/**
 * Stopwatch half of the hostile-page guarantee (backlog 278): this 100 ms budget is a wall-clock
 * assertion, excluded from the default unit run and run alone in the dedicated Timing specs CI
 * job. The deterministic half — same hostile input, exact parse result — stays in
 * `nofluff.provider.spec.ts` and gates every push.
 */
describe('parseNofluffListing timing on hostile pages', () => {
  it('parses 4 MiB of repeated state openers in linear time (NU-M-1)', () => {
    const opener = '<script id="serverApp-state" type="application/json">'
    const adversarial = opener.repeat(Math.ceil((4 * 1024 * 1024) / opener.length))
    const started = performance.now()
    expect(parseNofluffListing(adversarial)).toEqual({
      ok: false,
      message: 'no serverApp-state script',
    })
    // The lazy regex took 44 s on this input; a linear scan takes a few ms.
    expect(performance.now() - started).toBeLessThan(100)
  })
})
