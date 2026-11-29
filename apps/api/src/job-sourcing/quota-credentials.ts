import type { JobSourceType } from '@crm/shared'
import type { Env } from '../config/env'

/**
 * Credentials of the keyed vacancy-sourcing quota providers (r5 Task 3.5).
 *
 * The ONE place these env keys are read. A worker asks for exactly the provider it is about to
 * run, receives the key AND the list to append to `CollectionContext.secrets`, so the key is
 * redacted from every report the attempt produces. Nothing here reads `CLOUDFLARE_*` (C-21): a
 * provider without its own key is unconfigured, never configured by borrowing another one.
 */

export const QUOTA_PROVIDER_ENV_KEY = {
  jooble: 'JOOBLE_API_KEY',
  /** JSearch is sold through RapidAPI; the key is the RapidAPI account key. */
  jsearch: 'RAPIDAPI_KEY',
  theirstack: 'THEIRSTACK_API_KEY',
  reed: 'REED_API_KEY',
  web3career: 'WEB3CAREER_API_TOKEN',
  findwork: 'FINDWORK_API_TOKEN',
  adzuna: 'ADZUNA_APP_KEY',
  /** Careerjet's publisher key, sent as the HTTP Basic username of its v4 API. */
  careerjet: 'CAREERJET_AFFID',
} as const satisfies Record<string, keyof Env | null>

export type QuotaProvider = keyof typeof QUOTA_PROVIDER_ENV_KEY

/**
 * The second value a provider needs beside its key. The credential is configured only when BOTH are
 * set, and both are registered as secrets. Adzuna sends `app_id` with `app_key`; Careerjet's API
 * requires `user_ip`, and a scheduled run's only honest value is the server's own egress address,
 * which the code cannot know, so it is configured, never guessed or looked up.
 */
export const QUOTA_PROVIDER_COMPANION_ENV_KEY = {
  adzuna: 'ADZUNA_APP_ID',
  careerjet: 'CAREERJET_USER_IP',
} as const satisfies Partial<Record<QuotaProvider, keyof Env>>

const COMPANION_OF: Partial<Record<QuotaProvider, QuotaEnvKey>> = QUOTA_PROVIDER_COMPANION_ENV_KEY

export type QuotaEnvKey =
  | NonNullable<(typeof QUOTA_PROVIDER_ENV_KEY)[QuotaProvider]>
  | (typeof QUOTA_PROVIDER_COMPANION_ENV_KEY)[keyof typeof QUOTA_PROVIDER_COMPANION_ENV_KEY]

export interface QuotaCredential {
  /** False when the provider needs a key and none is set: the source must not run. */
  configured: boolean
  apiKey: string | null
  /** Exactly what to add to `CollectionContext.secrets`. Empty when there is no key. */
  secrets: readonly string[]
  /**
   * Only for a provider with a companion value (`QUOTA_PROVIDER_COMPANION_ENV_KEY`): that value as
   * read, or `null` when it is not set. Read whether or not the key is set, so a refusal can name
   * the variable that is actually missing.
   */
  companion?: string | null
}

/** The quota provider whose credential a source type sends, or none (r5 Task 2.5 T7). */
export const QUOTA_PROVIDER_OF_TYPE: Partial<Record<JobSourceType, QuotaProvider>> = Object.freeze({
  JOOBLE_API: 'jooble',
  JSEARCH_API: 'jsearch',
  THEIRSTACK_API: 'theirstack',
  REED_API: 'reed',
  WEB3CAREER_API: 'web3career',
  FINDWORK_API: 'findwork',
  ADZUNA_API: 'adzuna',
  CAREERJET_API: 'careerjet',
})

/** True for a type whose provider needs its own key, i.e. one the runtime can find provisioned. */
export function hasKeyedCredential(type: JobSourceType): boolean {
  const provider = QUOTA_PROVIDER_OF_TYPE[type]
  return provider !== undefined && QUOTA_PROVIDER_ENV_KEY[provider] !== null
}

/**
 * Whether `type`'s own key is set (task key-sources-smoke). It is what lifts the manifest's
 * `KEY_REQUIRED` blocker at runtime: the blocker is emitted whatever, and met only here. A type
 * without a keyed provider is never provisioned, so its `KEY_REQUIRED` (if any) stays.
 */
export function keyProvisioned(
  type: JobSourceType,
  read: (key: QuotaEnvKey) => string | undefined,
): boolean {
  const provider = QUOTA_PROVIDER_OF_TYPE[type]
  return (
    provider !== undefined &&
    QUOTA_PROVIDER_ENV_KEY[provider] !== null &&
    readQuotaCredential(provider, read).configured
  )
}

/**
 * T7: what a run of `type` must never show in a report or a persisted message -- the type's own
 * credential, when it has one. The worker hands this to the context's `secrets`; each keyed adapter
 * also registers its key itself, so redaction never rests on one of the two alone.
 */
export function secretsForType(
  type: JobSourceType,
  read: (key: QuotaEnvKey) => string | undefined,
): readonly string[] {
  const provider = QUOTA_PROVIDER_OF_TYPE[type]
  return provider === undefined ? [] : readQuotaCredential(provider, read).secrets
}

/**
 * @param read reads one validated env value, e.g. `(k) => config.get(k, { infer: true })`.
 *   Blank values are already `undefined` after `validateEnv`; an empty string is still treated
 *   as absent here, so an empty credential can never be configured or registered.
 */
export function readQuotaCredential(
  provider: QuotaProvider,
  read: (key: QuotaEnvKey) => string | undefined,
): QuotaCredential {
  const envKey = QUOTA_PROVIDER_ENV_KEY[provider]
  if (envKey === null) return { configured: true, apiKey: null, secrets: [] }
  const apiKey = present(read(envKey))
  const companionKey = COMPANION_OF[provider]
  if (companionKey === undefined) {
    if (apiKey === null) return { configured: false, apiKey: null, secrets: [] }
    return { configured: true, apiKey, secrets: [apiKey] }
  }
  const companion = present(read(companionKey))
  if (apiKey === null || companion === null) {
    return { configured: false, apiKey: null, secrets: [], companion }
  }
  return { configured: true, apiKey, secrets: [apiKey, companion], companion }
}

/** A blank value is no value: an empty credential is never configured or registered. */
const present = (value: string | undefined): string | null =>
  value === undefined || value === '' ? null : value
