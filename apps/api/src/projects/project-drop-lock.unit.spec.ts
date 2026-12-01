/**
 * Review round 4 on PR #1559 (SR-R4-L-1): setting a project's drop locks the drop's user row and
 * re-checks it inside the write's transaction, so it serialises with a MANAGER drop role change.
 * Unit doubles for the mutation gate: `lockActiveDrop` and `writeProjectUpdate`.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { markProjectEditDirty, touchesProjectClient } from '../job-sourcing/dirty-producers'
import { projects } from '../database/schema'
import { lockActiveDrop, writeProjectUpdate } from './project-update-data.util'

vi.mock('../job-sourcing/dirty-producers')

const dialect = new PgDialect()
const sqlOf = (w: unknown) => dialect.sqlToQuery(w as SQL)

function lockingTx(rows: unknown[]) {
  const steps: string[] = []
  const chain = {
    from: (t: Table) => (steps.push(`from ${getTableName(t)}`), chain),
    where: (w: unknown) => {
      const q = sqlOf(w)
      steps.push(`where ${q.sql} ${JSON.stringify(q.params)}`)
      return chain
    },
    for: async (mode: string) => (steps.push(`for ${mode}`), rows),
  }
  const set = vi.fn((_v: unknown) => ({
    where: async (w: unknown) => void steps.push(`update where ${sqlOf(w).sql}`),
  }))
  const tx = {
    select: vi.fn((fields: Record<string, unknown>) => {
      steps.push(`select ${Object.keys(fields).join(',')}`)
      return chain
    }),
    update: vi.fn((t: Table) => (steps.push(`update ${getTableName(t)}`), { set })),
  }
  return { tx, steps, set }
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
    await lockActiveDrop(h.tx as never, null)
    expect(h.tx.select).not.toHaveBeenCalled()
  })

  it('an active DROP: its row is read FOR UPDATE and passes', async () => {
    const h = lockingTx([ACTIVE_DROP])
    await expect(lockActiveDrop(h.tx as never, 'd1')).resolves.toBeUndefined()
    expect(h.steps).toEqual(LOCK_STEPS)
  })

  it.each([
    ['gone', [], 404, 'DROP_NOT_FOUND'],
    ['no longer a DROP', [{ role: 'JUNIOR', archivedAt: null }], 400, 'USER_NOT_DROP'],
    ['archived', [{ role: 'DROP', archivedAt: new Date() }], 400, 'DROP_ARCHIVED'],
  ])('a drop %s under the lock: %i %s', async (_l, rows, status, code) => {
    await expect(lockActiveDrop(lockingTx(rows).tx as never, 'd1')).rejects.toMatchObject({
      status,
      response: { code },
    })
  })
})

describe('writeProjectUpdate', () => {
  const project = { id: 'p1', dropId: 'd0' } as typeof projects.$inferSelect
  const data = { name: 'X' }

  function harness(rows: unknown[] = [ACTIVE_DROP]) {
    const h = lockingTx(rows)
    const plainSet = vi.fn((_v: unknown) => ({ where: async () => undefined }))
    const db = {
      update: vi.fn(() => ({ set: plainSet })),
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<void>) => cb(h.tx)),
    }
    return { ...h, db, plainSet }
  }

  beforeEach(() => {
    vi.mocked(touchesProjectClient).mockReturnValue(false)
    vi.mocked(markProjectEditDirty).mockClear()
  })

  it.each([
    ['no drop change', undefined],
    ['clearing the drop', null],
    ['re-sending the current drop', 'd0'],
  ])('%s, no client column: a plain update, no lock', async (_l, dropId) => {
    const h = harness()
    await writeProjectUpdate(h.db as never, project, data, dropId)
    expect(h.plainSet).toHaveBeenCalledWith(data)
    expect(h.db.transaction).not.toHaveBeenCalled()
    expect(h.tx.select).not.toHaveBeenCalled()
  })

  it('a new drop: locked first, then written and marked dirty in the same transaction', async () => {
    const h = harness()
    await writeProjectUpdate(h.db as never, project, data, 'd1')
    expect(h.db.update).not.toHaveBeenCalled()
    expect(h.steps).toEqual([...LOCK_STEPS, 'update projects', 'update where "projects"."id" = $1'])
    expect(h.set).toHaveBeenCalledWith(data)
    expect(markProjectEditDirty).toHaveBeenCalledWith(h.tx, 'p1', project, data)
  })

  it('a new drop no longer valid under the lock: nothing written', async () => {
    const h = harness([{ role: 'JUNIOR', archivedAt: null }])
    await expect(writeProjectUpdate(h.db as never, project, data, 'd1')).rejects.toMatchObject({
      response: { code: 'USER_NOT_DROP' },
    })
    expect(h.tx.update).not.toHaveBeenCalled()
    expect(markProjectEditDirty).not.toHaveBeenCalled()
  })

  it('a client column without a new drop: transaction with the dirty row, no lock', async () => {
    vi.mocked(touchesProjectClient).mockReturnValue(true)
    const h = harness()
    await writeProjectUpdate(h.db as never, project, data, undefined)
    expect(touchesProjectClient).toHaveBeenCalledWith(data, project)
    expect(h.tx.select).not.toHaveBeenCalled()
    expect(h.set).toHaveBeenCalledWith(data)
    expect(markProjectEditDirty).toHaveBeenCalledWith(h.tx, 'p1', project, data)
  })
})
