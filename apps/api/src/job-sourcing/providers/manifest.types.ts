import { type JobMeterUnit, type JobMeterWindow, type JobSourceType } from '@crm/shared'
import { PERMISSIONS } from '../../test/fixture-provenance'
import { type OwnershipCount, type OwnershipEvidence } from './manifest.ownership'
import {
  type BanScope,
  type HostKeyOf,
  type HostRate,
  type HostRequestBudget,
} from './manifest.hosts'
import { type OwnerDecision } from './owner-decisions'
import type { DetailMode } from './detail-mode'
import type { FetchProfile } from '../scheduling/next-slot'
import type { ReportingJobSourceProvider } from './reporting-provider'

/** What a manifest declares and what a build of it yields. `manifest.ts` checks and builds it. */

/**
 * The typed source manifest (r5 Task 3.7): ONE entry per seeded source/config, one explicit
 * disposition per `JobSourceType`, everything that can be read from the repository READ rather than
 * retyped.
 *
 * !! MERGING THIS MAKES NO SOURCE RUNNABLE. The service registry holds the legacy `JobSourceProvider`
 * contract, every phase-3 adapter implements `ReportingJobSourceProvider`, and nothing in production
 * builds a `CollectionContext` (plan Task 2.5, not built). The manifest is data and a drift test; it
 * is not a registry and must never be consulted by the pipeline as one. Task 2.5 is what ties each
 * entry here to a registered adapter.
 *
 * WHAT IS DERIVED, AND FROM WHAT (backlog 285: a hand-kept copy of a fact that exists elsewhere is a
 * future true-but-incomplete claim):
 *  - the permission of a source: its fixtures' `*.provenance.json` (`permission`);
 *  - whether it was ever captured: the sentinel markers of those same files (an epoch `fetchedAt` is
 *    "never", not a date);
 *  - who owns a board and how strongly that is evidenced: the `EVIDENCE:` token in the notes;
 *  - the readiness a provider's module states about itself (`*_SOURCE_STATUS`): imported, then
 *    RECONCILED with the provenance, never preferred over it;
 *  - the date a permission changes: the adapter's own exported constant (`RECRUITEE_TOKEN_DEADLINE`);
 *  - the config's validity: the adapter's own INSTANCE `parseConfig`;
 *  - every hash: recomputed from the committed bytes.
 *
 * READINESS IS A FUNCTION OF A CLOCK AS WELL AS OF PROVENANCE. `blockers` here are the clock-free
 * ones; `readinessAt(subject, now)` adds the ones that begin on a date. A committed snapshot of
 * readiness (the seed delta's `readiness` column) is therefore a statement about one instant, and
 * `SEED_CLOCK` in the generator names it.
 */

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ManifestErrorCode =
  | 'UNKNOWN_PROVIDER'
  | 'NO_ADAPTER'
  | 'MISSING_DISPOSITION'
  | 'DUPLICATE_DISPOSITION'
  | 'DUPLICATE_ID'
  | 'DUPLICATE_CONFIG'
  | 'ID_FORMAT'
  | 'CONFIG_REJECTED'
  | 'CONFIG_SHAPE'
  | 'FIXTURE_DIR_MISSING'
  | 'FIXTURE_MISSING'
  | 'PROVENANCE_INVALID'
  | 'HASH_MISMATCH'
  | 'STATUS_CONSTANT_DISAGREES'
  | 'AUTH_DISAGREES'
  | 'ATTRIBUTION_UNSUPPORTED'
  | 'ATTRIBUTION_UNDECLARED'
  | 'EVIDENCE_TOKEN_MISSING'
  | 'OWNER_NOT_IN_EVIDENCE'
  | 'QUOTA_INCONSISTENT'
  | 'CADENCE_INVALID'
  | 'REASON_TOO_LONG'
  | 'DEADLINE_DISAGREES'
  | 'OWNER_DECISION_INVALID'
  | 'HOST_KEY_MISSING'
  | 'HOST_KEY_INVALID'
  | 'HOST_RATE_INVALID'
  | 'HOST_REQUEST_BUDGET_INVALID'
  | 'DETAIL_INVALID'
  | 'FETCH_PROFILE_INVALID'
  | 'BOARD_LINE_INVALID'
  | 'DUPLICATE_BOARD'
  | 'DUPLICATE_EMPLOYER'

/** Every refusal the manifest makes carries a code a test can assert on, not a message to match. */
export class ManifestError extends Error {
  constructor(
    readonly code: ManifestErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`)
    this.name = 'ManifestError'
  }
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export type Permission = (typeof PERMISSIONS)[number]

/**
 * Weakest first. A source's permission is the WEAKEST of its fixtures': a single `UNCLEAR` capture
 * is the repository saying that the source is not cleared, however many documented ones sit beside
 * it.
 */
export const PERMISSION_STRENGTH: readonly Permission[] = [
  'PROHIBITED',
  'UNCLEAR',
  'KEY_REQUIRED',
  'PUBLIC_FEED',
  'PUBLIC_API_DOCUMENTED',
]

export const READY_PERMISSIONS: ReadonlySet<Permission> = new Set([
  'PUBLIC_FEED',
  'PUBLIC_API_DOCUMENTED',
])

/** Strongest first. Only the first two let a manifest call an employer verified. */
export const OWNERSHIP_STRENGTH: readonly OwnershipEvidence[] = [
  'PAYLOAD_FIELD',
  'TEXT_FULL',
  'TEXT_PARTIAL',
]

/** What a provider's module says about itself (`REMOTIVE_SOURCE_STATUS` and its siblings). */
export interface StatusConstant {
  readonly blocked: boolean
  readonly permission: Permission
  readonly reason: string
}

/** Also what the seed delta recognises as its own block: a code removed here keeps its rows blocked. */
export const BLOCKER_CODES = [
  'NO_ADAPTER',
  'PERMISSION_PROHIBITED',
  'PERMISSION_UNCLEAR',
  'KEY_REQUIRED',
  'NO_CAPTURE',
  'NO_API_CAPTURE',
  'STATUS_CONSTANT_BLOCKED',
  'AUTH_DEADLINE_PASSED',
  'POLICY_EXPIRED',
  /** An ENTRY blocker (U8a): a board line with no committed capture yet, so no first supervised smoke. */
  'NO_BOARD_EVIDENCE',
] as const

export type BlockerCode = (typeof BLOCKER_CODES)[number]

export interface Blocker {
  readonly code: BlockerCode
  readonly detail: string
}

/** A date from which a permission changes. `at` is READ from the adapter's own constant. */
export interface PolicyDeadline {
  readonly kind: 'AUTH_REQUIRED_FROM' | 'POLICY_EXPIRES'
  readonly at: Date
  /** The exported symbol `at` was read from, so a reader can find the one place the date lives. */
  readonly symbol: string
}

export type AuthRequirement = 'NONE' | 'API_KEY' | 'EMPLOYER_TOKEN_FROM_DEADLINE'
export type Attribution = 'LINK_BACK_REQUIRED' | 'CREDIT_REQUIRED' | 'NONE_RECORDED'

/** How the source is walked. Actual COVERAGE is derived per run by the base, never declared here. */
export type ScopeKind =
  | 'BOARD'
  | 'LATEST_FEED'
  | 'FEED_WINDOW'
  | 'PAGED_FEED'
  | 'CATEGORY'
  | 'THREAD'
  | 'SEARCH'
  | 'BROWSE'

export interface QuotaDeclaration {
  /** Never a credential: the same alphabet as `job_account_meters.account_key`. */
  readonly account: string
  readonly unit: JobMeterUnit
  /** `null` window and limit together: the provider publishes none, and nobody has invented one. */
  readonly window: JobMeterWindow | null
  readonly limit: number | null
  readonly limitSource: string
  /**
   * The `job_account_meters` row the seed delta creates for this account (in `unit`), when the owner
   * set a figure: our own cap, kept BELOW the provider's allowance. Absent: no meter is seeded.
   */
  readonly seedMeter?: SeedMeterDeclaration
}

export interface SeedMeterDeclaration {
  readonly window: 'DAY' | 'MONTH'
  readonly limit: number
  /** Where the figure comes from; never a credential. */
  readonly source: string
}

export type DispositionDefinition =
  | { readonly kind: 'IMPLEMENTED'; readonly contract: 'REPORTING' }
  | { readonly kind: 'IMPLEMENTED'; readonly contract: 'LEGACY'; readonly note: string }
  | { readonly kind: 'BLOCKED'; readonly reason: string; readonly owner: string }

/** True for a type implemented on the reporting contract: the only kind that carries entries. */
export function isReporting(d: DispositionDefinition): boolean {
  return d.kind === 'IMPLEMENTED' && d.contract === 'REPORTING'
}

export interface BudgetDeclaration {
  readonly limit: number
  readonly window: 'DAY' | 'MONTH'
}

export interface EntryDefinition {
  /** The durable identity (`job_sources.manifest_id`). Stable across config revisions. */
  readonly id: string
  /** What `job_sources.config` stores: NO `configVersion` (its own column) and NO derived namespace. */
  readonly config: Readonly<Record<string, unknown>>
  readonly configVersion?: number
  /** True when the 2026-10-05 seed already holds this exact `(type, config)` row. */
  readonly legacySeed?: boolean
  /**
   * When this entry is next due (source fetch strategy ADR, section 1): overrides the type's
   * `fetchProfile`. `null` = never scheduled; absent = the type's default.
   */
  readonly fetchProfile?: FetchProfile | null
  readonly budget?: BudgetDeclaration
  /**
   * Ownership of an ATS board. `fixtures` are the file names under the type's fixture directory
   * (provenance names without `.provenance.json`'s stem rule applied) whose notes carry the
   * `EVIDENCE:` token. `name`/`domain` are the employer as the entry CLAIMS it; whether that claim
   * is verified is read from the evidence, not stated here.
   */
  readonly ownership?: {
    readonly fixtures: readonly string[]
    readonly name: string
    readonly domain: string | null
  }
  /**
   * A board line with `evidence: null` (U8a): the entry carries the `NO_BOARD_EVIDENCE` blocker, so
   * its ledger readiness is BLOCKED and it is never due, until a PR names a committed capture.
   */
  readonly awaitingEvidence?: true
}

export interface TypeDefinition {
  /** A `string` so that a name the schema does not know can reach the builder and be refused. */
  readonly type: string
  readonly provider: string
  readonly disposition: DispositionDefinition
  /** The directory under `__fixtures__` holding this type's captures. Absent: nothing was captured. */
  readonly fixtureDir?: string
  readonly status?: { readonly symbol: string; readonly value: StatusConstant }
  readonly deadlines?: readonly PolicyDeadline[]
  readonly auth: AuthRequirement
  readonly attribution: Attribution
  readonly endpointVariant: string
  readonly scopeKind: ScopeKind
  /** A floor the provider's own terms set on the interval between two collections, if any. */
  readonly minIntervalHoursFloor?: number
  /** The default fetch profile of the type's entries (ADR section 1); `null` = never scheduled. */
  readonly fetchProfile?: FetchProfile | null
  readonly requestsPerRun?: number
  /**
   * Where the posting description arrives (ADR 6a). Absent means `IN_LIST`. Data only: nothing in
   * the routine run reads it until U10.
   */
  readonly detailMode?: DetailMode
  /** `ON_DEMAND` only: how many pending detail fetches one run may claim after its list phase. */
  readonly detailPerRun?: number
  readonly quota?: QuotaDeclaration
  /**
   * Task 2.5 T8 (`manifest.hosts.ts`): the scope this provider bans or rate-limits at, from the
   * adapter-parsed config. REQUIRED for a reporting type; every entry's key is checked against the
   * database's own pattern at build.
   */
  readonly hostKey?: HostKeyOf
  /** What a 403 bans (`HOST` when absent, Master's decision A1). 429 and 451 always ban the host. */
  readonly banScope?: BanScope
  /** A provider rate the cadence cannot express. `perDay` needs `requestsPerRun` of 1. */
  readonly hostRate?: HostRate
  /**
   * A request-counting host budget (U11, ADR section 8), for a multi-board host whose request rate
   * must be limited independently of the cadence. Owner decision 11: a multi-board host starts at
   * `{ perMinute: 2, perHour: 120 }`; a raise is a manual edit here, never automatic.
   */
  readonly hostRequestBudget?: HostRequestBudget
  /**
   * Owner decisions about this source (`owner-decisions.ts`), recorded BESIDE the provenance, which
   * keeps saying what the terms say. An `ACCEPT_RISK` decision for this type's `endpointVariant`
   * lifts an `UNCLEAR` permission and nothing else.
   */
  readonly ownerDecisions?: readonly OwnerDecision[]
  /**
   * File names (under `fixtureDir`) of a REAL capture of the API's own payload. When declared and
   * none of them is a present, non-sentinel capture, the type carries `NO_API_CAPTURE`: a capture of
   * something else (a `robots.txt`) is not a capture of the payload the adapter parses. An owner
   * decision lifts a PERMISSION blocker; it can never lift this evidence blocker.
   */
  readonly payloadFixtures?: readonly string[]
  readonly entries: readonly EntryDefinition[]
}

export type EvidenceKind = 'CAPTURE' | 'SENTINEL'

export interface FixtureRecord {
  /** `<dir>/<file>`, relative to the fixture root. */
  readonly path: string
  readonly file: string
  readonly provenanceFile: string
  readonly fileSha256: string
  readonly provenanceSha256: string
  readonly permission: Permission
  readonly evidence: EvidenceKind
  readonly termsUrl: string
  /** `null` for a sentinel: the terms were never read. */
  readonly termsCheckedAt: string | null
  readonly httpStatus: number
  readonly notes: string
}

// ---------------------------------------------------------------------------
// The built manifest
// ---------------------------------------------------------------------------

export type ReadinessStatus = 'CANDIDATE' | 'BLOCKED' | 'LEGACY'

export interface OwnershipRecord {
  readonly claimedName: string
  readonly claimedDomain: string | null
  /** The weakest `EVIDENCE:` token across the entry's fixtures. */
  readonly strength: OwnershipEvidence
  /** `PAYLOAD_FIELD` and `TEXT_FULL` only. A `TEXT_PARTIAL` claim is never recorded as verified. */
  readonly verified: boolean
  readonly count: OwnershipCount | null
  readonly fixtures: readonly string[]
}

export interface ManifestEntry {
  readonly id: string
  readonly type: JobSourceType
  /** What is stored in `job_sources.config`. */
  readonly config: Readonly<Record<string, unknown>>
  readonly configVersion: number
  readonly manifestVersion: number
  readonly policyVersion: number
  /** The adapter's own parse of `config` + `configVersion`: where `namespace` comes from. */
  readonly namespace: string
  /** Task 2.5 T8: `hostKey(parsed config)`, what the seed delta writes to `job_sources.host_key`. */
  readonly hostKey: string
  readonly legacySeed: boolean
  /** The resolved, validated profile; `null` only for the owner's `UNSCHEDULED_TYPES`. */
  readonly fetchProfile: FetchProfile | null
  readonly budget: BudgetDeclaration | null
  readonly ownership: OwnershipRecord | null
  /** The employer, only when its ownership is verified. `null` is not "unknown employer". */
  readonly verifiedEmployer: { readonly name: string; readonly domain: string | null } | null
  readonly blockers: readonly Blocker[]
  readonly deadlines: readonly PolicyDeadline[]
  /** The owner decisions of the entry's type: a risk accepted, never a documented permission. */
  readonly ownerDecisions: readonly OwnerDecision[]
}

export interface ManifestType {
  readonly type: JobSourceType
  readonly provider: string
  readonly disposition: DispositionDefinition
  readonly fixtures: readonly FixtureRecord[]
  readonly permission: Permission | null
  /**
   * The terms URL and the date it was read. No hash of its own: the provenance file that states
   * them IS the hashed reference (`provenanceSha256` on each fixture record), so a hash here would
   * be a second copy of one fact.
   */
  readonly policyRefs: readonly {
    readonly termsUrl: string
    readonly termsCheckedAt: string | null
  }[]
  readonly auth: AuthRequirement
  readonly attribution: Attribution
  readonly endpointVariant: string
  readonly scopeKind: ScopeKind
  /** Requests one scheduled run may send: the multiplier the quota arithmetic needs. */
  readonly requestsPerRun: number
  readonly detailMode: DetailMode
  readonly detailPerRun: number | null
  readonly quota: QuotaDeclaration | null
  readonly minIntervalHoursFloor: number
  readonly banScope: BanScope
  readonly hostRate: HostRate | null
  readonly hostRequestBudget: HostRequestBudget | null
  readonly status: { readonly symbol: string; readonly value: StatusConstant } | null
  readonly blockers: readonly Blocker[]
  readonly deadlines: readonly PolicyDeadline[]
  readonly ownerDecisions: readonly OwnerDecision[]
  /** True when EVERY fixture is a real capture; a source with no fixture at all is not verified. */
  readonly payloadVerified: boolean
}

export interface Manifest {
  readonly types: readonly ManifestType[]
  readonly entries: readonly ManifestEntry[]
}

export interface BuildInput {
  readonly definitions: readonly TypeDefinition[]
  /** Validation only. This is NOT a registry and nothing in the pipeline may import it. */
  readonly adapters: ReadonlyMap<
    JobSourceType,
    Pick<ReportingJobSourceProvider, 'type' | 'parseConfig'>
  >
  readonly fixtureRoot: string
}

// ---------------------------------------------------------------------------
// Readiness at a clock
// ---------------------------------------------------------------------------

export interface Readiness {
  readonly status: ReadinessStatus
  readonly blockers: readonly Blocker[]
}
