import { findMatchingExclusion, type FilterablePosting } from '../filtering'
import { classifyLayer1, RULE_VERSION, type Dimension, type Layer1Result } from './layer1'
import { rankScore } from './rank'
import {
  forViewer,
  matchTech,
  type SeniorTechProfile,
  type TechMatchReady,
  type TechMatchView,
} from './tech-match'
import {
  EVALUATE_RULE_VERSION,
  type BatchEntry,
  type CanonicalRevision,
  type EvaluateInput,
  type EvaluationAudit,
  type EvaluationResult,
  type EvaluationStage,
  type Excluded,
  type ExcludedEntry,
  type InvalidInputCode,
  type Reason,
  type ScopeProjection,
  type TraceEntry,
  type UnavailableInput,
  type Viewer,
} from './evaluate.types'
import type { RoleStatus } from '../store/opportunity-roles'

export * from './evaluate.types'

/**
 * `evaluate` (Task 4.4): composes layer 1, exclusions, tech match and rank into one pure,
 * synchronous verdict per canonical revision. No I/O, no clock (the evaluation time is an input),
 * no network or model.
 *
 * Order, recorded in `trace`: REVISION, CLASSIFICATION, GLOBAL_RESTRICTIONS, SCOPED_RESTRICTIONS,
 * SKILL_SIGNALS, PROJECTIONS, SCORE (LEAD only). A hard negative (closed or expired posting, a
 * layer-1 REJECT, a matching exclusion) ends the evaluation EXCLUDED at its own stage; later
 * unknowns cannot reopen it. Entity resolution is upstream, so the roster cannot change a
 * classification.
 *
 * VISIBILITY. HR sees an item only through the projection of their OWN team, which exists only
 * when a senior of that team matches by role (LEAD). A vacancy whose roles are not known
 * (`PENDING` / `UNCLEAR` / `NON_IT`) is EXCLUDED at opportunity level, so nobody sees it through a
 * projection. ADMIN reads `STUDIO`.
 *
 * COUNTS. A projection's `matchCount` is the number of seniors of THAT scope who match, taken
 * from the viewer-shaped `forViewer` result, so it is scoped by construction. Since `eval.3` it is
 * not a rank input: a scope ranks by its best senior's Jev fit (`projectScope`).
 */

const AVAILABILITIES: ReadonlySet<string> = new Set(['OPEN', 'CLOSED', 'EXPIRED', 'UNKNOWN'])
const CLOSED: ReadonlySet<string> = new Set(['CLOSED', 'EXPIRED'])

const reason = (
  code: string,
  evidence: [string, ...string[]],
  ruleVersion: string = EVALUATE_RULE_VERSION,
): Reason => ({ code, evidence, ruleVersion })

/** Code-unit order, the same on every machine. */
const sorted = (items: readonly string[]) => [...items].sort()

const isValidDate = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime())

/** Order-insensitive normal form of a JSON value: sorting the serialised items needs no comparator. */
const inCanonicalOrder = <T>(items: readonly T[]): T[] =>
  items
    .map((item) => JSON.stringify(item))
    .sort()
    .map((json) => JSON.parse(json) as T)

export function invalidRevision(revision: CanonicalRevision | null): InvalidInputCode | null {
  if (revision === null || revision === undefined) return 'MISSING_REVISION'
  const text = (v: unknown) => typeof v === 'string' && v !== ''
  const wellFormed =
    text(revision.opportunityId) &&
    text(revision.revisionId) &&
    typeof revision.companyName === 'string' &&
    typeof revision.fields?.title === 'string' &&
    Array.isArray(revision.fields.tags) &&
    AVAILABILITIES.has(revision.availability) &&
    isValidDate(revision.firstSeenAt)
  return wellFormed ? null : 'INVALID_REVISION'
}

/** The dimension's value and every piece of evidence it rests on. */
function dimensionEvidence(name: string, dimension: Dimension<unknown>): [string, ...string[]] {
  return [
    `${name}=${JSON.stringify(dimension.value)}`,
    ...dimension.evidence.map((e) => `${e.source}:${e.field}:${e.code}:${e.excerpt}`),
  ]
}

function layer1Rejections(layer1: Layer1Result): Reason[] {
  const dimensions = layer1 as unknown as Record<string, Dimension<unknown>>
  return layer1.rejectedBy.map((name) =>
    reason(
      'LAYER1_REJECT',
      dimensionEvidence(name, dimensions[name] as Dimension<unknown>),
      layer1.ruleVersion,
    ),
  )
}

function excludedBy(
  base: Omit<Excluded, 'kind' | 'reasons' | 'trace' | 'audit'>,
  trace: TraceEntry[],
  entry: ExcludedEntry,
  audit: Omit<EvaluationAudit, 'excluded'> = { noTeamAccess: [], ignoredExclusionIds: [] },
): Excluded {
  return {
    kind: 'EXCLUDED',
    ...base,
    reasons: entry.reasons,
    trace,
    audit: { ...audit, excluded: [entry] },
  }
}

const teamKey = (teamId: string) => `TEAM:${teamId}`
const seniorKey = (seniorId: string) => `SENIOR:${seniorId}`

interface Scope {
  key: string
  view: TechMatchView
}

/**
 * Scopes in `scope`-key order by construction: `SENIOR:` < `STUDIO` < `TEAM:` (E < T), seniors
 * and teams each ascending. Team membership comes from the MATCHABLE seniors only, so an
 * excluded senior can never create a team scope.
 */
function buildScopes(
  tech: TechMatchReady,
  profiles: readonly SeniorTechProfile[],
): { seniors: Scope[]; studio: Scope; teams: Scope[] } {
  const view = (ids: readonly string[]) => forViewer(tech, { visibleSeniorIds: ids })
  const teamsOf = new Map(profiles.map((p) => [p.seniorId, p.teamIds]))
  const members = new Map<string, string[]>()
  for (const seniorId of tech.matchableSeniorIds) {
    for (const teamId of teamsOf.get(seniorId) as readonly string[]) {
      const list = members.get(teamId)
      if (list) list.push(seniorId)
      else members.set(teamId, [seniorId])
    }
  }
  return {
    seniors: tech.matchableSeniorIds.map((id) => ({ key: seniorKey(id), view: view([id]) })),
    studio: { key: 'STUDIO', view: view(tech.matchableSeniorIds) },
    teams: [...members.keys()].sort().map((teamId) => ({
      key: teamKey(teamId),
      view: view(members.get(teamId) as string[]),
    })),
  }
}

interface ProjectionContext {
  layer1: Layer1Result
  revision: CanonicalRevision
  evaluationTime: Date
  relevance: Readonly<Record<string, number>>
}

/**
 * LEAD when any senior of the scope covers a vacancy role; otherwise no projection. There is no
 * TRIAGE since `eval.2`: a vacancy that reaches the scopes always has a role (the CLASSIFICATION
 * gate excluded the rest), so "the stack is unknown" no longer exists.
 *
 * Score (`eval.3`): every matched senior is ranked with their own Jev fit (ungraded = neutral) and
 * the scope takes the max; the first senior in order wins a tie. A count of matches is not a
 * signal any more. `rankWarnings` are date-based, so identical across the scope's seniors.
 */
function projectScope(scope: Scope, ctx: ProjectionContext): ScopeProjection | null {
  const matched = scope.view.seniors.filter((s) => s.matchedRoles.length > 0)
  if (matched.length === 0) return null
  const roles = new Set(
    matched
      .flatMap((s) => s.matchedRoles)
      .map((m) => (m.widened ? `ROLE:${m.role}:WIDENED` : `ROLE:${m.role}`)),
  )
  let best: { fit: number | null; rank: ReturnType<typeof rankScore> } | null = null
  for (const senior of matched) {
    const fit = ctx.relevance[senior.seniorId] ?? null
    const rank = rankScore({
      evaluationTime: ctx.evaluationTime,
      trustedPublishedAt: ctx.revision.trustedPublishedAt,
      firstSeenAt: ctx.revision.firstSeenAt,
      firstSeenKind: ctx.revision.firstSeenKind,
      fit,
      unknownSeniority: ctx.layer1.seniority.value === 'UNKNOWN',
      unknownStack: false,
      unknownRemote: ctx.layer1.workplace.value === 'UNKNOWN',
    })
    if (best === null || rank.score > best.rank.score) best = { fit, rank }
  }
  const { fit, rank } = best as NonNullable<typeof best>
  return {
    scope: scope.key,
    tech: scope.view,
    matchCount: matched.length,
    status: 'LEAD',
    score: rank.score,
    fit,
    rankWarnings: rank.warnings,
    reasons: [reason('ROLE_MATCH', sorted([...roles]) as [string, ...string[]])],
  }
}

/** Opportunity-level CLASSIFICATION reason for a vacancy whose roles are not known. */
const ROLE_GATE: Readonly<Record<RoleStatus, string | undefined>> = {
  RULE: undefined,
  AI: undefined,
  PENDING: 'ROLE_PENDING',
  UNCLEAR: 'ROLE_UNCLEAR',
  NON_IT: 'NON_IT',
  OUT_OF_SCOPE: 'ROLE_OUT_OF_SCOPE',
}

/**
 * What an exclusion is matched against. The queue's submit check reads it from here too, so the
 * two cannot disagree on the source type and URL that the DOU slug alias is derived from.
 */
export function exclusionPosting(revision: CanonicalRevision): FilterablePosting {
  return {
    companyName: revision.companyName,
    title: revision.fields.title,
    sourceType: revision.sourceType,
    url: revision.url,
  }
}

export function evaluate(input: EvaluateInput): EvaluationResult {
  const { recordKey } = input
  const code = !isValidDate(input.evaluationTime)
    ? 'INVALID_EVALUATION_TIME'
    : invalidRevision(input.revision)
  if (code !== null) return { kind: 'INVALID_INPUT', recordKey, code, trace: [] }
  // Validated above: `revision` is present and well formed.
  const revision = input.revision as CanonicalRevision

  const trace: TraceEntry[] = []
  const enter = (stage: EvaluationStage, ruleVersion: string = EVALUATE_RULE_VERSION) =>
    trace.push({ stage, ruleVersion })
  const base = {
    recordKey,
    opportunityId: revision.opportunityId,
    revisionId: revision.revisionId,
    evaluatedAt: input.evaluationTime.toISOString(),
  }
  enter('REVISION')

  // 2. Classification and availability.
  const layer1 = classifyLayer1(revision.fields, {
    ruleVersion: RULE_VERSION,
    evaluationTime: input.evaluationTime,
  })
  enter('CLASSIFICATION', layer1.ruleVersion)
  const excludedBase = {
    ...base,
    roleFamily: layer1.roleFamily.value,
    seniority: layer1.seniority.value,
  }
  const roleGate = ROLE_GATE[input.roles.status]
  const hard = [
    ...(CLOSED.has(revision.availability)
      ? [reason('AVAILABILITY_CLOSED', [`availability=${revision.availability}`])]
      : []),
    ...layer1Rejections(layer1),
    // A vacancy whose roles are not known is hidden from everyone (senior roles PR 4).
    ...(roleGate === undefined ? [] : [reason(roleGate, [`role_status=${input.roles.status}`])]),
  ]
  if (hard.length > 0) {
    return excludedBy(excludedBase, trace, {
      subject: 'OPPORTUNITY',
      stage: 'CLASSIFICATION',
      reasons: hard,
      inputs: {
        availability: revision.availability,
        rejectedBy: layer1.rejectedBy,
        roleStatus: input.roles.status,
      },
    })
  }

  // Inputs the caller could not load: retried, never filtered.
  const unavailable = sorted(input.unavailable) as UnavailableInput[]
  if (unavailable.length > 0) {
    return {
      kind: 'RETRYABLE',
      recordKey,
      code: 'INPUT_UNAVAILABLE',
      unavailable,
      readiness: [],
      trace,
    }
  }

  const exclusions = inCanonicalOrder(input.exclusions)
  const posting = exclusionPosting(revision)

  // 3. Studio-wide restrictions. Global COMPANY entries are unused by decision A1g (see tech-match).
  enter('GLOBAL_RESTRICTIONS')
  const globalHit = findMatchingExclusion(
    posting,
    exclusions.filter((e) => e.scope === 'GLOBAL' && e.kind === 'KEYWORD'),
  )
  if (globalHit) {
    return excludedBy(excludedBase, trace, {
      subject: 'OPPORTUNITY',
      stage: 'GLOBAL_RESTRICTIONS',
      reasons: [reason('GLOBAL_EXCLUSION', [`${globalHit.kind}:${globalHit.value}`])],
      inputs: { exclusion: globalHit },
    })
  }

  // 4 and 5. Per-senior restrictions, then skill signals: one call, recorded as two stages.
  enter('SCOPED_RESTRICTIONS')
  const profiles = inCanonicalOrder(
    input.profiles.map((p) => ({
      seniorId: p.seniorId,
      teamIds: sorted([...new Set(p.teamIds)]),
      roles: sorted(p.roles) as SeniorTechProfile['roles'],
      skills: p.skills,
    })),
  )
  const tech = matchTech({
    posting: { ...posting, body: revision.fields.descriptionMd, roles: input.roles.roles },
    rosterSeniorIds: sorted(input.rosterSeniorIds),
    profiles,
    exclusions,
  })
  if (tech.status === 'READINESS_ISSUE') {
    return {
      kind: 'RETRYABLE',
      recordKey,
      code: 'ROSTER_NOT_READY',
      unavailable: [],
      readiness: tech.issues,
      trace,
    }
  }
  // `tech.audit.excluded` follows the profile order, which is sorted by senior id.
  const excludedSeniors: ExcludedEntry[] = tech.audit.excluded.map((e) => ({
    subject: seniorKey(e.seniorId),
    stage: 'SCOPED_RESTRICTIONS',
    reasons: [
      reason('SENIOR_EXCLUSION', [`${e.exclusionScope}:${e.exclusionKind}:${e.exclusionId}`]),
    ],
    inputs: { ...e },
  }))
  // Per senior, stage CLASSIFICATION: a matchable senior whose roles cover no vacancy role.
  const vacancyRoles = `vacancy=${sorted(input.roles.roles).join(',')}`
  const mismatched: ExcludedEntry[] = tech.seniors
    .filter((s) => s.matchedRoles.length === 0)
    .map((s) => ({
      subject: seniorKey(s.seniorId),
      stage: 'CLASSIFICATION',
      reasons: [reason('ROLE_MISMATCH', [vacancyRoles])],
      inputs: { vacancyRoles: sorted(input.roles.roles) },
    }))
  const audit: EvaluationAudit = {
    // Both lists follow the sorted profile order; merged by subject so the order is fixed.
    // Stryker disable next-line EqualityOperator: equivalent, a senior has at most one entry, so no two subjects are equal and `<=` orders them the same
    excluded: [...excludedSeniors, ...mismatched].sort((x, y) => (x.subject < y.subject ? -1 : 1)),
    noTeamAccess: tech.audit.noTeamAccess,
    ignoredExclusionIds: sorted(tech.audit.ignoredExclusionIds),
  }
  // Only a stop-list (never a role mismatch) turns the record EXCLUDED when nobody is left.
  if (tech.matchableSeniorIds.length === 0 && excludedSeniors.length > 0) {
    return {
      kind: 'EXCLUDED',
      ...excludedBase,
      reasons: excludedSeniors.flatMap((e) => e.reasons),
      trace,
      audit,
    }
  }
  enter('SKILL_SIGNALS')

  // 6. Projections per scope (and, for a LEAD, 7. the scope score).
  enter('PROJECTIONS')
  // shortcut: roster, exclusions and profiles are sorted per record; the roster is small (tens of
  // seniors), so hoisting this out of `evaluateBatch` is deferred until a roster of thousands.
  // shortcut: `buildScopes` calls `forViewer` once per senior, per team and for the studio, each
  // re-filtering the senior list: O(S * (S + T)) per record. Fine for tens of seniors; upgrade
  // (one pass bucketed by senior id) when the roster grows past a few hundred.
  const ctx = { layer1, revision, evaluationTime: input.evaluationTime, relevance: input.relevance }
  const scopes = buildScopes(tech, profiles)
  const studio = projectScope(scopes.studio, ctx)
  const projections = [
    ...scopes.seniors.map((scope) => projectScope(scope, ctx)),
    studio,
    ...scopes.teams.map((scope) => projectScope(scope, ctx)),
  ].filter((p): p is ScopeProjection => p !== null)
  if (projections.some((p) => p.status === 'LEAD')) enter('SCORE')

  return {
    kind: 'EVALUATED',
    ...base,
    status: studio?.status ?? 'NO_MATCH',
    layer1,
    projections,
    trace,
    audit,
  }
}

/** One entry per input, in input order. A malformed or throwing record fails alone. */
export function evaluateBatch(inputs: readonly EvaluateInput[]): BatchEntry[] {
  return inputs.map((input, index): BatchEntry => {
    const key =
      typeof input?.recordKey === 'string' && input.recordKey !== '' ? input.recordKey : null
    if (key === null) {
      return { kind: 'RECORD_FAILED', recordKey: `#${index}`, code: 'MALFORMED_RECORD' }
    }
    try {
      return evaluate(input)
    } catch {
      return { kind: 'RECORD_FAILED', recordKey: key, code: 'EVALUATION_THREW' }
    }
  })
}

/**
 * What a viewer may read. HR: the projection of their OWN team only (none without a team, none
 * when no senior of that team is relevant). ADMIN: the studio view. Any other role fails closed.
 * The audit, and with it every excluded payload, is never part of the answer.
 */
export function projectionsForViewer(result: BatchEntry, viewer: Viewer): ScopeProjection[] {
  if (result.kind !== 'EVALUATED') return []
  let wanted: string | null = null
  if (viewer.role === 'ADMIN') wanted = 'STUDIO'
  else if (viewer.role === 'HR' && viewer.teamId) wanted = teamKey(viewer.teamId)
  return result.projections.filter((p) => p.scope === wanted)
}
