import { describe, expect, it } from 'vitest'
import type { JobSourceDto } from '@crm/shared'
import { deriveSourceState } from '../source-state'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')

const source = (over: Partial<JobSourceDto> = {}): JobSourceDto => ({
  id: '55555555-5555-4555-8555-555555555555',
  type: 'DOU_RSS',
  enabled: true,
  triggerMode: 'SCHEDULED',
  lastCollectedAt: null,
  disabledReason: null,
  budget: { state: 'ACTIVE', limit: 500, window: 'MONTH', used: 1, remaining: 499, resetsAt: null },
  readiness: 'VERIFIED',
  adminState: 'ACTIVE',
  lastErrorCode: null,
  ...over,
})

describe('deriveSourceState', () => {
  it('477: an ACCESS_POLICY last error reads paused with its code and no end time', () => {
    expect(deriveSourceState(source({ lastErrorCode: 'ACCESS_POLICY' }), NOW)).toEqual({
      kind: 'paused',
      pausedUntil: null,
      code: 'ACCESS_POLICY',
    })
  })

  it('477: another last error without a cooldown still reads running', () => {
    expect(deriveSourceState(source({ lastErrorCode: 'HTTP_429' }), NOW).kind).toBe('running')
  })

  it.each(['MISCONFIGURED', 'EXHAUSTED'] as const)(
    '420: an enabled source whose budget is %s reads stopped',
    (state) => {
      const budget = { ...source().budget, state }
      expect(deriveSourceState(source({ budget }), NOW).kind).toBe('stopped')
    },
  )

  it('420: a switched-off source with a spent budget stays disabled (the switch wins)', () => {
    const budget = { ...source().budget, state: 'EXHAUSTED' as const }
    expect(deriveSourceState(source({ enabled: false, budget }), NOW).kind).toBe('disabled')
  })

  describe('SPEC-M-1: the account meter', () => {
    const meter = (used: number, limit: number | null): NonNullable<JobSourceDto['meter']> => ({
      unit: 'REQUEST',
      window: 'MONTH',
      limit,
      used,
      reserved: 0,
      uncertain: 0,
      resetsAt: '2026-12-01T00:00:00.000Z',
    })

    it('an ACTIVE budget beside a full account meter reads stopped', () => {
      expect(deriveSourceState(source({ meter: meter(200, 200) }), NOW).kind).toBe('stopped')
    })

    it('an ACTIVE budget beside a meter one short of full still reads running', () => {
      expect(deriveSourceState(source({ meter: meter(199, 200) }), NOW).kind).toBe('running')
    })

    it('an unlimited meter (null limit) never stops the source', () => {
      expect(deriveSourceState(source({ meter: meter(5000, null) }), NOW).kind).toBe('running')
    })
  })
})
