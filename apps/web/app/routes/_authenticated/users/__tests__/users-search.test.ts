import { describe, expect, it } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import {
  deriveUsersList,
  hasActiveFilters,
  isLegacyArchivedLink,
  parseUsersSearch,
  patchUsersSearch,
  sortParts,
  usersArchivedKey,
  usersFetchParam,
} from '../users-search'

describe('parseUsersSearch (spec §2.1, M9)', () => {
  it('omits every default so the URL stays short', () => {
    expect(parseUsersSearch({})).toEqual({})
    expect(parseUsersSearch({ status: 'active', sort: 'name' })).toEqual({})
  })

  it('keeps valid values', () => {
    expect(parseUsersSearch({ status: 'all', role: 'HR', sort: '-added', q: 'ann' })).toEqual({
      status: 'all',
      role: 'HR',
      sort: '-added',
      q: 'ann',
    })
    expect(parseUsersSearch({ status: 'archived' })).toEqual({ status: 'archived' })
    expect(parseUsersSearch({ sort: '-name' })).toEqual({ sort: '-name' })
    expect(parseUsersSearch({ sort: 'role' })).toEqual({ sort: 'role' })
  })

  it('drops each invalid value on its own, never throws', () => {
    expect(parseUsersSearch({ status: 'gone', role: 'CEO', sort: 'email', q: 'x' })).toEqual({
      q: 'x',
    })
    expect(parseUsersSearch({ role: 'HR', q: '' })).toEqual({ role: 'HR' })
    // Kept verbatim: the bound search box must not lose a space mid-typing.
    expect(parseUsersSearch({ q: 'ann ' })).toEqual({ q: 'ann ' })
    expect(parseUsersSearch({ q: 'x'.repeat(201) })).toEqual({})
    expect(parseUsersSearch({ q: 42 })).toEqual({ q: '42' })
  })

  it('maps the old ?archived=true link to status=archived', () => {
    expect(parseUsersSearch({ archived: true })).toEqual({ status: 'archived' })
    expect(parseUsersSearch({ archived: 'true' })).toEqual({ status: 'archived' })
    expect(parseUsersSearch({ archived: false })).toEqual({})
    expect(parseUsersSearch({ archived: 'false' })).toEqual({})
    // An explicit status wins over the legacy flag.
    expect(parseUsersSearch({ archived: true, status: 'all' })).toEqual({ status: 'all' })
  })

  it('isLegacyArchivedLink spots only the old parameter', () => {
    expect(isLegacyArchivedLink({ archived: true })).toBe(true)
    expect(isLegacyArchivedLink({ archived: 'false' })).toBe(true)
    expect(isLegacyArchivedLink({ status: 'archived' })).toBe(false)
  })
})

describe('query key and request mapping (one key for every layout)', () => {
  it.each([
    [{}, 'active', ''],
    [{ status: 'archived' as const }, 'true', 'true'],
    [{ status: 'all' as const }, 'all', 'all'],
  ])('%j → key %s, request %s', (search, key, param) => {
    expect(usersArchivedKey(search)).toBe(key)
    expect(usersFetchParam(search)).toBe(param)
  })
})

describe('patchUsersSearch', () => {
  it('merges, removes with undefined, and re-drops defaults', () => {
    expect(patchUsersSearch({ role: 'HR' }, { q: 'a' })).toEqual({ role: 'HR', q: 'a' })
    expect(patchUsersSearch({ role: 'HR', q: 'a' }, { role: undefined })).toEqual({ q: 'a' })
    expect(patchUsersSearch({ status: 'all' }, { status: 'active' })).toEqual({})
    expect(patchUsersSearch({ sort: '-added' }, { sort: 'name' })).toEqual({})
  })
})

describe('sortParts', () => {
  it.each([
    [undefined, 'displayName', 'asc'],
    ['-name', 'displayName', 'desc'],
    ['role', 'role', 'asc'],
    ['-role', 'role', 'desc'],
    ['added', 'createdAt', 'asc'],
    ['-added', 'createdAt', 'desc'],
  ] as const)('%s → %s %s', (sort, key, dir) => {
    expect(sortParts(sort)).toEqual({ key, dir })
  })
})

describe('hasActiveFilters (drives the filtered-empty copy)', () => {
  it('is true for a search or a role, not for status or sort', () => {
    expect(hasActiveFilters({})).toBe(false)
    expect(hasActiveFilters({ status: 'all', sort: '-added' })).toBe(false)
    expect(hasActiveFilters({ q: 'a' })).toBe(true)
    expect(hasActiveFilters({ q: '   ' })).toBe(false)
    expect(hasActiveFilters({ role: 'HR' })).toBe(true)
  })
})

describe('deriveUsersList', () => {
  const u = (
    id: string,
    displayName: string,
    role: UserProfileDto['role'],
    createdAt: string,
    extra: Partial<UserProfileDto> = {},
  ) =>
    ({
      id,
      displayName,
      email: `${id}@x.test`,
      role,
      createdAt,
      telegram: null,
      techStack: [],
      technicalRoles: [],
      ...extra,
    }) as unknown as UserProfileDto
  const users = [
    u('b', 'Bohdan', 'SENIOR', '2026-03-01T00:00:00.000Z', { telegram: '@bo' }),
    u('a', 'Anna', 'HR', '2026-01-01T00:00:00.000Z'),
    u('c', 'Cyril', 'ADMIN', '2026-02-01T00:00:00.000Z', { techStack: ['React'] }),
  ]
  const label = (r: string) => r
  const ids = (search: Parameters<typeof deriveUsersList>[1]) =>
    deriveUsersList(users, search, label).map((x) => x.id)

  it('sorts by name ascending by default and does not mutate the input', () => {
    expect(ids({})).toEqual(['a', 'b', 'c'])
    expect(users.map((x) => x.id)).toEqual(['b', 'a', 'c'])
  })

  it('sorts by every key both ways', () => {
    expect(ids({ sort: '-name' })).toEqual(['c', 'b', 'a'])
    expect(ids({ sort: 'role' })).toEqual(['c', 'a', 'b'])
    expect(ids({ sort: '-role' })).toEqual(['b', 'a', 'c'])
    expect(ids({ sort: 'added' })).toEqual(['a', 'c', 'b'])
    expect(ids({ sort: '-added' })).toEqual(['b', 'c', 'a'])
  })

  it('keeps equal keys in input order', () => {
    const same = [u('x', 'Same', 'HR', '2026-01-01'), u('y', 'Same', 'HR', '2026-01-01')]
    expect(deriveUsersList(same, {}, label).map((x) => x.id)).toEqual(['x', 'y'])
    expect(deriveUsersList(same, { sort: '-name' }, label).map((x) => x.id)).toEqual(['x', 'y'])
  })

  it('filters by role and by search over hidden fields', () => {
    expect(ids({ role: 'HR' })).toEqual(['a'])
    expect(ids({ q: '@bo' })).toEqual(['b'])
    expect(ids({ q: 'react' })).toEqual(['c'])
    expect(ids({ q: 'react', role: 'HR' })).toEqual([])
  })

  it('returns an empty list before the data arrives', () => {
    expect(deriveUsersList(undefined, {}, label)).toEqual([])
  })
})
