import { NotFoundException } from '@nestjs/common'
import { getTableColumns } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { describe, expect, it, vi } from 'vitest'
import { budgetWindowStart } from '@crm/shared'
import type { HrAccessService } from '../common/hr-access.service'
import type { DatabaseService } from '../database/database.service'
import { jobExclusionFilters, jobPostings } from '../database/schema'
import type { DouRssProvider } from './dou.provider'
import type { NormalizedPosting } from './job-source.provider'
import { JobSourcingService } from './job-sourcing.service'
import { JobSourceBudgetExhaustedError } from './source-budget.error'

/**
 * What a legacy collection asks the database for: the real drizzle query builder over a driver that
 * records each statement and answers it from a table of rows. The integration specs prove the same
 * statements against Postgres; these cases pin which ones are sent and with which values.
 */

const SOURCE_ID = '00000000-0000-4000-8000-0000000000f1'
const SENIOR_ID = '00000000-0000-4000-8000-0000000000e1'
const POSTING_ID = '00000000-0000-4000-8000-0000000000d1'
const TODAY = () => budgetWindowStart(new Date(), 'DAY')

const POSTING: NormalizedPosting = {
  sourceType: 'DOU_RSS',
  externalId: 'ext-1',
  url: 'https://jobs.example.test/1',
  title: 'React Developer',
  companyName: 'Acme',
  companyNameNormalized: 'acme',
  location: 'Kyiv',
  descriptionMd: 'Body',
  publishedAt: new Date('2026-12-01T09:30:00.000Z'),
  fingerprint: 'fp-1',
}

interface Statement {
  readonly text: string
  readonly params: unknown[]
}

/** The row `INSERT INTO job_postings … RETURNING *` gives back, in column order. */
const storedPosting = (): unknown[] => {
  const publishedAt = POSTING.publishedAt?.toISOString()
  const row: Record<string, unknown> = {
    ...POSTING,
    publishedAt,
    id: POSTING_ID,
    sourceId: SOURCE_ID,
  }
  return Object.keys(getTableColumns(jobPostings)).map((name) => row[name] ?? null)
}

const exclusionRow = (row: Record<string, unknown>): unknown[] =>
  Object.keys(getTableColumns(jobExclusionFilters)).map((name) =>
    name === 'createdAt' ? '2026-12-01T00:00:00.000Z' : (row[name] ?? null),
  )

interface Answers {
  /** Rows of each budget UPDATE, in order; the last one repeats. */
  readonly charges?: unknown[][][]
  readonly duplicate?: boolean
  /** `[seniorId, kind, value]` rows of `job_exclusion_filters`. */
  readonly exclusions?: [string | null, 'COMPANY' | 'KEYWORD', string][]
  /** `[seniorId, companyName]` rows of `projects`. */
  readonly projects?: [string, string][]
  readonly seniors?: string[]
}

function collection(answers: Answers = {}) {
  const statements: Statement[] = []
  const charges = [...(answers.charges ?? [[[SOURCE_ID]]])]
  const answer = (text: string): unknown[][] => {
    if (text.startsWith('update "job_sources"') && text.includes('"budget_used"')) {
      return (charges.length > 1 ? charges.shift() : charges[0]) ?? []
    }
    if (text.startsWith('insert into "job_postings"')) {
      return answers.duplicate === true ? [] : [storedPosting()]
    }
    if (text.startsWith('select distinct'))
      return (answers.seniors ?? [SENIOR_ID]).map((id) => [id])
    if (text.startsWith('insert into "job_suggestions"')) return [['suggestion-1']]
    if (text.includes('from "job_exclusion_filters"')) {
      return (answers.exclusions ?? []).map(([seniorId, kind, value], i) =>
        exclusionRow({ id: `x-${i}`, seniorId, kind, value, normalizedValue: value.toLowerCase() }),
      )
    }
    if (text.includes('from "projects"')) {
      return (answers.projects ?? []).map(([seniorId, company]) => [seniorId, 'P', company, null])
    }
    return []
  }
  const db = drizzle(async (text, params) => {
    statements.push({ text, params })
    return { rows: answer(text) }
  })
  const collect = vi.fn().mockResolvedValue([POSTING])
  const service = new JobSourcingService(
    { db } as unknown as DatabaseService,
    {} as unknown as HrAccessService,
    { type: 'DOU_RSS', collect } as unknown as DouRssProvider,
  )
  const sent = (start: string) => statements.filter((s) => s.text.startsWith(start))
  const chargesSent = () =>
    sent('update "job_sources"').filter((s) => s.text.includes('"budget_used"'))
  return { service, collect, sent, chargesSent }
}

const limited = (budgetUsed: number | null, budgetWindowStartedAt: Date | null) => ({
  id: SOURCE_ID,
  type: 'DOU_RSS' as const,
  config: {},
  budgetLimit: 10,
  budgetWindow: 'DAY' as const,
  budgetUsed,
  budgetWindowStartedAt,
})
const UNLIMITED = { id: SOURCE_ID, type: 'DOU_RSS' as const, config: {} }

const whereOf = (s: Statement | undefined) => s?.text.split(' where ')[1]

describe('the budget charge of a collection', () => {
  it('takes one unit off a counted window, only while the row still holds the count and window it read', async () => {
    const { service, chargesSent } = collection()
    await service.collectSource(limited(4, TODAY()))

    expect(chargesSent()).toHaveLength(1)
    const [charge] = chargesSent()
    expect(charge?.params.slice(0, 2)).toEqual([5, TODAY().toISOString()])
    expect(whereOf(charge)).toMatch(
      /^\("job_sources"\."id" = \$\d+ and "job_sources"\."budget_used" = \$\d+ and "job_sources"\."budget_window_started_at" = \$\d+\) returning "id"$/,
    )
    expect(charge?.params.slice(-3)).toEqual([SOURCE_ID, 4, TODAY().toISOString()])
  })

  it('opens the window of a source that never spent, only while no other run opened it', async () => {
    const { service, chargesSent } = collection()
    await service.collectSource(limited(null, null))

    expect(chargesSent()).toHaveLength(1)
    const [charge] = chargesSent()
    expect(charge?.params.slice(0, 2)).toEqual([1, TODAY().toISOString()])
    expect(whereOf(charge)).toMatch(
      /"budget_used" = \$\d+ and "job_sources"\."budget_window_started_at" is null\)/,
    )
    expect(charge?.params.slice(-2)).toEqual([SOURCE_ID, 0])
  })

  it('charges nothing for a source without a limit, and collects', async () => {
    const { service, chargesSent, collect } = collection()
    await expect(service.collectSource(UNLIMITED)).resolves.toMatchObject({ created: 1 })
    expect(chargesSent()).toEqual([])
    expect(collect).toHaveBeenCalledTimes(1)
  })

  it('names the limit and the reset of a spent window, and asks the provider for nothing', async () => {
    const { service, chargesSent, collect } = collection()
    const refusal = await service.collectSource(limited(10, TODAY())).catch((e: unknown) => e)

    expect(refusal).toBeInstanceOf(JobSourceBudgetExhaustedError)
    expect(refusal).toMatchObject({ limit: 10, sourceType: 'DOU_RSS' })
    expect((refusal as JobSourceBudgetExhaustedError).resetsAt?.getTime()).toBeGreaterThan(
      TODAY().getTime(),
    )
    expect(chargesSent()).toEqual([])
    expect(collect).not.toHaveBeenCalled()
  })

  it('stops with "not found" when the source was deleted between the read and the charge', async () => {
    const { service, collect } = collection({ charges: [[]] })
    const refusal = await service.collectSource(limited(4, TODAY())).catch((e: unknown) => e)
    expect(refusal).toBeInstanceOf(NotFoundException)
    expect((refusal as NotFoundException).message).toContain('DOU_RSS')
    expect(collect).not.toHaveBeenCalled()
  })
})

describe('what a legacy collection stores', () => {
  it('stores the posting under its source and counts a known fingerprint as a duplicate', async () => {
    const { service, sent } = collection({ duplicate: true })
    await expect(service.collectSource(UNLIMITED)).resolves.toEqual({
      sourceType: 'DOU_RSS',
      fetched: 1,
      created: 0,
      duplicates: 1,
      invalid: 0,
      merged: 0,
      filtered: 0,
      suggestionsCreated: 0,
    })

    const [insert] = sent('insert into "job_postings"')
    expect(insert?.text).toContain('on conflict ("fingerprint") do nothing')
    expect(insert?.params).toEqual([
      'DOU_RSS',
      SOURCE_ID,
      'ext-1',
      'https://jobs.example.test/1',
      'React Developer',
      'Acme',
      'acme',
      'Kyiv',
      'Body',
      '2026-12-01T09:30:00.000Z',
      'fp-1',
    ])
    // Nothing new to offer: the seniors are not even looked up.
    expect(sent('select distinct')).toEqual([])
    expect(sent('insert into "job_suggestions"')).toEqual([])
  })

  it('offers a new posting to the eligible senior', async () => {
    const { service, sent } = collection()
    await expect(service.collectSource(UNLIMITED)).resolves.toMatchObject({
      created: 1,
      suggestionsCreated: 1,
    })
    const [eligible] = sent('select distinct')
    expect(whereOf(eligible)).toBe(
      '("users"."role" = $1 and "users"."archived_at" is null and "team_members"."left_at" is null)',
    )
    expect(eligible?.params).toEqual(['SENIOR'])
    const offers = sent('insert into "job_suggestions"')
    expect(offers.map((s) => s.params)).toEqual([[POSTING_ID, SENIOR_ID]])
    expect(offers[0]?.text).toMatch(/on conflict do nothing returning "id"$/)
  })

  it('does not offer a posting the exclusions of that senior cover', async () => {
    const { service, sent } = collection({
      exclusions: [[SENIOR_ID, 'COMPANY', 'Acme']],
    })
    await expect(service.collectSource(UNLIMITED)).resolves.toMatchObject({
      created: 1,
      suggestionsCreated: 0,
    })
    expect(sent('insert into "job_suggestions"')).toEqual([])
  })
})

describe('the exclusion sets of many seniors', () => {
  const OTHER = '00000000-0000-4000-8000-0000000000e2'
  const STRANGER = '00000000-0000-4000-8000-0000000000e3'
  const offered = (sent: ReturnType<typeof collection>['sent']) =>
    sent('insert into "job_suggestions"').flatMap((s) => s.params)

  it('are read by two queries however many seniors there are, and offered in one insert', async () => {
    const { service, sent } = collection({ seniors: [SENIOR_ID, OTHER] })
    await service.collectSource(UNLIMITED)

    const reads = sent('select').filter((s) =>
      /from "(job_exclusion_filters|projects)"/.test(s.text),
    )
    expect(reads.map((s) => [whereOf(s), s.params])).toEqual([
      [
        '("job_exclusion_filters"."senior_id" is null or "job_exclusion_filters"."senior_id" in ($1, $2))',
        [SENIOR_ID, OTHER],
      ],
      ['"projects"."senior_id" in ($1, $2)', [SENIOR_ID, OTHER]],
    ])
    expect(sent('insert into "job_suggestions"')).toHaveLength(1)
    expect(offered(sent)).toEqual([POSTING_ID, SENIOR_ID, POSTING_ID, OTHER])
  })

  it.each([
    [
      'an own row covers only its senior',
      { exclusions: [[SENIOR_ID, 'COMPANY', 'Acme']] },
      [OTHER],
    ],
    ['a project covers only its senior', { projects: [[OTHER, 'Acme']] }, [SENIOR_ID]],
    ['a global row covers everyone', { exclusions: [[null, 'COMPANY', 'Acme']] }, []],
  ] as [string, Answers, string[]][])('%s', async (_name, answers, expected) => {
    const { service, sent } = collection({ ...answers, seniors: [SENIOR_ID, OTHER] })
    await service.collectSource(UNLIMITED)
    expect(offered(sent)).toEqual(expected.flatMap((id) => [POSTING_ID, id]))
  })

  it('hold the manual rows in row order, then the projects, and ignore a senior nobody asked for', async () => {
    const { service } = collection({
      exclusions: [
        [SENIOR_ID, 'KEYWORD', 'php'],
        [null, 'COMPANY', 'Globex'],
        [STRANGER, 'COMPANY', 'Initech'],
      ],
      projects: [
        [SENIOR_ID, 'Acme'],
        [STRANGER, 'Umbrella'],
      ],
    })
    const sets = await service.buildExclusionSets([SENIOR_ID, OTHER])
    expect([...sets].map(([id, set]) => [id, set.map((e) => e.value)])).toEqual([
      [SENIOR_ID, ['php', 'Globex', 'Acme']],
      [OTHER, ['Globex']],
    ])
  })

  it('match an id given in upper case to the lower-case rows', async () => {
    const { service } = collection({
      exclusions: [[SENIOR_ID, 'KEYWORD', 'php']],
      projects: [[SENIOR_ID, 'Acme']],
    })
    const set = await service.buildExclusionSet(SENIOR_ID.toUpperCase())
    expect(set.map((e) => e.value)).toEqual(['php', 'Acme'])
  })

  it('ask nothing for no seniors', async () => {
    const { service, sent } = collection({ seniors: [] })
    await expect(service.collectSource(UNLIMITED)).resolves.toMatchObject({ suggestionsCreated: 0 })
    expect(sent('select').filter((s) => s.text.includes('"job_exclusion_filters"'))).toEqual([])
    expect(sent('insert into "job_suggestions"')).toEqual([])
  })

  it('more than 1000 offers go out in several inserts, each counted', async () => {
    const seniors = Array.from(
      { length: 1001 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    )
    const { service, sent } = collection({ seniors })
    await expect(service.collectSource(UNLIMITED)).resolves.toMatchObject({ suggestionsCreated: 2 })
    expect(sent('insert into "job_suggestions"').map((s) => s.params.length)).toEqual([2000, 2])
    expect(offered(sent).filter((p) => p !== POSTING_ID)).toEqual(seniors)
  })
})
