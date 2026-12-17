import { afterEach, describe, expect, it, vi } from 'vitest'

import { fixtureEgressLookup, setFixtureRouting } from './fixture-egress'
import { type FixtureServer, routeFetchTo } from './runtime-harness'

/**
 * The spec-only egress seam: the real pre-connect check is skipped ONLY while a fixture route is
 * installed. A seam that stays open would hide a real egress refusal from every later spec; one
 * that never opens fails every routed spec on ENOTFOUND.
 */
async function seam() {
  const realCheck = vi.fn(async () => undefined)
  const lookup = await fixtureEgressLookup(async () => ({ assertEgressAllowed: realCheck }))
  const realCheckRan = async (): Promise<boolean> => {
    realCheck.mockClear()
    await lookup.assertEgressAllowed('fx.example', undefined)
    return realCheck.mock.calls.length === 1
  }
  return { lookup, realCheckRan }
}

afterEach(() => {
  // The route counter is module state: drain it (the clamp makes extra calls harmless).
  for (let i = 0; i < 5; i += 1) setFixtureRouting(false)
})

describe('setFixtureRouting', () => {
  it('runs the real check with no route, skips it while one is installed, and runs it again after', async () => {
    const { realCheckRan } = await seam()
    expect(await realCheckRan()).toBe(true)
    setFixtureRouting(true)
    expect(await realCheckRan()).toBe(false)
    setFixtureRouting(false)
    expect(await realCheckRan()).toBe(true)
  })

  it('counts nested routes: the check stays skipped until the last route is restored', async () => {
    const { realCheckRan } = await seam()
    setFixtureRouting(true)
    setFixtureRouting(true)
    setFixtureRouting(false)
    expect(await realCheckRan()).toBe(false)
    setFixtureRouting(false)
    expect(await realCheckRan()).toBe(true)
  })

  it('clamps at zero: a restore without an install does not leave the next route closed', async () => {
    const { realCheckRan } = await seam()
    setFixtureRouting(false)
    setFixtureRouting(true)
    expect(await realCheckRan()).toBe(false)
  })

  it('still honours an aborted signal while a route is installed', async () => {
    const { lookup } = await seam()
    setFixtureRouting(true)
    const reason = new Error('deadline')
    await expect(lookup.assertEgressAllowed('fx.example', AbortSignal.abort(reason))).rejects.toBe(
      reason,
    )
  })
})

describe('routeFetchTo', () => {
  it('opens the egress seam on install and closes it on restore', async () => {
    const { realCheckRan } = await seam()
    const realFetch = globalThis.fetch
    const restore = routeFetchTo({ port: 1 } as FixtureServer)
    try {
      expect(await realCheckRan()).toBe(false)
    } finally {
      restore()
    }
    expect(await realCheckRan()).toBe(true)
    expect(globalThis.fetch).toBe(realFetch)
  })
})
