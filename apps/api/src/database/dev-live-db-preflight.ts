import { DISPOSABLE_NAME_PREFIX, LIVE_DB_NAME, looksDisposable } from './disposable-db-name'

/**
 * Dev live-DB preflight (backlog 240): an API started by an AGENT outside production refuses to
 * serve a database whose name is not disposable, and exits 1 before the app can use its pool.
 *
 * Why here and not only in the hook: `pre:bash:live-db-guard` sees the command text alone, so a
 * DATABASE_URL or PGDATABASE inherited from the session (exported earlier, or apps/api/.env read
 * by ConfigModule) reaches the live database unseen. Asking the app's own connection for
 * `current_database()` resolves every one of those doors the same way the pool will.
 *
 * Scope (A1, stage planner 2026-12-15): only when NODE_ENV is not `production` AND an agent marker
 * is present. Markers: `CLAUDECODE=1` (set by the Claude Code Bash tool, observed in an agent
 * session 2026-12-15) or a non-empty `AGENT_ID` (unset in that session; kept for harnesses that
 * set it). The owner's own terminal carries neither, so it is unaffected; production never queries.
 */

/** Escape hatch: `CRM_ALLOW_LIVE_DB_DEV=<exact db name>`, typed inline for THIS run. */
export const DEV_LIVE_DB_OVERRIDE_ENV = 'CRM_ALLOW_LIVE_DB_DEV'

/**
 * The override as the SHELL set it, captured when this module is first imported: database.module
 * pulls it in before app.module's `ConfigModule.forRoot()` copies apps/api/.env into process.env.
 * A value written in .env therefore cannot become a permanent off-switch — the same reason
 * seed-db-guard.ts reads SEED_CONFIRM_LIVE_DB_NAME from a pre-dotenv snapshot.
 */
export const SHELL_DEV_LIVE_DB_OVERRIDE: string | undefined = process.env[DEV_LIVE_DB_OVERRIDE_ENV]

export interface DevLiveDbPreflightInput {
  /** NODE_ENV and the agent markers are read from here. */
  env: NodeJS.ProcessEnv
  /** The override value from the pre-dotenv snapshot, never from `env`. */
  shellOverride: string | undefined
  /** `SELECT current_database()` on the app's own connection. */
  queryDbName: () => Promise<string>
  logger: { error: (message: string) => void; warn: (message: string) => void }
  exit: (code: number) => void
}

function runsUnderAgent(env: NodeJS.ProcessEnv): boolean {
  return env['CLAUDECODE'] === '1' || Boolean(env['AGENT_ID'])
}

export async function runDevLiveDbPreflight(input: DevLiveDbPreflightInput): Promise<void> {
  const { env, shellOverride, queryDbName, logger, exit } = input
  if (env['NODE_ENV'] === 'production' || !runsUnderAgent(env)) return

  let dbName: string
  try {
    dbName = await queryDbName()
  } catch (err) {
    // Fail closed: an agent-started API that cannot prove its target is disposable does not run.
    logger.error(
      `[dev-live-db-preflight] REFUSED: could not read current_database() before serving ` +
        `(${err instanceof Error ? err.message : String(err)}). Start the database or point ` +
        `DATABASE_URL at a '${DISPOSABLE_NAME_PREFIX}'-prefixed scratch database, inline.`,
    )
    exit(1)
    return
  }

  if (looksDisposable(dbName)) return

  if (dbName.length > 0 && shellOverride === dbName) {
    logger.warn(
      `[dev-live-db-preflight] ${DEV_LIVE_DB_OVERRIDE_ENV} confirms serving '${dbName}' — proceeding.`,
    )
    return
  }

  logger.error(
    `[dev-live-db-preflight] REFUSED: an agent-started dev API will not serve database ` +
      `'${dbName}'. It does not look disposable (expected a '${DISPOSABLE_NAME_PREFIX}'-prefixed ` +
      `scratch/QA name, not exactly '${LIVE_DB_NAME}'). An inherited DATABASE_URL or PGDATABASE ` +
      `usually causes this: set DATABASE_URL inline to a scratch database. To serve this database ` +
      `on purpose, type ${DEV_LIVE_DB_OVERRIDE_ENV}=${dbName || '<exact db name>'} inline for this ` +
      `run (a value in apps/api/.env is ignored).`,
  )
  exit(1)
}
