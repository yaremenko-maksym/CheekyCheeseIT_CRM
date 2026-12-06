import { describe, expect, it } from 'vitest'
import { fakeCollectionContext, type FakeResponse } from '../../../test/fake-collection-context'
import { selectByIdentity } from '../../structuring/json-ld'
import {
  collectSitemapJsonLd,
  decodeSitemap,
  lastmodCreatedAtMs,
  type SitemapJsonLdSite,
  sitemapLimits,
} from './sitemap-jsonld'

/**
 * Backlog from PR #1583: the sitemap collector observes the envelope fingerprint of the first
 * document it fetches (the configured sitemap), once per run, through `ctx.observeEnvelope`.
 */
const NOW = new Date('2026-12-04T09:00:00Z')
const ORIGIN = 'https://jobs.example'
const SITEMAP = `${ORIGIN}/sitemap.xml`
const ROBOTS_BODY = 'User-agent: *\nDisallow: /secret\n'
const urlOf = (id: string) => `${ORIGIN}/job/${id}`
const partOf = (n: number) => `${ORIGIN}/part${n}.xml`

const SITE: SitemapJsonLdSite = {
  type: 'JUSTJOIN_HTML',
  adapterVersion: 'test-1',
  namespace: 'justjoin',
  sitemapUrl: SITEMAP,
  sitemapLimits: sitemapLimits(1024 * 1024),
  jobUrl: /^https:\/\/jobs\.example\/job\/([a-z0-9-]+)$/,
  order: 'LASTMOD',
  descriptionKind: 'text',
  createdAtMs: lastmodCreatedAtMs,
  select: (postings, job) => selectByIdentity(postings, { url: job.url }),
}
const WITH_PARTS: SitemapJsonLdSite = {
  ...SITE,
  sitemapPart: /^https:\/\/jobs\.example\/part\d\.xml$/,
}

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
const urlset = (...ids: string[]) =>
  `<?xml version="1.0"?><urlset ${NS}>${ids.map((id) => `<url><loc>${urlOf(id)}</loc></url>`).join('')}</urlset>`
const index = (...locs: string[]) =>
  `<?xml version="1.0"?><sitemapindex ${NS}>${locs.map((l) => `<sitemap><loc>${l}</loc></sitemap>`).join('')}</sitemapindex>`
const detail = (id: string): FakeResponse => ({
  bodyText: `<html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: `Engineer ${id}`,
    url: urlOf(id),
    hiringOrganization: { '@type': 'Organization', name: 'Acme' },
    description: 'Build things.',
  })}</script></head></html>`,
})
const robots: FakeResponse = { bodyText: ROBOTS_BODY }

/** The fingerprint `decodeSitemap` gives a body, computed independently of the collector. */
function fingerprintOf(site: SitemapJsonLdSite, body: string): string {
  const decoded = decodeSitemap(site, body)
  if (!decoded.ok) throw new Error(`fixture does not decode: ${decoded.message}`)
  if (decoded.fingerprint === undefined) throw new Error('fixture has no fingerprint')
  return decoded.fingerprint
}

async function run(site: SitemapJsonLdSite, responses: FakeResponse[]) {
  const f = fakeCollectionContext({ now: NOW, responses })
  const observed: string[] = []
  f.ctx.observeEnvelope = (fingerprint) => {
    observed.push(fingerprint)
  }
  const batch = await collectSitemapJsonLd(
    site,
    { maxDetails: 5, minGapMs: 3000 },
    { sleep: async () => undefined, random: () => 0 },
    { namespace: 'justjoin', configVersion: 1 },
    f.ctx,
  )
  return { batch, observed }
}

describe('sitemap envelope observation (backlog from PR #1583)', () => {
  it('observes the fingerprint of the first document, once per run', async () => {
    const body = urlset('a')
    const { observed } = await run(SITE, [robots, { bodyText: body }, detail('a')])
    expect(observed).toEqual([fingerprintOf(SITE, body)])
    expect(observed[0]).toMatch(/^[0-9a-f]{64}$/)
  })

  it('observes the index it starts from, and never a child sitemap', async () => {
    const indexBody = index(partOf(1))
    const childBody = urlset('a')
    const { observed } = await run(WITH_PARTS, [
      robots,
      { bodyText: indexBody },
      { bodyText: childBody },
      detail('a'),
    ])
    expect(observed).toEqual([fingerprintOf(WITH_PARTS, indexBody)])
    expect(observed).not.toContain(fingerprintOf(WITH_PARTS, childBody))
  })

  it('observes an index that decodes but names no allowed child, though the run stops (SR-M-1)', async () => {
    const indexBody = index(`${ORIGIN}/other.xml`)
    const { observed, batch } = await run(WITH_PARTS, [robots, { bodyText: indexBody }])
    expect(observed).toEqual([fingerprintOf(WITH_PARTS, indexBody)])
    expect(batch.outcome).not.toBe('SUCCEEDED')
  })

  it('observes a document that decodes but is not a urlset the site reads, though the run stops', async () => {
    const indexBody = index(partOf(1))
    const { observed, batch } = await run(SITE, [robots, { bodyText: indexBody }])
    expect(observed).toEqual([fingerprintOf(SITE, indexBody)])
    expect(batch.outcome).not.toBe('SUCCEEDED')
  })

  it('observes nothing when the first document does not decode', async () => {
    const { observed, batch } = await run(SITE, [robots, { bodyText: '<not-xml' }])
    expect(observed).toEqual([])
    expect(batch.outcome).not.toBe('SUCCEEDED')
  })
})
