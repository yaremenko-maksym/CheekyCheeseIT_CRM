import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { User } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { AuditLogService } from './audit-log.service'
import { readUserRow, recordUserEdit } from './user-edit-audit.util'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as const
const row = (over: Record<string, unknown> = {}) =>
  ({ id: 'u-1', role: 'JUNIOR', legalFullName: 'Old Name', adminNote: null, ...over }) as User

function harness() {
  const audit = new AuditLogService({} as never)
  const record = vi.fn().mockResolvedValue(undefined)
  const tx = {} as DrizzleTx
  return { tx, record, sink: { diff: audit.diff.bind(audit), record } }
}

describe('recordUserEdit', () => {
  it('writes the diff on the transaction, the session user as actor and the row as target', async () => {
    const h = harness()
    await recordUserEdit(h.tx, h.sink, 'role_change', ADMIN, row(), row({ role: 'HR' }))
    expect(h.record.mock.calls).toEqual([
      [
        {
          actorId: 'admin-1',
          targetId: 'u-1',
          action: 'role_change',
          changes: { role: { before: 'JUNIOR', after: 'HR' } },
        },
        h.tx,
      ],
    ])
  })

  it('writes nothing when nothing changed, under impersonation too', async () => {
    const h = harness()
    const actor = { ...ADMIN, impersonatorId: 'real-1' }
    await recordUserEdit(h.tx, h.sink, 'note_set', actor, row(), row())
    expect(h.record).not.toHaveBeenCalled()
  })

  it('under impersonation names the operator and marks every record', async () => {
    const h = harness()
    const actor = { ...ADMIN, impersonatorId: 'real-1' }
    const after = row({ legalFullName: 'New Name', role: 'HR' })
    await recordUserEdit(h.tx, h.sink, 'profile_edit', actor, row(), after)

    const marker = { __impersonation: { before: null, after: true } }
    // The legal name is a sensitive field: the record says it changed, not what it was.
    const name = { legalFullName: { before: '[redacted]', after: '[redacted]' } }
    const base = { actorId: 'real-1', targetId: 'u-1' }
    expect(h.record.mock.calls).toEqual([
      [{ ...base, action: 'legal_name_change', changes: { ...name, ...marker } }, h.tx],
      [
        {
          ...base,
          action: 'profile_edit',
          changes: { ...name, role: { before: 'JUNIOR', after: 'HR' }, ...marker },
        },
        h.tx,
      ],
    ])
  })

  it('a change of the legal name has its own record first, without a marker', async () => {
    const h = harness()
    const after = row({ legalFullName: 'New Name' })
    await recordUserEdit(h.tx, h.sink, 'profile_edit', ADMIN, row(), after)

    const changes = { legalFullName: { before: '[redacted]', after: '[redacted]' } }
    expect(h.record.mock.calls.map(([params]) => params)).toEqual([
      { actorId: 'admin-1', targetId: 'u-1', action: 'legal_name_change', changes },
      { actorId: 'admin-1', targetId: 'u-1', action: 'profile_edit', changes },
    ])
  })

  it('a failed record rejects, so the transaction of the write rolls back', async () => {
    const h = harness()
    h.record.mockRejectedValue(new Error('insert failed'))
    await expect(
      recordUserEdit(h.tx, h.sink, 'note_set', ADMIN, row(), row({ adminNote: 'x' })),
    ).rejects.toThrow('insert failed')
  })
})

describe('readUserRow', () => {
  const tx = (rows: unknown[]) =>
    ({ select: () => ({ from: () => ({ where: async () => rows }) }) }) as unknown as DrizzleTx

  it('returns the row read on the transaction', async () => {
    const found = row()
    await expect(readUserRow(tx([found]), 'u-1')).resolves.toBe(found)
  })

  it('404 USER_NOT_FOUND when there is no row', async () => {
    const err = await readUserRow(tx([]), 'u-1').catch((e: unknown) => e)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'USER_NOT_FOUND',
      statusCode: 404,
    })
  })
})
