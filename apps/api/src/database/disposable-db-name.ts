/**
 * The ONE disposable-database-name rule, shared by `db:seed` / `db:push` (seed-db-guard.ts), the
 * integration-spec guard and the dev live-DB preflight (dev-live-db-preflight.ts). Kept free of
 * imports so runtime code can use it: seed-db-guard.ts imports dotenv, a devDependency.
 */
export const LIVE_DB_NAME = 'crm_db'
export const DISPOSABLE_NAME_PREFIX = 'crm_'

/**
 * Case-sensitive on purpose: Postgres identifiers are case-sensitive unless
 * double-quoted, so `CRM_DB` is a genuinely different database object from
 * `crm_db` — folding case here would only produce false refusals on an
 * unrelated database that happens to share letters.
 */
export function looksDisposable(dbName: string): boolean {
  // No separate `dbName.length > 0` check: it would be dead code.
  // DISPOSABLE_NAME_PREFIX is non-empty, so an empty dbName already fails
  // `.startsWith(DISPOSABLE_NAME_PREFIX)` on its own — there is no string
  // for which the length check changes the result.
  return dbName.startsWith(DISPOSABLE_NAME_PREFIX) && dbName !== LIVE_DB_NAME
}
