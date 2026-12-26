import { createHash } from 'node:crypto'
import type { JobExclusionDto } from '@crm/shared'
import type { SeniorTechProfile } from '../funnel/tech-match'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import type { Evaluated, Excluded, ScopeProjection } from '../funnel/evaluate'
import type { RoleFamily, Seniority } from '../funnel/layer1'
import type { SqlExecutor } from '../scheduling/host-state'
import {
  EVALUATION_RECORD_VERSION,
  MATCH_RULE_VERSION,
  PREVIOUS_EVALUATION_RECORD_VERSION,
  RecomputePoisonError,
  type RosterInputs,
  detailFetchTargets,
  exclusionVersion,
  installMatches,
  loadOpportunity,
  loadRoster,
  loadSeniorsExclusions,
  matchRows,
  opportunityInputsVersion,
  opportunityRoleFamily,
  opportunitySeniority,
  opportunityVerdict,
  profileVersion,
  resumeSkills,
  rosterVersions,
} from './recompute-inputs'

/**
 * r5 Task 4.6 S4a — the recompute worker's database side against a recording executor: the
 * roster and opportunity loaders, the verdict -> per-senior rows mapping, the input versions, and
 * the install statements. The same against a real Postgres: `recompute-worker.integration.spec.ts`.
 */

const dialect = new PgDialect()
type Query = { sql: string; params: unknown[] }

function recording(answer: (q: Query) => Record<string, unknown>[] = () => []) {
  const statements: Query[] = []
  const tx = {
    async execute(query: SQL) {
      const q = dialect.sqlToQuery(query)
      statements.push(q)
      return { rows: answer(q) }
    },
  } as unknown as SqlExecutor
  return { tx, statements }
}

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'
const OPP = '00000000-0000-4000-8000-0000000000f1'

const exclusion = (over: Partial<JobExclusionDto>): JobExclusionDto => ({
  id: 'x1',
  scope: 'GLOBAL',
  seniorId: null,
  kind: 'KEYWORD',
  value: 'php',
  normalizedValue: 'php',
  origin: 'MANUAL',
  sourceLabel: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
})

const profiles = [
  { seniorId: A, teamIds: ['t1'], roles: ['BACKEND_ENGINEER'], skills: ['Go'] },
  { seniorId: B, teamIds: ['t1'], roles: ['BACKEND_ENGINEER'], skills: ['PHP'] },
  { seniorId: C, teamIds: ['t2'], roles: ['DATA_ENGINEER'], skills: null },
] satisfies SeniorTechProfile[]
const rosterWith = (exclusions: JobExclusionDto[]): RosterInputs => ({
  rosterSeniorIds: [A, B, C],
  profiles,
  exclusions,
  versions: rosterVersions(profiles, exclusions),
})
const roster = rosterWith([])

const reason = { code: 'R', evidence: ['e'] as [string], ruleVersion: 'v' }
const projection = (scope: string, status: 'LEAD' | 'TRIAGE'): ScopeProjection => ({
  scope,
  status,
  matchCount: 1,
  score: status === 'LEAD' ? 0.5 : null,
  fit: null,
  rankWarnings: [],
  reasons: [reason],
  tech: { status: 'READY', matchableSeniorIds: [], seniors: [] },
})

const evaluated = (
  projections: ScopeProjection[],
  excluded: Evaluated['audit']['excluded'] = [],
  roleFamily: RoleFamily = 'SOFTWARE',
  seniority: Seniority = 'SENIOR',
): Evaluated =>
  ({
    kind: 'EVALUATED',
    recordKey: 'k',
    opportunityId: OPP,
    revisionId: '1',
    evaluatedAt: '2026-10-26T10:00:00.000Z',
    status: 'LEAD',
    layer1: { roleFamily: { value: roleFamily }, seniority: { value: seniority } },
    projections,
    trace: [],
    audit: { excluded, noTeamAccess: [], ignoredExclusionIds: [] },
  }) as unknown as Evaluated

const excludedBy = (
  subject: string,
  stage: Excluded['audit']['excluded'][number]['stage'],
  roleFamily: RoleFamily = 'DATA',
  seniority: Seniority = 'LEAD',
): Excluded => ({
  kind: 'EXCLUDED',
  recordKey: 'k',
  opportunityId: OPP,
  revisionId: '1',
  evaluatedAt: '2026-10-26T10:00:00.000Z',
  roleFamily,
  seniority,
  reasons: [reason],
  trace: [],
  audit: {
    excluded: [{ subject, stage, reasons: [reason], inputs: {} }],
    noTeamAccess: [],
    ignoredExclusionIds: [],
  },
})

describe('opportunityVerdict (SR-M-2)', () => {
  it.each([
    [
      'a layer-1 reject or a closed posting',
      excludedBy('OPPORTUNITY', 'CLASSIFICATION'),
      'EXCLUDED',
    ],
    ['a studio-wide exclusion', excludedBy('OPPORTUNITY', 'GLOBAL_RESTRICTIONS'), 'EXCLUDED'],
    // Owner A1g: `kind` is EXCLUDED here, yet the team still sees the opportunity.
    ['every senior stop-listed', excludedBy(`SENIOR:${A}`, 'SCOPED_RESTRICTIONS'), 'OPEN'],
    ['a plain evaluation', evaluated([]), 'OPEN'],
    [
      'an evaluation with one senior stop-listed',
      evaluated(
        [projection(`SENIOR:${B}`, 'LEAD')],
        [{ subject: `SENIOR:${A}`, stage: 'SCOPED_RESTRICTIONS', reasons: [reason], inputs: {} }],
      ),
      'OPEN',
    ],
  ] as const)('%s -> %s', (_name, result, expected) => {
    expect(opportunityVerdict(result)).toBe(expected)
  })
})

describe('opportunityInputsVersion (SR-M-1)', () => {
  const go = exclusion({ id: 'g', value: 'go', normalizedValue: 'go' })
  const php = exclusion({ id: 'p', value: 'php', normalizedValue: 'php' })

  it('digests the rule version and the sorted studio-wide keyword values', () => {
    expect(opportunityInputsVersion([php, go], 'r1')).toBe('c2e635c2c7e37c32a0f7b6676ff0ca7a')
    expect(opportunityInputsVersion([], 'r1')).toBe('296b49602fda0198ee1b3edb72d438ee')
  })

  it('is order-independent', () => {
    expect(opportunityInputsVersion([go, php], 'r1')).toBe('c2e635c2c7e37c32a0f7b6676ff0ca7a')
  })

  it('changes with the rule version', () => {
    expect(opportunityInputsVersion([php, go], 'r2')).toBe('a710babd2de7a9cfc13eccb203c39508')
  })

  it('defaults to MATCH_RULE_VERSION plus the evaluation record version', () => {
    expect(opportunityInputsVersion([go])).toBe(opportunityInputsVersion([go], 'eval.3+l1.1+rf.3'))
    expect(opportunityInputsVersion([go])).not.toBe(
      opportunityInputsVersion([go], MATCH_RULE_VERSION),
    )
    expect(opportunityInputsVersion([go])).not.toBe(opportunityInputsVersion([go], 'r1'))
  })

  it.each<[string, JobExclusionDto]>([
    ['a senior-scoped keyword', exclusion({ scope: 'SENIOR', seniorId: 's1', value: 'rust' })],
    ['a studio-wide COMPANY entry (unused, A1g)', exclusion({ kind: 'COMPANY', value: 'Acme' })],
  ])('ignores %s', (_, other) => {
    expect(opportunityInputsVersion([php, go, other], 'r1')).toBe(
      'c2e635c2c7e37c32a0f7b6676ff0ca7a',
    )
  })

  it('reads the value the stage matches, not the id or the normalised form', () => {
    const renamed = exclusion({ id: 'other', value: 'go', normalizedValue: 'GO!' })
    expect(opportunityInputsVersion([php, renamed], 'r1')).toBe('c2e635c2c7e37c32a0f7b6676ff0ca7a')
    const changed = exclusion({ id: 'g', value: 'golang', normalizedValue: 'go' })
    expect(opportunityInputsVersion([php, changed], 'r1')).not.toBe(
      'c2e635c2c7e37c32a0f7b6676ff0ca7a',
    )
  })
})

describe('matchRows', () => {
  it('LEAD per matched senior scope; studio and team projections are not per-senior rows', () => {
    const rows = matchRows(
      evaluated([
        projection(`SENIOR:${B}`, 'LEAD'),
        projection('STUDIO', 'LEAD'),
        projection('TEAM:t1', 'TRIAGE'),
      ]),
      roster,
    )
    expect(rows).toEqual([
      {
        seniorId: B,
        outcome: 'LEAD',
        evidence: {
          score: 0.5,
          reasons: [reason],
          rankWarnings: [],
          skillOverlap: null,
          fit: null,
        },
      },
    ])
  })

  it('matchRows: LEAD evidence carries fit (number) when graded', () => {
    const p = { ...projection(`SENIOR:${B}`, 'LEAD'), fit: 0.734 }
    const [row] = matchRows(evaluated([p]), roster)
    expect(row?.evidence['fit']).toBe(0.734)
  })

  it('matchRows: LEAD evidence carries fit null when ungraded', () => {
    const [row] = matchRows(evaluated([projection(`SENIOR:${B}`, 'LEAD')]), roster)
    expect(row?.evidence).toHaveProperty('fit', null)
  })

  it.each([
    [
      { matched: ['Go'], total: 2 },
      { kind: 'OVERLAP', matched: ['Go'], total: 2 },
    ],
    ['NO_RESUME', { kind: 'NO_RESUME' }],
    [null, null],
  ] as const)('a LEAD row carries that senior skills overlap (%j)', (overlap, stored) => {
    const p = projection(`SENIOR:${A}`, 'LEAD')
    p.tech = {
      status: 'READY',
      matchableSeniorIds: [A],
      seniors: [{ seniorId: A, matchedRoles: [], skillOverlap: overlap }],
    }
    const [row] = matchRows(evaluated([p]), roster)
    expect(row?.evidence).toEqual({
      score: 0.5,
      reasons: [reason],
      rankWarnings: [],
      skillOverlap: stored,
      fit: null,
    })
  })

  it('a role mismatch is an EXCLUDED row in CLASSIFICATION, not a stop-list', () => {
    const mismatch = {
      code: 'ROLE_MISMATCH',
      evidence: ['vacancy=FRONTEND_ENGINEER'] as [string],
      ruleVersion: 'v',
    }
    const rows = matchRows(
      evaluated(
        [],
        [{ subject: `SENIOR:${C}`, stage: 'CLASSIFICATION', reasons: [mismatch], inputs: {} }],
      ),
      roster,
    )
    expect(rows).toEqual([
      {
        seniorId: C,
        outcome: 'EXCLUDED',
        evidence: { stage: 'CLASSIFICATION', reasons: [mismatch] },
      },
    ])
    expect(
      opportunityVerdict(
        evaluated(
          [],
          [{ subject: `SENIOR:${C}`, stage: 'CLASSIFICATION', reasons: [mismatch], inputs: {} }],
        ),
      ),
    ).toBe('OPEN')
  })

  it('SR-L-1: a projection never overwrites an EXCLUDED entry of the same senior', () => {
    const excluded = [
      {
        subject: `SENIOR:${A}`,
        stage: 'SCOPED_RESTRICTIONS' as const,
        reasons: [reason],
        inputs: {},
      },
    ]
    const rows = matchRows(
      evaluated([projection(`SENIOR:${A}`, 'LEAD'), projection(`SENIOR:${B}`, 'LEAD')], excluded),
      roster,
    )
    expect(rows.map((r) => [r.seniorId, r.outcome])).toEqual([
      [A, 'EXCLUDED'],
      [B, 'LEAD'],
    ])
  })

  it('EXCLUDED per excluded senior, with stage and reasons only; a plain mismatch is no row', () => {
    const rows = matchRows(
      evaluated(
        [projection(`SENIOR:${C}`, 'LEAD')],
        [
          {
            subject: `SENIOR:${A}`,
            stage: 'SCOPED_RESTRICTIONS',
            reasons: [reason],
            inputs: { secret: 1 },
          },
        ],
      ),
      roster,
    )
    expect(rows).toEqual([
      {
        seniorId: A,
        outcome: 'EXCLUDED',
        evidence: { stage: 'SCOPED_RESTRICTIONS', reasons: [reason] },
      },
      expect.objectContaining({ seniorId: C, outcome: 'LEAD' }),
    ])
  })

  it('an opportunity-level exclusion excludes every roster senior, sorted by id', () => {
    const excluded: Excluded = {
      kind: 'EXCLUDED',
      recordKey: 'k',
      opportunityId: OPP,
      revisionId: '1',
      evaluatedAt: '2026-10-26T10:00:00.000Z',
      roleFamily: 'SOFTWARE',
      seniority: 'SENIOR',
      reasons: [reason],
      trace: [],
      audit: {
        excluded: [
          { subject: 'OPPORTUNITY', stage: 'CLASSIFICATION', reasons: [reason], inputs: {} },
        ],
        noTeamAccess: [],
        ignoredExclusionIds: [],
      },
    }
    const rows = matchRows(excluded, { ...roster, rosterSeniorIds: [C, A, B] })
    expect(rows.map((r) => [r.seniorId, r.outcome])).toEqual([
      [A, 'EXCLUDED'],
      [B, 'EXCLUDED'],
      [C, 'EXCLUDED'],
    ])
    expect(rows[0]?.evidence).toEqual({ stage: 'CLASSIFICATION', reasons: [reason] })
  })
})

describe('input versions', () => {
  it('a profile version is 32 hex, order-insensitive, and moves with roles, teams or skills', () => {
    const p = (
      teamIds: string[],
      roles: SeniorTechProfile['roles'],
      skills: string[] | null,
    ): SeniorTechProfile => ({ seniorId: A, teamIds, roles, skills })
    const v = profileVersion(p(['t1', 't2'], ['BACKEND_ENGINEER', 'DATA_ENGINEER'], ['Go', 'Rust']))
    // A hand-computed pin: digest([[roles], [teams], digest([skills])]).
    expect(v).toBe('ac038d7ff04ca49211541da9929c22e6')
    expect(
      profileVersion({
        ...p(['t2', 't1'], ['DATA_ENGINEER', 'BACKEND_ENGINEER'], ['Rust', 'Go']),
        seniorId: B,
      }),
    ).toBe(v)
    expect(profileVersion(p(['t1', 't2'], ['BACKEND_ENGINEER'], ['Go', 'Rust']))).not.toBe(v)
    expect(
      profileVersion(p(['t1'], ['BACKEND_ENGINEER', 'DATA_ENGINEER'], ['Go', 'Rust'])),
    ).not.toBe(v)
    expect(profileVersion(p(['t1', 't2'], ['BACKEND_ENGINEER', 'DATA_ENGINEER'], ['Go']))).not.toBe(
      v,
    )
    // No resume and an empty skill list are the same input ("no resume").
    expect(profileVersion(p(['t1'], ['BACKEND_ENGINEER'], null))).toBe(
      profileVersion(p(['t1'], ['BACKEND_ENGINEER'], [])),
    )
  })

  it('an exclusion version is order-insensitive and moves with every identifying field', () => {
    const global = exclusion({ id: 'g' })
    const mine = exclusion({
      id: 'm',
      scope: 'SENIOR',
      seniorId: A,
      kind: 'COMPANY',
      normalizedValue: 'acme',
    })
    const v = exclusionVersion([global, mine])
    expect(v).toMatch(/^[0-9a-f]{32}$/)
    expect(exclusionVersion([mine, global])).toBe(v)
    expect(exclusionVersion([global])).not.toBe(v)
    expect(exclusionVersion([global, { ...mine, normalizedValue: 'other' }])).not.toBe(v)
    expect(exclusionVersion([global, { ...mine, kind: 'KEYWORD' }])).not.toBe(v)
    expect(exclusionVersion([global, { ...mine, scope: 'GLOBAL' }])).not.toBe(v)
    expect(exclusionVersion([global, { ...mine, id: 'm2' }])).not.toBe(v)
  })

  it('rosterVersions: per senior, the studio-wide entries plus their own, nobody else', () => {
    const global = exclusion({ id: 'g' })
    const mine = exclusion({ id: 'm', scope: 'SENIOR', seniorId: A, normalizedValue: 'acme' })
    const mine2 = exclusion({ id: 'm2', scope: 'SENIOR', seniorId: A, normalizedValue: 'beta' })
    const theirs = exclusion({ id: 't', scope: 'SENIOR', seniorId: B, normalizedValue: 'evil' })
    const versions = rosterVersions(profiles, [theirs, mine, global, mine2])
    expect([...versions.keys()]).toEqual([A, B, C])
    expect(versions.get(A)).toEqual({
      profile: profileVersion(profiles[0] as (typeof profiles)[0]),
      exclusion: exclusionVersion([global, mine, mine2]),
    })
    expect(versions.get(B)?.exclusion).toBe(exclusionVersion([global, theirs]))
    expect(versions.get(C)?.exclusion).toBe(exclusionVersion([global]))
    expect(rosterVersions(profiles, []).get(C)?.exclusion).toBe(exclusionVersion([]))
  })

  it('CR-M-5: the single-pass rosterVersions gives exactly the hashes of exclusionVersion over each senior own + studio-wide set', () => {
    // Keys that interleave when sorted: studio-wide and own entries alternate, and some own
    // entries sort before every studio-wide one and some after, so both merge branches run.
    const seniors = [A, B, C]
    const all: JobExclusionDto[] = []
    for (let n = 0; n < 24; n += 1) {
      const studioWide = n % 3 === 0
      all.push(
        exclusion({
          id: `x${String((n * 7) % 24).padStart(2, '0')}`,
          scope: studioWide ? 'GLOBAL' : 'SENIOR',
          seniorId: studioWide ? null : (seniors[n % seniors.length] as string),
          kind: n % 2 === 0 ? 'KEYWORD' : 'COMPANY',
          normalizedValue: `v${(n * 5) % 11}`,
        }),
      )
    }
    // The pre-round-2 formula, as an independent oracle: sha256 of the WHOLE applicable set sorted.
    const oracle = (set: JobExclusionDto[]) =>
      createHash('sha256')
        .update(
          JSON.stringify(
            set.map((e) => JSON.stringify([e.scope, e.kind, e.normalizedValue, e.id])).sort(),
          ),
        )
        .digest('hex')
        .slice(0, 32)
    const versions = rosterVersions(profiles, all)
    for (const id of seniors) {
      const applicable = all.filter((e) => e.seniorId === null || e.seniorId === id)
      expect(exclusionVersion(applicable)).toBe(oracle(applicable))
      expect(versions.get(id)?.exclusion).toBe(oracle(applicable))
    }
    // An inconsistent row (no senior, yet scope SENIOR) still goes into the studio-wide part
    // FIRST: the split is by senior, not by the sort order the scope happens to give.
    const odd = exclusion({ id: 'z1', scope: 'SENIOR', seniorId: null, normalizedValue: 'zzz' })
    const own = exclusion({ id: 'a1', scope: 'SENIOR', seniorId: A, normalizedValue: 'aaa' })
    const inOrder = (set: JobExclusionDto[]) =>
      createHash('sha256')
        .update(
          JSON.stringify(
            set.map((e) => JSON.stringify([e.scope, e.kind, e.normalizedValue, e.id])),
          ),
        )
        .digest('hex')
        .slice(0, 32)
    expect(exclusionVersion([own, odd])).toBe(inOrder([odd, own]))
    expect(exclusionVersion([own, odd])).not.toBe(oracle([own, odd]))
    expect(rosterVersions(profiles, [own, odd]).get(A)?.exclusion).toBe(inOrder([odd, own]))
    // Input order does not matter.
    const reversed = rosterVersions(profiles, [...all].reverse())
    for (const id of seniors) expect(reversed.get(id)).toEqual(versions.get(id))
  })
})

describe('loadRoster', () => {
  const seniorsRow = [
    {
      id: A,
      technical_roles: ['DATA_ENGINEER', 'BACKEND_ENGINEER'],
      team_ids: ['t2', 't1'],
      skills: ['go', 'Golang', 'PostgreSQL'],
      experience: [{ technologies: ['React'] }, null, { technologies: 'x' }],
    },
    { id: B, technical_roles: null, team_ids: ['t1'], skills: null, experience: null },
  ]

  it('an empty roster has no seniors and no versions', async () => {
    const { tx, statements } = recording()
    expect(await loadRoster(tx)).toEqual({
      rosterSeniorIds: [],
      profiles: [],
      exclusions: [],
      versions: new Map(),
    })
    expect(statements[0]?.sql).toMatch(/u\.role = 'SENIOR' AND u\.archived_at IS NULL/)
    expect(statements[0]?.sql).toMatch(/tm\.left_at IS NULL/)
  })

  it('SR-M-2: an empty roster still loads the studio-wide exclusions, or its verdict would miss them', async () => {
    const { tx } = recording((q) =>
      /FROM job_exclusion_filters/.test(q.sql)
        ? [
            {
              id: 'g1',
              senior_id: null,
              kind: 'KEYWORD',
              value: 'crypto',
              normalized_value: 'crypto',
              created_at: new Date('2026-02-03T04:05:06.789Z'),
            },
          ]
        : [],
    )
    const r = await loadRoster(tx)
    expect(r.rosterSeniorIds).toEqual([])
    expect(r.versions).toEqual(new Map())
    expect(r.exclusions).toMatchObject([
      { id: 'g1', scope: 'GLOBAL', seniorId: null, kind: 'KEYWORD', normalizedValue: 'crypto' },
    ])
  })

  it('profiles with sorted teams; stored and project-derived exclusions of the roster only', async () => {
    const created = new Date('2026-02-03T04:05:06.789Z')
    const { tx, statements } = recording((q) => {
      if (/FROM users u/.test(q.sql)) return seniorsRow
      if (/FROM job_exclusion_filters/.test(q.sql))
        return [
          {
            id: 'g1',
            senior_id: null,
            kind: 'KEYWORD',
            value: 'PHP',
            normalized_value: 'php',
            created_at: created,
          },
          {
            id: 's1',
            senior_id: A,
            kind: 'COMPANY',
            value: 'Acme',
            normalized_value: 'acme',
            created_at: '2026-02-03T04:05:06.789Z',
          },
        ]
      if (/FROM projects/.test(q.sql))
        return [
          { senior_id: A, name: 'P', company_name: 'Globex', archived_at: null },
          { senior_id: B, name: 'Q', company_name: 'Initech', archived_at: created },
          // A second project of the same senior joins their group (not a new one).
          { senior_id: A, name: 'R', company_name: 'Umbrella', archived_at: null },
        ]
      return []
    })
    const r = await loadRoster(tx)
    expect(r.rosterSeniorIds).toEqual([A, B])
    // Versions come with the load, computed from exactly what it returns (CR-M-3).
    expect(r.versions).toEqual(rosterVersions(r.profiles, r.exclusions))
    expect(r.profiles).toEqual([
      {
        seniorId: A,
        teamIds: ['t1', 't2'],
        roles: ['BACKEND_ENGINEER', 'DATA_ENGINEER'],
        skills: ['Go', 'PostgreSQL', 'React'],
      },
      { seniorId: B, teamIds: ['t1'], roles: [], skills: null },
    ])
    expect(r.exclusions).toEqual([
      expect.objectContaining({
        id: 'g1',
        scope: 'GLOBAL',
        seniorId: null,
        kind: 'KEYWORD',
        value: 'PHP',
        normalizedValue: 'php',
        createdAt: created.toISOString(),
      }),
      expect.objectContaining({
        id: 's1',
        scope: 'SENIOR',
        seniorId: A,
        kind: 'COMPANY',
        value: 'Acme',
        normalizedValue: 'acme',
        createdAt: created.toISOString(),
      }),
      expect.objectContaining({
        seniorId: A,
        origin: 'PROJECT',
        value: 'Globex',
        sourceLabel: 'P',
      }),
      expect.objectContaining({
        seniorId: A,
        origin: 'PROJECT',
        value: 'Umbrella',
        sourceLabel: 'R',
      }),
      expect.objectContaining({
        seniorId: B,
        origin: 'PROJECT',
        value: 'Initech',
        sourceLabel: 'Q',
      }),
    ])
    expect(statements[1]?.sql).toMatch(/senior_id IS NULL OR senior_id IN/)
    expect(statements[1]?.params).toEqual([JSON.stringify([A, B])])
    expect(statements[2]?.params).toEqual([JSON.stringify([A, B])])
  })
})

describe('loadSeniorsExclusions (tailored batch read)', () => {
  it('two set queries over the ids, own rows only, stored and project-derived', async () => {
    const { tx, statements } = recording((q) =>
      /FROM job_exclusion_filters/.test(q.sql)
        ? [
            {
              id: 'm1',
              senior_id: A,
              kind: 'COMPANY',
              value: 'Globex',
              normalized_value: 'globex',
              created_at: new Date('2026-02-03T04:05:06.789Z'),
            },
          ]
        : [{ senior_id: B, name: 'P', company_name: 'Initech', archived_at: null }],
    )
    const got = await loadSeniorsExclusions(tx, [A, B])
    expect(statements).toHaveLength(2)
    expect(statements[0]?.sql).toMatch(/FROM job_exclusion_filters\s+WHERE senior_id IN/)
    expect(statements[0]?.sql).not.toMatch(/senior_id IS NULL/)
    expect(statements[0]?.params).toContain(JSON.stringify([A, B]))
    expect(statements[1]?.sql).toMatch(/FROM projects WHERE senior_id IN/)
    expect(statements[1]?.params).toContain(JSON.stringify([A, B]))
    expect(got).toMatchObject([
      { id: 'm1', seniorId: A, kind: 'COMPANY', normalizedValue: 'globex' },
      { seniorId: B, kind: 'COMPANY' },
    ])
  })
})

describe('loadOpportunity', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: OPP,
    revision: 3,
    title: 'Go Developer',
    employer_name: 'Acme',
    location: 'Kyiv',
    stack_keywords: ['go'],
    application_url: 'https://acme.test/apply',
    availability: 'OPEN',
    first_seen_at: '2026-08-01T00:00:00.000Z',
    description: 'Body',
    normalized: {
      remote: true,
      employmentType: 'FULL_TIME',
      seniorityHint: 'SENIOR',
      dates: [
        {
          semantics: 'UPDATED',
          contract: 'ISO',
          raw: 'x',
          status: 'OK',
          value: '2026-09-02T00:00:00.000Z',
        },
        { semantics: 'PUBLISHED', contract: 'ISO', raw: 'y', status: 'INVALID', value: null },
        {
          semantics: 'PUBLISHED',
          contract: 'ISO',
          raw: 'z',
          status: 'OK',
          value: '2026-09-01T00:00:00.000Z',
        },
      ],
    },
    evidence: { fields: [{ field: 'title' }] },
    source_type: 'REMOTIVE_API',
    source_url: 'https://agg.test/job',
    grants: ['t1'],
    ...over,
  })

  it('null when the opportunity does not exist', async () => {
    const { tx, statements } = recording()
    expect(await loadOpportunity(tx, OPP)).toBeNull()
    expect(statements[0]?.params).toContain(OPP)
    // No date window (AC 7): the opportunity is read by id alone.
    expect(statements[0]?.sql).not.toMatch(/first_seen_at\s*>|created_at\s*>/)
    // The representative revision: the title's, else the lowest-id ACTIVE member's latest.
    expect(statements[0]?.sql).toMatch(/o\.field_revisions->>'title'/)
    expect(statements[0]?.sql).toMatch(/s\.unlinked_at IS NULL/)
    expect(statements[0]?.sql).toMatch(/ORDER BY c\.prio, c\.record_id\s+LIMIT 1/)
    // Triage grants: unrevoked and unexpired only.
    expect(statements[0]?.sql).toMatch(
      /t\.revoked_at IS NULL\s+AND t\.expires_at > clock_timestamp\(\)/,
    )
  })

  it('the canonical revision, with the representative revision fields and trusted dates', async () => {
    const { tx } = recording(() => [row()])
    const loaded = await loadOpportunity(tx, OPP)
    expect(loaded?.revision).toBe(3)
    expect(loaded?.teamTriageGrants).toEqual(['t1'])
    const c = loaded?.canonical
    expect(c).toMatchObject({
      opportunityId: OPP,
      revisionId: '3',
      companyName: 'Acme',
      url: 'https://acme.test/apply',
      sourceType: 'REMOTIVE_API',
      availability: 'OPEN',
      firstSeenKind: 'NORMAL',
    })
    expect(c?.firstSeenAt).toEqual(new Date('2026-08-01T00:00:00.000Z'))
    expect(c?.trustedPublishedAt).toEqual(new Date('2026-09-01T00:00:00.000Z'))
    expect(c?.fields).toMatchObject({
      title: 'Go Developer',
      location: 'Kyiv',
      descriptionMd: 'Body',
      remote: true,
      employmentType: 'FULL_TIME',
      seniorityHint: 'SENIOR',
      tags: ['go'],
      evidence: [{ field: 'title' }],
    })
    expect(c?.fields.dates[0]?.value).toEqual(new Date('2026-09-02T00:00:00.000Z'))
    expect(c?.fields.dates[1]?.value).toBeNull()
    // Senior roles PR 4: an unclassified row reads as PENDING with no roles and no version.
    expect(loaded?.roles).toEqual({ status: 'PENDING', roles: [], classifierVersion: '' })
  })

  it('senior roles PR 4: the stored role status, roles and classifier version', async () => {
    const { tx } = recording(() => [
      row({
        role_status: 'RULE',
        technical_roles: ['BACKEND_ENGINEER'],
        role_classifier_version: 'rc.2',
      }),
    ])
    expect((await loadOpportunity(tx, OPP))?.roles).toEqual({
      status: 'RULE',
      roles: ['BACKEND_ENGINEER'],
      classifierVersion: 'rc.2',
    })
  })

  it('defaults when the canonical row and its representative say nothing', async () => {
    const first = new Date('2026-08-01T00:00:00.000Z')
    const { tx } = recording(() => [
      row({
        employer_name: null,
        location: null,
        application_url: null,
        description: null,
        normalized: null,
        evidence: null,
        source_type: null,
        source_url: 'https://agg.test/job',
        first_seen_at: first,
        grants: null,
        stack_keywords: null,
      }),
    ])
    const loaded = await loadOpportunity(tx, OPP)
    const c = loaded?.canonical
    expect(c).toMatchObject({
      companyName: '',
      url: 'https://agg.test/job',
      sourceType: '',
      trustedPublishedAt: null,
    })
    expect(c?.firstSeenAt).toBe(first)
    expect(loaded?.teamTriageGrants).toEqual([])
    expect(c?.fields).toEqual({
      title: 'Go Developer',
      location: null,
      descriptionMd: '',
      remote: null,
      employmentType: null,
      seniorityHint: null,
      tags: [],
      dates: [],
    })
    const { tx: bare } = recording(() => [row({ application_url: null, source_url: null })])
    expect((await loadOpportunity(bare, OPP))?.canonical.url).toBe('')
  })

  describe('detail on demand (U10)', () => {
    const REC = '00000000-0000-4000-8000-0000000000a1'

    it('no ON_DEMAND types: the detail column is a constant empty array and detailPending is false', async () => {
      const { tx, statements } = recording(() => [row()])
      const loaded = await loadOpportunity(tx, OPP)
      expect(loaded?.detailPending).toBe(false)
      expect(loaded?.onDemandMissing).toEqual([])
      expect(statements[0]?.sql).not.toMatch(/description_sha256 IS NULL/)
      expect(statements[0]?.sql).toMatch(/'\[\]'::jsonb AS on_demand_missing/)
    })

    it('ON_DEMAND types add the missing-detail subquery, bound to each type, null description, no settled row (CR-M-3)', async () => {
      const { tx, statements } = recording(() => [
        row({ on_demand_missing: [{ recordId: REC, version: 5 }] }),
      ])
      const loaded = await loadOpportunity(tx, OPP, ['GREENHOUSE_ATS', 'HIMALAYAS_API'])
      expect(loaded?.detailPending).toBe(true)
      expect(loaded?.onDemandMissing).toEqual([{ recordId: REC, version: 5 }])
      const query = statements[0]
      expect(query?.sql).toMatch(/r\.source_type IN/)
      // Each type is a separate, comma-separated cast (the join separator is load-bearing).
      expect(query?.sql).toMatch(/::job_source_type,\s*\$\d+::job_source_type/)
      expect(query?.sql).toMatch(/v\.description_sha256 IS NULL/)
      expect(query?.sql).toMatch(/d\.target_version = h\.observation_seq/)
      // CR-M-3 / SPEC-M-3: a record stops being pending once its current-version row has settled in
      // ANY terminal state, not only FAILED (a GONE/empty detail leaves DONE with no description).
      expect(query?.sql).toMatch(/d\.status IN \('DONE', 'DEFERRED', 'FAILED'\)/)
      expect(query?.sql).not.toMatch(/d\.status = 'FAILED'/)
      expect(query?.params).toEqual(expect.arrayContaining(['GREENHOUSE_ATS', 'HIMALAYAS_API']))
      expect(query?.params).toContain('DETAIL_FETCH')
    })

    it('an ON_DEMAND type with nothing missing leaves detailPending false', async () => {
      const { tx } = recording(() => [row({ on_demand_missing: [] })])
      const loaded = await loadOpportunity(tx, OPP, ['GREENHOUSE_ATS'])
      expect(loaded?.detailPending).toBe(false)
      expect(loaded?.onDemandMissing).toEqual([])
    })

    it('AC4-TTL: ON_DEMAND types add the stale-detail subquery (present description, aged past DETAIL_STALE_DAYS, no in-flight fetch) and return it as onDemandStale', async () => {
      const { tx, statements } = recording(() => [
        row({ on_demand_stale: [{ recordId: REC, version: 9 }] }),
      ])
      const loaded = await loadOpportunity(tx, OPP, ['GREENHOUSE_ATS', 'HIMALAYAS_API'])
      // The stale set is read from the on_demand_stale column, separate from onDemandMissing.
      expect(loaded?.onDemandStale).toEqual([{ recordId: REC, version: 9 }])
      // It never lifts the opportunity off stack exclusion: detailPending tracks missing only.
      expect(loaded?.detailPending).toBe(false)
      const query = statements[0]
      // The stale subquery: the ON_DEMAND types, comma-separated casts, a PRESENT-but-aged revision.
      expect(query?.sql).toMatch(
        /source_type IN \(\$\d+::job_source_type, \$\d+::job_source_type\)\s+AND v\.description_sha256 IS NOT NULL\s+AND v\.received_at < clock_timestamp\(\) - make_interval\(days => \$\d+\)/,
      )
      expect(query?.sql).toMatch(/AS on_demand_stale/)
      expect(query?.params).toContain(14) // DETAIL_STALE_DAYS, bound as the interval days
    })

    it('no ON_DEMAND types: the stale column is a constant empty array too, and onDemandStale is empty', async () => {
      const { tx, statements } = recording(() => [row()])
      const loaded = await loadOpportunity(tx, OPP)
      expect(loaded?.onDemandStale).toEqual([])
      expect(statements[0]?.sql).not.toMatch(/description_sha256 IS NOT NULL/)
      expect(statements[0]?.sql).toMatch(/'\[\]'::jsonb AS on_demand_stale/)
    })

    // CR-M-3 / SPEC-M-2 — chosen behaviour: DEFERRED to the ON_DEMAND switch (#10). The staleness
    // guard suppresses a version that has ANY settled DETAIL_FETCH row (no PENDING/CLAIMED status
    // filter), so the 14-day TTL fires at most once per frozen observation_seq. A correct recurrence
    // needs a detail-freshness anchor independent of `received_at` (it feeds compareClaims) plus a
    // re-enqueue path the frozen-version idempotency key does not swallow — a new column / staged
    // DDL, surfaced as an A2. This test PINS the current guard so the deferral is explicit and any
    // future change to the DETAIL_FETCH predicate is deliberate.
    it('CR-M-3 (deferred to #10): the stale guard has NO status filter — a settled DETAIL_FETCH still suppresses', async () => {
      const { tx, statements } = recording(() => [
        row({ on_demand_stale: [{ recordId: REC, version: 9 }] }),
      ])
      await loadOpportunity(tx, OPP, ['GREENHOUSE_ATS'])
      const staleGuard =
        statements[0]?.sql.match(
          /description_sha256 IS NOT NULL[\s\S]*?AND NOT EXISTS \(SELECT 1 FROM job_dirty_work d[\s\S]*?d\.reason = \$\d+ AND d\.target_version = h\.observation_seq\)\)/,
        )?.[0] ?? ''
      expect(staleGuard).not.toBe('')
      // The known limitation: the stale guard does NOT scope the NOT EXISTS to in-flight work.
      expect(staleGuard).not.toMatch(/d\.status IN \('PENDING', 'CLAIMED'\)/)
    })
  })
})

describe('detailFetchTargets (U10, service/worker merge — CR-M-4)', () => {
  const M1 = '00000000-0000-4000-8000-0000000000b1'
  const M2 = '00000000-0000-4000-8000-0000000000b2'
  const S1 = '00000000-0000-4000-8000-0000000000c1'

  it('merges onDemandMissing then onDemandStale, missing first', () => {
    expect(
      detailFetchTargets({
        onDemandMissing: [{ recordId: M1, version: 2 }],
        onDemandStale: [{ recordId: S1, version: 9 }],
      }),
    ).toEqual([
      { recordId: M1, version: 2 },
      { recordId: S1, version: 9 },
    ])
  })

  it('returns only the missing set when nothing is stale, and vice versa', () => {
    expect(
      detailFetchTargets({ onDemandMissing: [{ recordId: M1, version: 2 }], onDemandStale: [] }),
    ).toEqual([{ recordId: M1, version: 2 }])
    expect(
      detailFetchTargets({ onDemandMissing: [], onDemandStale: [{ recordId: S1, version: 9 }] }),
    ).toEqual([{ recordId: S1, version: 9 }])
  })

  it('is empty when neither set has a record', () => {
    expect(detailFetchTargets({ onDemandMissing: [], onDemandStale: [] })).toEqual([])
  })

  it('keeps every record of both sets (a stale set of two is not truncated)', () => {
    expect(
      detailFetchTargets({
        onDemandMissing: [{ recordId: M1, version: 2 }],
        onDemandStale: [
          { recordId: S1, version: 9 },
          { recordId: M2, version: 4 },
        ],
      }),
    ).toHaveLength(3)
  })
})

describe('installMatches', () => {
  const result = evaluated([projection(`SENIOR:${A}`, 'LEAD')])
  const withExclusions = rosterWith([exclusion({ id: 'g' })])

  it('replaces the rows at this revision and never touches a newer revision', async () => {
    const { tx, statements } = recording()
    expect(await installMatches(tx, OPP, 4, result, withExclusions)).toBe(1)
    const [del, record, ins] = statements
    // The studio keyword 'php' at 'eval.3+l1.1+rf.3' (SR-M-1), and layer 1's role family.
    expect(record?.params).toEqual([
      4,
      'OPEN',
      '7850cf3cfd49ee91e5610f2d8bdfc886',
      'SOFTWARE',
      'SENIOR',
      OPP,
      4,
    ])
    expect(del?.sql).toMatch(/DELETE FROM job_opportunity_matches/)
    expect(del?.sql).toMatch(/opportunity_revision <= \$2/)
    expect(del?.params.slice(0, 2)).toEqual([OPP, 4])
    expect(ins?.sql).toMatch(/ON CONFLICT \(opportunity_id, senior_id\) DO UPDATE/)
    expect(ins?.sql).toMatch(
      /WHERE job_opportunity_matches\.opportunity_revision <= EXCLUDED\.opportunity_revision/,
    )
    expect(ins?.params).toEqual([
      OPP,
      4,
      MATCH_RULE_VERSION,
      '2026-10-26T10:00:00.000Z',
      JSON.stringify([
        {
          senior_id: A,
          outcome: 'LEAD',
          evidence: {
            score: 0.5,
            reasons: [reason],
            rankWarnings: [],
            skillOverlap: null,
            fit: null,
          },
          profile_version: withExclusions.versions.get(A)?.profile,
          exclusion_version: withExclusions.versions.get(A)?.exclusion,
        },
      ]),
    ])
    expect(del?.params[2]).toBe(ins?.params[4])
  })

  it('SR-L-3: a verdict senior missing from the roster is poison, never a TypeError, and nothing is written', async () => {
    const { tx, statements } = recording()
    const stranger = '00000000-0000-4000-8000-0000000000ee'
    const err = await installMatches(
      tx,
      OPP,
      1,
      evaluated([projection(`SENIOR:${stranger}`, 'LEAD')]),
      roster,
    ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RecomputePoisonError)
    expect(err).toMatchObject({ code: 'VERDICT_SENIOR_NOT_IN_ROSTER' })
    expect(statements).toEqual([])
  })

  it('no row to install: the delete and the evaluation record run, no upsert', async () => {
    const { tx, statements } = recording()
    expect(await installMatches(tx, OPP, 1, evaluated([]), roster)).toBe(0)
    expect(statements).toHaveLength(2)
    expect(statements[0]?.params[2]).toBe('[]')
    expect(statements[1]?.sql).toMatch(/UPDATE job_opportunities/)
    expect(statements[1]?.params).toEqual([
      1,
      'OPEN',
      '8d25602abfde59cdab3f14e7374ffb9b',
      'SOFTWARE',
      'SENIOR',
      OPP,
      1,
    ])
  })

  it('SR-M-1/2: the evaluation record carries the inputs version, only for the current revision', async () => {
    const { tx, statements } = recording()
    await installMatches(tx, OPP, 7, evaluated([]), roster)
    expect(statements[1]?.sql.replace(/\s+/g, ' ')).toBe(
      'UPDATE job_opportunities SET evaluated_revision = $1, evaluation_verdict = $2::job_opportunity_verdict, evaluated_inputs_version = $3, role_family = $4, seniority = $5::job_seniority WHERE id = $6::uuid AND revision = $7',
    )
    expect(statements[1]?.params).toEqual([
      7,
      'OPEN',
      '8d25602abfde59cdab3f14e7374ffb9b',
      'SOFTWARE',
      'SENIOR',
      OPP,
      7,
    ])
  })

  it('SR-M-1: the inputs version is the one of the roster the verdict was computed with', async () => {
    const { tx, statements } = recording()
    await installMatches(tx, OPP, 7, evaluated([]), rosterWith([exclusion({})]))
    expect(statements[1]?.params[2]).toBe(opportunityInputsVersion([exclusion({})]))
    expect(statements[1]?.params[2]).not.toBe(opportunityInputsVersion([]))
  })

  it('SR-M-2: an opportunity-level exclusion is recorded as EXCLUDED, with an empty roster too', async () => {
    const { tx, statements } = recording()
    const bare: RosterInputs = {
      rosterSeniorIds: [],
      profiles: [],
      exclusions: [],
      versions: new Map(),
    }
    const verdict = excludedBy('OPPORTUNITY', 'GLOBAL_RESTRICTIONS')
    expect(await installMatches(tx, OPP, 2, verdict, bare)).toBe(0)
    expect(statements[1]?.params).toEqual([
      2,
      'EXCLUDED',
      '8d25602abfde59cdab3f14e7374ffb9b',
      'DATA',
      'LEAD',
      OPP,
      2,
    ])
  })

  it('an UNKNOWN role family is recorded as NULL, so no subscription can match it', async () => {
    const { tx, statements } = recording()
    await installMatches(tx, OPP, 3, evaluated([], [], 'UNKNOWN'), roster)
    expect(statements[1]?.params).toEqual([
      3,
      'OPEN',
      '8d25602abfde59cdab3f14e7374ffb9b',
      null,
      'SENIOR',
      OPP,
      3,
    ])
  })

  it('the rule version names both stages', () => {
    expect(MATCH_RULE_VERSION).toBe('eval.3+l1.1')
  })

  it('the evaluation record version names the role-match record (senior roles PR 4)', () => {
    expect(EVALUATION_RECORD_VERSION).toBe('rf.3')
    expect(PREVIOUS_EVALUATION_RECORD_VERSION).toBe('rf.2')
  })

  it('the previous record version was advanced with the last bump (review L3 / SR2-L-2)', () => {
    expect(PREVIOUS_EVALUATION_RECORD_VERSION).not.toBe(EVALUATION_RECORD_VERSION)
  })
})

describe('opportunityRoleFamily (r5 Task 6.4c)', () => {
  it('reads an evaluated verdict from layer 1', () => {
    expect(opportunityRoleFamily(evaluated([], [], 'DEVOPS'))).toBe('DEVOPS')
  })

  it('reads an opportunity-level exclusion from its own field', () => {
    expect(opportunityRoleFamily(excludedBy('OPPORTUNITY', 'CLASSIFICATION', 'QA'))).toBe('QA')
  })

  it('fails closed: UNKNOWN is null on both kinds', () => {
    expect(opportunityRoleFamily(evaluated([], [], 'UNKNOWN'))).toBeNull()
    expect(opportunityRoleFamily(excludedBy('OPPORTUNITY', 'CLASSIFICATION', 'UNKNOWN'))).toBeNull()
  })

  it('keeps OTHER, a classified family', () => {
    expect(opportunityRoleFamily(evaluated([], [], 'OTHER'))).toBe('OTHER')
  })
})

describe('opportunitySeniority (backlog 383)', () => {
  it.each(['MIDDLE', 'SENIOR', 'LEAD'] as const)(
    'stores %s from either kind of verdict',
    (level) => {
      expect(opportunitySeniority(evaluated([], [], 'SOFTWARE', level))).toBe(level)
      expect(
        opportunitySeniority(excludedBy('OPPORTUNITY', 'CLASSIFICATION', 'SOFTWARE', level)),
      ).toBe(level)
    },
  )

  it.each(['INTERN', 'JUNIOR', 'EXECUTIVE', 'UNKNOWN'] as const)(
    '%s, a level the column does not have, is UNKNOWN',
    (level) => {
      expect(
        opportunitySeniority(excludedBy('OPPORTUNITY', 'CLASSIFICATION', 'SOFTWARE', level)),
      ).toBe('UNKNOWN')
    },
  )
})

describe('resumeSkills (senior roles PR 4)', () => {
  it('merges content skills with every experience technology, sorted; an empty result is null', () => {
    const merged = resumeSkills(['Golang', 'React'], [{ technologies: ['AWS', 'Go'] }])
    // Sorted, so a senior's skill list is stable between recomputes (and diffable in a snapshot).
    expect(merged).toEqual([...(merged ?? [])].sort())
    // `AWS` canonicalises to its catalog name; `Golang` collapses onto `Go`.
    expect(merged).toEqual(['Amazon Web Services (AWS)', 'Go', 'React'])
    expect(resumeSkills([], [])).toBeNull()
    expect(resumeSkills('not an array', 'not an array')).toBeNull()
  })
})
