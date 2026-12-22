import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { jobSourceTypeSchema, type JobMeterWindow, type JobSourceType } from '@crm/shared'
import { provenanceSchema, type Provenance } from '../../test/fixture-provenance'
import { ownershipCountOf, ownershipEvidenceOf } from './manifest.ownership'
import {
  MAX_FLOOR_HOURS,
  hostRateProblem,
  hostRequestBudgetProblem,
  isValidHostKey,
} from './manifest.hosts'
import { hasKeyedCredential } from '../quota-credentials'
import { isWellFormedDecision, liftsProhibited, liftsUnclear } from './owner-decisions'
import {
  UNSCHEDULED_TYPES,
  attemptsIn,
  attemptsPerDay,
  fetchProfileProblem,
} from './manifest.fetch-profile'
import type { FetchProfile } from '../scheduling/next-slot'
import {
  ManifestError,
  PERMISSION_STRENGTH,
  READY_PERMISSIONS,
  OWNERSHIP_STRENGTH,
  isReporting,
} from './manifest.types'
import type {
  Permission,
  Blocker,
  QuotaDeclaration,
  SeedMeterDeclaration,
  DispositionDefinition,
  EntryDefinition,
  TypeDefinition,
  EvidenceKind,
  FixtureRecord,
  OwnershipRecord,
  ManifestEntry,
  ManifestType,
  Manifest,
  BuildInput,
  Readiness,
} from './manifest.types'

export {
  ManifestError,
  PERMISSION_STRENGTH,
  READY_PERMISSIONS,
  isReporting,
} from './manifest.types'
export type {
  ManifestErrorCode,
  PolicyDeadline,
  QuotaDeclaration,
  EntryDefinition,
  TypeDefinition,
  Manifest,
  BuildInput,
  Readiness,
} from './manifest.types'

export type { OwnershipCount, OwnershipEvidence } from './manifest.ownership'
export { ownershipCountOf, ownershipEvidenceOf } from './manifest.ownership'

/** Checks and builds the source manifest. What a manifest is: the top of `manifest.types.ts`. */

// ---------------------------------------------------------------------------
// Provenance reading
// ---------------------------------------------------------------------------

/** sha256 of zero bytes: a provenance file that says no byte was received. Pinned against `createHash` in the spec. */
export const SHA256_OF_NOTHING = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const EPOCH = '1970-01-01T00:00:00.000Z'

/**
 * A provenance file can say "nothing was captured" (`__fixtures__/README.md`, "A unit example").
 * ANY of the markers makes it a sentinel, deliberately the OR and not the AND: an epoch with a real
 * looking status, or a real timestamp with the empty hash, is a file somebody half-edited, and a
 * half-edited file must not read as a capture. Flipping a sentinel therefore means flipping all of
 * them, which is also what a real capture replacing it looks like.
 */
export function evidenceKindOf(p: Provenance): EvidenceKind {
  const sentinel =
    p.fetchedAt === EPOCH ||
    p.termsCheckedAt === EPOCH ||
    p.httpStatus === 0 ||
    p.rawSha256 === SHA256_OF_NOTHING ||
    p.notes.startsWith('SENTINEL:') ||
    p.trimmedBy.startsWith('none: written by hand')
  return sentinel ? 'SENTINEL' : 'CAPTURE'
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const isProvenance = (f: string): boolean => f.endsWith('.provenance.json')
/** The provenance name strips the LAST extension only: `terms.html.txt` -> `terms.html`. */
const stemOf = (file: string): string => file.slice(0, file.lastIndexOf('.'))

function readFixtureDir(root: string, dir: string): FixtureRecord[] {
  const path = join(root, dir)
  if (!existsSync(path))
    throw new ManifestError('FIXTURE_DIR_MISSING', `${dir} is not under the fixture root`)
  const names = readdirSync(path)
  const records: FixtureRecord[] = []
  // Stryker disable next-line MethodExpression: `.sort()` makes the record order independent of the directory listing order; a filesystem that already lists sorted (macOS, most CI images) makes the mutant unobservable, and no test can choose the listing order of a real directory
  for (const file of names.filter((n) => !isProvenance(n)).sort()) {
    const provenanceFile = `${stemOf(file)}.provenance.json`
    if (!names.includes(provenanceFile)) {
      throw new ManifestError('FIXTURE_MISSING', `${dir}/${file} has no ${provenanceFile}`)
    }
    const provenanceBytes = readFileSync(join(path, provenanceFile))
    const parsed = provenanceSchema.safeParse(JSON.parse(provenanceBytes.toString('utf8')))
    if (!parsed.success) {
      throw new ManifestError(
        'PROVENANCE_INVALID',
        `${dir}/${provenanceFile}: ${parsed.error.message}`,
      )
    }
    const p = parsed.data
    const fileSha256 = sha256(readFileSync(join(path, file)))
    if (fileSha256 !== p.fileSha256) {
      throw new ManifestError(
        'HASH_MISMATCH',
        `${dir}/${file}: committed bytes hash to ${fileSha256}, provenance says ${p.fileSha256}`,
      )
    }
    const evidence = evidenceKindOf(p)
    records.push({
      path: `${dir}/${file}`,
      file,
      provenanceFile,
      fileSha256,
      provenanceSha256: sha256(provenanceBytes),
      permission: p.permission,
      evidence,
      termsUrl: p.termsUrl,
      // The epoch is "never", not a date: the terms were not read.
      termsCheckedAt: p.termsCheckedAt === EPOCH ? null : p.termsCheckedAt,
      httpStatus: p.httpStatus,
      notes: p.notes,
    })
  }
  for (const n of names.filter(isProvenance)) {
    if (!records.some((r) => r.provenanceFile === n)) {
      throw new ManifestError('FIXTURE_MISSING', `${dir}/${n} has no fixture beside it`)
    }
  }
  return records
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,99}$/
const UNBROKEN_RUN = /[a-z0-9]{24}/
export const READINESS_REASON_MAX_CHARS = 500
const MONTH_HOURS = 30 * 24

/** Canonical JSON (keys sorted at every depth): two configs equal as jsonb are equal here. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

const weakest = <T>(order: readonly T[], values: readonly T[]): T | undefined =>
  order.find((o) => values.includes(o))

/**
 * `unclearLifted`: an owner decision accepts the risk of an `UNCLEAR` source. It lifts that one code.
 * `prohibitedLifted`: an `ACCEPT_PROHIBITED_RISK` decision accepts the risk of collecting against
 * terms that forbid it. It lifts that one code. `KEY_REQUIRED` is emitted whatever was decided.
 */
function permissionBlockers(
  permissions: readonly Permission[],
  unclearLifted: boolean,
  prohibitedLifted: boolean,
): Blocker[] {
  const out: Blocker[] = []
  if (permissions.includes('PROHIBITED') && !prohibitedLifted) {
    out.push({ code: 'PERMISSION_PROHIBITED', detail: 'a fixture records permission PROHIBITED' })
  }
  if (permissions.includes('UNCLEAR') && !unclearLifted) {
    out.push({ code: 'PERMISSION_UNCLEAR', detail: 'a fixture records permission UNCLEAR' })
  }
  if (permissions.includes('KEY_REQUIRED')) {
    out.push({ code: 'KEY_REQUIRED', detail: 'a fixture records permission KEY_REQUIRED' })
  }
  return out
}

function checkId(id: string): void {
  if (!ID_PATTERN.test(id) || UNBROKEN_RUN.test(id)) {
    throw new ManifestError(
      'ID_FORMAT',
      `${JSON.stringify(id)} must match ${ID_PATTERN} and contain no unbroken run of 24 lowercase alphanumerics`,
    )
  }
}

function reconcileStatus(
  def: TypeDefinition,
  permission: Permission | null,
  unclearLifted: boolean,
  prohibitedLifted: boolean,
): Blocker[] {
  if (def.status === undefined) return []
  const { symbol, value } = def.status
  if (permission === null) {
    throw new ManifestError(
      'STATUS_CONSTANT_DISAGREES',
      `${symbol} exists but ${def.type} has no fixture to reconcile it with`,
    )
  }
  // The permission FIELDS must agree: neither is allowed to win. The `blocked` flag may only
  // tighten (Arbeitnow is permitted and blocked at once), never loosen what the provenance says.
  if (value.permission !== permission) {
    throw new ManifestError(
      'STATUS_CONSTANT_DISAGREES',
      `${symbol}.permission is ${value.permission} but the provenance of ${def.type} says ${permission}`,
    )
  }
  // `UNCLEAR` and `PROHIBITED` are the non-ready permissions an owner decision can make runnable,
  // each only by its own decision kind.
  const readyByDecision =
    (permission === 'UNCLEAR' && unclearLifted) || (permission === 'PROHIBITED' && prohibitedLifted)
  // `KEY_REQUIRED` stays a blocker of the manifest, and the runtime lifts it only for a type whose
  // credential it can read (`keyProvisioned`), so only such a type may say "not blocked".
  const known = jobSourceTypeSchema.safeParse(def.type)
  const keyGated = permission === 'KEY_REQUIRED' && known.success && hasKeyedCredential(known.data)
  if (!value.blocked && !READY_PERMISSIONS.has(permission) && !readyByDecision && !keyGated) {
    throw new ManifestError(
      'STATUS_CONSTANT_DISAGREES',
      `${symbol}.blocked is false but the provenance permission ${permission} is not a ready one`,
    )
  }
  return value.blocked ? [{ code: 'STATUS_CONSTANT_BLOCKED', detail: value.reason }] : []
}

function checkAuth(def: TypeDefinition, permissions: readonly Permission[]): void {
  const keyed = permissions.includes('KEY_REQUIRED')
  if (keyed !== (def.auth === 'API_KEY')) {
    throw new ManifestError(
      'AUTH_DISAGREES',
      `${def.type}: auth ${def.auth} against provenance permissions ${permissions.join(',') || 'none'}`,
    )
  }
  const deadlineAuth = def.deadlines?.some((d) => d.kind === 'AUTH_REQUIRED_FROM') === true
  if (deadlineAuth !== (def.auth === 'EMPLOYER_TOKEN_FROM_DEADLINE')) {
    throw new ManifestError(
      'DEADLINE_DISAGREES',
      `${def.type}: auth ${def.auth} does not match its AUTH_REQUIRED_FROM deadline`,
    )
  }
}

const ATTRIBUTION_NOTE = /link back|credit\/link|clearly credit/i

function checkAttribution(def: TypeDefinition, fixtures: readonly FixtureRecord[]): void {
  const stated = fixtures.some((f) => ATTRIBUTION_NOTE.test(f.notes))
  if (def.attribution !== 'NONE_RECORDED' && !stated) {
    throw new ManifestError(
      'ATTRIBUTION_UNSUPPORTED',
      `${def.type} declares ${def.attribution} and no provenance note records an obligation`,
    )
  }
  if (def.attribution === 'NONE_RECORDED' && stated) {
    throw new ManifestError(
      'ATTRIBUTION_UNDECLARED',
      `${def.type} declares no attribution and a provenance note records one`,
    )
  }
}

/** A limit as a calendar-month total: a DAY figure over the longest month (31 days); MONTH as-is. */
function monthTotal(window: 'DAY' | 'MONTH', limit: number): number {
  return window === 'DAY' ? limit * 31 : limit
}

/**
 * A seeded cap must not renew less often than the provider limit it sits under (a MONTH cap under
 * a DAY limit could spend a month's budget in one day), and a LIFETIME limit is one-off: any
 * renewing cap outruns it. Otherwise the two are compared as 31-day totals.
 */
function seedExceedsProvider(
  m: SeedMeterDeclaration,
  window: JobMeterWindow,
  limit: number,
): boolean {
  if (window === 'LIFETIME') return true
  if (window === 'DAY' && m.window === 'MONTH') return true
  return monthTotal(m.window, m.limit) > monthTotal(window, limit)
}

function checkQuota(types: readonly ManifestType[], entries: readonly ManifestEntry[]): void {
  const accounts = new Map<string, QuotaDeclaration>()
  for (const t of types) {
    if (t.quota === null) continue
    const q = t.quota
    if ((q.limit === null) !== (q.window === null)) {
      throw new ManifestError(
        'QUOTA_INCONSISTENT',
        `${q.account}: limit and window are both set or both null`,
      )
    }
    if (q.limit !== null && (!Number.isInteger(q.limit) || q.limit < 0)) {
      throw new ManifestError(
        'QUOTA_INCONSISTENT',
        `${q.account}: limit ${q.limit} is not a non-negative integer`,
      )
    }
    const m = q.seedMeter
    // A seeded meter is our cap under the provider's: never above a published limit, a mismatched
    // window compared as 31-day totals; a longer-window seed or any seed under LIFETIME is refused.
    if (
      m !== undefined &&
      (!Number.isInteger(m.limit) ||
        m.limit <= 0 ||
        (q.window !== null && seedExceedsProvider(m, q.window, q.limit!)))
    ) {
      throw new ManifestError(
        'QUOTA_INCONSISTENT',
        `${q.account}: seeded meter limit ${m.limit} is not a positive integer within the provider limit`,
      )
    }
    const prior = accounts.get(q.account)
    // One account is one counter in one unit: a RECORD source and a REQUEST source on the same
    // account would be two different quantities summed (or, worse, one hidden from the other).
    if (prior !== undefined && canonicalJson(prior) !== canonicalJson(q)) {
      throw new ManifestError(
        'QUOTA_INCONSISTENT',
        `${q.account} is declared twice with different terms`,
      )
    }
    accounts.set(q.account, q)
  }
  // An account SHARED by several types must be declared on every one of them, identically; the
  // loop above already refuses differing terms. Now the arithmetic: what the schedule asks of an
  // account in a month, against the figure the PROVIDER publishes (never a sum of seed rows).
  for (const [account, q] of accounts) {
    const owners = types.filter((t) => t.quota?.account === account)
    // A MONTH window has a limit: the check above refuses one without.
    if (q.window !== 'MONTH') continue
    // Our seeded cap, when there is one, is the figure the schedule must fit (it is within q.limit).
    const limit =
      q.seedMeter === undefined ? q.limit! : monthTotal(q.seedMeter.window, q.seedMeter.limit)
    // The requests one run of each owning type sends; an entry of any other type is not this account's.
    const perRun = new Map(owners.map((o) => [o.type, o.requestsPerRun]))
    const perMonth = entries.reduce((sum, e) => {
      const n = perRun.get(e.type)
      return n === undefined ? sum : sum + attemptsIn(e.fetchProfile, MONTH_HOURS * 60) * n
    }, 0)
    if (q.unit === 'REQUEST' && perMonth > limit) {
      throw new ManifestError(
        'QUOTA_INCONSISTENT',
        `${account}: the schedule needs ${perMonth} requests a month against a limit of ${limit}`,
      )
    }
  }
}

/** Task 2.5 T8: a reporting type names its host scope, and a rate it declares is usable. */
function checkHostDeclaration(def: TypeDefinition): void {
  if (def.hostKey === undefined) {
    throw new ManifestError('HOST_KEY_MISSING', `${def.type} declares no hostKey`)
  }
  const floor = def.minIntervalHoursFloor ?? 0
  if (!Number.isInteger(floor) || floor < 0 || floor > MAX_FLOOR_HOURS) {
    throw new ManifestError(
      'CADENCE_INVALID',
      `${def.type}: minIntervalHoursFloor ${floor} is not an integer from 0 to ${MAX_FLOOR_HOURS}`,
    )
  }
  if (def.hostRequestBudget !== undefined) {
    const budgetProblem = hostRequestBudgetProblem(def.hostRequestBudget)
    if (budgetProblem !== null) {
      throw new ManifestError('HOST_REQUEST_BUDGET_INVALID', `${def.type}: ${budgetProblem}`)
    }
  }
  if (def.hostRate === undefined) return
  const problem = hostRateProblem(def.hostRate, def.requestsPerRun ?? 1)
  if (problem !== null) throw new ManifestError('HOST_RATE_INVALID', `${def.type}: ${problem}`)
}

/** The most details one run may claim. A bound on a typo, not a measured limit. */
const MAX_DETAIL_PER_RUN = 100

/**
 * ADR 6a: a declared `detailPerRun` is a usable whole number, and an ON_DEMAND type must declare
 * one. An IN_LIST type may still carry it (Greenhouse does until U10 flips its mode, so that the
 * rollback is the one `detailMode` line).
 */
function checkDetail(def: TypeDefinition): void {
  const perRun = def.detailPerRun
  const missing = perRun === undefined && def.detailMode === 'ON_DEMAND'
  const malformed =
    perRun !== undefined && (!Number.isInteger(perRun) || perRun < 1 || perRun > MAX_DETAIL_PER_RUN)
  if (missing || malformed) {
    throw new ManifestError(
      'DETAIL_INVALID',
      `${def.type}: detailPerRun must be an integer from 1 to ${MAX_DETAIL_PER_RUN}`,
    )
  }
}

const isUnscheduled = (type: string): boolean =>
  (UNSCHEDULED_TYPES as readonly string[]).includes(type)

/**
 * U1b: the entry's fetch profile, resolved (the entry's own, else the type's default) and checked
 * against section 1 of the source fetch strategy ADR: a valid shape, an IANA Area/Location zone, no
 * gap under the provider floor, `null` exactly for the owner's `UNSCHEDULED_TYPES`, and a schedule
 * that fits the entry's own budget.
 */
function fetchProfileOf(def: TypeDefinition, e: EntryDefinition): FetchProfile | null {
  const profile = e.fetchProfile !== undefined ? e.fetchProfile : def.fetchProfile
  const unscheduled = isUnscheduled(def.type)
  if (profile === undefined || (profile === null) !== unscheduled) {
    const want = unscheduled
      ? 'an unscheduled type (owner, Q8) takes a null profile'
      : 'needs a fetch profile'
    throw new ManifestError('FETCH_PROFILE_INVALID', `${e.id}: ${want}`)
  }
  if (profile === null) return null
  const problem = fetchProfileProblem(profile, def.minIntervalHoursFloor ?? 0)
  if (problem !== null) throw new ManifestError(problem.code, `${e.id}: ${problem.message}`)
  if (e.budget !== undefined) {
    // The schedule has to fit the entry's OWN budget in the window the budget is counted over.
    const unit = e.budget.window === 'DAY' ? 'day' : 'month'
    const runs = attemptsIn(profile, (e.budget.window === 'DAY' ? 24 : MONTH_HOURS) * 60)
    if (runs > e.budget.limit) {
      throw new ManifestError(
        'CADENCE_INVALID',
        `${e.id}: ${runs} scheduled runs a ${unit} exceed its own budget of ${e.budget.limit}`,
      )
    }
  }
  return profile
}

/** A host's daily rate (Remotive: 4) holds against every scheduled attempt of the type's entries. */
function checkHostDay(def: TypeDefinition, profiles: readonly (FetchProfile | null)[]): void {
  const perDay = def.hostRate?.perDay ?? Number.POSITIVE_INFINITY
  const attempts = profiles.reduce((n, p) => n + attemptsPerDay(p), 0)
  if (attempts > perDay) {
    throw new ManifestError(
      'HOST_RATE_INVALID',
      `${def.type}: ${attempts} scheduled attempts a day exceed the host's ${perDay}`,
    )
  }
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function ownershipOf(
  def: TypeDefinition,
  e: EntryDefinition,
  fixtures: readonly FixtureRecord[],
): OwnershipRecord | null {
  if (e.ownership === undefined) return null
  const named = e.ownership.fixtures.map((name) => {
    const f = fixtures.find((x) => x.file === name)
    if (f === undefined)
      throw new ManifestError(
        'FIXTURE_MISSING',
        `${e.id}: ownership fixture ${name} is not under ${def.fixtureDir}`,
      )
    return f
  })
  const tokens = named.map((f) => {
    const token = ownershipEvidenceOf(f.notes)
    if (token === null)
      throw new ManifestError('EVIDENCE_TOKEN_MISSING', `${f.path} carries no EVIDENCE: token`)
    return token
  })
  const strength = [...OWNERSHIP_STRENGTH].reverse().find((s) => tokens.includes(s))!
  const claimedName = new RegExp(
    `(?<![a-z0-9])${escapeRegExp(e.ownership.name.toLowerCase())}(?![a-z0-9])`,
  )
  if (!named.some((f) => claimedName.test(f.notes.toLowerCase()))) {
    throw new ManifestError(
      'OWNER_NOT_IN_EVIDENCE',
      `${e.id}: "${e.ownership.name}" appears in none of its fixtures' notes`,
    )
  }
  // A host boundary: `stripe.com` is in `api.stripe.com` but not in `notstripe.com` or `stripe.com.evil.io`.
  const claimedHost =
    e.ownership.domain === null
      ? null
      : new RegExp(`(?<![a-z0-9-])${escapeRegExp(e.ownership.domain)}(?![a-z0-9-]|\\.[a-z0-9])`)
  if (claimedHost !== null && !named.some((f) => claimedHost.test(f.notes))) {
    throw new ManifestError(
      'OWNER_NOT_IN_EVIDENCE',
      `${e.id}: domain ${e.ownership.domain} appears in none of its fixtures' notes`,
    )
  }
  const first = named[0]!
  return {
    claimedName: e.ownership.name,
    claimedDomain: e.ownership.domain,
    strength,
    verified: strength === 'PAYLOAD_FIELD' || strength === 'TEXT_FULL',
    count: ownershipCountOf(first.notes),
    fixtures: e.ownership.fixtures,
  }
}

/** The sentence an ATS config carries as `employer.evidence`, built from what was read. */
export function employerEvidenceText(o: OwnershipRecord): string {
  const count = o.count === null ? '' : ` (${o.count.matched} of ${o.count.total})`
  return `${o.strength}${count}`
}

export function buildManifest(input: BuildInput): Manifest {
  const known = new Set<string>(jobSourceTypeSchema.options)
  const seenTypes = new Set<string>()
  const types: ManifestType[] = []
  const entries: ManifestEntry[] = []
  const ids = new Set<string>()
  const configKeys = new Set<string>()

  for (const def of input.definitions) {
    if (!known.has(def.type))
      throw new ManifestError('UNKNOWN_PROVIDER', `${def.type} is not a JobSourceType`)
    if (seenTypes.has(def.type))
      throw new ManifestError('DUPLICATE_DISPOSITION', `${def.type} has two dispositions`)
    seenTypes.add(def.type)
    const type = def.type as JobSourceType

    const reporting = isReporting(def.disposition)
    const adapter = input.adapters.get(type)
    if (reporting) {
      if (adapter === undefined) {
        throw new ManifestError(
          'NO_ADAPTER',
          `${type} is declared implemented and no adapter was supplied`,
        )
      }
      if (adapter.type !== type) {
        throw new ManifestError(
          'UNKNOWN_PROVIDER',
          `the adapter supplied for ${type} says it is ${adapter.type}`,
        )
      }
    }
    if (!reporting && def.entries.length > 0) {
      throw new ManifestError(
        'NO_ADAPTER',
        `${type} is not implemented on the reporting contract and cannot carry entries`,
      )
    }

    const fixtures =
      def.fixtureDir === undefined ? [] : readFixtureDir(input.fixtureRoot, def.fixtureDir)
    const permissions = [...new Set(fixtures.map((f) => f.permission))]
    const permission = weakest(PERMISSION_STRENGTH, permissions) ?? null
    checkAuth(def, permissions)
    checkAttribution(def, fixtures)
    if (reporting) checkHostDeclaration(def)
    checkDetail(def)

    const ownerDecisions = def.ownerDecisions ?? []
    for (const d of ownerDecisions) {
      if (!isWellFormedDecision(d)) {
        throw new ManifestError(
          'OWNER_DECISION_INVALID',
          `${def.type}: an owner decision needs an ISO date, an endpoint variant, a scope and a reference`,
        )
      }
    }
    const unclearLifted = liftsUnclear(ownerDecisions, def.endpointVariant)
    const prohibitedLifted = liftsProhibited(ownerDecisions, def.endpointVariant)

    // Declared names only; none declared means the type asks for no payload capture.
    const payloadFixtures = def.payloadFixtures ?? []
    const apiPayloadCaptured =
      payloadFixtures.length === 0 ||
      payloadFixtures.some((name) =>
        fixtures.some((f) => f.file === name && f.evidence === 'CAPTURE'),
      )

    const blockers: Blocker[] = []
    if (def.disposition.kind === 'BLOCKED') {
      blockers.push({ code: 'NO_ADAPTER', detail: def.disposition.reason })
    }
    if (reporting) {
      blockers.push(...permissionBlockers(permissions, unclearLifted, prohibitedLifted))
      // Vacuously true for a source with no fixture at all: it has no capture either.
      if (fixtures.every((f) => f.evidence === 'SENTINEL')) {
        blockers.push({
          code: 'NO_CAPTURE',
          detail:
            fixtures.length === 0
              ? 'no fixture was committed'
              : 'every fixture is a hand-written unit example',
        })
      }
      if (!apiPayloadCaptured) {
        blockers.push({
          code: 'NO_API_CAPTURE',
          detail: `none of ${payloadFixtures.join(', ')} is a real capture of the API payload`,
        })
      }
      blockers.push(...reconcileStatus(def, permission, unclearLifted, prohibitedLifted))
    }
    const reason = blockers.map((b) => `${b.code}: ${b.detail}`).join('; ')
    if (reason.length > READINESS_REASON_MAX_CHARS) {
      throw new ManifestError(
        'REASON_TOO_LONG',
        `${type}: readiness reason is ${reason.length} characters`,
      )
    }

    const policyRefs = [
      ...new Map(
        fixtures.map((f) => [
          `${f.termsUrl}|${f.termsCheckedAt}`,
          { termsUrl: f.termsUrl, termsCheckedAt: f.termsCheckedAt },
        ]),
      ).values(),
    ]
    types.push({
      type,
      provider: def.provider,
      disposition: def.disposition,
      fixtures,
      permission,
      policyRefs,
      auth: def.auth,
      attribution: def.attribution,
      endpointVariant: def.endpointVariant,
      scopeKind: def.scopeKind,
      requestsPerRun: def.requestsPerRun ?? 1,
      detailMode: def.detailMode ?? 'IN_LIST',
      detailPerRun: def.detailPerRun ?? null,
      quota: def.quota ?? null,
      minIntervalHoursFloor: def.minIntervalHoursFloor ?? 0,
      banScope: def.banScope ?? 'HOST',
      hostRate: def.hostRate ?? null,
      hostRequestBudget: def.hostRequestBudget ?? null,
      status: def.status ?? null,
      blockers,
      deadlines: def.deadlines ?? [],
      ownerDecisions,
      payloadVerified:
        apiPayloadCaptured &&
        fixtures.length > 0 &&
        fixtures.every((f) => f.evidence === 'CAPTURE'),
    })

    // A type with no entries still states its default: it is what an entry would get.
    if (def.fetchProfile !== undefined && (def.fetchProfile === null) !== isUnscheduled(type)) {
      throw new ManifestError('FETCH_PROFILE_INVALID', `${type}: its default profile`)
    }
    const profiles: (FetchProfile | null)[] = []
    for (const e of def.entries) {
      checkId(e.id)
      if (ids.has(e.id)) throw new ManifestError('DUPLICATE_ID', `${e.id} is declared twice`)
      ids.add(e.id)
      const fetchProfile = fetchProfileOf(def, e)
      profiles.push(fetchProfile)
      const ownership = ownershipOf(def, e, fixtures)
      const config: Record<string, unknown> = { ...e.config }
      if (ownership !== null) {
        config['employer'] = {
          name: ownership.claimedName,
          domain: ownership.claimedDomain,
          evidence: employerEvidenceText(ownership),
        }
      }
      if ('configVersion' in config || 'namespace' in config) {
        throw new ManifestError(
          'CONFIG_SHAPE',
          `${e.id}: config stores neither configVersion (a column) nor namespace (derived)`,
        )
      }
      const key = `${type}|${canonicalJson(config)}`
      if (configKeys.has(key))
        throw new ManifestError(
          'DUPLICATE_CONFIG',
          `${e.id} repeats another entry's (type, config)`,
        )
      configKeys.add(key)
      const configVersion = e.configVersion ?? 1
      let parsed: { namespace: string } & Record<string, unknown>
      try {
        // The adapter's OWN instance method, on the config as the adapter will receive it.
        parsed = adapter!.parseConfig({ ...config, configVersion }) as unknown as typeof parsed
      } catch (err) {
        throw new ManifestError(
          'CONFIG_REJECTED',
          `${e.id}: ${(err as Error).message.slice(0, 300)}`,
        )
      }
      const namespace = parsed.namespace
      // A reporting type always declares `hostKey` (checkHostDeclaration above).
      const hostKey = def.hostKey!(parsed)
      if (!isValidHostKey(hostKey)) {
        throw new ManifestError(
          'HOST_KEY_INVALID',
          `${e.id}: host key ${JSON.stringify(hostKey)} is not a lowercase host name`,
        )
      }
      entries.push({
        id: e.id,
        type,
        config,
        configVersion,
        manifestVersion: 1,
        policyVersion: 1,
        namespace,
        hostKey,
        legacySeed: e.legacySeed === true,
        fetchProfile,
        budget: e.budget ?? null,
        ownership,
        verifiedEmployer:
          ownership !== null && ownership.verified
            ? { name: ownership.claimedName, domain: ownership.claimedDomain }
            : null,
        blockers:
          e.awaitingEvidence === true
            ? [
                ...blockers,
                {
                  code: 'NO_BOARD_EVIDENCE',
                  detail:
                    'no capture of this board is committed; its first request is a supervised smoke',
                },
              ]
            : blockers,
        deadlines: def.deadlines ?? [],
        ownerDecisions,
      })
    }
    checkHostDay(def, profiles)
  }

  for (const t of jobSourceTypeSchema.options) {
    if (!seenTypes.has(t)) throw new ManifestError('MISSING_DISPOSITION', `${t} has no disposition`)
  }
  checkQuota(types, entries)
  return { types, entries }
}

/**
 * Readiness of a type or an entry at `now`. `>=` on purpose, mirroring the adapter: Recruitee's own
 * test pins "exactly at the deadline" as already refused, and a manifest that said "ready" for one
 * more millisecond than the adapter would be the disagreement this exists to prevent.
 */
export function readinessAt(
  subject: Pick<ManifestType | ManifestEntry, 'blockers' | 'deadlines'> & {
    disposition?: DispositionDefinition
  },
  now: Date,
): Readiness {
  if (subject.disposition?.kind === 'IMPLEMENTED' && subject.disposition.contract === 'LEGACY') {
    return { status: 'LEGACY', blockers: [] }
  }
  const timed: Blocker[] = subject.deadlines
    .filter((d) => now.getTime() >= d.at.getTime())
    .map((d) =>
      d.kind === 'AUTH_REQUIRED_FROM'
        ? {
            code: 'AUTH_DEADLINE_PASSED' as const,
            detail: `credentials the collector cannot hold are required from ${d.at.toISOString()} (${d.symbol})`,
          }
        : {
            code: 'POLICY_EXPIRED' as const,
            detail: `the policy lapsed at ${d.at.toISOString()} (${d.symbol})`,
          },
    )
  const blockers = [...subject.blockers, ...timed]
  return { status: blockers.length === 0 ? 'CANDIDATE' : 'BLOCKED', blockers }
}

export const readinessReason = (r: Readiness): string | null =>
  r.blockers.length === 0 ? null : r.blockers.map((b) => `${b.code}: ${b.detail}`).join('; ')
