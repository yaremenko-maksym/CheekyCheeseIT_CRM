import { describe, expect, it } from 'vitest'
import { NOON } from './__test-helpers__/refresh-world'
import {
  config,
  deps,
  OPENROUTER,
  GEMINI,
  GOOD,
  GROQ,
  answer,
  hostOf,
  REQ,
  scriptedFetch,
} from './__test-helpers__/router-harness'
import { createRouter, INTERACTIVE_RESERVE_FRACTION } from './router'
import {
  createMemoryRouteStatePort,
  createOwnCapPort,
  EMPTY_ROUTE_STATE,
  providerDay,
} from './state'
import type { HostedProvider } from './config'

const used = (entries: [HostedProvider, number, number?][]) =>
  createMemoryRouteStatePort({
    ...EMPTY_ROUTE_STATE,
    providers: entries.map(([provider, requests, tokens = 0]) => ({
      provider,
      auth: false,
      ownCap: { day: providerDay(provider, NOON), requests, tokens },
    })),
  })

const BACKGROUND = { ...REQ, priority: 'background' as const }

async function runOn(
  routes: unknown[],
  state: ReturnType<typeof used>,
  req: Parameters<ReturnType<typeof createRouter>['run']>[0],
) {
  const f = scriptedFetch(() => GOOD)
  const d = deps(f.fetchImpl, { routeState: state, now: () => NOON })
  const r = await createRouter(config(routes as never), d).run(req)
  return { r, hosts: f.sent.map((s) => s.host), events: d.events }
}

describe('router: background calls leave an interactive reserve (30 % of a route own cap)', () => {
  it('the reserve is 30 %', () => {
    expect(INTERACTIVE_RESERVE_FRACTION).toBe(0.3)
  })

  // GROQ: 1000 a day at a 100 % share, so the reserve is 300 requests.
  it('a background call skips a route with 300 of 1000 left', async () => {
    const { hosts, events } = await runOn([GROQ, OPENROUTER], used([['groq', 700]]), BACKGROUND)
    expect(hosts[0]).toBe(hostOf.openrouter)
    expect(events.some((e) => e.type === 'ATTEMPT' && e.route === 'groq')).toBe(false)
  })

  it('a background call takes a route with 301 of 1000 left', async () => {
    const { hosts } = await runOn([GROQ, OPENROUTER], used([['groq', 699]]), BACKGROUND)
    expect(hosts[0]).toBe(hostOf.groq)
  })

  it('an interactive call (no priority) takes the same route with 300 left', async () => {
    const { r, hosts } = await runOn([GROQ], used([['groq', 700]]), REQ)
    expect(r.ok).toBe(true)
    expect(hosts).toEqual([hostOf.groq])
  })

  it('the reserve is at least one request: a 2-a-day route keeps its last one', async () => {
    const tiny = { ...GROQ, freeLimit: { requestsPerDay: 2 } }
    const last = await runOn([tiny], used([['groq', 1]]), BACKGROUND)
    expect(last.r).toEqual({ ok: false, code: 'RESERVED_FOR_INTERACTIVE' })
    expect(last.hosts).toHaveLength(0)
    const fresh = await runOn([tiny], used([['groq', 0]]), BACKGROUND)
    expect(fresh.hosts).toEqual([hostOf.groq])
  })

  it('every route inside the reserve: a background call defers (RESERVED_FOR_INTERACTIVE), sending nothing', async () => {
    // Both 1000 a day: 200 and 250 left, each inside the 300 reserve.
    const { r, hosts, events } = await runOn(
      [GROQ, OPENROUTER],
      used([
        ['groq', 800],
        ['openrouter', 750],
      ]),
      BACKGROUND,
    )
    expect(r).toEqual({ ok: false, code: 'RESERVED_FOR_INTERACTIVE' })
    expect(hosts).toHaveLength(0)
    expect(events).toContainEqual({
      type: 'EXHAUSTED',
      reasons: [
        { route: 'groq', code: 'CAP' },
        { route: 'openrouter', code: 'CAP' },
      ],
    })
  })

  it('an interactive call on the same all-reserved state is answered', async () => {
    const { r } = await runOn(
      [GROQ, OPENROUTER],
      used([
        ['groq', 800],
        ['openrouter', 750],
      ]),
      REQ,
    )
    expect(r.ok).toBe(true)
  })

  it('a background call that only the reserve held back on one route defers, even with another route spent', async () => {
    // groq's own cap is full (a real limit); openrouter has 250 left, inside its reserve.
    const { r } = await runOn(
      [GROQ, OPENROUTER],
      used([
        ['groq', 1000],
        ['openrouter', 750],
      ]),
      BACKGROUND,
    )
    expect(r).toEqual({ ok: false, code: 'RESERVED_FOR_INTERACTIVE' })
  })

  it('a background call on routes whose own caps are full ends LIMITS_EXHAUSTED', async () => {
    const { r, hosts } = await runOn(
      [GROQ, OPENROUTER],
      used([
        ['groq', 1000],
        ['openrouter', 1000],
      ]),
      BACKGROUND,
    )
    expect(r).toEqual({ ok: false, code: 'LIMITS_EXHAUSTED' })
    expect(hosts).toHaveLength(0)
  })
})

// GEMINI at 20 a day: the vision reserve (10) is above the interactive one (30 % = 6).
describe('router: a route held off only by the vision reserve is plain exhausted, not reserved', () => {
  const SMALL_GEMINI = { ...GEMINI, freeLimit: { requestsPerDay: 20 } }

  it('a background text call, Gemini with 8 left and Groq spent, ends LIMITS_EXHAUSTED', async () => {
    const { r, hosts } = await runOn(
      [GROQ, SMALL_GEMINI],
      used([
        ['groq', 1000],
        ['gemini', 12],
      ]),
      BACKGROUND,
    )
    expect(r).toEqual({ ok: false, code: 'LIMITS_EXHAUSTED' })
    expect(hosts).toHaveLength(0)
  })

  it('a background image call on the same Gemini with 5 left is held for interactive calls', async () => {
    const { r, hosts } = await runOn(
      [GROQ, SMALL_GEMINI],
      used([
        ['groq', 1000],
        ['gemini', 15],
      ]),
      { ...BACKGROUND, images: ['AAAA'] },
    )
    expect(r).toEqual({ ok: false, code: 'RESERVED_FOR_INTERACTIVE' })
    expect(hosts).toHaveLength(0)
  })
})

describe('router: the reserve binds every unit of a background call, not only its first', () => {
  const INVALID = answer({ wrong: 'shape' })

  async function correctionRun(req: typeof REQ | typeof BACKGROUND) {
    // 301 left: the first unit is outside the reserve, the correction's unit would be inside it.
    const state = used([['groq', 699]])
    const f = scriptedFetch((_s, n) => (n === 1 ? INVALID : GOOD))
    const d = deps(f.fetchImpl, {
      routeState: state,
      ownCap: createOwnCapPort({ state, now: () => NOON }),
      now: () => NOON,
    })
    const r = await createRouter(config([GROQ]), d).run(req)
    return { r, hosts: f.sent.map((s) => s.host) }
  }

  it('a background call with an invalid first reply does not take the correction attempt', async () => {
    const { r, hosts } = await correctionRun(BACKGROUND)
    expect(hosts).toEqual([hostOf.groq])
    expect(r).toEqual({ ok: false, code: 'RESERVED_FOR_INTERACTIVE' })
  })

  it('an interactive call on the same state takes the correction and is answered', async () => {
    const { r, hosts } = await correctionRun(REQ)
    expect(hosts).toEqual([hostOf.groq, hostOf.groq])
    expect(r.ok).toBe(true)
  })
})

describe('router: the interactive reserve covers a token day too', () => {
  // 100 000 tokens a day at a 100 % share: the reserve is 30 000 tokens.
  const TOKENS = { ...GROQ, freeLimit: { requestsPerDay: 1000, tokensPerDay: 100_000 } }

  it('a background call skips a route with 30 000 of 100 000 tokens left', async () => {
    const { r, hosts } = await runOn([TOKENS], used([['groq', 0, 70_000]]), BACKGROUND)
    expect(hosts).toHaveLength(0)
    expect(r).toEqual({ ok: false, code: 'RESERVED_FOR_INTERACTIVE' })
  })

  it('a background call takes the route with 30 001 tokens left', async () => {
    const { hosts } = await runOn([TOKENS], used([['groq', 0, 69_999]]), BACKGROUND)
    expect(hosts).toEqual([hostOf.groq])
  })

  it('an interactive call takes the route with 30 000 tokens left', async () => {
    const { r } = await runOn([TOKENS], used([['groq', 0, 70_000]]), REQ)
    expect(r.ok).toBe(true)
  })

  it('a route without a token day has no token reserve', async () => {
    const { hosts } = await runOn([GROQ], used([['groq', 0, 10_000_000]]), BACKGROUND)
    expect(hosts).toEqual([hostOf.groq])
  })
})
