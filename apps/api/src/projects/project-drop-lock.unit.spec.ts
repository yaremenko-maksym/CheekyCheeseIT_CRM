/**
 * Review round 4 on PR #1559 (SR-R4-L-1): setting a project's drop locks the drop's user row and
 * re-checks it inside the write's transaction, so it serialises with a MANAGER drop role change.
 * Unit doubles for the mutation gate: `lockActiveDrop` and `writeProjectUpdate`. Round 5: a
 * MANAGER's drop must still be exclusively his under the lock (SO-R4-7); a re-sent unchanged drop is
 * not written back (SO-R4-5); a write that sets only the drop (SO-R4-8). Round 17 of S5 (SR-H-2 of
 * #1719): every edit locks the project and repeats the scope check, with or without a drop change.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'
import { getHrScope } from '../common/hr-access.service'
import { lockSessionActor } from '../common/lock-session-actor'
import { isExclusivelyMine } from '../common/manager-scope'
import { markProjectEditDirty } from '../job-sourcing/dirty-producers'
import { projects } from '../database/schema'
import { bindLogoDocument } from './project-logo.util'
import { lockActiveDrop, lockProjectStaff, writeProjectUpdate } from './project-update-data.util'

vi.mock('../job-sourcing/dirty-producers')
vi.mock('../common/lock-session-actor')
vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  isExclusivelyMine: vi.fn(),
}))
vi.mock('../common/hr-access.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/hr-access.service')>()),
  getHrScope: vi.fn(),
}))
vi.mock('./project-logo.util', () => ({ bindLogoDocument: vi.fn() }))
const bindLogo = vi.mocked(bindLogoDocument)
const exclusive = vi.mocked(isExclusivelyMine)
const hrScope = vi.mocked(getHrScope)
const lockCaller = vi.mocked(lockSessionActor)
const who = (id: string, role: Role) => ({ id, role }) as SessionUser
const ADMIN = who('adm-1', 'ADMIN')
const MANAGER = who('mgr-1', 'MANAGER')
const HR = who('hr-1', 'HR')
beforeEach(() => {
  lockCaller.mockReset().mockResolvedValue([])
  exclusive.mockReset().mockResolvedValue(true)
  hrScope.mockReset().mockResolvedValue({ seniorIds: [], dropIds: [] })
})

const dialect = new PgDialect()
const sqlOf = (w: unknown) => dialect.sqlToQuery(w as SQL)

/** Each locked read takes the next entry of `rows`; the last one repeats. */
function lockingTx(...rows: unknown[][]) {
  const queue = [...rows]
  const steps: string[] = []
  const chain = {
    from: (t: Table) => (steps.push(`from ${getTableName(t)}`), chain),
    where: (w: unknown) => {
      const q = sqlOf(w)
      steps.push(`where ${q.sql} ${JSON.stringify(q.params)}`)
      return chain
    },
    for: async (mode: string) => (
      steps.push(`for ${mode}`),
      queue.length > 1 ? queue.shift() : queue[0]
    ),
  }
  const set = vi.fn((_v: unknown) => ({
    where: async (w: unknown) => void steps.push(`update where ${sqlOf(w).sql}`),
  }))
  const tx = {
    select: vi.fn((fields?: Record<string, unknown>) => {
      steps.push(`select ${fields ? Object.keys(fields).join(',') : '*'}`)
      return chain
    }),
    update: vi.fn((t: Table) => (steps.push(`update ${getTableName(t)}`), { set })),
  }
  const findUser = vi.fn(
    async (_q: { where: unknown; columns: unknown }): Promise<unknown> => undefined,
  )
  return { tx: { ...tx, query: { users: { findFirst: findUser } } }, steps, set, findUser }
}

const ACTIVE_DROP = { role: 'DROP', archivedAt: null }
const LOCK_STEPS = [
  'select role,archivedAt',
  'from users',
  'where "users"."id" = $1 ["d1"]',
  'for update',
]

describe('lockActiveDrop', () => {
  it('no drop: no read', async () => {
    const h = lockingTx([ACTIVE_DROP])
    await lockActiveDrop(h.tx as never, null, MANAGER)
    expect(h.tx.select).not.toHaveBeenCalled()
    expect(exclusive).not.toHaveBeenCalled()
  })

  it('an active DROP: its row is read FOR UPDATE and passes; no exclusivity read for ADMIN', async () => {
    const h = lockingTx([ACTIVE_DROP])
    await expect(lockActiveDrop(h.tx as never, 'd1', ADMIN)).resolves.toBeUndefined()
    expect(h.steps).toEqual(LOCK_STEPS)
    expect(exclusive).not.toHaveBeenCalled()
  })

  it('a MANAGER: the locked drop is re-checked as exclusively his on the transaction', async () => {
    const h = lockingTx([ACTIVE_DROP])
    await expect(lockActiveDrop(h.tx as never, 'd1', MANAGER)).resolves.toBeUndefined()
    expect(h.steps).toEqual(LOCK_STEPS)
    expect(exclusive).toHaveBeenCalledWith({ db: h.tx }, 'mgr-1', 'd1')
  })

  it('a MANAGER whose drop stopped being exclusively his: 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    exclusive.mockResolvedValue(false)
    await expect(
      lockActiveDrop(lockingTx([ACTIVE_DROP]).tx as never, 'd1', MANAGER),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' } })
  })

  it.each([
    ['gone', [], 404, 'DROP_NOT_FOUND'],
    ['no longer a DROP', [{ role: 'JUNIOR', archivedAt: null }], 400, 'USER_NOT_DROP'],
    ['archived', [{ role: 'DROP', archivedAt: new Date() }], 400, 'DROP_ARCHIVED'],
  ])('a drop %s under the lock: %i %s', async (_l, rows, status, code) => {
    await expect(lockActiveDrop(lockingTx(rows).tx as never, 'd1', MANAGER)).rejects.toMatchObject({
      status,
      response: { code },
    })
  })
})

// Review round 6 on PR #1559 (SO-R5-E2): a MANAGER's create locks the senior's user row before the
// drop's and re-runs the exclusivity check on the transaction. Owner decision 2026-12-27: every other
// role locks and re-checks the senior too, so nobody creates a project for an archived one.
describe('lockProjectStaff', () => {
  // Round 7 (SO-R6-E2): the senior row read under the lock is re-checked as create checks it.
  const SENIOR_LOCK = [
    'select role,archivedAt',
    'from users',
    'where "users"."id" = $1 ["s1"]',
    'for update',
  ]
  const SENIOR = { role: 'SENIOR', archivedAt: null }

  const SENIOR_READ = [...SENIOR_LOCK.slice(0, -1), 'for no key update']

  it.each([ADMIN, HR])(
    '$role: the senior row is locked and re-checked, then the drop; no exclusivity read',
    async (actor) => {
      const h = lockingTx([SENIOR], [ACTIVE_DROP])
      await lockProjectStaff(h.tx as never, 's1', 'd1', actor)
      expect(h.steps).toEqual([...SENIOR_READ, ...LOCK_STEPS])
      expect(exclusive).not.toHaveBeenCalled()
    },
  )

  it('an ADMIN may be the senior of a project', async () => {
    const h = lockingTx([{ role: 'ADMIN', archivedAt: null }])
    await expect(lockProjectStaff(h.tx as never, 's1', null, ADMIN)).resolves.toBeUndefined()
  })

  it('a MANAGER: the senior row is locked first, then re-checked on the tx, then the drop', async () => {
    const h = lockingTx([SENIOR], [ACTIVE_DROP])
    await lockProjectStaff(h.tx as never, 's1', 'd1', MANAGER)
    expect(h.steps).toEqual([...SENIOR_LOCK, ...LOCK_STEPS])
    expect(exclusive.mock.calls).toEqual([
      [{ db: h.tx }, 'mgr-1', 's1'],
      [{ db: h.tx }, 'mgr-1', 'd1'],
    ])
  })

  it('a MANAGER without a drop: only the senior is locked', async () => {
    const h = lockingTx([{ role: 'ADMIN', archivedAt: null }])
    await lockProjectStaff(h.tx as never, 's1', null, MANAGER)
    expect(h.steps).toEqual(SENIOR_LOCK)
  })

  describe.each([MANAGER, ADMIN, HR])('$role', (actor) => {
    it.each([
      ['gone', [], 404, 'SENIOR_NOT_FOUND'],
      [
        'no longer a SENIOR or ADMIN',
        [{ role: 'JUNIOR', archivedAt: null }],
        400,
        'USER_NOT_SENIOR_OR_ADMIN',
      ],
      [
        'archived',
        [{ role: 'SENIOR', archivedAt: new Date() }],
        400,
        'ARCHIVED_USER_CANNOT_JOIN_PROJECT',
      ],
    ])(
      'a senior %s under the lock: refused, the drop is never read',
      async (_l, rows, status, code) => {
        const h = lockingTx(rows, [ACTIVE_DROP])
        await expect(lockProjectStaff(h.tx as never, 's1', 'd1', actor)).rejects.toMatchObject({
          status,
          response: { code },
        })
        expect(h.steps).toEqual(actor.role === 'MANAGER' ? SENIOR_LOCK : SENIOR_READ)
      },
    )
  })

  it('a MANAGER whose senior stopped being exclusively his: 403, the drop is never read', async () => {
    exclusive.mockResolvedValue(false)
    const h = lockingTx([SENIOR], [ACTIVE_DROP])
    await expect(lockProjectStaff(h.tx as never, 's1', 'd1', MANAGER)).rejects.toMatchObject({
      status: 403,
      response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' },
    })
    expect(h.steps).toEqual(SENIOR_LOCK)
    expect(exclusive.mock.calls).toEqual([[{ db: h.tx }, 'mgr-1', 's1']])
  })
})

describe('writeProjectUpdate', () => {
  const project = { id: 'p1', dropId: 'd0' } as typeof projects.$inferSelect
  const data = { name: 'X' }
  const onDraft = vi.fn(async (_tx: unknown, _before: unknown) => undefined)
  const LOCK_PROJECT = [
    'select *',
    'from projects',
    'where "projects"."id" = $1 ["p1"]',
    'for no key update',
  ]
  const WRITE = ['update projects', 'update where "projects"."id" = $1']
  const ACTIVE_PROJECT = {
    ...{ status: 'ACTIVE', seniorId: 's0', dropId: 'd0' },
    ...{ managerId: 'mgr-1', archivedAt: null },
  }

  function harness(...rows: unknown[][]) {
    const h = lockingTx(...(rows.length ? rows : [[ACTIVE_DROP], [ACTIVE_PROJECT]]))
    const db = { transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(h.tx)) }
    return { ...h, db }
  }

  beforeEach(() => {
    vi.mocked(markProjectEditDirty).mockReset()
    onDraft.mockReset()
  })

  it.each([
    ['no drop change', undefined],
    ['re-sending the current drop', 'd0'],
  ])('%s: the project locked, the write, the dirty row; no user lock', async (_l, dropId) => {
    const h = harness([ACTIVE_PROJECT])
    const result = await writeProjectUpdate(h.db as never, project, data, dropId, ADMIN, onDraft)
    expect(result).toEqual({ before: ACTIVE_PROJECT, written: data })
    expect(h.steps).toEqual([...LOCK_PROJECT, ...WRITE])
    expect(h.set).toHaveBeenCalledWith(data)
    expect(markProjectEditDirty).toHaveBeenCalledWith(h.tx, 'p1', ACTIVE_PROJECT, data)
    expect(h.findUser).not.toHaveBeenCalled()
  })

  // Backlog 585: the logo file of an edit is bound to the project in the edit's transaction.
  it.each([
    ['a new logo', { logoDocumentId: 'doc-2' }, true],
    ['the logo it already has', { logoDocumentId: 'doc-1' }, false],
    ['the logo it already has, in upper case', { logoDocumentId: 'DOC-1' }, false],
    ['a cleared logo', { logoDocumentId: null }, false],
    ['an edit without a logo', { name: 'X' }, false],
  ])('%s: the file is bound = %s', async (_l, patch, binds) => {
    const h = harness([{ ...ACTIVE_PROJECT, logoDocumentId: 'doc-1' }])
    bindLogo.mockClear()
    await writeProjectUpdate(h.db as never, project, patch, undefined, ADMIN, onDraft)
    // Null and undefined bind nothing: `bindLogoDocument` returns before its write.
    const calls = bindLogo.mock.calls.filter(([, documentId]) => documentId)
    expect(calls).toEqual(binds ? [[h.tx, 'doc-2', 'p1', ADMIN]] : [])
    expect(h.set).toHaveBeenCalledWith(patch)
  })

  it('a logo file of another project: the edit is refused', async () => {
    const h = harness([{ ...ACTIVE_PROJECT, logoDocumentId: null }])
    bindLogo.mockRejectedValueOnce(new Error('taken'))
    const patch = { logoDocumentId: 'doc-2' }
    await expect(
      writeProjectUpdate(h.db as never, project, patch, undefined, ADMIN, onDraft),
    ).rejects.toThrow('taken')
  })

  it('the project is gone under the lock: 404, nothing written', async () => {
    const h = harness([])
    await expect(
      writeProjectUpdate(h.db as never, project, data, undefined, ADMIN, onDraft),
    ).rejects.toMatchObject({ status: 404, response: { code: 'PROJECT_NOT_FOUND' } })
    expect(h.steps).toEqual(LOCK_PROJECT)
  })

  // The default is that of the drop the project has after the write, never of the row read earlier.
  describe('a drop share in the patch', () => {
    it.each([
      ['the default of the locked drop: null', 'd9', {}, undefined, 35, 'd9', null],
      ['not the default: the number', 'd9', {}, undefined, 20, 'd9', 35],
      ['the default of the new drop: null', 'd0', { dropId: 'd1' }, 'd1', 35, 'd1', null],
    ])('%s', async (_l, locked, patch, resolved, own, reads, written) => {
      const people = resolved ? [[ACTIVE_DROP]] : []
      const h = harness(...people, [{ ...ACTIVE_PROJECT, dropId: locked }])
      h.findUser.mockResolvedValue({ dropSharePercent: own })
      const share = { ...patch, dropSharePercentOverride: 35 }
      const result = await writeProjectUpdate(
        h.db as never,
        project,
        share,
        resolved,
        ADMIN,
        onDraft,
      )
      expect(result.written).toEqual({ ...patch, dropSharePercentOverride: written })
      expect(h.set).toHaveBeenCalledWith(result.written)
      const [query] = h.findUser.mock.calls[0]!
      expect(query.columns).toEqual({ dropSharePercent: true })
      expect(sqlOf(query.where)).toMatchObject({ sql: '"users"."id" = $1', params: [reads] })
    })

    it.each([
      ['5, the general default: null', 5, null],
      ['35: the number', 35, 35],
    ])('no drop on the project, %s; no read', async (_l, percent, written) => {
      const h = harness([{ ...ACTIVE_PROJECT, dropId: null }])
      const share = { dropSharePercentOverride: percent }
      await writeProjectUpdate(h.db as never, project, share, undefined, ADMIN, onDraft)
      expect(h.set).toHaveBeenCalledWith({ dropSharePercentOverride: written })
      expect(h.findUser).not.toHaveBeenCalled()
    })

    it('null is a reset already: written as is, no read', async () => {
      const h = harness([ACTIVE_PROJECT])
      const share = { dropSharePercentOverride: null }
      await writeProjectUpdate(h.db as never, project, share, undefined, ADMIN, onDraft)
      expect(h.set).toHaveBeenCalledWith(share)
      expect(h.findUser).not.toHaveBeenCalled()
    })
  })

  // Round 5 (SO-R4-5): the patch carries the re-sent drop; it is left out of the write.
  it.each([
    ['the current drop', project, 'd0'],
    ['no drop on a project with none', { ...project, dropId: null }, null],
  ])('re-sending %s: dropId is not written back', async (_l, p, dropId) => {
    const h = harness([ACTIVE_PROJECT])
    await writeProjectUpdate(h.db as never, p, { ...data, dropId }, dropId, ADMIN, onDraft)
    expect(h.set).toHaveBeenCalledWith(data)
    expect(h.steps).toEqual([...LOCK_PROJECT, ...WRITE])
  })

  it('clearing the drop: the project row locked, then dropId null written; no user lock', async () => {
    const h = harness([ACTIVE_PROJECT])
    const cleared = { ...data, dropId: null }
    await writeProjectUpdate(h.db as never, project, cleared, null, ADMIN, onDraft)
    expect(h.steps).toEqual([...LOCK_PROJECT, ...WRITE])
    expect(h.set).toHaveBeenCalledWith(cleared)
    expect(onDraft).not.toHaveBeenCalled()
  })

  // QA-M-1 of #1693: whoever the LOCKED row of a DRAFT names is replaced, after the write.
  describe('a drop change and `onDraftDropChange`', () => {
    it.each([
      ['a new drop', 'd1', 'd0', [[ACTIVE_DROP]]],
      ['the first drop', 'd1', null, [[ACTIVE_DROP]]],
      ['a cleared drop', null, 'd0', []],
      ['a drop a concurrent write had changed', 'd1', 'd9', [[ACTIVE_DROP]]],
    ])('DRAFT, %s: called once with the locked row', async (_l, next, locked, before) => {
      const h = harness(...before, [{ status: 'DRAFT', dropId: locked }])
      onDraft.mockImplementation(async () => void h.steps.push('onDraft'))
      vi.mocked(markProjectEditDirty).mockImplementation(async () => {
        h.steps.push('dirty')
        return true
      })
      await writeProjectUpdate(h.db as never, project, { dropId: next }, next, ADMIN, onDraft)
      expect(onDraft.mock.calls).toEqual([[h.tx, { status: 'DRAFT', dropId: locked }]])
      expect(h.steps.slice(-5)).toEqual(['for no key update', ...WRITE, 'onDraft', 'dirty'])
    })

    it.each([
      ['the project is ACTIVE under the lock', [{ status: 'ACTIVE', dropId: 'd0' }]],
      ['the project is REJECTED', [{ status: 'REJECTED', dropId: 'd0' }]],
      ['a concurrent write had set the same drop', [{ status: 'DRAFT', dropId: 'd1' }]],
    ])('%s: not called', async (_l, locked) => {
      const h = harness([ACTIVE_DROP], locked)
      await writeProjectUpdate(h.db as never, project, { dropId: 'd1' }, 'd1', ADMIN, onDraft)
      expect(h.set).toHaveBeenCalledWith({ dropId: 'd1' })
      expect(onDraft).not.toHaveBeenCalled()
    })

    it('a deadlock is retried', async () => {
      const h = harness([ACTIVE_DROP], [ACTIVE_PROJECT])
      h.db.transaction.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '40P01' }))
      await writeProjectUpdate(h.db as never, project, { dropId: 'd1' }, 'd1', ADMIN, onDraft)
      expect(h.db.transaction).toHaveBeenCalledTimes(2)
      expect(h.set).toHaveBeenCalledTimes(1)
    })
  })

  // Round 5 (SO-R4-8): a patch that sets only the new drop, no client column.
  it('only a new drop in the patch: locked first, then written in the transaction', async () => {
    const h = harness([ACTIVE_DROP], [ACTIVE_PROJECT])
    await writeProjectUpdate(h.db as never, project, { dropId: 'd1' }, 'd1', MANAGER, onDraft)
    expect(h.steps).toEqual([...LOCK_STEPS, ...LOCK_PROJECT, ...WRITE])
    expect(exclusive).toHaveBeenCalledWith({ db: h.tx }, 'mgr-1', 'd1')
    expect(h.set).toHaveBeenCalledWith({ dropId: 'd1' })
    expect(markProjectEditDirty).toHaveBeenCalledWith(h.tx, 'p1', ACTIVE_PROJECT, { dropId: 'd1' })
  })

  // Round 15 of S5: what `update` checked of a MANAGER, again on the locked project row. Round 17: no
  // drop change is needed for it (here the patch has none; the HR cases below change the drop).
  it.each([
    ['another manager, ACTIVE', { managerId: 'mgr-2' }, 403, undefined],
    ['nobody, ACTIVE', { managerId: null }, 403, undefined],
    ['another manager, DRAFT', { managerId: 'mgr-2', status: 'DRAFT' }, 404, 'PROJECT_NOT_FOUND'],
    ['him, archived', { archivedAt: new Date() }, 400, 'PROJECT_ALREADY_ARCHIVED'],
    ['another manager, archived', { managerId: 'mgr-2', archivedAt: new Date() }, 403, undefined],
  ])('a MANAGER, the locked project belongs to %s: refused, nothing written', async (...c) => {
    const [, over, status, code] = c
    const h = harness([{ ...ACTIVE_PROJECT, ...over }])
    const err = await writeProjectUpdate(
      h.db as never,
      project,
      data,
      undefined,
      MANAGER,
      onDraft,
    ).catch((e: { status: number; response: { code?: string } }) => e)
    expect(err).toMatchObject({ status })
    expect((err as { response: { code?: string } }).response.code).toBe(code)
    expect(h.steps).toEqual(LOCK_PROJECT)
    expect(onDraft).not.toHaveBeenCalled()
    expect(markProjectEditDirty).not.toHaveBeenCalled()
  })

  it.each([
    ['ADMIN', ADMIN, 0],
    ['HR', HR, 1],
  ])(
    '%s is not refused for the manager or the archive of the locked project',
    async (_l, actor, scopeReads) => {
      hrScope.mockResolvedValue({ seniorIds: ['s0'], dropIds: [] })
      const h = harness([{ ...ACTIVE_PROJECT, managerId: 'mgr-2', archivedAt: new Date() }])
      await writeProjectUpdate(h.db as never, project, { dropId: null }, null, actor, onDraft)
      expect(h.steps).toEqual([...LOCK_PROJECT, ...WRITE])
      expect(hrScope).toHaveBeenCalledTimes(scopeReads)
    },
  )

  // Round 16 of S5 (SR-H-1): the HR's scope over the locked project, read on the transaction.
  it.each([
    ['through its senior', { seniorIds: ['s0'], dropIds: [] }, {}, undefined],
    ['through its drop', { seniorIds: [], dropIds: ['d0'] }, {}, undefined],
    ['no more, ACTIVE', { seniorIds: ['s9'], dropIds: ['d0'] }, { dropId: 'd9' }, 403],
    ['no more, DRAFT', { seniorIds: [], dropIds: [] }, { status: 'DRAFT' }, 404],
  ])('an HR with the locked project in scope %s', async (_l, scope, over, refusal) => {
    hrScope.mockResolvedValue(scope)
    const h = harness([{ ...ACTIVE_PROJECT, ...over }])
    const status = await writeProjectUpdate(
      h.db as never,
      project,
      { dropId: null },
      null,
      HR,
      onDraft,
    ).then(
      () => undefined,
      (e: { status: number }) => e.status,
    )
    expect(status).toBe(refusal)
    expect(hrScope).toHaveBeenCalledWith({ db: h.tx }, 'hr-1')
    expect(h.steps).toEqual(refusal === undefined ? [...LOCK_PROJECT, ...WRITE] : LOCK_PROJECT)
  })

  it('a MANAGER whose new drop stopped being his under the lock: 403, nothing written', async () => {
    exclusive.mockResolvedValue(false)
    const h = harness([ACTIVE_DROP], [ACTIVE_PROJECT])
    await expect(
      writeProjectUpdate(h.db as never, project, { dropId: 'd1' }, 'd1', MANAGER, onDraft),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' } })
    expect(h.tx.update).not.toHaveBeenCalled()
    expect(markProjectEditDirty).not.toHaveBeenCalled()
  })

  describe('the people an edit decides on', () => {
    const ROLES = ['ADMIN', 'HR', 'MANAGER']
    const NEW_MANAGER = { managerId: 'm2' }
    const STOP = new Error('refused')

    it.each([
      ['no one else', data, undefined, []],
      ['the same drop', data, 'd0', []],
      ['a cleared drop and manager', { managerId: null }, null, []],
      ['a new drop', data, 'd1', [['d1', 'update']]],
      ['a new manager', NEW_MANAGER, undefined, [['m2', 'share']]],
      ['both', NEW_MANAGER, 'd1', [['d1', 'update'], ['m2', 'share']]], // prettier-ignore
    ])('the caller and %s: one pass, before any other read', async (_l, patch, dropId, others) => {
      const h = harness()
      lockCaller.mockRejectedValue(STOP)
      const edit = writeProjectUpdate(h.db as never, project, patch, dropId, HR, onDraft)
      await expect(edit).rejects.toBe(STOP)
      expect(lockCaller.mock.calls).toEqual([[h.tx, HR, others, ROLES]])
      expect(h.steps).toEqual([])
    })

    const manager = { id: 'm2', role: 'MANAGER' as const, archivedAt: null }
    it.each([
      [
        'another role by now',
        [
          { ...manager, id: 'm1' },
          { ...manager, role: 'HR' as const },
        ],
      ],
      ['archived by now', [{ ...manager, archivedAt: new Date() }]],
      ['gone', [{ ...manager, id: 'm1' }]],
    ])('the new manager is %s: 400 on the locked row, nothing read', async (_l, locked) => {
      const h = harness()
      lockCaller.mockResolvedValue(locked)
      await expect(
        writeProjectUpdate(h.db as never, project, NEW_MANAGER, undefined, ADMIN, onDraft),
      ).rejects.toMatchObject({ status: 400, response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' } })
      expect(h.steps).toEqual([])
    })

    it('the new manager is a live MANAGER: written', async () => {
      const h = harness([ACTIVE_PROJECT])
      lockCaller.mockResolvedValue([{ ...manager, id: 'm1', role: 'HR' }, manager])
      await writeProjectUpdate(h.db as never, project, NEW_MANAGER, undefined, ADMIN, onDraft)
      expect(h.set).toHaveBeenCalledWith(NEW_MANAGER)
    })
  })

  it('a new drop: his row, the project, the write', async () => {
    const h = harness()
    await writeProjectUpdate(h.db as never, project, data, 'd1', ADMIN, onDraft)
    expect(h.steps).toEqual([...LOCK_STEPS, ...LOCK_PROJECT, ...WRITE])
    expect(h.set).toHaveBeenCalledWith(data)
    expect(markProjectEditDirty).toHaveBeenCalledWith(h.tx, 'p1', ACTIVE_PROJECT, data)
  })

  it('a new drop no longer valid under the lock: nothing written', async () => {
    const h = harness([{ role: 'JUNIOR', archivedAt: null }])
    await expect(
      writeProjectUpdate(h.db as never, project, data, 'd1', ADMIN, onDraft),
    ).rejects.toMatchObject({
      response: { code: 'USER_NOT_DROP' },
    })
    expect(h.tx.update).not.toHaveBeenCalled()
    expect(markProjectEditDirty).not.toHaveBeenCalled()
  })
})
