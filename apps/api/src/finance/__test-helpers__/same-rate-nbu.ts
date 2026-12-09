/**
 * Manager-role plan PR 7b part 3: readers price each row at the NBU rate of its own business
 * day. These doubles let a spec written before that change keep its figures unchanged.
 */
import { type Mock, vi } from 'vitest'

/** A row's business day (`tx_date` is NOT NULL in the schema). */
export const SAME_DAY_ROW = { txDate: new Date('2026-05-31T00:00:00Z') }

/** An NBU stub whose every business day answers today's `rates`. */
export function sameRateNbu<R extends object>(rates: R) {
  return {
    getRates: vi.fn(async () => rates),
    getRatesForDays: vi.fn(
      async (days: readonly string[]) =>
        new Map(days.map((date) => [date, { ...rates, date, stale: false }])),
    ),
  }
}

/** `db.db.select().from().where()`: the payout's unlocked pre-read of its candidates' days. */
export function preRead(rows: unknown[]): Mock {
  return vi.fn().mockReturnValue({
    from: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(rows) }),
  })
}
