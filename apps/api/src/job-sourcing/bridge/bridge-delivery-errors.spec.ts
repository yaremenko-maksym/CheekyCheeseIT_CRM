import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import type { NormalizedPosting } from '../job-source.provider'
import { RunFencedError } from '../ownership/run-ownership'
import {
  PostingUnresolvableError,
  bridgeResultCounts,
  enqueueLegacyPostings,
  isTerminalDeliveryError,
  type BridgeRun,
} from './bridge-delivery'

describe('enqueueLegacyPostings', () => {
  it('stamps each row with its feed position in microseconds on top of now() (T3 drains by created_at)', async () => {
    const posting = { sourceType: 'DOU_RSS', fingerprint: 'fp-x', title: 'A' } as NormalizedPosting
    const run: BridgeRun = {
      handle: {
        runId: '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b',
        ownerToken: '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c',
        fencingEpoch: 1,
      },
      sourceId: 'src-1',
      sourceType: 'DOU_RSS',
    }
    const values = vi.fn((_rows: { createdAt: SQL }[]) => ({
      onConflictDoNothing: async () => undefined,
    }))
    const source = {
      from: () => source,
      where: () => source,
      limit: async () => [{ type: 'DOU_RSS' }],
    }
    const tx = {
      execute: async () => ({ rows: [{ id: run.handle.runId }] }),
      select: () => source,
      insert: () => ({ values }),
    }
    const db = { transaction: (work: (t: typeof tx) => Promise<void>) => work(tx) }

    await enqueueLegacyPostings(db as never, run, [
      posting,
      { ...posting, title: 'B' },
      { ...posting, title: 'C' },
    ])

    const dialect = new PgDialect()
    const stamps = values.mock.calls[0]![0].map((row) => dialect.sqlToQuery(row.createdAt))
    expect(stamps.map(({ sql, params }) => ({ sql, params }))).toEqual(
      [0, 1, 2].map((position) => ({
        sql: "now() + $1 * interval '1 microsecond'",
        params: [position],
      })),
    )
  })
})

describe('bridgeResultCounts (CR-M-2)', () => {
  it('a normal collection: duplicates = fetched - created - invalid (parity)', () => {
    expect(bridgeResultCounts(9, 6, 0)).toEqual({
      fetched: 9,
      created: 6,
      invalid: 0,
      duplicates: 3,
    })
    expect(bridgeResultCounts(9, 8, 0)).toEqual({
      fetched: 9,
      created: 8,
      invalid: 0,
      duplicates: 1,
    })
    expect(bridgeResultCounts(5, 3, 1)).toMatchObject({ duplicates: 1 })
  })

  it('a post-crash drain where created exceeds fetched clamps duplicates to 0 (never negative)', () => {
    expect(bridgeResultCounts(2, 3, 0).duplicates).toBe(0)
    expect(bridgeResultCounts(2, 5, 1).duplicates).toBe(0)
    expect(bridgeResultCounts(0, 2, 0).duplicates).toBe(0)
  })
})

/** A pg DatabaseError as `findPgError` recognises it: a 5-char SQLSTATE + a `severity`. */
function pgError(code: string): Error {
  return Object.assign(new Error(`pg ${code}`), { code, severity: 'ERROR' })
}

/** Drizzle wraps the driver error one level down on `.cause`. */
function drizzleWrapped(code: string): Error {
  return Object.assign(new Error('Failed query'), { cause: pgError(code) })
}

describe('isTerminalDeliveryError (CR-M-1)', () => {
  it('marks a data-level failure terminal (INVALID): SQLSTATE class 22 / 23', () => {
    expect(isTerminalDeliveryError(pgError('23505'))).toBe(true) // unique violation
    expect(isTerminalDeliveryError(pgError('23502'))).toBe(true) // not-null violation
    expect(isTerminalDeliveryError(pgError('22001'))).toBe(true) // string data right truncation
    expect(isTerminalDeliveryError(drizzleWrapped('23514'))).toBe(true) // check violation, wrapped
  })

  it('marks the unresolvable-posting dead end terminal', () => {
    const err = new PostingUnresolvableError('fp-x')
    expect(isTerminalDeliveryError(err)).toBe(true)
    expect(err.name).toBe('PostingUnresolvableError')
    expect(err.message).toContain('fp-x')
    expect(err.message).toContain('neither created nor found')
  })

  it('fencing wins even when the error also carries a pg constraint cause (re-throw, not INVALID)', () => {
    // The `isRunFenced` branch must short-circuit BEFORE the pg-class check: a lost-lease error whose
    // cause happens to be a 23xxx must still be re-thrown (PENDING), never terminally dropped.
    const fencedWithPgCause = Object.assign(new RunFencedError(), { cause: pgError('23505') })
    expect(isTerminalDeliveryError(fencedWithPgCause)).toBe(false)
  })

  it('does NOT mark a transient infrastructure fault terminal — it must be retried', () => {
    expect(isTerminalDeliveryError(pgError('40P01'))).toBe(false) // deadlock
    expect(isTerminalDeliveryError(pgError('55P03'))).toBe(false) // lock_timeout
    expect(isTerminalDeliveryError(pgError('08006'))).toBe(false) // connection failure
    expect(isTerminalDeliveryError(drizzleWrapped('40P01'))).toBe(false)
  })

  it('does NOT mark a fencing / lost-lease error terminal', () => {
    expect(isTerminalDeliveryError(new RunFencedError())).toBe(false)
  })

  it('does NOT mark an unknown (non-pg) error terminal', () => {
    expect(isTerminalDeliveryError(new Error('boom'))).toBe(false)
    expect(isTerminalDeliveryError('a string')).toBe(false)
  })
})
