import 'reflect-metadata'
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GLOBAL_LIMIT_DEFAULT,
  GLOBAL_TTL_DEFAULT_MS,
  RelaxableThrottle,
} from './throttle-decorators'

// CR-865-M-9: RelaxableThrottle sets resolver functions, not numbers, as throttler
// metadata. Both modes are read through the metadata the decorator writes.
type Resolver = () => number

function decorated(prodLimit: number, ttlMs?: number): { limit: Resolver; ttl: Resolver } {
  class Target {
    handler(): void {}
  }
  const descriptor = Object.getOwnPropertyDescriptor(Target.prototype, 'handler')!
  RelaxableThrottle(prodLimit, ttlMs)(Target.prototype, 'handler', descriptor)
  return {
    limit: Reflect.getMetadata('THROTTLER:LIMITdefault', descriptor.value) as Resolver,
    ttl: Reflect.getMetadata('THROTTLER:TTLdefault', descriptor.value) as Resolver,
  }
}

describe('RelaxableThrottle', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('normal mode (relax flag unset)', () => {
    it('applies the prod limit and the given TTL', () => {
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('THROTTLE_RELAXED', '')
      const { limit, ttl } = decorated(5, 15_000)
      expect(limit()).toBe(5)
      expect(ttl()).toBe(15_000)
    })

    it('defaults the TTL to the global TTL', () => {
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('THROTTLE_RELAXED', '')
      expect(decorated(5).ttl()).toBe(GLOBAL_TTL_DEFAULT_MS)
    })
  })

  describe('production ignores the relax flag', () => {
    it('keeps the prod limit and TTL even with THROTTLE_RELAXED=true', () => {
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('THROTTLE_RELAXED', 'true')
      vi.stubEnv('THROTTLER_LIMIT', '1000')
      vi.stubEnv('THROTTLER_TTL_MS', '120000')
      const { limit, ttl } = decorated(5, 15_000)
      expect(limit()).toBe(5)
      expect(ttl()).toBe(15_000)
    })
  })

  describe('relaxed mode (non-prod + THROTTLE_RELAXED=true)', () => {
    it('raises the limit to the global limit and uses the global TTL', () => {
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('THROTTLE_RELAXED', 'true')
      vi.stubEnv('THROTTLER_LIMIT', '1000')
      vi.stubEnv('THROTTLER_TTL_MS', '120000')
      const { limit, ttl } = decorated(5, 15_000)
      expect(limit()).toBe(1000)
      expect(ttl()).toBe(120_000)
    })

    it('never lowers the limit below the prod limit (Math.max)', () => {
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('THROTTLE_RELAXED', 'true')
      vi.stubEnv('THROTTLER_LIMIT', '3')
      expect(decorated(50).limit()).toBe(50)
    })

    it('falls back to the global defaults when the env overrides are unset', () => {
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('THROTTLE_RELAXED', 'true')
      vi.stubEnv('THROTTLER_LIMIT', '')
      vi.stubEnv('THROTTLER_TTL_MS', '')
      const { limit, ttl } = decorated(5, 15_000)
      expect(limit()).toBe(GLOBAL_LIMIT_DEFAULT)
      expect(ttl()).toBe(GLOBAL_TTL_DEFAULT_MS)
    })
  })
})

describe('controllers', () => {
  it('never use a raw @Throttle, which ignores THROTTLE_RELAXED', () => {
    const controllers = globSync('**/*.controller.ts', { cwd: resolve(__dirname, '..') })
    expect(controllers.length).toBeGreaterThan(0)

    const raw = controllers.filter((file) =>
      /^\s*@Throttle\(/m.test(readFileSync(resolve(__dirname, '..', file), 'utf8')),
    )
    expect(raw).toEqual([])
  })
})
