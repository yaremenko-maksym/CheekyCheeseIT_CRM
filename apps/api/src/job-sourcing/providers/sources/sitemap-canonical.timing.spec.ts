import { describe, expect, it } from 'vitest'
import { canonicalUrlOf } from './sitemap-jsonld'

/**
 * Stopwatch half of the hostile-page guarantee (backlog 278): these 100 ms budgets are wall-clock
 * assertions, excluded from the default unit run and run alone in the dedicated Timing specs CI
 * job. The deterministic half — same hostile inputs, exact functional results — stays in
 * `sitemap-canonical.spec.ts` and gates every push.
 *
 * The canonical-link scan is linear (SR2-M-1, PR #1445): a No Fluff Jobs detail page (up to 2 MiB,
 * untrusted) reaches it through `selectByCanonical`.
 */
const MIB2 = 2 * 1024 * 1024
const repeat = (unit: string, tail = '') =>
  unit.repeat(Math.floor((MIB2 - tail.length) / unit.length)) + tail
const timed = (html: string) => {
  const started = performance.now()
  const result = canonicalUrlOf(html)
  return { result, ms: performance.now() - started }
}

describe('canonicalUrlOf is linear on hostile pages', () => {
  it('2 MiB of unclosed `<link ` finishes fast and finds nothing', () => {
    const { result, ms } = timed(repeat('<link '))
    expect(result).toBeNull()
    expect(ms).toBeLessThan(100)
  })

  it('2 MiB of closed non-canonical links finishes fast and finds nothing', () => {
    const { result, ms } = timed(repeat('<link rel="x">'))
    expect(result).toBeNull()
    expect(ms).toBeLessThan(100)
  })

  it('2 MiB of unclosed `<link ` closed once at the end finishes fast', () => {
    const { result, ms } = timed(repeat('<link ', '>'))
    expect(result).toBeNull()
    expect(ms).toBeLessThan(100)
  })

  it('a canonical link after 2 MiB of non-canonical links is still found', () => {
    const tail = '<link rel="canonical" href="https://x.example/job/1">'
    const { result, ms } = timed(repeat('<link rel="x">', tail))
    expect(result).toBe('https://x.example/job/1')
    expect(ms).toBeLessThan(100)
  })
})
