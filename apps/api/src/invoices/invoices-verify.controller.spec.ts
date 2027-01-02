import '../test/__test-helpers__/stub-heavy-packages'
import 'reflect-metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IS_PUBLIC_KEY } from '../auth/public.decorator'
import { InvoicesVerifyController } from './invoices-verify.controller'

const verify = InvoicesVerifyController.prototype.verify
const throttle = (kind: 'LIMIT' | 'TTL'): unknown =>
  (Reflect.getMetadata(`THROTTLER:${kind}default`, verify) as () => number)()

describe('InvoicesVerifyController', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('is public, with a limit of its own that no env value lowers or lifts in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('THROTTLE_RELAXED', 'true')
    vi.stubEnv('THROTTLER_LIMIT', '1000')

    expect(Reflect.getMetadata(IS_PUBLIC_KEY, verify)).toBe(true)
    expect(throttle('LIMIT')).toBe(30)
    expect(throttle('TTL')).toBe(60_000)
  })
})
