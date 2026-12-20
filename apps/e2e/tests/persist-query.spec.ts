/**
 * PersistQueryClient — regression + smoke tests (PR-B #47)
 *
 * AC1 (CRITICAL — race regression): serviceWorkers:'block' (default project) +
 *   empty IndexedDB (fresh per-test context). Authenticated navigation to
 *   /interviews must NOT redirect to /login. The isRestoring-aware auth
 *   guard holds isLoading=true during PersistQueryClientProvider's restore window.
 *
 * AC2 (persist write): after a query on the allow-list (`PERSISTED_KEY_PREFIXES`,
 *   `__root.tsx`) resolves, its key is in the IndexedDB entry 'crm-query-cache'. The
 *   entry alone proves nothing: the persister also writes one that holds no queries.
 *
 * Logout-clear (AC3) is covered deterministically by:
 *   - apps/web/app/lib/use-logout.spec.ts (unit: idbDel('crm-query-cache') + clear)
 *   - apps/e2e/tests/cache/logout-clear.spec.ts (canonical E2E, cache project).
 *   It is intentionally NOT re-tested here: asserting IDB emptiness right after a
 *   hard-navigation logout is racy (the persister may benignly re-write an empty
 *   cache), which conflicts with the zero-flaky E2E policy.
 *
 * Mock-only: API is mocked via the shared mockAuthAs() helper (page.route) — the
 * same proven harness all other mock specs use, no real backend required.
 */
import { test, expect, type Page, mockAuthAs, USERS, API_GLOB } from './fixtures'

const IDB_KEY = 'crm-query-cache'

/** Full API mock for an authenticated ADMIN (auth/me, notifications, users,
 *  interviews, onboarding, …) via the shared, battle-tested helper. */
async function setupMocks(page: Page): Promise<void> {
  await mockAuthAs(page, USERS.admin)
}

/**
 * First segment of every query key saved in the persisted cache (idb-keyval's default db
 * 'keyval-store' / object store 'keyval', one JSON string).
 */
async function persistedKeys(page: Page): Promise<string[]> {
  return page.evaluate(
    (key) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('keyval-store')
        // A read before the app's first write creates the database: without this store in it,
        // idb-keyval could never write.
        open.onupgradeneeded = () => open.result.createObjectStore('keyval')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const get = db.transaction('keyval', 'readonly').objectStore('keyval').get(key)
          get.onerror = () => reject(get.error)
          get.onsuccess = () => {
            db.close()
            const saved = JSON.parse(typeof get.result === 'string' ? get.result : '{}') as {
              clientState?: { queries?: { queryKey: unknown[] }[] }
            }
            resolve((saved.clientState?.queries ?? []).map((q) => String(q.queryKey[0])))
          }
        }
      }),
    IDB_KEY,
  )
}

// ---------------------------------------------------------------------------
// AC1 — CRITICAL: isRestoring race regression
// ---------------------------------------------------------------------------

test.describe('PersistQueryClient — isRestoring race regression (AC1)', () => {
  test('authenticated navigation to /interviews stays on target page (no redirect to /login)', async ({
    page,
  }) => {
    await setupMocks(page)

    // Before the fix: PersistQueryClientProvider restores empty IDB →
    //   isRestoring=false → isPending=true, isFetching=false → isLoading=false →
    //   user=null → guard redirects to /login.
    // After the fix: isRestoring=true during the restore window → isLoading=true
    //   → guard waits → auth/me resolves → user=ADMIN → stays on the route.
    await page.goto('/interviews')
    await page.waitForLoadState('domcontentloaded')

    const url = page.url()
    expect(url, `Expected to stay on /interviews (isRestoring fix). Got: ${url}`).not.toMatch(
      /\/login/,
    )

    // The CRM layout rendered (header user-menu is always present once authed) —
    // single locator avoids strict-mode ambiguity with the page heading.
    await expect(page.locator('[data-testid="header-user-menu-trigger"]')).toBeVisible({
      timeout: 10_000,
    })
  })

  test('unauthenticated request (auth/me → 401) still redirects to /login', async ({ page }) => {
    await setupMocks(page)
    // Override auth/me to 401 — registered AFTER mockAuthAs so it wins (LIFO).
    await page.route(`${API_GLOB}/auth/me`, (r) =>
      r.fulfill({ status: 401, body: '{"message":"Unauthorized"}' }),
    )

    await page.goto('/interviews')
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })
  })
})

// ---------------------------------------------------------------------------
// AC2 — persist cache written to IndexedDB
// ---------------------------------------------------------------------------

test.describe('PersistQueryClient — IDB persistence (AC2)', () => {
  test('an allow-listed query is in IndexedDB after it resolves', async ({ page }) => {
    await setupMocks(page)
    await page.route(`${API_GLOB}/tos/versions`, (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    )

    // A screen whose query is on the allow-list; /interviews and the layout load none.
    await page.goto('/admin/tos')

    // The persister flushes at most once a second, so poll the store.
    await expect.poll(() => persistedKeys(page)).toContain('tos-versions-all')
  })
})
