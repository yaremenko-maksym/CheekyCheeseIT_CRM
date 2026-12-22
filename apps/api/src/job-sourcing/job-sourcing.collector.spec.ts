import { describe, expect, it } from 'vitest'
import { budgetStateOf } from './job-sourcing.collector'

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
