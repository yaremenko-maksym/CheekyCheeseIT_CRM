import { describe, expect, it } from 'vitest'
import {
  DESCRIPTION_MD_MAX,
  createJobExclusionSchema,
  jobCollectionFailureSchema,
  jobExclusionKindSchema,
  jobExclusionListSchema,
  jobExclusionOriginSchema,
  jobExclusionSchema,
  jobExclusionScopeSchema,
  jobPostingSchema,
  jobSuggestionStatusSchema,
  updateJobSuggestionStatusSchema,
} from './job-sourcing'

const ID = '7d9f6f0e-3f0e-4c0a-9a53-0a4d3f1f9b11'
const NOW = '2026-12-19T00:00:00.000Z'

const exclusion = {
  id: ID,
  scope: 'SENIOR',
  seniorId: ID,
  kind: 'COMPANY',
  value: 'Acme',
  normalizedValue: 'acme',
  origin: 'PROJECT',
  sourceLabel: 'Project X',
  createdAt: NOW,
}

const posting = {
  id: ID,
  sourceType: 'DOU_RSS',
  externalId: 'https://jobs.example.com/1',
  url: 'https://jobs.example.com/1',
  title: 'Backend engineer',
  companyName: 'Acme',
  location: 'Kyiv',
  descriptionMd: 'Text',
  publishedAt: NOW,
  collectedAt: NOW,
}

describe('suggestion and exclusion enums', () => {
  it('keeps the members and their order', () => {
    expect(jobSuggestionStatusSchema.options).toEqual(['NEW', 'APPLIED', 'REJECTED'])
    expect(jobExclusionKindSchema.options).toEqual(['COMPANY', 'KEYWORD'])
    expect(jobExclusionScopeSchema.options).toEqual(['GLOBAL', 'SENIOR'])
    expect(jobExclusionOriginSchema.options).toEqual(['MANUAL', 'PROJECT'])
  })
})

describe('jobPostingSchema text limits', () => {
  it.each([
    ['externalId', 2048],
    ['title', 500],
    ['companyName', 255],
    ['location', 500],
    ['descriptionMd', DESCRIPTION_MD_MAX],
  ])('accepts %s up to %i characters and nothing longer', (field, max) => {
    const parse = (length: number) =>
      jobPostingSchema.safeParse({ ...posting, [field]: 'x'.repeat(length) }).success
    expect(parse(max)).toBe(true)
    expect(parse(max + 1)).toBe(false)
  })
})

describe('nullable members', () => {
  it('accepts a posting without a location or a publish date', () => {
    const row = { ...posting, location: null, publishedAt: null }
    expect(jobPostingSchema.safeParse(row).success).toBe(true)
  })

  it('accepts an exclusion that has no row, senior or source label', () => {
    const row = { ...exclusion, id: null, seniorId: null, sourceLabel: null, createdAt: null }
    expect(jobExclusionSchema.safeParse(row).success).toBe(true)
  })

  it.each([undefined, null, ID])('accepts a create request with seniorId %s', (seniorId) => {
    const body = { scope: 'GLOBAL', seniorId, kind: 'KEYWORD', value: 'casino' }
    expect(createJobExclusionSchema.safeParse(body).success).toBe(true)
  })
})

describe('updateJobSuggestionStatusSchema', () => {
  it.each(['APPLIED', 'REJECTED'])('accepts %s', (status) => {
    expect(updateJobSuggestionStatusSchema.parse({ status })).toEqual({ status })
  })

  it.each([{ status: 'NEW' }, { status: '' }, {}])('refuses %j', (body) => {
    expect(updateJobSuggestionStatusSchema.safeParse(body).success).toBe(false)
  })
})

describe('jobExclusionSchema', () => {
  it('keeps every field, alone and in a list', () => {
    expect(jobExclusionSchema.parse(exclusion)).toEqual(exclusion)
    expect(jobExclusionListSchema.parse({ items: [exclusion] })).toEqual({ items: [exclusion] })
  })

  it.each([
    ['value', 200],
    ['normalizedValue', 200],
    ['sourceLabel', 255],
  ])('accepts %s up to %i characters and nothing longer', (field, max) => {
    const parse = (length: number) =>
      jobExclusionSchema.safeParse({ ...exclusion, [field]: 'x'.repeat(length) }).success
    expect(parse(max)).toBe(true)
    expect(parse(max + 1)).toBe(false)
  })
})

describe('createJobExclusionSchema', () => {
  const body = { scope: 'GLOBAL', kind: 'KEYWORD', value: 'casino' }

  it('trims the value and keeps the other fields', () => {
    expect(createJobExclusionSchema.parse({ ...body, value: '  casino ' })).toEqual(body)
  })

  it('accepts a value of 2 to 200 characters after trimming', () => {
    const parse = (value: string) => createJobExclusionSchema.safeParse({ ...body, value }).success
    expect(parse(' x ')).toBe(false)
    expect(parse('xx')).toBe(true)
    expect(parse('x'.repeat(200))).toBe(true)
    expect(parse('x'.repeat(201))).toBe(false)
  })
})

describe('jobCollectionFailureSchema', () => {
  const failure = { sourceType: 'DOU_RSS', message: 'feed changed shape', budgetExhausted: false }

  it('keeps every field and bounds the message at 1000 characters', () => {
    expect(jobCollectionFailureSchema.parse(failure)).toEqual(failure)
    const parse = (length: number) =>
      jobCollectionFailureSchema.safeParse({ ...failure, message: 'x'.repeat(length) }).success
    expect(parse(1000)).toBe(true)
    expect(parse(1001)).toBe(false)
  })
})
