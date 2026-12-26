import { describe, expect, it } from 'vitest'
import type { BoundedFetchedBytes } from '../http/bounded-fetch'
import { SourceBlockedError, SourceHttpStatusError } from '../http/source-errors'
import type { ClaimedRun } from '../ownership/job-run-ledger'
import { baseSourceConfigSchema } from '../providers/api-json.provider'
import { collectFeedPages } from '../providers/rss.provider'
import { type ContextDeps, type ContextInput, buildCollectionContext } from './collection-context'

/**
 * Backlog 295 — `fetchBytes` is `fetchText` without the UTF-8 decode, under the SAME gate: the body's
 * bytes and its `Content-Type` reach the caller untouched, and a refusal latches and bans exactly as
 * it does for `fetchText` (both run through one `send`).
 */
const RUN: ClaimedRun = {
  runId: '00000000-0000-4000-8000-0000000000aa',
  ownerToken: 'w:1',
  fencingEpoch: 3,
  sourceId: '00000000-0000-4000-8000-0000000000bb',
  cycleId: '00000000-0000-4000-8000-0000000000cc',
  attemptId: 'run-x',
  accountKey: '#source:00000000-0000-4000-8000-0000000000bb',
  sourceType: 'SMARTRECRUITERS_ATS',
  checkpoint: null,
}
const HOST = 'api.smartrecruiters.com'
const REQ = { url: `https://${HOST}/feed.xml` }
const CP1251 = Uint8Array.of(0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2)

function world(deps: Partial<ContextDeps>, input: Partial<ContextInput> = {}) {
  return buildCollectionContext(
    {
      recordBan: async () => undefined,
      savePage: async () => undefined,
      monotonicNow: () => 0,
      now: () => new Date('2026-10-25T10:00:00Z'),
      ...deps,
    },
    {
      run: RUN,
      hostKey: HOST,
      floorHours: 0,
      banScope: undefined,
      allowedHosts: [HOST],
      requestsPerRun: 100,
      meter: null,
      secrets: [],
      policyVersion: 1,
      deadline: new Date('2026-10-25T11:00:00Z'),
      leaseMs: 60_000,
      pageWriteTimeoutMs: 5_000,
      ...input,
    },
  )
}

describe('ctx.fetchBytes (backlog 295)', () => {
  it('hands the body bytes and the Content-Type through untouched, pinned to allowedHosts', async () => {
    const seen: string[][] = []
    const w = world({
      bytesTransport: async (_url, opts): Promise<BoundedFetchedBytes> => {
        seen.push([...opts.allowedHosts])
        return { bytes: CP1251, contentType: 'application/rss+xml; charset=windows-1251' }
      },
    })
    const fetched = await w.ctx.fetchBytes!(REQ)
    expect(fetched).toMatchObject({
      status: 200,
      contentType: 'application/rss+xml; charset=windows-1251',
      headers: {},
      etag: null,
    })
    expect([...fetched.bytes]).toEqual([...CP1251])
    expect(seen).toEqual([[HOST]])
    expect(w.metrics().bytesRead).toBe(CP1251.length)
  })

  it('answers a non-refusal status as a response with no body, as fetchText does', async () => {
    const w = world({
      bytesTransport: async () => {
        throw new SourceHttpStatusError(HOST, 404)
      },
    })
    await expect(w.ctx.fetchBytes!(REQ)).resolves.toEqual({
      status: 404,
      bytes: new Uint8Array(0),
      contentType: null,
      headers: {},
      etag: null,
    })
  })

  it('a 403 latches the run closed and bans, through the shared gate', async () => {
    const w = world({
      bytesTransport: async () => {
        throw new SourceBlockedError(HOST, 403)
      },
    })
    await expect(w.ctx.fetchBytes!(REQ)).rejects.toBeInstanceOf(SourceBlockedError)
    expect(w.state.closed).toBe('BANNED')
    await expect(w.ctx.fetchText(REQ)).rejects.toThrow()
  })

  it('refuses after the deadline before any I/O', async () => {
    let calls = 0
    const w = world(
      {
        bytesTransport: async () => {
          calls += 1
          return { bytes: CP1251, contentType: null }
        },
      },
      { deadline: new Date('2026-10-25T09:00:00Z') },
    )
    await expect(w.ctx.fetchBytes!(REQ)).rejects.toMatchObject({ code: 'DEADLINE' })
    expect(calls).toBe(0)
  })

  it('a routine run that saved its pageCap pages is refused PAGE_CAP before any I/O (backlog 343 i)', async () => {
    let calls = 0
    const w = world(
      {
        bytesTransport: async () => {
          calls += 1
          return { bytes: CP1251, contentType: null }
        },
      },
      { pageCap: 1 },
    )
    await w.ctx.checkpoints.savePage({} as never)
    await expect(w.ctx.fetchBytes!(REQ)).rejects.toMatchObject({ code: 'PAGE_CAP' })
    expect(calls).toBe(0)
  })

  it('a text-transport test double still serves fetchBytes, as its UTF-8 bytes', async () => {
    const w = world({ transport: async () => 'Привіт' })
    const fetched = await w.ctx.fetchBytes!(REQ)
    expect(new TextDecoder().decode(fetched.bytes)).toBe('Привіт')
    expect(fetched.contentType).toBeNull()
  })
})

describe('the real context feeds a feed binding bytes (backlog 295, end to end)', () => {
  it('a windows-1251 feed served as bytes + Content-Type collects with correct Cyrillic', async () => {
    const configSchema = baseSourceConfigSchema.extend({})
    // `Розробник` is Ukrainian; only Russian letters are in this test's cp1251 table.
    const title = 'Разработчик'
    const body = `<rss version="2.0"><channel><title>Jobs</title><item><title>${title}</title><link>https://${HOST}/j/1</link><guid isPermaLink="false">g-1</guid><author>Acme</author></item></channel></rss>`
    const bytes = Uint8Array.from([...body], (ch) => {
      const code = ch.charCodeAt(0)
      return code < 0x80 ? code : code - 0x410 + 0xc0
    })
    const w = world({
      bytesTransport: async () => ({
        bytes,
        contentType: 'application/rss+xml; charset=windows-1251',
      }),
    })

    const batch = await collectFeedPages(
      {
        type: 'WWR_RSS',
        adapterVersion: 'e2e-1',
        configSchema,
        inventory: { kind: 'COMPLETE' },
        feedRequest: () => REQ,
        mapEntry: (entry, cfg) => ({
          namespace: cfg.namespace,
          url: entry.link,
          title: entry.title,
          companyName: 'Acme',
        }),
      },
      configSchema.parse({ namespace: 'board', configVersion: 1 }),
      w.ctx,
    )

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => o.originalFields.title.value)).toEqual([title])
  })
})
