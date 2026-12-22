import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { JobExclusionDto } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import {
  SUGGESTIONS_PAGE_SIZE,
  SUGGESTION_RANKING_WINDOW,
  mapSuggestion,
  readRankedQueue,
} from './job-sourcing.suggestions'

/** The ranking on a fake database; the SQL runs in `job-matching.integration.spec.ts`. */

const SENIOR = 'senior-1'
const COLLECTED = new Date('2026-11-01T10:00:00Z')

type Row = Parameters<typeof mapSuggestion>[0]

const row = (id: string, title = 'Developer', companyName = 'Acme'): Row => ({
  id,
  seniorId: SENIOR,
  status: 'NEW',
  statusChangedAt: null,
  createdAt: COLLECTED,
  statusChangedByName: null,
  posting: {
    id: `p-${id}`,
    sourceType: 'DOU_RSS',
    externalId: `x-${id}`,
    url: `https://jobs.example.com/${id}`,
    title,
    companyName,
    location: null,
    descriptionMd: '',
    publishedAt: null,
    collectedAt: COLLECTED,
  } as Row['posting'],
})

/** Pass 1 resolves to the candidates of `rows`; pass 2 to the rows whose ids its WHERE binds. */
function fakeDb(rows: Row[]) {
  const asked: unknown[][] = []
  let pass = 0
  const select = () => {
    pass += 1
    const second = pass === 2
    let answer: unknown[] = rows.map(({ id, posting }) => ({ ...posting, id }))
    const chain: Record<string, unknown> = {}
    for (const method of ['from', 'innerJoin', 'leftJoin', 'orderBy']) chain[method] = () => chain
    chain['where'] = (where: SQL) => {
      const { params } = new PgDialect().sqlToQuery(where)
      asked.push(params)
      if (second) answer = rows.filter(({ id }) => params.includes(id))
      return chain
    }
    chain['then'] = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(answer).then(resolve, reject)
    return chain
  }
  return { db: { db: { select } } as never, asked }
}

const many = (count: number, title: string) =>
  Array.from({ length: count }, (_, i) => row(`${title}-${i}`, title))

describe('readRankedQueue', () => {
  it('sorts by score, keeps the incoming order inside a score and splits at the threshold', async () => {
    const { db } = fakeDb([
      row('none', 'Accountant'),
      row('half-1', 'React developer'),
      row('full', 'React and NestJS developer'),
      row('half-2', 'NestJS developer'),
    ])
    const queue = await readRankedQueue(db, SENIOR, [], ['react', 'nestjs'], 0.5)
    expect(queue.items.map((s) => [s.id, s.matchScore])).toEqual([
      ['full', 1],
      ['half-1', 0.5],
      ['half-2', 0.5],
    ])
    expect(queue.items[1]!.matchedKeywords).toEqual(['react'])
    expect(queue.lowMatch.map((s) => s.id)).toEqual(['none'])
    expect(queue).toMatchObject({
      lowMatchCount: 1,
      total: 4,
      threshold: 0.5,
      stackKeywords: ['react', 'nestjs'],
    })
  })

  it('caps both lists at one page but counts every demoted suggestion', async () => {
    const { db } = fakeDb([
      ...many(SUGGESTIONS_PAGE_SIZE + 1, 'React'),
      ...many(SUGGESTIONS_PAGE_SIZE + 2, 'Accountant'),
    ])
    const queue = await readRankedQueue(db, SENIOR, [], ['react'], 0.5)
    expect(queue.items).toHaveLength(SUGGESTIONS_PAGE_SIZE)
    expect(queue.lowMatch).toHaveLength(SUGGESTIONS_PAGE_SIZE)
    expect(queue.lowMatchCount).toBe(SUGGESTIONS_PAGE_SIZE + 2)
  })

  it('ranks only the freshest window but counts the whole queue', async () => {
    const rows = many(SUGGESTION_RANKING_WINDOW + 1, 'React')
    const { db, asked } = fakeDb(rows)
    const queue = await readRankedQueue(db, SENIOR, [], ['react'], 0.5)
    expect(asked[1]).toEqual([
      ...rows.slice(0, SUGGESTION_RANKING_WINDOW).map((r) => r.id),
      SENIOR,
      'NEW',
    ])
    expect(queue.total).toBe(SUGGESTION_RANKING_WINDOW + 1)
  })

  it('without a stack keeps the incoming order, one page and no score', async () => {
    const { db } = fakeDb([row('a', 'React'), row('b', 'Accountant')])
    const queue = await readRankedQueue(db, SENIOR, [], [], 0.5)
    expect(queue.items.map((s) => [s.id, s.matchScore])).toEqual([
      ['a', null],
      ['b', null],
    ])
    expect(queue).toMatchObject({
      lowMatch: [],
      lowMatchCount: 0,
      total: 2,
      threshold: 0.5,
      stackKeywords: [],
    })
  })

  it('leaves excluded companies out of the lists and the total', async () => {
    const exclusion = { kind: 'COMPANY', value: 'Initech' } as JobExclusionDto
    const { db } = fakeDb([row('a', 'React', 'Initech'), row('b', 'React')])
    const queue = await readRankedQueue(db, SENIOR, [exclusion], ['react'], 0.5)
    expect(queue.items.map((s) => s.id)).toEqual(['b'])
    expect(queue.total).toBe(1)
  })

  it('answers an empty queue without the second query', async () => {
    const { db, asked } = fakeDb([])
    expect(await readRankedQueue(db, SENIOR, [], ['react'], 0.5)).toEqual({
      items: [],
      lowMatch: [],
      lowMatchCount: 0,
      total: 0,
      threshold: 0.5,
      stackKeywords: ['react'],
    })
    expect(asked).toEqual([[SENIOR, 'NEW']])
  })
})

describe('mapSuggestion', () => {
  it('maps dates to ISO text and keeps the match', () => {
    const base = row('a')
    const dto = mapSuggestion(
      {
        ...base,
        status: 'APPLIED',
        statusChangedAt: new Date('2026-11-02T00:00:00Z'),
        statusChangedByName: 'Someone',
        posting: { ...base.posting, publishedAt: new Date('2026-10-31T00:00:00Z') },
      },
      { score: 0.5, matched: ['react'] },
    )
    expect(dto).toEqual({
      id: 'a',
      seniorId: SENIOR,
      status: 'APPLIED',
      statusChangedAt: '2026-11-02T00:00:00.000Z',
      statusChangedByName: 'Someone',
      createdAt: '2026-11-01T10:00:00.000Z',
      matchScore: 0.5,
      matchedKeywords: ['react'],
      posting: {
        id: 'p-a',
        sourceType: 'DOU_RSS',
        externalId: 'x-a',
        url: 'https://jobs.example.com/a',
        title: 'Developer',
        companyName: 'Acme',
        location: null,
        descriptionMd: '',
        publishedAt: '2026-10-31T00:00:00.000Z',
        collectedAt: '2026-11-01T10:00:00.000Z',
      },
    })
  })

  it('maps missing dates to null and a missing match to no score', () => {
    expect(mapSuggestion(row('a'))).toMatchObject({
      statusChangedAt: null,
      matchScore: null,
      matchedKeywords: [],
      posting: { publishedAt: null },
    })
  })
})
