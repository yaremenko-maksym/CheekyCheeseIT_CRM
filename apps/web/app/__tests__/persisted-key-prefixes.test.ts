/**
 * Security audit Fix#1: persisted IndexedDB query-key prefixes must NOT include
 * keys whose payload carries PII, money or free-text notes (teams, projects, interviews).
 *
 * PERSISTED_KEY_PREFIXES is exported from __root.tsx — we import the real constant
 * so any change to the allow-list is caught immediately (no stale mirror drift).
 */
import { describe, it, expect } from 'vitest'
import { QueryClient, type Query } from '@tanstack/react-query'
import {
  PERSISTED_KEY_PREFIXES,
  shouldDehydrateMutation,
  shouldDehydrateQuery,
} from '../routes/__root'
import { PENDING_QUERY_KEY } from '../hooks/use-pending-items'
import { PARTNER_ACCOUNTS_QUERY_KEY } from '../routes/_authenticated/finance/api'
import { notificationsQueryKey } from '../hooks/use-notifications-api'
import { NOTIFICATION_PREFERENCES_QUERY_KEY } from '../hooks/use-notification-preferences'
import {
  interviewRecordingQueryKey,
  interviewRecordingsQueryKey,
} from '../lib/meeting-recorder-api'

// Keys removed because their payload carries PII, money or notes; they must NEVER return.
const FORBIDDEN_PII_PREFIXES = [
  'teams',
  'team',
  'user-team',
  'projects',
  'user-projects',
  'interviews',
] as const

describe('PERSISTED_KEY_PREFIXES — PII exclusion (security audit Fix#1)', () => {
  it('does NOT include keys that carry PII, money or notes', () => {
    for (const forbidden of FORBIDDEN_PII_PREFIXES) {
      expect(PERSISTED_KEY_PREFIXES.has(forbidden)).toBe(false)
    }
  })

  it('holds exactly the reference-data keys', () => {
    // Exact, so a new key needs a look at what its endpoint returns.
    expect([...PERSISTED_KEY_PREFIXES].sort()).toEqual([
      'contract-template',
      'contract-templates-all',
      'tos-current',
      'tos-versions-all',
    ])
  })

  it('auth and payment keys are absent (never persisted)', () => {
    // Belt-and-suspenders: confirm that sensitive key families are not in the set.
    const neverPersist = [
      'auth',
      'me',
      'session',
      'wallet',
      'finance',
      'transactions',
      'payout',
      'salary',
      'teams',
      'team',
      'user-team',
    ]
    for (const key of neverPersist) {
      expect(PERSISTED_KEY_PREFIXES.has(key)).toBe(false)
    }
  })

  it('shouldDehydrateQuery logic: only allow-list keys pass', () => {
    // Simulate the shouldDehydrateQuery predicate from __root.tsx.
    const shouldDehydrate = (queryKey: string) => PERSISTED_KEY_PREFIXES.has(queryKey)

    expect(shouldDehydrate('tos-current')).toBe(true)

    // PII keys — must be rejected.
    expect(shouldDehydrate('teams')).toBe(false)
    expect(shouldDehydrate('team')).toBe(false)
    expect(shouldDehydrate('user-team')).toBe(false)

    // Unknown keys — fail-closed (not in set = false).
    expect(shouldDehydrate('some-new-key')).toBe(false)
    expect(shouldDehydrate('user-profile')).toBe(false)
  })

  // SR-L-5 / CR-bm-2 (PR #646 fix-round 4), carried forward by
  // task-pending-screen onto the key that replaced PENDING_APPROVALS_QUERY_KEY.
  // Checks the REAL constant instead of a copy of its literal key, so a
  // future allow-list change is caught here, not just by a same-file mirror.
  it("SR-L-5 / CR-bm-2: PENDING_APPROVALS_QUERY_KEY's successor is NOT in the allow-list", () => {
    expect(PERSISTED_KEY_PREFIXES.has(String(PENDING_QUERY_KEY[0]))).toBe(false)
  })

  // AC3 (task-pending-screen, client half): the ACTUAL dehydrate predicate
  // __root.tsx uses, exercised against a real successful `pending` query
  // carrying a SHARE_APPROVAL item's `pendingPercent` — proves that field
  // never reaches whatever `shouldDehydrateQuery` decides gets written to
  // `crm-query-cache`, not just that the key's literal string is absent from
  // a Set.
  //
  // SR-L-4 (PR #667 fix-round 2): imports the REAL `shouldDehydrateQuery`
  // from `__root.tsx` instead of a same-file copy of the predicate — a copy
  // proves nothing about `__root.tsx` itself: change ITS keying (e.g.
  // `queryKey[1]`) or add an `||` branch there and a mirrored copy here
  // stays green while `pendingPercent` starts landing in `crm-query-cache`.
  it('AC3: shouldDehydrateQuery rejects a successful `pending` query outright — pendingPercent never reaches the dehydrated snapshot', () => {
    const pendingQuery = {
      state: { status: 'success' as const },
      queryKey: PENDING_QUERY_KEY,
      data: { mine: [{ kind: 'SHARE_APPROVAL', pendingPercent: 30 }], proposedByMe: [] },
    } as unknown as Query

    expect(shouldDehydrateQuery(pendingQuery)).toBe(false)
  })

  // mutation-gate (PR #667 fix-round 2): the AC3 case above only exercises
  // ONE outcome (false, via a disallowed key) — a mutant that forces
  // shouldDehydrateQuery to unconditionally return false, or that deletes
  // the status check entirely, changes nothing that single case can see.
  // These two pin the OTHER dimension: an allow-listed key still needs
  // status === 'success' (not merely truthy/present), and a genuinely
  // dehydratable query must come back true, not just "not this false case".
  it('shouldDehydrateQuery: an allow-listed key with status "success" is true', () => {
    const query = {
      state: { status: 'success' as const },
      queryKey: ['tos-current'],
    } as unknown as Query

    expect(shouldDehydrateQuery(query)).toBe(true)
  })

  it('shouldDehydrateQuery: an allow-listed key that is still pending (not "success") is false', () => {
    const query = {
      state: { status: 'pending' as const },
      queryKey: ['tos-current'],
    } as unknown as Query

    expect(shouldDehydrateQuery(query)).toBe(false)
  })

  /**
   * task-notification-types-producers (позиция 6). Уведомления с позиции 6
   * несут суммы, проценты и причины отказа — то есть ровно то, что §10 зовёт
   * раскрытием. Их список НИКОГДА не должен оседать в IndexedDB: браузер
   * переживает выход из системы, а запись о чужих деньгах — не должна.
   *
   * Проверяется НАСТОЯЩИЙ ключ из `notificationsQueryKey`, а не его литерал:
   * переименуют ключ — тест поедет вместе с ним, и добавление его в
   * allow-list всё равно останется красным.
   */
  it('notificationsQueryKey is NOT in the allow-list — money never reaches IndexedDB', () => {
    expect(PERSISTED_KEY_PREFIXES.has(String(notificationsQueryKey()[0]))).toBe(false)
    // Все формы ключа, а не одна: фильтры меняют ХВОСТ ключа, а решение
    // принимается по его первому элементу — значит, ни одна форма не проходит.
    expect(PERSISTED_KEY_PREFIXES.has(String(notificationsQueryKey({ unreadOnly: true })[0]))).toBe(
      false,
    )
    expect(PERSISTED_KEY_PREFIXES.has(String(notificationsQueryKey({ limit: 50 })[0]))).toBe(false)
  })

  // SR-L-1 (security-review, fix-round 2, PR #675). task-notification-
  // settings-ui: whether a type's email channel is on/off is per-session-
  // fresh data — the same class of thing `notificationsQueryKey` above is
  // pinned against, and the same reason: a stale IndexedDB snapshot from a
  // PREVIOUS session's toggles must never be what a NEW session's tab
  // renders before the real GET lands. Checks the ACTUAL exported constant,
  // not a copy of its literal string — a rename travels with it.
  it('NOTIFICATION_PREFERENCES_QUERY_KEY is NOT in the allow-list', () => {
    expect(PERSISTED_KEY_PREFIXES.has(String(NOTIFICATION_PREFERENCES_QUERY_KEY[0]))).toBe(false)
  })

  it('meeting-recorder transcript query keys are NOT in the persisted allow-list', () => {
    expect(PERSISTED_KEY_PREFIXES.has(String(interviewRecordingsQueryKey('interview-id')[0]))).toBe(
      false,
    )
    expect(PERSISTED_KEY_PREFIXES.has(String(interviewRecordingQueryKey('recording-id')[0]))).toBe(
      false,
    )
  })

  it('mutations are never dehydrated into IndexedDB', () => {
    expect(shouldDehydrateMutation()).toBe(false)
  })

  // Manager-role plan PR 9b SO-2: partner balances are money of named people — never persisted —
  // and the key lives under `finance-summary` so every money mutation's invalidation reaches it.
  it('partner accounts: refreshed by a finance-summary invalidation, never persisted', async () => {
    const qc = new QueryClient()
    qc.setQueryData(PARTNER_ACCOUNTS_QUERY_KEY, { accounts: [], owners: [], uncountedRows: [] })
    await qc.invalidateQueries({ queryKey: ['finance-summary'] })
    expect(qc.getQueryState(PARTNER_ACCOUNTS_QUERY_KEY)?.isInvalidated).toBe(true)

    const query = {
      state: { status: 'success' as const },
      queryKey: PARTNER_ACCOUNTS_QUERY_KEY,
    } as unknown as Query
    expect(shouldDehydrateQuery(query)).toBe(false)
  })
})
