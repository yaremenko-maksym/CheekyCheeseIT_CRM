import { ForbiddenException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'

import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'
import { lockSessionActor } from './lock-session-actor'

type Row = { role: Role; archivedAt: Date | null }

const live = (role: Role): Row => ({ role, archivedAt: null })
const manager = { id: 'u-5', role: 'MANAGER' } as SessionUser
const impersonated = { ...manager, impersonatorId: 'u-3' } as SessionUser
const allowed: Role[] = ['ADMIN', 'MANAGER']

/** A transaction that answers `rows` by id and writes down each lock as `<id> <strength>`. */
function double(rows: Record<string, Row>) {
  const locks: string[] = []
  const tx = {
    select: () => ({
      from: () => ({
        where: (where: unknown) => ({
          for: async (strength: string) => {
            const id = String(compileWhere(where).params[0])
            locks.push(`${id} ${strength}`)
            return rows[id] ? [rows[id]] : []
          },
        }),
      }),
    }),
  }
  return { tx: tx as never, locks }
}

describe('lockSessionActor', () => {
  it('locks the caller, the ADMIN behind him and the others in one ascending pass', async () => {
    const rows = {
      'u-3': live('ADMIN'),
      'u-5': live('MANAGER'),
      'u-1': live('HR'),
      'u-9': live('SENIOR'),
    }
    const { tx, locks } = double(rows)
    const others = [
      ['u-9', 'update'],
      ['u-1', 'no key update'],
    ] as const
    expect(await lockSessionActor(tx, impersonated, others, allowed)).toEqual([
      { id: 'u-1', ...rows['u-1'] },
      { id: 'u-3', ...rows['u-3'] },
      { id: 'u-5', ...rows['u-5'] },
      { id: 'u-9', ...rows['u-9'] },
    ])
    expect(locks).toEqual(['u-1 no key update', 'u-3 share', 'u-5 share', 'u-9 update'])
  })

  it('takes the row of a caller who is one of the others once, in their strength', async () => {
    const { tx, locks } = double({ 'u-3': live('ADMIN'), 'u-5': live('MANAGER') })
    const others = [
      ['U-5', 'update'],
      ['U-3', 'no key update'],
    ] as const
    await lockSessionActor(tx, impersonated, others, allowed)
    expect(locks).toEqual(['u-3 no key update', 'u-5 update'])
  })

  it('keeps the share lock of a caller who is one of the others under a weaker one', async () => {
    const { tx, locks } = double({ 'u-5': live('MANAGER') })
    await lockSessionActor(tx, manager, [['u-5', 'key share']], allowed)
    expect(locks).toEqual(['u-5 share'])
  })

  const archived = { archivedAt: new Date('2026-06-01') }
  const noRights = 'FORBIDDEN_INSUFFICIENT_ROLE'
  it.each([
    ['an archived caller', manager, { 'u-5': { ...live('MANAGER'), ...archived } }],
    ['a caller with no row', manager, {}],
    [
      'an archived ADMIN behind the session',
      impersonated,
      { 'u-3': { ...live('ADMIN'), ...archived }, 'u-5': live('MANAGER') },
    ],
    [
      'an ADMIN behind the session who is none by now',
      impersonated,
      { 'u-3': live('MANAGER'), 'u-5': live('MANAGER') },
    ],
  ])('refuses %s', async (_l, actor, rows: Record<string, Row>) => {
    await expect(lockSessionActor(double(rows).tx, actor, [], allowed)).rejects.toMatchObject({
      status: 403,
      response: { code: noRights },
    })
  })

  it('refuses a role that may not do the write with the plain 403, the unchanged one too', async () => {
    const demoted = lockSessionActor(double({ 'u-5': live('HR') }).tx, manager, [], allowed)
    await expect(demoted).rejects.toBeInstanceOf(ForbiddenException)
    const same = lockSessionActor(double({ 'u-5': live('MANAGER') }).tx, manager, [], ['ADMIN'])
    await expect(same).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('refuses such a role with the code of the write, when it has one', async () => {
    const own = new Error('the code of the write')
    const refused = (role: Role) =>
      lockSessionActor(double({ 'u-5': live(role) }).tx, manager, [], allowed, () => own)
    await expect(refused('HR')).rejects.toBe(own)
    await expect(refused('ADMIN')).rejects.toMatchObject({ status: 409 })
  })

  it('answers 409 to a role that moved to another one that may', async () => {
    const moved = lockSessionActor(double({ 'u-5': live('ADMIN') }).tx, manager, [], allowed)
    await expect(moved).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
  })
})
