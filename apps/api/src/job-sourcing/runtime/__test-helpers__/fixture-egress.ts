/**
 * Spec-only egress seam for the suites that route `fetch` to the local fixture server
 * (`routeFetchTo`). Fixture hostnames (`fx.host(...)`, `api.t5-ban.example`) do not resolve in
 * DNS, so the real pre-connect check in `boundedFetchText` would fail with ENOTFOUND before the
 * stubbed `fetch` is reached. While a route is installed every request lands on 127.0.0.1 and
 * nothing leaves the machine, so the check is skipped; otherwise the real `assertEgressAllowed`
 * runs. This file imports nothing at runtime, so a `vi.mock` factory can load it without a cycle:
 *
 *   vi.mock('../http/egress-lookup', async (importOriginal) =>
 *     (await import('./__test-helpers__/fixture-egress')).fixtureEgressLookup(importOriginal))
 */
type EgressLookup = typeof import('../../http/egress-lookup')

let activeRoutes = 0

/** Called by `routeFetchTo` (on install, then on restore). */
export function setFixtureRouting(on: boolean): void {
  activeRoutes = Math.max(0, activeRoutes + (on ? 1 : -1))
}

export async function fixtureEgressLookup(
  importOriginal: () => Promise<unknown>,
): Promise<EgressLookup> {
  const real = (await importOriginal()) as EgressLookup
  return {
    ...real,
    assertEgressAllowed: async (hostname, signal) => {
      if (activeRoutes === 0) return real.assertEgressAllowed(hostname, signal)
      signal?.throwIfAborted()
    },
  }
}
