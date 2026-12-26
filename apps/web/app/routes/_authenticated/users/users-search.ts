/**
 * Users list URL state (spec `docs/design/screens/users/users.md` §2.1, M9) and the client
 * derivation over the cached list (search, role, sort cost 0 requests, as before). Pure, so it is
 * unit-tested without the router or the query client.
 */
import { z } from 'zod'
import { roleSchema, type TechnicalRole, type UserProfileDto } from '@crm/shared'
import { matchesUserQuery, type SortDir, type SortKey } from '@/components/users/constants'

export type UsersStatus = 'active' | 'archived' | 'all'
export type UsersSortKey = 'name' | 'role' | 'added'
export type UsersSort = UsersSortKey | `-${UsersSortKey}`

export type UsersSearch = {
  /** `active` is the default and is omitted. */
  status?: Exclude<UsersStatus, 'active'>
  role?: UserProfileDto['role']
  /** `name` is the default and is omitted; a `-` prefix means descending. */
  sort?: UsersSort
  q?: string
}

const SORTS = ['name', '-name', 'role', '-role', 'added', '-added'] as const

// Each field drops an invalid value on its own (`.catch(undefined)`): one bad parameter never
// discards the others, and `validateSearch` never throws.
const usersSearchSchema = z.object({
  status: z.enum(['active', 'archived', 'all']).optional().catch(undefined),
  role: roleSchema.optional().catch(undefined),
  sort: z.enum(SORTS).optional().catch(undefined),
  // Not trimmed: the search box is bound to `q`, so a trailing space the user is typing must
  // survive the round trip. `matchesUserQuery` trims on its own.
  q: z.coerce.string().min(1).max(200).optional().catch(undefined),
  // Old links: `?archived=true` (the router parses it to a boolean, a hand-written link may not).
  archived: z.union([z.boolean(), z.string()]).optional().catch(undefined),
})

/** `validateSearch` for `/users`. Defaults are omitted so the URL stays short. */
export function parseUsersSearch(raw: Record<string, unknown>): UsersSearch {
  const parsed = usersSearchSchema.parse(raw)
  const out: UsersSearch = {}
  const legacyArchived = parsed.archived === true || parsed.archived === 'true'
  const status = parsed.status ?? (legacyArchived ? 'archived' : undefined)
  if (status !== undefined && status !== 'active') out.status = status
  if (parsed.role !== undefined) out.role = parsed.role
  if (parsed.sort !== undefined && parsed.sort !== 'name') out.sort = parsed.sort
  if (parsed.q !== undefined) out.q = parsed.q
  return out
}

/** True when the raw search still carries the old `archived` parameter (rewrite with replace). */
export function isLegacyArchivedLink(raw: Record<string, unknown>): boolean {
  return 'archived' in raw
}

export type UsersSearchPatch = {
  status?: UsersStatus | undefined
  role?: UserProfileDto['role'] | undefined
  sort?: UsersSort | undefined
  q?: string | undefined
}

/** Applies a change; `undefined` removes the parameter. Re-parsed, so defaults drop out. */
export function patchUsersSearch(current: UsersSearch, patch: UsersSearchPatch): UsersSearch {
  return parseUsersSearch({ ...current, ...patch })
}

/** The query-key segment, unchanged from the legacy screen: `['users-admin', { archived }]`. */
export function usersArchivedKey(search: UsersSearch): 'active' | 'true' | 'all' {
  if (search.status === 'archived') return 'true'
  if (search.status === 'all') return 'all'
  return 'active'
}

/** The `GET /users?archived=` value; '' sends no parameter (active users). */
export function usersFetchParam(search: UsersSearch): '' | 'true' | 'all' {
  const key = usersArchivedKey(search)
  return key === 'active' ? '' : key
}

const SORT_KEY: Record<UsersSortKey, SortKey> = {
  name: 'displayName',
  role: 'role',
  added: 'createdAt',
}

export function sortParts(sort: UsersSort | undefined): { key: SortKey; dir: SortDir } {
  const s = sort ?? 'name'
  const desc = s.startsWith('-')
  return { key: SORT_KEY[(desc ? s.slice(1) : s) as UsersSortKey], dir: desc ? 'desc' : 'asc' }
}

/** Narrowing filters (search, role): they decide the filtered-empty copy. */
export function hasActiveFilters(search: UsersSearch): boolean {
  return (search.q ?? '').trim() !== '' || search.role !== undefined
}

/** What the sort compares: the collator's locale and the role label the rows show. */
export interface UsersOrder {
  locale: string
  roleLabel: (role: UserProfileDto['role']) => string
}

/**
 * Search, role filter and sort over the loaded list (spec §2.4, R6-13 and R7-23). Names and role
 * labels are compared with `Intl.Collator(locale)`, so the order is the one the reader sees; equal
 * keys fall back to the name and then to the id, so the order never depends on the input. Never
 * mutates the input.
 */
export function deriveUsersList(
  users: readonly UserProfileDto[] | undefined,
  search: UsersSearch,
  label: (role: TechnicalRole) => string,
  order: UsersOrder,
): UserProfileDto[] {
  if (!users) return []
  const { key, dir } = sortParts(search.sort)
  const sign = dir === 'asc' ? 1 : -1
  const collator = new Intl.Collator(order.locale)
  const byKey = (a: UserProfileDto, b: UserProfileDto): number => {
    if (key === 'createdAt')
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    if (key === 'role') return collator.compare(order.roleLabel(a.role), order.roleLabel(b.role))
    return 0
  }
  return users
    .filter((u) => (search.q ? matchesUserQuery(u, search.q, label) : true))
    .filter((u) => (search.role ? u.role === search.role : true))
    .sort(
      (a, b) =>
        sign * byKey(a, b) ||
        // The name is the sort itself for «За ім’ям» (so it follows the direction) and the tie-break of the others.
        (key === 'displayName' ? sign : 1) * collator.compare(a.displayName, b.displayName) ||
        a.id.localeCompare(b.id),
    )
}

const DAY_MS = 86_400_000
const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365],
  ['month', 30],
  ['week', 7],
  ['day', 1],
]

/**
 * «Додано» in the Users list (frames `list-1440`, `touch-1024`): whole elapsed units, always with a
 * number («2 дні тому», «3 тижні тому», «1 місяць тому», «1 рік тому»), never «позавчора» or
 * «минулого місяця». Under a day it is `justNow`. The shared `formatRelativeTime` words small
 * numbers and has no weeks; other screens keep it.
 */
export function usersRelativeDate(
  value: Date | string,
  locale: string,
  justNow: string,
  now: number = Date.now(),
): string {
  // Signed: a timestamp ahead of now reads «через …», as the shared formatter words it.
  const elapsed = now - new Date(value).getTime()
  const days = Math.floor(Math.abs(elapsed) / DAY_MS)
  const unit = RELATIVE_UNITS.find(([, size]) => days >= size)
  if (!unit) return justNow
  const count = Math.floor(days / unit[1])
  return new Intl.RelativeTimeFormat(locale).format(-Math.sign(elapsed) * count, unit[0])
}

export type SearchMatchReason = { kind: 'telegram' | 'tech'; text: string }

/**
 * Spec §2.1 (M13): the reason line under the name when the query matched only a field the row
 * does not show (Telegram, tech stack). Null when nothing matched or a shown field (name, email)
 * already explains the match. Telegram wins when both hidden fields match.
 */
export function searchMatchReason(
  u: { displayName: string; email: string; telegram: string | null; techStack: unknown },
  query: string,
): SearchMatchReason | null {
  const q = query.trim().toLowerCase()
  const has = (text: string | null | undefined) => !!text && text.toLowerCase().includes(q)
  // An empty query is in every name, so it needs no reason either.
  if (has(u.displayName) || has(u.email)) return null
  if (has(u.telegram)) return { kind: 'telegram', text: u.telegram as string }
  const tech = Array.isArray(u.techStack) ? u.techStack.join(', ') : null
  if (has(tech)) return { kind: 'tech', text: tech as string }
  return null
}
