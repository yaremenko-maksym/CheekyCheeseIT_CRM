import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { LEDGER_CATALOG_SNAPSHOT } from '../runtime/ledger-catalog.snapshot'
import { JobRunLedger, NoOpenCycleError } from './job-run-ledger'

/**
 * r5 Task 2.5 T5 — `closeCycle`, `countDue` and the `onlyIds` / `onlyTypes` scope, over a database
 * double that records the SQL it is handed (the mutation gate runs no integration spec, so the
 * statements are pinned here; `job-run-ledger.window.integration.spec.ts` runs them on Postgres).
 */
const dialect = new PgDialect()
const ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

function ledgerOver(rows: Record<string, unknown>[]) {
  const execute = vi.fn(async (_q: SQL) => ({ rows }))
  const ledger = new JobRunLedger({ execute } as never, {} as never, {} as never)
  const last = () => dialect.sqlToQuery(execute.mock.calls.at(-1)![0])
  return { ledger, execute, last }
}

describe('closeCycle', () => {
  it('closes an OPEN cycle: the statement, the id as a parameter, true when one row changed', async () => {
    const { ledger, last } = ledgerOver([{ id: ID }])
    expect(await ledger.closeCycle(ID)).toBe(true)
    expect(last().sql).toBe(
      `UPDATE job_collection_cycles SET status = 'CLOSED', closed_at = clock_timestamp()
           WHERE id = $1::uuid AND status = 'OPEN' RETURNING id`,
    )
    expect(last().params).toEqual([ID])
  })

  it('false when nothing changed (already closed, or no such cycle); never more than one row is true', async () => {
    expect(await ledgerOver([]).ledger.closeCycle(ID)).toBe(false)
    expect(await ledgerOver([{ id: 1 }, { id: 2 }]).ledger.closeCycle(ID)).toBe(false)
  })

  it('refuses an id that is not a uuid before it reaches the database', async () => {
    const { ledger, execute } = ledgerOver([])
    await expect(ledger.closeCycle('1; DROP TABLE job_collection_cycles')).rejects.toThrow(
      'invalid cycle id',
    )
    expect(execute).not.toHaveBeenCalled()
  })
})

describe('countDue, the sweep scope (U3)', () => {
  const CYCLE = '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e'
  const interval = { intervalMinutes: 60, offIntervalMinutes: null, window: null }
  const catalog = {
    entry: (id: string) =>
      ({
        'm.interval': { fetchProfile: interval, floorHours: 0 },
        'm"q\\b': { fetchProfile: interval, floorHours: 1.5 },
        'm.fixed': {
          fetchProfile: {
            ...interval,
            fixedSlots: { timeZone: 'Europe/Kyiv', times: ['08:00'] },
          },
          floorHours: 6,
        },
        'm.null': { fetchProfile: null, floorHours: 0 },
      })[id],
    hostPolicy: () => undefined,
    onDemandTypes: () => [],
  }

  it('counts with the sweep predicate, over the sweepable manifest ids only, minus the skipped sources', async () => {
    const execute = vi.fn(async (q: SQL) =>
      dialect.sqlToQuery(q).sql.includes('DISTINCT manifest_id')
        ? {
            rows: [
              { manifest_id: 'm.interval' },
              { manifest_id: 'm"q\\b' },
              { manifest_id: 'm.fixed' },
              { manifest_id: 'm.null' },
              { manifest_id: 'm.unknown' },
            ],
          }
        : { rows: [{ n: 4 }] },
    )
    const ledger = new JobRunLedger({ execute } as never, {} as never, catalog as never)
    expect(await ledger.countDue({ sweep: { cycleId: CYCLE, skipIds: [ID] } })).toBe(4)
    // the manifest ids, the cycle start (the sweep day), the count
    expect(execute).toHaveBeenCalledTimes(3)
    const first = dialect.sqlToQuery(execute.mock.calls[0]![0])
    expect(first.sql).toBe(
      'SELECT DISTINCT manifest_id FROM job_sources WHERE manifest_id IS NOT NULL',
    )
    const cycle = dialect.sqlToQuery(execute.mock.calls[1]![0])
    expect(cycle.sql).toContain('FROM job_collection_cycles WHERE id = $1::uuid')
    expect(cycle.params).toEqual([CYCLE])
    const count = dialect.sqlToQuery(execute.mock.calls[2]![0])
    expect(count.sql).not.toContain('<= clock_timestamp() +')
    expect(count.sql).toContain('sr.cycle_id = $')
    expect(count.sql).toMatch(/job_sources\.manifest_id = ANY\(\$\d+::text\[\]\)/)
    expect(count.sql).toMatch(/NOT \(job_sources\.id = ANY\(\$\d+::uuid\[\]\)\)/)
    // only the two interval entries, each quoted, the quote and the backslash escaped
    expect(count.params).toContain('{"m.interval","m\\"q\\\\b"}')
    expect(count.params).toContain(`{${ID}}`)
    expect(count.params).toContain(CYCLE)
    // CR-M-1 / SR-M-1: no run since one tick period before the cycle opened, nor inside the floor
    expect(count.sql).toContain(
      'rr.started_at >= (SELECT c.started_at FROM job_collection_cycles c WHERE c.id = $',
    )
    // CR-M-3: one tick period plus one tick window, in seconds
    expect(count.params).toContain(1140)
    // the floors, in minutes, aligned with the ids: 0 and 1.5 h
    expect(count.params).toContain('{0,90}')
    expect(count.sql).toMatch(/AS f\(id, minutes\)\s+WHERE f\.id = job_sources\.manifest_id/)
  })

  describe('the sweep day (only on a day the profile has a slot)', () => {
    const profileOf = (id: string) =>
      LEDGER_CATALOG_SNAPSHOT.entries.find((e) => e.id === id)!.fetchProfile
    const IDS = [
      'theirstack.api.senior',
      'jooble.api.senior-developer-remote',
      'greenhouse.board.stripe',
      'arbeitnow.api.feed',
    ]
    const realCatalog = {
      entry: (id: string) => ({ fetchProfile: profileOf(id), floorHours: 0 }),
      hostPolicy: () => undefined,
      onDemandTypes: () => [],
    }

    async function sweptIdsOn(cycleStartedAt: string | null): Promise<unknown[]> {
      const execute = vi.fn(async (q: SQL) => {
        const text = dialect.sqlToQuery(q).sql
        if (text.includes('DISTINCT manifest_id'))
          return { rows: IDS.map((manifest_id) => ({ manifest_id })) }
        if (text.includes('AS started_ms'))
          return {
            rows: cycleStartedAt === null ? [] : [{ started_ms: Date.parse(cycleStartedAt) }],
          }
        return { rows: [{ n: 0 }] }
      })
      const ledger = new JobRunLedger({ execute } as never, {} as never, realCatalog as never)
      await ledger.countDue({ sweep: { cycleId: CYCLE, skipIds: [] } })
      return dialect.sqlToQuery(execute.mock.calls.at(-1)![0]).params
    }

    it('a Mondays-only entry (TheirStack, Jooble) is not swept on a Tuesday, the off-interval board still is', async () => {
      // 2026-11-17 is a Tuesday; 06:00 UTC is the 08:00 Kyiv sweep
      expect(await sweptIdsOn('2026-11-17T06:00:00.000Z')).toContain(
        '{"greenhouse.board.stripe","arbeitnow.api.feed"}',
      )
    })

    it('a Mondays-only entry is swept on a Monday', async () => {
      expect(await sweptIdsOn('2026-11-23T06:00:00.000Z')).toContain(
        '{"theirstack.api.senior","jooble.api.senior-developer-remote","greenhouse.board.stripe","arbeitnow.api.feed"}',
      )
    })

    it('on a Saturday a working-hours profile with an off interval is still swept; one with a null off is not', async () => {
      expect(await sweptIdsOn('2026-11-21T06:00:00.000Z')).toContain('{"greenhouse.board.stripe"}')
    })

    it('the day is read in the window`s own zone: 23:30 UTC Sunday is already Monday in Kyiv', async () => {
      expect(await sweptIdsOn('2026-11-22T23:30:00.000Z')).toContain(
        '{"theirstack.api.senior","jooble.api.senior-developer-remote","greenhouse.board.stripe","arbeitnow.api.feed"}',
      )
    })

    it('an unreadable cycle start fails closed for the day-limited entries only', async () => {
      expect(await sweptIdsOn(null)).toContain('{"greenhouse.board.stripe"}')
    })
  })

  it('without a sweep it never reads the manifest ids', async () => {
    const execute = vi.fn(async (_q: SQL) => ({ rows: [{ n: 1 }] }))
    const ledger = new JobRunLedger({ execute } as never, {} as never, catalog as never)
    await ledger.countDue({})
    expect(execute).toHaveBeenCalledTimes(1)
  })
})

/**
 * U10 (ADR 6a step 3; AC5 + SPEC-M-1): the DETAIL_ONLY-pass scope of `countDue` / `claimDue`. The
 * mutation gate runs unit-only, so the branch that selects the detail-pass predicate and the
 * sweep/detailPass mutual-exclusivity guard are pinned here; the real-Postgres claim is
 * `job-run-ledger.detail-pass.integration.spec.ts`.
 */
describe('countDue, the detailPass scope (U10)', () => {
  const CYCLE = '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e'
  const catalog = { onDemandTypes: () => ['REMOTIVE_API'] }

  it('counts with the detail-pass predicate: the ON_DEMAND types, this cycle, a pending DETAIL_FETCH join', async () => {
    const execute = vi.fn(async (_q: SQL) => ({ rows: [{ n: 3 }] }))
    const ledger = new JobRunLedger({ execute } as never, {} as never, catalog as never)
    expect(await ledger.countDue({ detailPass: { cycleId: CYCLE } })).toBe(3)
    const q = dialect.sqlToQuery(execute.mock.calls[0]![0])
    // The detail-pass predicate, not the cadence/sweep one: the dirty-work DETAIL_FETCH join.
    expect(q.sql).toContain("dw.reason = 'DETAIL_FETCH'")
    expect(q.sql).toContain('dsr.namespace = job_sources.namespace')
    expect(q.sql).toContain('job_sources.type::text = ANY(')
    expect(q.params).toContain('{"REMOTIVE_API"}') // toTextArray quotes each element
    expect(q.params).toContain(CYCLE) // threaded as the sweepCycleId "not run in this cycle" term
  })

  it('sweep and detailPass together are refused before any query', async () => {
    const { ledger, execute } = ledgerOver([{ n: 0 }])
    await expect(
      ledger.countDue({ sweep: { cycleId: CYCLE, skipIds: [] }, detailPass: { cycleId: CYCLE } }),
    ).rejects.toThrow('mutually exclusive')
    expect(execute).not.toHaveBeenCalled()
  })
})

describe('claimDue, the sweep/detailPass guard and scope (U10)', () => {
  const CYCLE = '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e'
  const OTHER = '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f'
  const catalog = { onDemandTypes: () => ['REMOTIVE_API'], entry: () => undefined }

  // A recording transaction surfaces the predicate `pickDue` runs (the only place the chosen claim
  // predicate is observable at unit level); it returns no row, so the claim loop breaks at once. The
  // failure cap is a non-default 5 so the cadence term's bound params are distinguishable.
  function claimLedger() {
    const picks: ReturnType<typeof dialect.sqlToQuery>[] = []
    const execute = vi.fn(async (q: SQL) => {
      const text = dialect.sqlToQuery(q).sql
      if (/FROM job_collection_cycles/.test(text))
        return { rows: [{ id: CYCLE, trigger: 'SCHEDULED', requested_by: null }] }
      return { rows: [] } // sweepPredicate's DISTINCT manifest_id read, etc.
    })
    const transaction = vi.fn(
      async (fn: (tx: { execute: (q: SQL) => Promise<{ rows: unknown[] }> }) => unknown) =>
        fn({
          execute: async (q: SQL) => {
            picks.push(dialect.sqlToQuery(q))
            return { rows: [] }
          },
        }),
    )
    const ledger = new JobRunLedger(
      { execute, transaction } as never,
      {} as never,
      catalog as never,
      {
        maxConsecutiveFailures: 5,
      },
    )
    return { ledger, execute, picks }
  }

  const claim = (extra: Record<string, unknown>) => ({
    cycleId: CYCLE,
    owner: 'detail-worker',
    limit: 1,
    ...extra,
  })

  it('a detailPass-only claim proceeds and picks with the detail-pass predicate (the DETAIL_FETCH join)', async () => {
    const { ledger, picks } = claimLedger()
    await expect(ledger.claimDue(claim({ detailPass: { cycleId: CYCLE } }))).resolves.toEqual({
      claimed: [],
      refused: [],
    })
    // The claim's candidate query carries the detail-pass predicate, not the cadence/sweep one.
    expect(picks[0]?.sql).toContain("dw.reason = 'DETAIL_FETCH'")
    expect(picks[0]?.sql).toContain('dsr.namespace = job_sources.namespace')
  })

  it('a sweep-only claim proceeds with the sweep predicate: no mutual-exclusivity throw, no detailPass dereference', async () => {
    const { ledger, picks } = claimLedger()
    await expect(
      ledger.claimDue(claim({ sweep: { cycleId: CYCLE, skipIds: [] } })),
    ).resolves.toEqual({ claimed: [], refused: [] })
    // The sweep predicate, not the cadence one (its manifest-id scoping) nor the detail-pass one.
    expect(picks[0]?.sql).toContain('manifest_id = ANY(')
    expect(picks[0]?.sql).not.toContain("dw.reason = 'DETAIL_FETCH'")
  })

  it('a plain claim (no sweep, no detailPass) picks with the cadence predicate, at the ledger failure cap', async () => {
    const { ledger, picks } = claimLedger()
    await expect(ledger.claimDue(claim({}))).resolves.toEqual({ claimed: [], refused: [] })
    // The cadence predicate: the SCHEDULED trigger-mode term, this ledger's cap, no sweep scoping.
    expect(picks[0]?.sql).not.toContain('manifest_id = ANY(')
    expect(picks[0]?.params).toContain('SCHEDULED')
    expect(picks[0]?.params).toContain(5)
  })

  it('sweep and detailPass together are refused before the cycle is read', async () => {
    const { ledger, execute } = claimLedger()
    await expect(
      ledger.claimDue(
        claim({ sweep: { cycleId: CYCLE, skipIds: [] }, detailPass: { cycleId: CYCLE } }),
      ),
    ).rejects.toThrow('mutually exclusive')
    expect(execute).not.toHaveBeenCalled()
  })

  it('a detailPass claim naming another cycle is refused', async () => {
    const { ledger } = claimLedger()
    await expect(ledger.claimDue(claim({ detailPass: { cycleId: OTHER } }))).rejects.toThrow(
      /another cycle/,
    )
  })
})

describe('countDue', () => {
  it('counts the sources the scheduled due predicate admits, narrowed by nothing by default', async () => {
    const { ledger, last } = ledgerOver([{ n: 7 }])
    expect(await ledger.countDue({})).toBe(7)
    expect(last().sql).toMatch(/^SELECT count\(\*\)::int AS n FROM job_sources\s+WHERE \(/)
    expect(last().sql).toMatch(/\)\s+AND true AND true$/)
    expect(last().sql).not.toContain('ANY(')
  })

  it('asks the SCHEDULED due predicate, at the ledger`s own failure cap', async () => {
    const execute = vi.fn(async (_q: SQL) => ({ rows: [{ n: 0 }] }))
    const ledger = new JobRunLedger({ execute } as never, {} as never, {} as never, {
      maxConsecutiveFailures: 5,
    })
    await ledger.countDue({})
    const { params } = dialect.sqlToQuery(execute.mock.calls[0]![0])
    expect(params).toContain('SCHEDULED') // the trigger-mode term; a manual trigger drops the cadence term
    expect(params).toContain(5) // consecutive_failures < the cap this ledger was built with
    expect(params).not.toContain(3)
  })

  it('looks ahead by lookaheadMs, floored, never negative, and never past the 10-minute limit', async () => {
    const slackOf = async (lookaheadMs?: number) => {
      const { ledger, last } = ledgerOver([{ n: 0 }])
      await ledger.countDue(lookaheadMs === undefined ? {} : { lookaheadMs })
      return last().params.filter((p) => typeof p === 'number' && p >= 0 && p !== 3)
    }
    expect(await slackOf()).toEqual([0])
    expect(await slackOf(2_500.9)).toEqual([2_500])
    expect(await slackOf(-5)).toEqual([0])
    expect(await slackOf(60 * 60_000)).toEqual([600_000]) // MAX_EARLY_DUE_SLACK_MS
  })

  it('no row, or a null count, is zero', async () => {
    expect(await ledgerOver([]).ledger.countDue({})).toBe(0)
    expect(await ledgerOver([{ n: null }]).ledger.countDue({})).toBe(0)
  })

  it('narrows to the ids and the types it is given, as bound parameters', async () => {
    const { ledger, last } = ledgerOver([{ n: 2 }])
    await ledger.countDue({ onlyIds: [ID], onlyTypes: ['JUSTJOIN_HTML', 'DICE_HTML'] })
    expect(last().sql).toMatch(
      /AND job_sources\.id = ANY\(\$\d+::uuid\[\]\) AND job_sources\.type::text = ANY\(\$\d+::text\[\]\)$/,
    )
    expect(last().params).toContain(`{${ID}}`)
    expect(last().params).toContain('{JUSTJOIN_HTML,DICE_HTML}')
  })

  it('narrows by ids alone and by types alone', async () => {
    const ids = ledgerOver([{ n: 1 }])
    await ids.ledger.countDue({ onlyIds: [ID] })
    expect(ids.last().sql).toMatch(/AND job_sources\.id = ANY\(\$\d+::uuid\[\]\) AND true$/)
    const types = ledgerOver([{ n: 1 }])
    await types.ledger.countDue({ onlyTypes: ['DICE_HTML'] })
    expect(types.last().sql).toMatch(
      /AND true AND job_sources\.type::text = ANY\(\$\d+::text\[\]\)$/,
    )
  })

  it('an id that is not a uuid is refused; a type that is not a type name is refused', async () => {
    const { ledger, execute } = ledgerOver([{ n: 0 }])
    await expect(ledger.countDue({ onlyIds: ['x'] })).rejects.toThrow('not a uuid')
    for (const bad of ['', 'a', '1X', 'X;', 'X Y', "X'", `A${'B'.repeat(64)}`]) {
      await expect(ledger.countDue({ onlyTypes: [bad as never] })).rejects.toThrow('not a type')
    }
    expect(execute).not.toHaveBeenCalled()
  })

  it('accepts the shortest and the longest well-formed type names', async () => {
    const { ledger, last } = ledgerOver([{ n: 0 }])
    await ledger.countDue({ onlyTypes: ['A', `A${'B'.repeat(63)}`, 'A_1'] as never })
    expect(last().params).toContain(`{A,A${'B'.repeat(63)},A_1}`)
  })
})

describe('a claim naming a cycle that is not OPEN (backlog 341 (a))', () => {
  it('claimDue refuses with NoOpenCycleError, a RangeError keeping the old message', async () => {
    const { ledger } = ledgerOver([])
    const err = await ledger
      .claimDue({ cycleId: ID, owner: 'w', limit: 0 })
      .catch((e: unknown) => e)
    // `runCollectionWindow` matches the class; older callers match RangeError and the text.
    expect(err).toBeInstanceOf(NoOpenCycleError)
    expect(err).toBeInstanceOf(RangeError)
    expect((err as Error).name).toBe('NoOpenCycleError')
    expect((err as Error).message).toBe('no open cycle with that id')
  })
})
