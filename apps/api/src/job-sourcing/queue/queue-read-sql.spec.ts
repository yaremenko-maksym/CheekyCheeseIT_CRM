import { createHash } from 'node:crypto'
import type { JobQueueListQuery } from '@crm/shared'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import {
  cardRow,
  duplicateRows,
  filterIdentity,
  likePattern,
  listFilters,
  policySignature,
  queueRowColumns,
  rankSelect,
  scopeTeamIds,
  queueRowJoins,
  seniorOptionRows,
  seniorRows,
  seniorTotal,
  sourceRows,
  sourceTotal,
  triageGrantableRow,
  triageIneligibleRow,
  triagePolicyVersion,
} from './queue-read-sql'
import { MATCH_RULE_VERSION } from '../runtime/recompute-inputs'
import type { JobQueueScope, JobQueueViewScope, LiveSeniorVersion, TeamScope } from './queue-scope'

/** What each fragment binds; that the SQL works on real rows is the integration spec's job. */
const TEAM = '11111111-1111-4111-8111-111111111111'
const TEAM_2 = '22222222-2222-4222-8222-222222222222'
const SEN = '33333333-3333-4333-8333-333333333333'
const SEN_2 = '55555555-5555-4555-8555-555555555555'
const OPP = '44444444-4444-4444-8444-444444444444'
const versions: LiveSeniorVersion[] = [{ seniorId: SEN, profile: 'p', exclusion: 'e' }]
const team: JobQueueScope = {
  kind: 'TEAM',
  teamId: TEAM,
  seniorIds: [SEN],
  versions,
  inputsVersion: 'inputs-1',
  previousInputsVersion: 'inputs-1-prev',
}
const studio: JobQueueScope = { kind: 'STUDIO' }
const team2: TeamScope = {
  ...(team as TeamScope),
  teamId: TEAM_2,
  seniorIds: [SEN_2],
  versions: [],
}
const union: JobQueueViewScope = { kind: 'TEAMS', teams: [team as TeamScope, team2] }
const render = (q: SQL) => {
  const r = new PgDialect().sqlToQuery(q)
  return { text: r.sql.replace(/\s+/g, ' '), params: r.params }
}
const query = (over: Partial<JobQueueListQuery> = {}): JobQueueListQuery => ({
  tab: 'NEW',
  sort: 'relevance',
  limit: 20,
  ...over,
})

describe('likePattern', () => {
  it('wraps the text and makes its wildcards literal', () => {
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%')
  })
})

describe('listFilters', () => {
  it('always filters by the tab, and adds nothing unasked', () => {
    const filters = listFilters(query({ tab: 'SUBMITTED' }), versions)
    expect(filters).toHaveLength(1)
    expect(render(filters[0] as SQL)).toEqual({ text: 'd.tab = $1', params: ['SUBMITTED'] })
  })

  it('search covers title and employer with one escaped pattern', () => {
    const f = render(listFilters(query({ search: 'a%' }), versions)[1] as SQL)
    expect(f.text).toBe('(o.title ILIKE $1 OR o.employer_name ILIKE $2)')
    expect(f.params).toEqual(['%a\\%%', '%a\\%%'])
  })

  it('source looks at the active links only', () => {
    const f = render(listFilters(query({ source: ['DOU_RSS'] }), versions)[1] as SQL)
    expect(f.text).toContain('fs.unlinked_at IS NULL')
    expect(f.text).toContain('fr.source_url IS NOT NULL AND fr.source_type::text IN')
    expect(f.params).toEqual(['["DOU_RSS"]'])
  })

  it('eligibility, availability and activity read their own expression', () => {
    const f = listFilters(
      query({ eligibility: ['LEAD'], availability: ['OPEN'], activity: ['OPENED'] }),
      versions,
    ).map((x) => render(x))
    expect(f[1]?.text).toContain('d.eligibility IN')
    expect(f[1]?.params).toEqual(['["LEAD"]'])
    expect(f[2]?.text).toContain('o.availability::text IN')
    expect(f[2]?.params).toEqual(['["OPEN"]'])
    expect(f[3]?.text).toContain('d.activity IN')
    expect(f[3]?.params).toEqual(['["OPENED"]'])
  })

  it('a senior filter needs a live match of ANY listed senior, never an EXCLUDED row', () => {
    const f = render(listFilters(query({ seniorIds: [SEN, SEN_2] }), versions)[1] as SQL)
    expect(f.text).toContain(`m.outcome IN ('LEAD', 'TRIAGE')`)
    // the uuid column is compared as uuid (its index applies); the ids stay ONE bound parameter
    expect(f.text).toContain(
      'm.senior_id IN (SELECT x::uuid FROM jsonb_array_elements_text($3::jsonb) x)',
    )
    expect(f.params).toContain(JSON.stringify([SEN, SEN_2]))
  })
})

describe('listFilters — salary (sources-17)', () => {
  const rendered = (over: Partial<JobQueueListQuery>) =>
    listFilters(query(over), versions)
      .slice(1)
      .map((x) => render(x))

  it('stated alone is a present currency; not stated alone is an absent one', () => {
    expect(rendered({ salary: ['STATED'] })).toEqual([
      { text: 'o.salary_currency IS NOT NULL', params: [] },
    ])
    expect(rendered({ salary: ['NOT_STATED'] })).toEqual([
      { text: 'o.salary_currency IS NULL', params: [] },
    ])
  })

  it('both at once is no condition at all', () => {
    expect(rendered({ salary: ['STATED', 'NOT_STATED'] })).toEqual([])
  })

  it('a currency and a monthly minimum bind their values against the indexed pair', () => {
    expect(rendered({ salary: ['STATED'], salaryCurrency: 'EUR', salaryMinMonthly: 4000 })).toEqual(
      [
        { text: 'o.salary_currency IS NOT NULL', params: [] },
        { text: 'o.salary_currency = $1', params: ['EUR'] },
        { text: 'o.salary_monthly_top >= $1', params: [4000] },
      ],
    )
  })
})

describe('seniorOptionRows', () => {
  it('a TEAM scope names its own team; the ids are one bound uuid list', () => {
    const r = render(seniorOptionRows([SEN, SEN_2], [TEAM], 200))
    expect(r.text).toBe(
      'SELECT u.id, u.display_name, u.technical_roles, t.id AS team_id, t.name AS team_name FROM users u ' +
        'LEFT JOIN LATERAL ( SELECT t.id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id ' +
        'WHERE tm.user_id = u.id AND tm.left_at IS NULL AND tm.team_id = $1::uuid ' +
        "ORDER BY t.archived_at IS NOT NULL, t.type <> 'SENIOR', t.name, t.id LIMIT 1) t ON TRUE " +
        'WHERE u.id IN (SELECT x::uuid FROM jsonb_array_elements_text($2::jsonb) x) ' +
        'ORDER BY t.name NULLS LAST, t.id, u.display_name, u.id LIMIT $3',
    )
    expect(r.params).toEqual([TEAM, JSON.stringify([SEN, SEN_2]), 200])
  })

  it('a union of teams names the first membership among exactly those teams', () => {
    const r = render(seniorOptionRows([SEN], [TEAM, TEAM_2], 200))
    expect(r.text).toContain(
      'tm.left_at IS NULL AND tm.team_id IN (SELECT x::uuid FROM jsonb_array_elements_text($1::jsonb) x) ORDER BY',
    )
    expect(r.params).toEqual([JSON.stringify([TEAM, TEAM_2]), JSON.stringify([SEN]), 200])
  })

  it('STUDIO names the first live membership, with no team condition', () => {
    const r = render(seniorOptionRows([SEN], null, 200))
    expect(r.text).toContain('tm.left_at IS NULL ORDER BY t.archived_at IS NOT NULL')
    expect(r.params).toEqual([JSON.stringify([SEN]), 200])
  })
})

describe('filterIdentity', () => {
  it('ignores list order, and not much else', () => {
    expect(
      filterIdentity(query({ source: ['DOU_RSS', 'REMOTEOK_API'], seniorIds: [SEN, SEN_2] })),
    ).toEqual(
      filterIdentity(query({ source: ['REMOTEOK_API', 'DOU_RSS'], seniorIds: [SEN_2, SEN] })),
    )
  })
  it('a different set of seniors is a different identity', () => {
    expect(filterIdentity(query({ seniorIds: [SEN] }))).not.toEqual(
      filterIdentity(query({ seniorIds: [SEN, SEN_2] })),
    )
  })
  it('holds every filter, with the absent ones explicit', () => {
    expect(filterIdentity(query())).toEqual(['NEW', null, [], [], [], [], []])
    expect(
      filterIdentity(
        query({
          tab: 'HIDDEN',
          search: 's',
          source: ['REMOTEOK_API'],
          eligibility: ['TRIAGE', 'LEAD'],
          availability: ['OPEN', 'CLOSED'],
          activity: ['OPENED', 'NOT_OPENED'],
          seniorIds: [SEN_2, SEN],
        }),
      ),
    ).toEqual([
      'HIDDEN',
      's',
      ['REMOTEOK_API'],
      ['LEAD', 'TRIAGE'],
      ['CLOSED', 'OPEN'],
      ['NOT_OPENED', 'OPENED'],
      [SEN, SEN_2],
    ])
  })
  it('does not reorder the query it was given', () => {
    const q = query({ eligibility: ['TRIAGE', 'LEAD'] })
    filterIdentity(q)
    expect(q.eligibility).toEqual(['TRIAGE', 'LEAD'])
  })
  it('the published sort extends the identity; relevance leaves it exactly as it was', () => {
    const plain = ['NEW', null, [], [], [], [], []]
    expect(filterIdentity(query({ sort: 'relevance' }))).toEqual(plain)
    expect(filterIdentity(query({ sort: 'published' }))).toEqual([...plain, { sort: 'published' }])
    // after the salary part, so the two extensions never read as one another
    expect(filterIdentity(query({ sort: 'published', salary: ['STATED'] }))).toEqual([
      ...plain,
      [['STATED'], null, null],
      { sort: 'published' },
    ])
  })
  it('sources-17: a salary filter extends the identity; without one it stays as it was', () => {
    const plain = ['NEW', null, [], [], [], [], []]
    expect(filterIdentity(query({ salary: ['STATED'] }))).toEqual([
      ...plain,
      [['STATED'], null, null],
    ])
    expect(filterIdentity(query({ salaryCurrency: 'EUR', salaryMinMonthly: 4000 }))).toEqual([
      ...plain,
      [[], 'EUR', 4000],
    ])
    // each salary key alone opens the salary part (the schema refuses a lone minimum upstream)
    expect(filterIdentity(query({ salaryMinMonthly: 4000 }))).toEqual([...plain, [[], null, 4000]])
    expect(filterIdentity(query({ salary: ['STATED', 'NOT_STATED'] }))).toEqual(
      filterIdentity(query({ salary: ['NOT_STATED', 'STATED'] })),
    )
    expect(filterIdentity(query({ salaryCurrency: 'EUR' }))).not.toEqual(
      filterIdentity(query({ salaryCurrency: 'USD' })),
    )
    expect(filterIdentity(query({ salaryCurrency: 'EUR', salaryMinMonthly: 4000 }))).not.toEqual(
      filterIdentity(query({ salaryCurrency: 'EUR', salaryMinMonthly: 4001 })),
    )
  })
})

describe('the triage eligibility fragment the grant and the ADMIN card share (426, CR-M-1)', () => {
  const ineligible =
    "(o.availability IN ('CLOSED', 'EXPIRED') OR (o.evaluated_revision = o.revision AND o.evaluation_verdict = 'EXCLUDED') IS TRUE OR EXISTS (SELECT 1 FROM job_opportunity_matches m JOIN jsonb_to_recordset($1::jsonb) AS v(senior_id uuid, profile text, exclusion text) ON v.senior_id = m.senior_id WHERE m.opportunity_id = o.id AND m.opportunity_revision = o.revision AND m.senior_profile_version = v.profile AND m.exclusion_version = v.exclusion AND m.rule_version = $2 AND m.outcome = 'LEAD'))"
  const params = [
    JSON.stringify([{ senior_id: SEN, profile: 'p', exclusion: 'e' }]),
    MATCH_RULE_VERSION,
    OPP,
  ]
  it('the grant reads CLOSED/EXPIRED, EXCLUDED-at-revision or a live LEAD of the given roster', () => {
    expect(render(triageIneligibleRow(versions, OPP))).toEqual({
      text: `SELECT ${ineligible} AS ineligible FROM job_opportunities o WHERE o.id = $3::uuid`,
      params,
    })
  })
  it('the card adds only the manual-card refusal, and negates the same fragment', () => {
    expect(render(triageGrantableRow(versions, OPP))).toEqual({
      text: `SELECT (o.manual_team_id IS NULL AND NOT ${ineligible}) AS grantable FROM job_opportunities o WHERE o.id = $3::uuid`,
      params,
    })
  })
})

describe('triagePolicyVersion (backlog 425)', () => {
  const base = triagePolicyVersion(versions, 'm1')
  it('is a positive int the policy_version column holds', () => {
    expect(Number.isInteger(base)).toBe(true)
    expect(base).toBeGreaterThanOrEqual(1)
    expect(base).toBeLessThanOrEqual(2147483647)
  })
  it('is the first 32 bits of sha-256(studio signature, membership), folded into 1..2^31-1', () => {
    const hex = createHash('sha256')
      .update(JSON.stringify([policySignature(studio, versions), 'm1']))
      .digest('hex')
    expect(base).toBe((Number.parseInt(hex.slice(0, 8), 16) % 2147483647) + 1)
  })
  it('is stable for the same inputs', () => {
    expect(triagePolicyVersion([...versions], 'm1')).toBe(base)
  })
  it.each([
    ['another membership', versions, 'm2'],
    ['another profile version', [{ ...versions[0], profile: 'p2' }], 'm1'],
    ['another exclusion version', [{ ...versions[0], exclusion: 'e2' }], 'm1'],
    ['a roster without the senior', [], 'm1'],
  ])('changes with %s', (_label, v, membership) => {
    expect(triagePolicyVersion(v as LiveSeniorVersion[], membership)).not.toBe(base)
  })
})

describe('scopeTeamIds', () => {
  it("a union's member team ids, in its order; any other scope has none", () => {
    expect(scopeTeamIds(union)).toEqual([TEAM, TEAM_2])
    expect(scopeTeamIds(team)).toBeNull()
    expect(scopeTeamIds(studio)).toBeNull()
  })
})

describe('policySignature', () => {
  const base = () => policySignature(team, versions)
  it('is a hex digest the generation column can hold', () => {
    expect(base()).toMatch(/^[0-9a-f]{64}$/)
  })
  it('is the sha-256 of the kind, the team, the rule version, the versions and the inputs version', () => {
    const json = JSON.stringify(['TEAM', TEAM, MATCH_RULE_VERSION, versions, 'inputs-1'])
    expect(policySignature(team, versions)).toBe(createHash('sha256').update(json).digest('hex'))
  })
  it('is stable for the same inputs', () => {
    expect(policySignature({ ...team }, [...versions])).toBe(base())
  })
  it.each([
    ['another team', { ...team, teamId: TEAM_2 } as JobQueueScope, versions],
    ['the studio', studio, versions],
    ['another profile version', team, [{ ...versions[0], profile: 'p2' }]],
    ['another exclusion version', team, [{ ...versions[0], exclusion: 'e2' }]],
    ['a roster without the senior', team, []],
  ])('changes with %s', (_label, scope, v) => {
    expect(policySignature(scope, v as LiveSeniorVersion[])).not.toBe(base())
  })
  it('a union is the sha-256 of its member team ids, so another set of teams is another signature', () => {
    const json = JSON.stringify([
      'TEAMS',
      [TEAM, TEAM_2],
      MATCH_RULE_VERSION,
      versions,
      'inputs-1',
      'inputs-1',
    ])
    expect(policySignature(union, versions)).toBe(createHash('sha256').update(json).digest('hex'))
  })
  // Backlog 352a: a studio keyword-exclusion change moves the live inputs version, so a served
  // generation and its page-2 cursors go stale (409) on the team paths.
  it('changes with the studio keyword-exclusion inputs version, for a team and a union', () => {
    const moved = { ...(team as TeamScope), inputsVersion: 'inputs-2' }
    expect(policySignature(moved, versions)).not.toBe(base())
    const movedUnion: JobQueueViewScope = {
      kind: 'TEAMS',
      teams: [moved, { ...team2, inputsVersion: 'inputs-2' }],
    }
    expect(policySignature(movedUnion, versions)).not.toBe(policySignature(union, versions))
  })
  it('a previous-format inputs version alone does not change it', () => {
    const prev = { ...(team as TeamScope), previousInputsVersion: 'other-prev' }
    expect(policySignature(prev, versions)).toBe(base())
  })
  it('STUDIO keeps its pre-352a digest byte for byte (triagePolicyVersion folds it)', () => {
    const json = JSON.stringify(['STUDIO', null, MATCH_RULE_VERSION, versions])
    expect(policySignature(studio, versions)).toBe(createHash('sha256').update(json).digest('hex'))
  })
})

describe('field scoping — what each read binds', () => {
  it('match-derived counts use the scope versions only', () => {
    const joins = render(queueRowJoins(team, versions))
    expect(joins.params).toContain(
      JSON.stringify([{ senior_id: SEN, profile: 'p', exclusion: 'e' }]),
    )
    expect(joins.text).toContain('m.senior_profile_version = v.profile')
    expect(joins.text).toContain('m.exclusion_version = v.exclusion')
    expect(joins.text).toContain(`m.evidence->>'stage' = 'SCOPED_RESTRICTIONS'`)
  })

  it('the row keyword evidence is the TECH_MATCH / ROLE_MATCH reasons and skillOverlap of LEAD rows of the scope versions', () => {
    const columns = render(queueRowColumns(versions))
    expect(columns.params).toContain(
      JSON.stringify([{ senior_id: SEN, profile: 'p', exclusion: 'e' }]),
    )
    expect(columns.text).toContain(
      `(SELECT jsonb_agg(jsonb_build_object('reasons', jsonb_path_query_array(m.evidence, 'strict $.reasons[*] ? (@.code == "TECH_MATCH" || @.code == "ROLE_MATCH")', '{}', true), 'skillOverlap', m.evidence -> 'skillOverlap')) FROM job_opportunity_matches m`,
    )
    expect(columns.text).toContain(
      `m.rule_version = $2 AND m.outcome = 'LEAD') AS matched_evidence`,
    )
    expect(columns.text).toContain('o.seniority')
    expect(render(cardRow(team, versions, OPP)).text).toContain(') AS matched_evidence')
  })

  it('sources-17: a row reads the four salary columns the wire carries, never the derived top', () => {
    const { text } = render(queueRowColumns(versions))
    expect(text).toContain('o.salary_min, o.salary_max, o.salary_currency, o.salary_period')
    expect(text).not.toContain('salary_monthly_top')
  })

  it('backlog 414: a row reads the evaluation the list item derives `excluded` from', () => {
    const { text } = render(queueRowColumns(versions))
    expect(text).toContain(
      '(o.evaluated_revision = o.revision) IS TRUE AS evaluated_current, o.evaluation_verdict',
    )
  })

  it('the tab counts never aggregate evidence: the joins carry no blob (SO-1)', () => {
    const { text } = render(queueRowJoins(team, versions))
    expect(text).not.toContain('jsonb_agg')
    expect(text).not.toContain('matched_evidence')
  })

  it('workflow rows of a TEAM scope name that team: submissions, dismissals, opens', () => {
    const { text } = render(queueRowJoins(team, versions))
    for (const column of ['AND a.team_id = $', 'AND d.team_id = $', 'AND qa.team_id = $']) {
      expect(text).toContain(column)
    }
    expect(text).toContain(`qa.kind = 'OPENED'`)
    expect(text).toContain(`a.state = 'TAKEN'`)
    expect(text).toContain('d.undone_at IS NULL')
  })

  it('a STUDIO scope hides on a STUDIO dismissal, not on a team one', () => {
    const { text, params } = render(queueRowJoins(studio, []))
    expect(text).toContain('d.scope_kind = $')
    expect(params).toContain('STUDIO')
  })

  it('the rank reads LEAD rows of the given versions only', () => {
    const { text, params } = render(rankSelect(versions))
    expect(text).toContain(`m.outcome = 'LEAD'`)
    expect(params).toContain(JSON.stringify([{ senior_id: SEN, profile: 'p', exclusion: 'e' }]))
  })

  it('the rank is the best senior score only: no count term (eval.3)', () => {
    const { text, params } = render(rankSelect(versions))
    expect(text).not.toContain('count(')
    expect(params).not.toContain(10)
  })

  it('the rank is clamped to the 1000 ceiling rankScore documents', () => {
    const { text, params } = render(rankSelect(versions))
    expect(text).toMatch(
      /^SELECT LEAST\(COALESCE\(max\(\(m\.evidence->>'score'\)::int\), 0\), \$\d+::int\)::int AS score/,
    )
    expect(params).toEqual(expect.arrayContaining([1000]))
  })

  it('a match counts only at the current revision, under the current rule (SR-L-2)', () => {
    const { text, params } = render(rankSelect(versions))
    expect(text).toContain('m.opportunity_id = o.id AND m.opportunity_revision = o.revision')
    expect(text).toContain(
      'm.senior_profile_version = v.profile AND m.exclusion_version = v.exclusion',
    )
    expect(text).toContain('AND m.rule_version = $')
    expect(params).toContain(MATCH_RULE_VERSION)
  })

  it('the primary source has a URL and is the first active link (SR-L-2)', () => {
    const { text } = render(queueRowJoins(team, versions))
    expect(text).toContain(
      'WHERE s.opportunity_id = o.id AND s.unlinked_at IS NULL AND r.source_url IS NOT NULL ORDER BY s.linked_at, s.source_record_id LIMIT 1',
    )
  })

  it('a row needs an active source or a manual team; a manual card has no source (Phase 6)', () => {
    const { text } = render(queueRowJoins(team, versions))
    expect(text).toContain(
      'LEFT JOIN LATERAL ( SELECT s.source_record_id, r.source_type, r.source_url,',
    )
    expect(text).not.toMatch(/(^|[^T]) JOIN LATERAL \( SELECT s\.source_record_id/)
    expect(text).toContain(
      ') d ON (src.source_record_id IS NOT NULL OR o.manual_team_id IS NOT NULL)',
    )
    expect(render(cardRow(team, versions, OPP)).text).toContain(
      'src.total AS source_total, o.application_url,',
    )
  })

  it('the foreign-submission marker is correlated to this senior on this opportunity (SR-M-1)', () => {
    const { text } = render(seniorRows(team, versions, OPP, undefined, 201))
    expect(text).toContain(
      "FROM job_queue_assignments f WHERE f.opportunity_id = o.id AND f.senior_id = ms.senior_id AND f.state = 'TAKEN' AND (f.team_id = $",
    )
    expect(text).toContain(') IS NOT TRUE ) AS submitted_elsewhere')
  })

  it('a card row is re-checked for visibility and uses this scope for the newer-than check', () => {
    const { text, params } = render(cardRow(team, versions, OPP))
    expect(text).toContain('FROM job_opportunity_team_triage g')
    expect(text).toContain('::job_queue_scope_kind AND g.team_id = $')
    expect(text).toContain(`WHERE m.opportunity_id = o.id AND m.outcome = 'LEAD'`)
    expect(text).toContain('b.text AS description')
    expect(params).toEqual(expect.arrayContaining([OPP, TEAM, 'TEAM']))
  })

  it('card seniors select submission columns through the own-scope join only', () => {
    const { text, params } = render(seniorRows(team, versions, OPP, undefined, 201))
    expect(text).toContain(
      `LEFT JOIN job_queue_assignments a ON a.opportunity_id = o.id AND a.senior_id = ms.senior_id AND a.team_id = $`,
    )
    expect(text).toContain(`AND f.state = 'TAKEN' AND (f.team_id = $`)
    expect(text).toContain(') IS NOT TRUE')
    expect(text).toContain('AND TRUE ORDER BY ms.senior_id')
    expect(params).toEqual(expect.arrayContaining([OPP, TEAM, 201]))
  })

  it('card seniors resume after the given key', () => {
    const { text, params } = render(seniorRows(team, versions, OPP, SEN, 201))
    expect(text).toContain('ms.senior_id > $')
    expect(params).toContain(SEN)
  })

  it('the senior total counts the same matched set', () => {
    const { text, params } = render(seniorTotal(team, versions, OPP))
    expect(text).toContain(`m.outcome IN ('LEAD', 'TRIAGE')`)
    expect(params).toContain(OPP)
  })

  it("a manual card's own TAKEN submissions join the senior set, team-scoped (found on PR #1332)", () => {
    for (const q of [
      seniorTotal(team, versions, OPP),
      seniorRows(team, versions, OPP, undefined, 201),
    ]) {
      const { text, params } = render(q)
      expect(text).toContain(
        'UNION ALL SELECT ta.senior_id, NULL::jsonb FROM job_queue_assignments ta JOIN jsonb_to_recordset(',
      )
      expect(text).toContain(
        "ON v.senior_id = ta.senior_id WHERE o.manual_team_id IS NOT NULL AND ta.opportunity_id = o.id AND ta.state = 'TAKEN' AND ta.team_id = $",
      )
      expect(params).toContain(TEAM)
    }
    expect(render(seniorTotal(studio, versions, OPP)).text).toContain(
      "ta.state = 'TAKEN' AND TRUE) ms",
    )
  })

  it('sources are the active links of this opportunity', () => {
    const page = render(sourceRows(OPP, undefined, 21))
    expect(page.text).toContain('s.unlinked_at IS NULL AND r.source_url IS NOT NULL')
    expect(page.text).toContain('AND TRUE ORDER BY s.source_record_id')
    expect(page.params).toEqual([OPP, 21])
    expect(render(sourceRows(OPP, SEN, 21)).params).toEqual([OPP, SEN, 21])
    expect(render(sourceTotal(OPP)).params).toEqual([OPP])
  })

  it('duplicates are filtered by visibility in this scope, per duplicate', () => {
    const { text, params } = render(duplicateRows(team, OPP, 5))
    expect(text).toContain(
      'JOIN job_opportunities dup ON (dup.id = o.id OR (o.employer_key IS NOT NULL AND dup.employer_key = o.employer_key AND dup.title_key = o.title_key)) AND dup.id <> o.id',
    )
    expect(text).toContain('m.opportunity_id = dup.id')
    // SR-M-2: a vacancy-retention tombstone is a duplicate-guard row only, never listed as one.
    expect(text).toContain(`AND NOT (dup.field_revisions @> '{"retention":"TOMBSTONE"}'::jsonb)`)
    expect(params).toEqual(expect.arrayContaining([OPP, TEAM, 5]))
  })

  it('a duplicate names only the live submissions of this scope, sorted (Task 7.3b)', () => {
    const { text } = render(duplicateRows(team, OPP, 5))
    expect(text).toContain(
      `(SELECT coalesce(jsonb_agg(su.display_name ORDER BY su.display_name, su.id), '[]'::jsonb) FROM users su WHERE su.id IN (SELECT da.senior_id FROM job_queue_assignments da WHERE da.opportunity_id = dup.id AND da.state = 'TAKEN' AND da.team_id = $`,
    )
    expect(text).toContain('AS submitted_senior_names')
    // each senior once: a STUDIO view sees every team's submission of the same senior
    expect(render(duplicateRows(studio, OPP, 5)).text).toContain(
      `da.state = 'TAKEN' AND TRUE)) AS submitted_senior_names`,
    )
  })

  it('the card row carries last seen, the stack, the manual team and its own dismissal (Task 7.3b)', () => {
    const { text, params } = render(cardRow(team, versions, OPP))
    expect(text).toContain('o.last_observed_at, o.stack_keywords, o.manual_team_id')
    // SPEC-H-1: the no-match reason reads own TRIAGE rows, the employer check and the evaluation
    expect(text).toContain("count(*) FILTER (WHERE m.outcome = 'TRIAGE') AS triaged")
    expect(text).toContain('stats.triaged, o.employer_verified,')
    // backlog 414: the evaluation columns come with every queue row now, so the card reads them once
    expect(text.match(/AS evaluated_current/g)).toHaveLength(1)
    // SPEC-M-1: the primary source's own employment text, from its latest revision
    expect(text).toContain(
      "(SELECT rv.normalized->>'employmentType' FROM job_source_records sr JOIN job_source_record_revisions rv ON rv.id = sr.latest_revision_id WHERE sr.id = src.source_record_id) AS employment_type",
    )
    expect(text).toContain(
      'LEFT JOIN LATERAL ( SELECT dm.version FROM job_queue_dismissals dm WHERE dm.opportunity_id = o.id AND dm.scope_kind = $',
    )
    expect(text).toContain('::job_queue_scope_kind AND dm.team_id IS NOT DISTINCT FROM $')
    expect(text).toContain('dis.version AS dismissal_version')
    expect(text).toContain('::uuid LIMIT 1 ) dis ON TRUE')
    expect(params).toEqual(expect.arrayContaining([OPP, TEAM, 'TEAM']))
  })

  it("the card's dismissal binds the scope's own kind and team: a TEAM its id, a STUDIO null", () => {
    const bound = (q: SQL, marker: string) => {
      const { text, params } = render(q)
      const at = new RegExp(`${marker} \\$(\\d+)`).exec(text)
      expect(at).not.toBeNull()
      return params[Number(at![1]) - 1]
    }
    expect(bound(cardRow(team, versions, OPP), 'dm.scope_kind =')).toBe('TEAM')
    expect(bound(cardRow(team, versions, OPP), 'dm.team_id IS NOT DISTINCT FROM')).toBe(TEAM)
    expect(bound(cardRow(studio, [], OPP), 'dm.scope_kind =')).toBe('STUDIO')
    expect(bound(cardRow(studio, [], OPP), 'dm.team_id IS NOT DISTINCT FROM')).toBeNull()
  })

  it("a union's card carries the dismissal of the team undo names, and none without one", () => {
    const owned = render(cardRow(union, versions, OPP, team2))
    const at = (marker: string) => {
      const m = new RegExp(`${marker} \\$(\\d+)`).exec(owned.text)
      expect(m).not.toBeNull()
      return owned.params[Number(m![1]) - 1]
    }
    expect(at('dm.scope_kind =')).toBe('TEAM')
    expect(at('dm.team_id IS NOT DISTINCT FROM')).toBe(TEAM_2)
    // no owner named: the union itself is never a dismissal row, so the card carries none
    for (const q of [cardRow(union, versions, OPP), cardRow(team, versions, OPP, null)])
      expect(render(q).text).toContain('WHERE dm.opportunity_id = o.id AND FALSE LIMIT 1')
    expect(render(cardRow({ kind: 'NONE' }, [], OPP)).text).toContain(
      'WHERE dm.opportunity_id = o.id AND FALSE LIMIT 1',
    )
  })

  it("a union's list row is hidden by its member teams' TEAM dismissals", () => {
    const { text, params } = render(queueRowJoins(union, versions))
    const m = /d\.scope_kind = \$(\d+)::job_queue_scope_kind/.exec(text)
    expect(m).not.toBeNull()
    expect(params[Number(m![1]) - 1]).toBe('TEAM')
    expect(text).toContain('(d.team_id = $')
    expect(params).toEqual(expect.arrayContaining([TEAM, TEAM_2]))
  })

  it('card seniors name a team only in the STUDIO scope (Task 7.3b)', () => {
    const t = render(seniorRows(team, versions, OPP, undefined, 201)).text
    expect(t).not.toContain('team_members')
    expect(t).not.toContain('AS team_name')
    // nothing at all in either slot, not merely no team columns
    expect(t).toMatch(/\) AS submitted_elsewhere FROM /)
    expect(t).toContain('JOIN users u ON u.id = ms.senior_id LEFT JOIN job_queue_assignments a')
    const s = render(seniorRows(studio, versions, OPP, undefined, 201)).text
    expect(s).toContain(') AS submitted_elsewhere, st.id AS team_id, st.name AS team_name FROM ')
    expect(s).toContain(
      'JOIN users u ON u.id = ms.senior_id LEFT JOIN LATERAL ( SELECT t.id, t.name',
    )
    expect(s).toContain(
      "LEFT JOIN LATERAL ( SELECT t.id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ms.senior_id AND tm.left_at IS NULL ORDER BY t.archived_at IS NOT NULL, t.type <> 'SENIOR', t.name, t.id LIMIT 1) st ON TRUE",
    )
  })
})
