import { randomUUID } from 'node:crypto'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import {
  AccountMeterError,
  MAX_METERED_ATTEMPT_ID,
  MAX_RESERVATION_AMOUNT,
  type AccountMeterBinding,
} from './account-meter.binding'
import {
  createAccountMeter,
  settleDeadAttemptReservations,
  type MeterDb,
} from './account-meter.store'
import { jobAccountMeterReservations } from '../../database/schema'

/**
 * The guards that run BEFORE the database (r5 Task 3.5a). The database itself is a stub that
 * records every access: each case asserts it was never touched, so "refused before any query" is
 * a measured claim, not an assumption. Counter behaviour lives in the integration spec.
 */
function untouchableDb(): { db: MeterDb; touched: string[] } {
  const touched: string[] = []
  const db = new Proxy(
    {},
    {
      get(_target, prop) {
        touched.push(String(prop))
        throw new Error(`the database was touched (${String(prop)})`)
      },
    },
  ) as MeterDb
  return { db, touched }
}

const valid = (): AccountMeterBinding => ({
  accountKey: 'jsearch:rapidapi-main',
  windows: { REQUEST: 'MONTH' },
  attemptId: 'attempt-1',
  cycleId: randomUUID(),
  runId: null,
})

function constructionError(over: Partial<AccountMeterBinding>): AccountMeterError {
  const { db } = untouchableDb()
  try {
    createAccountMeter(db, { ...valid(), ...over })
  } catch (e) {
    if (e instanceof AccountMeterError) return e
    throw e
  }
  throw new Error('expected construction to throw')
}

async function callError(p: () => Promise<unknown>): Promise<AccountMeterError> {
  try {
    await p()
  } catch (e) {
    if (e instanceof AccountMeterError) return e
    throw e
  }
  throw new Error('expected the call to reject')
}

describe('createAccountMeter — binding validation', () => {
  it('accepts a valid binding without touching the database', () => {
    const { db, touched } = untouchableDb()
    expect(() => createAccountMeter(db, valid())).not.toThrow()
    expect(touched).toEqual([])
  })

  it.each([
    [
      'an account key with a credential-shaped unbroken run',
      { accountKey: 'jsearch:abcdefghijklmnopqrstuvwxyz0123' },
    ],
    ['an uppercase account key', { accountKey: 'JSearch:main' }],
    ['an empty attempt id', { attemptId: '' }],
    ['a whitespace-only attempt id', { attemptId: '   ' }],
    ['an attempt id containing the key separator #', { attemptId: 'attempt#REQUEST#1' }],
    ['a non-uuid cycle id', { cycleId: 'cycle-1' }],
    ['a non-uuid run id', { runId: 'run-1' }],
    ['no metered unit at all', { windows: {} }],
  ] as const)('refuses %s with INVALID_BINDING', (_label, over) => {
    expect(constructionError(over as Partial<AccountMeterBinding>).code).toBe('INVALID_BINDING')
  })

  it('the attempt-id bound is AT the room left for the request suffix: at accepted, past refused', () => {
    expect(MAX_METERED_ATTEMPT_ID).toBe(168)
    const { db } = untouchableDb()
    expect(() => createAccountMeter(db, { ...valid(), attemptId: 'a'.repeat(168) })).not.toThrow()
    expect(constructionError({ attemptId: 'a'.repeat(169) }).code).toBe('INVALID_BINDING')
  })

  it('names the offending field in the error message', () => {
    expect(constructionError({ cycleId: 'nope' }).message).toContain('cycleId')
  })
})

/**
 * THE MESSAGE TEXT, asserted rather than suppressed — nine string literals survived the mutation
 * gate because no case read any of them. The choice is per message, and here it came out the same
 * way for all nine: every one of these names the thing its reader has to act on, so replacing the
 * text with anything else loses information a person needs.
 *
 * The two that decide it are the refusals an operator meets while money is stuck: a reservation
 * that will not settle says WHICH transition was refused (both states), and a claim refused for
 * ownership says the binding does not own it rather than that the reservation is missing — those
 * two readings lead to different actions. The rest name the unit, the field or the rule that
 * failed, which is what turns a rejected binding into a fixable one. Nothing here is decorative,
 * so nothing here is suppressed.
 *
 * The expected substrings are written out, not taken from the source, so a message that silently
 * changes meaning fails rather than following along.
 */
/**
 * A unit double of the Drizzle query layer, for the one reason
 * `.claude/rules/common/mutation-gate-integration-specs.md` gives: **the mutation gate runs the
 * unit suite only and cannot execute an `*.integration.spec.ts`.** The refused-transition path is
 * reachable solely through `reconcile`, which needs a database, so it was proven only in the
 * integration spec — and the gate therefore saw nothing there and reported the whole
 * `ILLEGAL_TRANSITION` constructor as a live mutant at the previous head. Per that rule this
 * double is a requirement of the tool, not duplication: the integration spec keeps verifying the
 * real transition against real Postgres, and this makes the same line visible to the gate.
 *
 * It replays exactly the reads `reconcile` performs, in order — the reservation's meter id, the
 * locked meter row, the database clock, then the locked reservation row. `resetsAt` is far in the
 * future so no window roll is due and no UPDATE is attempted; an unexpected write throws rather
 * than passing silently.
 */
const FAKE_METER_ID = '99999999-8888-7777-6666-555544443333'
const FAKE_RESERVATION_ID = '12341234-1234-4234-8234-123412341234'

interface FakeOpts {
  /** The reservation status the locked row comes back with. */
  status?: string
  /** `LIFETIME` makes `rollWindow` return null whatever the clock says. */
  window?: 'DAY' | 'MONTH' | 'LIFETIME'
  /** The meter's reset instant. Default is far future, so no roll is due. */
  resetsAt?: Date
  /** The reservation's stored (worst-case) amount. Default 2. */
  amount?: number
  /** The cost already converted on the reservation row. Default 0. */
  usedAmount?: number
  /** The window start the meter row carries. */
  windowStartedAt?: Date
  /** Rows returned by the reservation -> meter peek. `[]` = no such reservation. */
  peek?: unknown[]
  /** Rows returned by the locked-meter select. `[]` = no meter row. */
  meterRows?: unknown[]
  /** Rows returned by the locked-reservation select. `[]` = no such row on that meter. */
  reservationRows?: unknown[]
  /** Rows returned by `SELECT now()`. `[]` = a clock read that came back empty. */
  clockRows?: unknown[]
  /** Make the clock read REJECT, to exercise failures raised inside the meter lock. */
  clockRejection?: unknown
  /**
   * Which entry point is under test, because the two read the rows in DIFFERENT orders:
   * `reconcile` peeks at the reservation's meter id first, while `reserve` locks the meter first.
   */
  mode?: 'reconcile' | 'reserve'
}

/**
 * A unit double of the Drizzle query layer. It records WRITES, which is what several of the
 * branches below are distinguished by: a decision whose only consequence is "no statement was
 * issued" cannot be caught by looking at the return value.
 *
 * It replays the reads `reconcile` performs, in order — the reservation's meter id, the locked
 * meter row, the database clock, then the locked reservation row.
 */
function fakeMeterDb(opts: FakeOpts = {}) {
  const window = opts.window ?? 'MONTH'
  const meter = {
    id: FAKE_METER_ID,
    window,
    windowStartedAt:
      window === 'LIFETIME' ? null : (opts.windowStartedAt ?? new Date('2026-01-01T00:00:00Z')),
    // Far in the future by default, so no window roll is due and `rollWindow` returns null.
    resetsAt: window === 'LIFETIME' ? null : (opts.resetsAt ?? new Date('2099-01-01T00:00:00Z')),
  }
  const reservation = {
    id: FAKE_RESERVATION_ID,
    meterId: FAKE_METER_ID,
    status: opts.status ?? 'RESERVED',
    amount: opts.amount ?? 2,
    usedAmount: opts.usedAmount ?? 0,
    reservedAt: new Date('2026-06-01T00:00:00Z'),
    sentAt: null,
    settledAt: null,
  }
  const reads: unknown[][] =
    opts.mode === 'reserve'
      ? // `reserve`: the meter lock comes first, then the replay walk's per-ordinal lookups.
        [opts.meterRows ?? [meter], opts.reservationRows ?? []]
      : // `reconcile`: the reservation -> meter peek, then the locked meter, then the locked row.
        [
          opts.peek ?? [{ meterId: FAKE_METER_ID }],
          opts.meterRows ?? [meter],
          opts.reservationRows ?? [reservation],
        ]
  const writes: string[] = []

  const lockModes: string[] = []
  const projections: unknown[] = []
  const payloads: unknown[] = []
  const readable = (rows: unknown[]) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & {
      for: (mode: string) => Promise<unknown[]>
    }
    p.for = (mode: string) => {
      lockModes.push(mode)
      return Promise.resolve(rows)
    }
    return p
  }
  const writable = (rows: unknown[]) => {
    const p = Promise.resolve(rows) as Promise<unknown[]> & {
      returning: () => Promise<unknown[]>
    }
    p.returning = () => Promise.resolve(rows)
    return p
  }
  const tx = {
    select: (projection?: unknown) => {
      projections.push(projection)
      const node = { from: () => node, where: () => readable(reads.shift() ?? []) }
      return node
    },
    execute: () =>
      opts.clockRejection !== undefined
        ? Promise.reject(opts.clockRejection)
        : Promise.resolve({
            rows: opts.clockRows ?? [{ now: new Date('2026-06-02T00:00:00Z') }],
          }),
    update: () => {
      writes.push('update')
      return {
        set: (payload: unknown) => {
          payloads.push(payload)
          return { where: () => writable([meter]) }
        },
      }
    },
  }
  const db = {
    transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as MeterDb
  return { db, writes, lockModes, projections, payloads }
}

const claimOf = (unit: 'REQUEST' | 'RECORD' = 'REQUEST') => ({
  id: FAKE_RESERVATION_ID,
  unit,
  amount: 2,
})

describe('error messages carry what their reader must act on', () => {
  /**
   * The refusal an operator meets while money is stuck on a reservation that will not settle. Both
   * states have to be in the sentence: "which transition was refused" is the whole question, and
   * the answer decides whether they go looking at the worker or at the ledger.
   */
  it.each([
    ['UNCERTAIN', 'a USED reservation cannot become UNCERTAIN'] as const,
    ['RELEASED', 'a USED reservation cannot become RELEASED'] as const,
  ])('a refused USED -> %s names both states', async (to, expected) => {
    const { db, writes } = fakeMeterDb({ status: 'USED' })
    const meter = createAccountMeter(db, valid())
    const error = await callError(() => meter.reconcile(claimOf(), to))
    expect(error.code).toBe('ILLEGAL_TRANSITION')
    expect(error.message).toBe(expected)
    // A refused transition settles nothing.
    expect(writes).toEqual([])
  })

  it('an unmetered unit is named in the refusal', async () => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    expect((await callError(() => meter.reserve('RECORD', 1))).message).toBe(
      'this binding does not meter RECORD',
    )
    expect(touched).toEqual([])
  })

  it('an invalid amount says what a valid one is', async () => {
    const { db } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    expect((await callError(() => meter.reserve('REQUEST', 0))).message).toBe(
      'a reservation amount is a positive integer',
    )
  })

  it('a foreign reservation says the binding does not OWN it, not that it is missing', async () => {
    const { db } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    const error = await callError(() =>
      meter.reconcile({ id: 'not-a-uuid', unit: 'REQUEST', amount: 1 }, 'USED'),
    )
    expect(error.code).toBe('FOREIGN_RESERVATION')
    expect(error.message).toBe('this binding does not own that reservation')
  })

  it('an invalid binding is prefixed and carries the failing rule', () => {
    expect(constructionError({ cycleId: 'nope' }).message).toContain('the meter binding is invalid')
  })

  /**
   * THE COMPOSED binding message, asserted whole. The ten messages asserted elsewhere in this file
   * are string CONSTANTS; this one is assembled — the zod issue path joined with `.`, the issues
   * joined with `; ` — and the two separators are invisible to every assertion above, which is
   * why both survived the mutation gate at the previous head. Neither shows up in a one-issue,
   * one-segment error: `['cycleId'].join('.')` and `.join('')` are the same string, and a single
   * issue never reaches the `; `. So the case needs TWO invalid fields, one of them nested.
   *
   * `windows.REQUEST` is the nested path (a bad window value under a valid unit key) and `cycleId`
   * is the second issue. The zod wordings inside are an EXTERNAL fact, measured once against the
   * pinned zod v4 — what this assertion is for is the composition around them, so the second
   * assertion states each separator's role on its own and will say which of the two broke.
   */
  it('composes several issues into one message: paths joined by ".", issues by "; "', () => {
    const message = constructionError({
      windows: { REQUEST: 'WEEK' } as never,
      cycleId: 'nope',
    }).message

    expect(message).toBe(
      'the meter binding is invalid: windows.REQUEST Invalid option: expected one of ' +
        '"DAY"|"MONTH"|"LIFETIME"; cycleId Invalid UUID',
    )

    // The composition alone, independent of zod's wording: the nested path keeps its dot, and the
    // two issues stay separated. A separator mutated to the empty string fails here too.
    expect(message).toMatch(/windows\.REQUEST .+; cycleId /)
  })

  it.each([
    [{ windows: {} }, 'at least one unit must be metered'],
    [{ attemptId: '   ' }, 'attempt id must not be blank'],
    [{ attemptId: 'a#b' }, 'attempt id must not contain #'],
  ] as const)('the binding rule that failed is quoted: %o', (over, rule) => {
    expect(constructionError(over as Partial<AccountMeterBinding>).message).toContain(rule)
  })
})

describe('reserve — refused before the database', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'an amount of %s is INVALID_AMOUNT',
    async (amount) => {
      const { db, touched } = untouchableDb()
      const meter = createAccountMeter(db, valid())
      expect((await callError(() => meter.reserve('REQUEST', amount))).code).toBe('INVALID_AMOUNT')
      expect(touched).toEqual([])
    },
  )

  it('a unit the binding does not meter is UNIT_NOT_BOUND', async () => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    expect((await callError(() => meter.reserve('RECORD', 1))).code).toBe('UNIT_NOT_BOUND')
    expect(touched).toEqual([])
  })

  it('the smallest valid amount (1) does reach the database', async () => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    await expect(meter.reserve('REQUEST', 1)).rejects.toThrow('the database was touched')
    expect(touched).toEqual(['transaction'])
  })
})

/**
 * SR-M-2 — the per-unit sanity ceiling. The ceilings are written out as literals here rather than
 * read from `MAX_RESERVATION_AMOUNT`: a case that takes its expectation from the table under test
 * passes whatever the table says, including after someone raises a bound by mistake. Each unit
 * gets a case AT its ceiling (accepted — it reaches the database) and one PAST it (refused before
 * any query), which is also what pins the bound as a bound rather than an approximation.
 */
describe('reserve — the per-unit sanity ceiling (SR-M-2)', () => {
  const ceilings = [
    ['REQUEST', 10_000],
    ['RECORD', 100_000],
    ['MODEL_CALL', 10_000],
    ['USD_MICROS', 1_000_000_000],
  ] as const

  it('the ceilings in the table are the documented ones', () => {
    expect(MAX_RESERVATION_AMOUNT).toEqual({
      REQUEST: 10_000,
      RECORD: 100_000,
      MODEL_CALL: 10_000,
      USD_MICROS: 1_000_000_000,
    })
  })

  it.each(ceilings)('a %s amount exactly AT the ceiling (%i) is accepted', async (unit, max) => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, { ...valid(), windows: { [unit]: 'MONTH' } })
    await expect(meter.reserve(unit, max)).rejects.toThrow('the database was touched')
    expect(touched).toEqual(['transaction'])
  })

  it.each(ceilings)('a %s amount one past the ceiling (%i) is refused', async (unit, max) => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, { ...valid(), windows: { [unit]: 'MONTH' } })
    const error = await callError(() => meter.reserve(unit, max + 1))
    expect(error.code).toBe('INVALID_AMOUNT')
    // Not a COST_STOP: a budget refusal is `null`, a cost estimate this size is a defect.
    expect(error.message).toContain('sanity ceiling')
    expect(touched).toEqual([])
  })

  /**
   * The case the finding measured: an UNLIMITED meter (`limit_amount IS NULL`) used to accept
   * `Number.MAX_SAFE_INTEGER`, writing nine billion dollars of held spend onto a USD_MICROS row.
   * The ceiling does not consult the limit, so it refuses this before any query.
   */
  it.each(ceilings)('MAX_SAFE_INTEGER is refused for %s, whatever the limit', async (unit) => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, { ...valid(), windows: { [unit]: 'MONTH' } })
    expect((await callError(() => meter.reserve(unit, Number.MAX_SAFE_INTEGER))).code).toBe(
      'INVALID_AMOUNT',
    )
    expect(touched).toEqual([])
  })
})

describe('reconcile / markSent — a claim this binding cannot own is refused before the database', () => {
  it.each([
    ['a unit the binding does not meter', { id: randomUUID(), unit: 'RECORD' as const, amount: 1 }],
    ['a reservation id that is not a uuid', { id: 'r-1', unit: 'REQUEST' as const, amount: 1 }],
  ])('%s is FOREIGN_RESERVATION', async (_label, claim) => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    expect((await callError(() => meter.reconcile(claim, 'USED'))).code).toBe('FOREIGN_RESERVATION')
    expect((await callError(() => meter.markSent(claim))).code).toBe('FOREIGN_RESERVATION')
    expect(touched).toEqual([])
  })

  it('a well-formed claim for a bound unit does reach the database', async () => {
    const { db, touched } = untouchableDb()
    const meter = createAccountMeter(db, valid())
    const claim = { id: randomUUID(), unit: 'REQUEST' as const, amount: 1 }
    await expect(meter.reconcile(claim, 'USED')).rejects.toThrow('the database was touched')
    await expect(meter.markSent(claim)).rejects.toThrow('the database was touched')
    expect(touched).toEqual(['transaction', 'transaction'])
  })
})

/**
 * The decisions inside `reconcile` that a mocked Drizzle call CAN distinguish. All of these were
 * reported `Survived` — not `NoCoverage` — meaning the unit suite already executed the line and
 * its assertions did not tell the mutant apart. The ones that matter here are the branches whose
 * only consequence is that **no statement is issued**: a return value alone cannot see them, so
 * each case reads the double's write log.
 */
describe('reconcile — the branches a unit double can see', () => {
  it('a reservation that does not exist at all is FOREIGN_RESERVATION, not a crash', async () => {
    // The reservation -> meter peek comes back empty.
    const { db, writes } = fakeMeterDb({ peek: [] })
    const error = await callError(() =>
      createAccountMeter(db, valid()).reconcile(claimOf(), 'USED'),
    )
    expect(error.code).toBe('FOREIGN_RESERVATION')
    expect(writes).toEqual([])
  })

  /**
   * `reserve` is the one entry point where a missing meter row surfaces as itself: `lockOwned`
   * converts METER_NOT_FOUND to FOREIGN_RESERVATION (correctly — a settler must not learn that
   * someone else's meter exists), so this message is unreadable from the settlement paths.
   * A missing row is a CONFIGURATION error and the message has to name which of the three key
   * parts to go and create.
   */
  it('reserve reports a missing meter row as METER_NOT_FOUND, naming the key', async () => {
    const { db, writes } = fakeMeterDb({ mode: 'reserve', meterRows: [] })
    const error = await callError(() => createAccountMeter(db, valid()).reserve('REQUEST', 1))
    expect(error.code).toBe('METER_NOT_FOUND')
    expect(error.message).toBe('no meter row exists for this account, unit and window')
    expect(writes).toEqual([])
  })

  it('a reservation whose meter row is gone is refused as foreign', async () => {
    // The locked-meter select comes back empty: METER_NOT_FOUND, which `lockOwned` converts.
    const { db, writes } = fakeMeterDb({ meterRows: [] })
    const error = await callError(() =>
      createAccountMeter(db, valid()).reconcile(claimOf(), 'USED'),
    )
    expect(error.code).toBe('FOREIGN_RESERVATION')
    expect(writes).toEqual([])
  })

  it('a reservation that is not on that meter under this attempt is refused as foreign', async () => {
    // Peek and meter resolve, but the ownership-filtered reservation select matches nothing.
    const { db, writes } = fakeMeterDb({ reservationRows: [] })
    const error = await callError(() =>
      createAccountMeter(db, valid()).reconcile(claimOf(), 'USED'),
    )
    expect(error.code).toBe('FOREIGN_RESERVATION')
    expect(writes).toEqual([])
  })

  /**
   * The no-op leg of the state machine, and the only assertion that can see it: settling a row
   * into the state it is already in must issue NO statement. Checking that the call merely
   * resolves is not enough — a mutant that stops returning early also resolves, having written.
   * This case also pins the no-roll path, because a window that is not due must not update the
   * meter row either: both mutants show up as a non-empty write log.
   */
  it('settling a row into the state it already holds writes nothing at all', async () => {
    const { db, writes } = fakeMeterDb({ status: 'USED' })
    await expect(
      createAccountMeter(db, valid()).reconcile(claimOf(), 'USED'),
    ).resolves.toBeUndefined()
    expect(writes).toEqual([])
  })

  /**
   * DELIBERATELY NOT HERE: a contrast case asserting that a real settlement issues two updates.
   * It existed for one gate run and was removed because of what it measured. The settlement
   * payloads are Drizzle `sql` fragments (`reserved - amount`, `used + amount`), so a double can
   * see THAT two statements were issued and nothing about what they say — and giving the apply
   * block unit coverage on that basis turned twenty of its payload mutants from `NoCoverage` into
   * `Survived`: a test whose green was identical to its absence for every line it newly covered.
   *
   * Those lines need a server to evaluate the arithmetic, which is the integration spec's job and
   * where they are asserted by counter VALUES — every transition, both windows, both hold
   * counters. Per `.claude/rules/common/mutation-gate-integration-specs.md`, `NoCoverage` on
   * integration-only behaviour is the correct and expected report. The no-op case above is kept
   * because its assertion is real: "no statement at all" is observable from here.
   */

  /**
   * Two SQL-shaped facts that a double CAN see, because it can record what it was asked for, and
   * that are worth stating as behaviour rather than suppressing:
   *
   * - **Both row locks are FOR UPDATE, not FOR SHARE.** A share lock would admit two settlers of
   *   one reservation, which is the whole defence the spend guard rests on.
   * - **The first read asks only for the meter id.** It runs BEFORE the ownership predicate has
   *   been applied, so a `SELECT *` there would pull another attempt's reservation row into this
   *   process; `{}` — select everything — is exactly the mutant.
   *
   * These replace two suppressions that the instrumenter would not honour anyway: measured twice,
   * a `Stryker disable next-line` inside a method chain is ignored both on its own line and as a
   * trailing comment, so a suppression there would have been a comment with no effect.
   */
  /**
   * THE WINDOW ROLL, at unit scope and by value. This exists because of what it replaced: the
   * decision `if (next === null) return meter` carried a `Stryker disable` for one round, and the
   * directive blanket-covered the arm six other tests already kill. Removing it left exactly one
   * live mutant — forcing the decision TRUE, so a due window never rolls — and the honest answer
   * to a live mutant is an assertion, not the directive back.
   *
   * What makes it assertable here, where the settlement payloads are not: `rollWindow` is pure and
   * returns plain Dates, so the roll's payload is three values a double can read — `used` back to
   * zero and the two new bounds. The expected instants are the calendar arithmetic from the
   * fixture's own anchor, written out: a MONTH meter whose reset fell due on 2026-03-31 rolls into
   * the window starting there and ending on 2026-04-30.
   *
   * The reconcile is a no-op, deliberately: it returns before the apply block, so this covers the
   * roll without touching the settlement payloads whose mutants a double cannot distinguish.
   */
  it('a due window rolls: used back to zero and the bounds advanced, by value', async () => {
    const { db, writes, payloads } = fakeMeterDb({
      status: 'USED',
      window: 'MONTH',
      windowStartedAt: new Date('2026-02-28T00:00:00Z'),
      resetsAt: new Date('2026-03-31T00:00:00Z'),
      clockRows: [{ now: new Date('2026-04-02T09:00:00Z') }],
    })
    await expect(
      createAccountMeter(db, { ...valid(), windows: { REQUEST: 'MONTH' } }).reconcile(
        claimOf(),
        'USED',
      ),
    ).resolves.toBeUndefined()

    // Exactly one statement: the roll. The no-op settles nothing.
    expect(writes).toEqual(['update'])
    expect(payloads).toHaveLength(1)
    expect(payloads[0]).toMatchObject({
      used: 0,
      windowStartedAt: new Date('2026-03-31T00:00:00Z'),
      resetsAt: new Date('2026-04-30T00:00:00Z'),
    })
  })

  it('a window that is not due is left alone — no statement at all', async () => {
    const { db, writes, payloads } = fakeMeterDb({ status: 'USED', window: 'MONTH' })
    await expect(
      createAccountMeter(db, { ...valid(), windows: { REQUEST: 'MONTH' } }).reconcile(
        claimOf(),
        'USED',
      ),
    ).resolves.toBeUndefined()
    expect(writes).toEqual([])
    expect(payloads).toEqual([])
  })

  it('the peek reads only the meter id, and both row locks are FOR UPDATE', async () => {
    const { db, lockModes, projections } = fakeMeterDb({ status: 'USED' })
    await expect(
      createAccountMeter(db, valid()).reconcile(claimOf(), 'USED'),
    ).resolves.toBeUndefined()

    // The meter row and then the reservation row, each locked for update.
    expect(lockModes).toEqual(['update', 'update'])
    // Three selects: the peek (projected), the meter, the reservation (both unprojected).
    expect(projections).toEqual([{ meterId: expect.anything() }, undefined, undefined])
    expect(Object.keys(projections[0] as object)).toEqual(['meterId'])
  })

  it('an error that merely LOOKS like METER_NOT_FOUND is not turned into a foreign refusal', async () => {
    // The meter lock fails with a plain Error that happens to carry the same `code`. Only an
    // AccountMeterError may be converted; anything else must propagate untouched, or a real fault
    // inside the transaction reaches the caller as "not your reservation" and the attempt is
    // written off instead of retried.
    const { db } = fakeMeterDb({
      clockRejection: Object.assign(new Error('connection reset'), { code: 'METER_NOT_FOUND' }),
    })
    await expect(createAccountMeter(db, valid()).reconcile(claimOf(), 'USED')).rejects.toThrow(
      'connection reset',
    )
  })

  it('a plain failure inside the meter lock propagates, it does not become FOREIGN_RESERVATION', async () => {
    const { db } = fakeMeterDb({ clockRejection: new Error('deadlock detected') })
    await expect(createAccountMeter(db, valid()).reconcile(claimOf(), 'USED')).rejects.toThrow(
      'deadlock detected',
    )
  })

  /**
   * The clock read is defensive: `rows[0]?.now`. Drop the optional chaining and an empty result
   * set throws a TypeError out of the middle of a transaction instead of being tolerated. A
   * LIFETIME meter is used so the window arithmetic never consults the clock, which isolates the
   * read itself — on a windowed meter an unreadable clock has its own consequences.
   */
  it('a clock read that returns no row does not crash the transaction', async () => {
    const { db, writes } = fakeMeterDb({ window: 'LIFETIME', status: 'USED', clockRows: [] })
    const meter = createAccountMeter(db, {
      ...valid(),
      windows: { REQUEST: 'LIFETIME' },
    })
    await expect(meter.reconcile(claimOf(), 'USED')).resolves.toBeUndefined()
    expect(writes).toEqual([])
  })
})

describe('AccountMeterError', () => {
  it('carries its code and name', () => {
    const e = new AccountMeterError('METER_NOT_FOUND', 'x')
    expect(e).toBeInstanceOf(Error)
    expect(e.code).toBe('METER_NOT_FOUND')
    expect(e.name).toBe('AccountMeterError')
    expect(e.message).toBe('x')
  })
})

/**
 * Task 3.5b: `reconcile`'s third argument, the cost actually incurred. Everything decidable BEFORE
 * the database, and the two refusals decided from the locked row, is asserted here because the
 * mutation gate runs the unit suite only; the counter VALUES are the integration spec's.
 */
describe('reconcile — the incurred cost', () => {
  const claim = () => ({ id: FAKE_RESERVATION_ID, unit: 'RECORD' as const, amount: 50 })
  const recordBinding = (): AccountMeterBinding => ({ ...valid(), windows: { RECORD: 'MONTH' } })

  it.each([
    [0, 'zero'],
    [-1, 'negative'],
    [1.5, 'a fraction'],
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.MAX_SAFE_INTEGER + 1, 'past the safe integers'],
  ])('refuses %s (%s) before the database is touched', async (bad) => {
    const { db, touched } = untouchableDb()
    const error = await callError(() =>
      createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', bad),
    )
    expect(error.code).toBe('INVALID_AMOUNT')
    expect(error.message).toBe('the incurred cost must be a whole number of units, at least 1')
    expect(touched).toEqual([])
  })

  it.each(['UNCERTAIN', 'RELEASED'] as const)(
    'refuses an incurred cost on %s before the database is touched',
    async (resolution) => {
      const { db, touched } = untouchableDb()
      const error = await callError(() =>
        createAccountMeter(db, recordBinding()).reconcile(claim(), resolution, 5),
      )
      expect(error.code).toBe('INVALID_AMOUNT')
      expect(error.message).toBe(`an incurred cost belongs to a USED settlement, not ${resolution}`)
      expect(touched).toEqual([])
    },
  )

  it('the smallest valid incurred cost (1) does reach the database', async () => {
    const { db, touched } = untouchableDb()
    await expect(
      createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 1),
    ).rejects.toThrow('the database was touched')
    expect(touched).toEqual(['transaction'])
  })

  it('refuses a cost past the stored reservation and writes nothing', async () => {
    const { db, writes } = fakeMeterDb({ amount: 50 })
    const error = await callError(() =>
      createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 51),
    )
    expect(error.code).toBe('AMOUNT_MISMATCH')
    expect(error.message).toBe('the incurred cost 51 exceeds the reserved 50')
    expect(writes).toEqual([])
  })

  it('accepts a cost AT the stored reservation', async () => {
    const { db, writes, payloads } = fakeMeterDb({ amount: 50 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 50)
    expect(writes).toEqual(['update', 'update'])
    expect(payloads.at(-1)).toMatchObject({ status: 'USED', usedAmount: 50 })
  })

  it('records the incurred cost, not the reservation, on the reservation row', async () => {
    const { db, payloads } = fakeMeterDb({ amount: 50 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 7)
    expect(payloads.at(-1)).toMatchObject({ status: 'USED', usedAmount: 7 })
  })

  it('without an incurred cost the whole stored reservation is recorded', async () => {
    const { db, payloads } = fakeMeterDb({ amount: 50 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED')
    expect(payloads.at(-1)).toMatchObject({ status: 'USED', usedAmount: 50 })
  })

  it('a repeat at the amount already recorded is a no-op: nothing is written', async () => {
    const { db, writes } = fakeMeterDb({ status: 'USED', amount: 50, usedAmount: 7 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 7)
    expect(writes).toEqual([])
  })

  it('a repeat that disagrees with the amount already recorded is refused, writing nothing', async () => {
    const { db, writes } = fakeMeterDb({ status: 'USED', amount: 50, usedAmount: 7 })
    const error = await callError(() =>
      createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 8),
    )
    expect(error.code).toBe('AMOUNT_MISMATCH')
    expect(error.message).toBe('the reservation already settled at 7, not 8')
    expect(writes).toEqual([])
  })

  it('a repeat that reports no cost is a no-op whatever was recorded', async () => {
    const { db, writes } = fakeMeterDb({ status: 'USED', amount: 50, usedAmount: 7 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED')
    expect(writes).toEqual([])
  })
})

/**
 * The arithmetic of a settlement is SQL, evaluated by Postgres, so its VALUES are the integration
 * spec's. What a unit double can still see is the statement and its parameters, rendered by
 * Drizzle's own dialect: which column is touched, with which operator, and with WHICH number.
 */
describe('reconcile - the statement that converts the cost', () => {
  const claim = () => ({ id: FAKE_RESERVATION_ID, unit: 'RECORD' as const, amount: 50 })
  const recordBinding = (): AccountMeterBinding => ({ ...valid(), windows: { RECORD: 'MONTH' } })
  const render = (fragment: unknown) =>
    new PgDialect().sqlToQuery(fragment as Parameters<PgDialect['sqlToQuery']>[0])

  it('adds the INCURRED cost to used and frees the whole STORED amount from reserved', async () => {
    const { db, payloads } = fakeMeterDb({ amount: 50 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 7)
    const meterUpdate = payloads[0] as Record<string, unknown>
    expect(render(meterUpdate['used'])).toMatchObject({
      sql: '"job_account_meters"."used" + $1',
      params: [7],
    })
    expect(render(meterUpdate['reserved'])).toMatchObject({
      sql: '"job_account_meters"."reserved" - $1',
      params: [50],
    })
  })

  it('without an incurred cost it adds the whole stored amount', async () => {
    const { db, payloads } = fakeMeterDb({ amount: 50 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED')
    expect(render((payloads[0] as Record<string, unknown>)['used'])).toMatchObject({
      sql: '"job_account_meters"."used" + $1',
      params: [50],
    })
  })

  it('an uncertain hold is freed from uncertain, and the incurred cost is added to used', async () => {
    const { db, payloads } = fakeMeterDb({ status: 'UNCERTAIN', amount: 50 })
    await createAccountMeter(db, recordBinding()).reconcile(claim(), 'USED', 12)
    const meterUpdate = payloads[0] as Record<string, unknown>
    expect(render(meterUpdate['uncertain'])).toMatchObject({
      sql: '"job_account_meters"."uncertain" - $1',
      params: [50],
    })
    expect(render(meterUpdate['used'])).toMatchObject({
      sql: '"job_account_meters"."used" + $1',
      params: [12],
    })
  })
})

describe('settleDeadAttemptReservations: the attempt id is checked before any query (308)', () => {
  it.each([
    ['blank', '   '],
    ['empty', ''],
    ['containing #', 'run-1#REQUEST'],
    ['too long', 'a'.repeat(MAX_METERED_ATTEMPT_ID + 1)],
  ])('refuses an attempt id that is %s', async (_label, id) => {
    const { db, touched } = untouchableDb()
    const err = await settleDeadAttemptReservations(db as never, id, new Map()).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(AccountMeterError)
    expect((err as AccountMeterError).code).toBe('INVALID_BINDING')
    // The message names what was refused (an operator reads it in the recovery log).
    expect((err as AccountMeterError).message).toMatch(/attempt id is invalid/)
    expect(touched).toEqual([])
  })

  // The SQL itself runs in account-meter.dead-attempt.integration.spec.ts; this double pins what
  // the store hands the driver, so the mutation gate (unit suite only) can see it.
  it('a valid attempt id passes the check: open rows of the attempt, its runs locked sorted and non-null', async () => {
    const render = (fragment: unknown) =>
      new PgDialect().sqlToQuery(fragment as Parameters<PgDialect['sqlToQuery']>[0])
    const calls: { method: string; arg: unknown }[] = []
    const chain = (rows: unknown[]): unknown => {
      const q: Record<string, unknown> = {}
      for (const m of ['from', 'where', 'orderBy', 'for']) {
        q[m] = (arg: unknown) => {
          calls.push({ method: m, arg })
          return q
        }
      }
      q['then'] = (resolve: (v: unknown[]) => unknown) => resolve(rows)
      return q
    }
    const tx = {
      selectDistinct: vi.fn(() => chain([{ runId: 'b-run' }, { runId: null }, { runId: 'a-run' }])),
      execute: vi.fn(async (_query: unknown) => ({ rows: [] })),
      select: vi.fn(() => chain([])),
    }
    await expect(settleDeadAttemptReservations(tx as never, 'run-1', new Map())).resolves.toEqual({
      released: 0,
      held: 0,
    })
    expect(tx.selectDistinct).toHaveBeenCalledWith({ runId: jobAccountMeterReservations.runId })
    // Both reads are scoped to the attempt's keys and to the open statuses only.
    const wheres = calls.filter((c) => c.method === 'where').map((c) => render(c.arg).params)
    expect(wheres).toEqual([
      ['run-1#', 'RESERVED', 'SENT', 'UNCERTAIN'],
      ['run-1#', 'RESERVED', 'SENT', 'UNCERTAIN'],
    ])
    // Runs are locked in id order (the lock order), a runless row adds no run.
    expect(tx.execute).toHaveBeenCalledTimes(1)
    const lock = render(tx.execute.mock.calls[0]![0])
    expect(lock.params).toEqual(['a-run', 'b-run'])
    expect(lock.sql).toContain('WHERE r.id IN ($1::uuid, $2::uuid)')
    expect(calls.filter((c) => c.method === 'for').map((c) => c.arg)).toEqual(['update'])
  })

  it('an attempt whose open rows carry no run locks no run', async () => {
    const chain = (rows: unknown[]): unknown => {
      const q: Record<string, unknown> = {}
      for (const m of ['from', 'where', 'orderBy', 'for']) q[m] = () => q
      q['then'] = (resolve: (v: unknown[]) => unknown) => resolve(rows)
      return q
    }
    const tx = {
      selectDistinct: vi.fn(() => chain([{ runId: null }])),
      execute: vi.fn(async () => ({ rows: [] })),
      select: vi.fn(() => chain([])),
    }
    await settleDeadAttemptReservations(tx as never, 'run-1', new Map())
    expect(tx.execute).not.toHaveBeenCalled()
  })
})
