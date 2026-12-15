import { describe, expect, it, vi } from 'vitest'
import { applyButtonHrefs } from './nextleveljobs.provider'

// Backlog 341f: bounded-fetch resolves each hop's host before fetch; this spec only calls the pure
// scan, but the provider module is imported whole, so the egress lookup is stubbed as in the unit spec.
vi.mock('../../http/egress-lookup', () => ({ assertEgressAllowed: async () => undefined }))

/**
 * Stopwatch half of the hostile-page guarantee (backlog 278): these 100 ms budgets are wall-clock
 * assertions, excluded from the default unit run and run alone in the dedicated Timing specs CI
 * job. The deterministic half — same hostile inputs, exact functional results — stays in
 * `nextleveljobs.apply-button.spec.ts` and gates every push.
 *
 * H-3 (task sources-16): the "Apply here" button scan is linear. The regex it replaced spent 5.3 s
 * on a 200 KB page (`[^>]*` lookahead, quadratic).
 */
const BUTTON = (href: string, cls = 'btn bg-lime-500 px-4') =>
  `<a class="${cls}" href="${href}">Apply here</a>`

/** The time budget. Under Stryker it is unbounded: instrumenting every expression stretches the
 * clock with no change to the scan, and a mutant that makes it super-linear is still caught there
 * by Stryker's own timeout. Every other run (unit, pre-push, CI) holds the 100 ms. */
const BUDGET_MS =
  process.env['STRYKER_MUTATOR_WORKER'] === undefined ? 100 : Number.POSITIVE_INFINITY

describe('applyButtonHrefs is linear on hostile pages', () => {
  const MIB2 = 2 * 1024 * 1024
  const repeat = (unit: string, tail = '') =>
    unit.repeat(Math.floor((MIB2 - tail.length) / unit.length)) + tail
  const timed = (html: string) => {
    const started = performance.now()
    const result = applyButtonHrefs(html)
    return { result, ms: performance.now() - started }
  }

  it.each([
    ['unclosed `<a `', repeat('<a ')],
    ['unclosed `<a ` closed once at the end', repeat('<a ', '>')],
    ['button classes, unclosed', repeat('<a class="bg-lime-500" ')],
    ['button classes closed once at the end', repeat('<a class="bg-lime-500" ', '>')],
    [
      'one tag of many hrefs, closed once',
      `<a class="bg-lime-500"${repeat(' href="https://a"', '>')}`,
    ],
    [
      'many hrefs, then a long run of spaces',
      `<a class="bg-lime-500"${repeat(' href="https://a"', `>${' '.repeat(100_000)}`)}`,
    ],
    ['buttons without their text', repeat('<a class="bg-lime-500" href="https://a.example/1">')],
    ['class attributes without the token', repeat('<a class="x" ')],
    ['open class values', repeat(' class="bg-lime-500 ')],
  ])('2 MiB of %s finishes in under 100 ms', (_name, html) => {
    const { ms } = timed(html)
    expect(ms).toBeLessThan(BUDGET_MS)
  })

  it('a button after 2 MiB of near misses is still found', () => {
    const { result, ms } = timed(repeat('<a class="bg-lime-500" >', BUTTON('https://a.example/1')))
    expect(result).toEqual(['https://a.example/1'])
    expect(ms).toBeLessThan(BUDGET_MS)
  })
})
