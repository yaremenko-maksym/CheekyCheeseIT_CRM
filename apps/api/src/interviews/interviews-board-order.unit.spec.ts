/**
 * CR2-L-1 — the Kanban board's row order must be TOTAL.
 *
 * `position` is not unique: the sourcing queue gives a new SUBMITTED card `max(position) + 1`
 * read inside its own transaction, so two concurrent submits for one senior can tie. With
 * `[stage, position]` alone a tie leaves the order to whatever Postgres returns, and two reads
 * of the same board can disagree — cards appear to swap places on refresh.
 *
 * This is the mutation-gate twin of that fix: the gate runs the UNIT suite only and cannot
 * execute an `*.integration.spec.ts` at all (`.claude/rules/common/mutation-gate-integration-specs.md`),
 * so without this file the `orderBy` array on `findBySenior` is invisible to
 * `mutation-gate.mjs --changed`. The real-DB proof that Postgres then actually returns the tied
 * rows in `created_at` order is the `LIST 1b.` case in `interviews-rbac.integration.spec.ts`.
 *
 * It asserts the COMPILED SQL of each `orderBy` entry, not that "findMany was called": drop an
 * entry, reorder two, or swap `asc` for `desc`, and the expected array no longer matches.
 */
import { sql, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'

import { projectMembers } from '../database/schema'
import { archivedByChange, InterviewsService } from './interviews.service'

vi.mock(
  '../common/lock-session-actor',
  () => import('../common/__test-helpers__/lock-session-actor-stub'),
)

const ADMIN = {
  id: '0b0a0000-0000-4000-aa00-000000000001',
  email: 'board-order-admin@test.spec',
  displayName: 'Board Order Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 50,
  legalFullName: null,
  locale: 'uk',
} satisfies SessionUser

const SENIOR_ID = '0b0a0000-0000-4000-aa00-000000000002'

describe('InterviewsService.findBySenior — board ordering', () => {
  it('orders by stage, then position, then created_at, then id', async () => {
    let captured: SQL[] | undefined
    const db = {
      db: {
        query: {
          interviews: {
            findMany: (args: { orderBy: SQL[] }) => {
              captured = args.orderBy
              return Promise.resolve([])
            },
          },
        },
      },
    }

    const service = new InterviewsService(db as never, {} as never, {} as never)
    await service.findBySenior(SENIOR_ID, ADMIN)

    const dialect = new PgDialect()
    expect(captured?.map((entry) => dialect.sqlToQuery(entry).sql)).toEqual([
      '"interviews"."stage" asc',
      '"interviews"."position" asc',
      '"interviews"."created_at" asc',
      '"interviews"."id" asc',
    ])
  })
})

describe('InterviewsService.move — position renormalisation order (SO-L-2)', () => {
  it('orders old and new column queries by position, then created_at, then id', async () => {
    const cardId = '0b0a0000-0000-4000-aa00-000000000003'
    const card = {
      id: cardId,
      seniorId: SENIOR_ID,
      stage: 'APPLIED',
      position: 0,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdAt: new Date('2026-11-19T10:00:00Z'),
      updatedAt: new Date('2026-11-19T10:00:00Z'),
    }

    const capturedOrderBy: SQL[][] = []
    const fakeUpdate = {
      set: () => ({
        where: () => Promise.resolve(),
      }),
    }

    const tx = {
      execute: () => Promise.resolve({ rows: [{ id: cardId, stage: card.stage }] }),
      update: () => fakeUpdate,
      query: {
        interviews: {
          findMany: (args: { orderBy: SQL[] }) => {
            capturedOrderBy.push(args.orderBy)
            return Promise.resolve([])
          },
          findFirst: () => Promise.resolve(card),
        },
      },
    }

    const db = {
      db: {
        query: {
          interviews: {
            findFirst: () => Promise.resolve(card),
          },
        },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }

    const accessPolicy = {
      assertUpdateAccess: () => Promise.resolve(),
    }

    const service = new InterviewsService(db as never, {} as never, accessPolicy as never)
    await service.move(cardId, { stage: 'HR_SCREEN', position: 1 }, ADMIN)

    const dialect = new PgDialect()
    const expected = [
      '"interviews"."position" asc',
      '"interviews"."created_at" asc',
      '"interviews"."id" asc',
    ]

    expect(capturedOrderBy.length).toBe(2)
    expect(capturedOrderBy[0]?.map((entry) => dialect.sqlToQuery(entry).sql)).toEqual(expected)
    expect(capturedOrderBy[1]?.map((entry) => dialect.sqlToQuery(entry).sql)).toEqual(expected)
  })

  it('renumbers column cards placing moved card at targetIndex (CR4-M-1, SPEC-L-1, SPEC-L-2)', async () => {
    const cardId = '0b0a0000-0000-4000-aa00-000000000003'
    const incumbentAId = '0b0a0000-0000-4000-aa00-000000000004'
    const incumbentBId = '0b0a0000-0000-4000-aa00-000000000005'

    const card = {
      id: cardId,
      seniorId: SENIOR_ID,
      stage: 'HR_SCREEN',
      position: 3,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdAt: new Date('2026-11-19T10:00:03Z'),
      updatedAt: new Date('2026-11-19T10:00:03Z'),
    }

    const updates: Array<{ whereArg: unknown; setArg: unknown }> = []
    const executed: SQL[] = []
    const tx = {
      execute: (q: SQL) => {
        executed.push(q)
        return Promise.resolve({ rows: [{ id: cardId, stage: card.stage }] })
      },
      update: () => ({
        set: (setArg: unknown) => ({
          where: (whereArg: unknown) => {
            updates.push({ whereArg, setArg })
            return Promise.resolve()
          },
        }),
      }),
      query: {
        interviews: {
          findMany: () =>
            Promise.resolve([
              { id: incumbentAId, position: 0 },
              { id: incumbentBId, position: 1 },
            ]),
          findFirst: () => Promise.resolve(card),
        },
      },
    }

    const db = {
      db: {
        query: {
          interviews: {
            findFirst: () => Promise.resolve(card),
          },
        },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }

    const service = new InterviewsService(
      db as never,
      {} as never,
      {
        assertUpdateAccess: () => Promise.resolve(),
      } as never,
    )

    // Move cardId to position 1 in same stage HR_SCREEN
    await service.move(cardId, { stage: 'HR_SCREEN', position: 1 }, ADMIN)

    const dialect = new PgDialect()
    // Initial update sets { stage, updatedAt } on cardId only (R5-L-4: no position write)
    expect(updates[0]?.setArg).not.toHaveProperty('position')
    expect(updates[0]?.setArg).toEqual({ stage: 'HR_SCREEN', updatedAt: expect.any(Date) })
    // Backlog 370: no per-row position UPDATE any more, one batched statement instead.
    expect(updates).toHaveLength(1)
    const batch = executed.map((q) => dialect.sqlToQuery(q)).filter((q) => /^UPDATE/.test(q.sql))
    expect(batch).toHaveLength(1)
    expect(batch[0]!.sql).toMatch(
      /^UPDATE interviews AS i SET position = v\.position\s+FROM \(VALUES \(\$1::uuid, \$2::int\), \(\$3::uuid, \$4::int\), \(\$5::uuid, \$6::int\)\) AS v\(id, position\)\s+WHERE i\.id = v\.id$/,
    )
    // [incumbentAId, cardId, incumbentBId] renumbered to [0, 1, 2]
    expect(batch[0]!.params).toEqual([incumbentAId, 0, cardId, 1, incumbentBId, 2])
  })

  it('a cross-column move renumbers the old column and the new one in the same statement', async () => {
    const cardId = '0b0a0000-0000-4000-aa00-000000000003'
    const oldA = '0b0a0000-0000-4000-aa00-000000000006'
    const newA = '0b0a0000-0000-4000-aa00-000000000007'
    const card = {
      id: cardId,
      seniorId: SENIOR_ID,
      stage: 'HR_SCREEN',
      position: 0,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdAt: new Date('2026-11-19T10:00:03Z'),
      updatedAt: new Date('2026-11-19T10:00:03Z'),
    }
    const executed: SQL[] = []
    const columns = [[{ id: oldA, position: 2 }], [{ id: newA, position: 0 }]]
    const tx = {
      execute: (q: SQL) => {
        executed.push(q)
        return Promise.resolve({ rows: [{ id: cardId, stage: 'HR_SCREEN' }] })
      },
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      query: {
        interviews: {
          findMany: () => Promise.resolve(columns.shift() ?? []),
          findFirst: () => Promise.resolve(card),
        },
      },
    }
    const db = {
      db: {
        query: { interviews: { findFirst: () => Promise.resolve(card) } },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }
    const service = new InterviewsService(
      db as never,
      {} as never,
      { assertUpdateAccess: () => Promise.resolve() } as never,
    )

    await service.move(cardId, { stage: 'TECH_INTERVIEW', position: 5 }, ADMIN)

    const dialect = new PgDialect()
    const batch = executed.map((q) => dialect.sqlToQuery(q)).filter((q) => /^UPDATE/.test(q.sql))
    expect(batch).toHaveLength(1)
    // Old column: oldA -> 0. New column: newA -> 0, the moved card clamped to the end -> 1.
    expect(batch[0]!.params).toEqual([oldA, 0, newA, 0, cardId, 1])
  })
})

describe('archivedByChange — backlog 468', () => {
  const ACTOR = '0b0a0000-0000-4000-aa00-0000000000ac'

  it('records the actor on entering ARCHIVED', () => {
    expect(archivedByChange('SUBMITTED', 'ARCHIVED', ACTOR)).toEqual({ archivedBy: ACTOR })
  })

  it('clears the column and the re-submitted mark on leaving ARCHIVED', () => {
    expect(archivedByChange('ARCHIVED', 'SUBMITTED', ACTOR)).toEqual({
      archivedBy: null,
      resubmittedAt: null,
    })
  })

  it('leaves it alone on a reorder inside ARCHIVED and on any other move', () => {
    expect(archivedByChange('ARCHIVED', 'ARCHIVED', ACTOR)).toEqual({})
    expect(archivedByChange('HR_SCREEN', 'TECH_INTERVIEW', ACTOR)).toEqual({})
  })
})

describe('InterviewsService.move — archived_by (backlog 468)', () => {
  it('writes the acting user into archivedBy when the card is moved into ARCHIVED', async () => {
    const cardId = '0b0a0000-0000-4000-aa00-000000000003'
    const card = {
      id: cardId,
      seniorId: SENIOR_ID,
      stage: 'SUBMITTED',
      position: 0,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdAt: new Date('2026-11-19T10:00:03Z'),
      updatedAt: new Date('2026-11-19T10:00:03Z'),
    }
    const sets: unknown[] = []
    const tx = {
      execute: () => Promise.resolve({ rows: [{ id: cardId, stage: 'SUBMITTED' }] }),
      update: () => ({
        set: (setArg: unknown) => {
          sets.push(setArg)
          return { where: () => Promise.resolve() }
        },
      }),
      query: {
        interviews: {
          findMany: () => Promise.resolve([]),
          findFirst: () => Promise.resolve(card),
        },
      },
    }
    const db = {
      db: {
        query: { interviews: { findFirst: () => Promise.resolve(card) } },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }
    const service = new InterviewsService(
      db as never,
      {} as never,
      { assertUpdateAccess: () => Promise.resolve() } as never,
    )

    const unmarked = await service.move(cardId, { stage: 'ARCHIVED', position: 0 }, ADMIN)

    expect(sets[0]).toEqual({
      stage: 'ARCHIVED',
      updatedAt: expect.any(Date),
      archivedBy: ADMIN.id,
    })

    // The DTO says only that the card was submitted again, never when.
    expect(unmarked.resubmitted).toBe(false)
    Object.assign(card, { resubmittedAt: new Date('2026-12-19T10:00:00Z') })
    const marked = await service.move(cardId, { stage: 'ARCHIVED', position: 0 }, ADMIN)
    expect(marked.resubmitted).toBe(true)
    expect(marked).not.toHaveProperty('resubmittedAt')
  })
})

describe('InterviewsService.move — concurrent-move serialisation (R5-L-5)', () => {
  const cardId = '0b0a0000-0000-4000-aa00-000000000003'
  const otherCardId = '0b0a0000-0000-4000-aa00-000000000001'

  async function runMove(lockedRows: Array<{ id: string; stage: string }>, routeId = cardId) {
    // The pre-transaction read says SUBMITTED; the locked rows may say otherwise.
    const card = {
      id: cardId,
      seniorId: SENIOR_ID,
      stage: 'SUBMITTED',
      position: 0,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdAt: new Date('2026-11-19T10:00:00Z'),
      updatedAt: new Date('2026-11-19T10:00:00Z'),
    }

    const events: string[] = []
    const lockQueries: SQL[] = []
    const findManyWhere: SQL[] = []
    const dialect = new PgDialect()
    const tx = {
      execute: (q: SQL) => {
        // Backlog 370: the batched position renumbering also goes through `execute`.
        if (/^UPDATE/.test(dialect.sqlToQuery(q).sql)) {
          events.push('update')
          return Promise.resolve({ rows: [] })
        }
        events.push('lock')
        lockQueries.push(q)
        return Promise.resolve({ rows: lockedRows })
      },
      update: () => ({
        set: () => ({
          where: () => {
            events.push('update')
            return Promise.resolve()
          },
        }),
      }),
      query: {
        interviews: {
          findMany: (args: { where: SQL }) => {
            findManyWhere.push(args.where)
            return Promise.resolve([])
          },
          findFirst: () => Promise.resolve(card),
        },
      },
    }

    const db = {
      db: {
        query: { interviews: { findFirst: () => Promise.resolve(card) } },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }

    const service = new InterviewsService(
      db as never,
      {} as never,
      { assertUpdateAccess: () => Promise.resolve() } as never,
    )
    const moved = service.move(routeId, { stage: 'HR_SCREEN', position: 0 }, ADMIN)
    return {
      moved,
      events,
      lockQueries: () => lockQueries.map((q) => dialect.sqlToQuery(q)),
      oldColumnParams: () => dialect.sqlToQuery(findManyWhere[0]!).params,
    }
  }

  it('locks every card of the senior FOR NO KEY UPDATE, in id order, before any write, and takes the old stage from the locked row', async () => {
    // A concurrent move already put the card in OFFER_RECEIVED; another card precedes it.
    const result = await runMove([
      { id: otherCardId, stage: 'ARCHIVED' },
      { id: cardId, stage: 'OFFER_RECEIVED' },
    ])
    await result.moved

    // SR-M-R3-1: the senior's users row first, then the board, both before any write.
    expect(result.events.slice(0, 2)).toEqual(['lock', 'lock'])
    expect(result.events.filter((e) => e === 'lock').length).toBe(2)
    const [userLock, lock] = result.lockQueries()
    expect(userLock?.sql).toMatch(/FROM users WHERE id = \$1::uuid FOR NO KEY UPDATE/)
    expect(userLock?.params).toEqual([SENIOR_ID])
    expect(lock?.sql).toMatch(
      /SELECT id, stage FROM interviews\s+WHERE senior_id = \$1::uuid\s+ORDER BY id\s+FOR NO KEY UPDATE/,
    )
    expect(lock?.params).toEqual([SENIOR_ID])
    // The old column renormalised is the moved card's locked stage, not the other card's
    // and not the stale pre-transaction one.
    expect(result.oldColumnParams()).toContain('OFFER_RECEIVED')
    expect(result.oldColumnParams()).not.toContain('ARCHIVED')
    expect(result.oldColumnParams()).not.toContain('SUBMITTED')
  })

  it('is a 404 with no write when the moved card is not among the locked rows (CR6-L-2)', async () => {
    const result = await runMove([{ id: otherCardId, stage: 'ARCHIVED' }])

    await expect(result.moved).rejects.toMatchObject({
      status: 404,
      response: { code: 'INTERVIEW_NOT_FOUND' },
    })
    expect(result.events).toEqual(['lock', 'lock'])
  })

  it('moves the card when the route id is uppercase (SO6-1)', async () => {
    const uppercaseRouteId = cardId.toUpperCase()
    const result = await runMove(
      [
        { id: otherCardId, stage: 'ARCHIVED' },
        { id: cardId, stage: 'SUBMITTED' },
      ],
      uppercaseRouteId,
    )

    await expect(result.moved).resolves.toBeDefined()
    expect(result.events).toContain('lock')
    expect(result.events).toContain('update')
  })
})

describe('InterviewsService.create — position under the board lock (CR6-L-3)', () => {
  async function runCreate(countRows: Array<{ value: number }>) {
    const createdId = '0b0a0000-0000-4000-aa00-000000000006'
    const events: string[] = []
    const lockQueries: SQL[] = []
    const countSelect: unknown[] = []
    const countWhere: SQL[] = []
    const inserted: Array<Record<string, unknown>> = []
    const tx = {
      execute: (q: SQL) => {
        events.push('lock')
        lockQueries.push(q)
        return Promise.resolve({ rows: [] })
      },
      select: (selection: unknown) => {
        countSelect.push(selection)
        return {
          from: () => ({
            where: (whereArg: SQL) => {
              events.push('count')
              countWhere.push(whereArg)
              return Promise.resolve(countRows)
            },
          }),
        }
      },
      insert: () => ({
        values: (values: Record<string, unknown>) => {
          events.push('insert')
          inserted.push(values)
          return { returning: () => Promise.resolve([{ id: createdId, ...values }]) }
        },
      }),
    }
    const row = {
      id: createdId,
      seniorId: SENIOR_ID,
      stage: 'HR_SCREEN',
      position: 0,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdAt: new Date('2026-11-19T10:00:00Z'),
      updatedAt: new Date('2026-11-19T10:00:00Z'),
    }
    const db = {
      db: {
        query: { interviews: { findFirst: () => Promise.resolve(row) } },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }

    const service = new InterviewsService(db as never, {} as never, {} as never)
    await service.create({ seniorId: SENIOR_ID, companyName: 'Acme Corp' } as never, ADMIN)
    const dialect = new PgDialect()
    return {
      events,
      userLock: dialect.sqlToQuery(lockQueries[0]!),
      lock: dialect.sqlToQuery(lockQueries[1]!),
      countSelect,
      countWhere: countWhere.map((w) => dialect.sqlToQuery(w)),
      inserted,
    }
  }

  it('locks the senior board inside the transaction, then computes coalesce(max(position), -1) + 1 for the HR_SCREEN column (CR6-L-3, SO6-2)', async () => {
    const result = await runCreate([{ value: 2 }])

    expect(result.events).toEqual(['lock', 'lock', 'count', 'insert'])
    expect(result.userLock.sql).toMatch(/FROM users WHERE id = \$1::uuid FOR NO KEY UPDATE/)
    expect(result.lock.sql).toMatch(
      /FROM interviews\s+WHERE senior_id = \$1::uuid\s+ORDER BY id\s+FOR NO KEY UPDATE/,
    )
    expect(result.lock.params).toEqual([SENIOR_ID])
    expect(Object.keys(result.countSelect[0] as object)).toEqual(['value'])
    const dialect = new PgDialect()
    const selectObj = result.countSelect[0] as { value: SQL }
    expect(dialect.sqlToQuery(selectObj.value).sql).toBe(
      'coalesce(max("interviews"."position"), -1) + 1',
    )
    expect(result.countWhere[0]?.params).toEqual([SENIOR_ID, 'HR_SCREEN'])
    expect(result.inserted[0]?.['position']).toBe(2)
    expect(result.inserted[0]?.['matchKeyChangedAt']).toEqual(sql`now()`)
  })

  it('an empty count result puts the card at position 0', async () => {
    const result = await runCreate([])

    expect(result.inserted[0]?.['position']).toBe(0)
  })
})

describe('InterviewsService.move: the project of a hire', () => {
  const PROJECT = { name: 'P', rate: 1500 } as never

  /** `linkedAfterWrite`: the card's project as the read after the stage write returns it. */
  function hire(linkedAfterWrite: string | null, created: { id: string } | undefined) {
    const card = {
      id: '0b0a0000-0000-4000-aa00-000000000003',
      seniorId: SENIOR_ID,
      stage: 'HR_SCREEN',
      position: 0,
      companyName: 'Acme Corp',
      senior: { displayName: 'Senior Name' },
      hr: null,
      createdProjectId: linkedAfterWrite,
      createdAt: new Date('2026-11-19T10:00:00Z'),
      updatedAt: new Date('2026-11-19T10:00:00Z'),
    }
    const written: Record<string, unknown>[] = []
    const deleted: unknown[] = []
    const tx = {
      execute: () => Promise.resolve({ rows: [{ id: card.id, stage: card.stage }] }),
      select: () => ({
        from: () => ({
          // The HR of the senior's teams: none.
          innerJoin: () => ({ where: () => Promise.resolve([]) }),
          where: () => Promise.resolve([{ archivedAt: null, createdProjectId: null }]),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values)
          return { where: () => Promise.resolve() }
        },
      }),
      delete: (table: unknown) => {
        deleted.push(table)
        return { where: () => Promise.resolve() }
      },
      query: {
        interviews: {
          findMany: () => Promise.resolve([]),
          findFirst: () => Promise.resolve(card),
        },
      },
    }
    const db = {
      db: {
        query: { interviews: { findFirst: () => Promise.resolve(card) } },
        transaction: async <T>(cb: (txArg: typeof tx) => Promise<T>): Promise<T> => cb(tx),
      },
    }
    const projects = {
      assertMayCreateFromInterview: () => Promise.resolve(),
      createFromInterview: vi.fn().mockResolvedValue(created),
    }
    const accessPolicy = { assertUpdateAccess: () => Promise.resolve() }
    const service = new InterviewsService(db as never, projects as never, accessPolicy as never)
    const result = service.move(card.id, { stage: 'HIRED', position: 0, project: PROJECT }, ADMIN)
    return { result, tx, card, projects, written, deleted }
  }

  it('is created once in the same transaction and linked to the card', async () => {
    const { result, tx, card, projects, written, deleted } = hire(null, { id: 'p-1' })
    await expect(result).resolves.toMatchObject({ createdProjectId: 'p-1' })
    expect(projects.createFromInterview.mock.calls).toEqual([[card, ADMIN, tx, PROJECT]])
    expect(written.at(-1)).toEqual({ createdProjectId: 'p-1' })
    expect(deleted).toEqual([projectMembers])
  })

  it('is never created over a project the card already has', async () => {
    const { result, projects, written, deleted } = hire('p-old', { id: 'p-1' })
    await expect(result).resolves.toMatchObject({ createdProjectId: 'p-old' })
    expect(projects.createFromInterview).not.toHaveBeenCalled()
    expect(written).toHaveLength(1)
    expect(deleted).toEqual([])
  })
})
