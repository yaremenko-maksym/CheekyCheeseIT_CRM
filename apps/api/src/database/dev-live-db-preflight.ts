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
 * Scope (A1, stage planner 2026-12-15): only when the SHELL's NODE_ENV is not `production` AND an
 * agent marker is present (any name in AGENT_MARKER_ENVS set non-empty). The owner's own terminal
 * carries none, so it is unaffected; production never queries.
 */

/**
 * Env vars any one of which, set non-empty, marks a process started by an agent harness (Claude
 * Code, its delegated children, OpenCode, Gemini CLI, Codex). Fix round 4 (#1673 SR-M-1): the
 * identical list, in the identical order, is pinned in scripts/devops/sweep-orphan-worktrees.sh;
 * change both together.
 */
export const AGENT_MARKER_ENVS = [
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'AGENT_ID',
  'OPENCODE',
  'GEMINI_CLI',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
] as const

/** Escape hatch: `CRM_ALLOW_LIVE_DB_DEV=<exact db name>`, typed inline for THIS run. */
export const DEV_LIVE_DB_OVERRIDE_ENV = 'CRM_ALLOW_LIVE_DB_DEV'

/**
 * The override as the SHELL set it, captured when this module is first imported: database.module
 * pulls it in before app.module's `ConfigModule.forRoot()` copies apps/api/.env into process.env.
 * A value written in .env therefore cannot become a permanent off-switch — the same reason
 * seed-db-guard.ts reads SEED_CONFIRM_LIVE_DB_NAME from a pre-dotenv snapshot.
 */
export const SHELL_DEV_LIVE_DB_OVERRIDE: string | undefined = process.env[DEV_LIVE_DB_OVERRIDE_ENV]

/**
 * NODE_ENV as the SHELL set it, captured at import for the same reason (#1673 SR-L-1): a
 * `NODE_ENV=production` line in apps/api/.env must not switch the preflight off for an agent.
 */
export const SHELL_NODE_ENV: string | undefined = process.env['NODE_ENV']

export interface DevLiveDbPreflightInput {
  /** The agent markers are read from here (a dotenv-added marker only makes the check stricter). */
  env: NodeJS.ProcessEnv
  /** NODE_ENV from the pre-dotenv snapshot, never from `env`. */
  shellNodeEnv: string | undefined
  /** The override value from the pre-dotenv snapshot, never from `env`. */
  shellOverride: string | undefined
  /** `SELECT current_database()` on the app's own connection. */
  queryDbName: () => Promise<string>
  logger: { error: (message: string) => void; warn: (message: string) => void }
  exit: (code: number) => void
}

function runsUnderAgent(env: NodeJS.ProcessEnv): boolean {
  return AGENT_MARKER_ENVS.some((name) => Boolean(env[name]))
}

export async function runDevLiveDbPreflight(input: DevLiveDbPreflightInput): Promise<void> {
  const { env, shellNodeEnv, shellOverride, queryDbName, logger, exit } = input
  if (shellNodeEnv === 'production' || !runsUnderAgent(env)) return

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
