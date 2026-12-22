import { describe, expect, it } from 'vitest'
import { mapListingItem } from './html-listing-item'
import { settleModelPending, type ModelCandidate } from './html-model-stage'
import { InMemoryEnrichmentState, type EnrichmentRecord } from './html-ports'

describe('mapListingItem', () => {
  const BASE = new URL('https://jobs.example.com/list/')
  const APPROVED = new Set(['jobs.example.com'])
  const map = (postingUrl: string, applicationUrl: string | null = null) => {
    const stats = { rejected: 0, navigationOnly: 0 }
    return {
      ...mapListingItem({ id: '1', postingUrl, applicationUrl }, BASE, APPROVED, stats),
      stats,
    }
  }

  it('resolves an approved posting against the base and makes it a detail target', () => {
    expect(map('a')).toEqual({
      discovered: { id: '1', detailUrl: 'https://jobs.example.com/list/a' },
      fields: {
        nativeId: '1',
        url: 'https://jobs.example.com/list/a',
        applicationUrl: null,
        title: null,
        companyName: null,
        location: null,
      },
      stats: { rejected: 0, navigationOnly: 0 },
    })
  })

  it('keeps an off-host posting as navigation only', () => {
    const out = map('https://other.example.org/a', '/apply')
    expect(out.discovered.detailUrl).toBeNull()
    expect(out.fields.url).toBe('https://other.example.org/a')
    expect(out.fields.applicationUrl).toBe('https://jobs.example.com/apply')
    expect(out.stats).toEqual({ rejected: 0, navigationOnly: 1 })
  })

  it('passes a refused posting link on unresolved and counts it', () => {
    const out = map('javascript:alert(1)')
    expect(out.discovered.detailUrl).toBeNull()
    expect(out.fields.url).toBe('javascript:alert(1)')
    expect(out.stats).toEqual({ rejected: 1, navigationOnly: 0 })
  })
})

describe('settleModelPending', () => {
  const NOW = new Date('2026-11-01T10:00:00.000Z')
  const candidate = (key: string, modelAttempts = 0): ModelCandidate => {
    const record: EnrichmentRecord = {
      attempts: 1,
      lastAttemptAt: NOW,
      succeededAt: NOW,
      error: null,
      nextDueAt: NOW,
      contentHash: 'h',
      validator: null,
      url: `https://jobs.example.com/${key}`,
      parserVersion: 'v',
      policyVersion: 1,
      modelPending: true,
      modelAttempts,
    }
    const enrichment = { id: key, fields: {} as never, methods: {}, evidence: [] }
    return { url: record.url, text: '', aiInput: 'yes', enrichment, key, record }
  }

  it('writes each settled item, names the parked one and skips an item without a settlement', async () => {
    const state = new InMemoryEnrichmentState()
    const parked = await settleModelPending(
      state,
      1_000,
      new Map([
        ['done', candidate('k-done')],
        ['third', candidate('k-third', 2)],
        ['none', candidate('k-none')],
      ]),
      new Map([
        ['done', 'CLEARED'],
        ['third', 'RECORD_CAUSED'],
      ]),
    )
    expect(parked).toEqual(['third'])
    expect([...state.records.keys()]).toEqual(['k-done', 'k-third'])
    expect(state.records.get('k-done')).toMatchObject({
      modelPending: false,
      nextDueAt: new Date(NOW.getTime() + 1_000),
    })
  })

  it('a failed write parks nothing and does not stop the next item', async () => {
    const written: string[] = []
    const parked = await settleModelPending(
      {
        get: async () => null,
        put: async (key) => {
          if (key === 'k-a') throw new Error('db')
          written.push(key)
        },
      },
      1_000,
      new Map([
        ['a', candidate('k-a', 2)],
        ['b', candidate('k-b')],
      ]),
      new Map([
        ['a', 'RECORD_CAUSED'],
        ['b', 'CLEARED'],
      ]),
    )
    expect(parked).toEqual([])
    expect(written).toEqual(['k-b'])
  })
})
