import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fakeCollectionContext } from '../../test/fake-collection-context'
import {
  ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING,
  DEFAULT_MAX_BYTES,
  MAX_RESPONSE_BYTES_CEILING,
} from '../http/bounded-fetch'
import { SourcePayloadTooLargeError } from '../http/source-errors'
import { responseCacheKey } from './api-json.credential-cache-key'
import {
  assertByteCap,
  attemptStart,
  buildPageRequest,
  classifyStatus,
  conditionalHeaders,
  decodePage,
  discardPageCounts,
  emptyAttemptCounts,
  failureOfThrown,
  keepPageCounts,
  pageCapReport,
  readCostOrFlag,
  readIncurred,
  reportedUrl,
  storeRefusedReport,
  UNBUILT_REQUEST_URL,
  widenScope,
  withByteCap,
} from './api-json.page-attempt'
import type { PagedSourceSpec } from './api-json.types'
import type { SourceConfigFields } from './reporting-provider'

/** Direct tests of the page attempt steps; the whole loop is covered in `api-json.provider.spec.ts`. */

const REQUEST = { url: 'https://jobs.example.com/api' }

describe('page counts', () => {
  const page = { raw: 6, normalized: 3, invalid: 2, quarantined: 1 }

  it('a kept page adds its observations to `normalized`', () => {
    const total = emptyAttemptCounts()
    keepPageCounts(total, page)
    keepPageCounts(total, page)
    expect(total).toEqual({ raw: 12, normalized: 6, invalid: 4, quarantined: 2, discarded: 0 })
  })

  it('a lost page adds them to `discarded`', () => {
    const total = emptyAttemptCounts()
    discardPageCounts(total, page)
    expect(total).toEqual({ raw: 6, normalized: 0, invalid: 2, quarantined: 1, discarded: 3 })
  })
})

describe('widenScope', () => {
  const scope = { namespace: 'test', query: null, configVersion: 1, window: null }

  it('moves only the start of the window back', () => {
    const window = {
      from: new Date('2026-11-02T00:00:00Z'),
      to: new Date('2026-11-03T00:00:00Z'),
    }
    expect(widenScope({ ...scope, window }, 86_400_000)).toEqual({
      ...scope,
      window: { from: new Date('2026-11-01T00:00:00Z'), to: window.to },
    })
  })

  it('leaves a scope without a window alone', () => {
    expect(widenScope(scope, 86_400_000)).toBe(scope)
  })
})

describe('attemptStart', () => {
  const window = { from: new Date('2026-11-02T00:00:00Z'), to: new Date('2026-11-03T00:00:00Z') }
  const scope = { namespace: 'test', query: null, configVersion: 1, window }

  it('a fresh attempt starts on page 1 over the configured window', () => {
    expect(attemptStart({ kind: 'FRESH' }, scope, 86_400_000)).toEqual({
      scope,
      at: { page: 1, cursor: null, window },
      checkpoint: null,
    })
  })

  it('a restart widens the window of the scope and of the target alike', () => {
    const start = attemptStart(
      { kind: 'RESTART_WITH_OVERLAP', discarded: null, mismatch: 'CONFIG_VERSION' },
      scope,
      86_400_000,
    )
    const widened = { from: new Date('2026-11-01T00:00:00Z'), to: window.to }
    expect(start.scope.window).toEqual(widened)
    expect(start.at).toEqual({ page: 1, cursor: null, window: widened })
    expect(start.checkpoint).toBeNull()
  })

  it('a resume continues on the page after the stored one and keeps its checkpoint', () => {
    const from = {
      configVersion: 1,
      policyVersion: 1,
      adapterVersion: 'test@1',
      position: { kind: 'CURSOR' as const, page: 3, cursor: 'after-3' },
      completedAt: new Date('2026-11-02T10:00:00Z'),
    }
    expect(attemptStart({ kind: 'RESUME', from }, scope, 86_400_000)).toEqual({
      scope,
      at: { page: 4, cursor: 'after-3', window },
      checkpoint: from,
    })
  })
})

describe('reports with no request behind them', () => {
  const now = new Date('2026-11-01T10:00:00Z')
  const { ctx } = fakeCollectionContext({ now, responses: [] })

  it('the page bound', () => {
    expect(pageCapReport(4, 3, ctx)).toMatchObject({
      page: 4,
      url: UNBUILT_REQUEST_URL,
      status: null,
      error: { code: 'PAGE_CAP', message: 'the attempt reached its 3-page bound' },
    })
  })

  it('an attempt whose every record the store refused', () => {
    expect(storeRefusedReport(7, 2, ctx)).toMatchObject({
      page: 2,
      url: UNBUILT_REQUEST_URL,
      error: {
        code: 'PERSISTENCE',
        message: 'the store refused 7 observation(s), the last on page 2; none was stored',
      },
    })
  })
})

describe('the request and its cache', () => {
  it('reports the masked URL when the adapter gives one', () => {
    expect(reportedUrl({ request: REQUEST })).toBe(REQUEST.url)
    expect(reportedUrl({ request: REQUEST, reportUrl: 'https://masked' })).toBe('https://masked')
  })

  it('attaches a byte cap only when it differs from the default', () => {
    expect(withByteCap(REQUEST, DEFAULT_MAX_BYTES)).toBe(REQUEST)
    expect(withByteCap(REQUEST, 100)).toEqual({ ...REQUEST, maxBytes: 100 })
  })

  it('sends one header per usable validator', () => {
    const entry = { bodyText: '', etag: '"v1"', lastModified: 'Sun, 01 Nov 2026 10:00:00 GMT' }
    expect(conditionalHeaders(entry)).toEqual({
      'if-none-match': '"v1"',
      'if-modified-since': entry.lastModified,
    })
    expect(conditionalHeaders({ bodyText: '', etag: '', lastModified: 'a\r\nb' })).toEqual({})
  })

  it('keys an entry on the slot and a digest that shows nothing of the request', () => {
    const spec = { type: 'ARBEITNOW_API', adapterVersion: '1' } as const
    const request = { ...REQUEST, headers: { authorization: 'Bearer abcd1234' } }
    const key = responseCacheKey('page:1', spec, request)
    expect(key).toMatch(/^\["page:1","[0-9a-f]{64}"\]$/)
    expect(responseCacheKey('page:1', spec, request)).toBe(key)
    expect(responseCacheKey('page:1', { ...spec, adapterVersion: '2' }, request)).not.toBe(key)
    expect(responseCacheKey('page:1', spec, REQUEST)).not.toBe(key)
  })
})

describe('adapter slots that throw', () => {
  const unused = (): never => {
    throw new Error('not used here')
  }
  const SPEC: PagedSourceSpec<SourceConfigFields, string, unknown> = {
    type: 'ARBEITNOW_API',
    adapterVersion: '1',
    decodeEnvelope: (bodyText) => ({ ok: true, value: bodyText }),
    itemSchema: z.unknown(),
    pageRequest: () => ({ request: REQUEST, cacheKey: 'page:1' }),
    extractItems: unused,
    nextCursor: unused,
    mapItem: unused,
    nativeIdOf: unused,
    scopeOf: unused,
    limits: { maxPages: 1, maxItemsPerPage: 1 },
  }
  const build = (pageRequest: typeof SPEC.pageRequest) =>
    buildPageRequest(
      { ...SPEC, pageRequest },
      { configVersion: 1, namespace: 'test' },
      { page: 1, cursor: null, window: null },
    )

  it('returns the built request', () => {
    const value = { request: REQUEST, cacheKey: 'page:1' }
    expect(build(() => value)).toEqual({ ok: true, value })
  })

  it('a request that cannot be built is drift', () => {
    expect(build(unused)).toEqual({ ok: false, code: 'PARSE_DRIFT', message: 'not used here' })
  })

  it('a bad cache slot is an adapter fault, and the message does not show the slot', () => {
    expect(build(() => ({ request: REQUEST, cacheKey: 'token=Secret' }))).toEqual({
      ok: false,
      code: 'ADAPTER_INVARIANT',
      message: expect.not.stringContaining('Secret'),
    })
  })

  it('decodes a body, and a decoder that throws is an adapter fault', () => {
    expect(decodePage(SPEC, 'body')).toEqual({ ok: true, value: 'body' })
    expect(decodePage({ ...SPEC, decodeEnvelope: unused }, 'body')).toEqual({
      ok: false,
      code: 'ADAPTER_INVARIANT',
      message: 'decodeEnvelope threw outside its contract: not used here',
    })
  })
})

describe('assertByteCap', () => {
  it('accepts 1 up to the ceiling of the source', () => {
    expect(() => assertByteCap(1)).not.toThrow()
    expect(() => assertByteCap(MAX_RESPONSE_BYTES_CEILING)).not.toThrow()
    expect(() =>
      assertByteCap(ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING, 'ARBEITNOW_API'),
    ).not.toThrow()
  })

  it.each([0, 1.5, MAX_RESPONSE_BYTES_CEILING + 1])('refuses %d', (maxBytes) => {
    expect(() => assertByteCap(maxBytes, 'REMOTIVE_API')).toThrow(
      `invalid maxBytes: ${maxBytes} (must be 1..${MAX_RESPONSE_BYTES_CEILING})`,
    )
  })
})

describe('cost and failure', () => {
  it.each([
    [0, 1],
    [3, 3],
    [10, 10],
    [11, undefined],
    [-1, undefined],
    [1.5, undefined],
    [null, undefined],
  ])('a cost reading of %s out of 10 settles as %s', (reading, settled) => {
    expect(readIncurred(() => reading, '', 10)).toBe(settled)
  })

  it('a cost hook that throws is our own fault, never the network`s', () => {
    expect(readCostOrFlag(undefined, 'body')).toBeUndefined()
    expect(readCostOrFlag((body) => body.length, 'body')).toBe(4)
    let thrown: unknown
    try {
      readCostOrFlag(() => {
        throw new Error('bad hook')
      }, 'body')
    } catch (error) {
      thrown = error
    }
    expect(failureOfThrown(thrown, true)).toEqual({
      code: 'ADAPTER_INVARIANT',
      message: 'bad hook',
      status: null,
    })
  })

  it('names a refused body, a cancelled run and a network failure apart', () => {
    const tooLarge = new SourcePayloadTooLargeError('jobs.example.com', 10, 'over the cap')
    expect(failureOfThrown(tooLarge, false)).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
    expect(failureOfThrown(new Error('reset'), true)).toMatchObject({ code: 'CANCELLED' })
    expect(failureOfThrown(new Error('reset'), false)).toEqual({
      code: 'TRANSIENT_NETWORK',
      message: 'reset',
      status: null,
    })
    expect(failureOfThrown('odd', false).message).toBe('the request failed')
  })

  it.each([
    [200, null],
    [299, null],
    [304, null],
    [300, 'UPSTREAM'],
    [401, 'ACCESS_POLICY'],
    [403, 'ACCESS_POLICY'],
    [429, 'RATE_LIMIT'],
    [410, 'UPSTREAM'],
    [500, 'UPSTREAM'],
  ])('classifies status %d of a feed as %s', (status, code) => {
    expect(classifyStatus(status, 'WWR_RSS')).toBe(code)
  })

  // backlog 573: the owner decision (342b) names employer boards, not feeds or job sites.
  it('a 410 is a source that is gone for an employer board only', () => {
    expect(classifyStatus(410, 'GREENHOUSE_ATS')).toBe('UPSTREAM_GONE')
    expect(classifyStatus(500, 'GREENHOUSE_ATS')).toBe('UPSTREAM')
  })
})
