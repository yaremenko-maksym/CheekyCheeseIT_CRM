import { describe, expect, it, vi } from 'vitest'
import { TelemetryDigestController } from './telemetry-digest.controller'
import type { TelemetryDigestService } from './telemetry-digest.service'

const since = '2026-01-01T00:00:00.000Z'

describe('TelemetryDigestController.getDigest: query flags', () => {
  it.each([
    [{}, { includeUx: false, includeErrors: true }],
    [{ errors: '1' }, { includeUx: false, includeErrors: true }],
    [{ errors: '0' }, { includeUx: false, includeErrors: false }],
    [
      { ux: '1', errors: '0' },
      { includeUx: true, includeErrors: false },
    ],
  ])('%o -> %o', async (query, flags) => {
    const getDigest = vi.fn().mockResolvedValue({ errors: [] })
    const controller = new TelemetryDigestController({
      getDigest,
    } as unknown as TelemetryDigestService)

    await controller.getDigest({ since, ...query })

    expect(getDigest).toHaveBeenCalledWith({ since: new Date(since), ...flags })
  })

  it('refuses an unknown value of `errors`', async () => {
    const getDigest = vi.fn()
    const controller = new TelemetryDigestController({
      getDigest,
    } as unknown as TelemetryDigestService)

    await expect(controller.getDigest({ since, errors: 'no' })).rejects.toThrow(
      '`errors` must be 0 or 1',
    )
    expect(getDigest).not.toHaveBeenCalled()
  })
})
