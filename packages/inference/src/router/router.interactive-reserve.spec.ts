import { describe, expect, it } from 'vitest'
import { NOON } from './__test-helpers__/refresh-world'
import {
  config,
  deps,
  OPENROUTER,
  GOOD,
  GROQ,
  hostOf,
  REQ,
  scriptedFetch,
} from './__test-helpers__/router-harness'
import { createRouter, INTERACTIVE_RESERVE_FRACTION } from './router'
import { createMemoryRouteStatePort, EMPTY_ROUTE_STATE, providerDay } from './state'
import type { HostedProvider } from './config'

const used = (entries: [HostedProvider, number][]) =>
  createMemoryRouteStatePort({
    ...EMPTY_ROUTE_STATE,
    providers: entries.map(([provider, requests]) => ({
      provider,
      auth: false,
      ownCap: { day: providerDay(provider, NOON), requests, tokens: 0 },
    })),
  })

const BACKGROUND = { ...REQ, priority: 'background' as const }

async function runOn(
  routes: unknown[],
  state: ReturnType<typeof used>,
  req: typeof REQ | typeof BACKGROUND,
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
    expect(last.r).toEqual({ ok: false, code: 'LIMITS_EXHAUSTED' })
    expect(last.hosts).toHaveLength(0)
    const fresh = await runOn([tiny], used([['groq', 0]]), BACKGROUND)
    expect(fresh.hosts).toEqual([hostOf.groq])
  })

  it('every route inside the reserve: a background call ends LIMITS_EXHAUSTED, sending nothing', async () => {
    // Both 1000 a day: 200 and 250 left, each inside the 300 reserve.
    const { r, hosts, events } = await runOn(
      [GROQ, OPENROUTER],
      used([
        ['groq', 800],
        ['openrouter', 750],
      ]),
      BACKGROUND,
    )
    expect(r).toEqual({ ok: false, code: 'LIMITS_EXHAUSTED' })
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
})
