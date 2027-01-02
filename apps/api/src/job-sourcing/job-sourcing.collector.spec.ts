import type { Logger } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { JobExclusionDto } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { JobSourceCollector, budgetStateOf } from './job-sourcing.collector'
import type { JobRunLedger } from './ownership/job-run-ledger'
import type { JobSourceRegistry } from './registry/job-source-registry'

/** The collection itself is covered through `JobSourcingService`, which still owns the entry points. */
describe('budgetStateOf', () => {
  it('passes the budget columns of a source row through', () => {
    const start = new Date('2026-11-01T00:00:00Z')
    expect(
      budgetStateOf({
        id: 's1',
        type: 'DOU_RSS',
        config: {},
        budgetLimit: 10,
        budgetWindow: 'DAY',
        budgetUsed: 4,
        budgetWindowStartedAt: start,
      }),
    ).toEqual({ limit: 10, window: 'DAY', used: 4, windowStartedAt: start })
  })

  it('reads a row without budget columns as unlimited and unused', () => {
    expect(budgetStateOf({ id: 's1', type: 'DOU_RSS', config: {} })).toEqual({
      limit: null,
      window: null,
      used: 0,
      windowStartedAt: null,
    })
  })
})

describe('pauseAfterRefusal', () => {
  it('leaves a source whose type has no registered contract alone: no pause, no error', async () => {
    const pauseLegacyAccess = vi.fn()
    const collector = new JobSourceCollector(
      {} as unknown as DatabaseService,
      { get: () => undefined } as unknown as JobSourceRegistry,
      { pauseLegacyAccess } as unknown as JobRunLedger,
      false,
      {} as unknown as Logger,
      async () => new Map(),
    )
    await expect(
      collector.pauseAfterRefusal({ id: 's1', type: 'DOU_RSS', config: {} }, 'refused'),
    ).resolves.toBeUndefined()
    expect(pauseLegacyAccess).not.toHaveBeenCalled()
  })
})

describe('the bridge roster', () => {
  it('pairs every eligible senior with the exclusions read for all of them in one call', async () => {
    const [a, b] = [[{ value: 'a' }], []] as unknown as JobExclusionDto[][]
    const buildExclusionSets = vi.fn(
      async () =>
        new Map([
          ['s1', a!],
          ['s2', b!],
        ]),
    )
    const collector = new JobSourceCollector(
      {} as unknown as DatabaseService,
      {} as unknown as JobSourceRegistry,
      undefined,
      true,
      {} as unknown as Logger,
      buildExclusionSets,
    )
    vi.spyOn(collector, 'findEligibleSeniorIds').mockResolvedValue(['s1', 's2'])
    await expect(collector['buildRoster']()).resolves.toEqual([
      { seniorId: 's1', exclusions: a },
      { seniorId: 's2', exclusions: b },
    ])
    expect(buildExclusionSets.mock.calls).toEqual([[['s1', 's2']]])
  })
})
