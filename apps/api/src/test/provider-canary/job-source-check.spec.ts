import { describe, expect, it, vi } from 'vitest'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourceRateLimitedError,
} from '../../job-sourcing/http/source-errors'
import type { CollectionBatch } from '../../job-sourcing/providers/reporting-provider'
import { sourceFixtureText } from '../../test/source-fixtures'
import { failed, ok } from './canary-result'
import { jobSourceCheck, jobSourceSecrets, judgeBatch } from './job-source-check'
import { DAILY_JOB_SOURCES, WEEKLY_JOB_SOURCES } from './providers'
import type { CanaryEnv } from './run-checks'

// Fake values only: no real provider is called, the transport is stubbed in every case.
const FAKE_ENV: CanaryEnv = {
  JOOBLE_API_KEY: 'fake-jooble-key',
  RAPIDAPI_KEY: 'fake-rapidapi-key',
  THEIRSTACK_API_KEY: 'fake-theirstack-key',
  REED_API_KEY: '00000000-fake-0000-fake-reedkey00000',
  WEB3CAREER_API_TOKEN: 'fake-web3career-token',
  FINDWORK_API_TOKEN: 'fake-findwork-token',
  ADZUNA_APP_ID: 'fakeid00',
  ADZUNA_APP_KEY: 'fake-adzuna-key',
}

const reed = DAILY_JOB_SOURCES.find((s) => s.id === 'reed')!

describe('jobSourceCheck (real adapter, real collection context, stubbed transport)', () => {
  it('reed: a captured search page is ok with the normalized count', async () => {
    // The canary asks for one record; a real answer to that carries one (the collector caps the page).
    const capture = JSON.parse(sourceFixtureText('reed', 'search-smoke')) as { results: unknown[] }
    const onePage = JSON.stringify({ ...capture, results: capture.results.slice(0, 1) })
    const transport = vi.fn(async () => onePage)
    const result = await jobSourceCheck(reed, { transport }).run(FAKE_ENV)
    expect(result).toEqual({ outcome: 'ok', count: 1 })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('reed: a 429 is reported as rate_limited', async () => {
    const transport = vi.fn(async () => {
      throw new SourceRateLimitedError('www.reed.co.uk')
    })
    expect(await jobSourceCheck(reed, { transport }).run(FAKE_ENV)).toEqual({
      outcome: 'failed',
      failure: 'rate_limited',
    })
  })

  it('reed: a 401 (rejected key) is reported as rejected', async () => {
    const transport = vi.fn(async () => {
      throw new SourceBlockedError('www.reed.co.uk', 401)
    })
    expect(await jobSourceCheck(reed, { transport }).run(FAKE_ENV)).toEqual({
      outcome: 'failed',
      failure: 'rejected',
    })
  })

  it('reed: an empty result list is empty, never ok', async () => {
    const transport = vi.fn(async () => JSON.stringify({ results: [], totalResults: 0 }))
    expect(await jobSourceCheck(reed, { transport }).run(FAKE_ENV)).toEqual({
      outcome: 'failed',
      failure: 'empty',
    })
  })

  it('reed: a page the production schema rejects is a failure, never ok', async () => {
    const transport = vi.fn(async () => JSON.stringify({ unexpected: true }))
    expect(await jobSourceCheck(reed, { transport }).run(FAKE_ENV)).toEqual({
      outcome: 'failed',
      failure: 'schema_mismatch',
    })
  })

  it.each([...DAILY_JOB_SOURCES, ...WEEKLY_JOB_SOURCES])(
    '$id: the seeded config + smallest parses, the host is allowed, exactly one request is sent',
    async (source) => {
      const transport = vi.fn(async (url: string) => {
        throw new SourceHttpStatusError(new URL(url).host, 500)
      })
      const result = await jobSourceCheck(source, { transport }).run(FAKE_ENV)
      expect(result).toEqual({ outcome: 'failed', failure: 'provider_error' })
      expect(transport).toHaveBeenCalledTimes(1)
    },
  )

  it('web3career: asks for 10 records in one request, and a captured page is ok', async () => {
    const web3career = DAILY_JOB_SOURCES.find((s) => s.id === 'web3career')!
    const transport = vi.fn(async (_url: string) => sourceFixtureText('web3career', 'api-v1-smoke'))
    const result = await jobSourceCheck(web3career, { transport }).run(FAKE_ENV)
    expect(result.outcome).toBe('ok')
    expect(transport).toHaveBeenCalledTimes(1)
    expect(new URL(transport.mock.calls[0]![0]).searchParams.get('limit')).toBe('10')
  })

  it('records that all fail to normalize are a schema mismatch, never empty and never ok', () => {
    const batch = (raw: number, normalized: number) =>
      ({
        outcome: 'SUCCEEDED',
        requests: [],
        counts: { raw, normalized },
      }) as unknown as CollectionBatch
    expect(judgeBatch(batch(3, 0))).toEqual(failed('schema_mismatch'))
    expect(judgeBatch(batch(0, 0))).toEqual(failed('empty'))
    expect(judgeBatch(batch(3, 2))).toEqual(ok(2))
  })

  it('reads exactly the env names production reads', () => {
    expect(jobSourceSecrets('reed')).toEqual(['REED_API_KEY'])
    expect(jobSourceSecrets('adzuna')).toEqual(['ADZUNA_APP_KEY', 'ADZUNA_APP_ID'])
  })
})
