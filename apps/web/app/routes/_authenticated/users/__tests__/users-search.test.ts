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
  usersRelativeDate,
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
    expect(parseUsersSearch({ archived: true, status: 'active' })).toEqual({})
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
  const UK_ROLES: Record<UserProfileDto['role'], string> = {
    ADMIN: 'Адміністратор',
    SENIOR: 'Сеньйор',
    JUNIOR: 'Джуніор',
    HR: 'HR',
    DROP: 'Дроп',
    MANAGER: 'Менеджер',
  }
  const uk = { locale: 'uk', roleLabel: (role: UserProfileDto['role']) => UK_ROLES[role] }
  const en = { locale: 'en', roleLabel: (role: UserProfileDto['role']) => role }
  const ids = (search: Parameters<typeof deriveUsersList>[1]) =>
    deriveUsersList(users, search, label, en).map((x) => x.id)
  const idsOf = (
    list: UserProfileDto[],
    search: Parameters<typeof deriveUsersList>[1],
    order = uk,
  ) => deriveUsersList(list, search, label, order).map((x) => x.id)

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

  it('sorts names with the locale collator, not by code point', () => {
    // By code point «Ірина» (U+0406) sorts before «Анна» (U+0410) and «Єва» before both.
    const list = [
      u('1', 'Ірина', 'HR', '2026-01-01'),
      u('2', 'Яна', 'HR', '2026-01-01'),
      u('3', 'Анна', 'HR', '2026-01-01'),
      u('4', 'Єва', 'HR', '2026-01-01'),
      u('5', 'анна', 'HR', '2026-01-01'),
    ]
    expect(idsOf(list, {})).toEqual(['5', '3', '4', '1', '2'])
    expect(idsOf(list, { sort: '-name' })).toEqual(['2', '1', '4', '3', '5'])
  })

  it('sorts roles by the label the rows show (R6-13)', () => {
    const list = [
      u('s', 'S', 'SENIOR', '2026-01-01'),
      u('d', 'D', 'DROP', '2026-01-01'),
      u('h', 'H', 'HR', '2026-01-01'),
      u('j', 'J', 'JUNIOR', '2026-01-01'),
      u('a', 'A', 'ADMIN', '2026-01-01'),
    ]
    // uk: Адміністратор, Джуніор, Дроп, Сеньйор, then the Latin «HR». By the enum DROP would lead JUNIOR.
    expect(idsOf(list, { sort: 'role' })).toEqual(['a', 'j', 'd', 's', 'h'])
    expect(idsOf(list, { sort: '-role' })).toEqual(['h', 's', 'd', 'j', 'a'])
    // Another locale's labels give another order: the collator's locale and the labels both count.
    expect(idsOf(list, { sort: 'role' }, en)).toEqual(['a', 'd', 'h', 'j', 's'])
  })

  it('breaks a tie by the name ascending, then by the id, whatever the direction', () => {
    const list = [
      u('3', 'Яна', 'HR', '2026-05-01'),
      u('2', 'Анна', 'HR', '2026-05-01'),
      u('1', 'Анна', 'HR', '2026-05-01'),
      u('0', 'Борис', 'ADMIN', '2026-06-01'),
    ]
    expect(idsOf(list, { sort: 'role' })).toEqual(['0', '1', '2', '3'])
    expect(idsOf(list, { sort: '-role' })).toEqual(['1', '2', '3', '0'])
    expect(idsOf(list, { sort: 'added' })).toEqual(['1', '2', '3', '0'])
    expect(idsOf(list, { sort: '-added' })).toEqual(['0', '1', '2', '3'])
    // Equal names under the name sort: the id decides, in both directions.
    expect(idsOf(list, {})).toEqual(['1', '2', '0', '3'])
    expect(idsOf(list, { sort: '-name' })).toEqual(['3', '0', '1', '2'])
  })

  it('does not depend on the input order', () => {
    const same = [u('y', 'Same', 'HR', '2026-01-01'), u('x', 'Same', 'HR', '2026-01-01')]
    expect(idsOf(same, {})).toEqual(['x', 'y'])
    expect(idsOf([...same].reverse(), {})).toEqual(['x', 'y'])
  })

  it('filters by role and by search over hidden fields', () => {
    expect(ids({ role: 'HR' })).toEqual(['a'])
    expect(ids({ q: '@bo' })).toEqual(['b'])
    expect(ids({ q: 'react' })).toEqual(['c'])
    expect(ids({ q: 'react', role: 'HR' })).toEqual([])
  })

  it('returns an empty list before the data arrives', () => {
    expect(deriveUsersList(undefined, {}, label, en)).toEqual([])
  })
})

describe('usersRelativeDate (frames `list-1440`, `touch-1024`)', () => {
  // SOL-U3R2-L-1: a timestamp ahead of now keeps its direction, in the wording family of the
  // shared `formatRelativeTime` («через …»); the unit comes from the absolute distance.
  it.each([
    [2, 'через 2 дні'],
    [7, 'через 1 тиждень'],
    [21, 'через 3 тижні'],
    [30, 'через 1 місяць'],
    [365, 'через 1 рік'],
  ])('%i days ahead: %s', (days, expected) => {
    expect(usersRelativeDate(new Date(NOW + days * DAY + 1000), 'uk', 'щойно', NOW)).toBe(expected)
  })
  it('says «щойно» within a day either way', () => {
    expect(usersRelativeDate(new Date(NOW + DAY - 1000), 'uk', 'щойно', NOW)).toBe('щойно')
    expect(usersRelativeDate(new Date(NOW - DAY + 1000), 'uk', 'щойно', NOW)).toBe('щойно')
  })
  const NOW = Date.parse('2026-12-07T12:00:00.000Z')
  const DAY = 86_400_000
  const ago = (days: number, locale = 'uk') =>
    usersRelativeDate(new Date(NOW - days * DAY), locale, 'щойно', NOW)

  it.each([
    [0, 'щойно'],
    [0.99, 'щойно'],
    [1, '1 день тому'],
    [2, '2 дні тому'],
    [6, '6 днів тому'],
    [7, '1 тиждень тому'],
    [21, '3 тижні тому'],
    [29, '4 тижні тому'],
    [30, '1 місяць тому'],
    [60, '2 місяці тому'],
    [364, '12 місяців тому'],
    [365, '1 рік тому'],
    [800, '2 роки тому'],
  ])('%s days ago: %s', (days, text) => {
    expect(ago(days)).toBe(text)
  })

  it('always carries a number, never «позавчора» or «минулого місяця»', () => {
    for (const days of [1, 2, 7, 30, 365]) expect(ago(days)).toMatch(/^\d+ /)
  })

  it('follows the locale and takes an ISO string', () => {
    expect(ago(21, 'en')).toBe('3 weeks ago')
    expect(usersRelativeDate('2026-12-02T12:00:00.000Z', 'uk', 'щойно', NOW)).toBe('5 днів тому')
  })

  it('counts from the present when no clock is given', () => {
    expect(usersRelativeDate(new Date(Date.now() - 3 * DAY - 1000), 'uk', 'щойно')).toBe(
      '3 дні тому',
    )
  })
})
