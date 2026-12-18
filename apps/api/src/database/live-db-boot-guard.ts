import { DEV_LIVE_DB_OVERRIDE_ENV } from './dev-live-db-preflight'
import { LIVE_DB_NAME } from './disposable-db-name'

/**
 * Live-DB boot guard (backlog 247): outside production, an API whose own connection reports
 * `current_database() = 'crm_db'` refuses to start, whoever started it and however.
 *
 * Why at boot and not in `pre:bash:live-db-guard`: a hook reads command text, while bash
 * resolves functions, aliases, PATH shims and startup files. The name the connection reports
 * comes after every layer of shell, wrapper, package script and flag, so no spelling of the
 * command can get past it. The hook stays as an early, advisory refusal.
 *
 * Unlike the backlog-240 preflight (dev-live-db-preflight.ts) this check is not limited to
 * agent-started processes, and it refuses only the live name, not every non-disposable one.
 * Production (NODE_ENV=production, set by the compose `environment:` block) is unaffected.
 */

/** Escape hatch: `API_CONFIRM_LIVE_DB_NAME=crm_db`, typed inline for THIS run. */
export const API_LIVE_DB_CONFIRM_ENV = 'API_CONFIRM_LIVE_DB_NAME'

/**
 * The hatch as the SHELL set it, captured when this module is first imported (before
 * `ConfigModule.forRoot()` copies apps/api/.env into process.env), so a line in .env cannot
 * become a permanent off-switch. Same reasoning as SHELL_DEV_LIVE_DB_OVERRIDE.
 */
export const SHELL_API_LIVE_DB_CONFIRM: string | undefined = process.env[API_LIVE_DB_CONFIRM_ENV]

export interface LiveDbBootInput {
  /** `SELECT current_database()` on the app's own connection, never the URL text. */
  currentDatabase: string
  /** NODE_ENV from the pre-dotenv shell snapshot. */
  nodeEnv: string | undefined
  /** The hatch from the pre-dotenv shell snapshot. */
  confirmEnv: string | undefined
}

export type LiveDbBootDecision = 'ok' | { refuse: string }

export function decideLiveDbBoot({
  currentDatabase,
  nodeEnv,
  confirmEnv,
}: LiveDbBootInput): LiveDbBootDecision {
  if (currentDatabase !== LIVE_DB_NAME || nodeEnv === 'production') return 'ok'
  if (confirmEnv === LIVE_DB_NAME) return 'ok'
  return {
    refuse:
      `[live-db-boot-guard] REFUSED: this API is connected to the live database ` +
      `'${currentDatabase}' with NODE_ENV=${nodeEnv ?? '<unset>'}; only production may serve it. ` +
      `Point DATABASE_URL, inline, at a scratch database (for example crm_scratch_<name>) and start ` +
      `with 'pnpm --filter @crm/api dev': root 'pnpm dev' goes through turbo, which drops inline ` +
      `variables. ` +
      `To serve the live database on purpose for this run, type ` +
      `${API_LIVE_DB_CONFIRM_ENV}=${LIVE_DB_NAME} inline (a value in apps/api/.env is ignored; ` +
      `an agent-started run also needs ${DEV_LIVE_DB_OVERRIDE_ENV}=${LIVE_DB_NAME}).`,
  }
}
