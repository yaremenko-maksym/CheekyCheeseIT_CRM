import { describe, expect, it } from 'vitest'
import { ROLES } from '@/components/users/constants'
import { archiveTarget, canOpenUsersScreen, getUserRowActions } from '../row-actions'

const ME = 'me-1'

// The legacy `UserRow` gates (ut-10, ut-11), moved verbatim: the truth table is the contract.
describe('getUserRowActions — truth table', () => {
  type Case = {
    name: string
    id: string
    role: (typeof ROLES)[number]
    archived: boolean
    expected: ReturnType<typeof getUserRowActions>
  }
  const cases: Case[] = [
    {
      name: 'self ADMIN, active: edit, archive drawn disabled',
      id: ME,
      role: 'ADMIN',
      archived: false,
      expected: { isSelf: true, edit: true, archive: 'disabled', restore: false },
    },
    {
      name: 'another ADMIN, active: no action at all',
      id: 'x',
      role: 'ADMIN',
      archived: false,
      expected: { isSelf: false, edit: false, archive: 'hidden', restore: false },
    },
    ...(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] as const).map((role): Case => ({
      name: `${role}, active: edit and archive`,
      id: 'x',
      role,
      archived: false,
      expected: { isSelf: false, edit: true, archive: 'enabled', restore: false },
    })),
    ...ROLES.map((role): Case => ({
      name: `${role}, archived: restore only`,
      id: 'x',
      role,
      archived: true,
      expected: { isSelf: false, edit: false, archive: 'hidden', restore: true },
    })),
    {
      name: 'self, archived (unreachable in practice): restore only, still marked self',
      id: ME,
      role: 'ADMIN',
      archived: true,
      expected: { isSelf: true, edit: false, archive: 'hidden', restore: true },
    },
  ]

  it.each(cases)('$name', ({ id, role, archived, expected }) => {
    const user = { id, role, archivedAt: archived ? new Date('2026-01-01T00:00:00.000Z') : null }
    expect(getUserRowActions(user, ME)).toEqual(expected)
  })

  it('treats a missing current user as nobody being self', () => {
    const user = { id: ME, role: 'SENIOR' as const, archivedAt: null }
    expect(getUserRowActions(user, undefined).isSelf).toBe(false)
  })
})

describe('canOpenUsersScreen', () => {
  it.each(ROLES.map((r) => [r, r === 'ADMIN'] as const))('%s → %s', (role, expected) => {
    expect(canOpenUsersScreen(role)).toBe(expected)
  })
})

// The archive handler's own check, whatever control asked (the legacy `if (!isSelf) onArchive()`).
describe('archiveTarget', () => {
  const at = (id: string, role: 'ADMIN' | 'SENIOR', archived = false) => ({
    id,
    role,
    archivedAt: archived ? new Date('2026-01-01T00:00:00.000Z') : null,
  })

  it('is the user for a row that can be archived', () => {
    const user = at('u-1', 'SENIOR')
    expect(archiveTarget(user, ME)).toBe(user)
  })

  it.each([
    ['the viewer', at(ME, 'ADMIN')],
    ['another admin', at('u-2', 'ADMIN')],
    ['an archived user', at('u-3', 'SENIOR', true)],
  ])('is null for %s', (_, user) => {
    expect(archiveTarget(user, ME)).toBeNull()
  })
})
