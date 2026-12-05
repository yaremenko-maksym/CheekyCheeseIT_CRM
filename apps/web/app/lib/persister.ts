/**
 * IndexedDB persister for TanStack Query.
 *
 * Uses idb-keyval as the async storage backend and
 * @tanstack/query-async-storage-persister to create a Persister compatible
 * with PersistQueryClientProvider.
 *
 * KEY CONTRACT: logout (use-logout.ts), impersonation start / stop and a 401
 * delete exactly `PERSIST_KEY`; logout and impersonation go through
 * `purgePersistedBeforeReload` below. A key deleted anywhere else must be this
 * constant, or stale user data survives logout on shared devices.
 */
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { get, set, del } from 'idb-keyval'

/** The one persisted key; every purge deletes exactly this (see KEY CONTRACT above). */
export const PERSIST_KEY = 'crm-query-cache'

/**
 * The finance row-write markers (`routes/_authenticated/finance/row-writes.ts`): tx ids and states
 * of one user's writes, so they go with the cache on every user switch (SEC-FIN2-L-1).
 */
export const ROW_WRITES_STORAGE_KEY = 'crm.finance.row-writes.v1'

/** How long a reload waits for the persisted copy to go before it reloads anyway. */
export const PURGE_BEFORE_RELOAD_MS = 1500

/**
 * Set by `purgePersistedBeforeReload` (SO-4); this page then never writes the persisted copy again.
 * One-way on purpose: if the reload it precedes is cancelled (the browser's "Leave site?" prompt
 * answered Stay), persistence stays off silently until the next full load. That fails safe, an
 * account switch never leaves a copy behind, and costs only the offline cache of that page.
 */
let persistingStopped = false

/** True once a user-switch purge ran: no user-scoped storage may be written again on this page. */
export const isPersistingStopped = (): boolean => persistingStopped

/**
 * Stops persisting, then deletes the persisted copy before a hard reload (impersonation start /
 * stop, logout). No write lands after the delete: `PersistQueryClientProvider` exposes no unsubscribe, so
 * the storage adapter below drops every later `setItem`, including a throttled persist or one from
 * a refetch under the old cookie (SO-4). Settles within `PURGE_BEFORE_RELOAD_MS` even when
 * IndexedDB never answers (backlog 433), so the reload is never stuck. A copy that survives a
 * failed delete is still refused after the reload: its owner is not the new `auth/me` user
 * (SR-M-1, `takeRestoredCacheOwner`), and the next boot deletes it instead of restoring it
 * (`PURGE_PENDING_KEY`, 1340-SR-L-r2-2).
 */
export function purgePersistedBeforeReload(): Promise<void> {
  persistingStopped = true
  try {
    localStorage.removeItem(ROW_WRITES_STORAGE_KEY)
  } catch {
    // storage disabled: nothing was stored either
  }
  // cleared only once the delete succeeds; a failed or unfinished delete is retried on the next boot
  markPurgePending(true)
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    deletePersisted().catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PURGE_BEFORE_RELOAD_MS)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** localStorage marker of a purge whose delete has not succeeded yet (1340-SR-L-r2-2). */
const PURGE_PENDING_KEY = 'crm-query-cache-purge-pending'

// localStorage throws when storage is disabled; the purge then stays best-effort, as before
function markPurgePending(pending: boolean): void {
  try {
    if (pending) localStorage.setItem(PURGE_PENDING_KEY, '1')
    else localStorage.removeItem(PURGE_PENDING_KEY)
  } catch {
    // no marker: the owner check (`takeRestoredCacheOwner`) still refuses a foreign copy
  }
}

function purgePending(): boolean {
  try {
    return localStorage.getItem(PURGE_PENDING_KEY) !== null
  } catch {
    // storage disabled: nothing could have been marked
  }
  return false
}

/** Deletes the persisted copy, then clears the pending marker; rejects if the delete fails. */
function deletePersisted(): Promise<void> {
  // `del` can throw synchronously (IndexedDB blocked) — keep it inside the chain (CR-H-1)
  return Promise.resolve()
    .then(() => del(PERSIST_KEY))
    .then(() => markPurgePending(false))
}

/**
 * idb-keyval adapter conforming to the AsyncStorage interface expected by
 * createAsyncStoragePersister. The adapter translates idb-keyval's (key)
 * signatures to the (key, value?) signatures used by the persister.
 */
const idbStorage = {
  getItem: (key: string) => get<string>(key),
  setItem: (key: string, value: string) =>
    persistingStopped ? Promise.resolve() : set(key, value),
  removeItem: (key: string) => del(key),
}

/**
 * SR-M-1 (PR #646 fix-round 1). `PERSISTED_KEY_PREFIXES` (__root.tsx) is a
 * per-QUERY allow-list — it decides WHICH queries reach IndexedDB, not what
 * WITHIN a query's data gets written. `rejectionReason` (up to 500 chars of
 * why someone declined a project's money terms) rides along on the
 * `'projects'` key, which the allow-list's own comment promises is
 * "non-PII reference data" — untrue for this field, and the PR that added it
 * also mounts `PendingProjectApprovalsPanel` on dashboards, so a DROP's
 * IndexedDB fills with this too, not just ADMIN's.
 *
 * Field-level, not query-level, on purpose: excluding the WHOLE `'projects'`
 * key from persistence would also drop genuinely non-sensitive data (name,
 * companyName, domain, status) that the allow-list's comment is right about
 * — the fix is narrower than the query-level tool available.
 *
 * SR-M-2 (same review, explicitly NOT fixed in this PR — pre-existing, out
 * of this diff): the same `'projects'` key already persists other
 * non-anonymous fields (`members[].email`, `rate`, share percentages,
 * `notesGeneral`). This list is the natural extension point for that
 * follow-up — add the field name here, nothing else changes.
 */
export const SENSITIVE_PERSISTED_FIELDS = new Set<string>(['rejectionReason'])

/**
 * Deep-walks a value about to be written to IndexedDB and drops any object
 * key in `SENSITIVE_PERSISTED_FIELDS`, at any depth (works whether a query's
 * `state.data` is a single project object — findOne-shaped — or an array of
 * them — findAll-shaped — without the strip needing to know which). Untyped
 * on purpose (`unknown`): the input is `PersistedClient`, an
 * `@tanstack/query-persist-client-core` type this package does not declare
 * as a direct dependency (only `@tanstack/query-async-storage-persister`
 * is) — `serialize`'s signature below is typed from that library's own
 * options instead of importing the type directly, so this helper stays
 * structural rather than depending on a transitive package's types.
 *
 * QA-H-3 (PR #646 fix-round 4): `onStrip`, when given, is called once per
 * key actually removed — this is how `markStrippedQueries` below knows,
 * PER QUERY, whether this walk actually redacted anything (as opposed to
 * walking a query that never had a sensitive field to begin with). Optional
 * and side-effect-only so every existing direct call
 * (`stripSensitiveFields(value)`, no second argument) keeps working
 * unchanged.
 */
export function stripSensitiveFields(value: unknown, onStrip?: () => void): unknown {
  if (Array.isArray(value)) return value.map((v) => stripSensitiveFields(v, onStrip))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => {
          if (SENSITIVE_PERSISTED_FIELDS.has(key)) {
            onStrip?.()
            return false
          }
          return true
        })
        .map(([key, v]) => [key, stripSensitiveFields(v, onStrip)]),
    )
  }
  return value
}

/**
 * QA-H-3 (PR #646 fix-round 4, HIGH — manual-qa repro on `/projects?status=
 * REJECTED`). `stripSensitiveFields` above keeps `rejectionReason` out of
 * IndexedDB — but a query WRITTEN with the field already gone is, from
 * TanStack Query's point of view, an ordinary successful snapshot with a
 * normal `dataUpdatedAt`. `staleTime` (60s, query-client.ts) has no way to
 * know this particular snapshot is short a field: within that window,
 * `useQuery` treats "restored from disk" identically to "freshly fetched"
 * and never re-asks the server — an ADMIN who reloads `/projects` within
 * 60s of their last visit silently loses the rejection reason until
 * `staleTime` elapses on its own, with no loading state, no error, nothing
 * to notice.
 *
 * Fix, in two halves:
 *   1. HERE (write time) — `markStrippedQueries` marks every query
 *      `stripQuery` actually redacted something from, via `meta.strippedAt`.
 *      `DehydratedQuery.meta` (`@tanstack/query-core`'s own dehydrate/
 *      hydrate contract) is a plain, arbitrary, JSON-serializable bag that
 *      survives a restore untouched — exactly the kind of place a "this
 *      snapshot is short a field" flag belongs, as opposed to inventing a
 *      side-channel this file would also have to restore by hand.
 *   2. `forceRefetchOfStrippedQueries` below (read time) — turns that mark
 *      into `state.dataUpdatedAt = 0` on the SAME query, right before
 *      `hydrate()` builds it. A query with `dataUpdatedAt = 0` is
 *      unconditionally stale (`query-core`'s `isStaleByTime`: compares
 *      `Date.now() - dataUpdatedAt` against `staleTime`, and `0` always
 *      loses against a finite `staleTime`) — which is exactly what
 *      `refetchOnMount`'s default (`true`, unset in query-client.ts) checks
 *      on the very next `useQuery` mount for that key: it fetches in the
 *      background, same as if the cache had been empty, and the real
 *      `rejectionReason` comes back from the server. A query nothing was
 *      stripped from (SENIOR/DROP never receive `rejectionReason` at all —
 *      SR-M-5, fix-round 2) gets no mark and behaves exactly as before this
 *      fix — no unnecessary refetch is introduced for the common case.
 *
 * Deliberately per-QUERY (via `state` AND `meta`, not `state.data` alone):
 * the original `stripSensitiveFields(client)` call this replaces walked the
 * ENTIRE client, including `query.state.error`/`fetchFailureReason` —
 * walking `query.state` here (not just `.data`) keeps that same coverage
 * while still being able to tell whether THIS query's data needed
 * stripping at all. `clientState.mutations` (a paused/offline mutation
 * carrying the same shape) goes through the original, tracking-free strip
 * — no staleness marker is meaningful there since mutations are not
 * restored through the `useQuery`/`staleTime` path this fix targets.
 *
 * SR-M-8 (PR #646 fix-round 5, MED). `query.meta` is walked through the
 * SAME strip as `state`, for the same "keep that same coverage" reason —
 * this file's own doc used to claim `query.state` alone matched the old
 * whole-client walk's coverage, which was never true for `meta`: the old
 * walk was fully generic and would have recursed into it like any other
 * nested object, but `stripQuery` only ever WROTE `meta` (the `strippedAt`
 * mark below), never READ it for stripping. Not exploitable today (no
 * `useQuery({ meta })` call in apps/web puts anything sensitive there, and
 * `dehydrate()` never invents a `meta` value on its own) — this closes the
 * gap for the day one does, and for `SENSITIVE_PERSISTED_FIELDS`'s own
 * documented SR-M-2 extension point.
 */
function stripQuery(query: unknown): unknown {
  if (query === null || typeof query !== 'object') return query
  const q = query as { state?: unknown; meta?: unknown }
  let strippedSomething = false
  const onStrip = () => {
    strippedSomething = true
  }
  const state = stripSensitiveFields(q.state, onStrip)
  const meta = stripSensitiveFields(q.meta, onStrip) as Record<string, unknown> | undefined
  if (!strippedSomething) return { ...q, state }
  return { ...q, state, meta: { ...(meta ?? {}), strippedAt: Date.now() } }
}

/**
 * See `stripQuery`'s doc above — walks `clientState.{queries,mutations}`.
 *
 * Exported (mutation-gate closure, PR #646 fix-round 4) purely for
 * testability, alongside `stripSensitiveFields` above: `serialize`'s only
 * PUBLIC output is a JSON string, and `JSON.stringify` unconditionally drops
 * an `undefined`-valued object property — so a mutant that turns "the
 * `mutations` key is conditionally spread in" into "always spread in (as
 * `{ mutations: undefined }` when `cs.mutations` was never defined)" is
 * byte-identical after `JSON.stringify` and invisible to any test that only
 * ever sees `serialize`'s string output. Exporting this function lets
 * `persister.spec.ts` assert on the PRE-stringify object directly (`'mutations'
 * in result`, which — unlike `JSON.stringify` — DOES distinguish "key absent"
 * from "key present with value `undefined`"), closing the gap with a real
 * assertion instead of a suppression that would have had to excuse three
 * mutants at once (two equivalent, but ALSO the one genuinely-killed `false`
 * variant sitting on the same line — Stryker's suppression directive cannot
 * be more specific than "this mutator, this line").
 *
 * SR-M-8 (PR #646 fix-round 5, MED). `queries` is destructured OUT of `cs`
 * before the spread below, not left inside it. The previous shape —
 * `...cs, ...(Array.isArray(cs.queries) && { queries: ... })` — failed
 * CLOSED only by accident: when `cs.queries` is not an array, the
 * conditional spread contributes nothing, but `...cs` a few characters
 * earlier had ALREADY put the original, unstripped `queries` value into
 * the result. A malformed `clientState.queries` (never produced by a real
 * `dehydrate()`, per this file's own "defensive guards" doc below, but not
 * provably impossible either — a crashed tab's partial write, a schema
 * left over from an older app version) used to be written to disk
 * completely unstripped. Destructuring it out of `rest` means the ONLY way
 * `queries` reaches the output at all is the explicit, stripped re-add
 * below — the malformed case is OMITTED, not passed through raw.
 */
export function markStrippedQueries(clientState: unknown): unknown {
  if (clientState === null || typeof clientState !== 'object') return clientState
  const cs = clientState as { queries?: unknown; mutations?: unknown; [k: string]: unknown }
  const { queries, ...rest } = cs
  return {
    ...rest,
    ...(cs.mutations !== undefined && { mutations: stripSensitiveFields(cs.mutations) }),
    ...(Array.isArray(queries) && { queries: queries.map(stripQuery) }),
  }
}

/** Extracted from createAsyncStoragePersister's own options — see stripSensitiveFields' doc for why not a direct PersistedClient import. */
type Serialize = NonNullable<Parameters<typeof createAsyncStoragePersister>[0]['serialize']>
/** Same pattern, for the RETURN side of the library's own `restoreClient` — a `PersistedClient | undefined` this file still never names directly. */
type StoragePersister = ReturnType<typeof createAsyncStoragePersister>
type RestoredClient = Awaited<ReturnType<StoragePersister['restoreClient']>>

/**
 * SR-M-1 (PR #1330 fix-round 1): whose data the cache holds. One IndexedDB key serves every tab
 * and account of this origin, so `serialize` writes the owner's user id beside `clientState`, and
 * `restoreClient` remembers the restored owner for `context/auth.tsx` to compare with the first
 * `auth/me` answer after a page load.
 */
let cacheOwner: string | null = null
let restoredOwner: string | null | undefined

export function setPersistedCacheOwner(id: string | null): void {
  cacheOwner = id
}

/** One-shot: the owner of the non-empty cache this page restored (`null` = not recorded), else `undefined`. */
export function takeRestoredCacheOwner(): string | null | undefined {
  const owner = restoredOwner
  restoredOwner = undefined
  return owner
}

function noteRestoredOwner(client: RestoredClient): void {
  restoredOwner = undefined
  if (!client) return
  const { owner, clientState } = client as unknown as {
    owner?: unknown
    clientState?: { queries?: unknown }
  }
  const queries = clientState?.queries
  if (!Array.isArray(queries) || queries.length === 0) return
  restoredOwner = typeof owner === 'string' ? owner : null
  // the restored rows stay in the cache until the first answer says whose session this is
  cacheOwner = restoredOwner
}

const serialize: Serialize = (client) => {
  if (client === null || typeof client !== 'object') {
    return JSON.stringify(stripSensitiveFields(client))
  }
  const c = client as unknown as { clientState?: unknown; [k: string]: unknown }
  return JSON.stringify({
    ...c,
    owner: cacheOwner,
    clientState: markStrippedQueries(c.clientState),
  })
}

/**
 * QA-H-3, read-time half — see `stripQuery`'s doc above for the full
 * mechanism. Runs on whatever `baseAsyncPersister.restoreClient()` (below)
 * returned, BEFORE `PersistQueryClientProvider` hands it to `hydrate()`.
 * A query with no `meta.strippedAt` mark is returned byte-for-byte —
 * `undefined` (nothing was ever persisted) passes straight through too.
 */
function forceRefetchOfStrippedQueries(client: RestoredClient): RestoredClient {
  if (client === null || typeof client !== 'object') return client
  const c = client as unknown as { clientState?: { queries?: unknown[]; [k: string]: unknown } }
  const queries = c.clientState?.queries
  if (!Array.isArray(queries)) return client
  return {
    ...c,
    clientState: {
      ...c.clientState,
      queries: queries.map((query) => {
        if (query === null || typeof query !== 'object') return query
        const q = query as { meta?: { strippedAt?: unknown }; state?: Record<string, unknown> }
        if (q.meta?.strippedAt === undefined) return q
        return { ...q, state: { ...q.state, dataUpdatedAt: 0 } }
      }),
    },
  } as RestoredClient
}

const baseAsyncPersister = createAsyncStoragePersister({
  storage: idbStorage,
  key: PERSIST_KEY,
  // Throttle writes: avoid IndexedDB spam on burst invalidations.
  throttleTime: 1000,
  serialize,
})

/**
 * QA-H-3: same `persistClient`/`removeClient` as the underlying library
 * instance (unwrapped — no query-level logic runs on write beyond
 * `serialize` above, already wired into `baseAsyncPersister`) — only
 * `restoreClient` is wrapped, to run `forceRefetchOfStrippedQueries` on
 * whatever the real library restored before `PersistQueryClientProvider`
 * hydrates the QueryClient with it.
 */
export const persister: StoragePersister = {
  persistClient: baseAsyncPersister.persistClient,
  removeClient: baseAsyncPersister.removeClient,
  restoreClient: async () => {
    // a copy an earlier purge failed to delete is deleted now and never restored (1340-SR-L-r2-2)
    if (purgePending()) {
      await deletePersisted().catch(() => {})
      return undefined
    }
    const restored = await baseAsyncPersister.restoreClient()
    noteRestoredOwner(restored)
    return forceRefetchOfStrippedQueries(restored)
  },
}
