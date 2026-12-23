import type { JobSourceType } from '@crm/shared'
import { MANIFEST_DEFINITIONS } from '../../job-sourcing/providers/manifest.definitions'
import type {
  CollectionBatch,
  ReportingJobSourceProvider,
} from '../../job-sourcing/providers/reporting-provider'
import {
  QUOTA_PROVIDER_COMPANION_ENV_KEY,
  QUOTA_PROVIDER_ENV_KEY,
  readQuotaCredential,
  type QuotaCredential,
  type QuotaEnvKey,
  type QuotaProvider,
} from '../../job-sourcing/quota-credentials'
import { ReportingAdapter } from '../../job-sourcing/registry/registered-adapter'
import { REPORTING_WIRING } from '../../job-sourcing/registry/reporting-wiring'
import {
  buildCollectionContext,
  type ContextDeps,
} from '../../job-sourcing/runtime/collection-context'
import { failed, ok, type CheckResult, type FailureClass } from './canary-result'
import type { CanaryCheck, CanaryEnv } from './run-checks'

export interface JobSourceCanary {
  readonly id: string
  readonly type: JobSourceType
  readonly provider: QuotaProvider
  readonly build: (options: { credential: QuotaCredential }) => ReportingJobSourceProvider
  /** Narrows the seeded production config to the smallest request (one page, fewest records). */
  readonly smallest?: Readonly<Record<string, unknown>>
}

const TIMEOUT_MS = 60_000

/** The env names production reads for this source (`quota-credentials.ts`), nothing typed here. */
export function jobSourceSecrets(provider: QuotaProvider): readonly string[] {
  const companions: Partial<Record<QuotaProvider, string>> = QUOTA_PROVIDER_COMPANION_ENV_KEY
  const companion = companions[provider]
  return [QUOTA_PROVIDER_ENV_KEY[provider], ...(companion === undefined ? [] : [companion])]
}

/** A batch's own facts, as the canary's outcome. Nothing from a request report is printed. */
export function judgeBatch(batch: CollectionBatch, banReason: string | null = null): CheckResult {
  // The collector stops a run on a ban and reports the request as CANCELLED; the ban says why.
  if (banReason !== null) return failed(banReason === 'HTTP_429' ? 'rate_limited' : 'rejected')
  const code = batch.requests.find((r) => r.error != null)?.error?.code
  if (batch.outcome !== 'SUCCEEDED') return failed(classOfCode(code))
  if (batch.counts.raw === 0) return failed('empty')
  if (batch.counts.normalized === 0) return failed('schema_mismatch')
  return ok(batch.counts.normalized)
}

function classOfCode(code: string | undefined): FailureClass {
  switch (code) {
    case 'RATE_LIMIT':
      return 'rate_limited'
    case 'ACCESS_POLICY':
      return 'rejected'
    case 'TRANSIENT_NETWORK':
      return 'unreachable'
    case 'PARSE_DRIFT':
    case 'INVALID_RECORD':
      return 'schema_mismatch'
    case 'DEADLINE':
      return 'timeout'
    case 'UPSTREAM':
    case 'UPSTREAM_GONE':
      return 'provider_error'
    default:
      return 'unexpected'
  }
}

/**
 * One source through its production adapter and the production collection context: the seeded
 * manifest config, the wired host allow-list, the production transport. The database seams (a
 * saved page, a host ban) are in-memory no-ops, and the meter is off: the canary's one request an
 * attempt is not booked against the production account meter.
 */
export function jobSourceCheck(
  canary: JobSourceCanary,
  deps: Pick<ContextDeps, 'transport'> = {},
): CanaryCheck {
  return {
    id: canary.id,
    secrets: jobSourceSecrets(canary.provider),
    timeoutMs: TIMEOUT_MS,
    async run(env: CanaryEnv): Promise<CheckResult> {
      const definition = MANIFEST_DEFINITIONS.find((d) => d.type === canary.type)
      const entry = definition?.entries[0]
      const wiring = REPORTING_WIRING[canary.type]
      if (definition === undefined || entry === undefined || wiring === undefined) {
        return failed('unexpected')
      }
      const credential = readQuotaCredential(canary.provider, (k: QuotaEnvKey) => env[k])
      const adapter = canary.build({ credential })
      // As the manifest seeds it: configVersion is a column, absent means 1 (`manifest.ts`).
      const config = adapter.parseConfig({
        ...entry.config,
        configVersion: entry.configVersion ?? 1,
        ...canary.smallest,
      })
      // The production host allow-list for this config, as the run worker resolves it.
      const hosts = new ReportingAdapter(adapter, wiring).allowedHostsFor(config)
      let banReason: string | null = null
      const control = buildCollectionContext(
        {
          ...deps,
          // A host ban (HTTP_429, HTTP_401/403/451, ANTI_BOT_CHALLENGE) is kept in memory, not written.
          recordBan: async (ban) => {
            banReason ??= ban.reason
          },
          savePage: async () => undefined,
          logger: { error: () => undefined },
        },
        {
          run: {
            runId: 'provider-canary',
            ownerToken: 'provider-canary',
            fencingEpoch: 1,
            sourceId: 'provider-canary',
            cycleId: 'provider-canary',
            attemptId: 'provider-canary',
            accountKey: 'provider-canary',
            sourceType: canary.type,
            checkpoint: null,
            validators: null,
          },
          hostKey: definition.hostKey?.(entry.config) ?? hosts[0] ?? canary.type,
          floorHours: 1,
          banScope: undefined,
          allowedHosts: hosts,
          requestsPerRun: null,
          meter: null,
          secrets: credential.secrets,
          policyVersion: 1,
          deadline: new Date(Date.now() + TIMEOUT_MS),
          leaseMs: TIMEOUT_MS,
          pageWriteTimeoutMs: TIMEOUT_MS,
          pageCap: 1,
        },
      )
      try {
        const batch = await adapter.collectReport(config, control.ctx)
        return judgeBatch(batch, banReason)
      } finally {
        control.close('CANCELLED')
      }
    },
  }
}
