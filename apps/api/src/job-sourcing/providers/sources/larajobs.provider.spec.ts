import { describe, expect, it } from 'vitest'
import { fakeCollectionContext, type FakeResponse } from '../../../test/fake-collection-context'
import { sourceFixtureFile } from '../../../test/source-fixtures'
import { extractJobPostings } from '../../structuring/json-ld'
import {
  createLaraJobsProvider,
  LARAJOBS_BOUNDS,
  LARAJOBS_SITE,
  larajobsAllowedHosts,
  larajobsProvider,
  larajobsSelect,
  larajobsVisibleDate,
  larajobsVisiblePosting,
} from './larajobs.provider'
import {
  collectSitemapJsonLd,
  parseSitemapOf,
  type SitemapJob,
  type SitemapJsonLdSite,
} from './sitemap-jsonld'

/**
 * LaraJobs on the sitemap + JSON-LD adapter with its visible-page fallback. Every expected value is
 * hand-read from the captures in `__fixtures__/larajobs/` (2026-12-12, provenance beside each file).
 * The job-9000 page, the jobs/2.xml body and the Disallow robots file are SYNTHETIC.
 */
const NOW = new Date('2026-12-12T20:00:00Z')
const fixture = (name: string) => sourceFixtureFile('larajobs', name)

const INDEX = fixture('sitemap-index.xml')
const JOBS_1 = fixture('sitemap-jobs.trimmed.xml')
const JSONLD_PAGE = fixture('job-webreinvent-full-stack-laravel-developer.jsonld.html.txt')
const RECRO_PAGE = fixture('job-recro-principal-engineer.visible.html.txt')
const SUPPORT_PAGE = fixture('job-laravel-technical-support-engineer.visible.html.txt')

const job = (slug: string): SitemapJob => ({
  id: /(\d+)$/.exec(slug)![1]!,
  url: `https://larajobs.com/jobs/${slug}`,
})
const WEBREINVENT = job('webreinvent-technologies-pvt-ltd-full-stack-laravel-developer-2939')
const LARAVEL_3086 = job('laravel-3086')
const RECRO = job('recro-principal-engineer-4390')
const SUPPORT = job('laravel-technical-support-engineer-pacific-time-8295')
const SYNTHETIC = job('acme-php-developer-9000')

/** The robots.txt captured 2026-12-12, verbatim. */
const ROBOTS_CAPTURED =
  'User-agent: *\nDisallow: /?\nDisallow: /*-jobs?\nDisallow: /*-jobs/*?\nDisallow: /index.php\n\nSitemap: https://larajobs.com/sitemap.xml\n'

/** jobs/2.xml, SYNTHETIC: one captured job and one invented one, in the capture's line shape. */
const JOBS_2 = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <url><loc>${SUPPORT.url}</loc><lastmod>2026-12-04T10:44:07+00:00</lastmod></url>
    <url><loc>${SYNTHETIC.url}</loc><lastmod>2026-12-12T19:00:00+00:00</lastmod></url>
</urlset>
`

/** A live page with only a BreadcrumbList and no detail markup: neither path can read it. */
const NEITHER_PAGE = `<html><head><link rel="canonical" href="${SYNTHETIC.url}"><script type="application/ld+json">{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[]}</script></head><body><main id="main"><p>Loading</p></main></body></html>`

const NO_WAIT = { sleep: async () => {}, random: () => 0 }

async function run(responses: FakeResponse[], robots = ROBOTS_CAPTURED) {
  const f = fakeCollectionContext({ now: NOW, responses: [{ bodyText: robots }, ...responses] })
  f.ctx.heldIdentityKeys = async () => new Set()
  const provider = createLaraJobsProvider(LARAJOBS_BOUNDS, NO_WAIT)
  const batch = await provider.collectReport(provider.parseConfig({ configVersion: 1 }), f.ctx)
  return { batch, f }
}

describe('LaraJobs sitemap listing', () => {
  it('lists each job URL with its numeric id as the native id', () => {
    expect(parseSitemapOf(LARAJOBS_SITE, JOBS_1)).toEqual({
      ok: true,
      jobs: [WEBREINVENT, LARAVEL_3086, RECRO],
    })
  })

  it('accepts only job pages and only jobs/<n>.xml parts', () => {
    expect(LARAJOBS_SITE.jobUrl.test('https://larajobs.com/jobs/php-8981')).toBe(true)
    expect(LARAJOBS_SITE.jobUrl.test('https://larajobs.com/remote-jobs')).toBe(false)
    expect(LARAJOBS_SITE.jobUrl.test('https://larajobs.com/jobs/php-8981/apply')).toBe(false)
    expect(LARAJOBS_SITE.sitemapPart!.test('https://larajobs.com/sitemaps/jobs/2.xml')).toBe(true)
    expect(LARAJOBS_SITE.sitemapPart!.test('https://larajobs.com/sitemaps/site.xml')).toBe(false)
    expect(LARAJOBS_SITE.sitemapPart!.test('https://larajobs.com/sitemaps/consultants/1.xml')).toBe(
      false,
    )
  })
})

describe('LaraJobs run: sitemap index -> job URLs -> JSON-LD or visible fields -> postings', () => {
  it('reads both kinds of page, skips a 404 and counts a page with neither', async () => {
    const { batch, f } = await run([
      { bodyText: INDEX },
      { bodyText: JOBS_2 },
      { bodyText: JOBS_1 },
      { bodyText: NEITHER_PAGE },
      { bodyText: SUPPORT_PAGE },
      { bodyText: RECRO_PAGE },
      { status: 404, bodyText: 'Not Found' },
      { bodyText: JSONLD_PAGE },
    ])
    expect(f.sent.map((r) => r.url)).toEqual([
      'https://larajobs.com/robots.txt',
      'https://larajobs.com/sitemap.xml',
      'https://larajobs.com/sitemaps/jobs/2.xml',
      'https://larajobs.com/sitemaps/jobs/1.xml',
      // Newest id first.
      SYNTHETIC.url,
      SUPPORT.url,
      RECRO.url,
      LARAVEL_3086.url,
      WEBREINVENT.url,
    ])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts.normalized).toBe(3)
    expect(batch.counts.invalid).toBe(1)
    expect(batch.invalidSamples.map((s) => s.reason)).toEqual(['json-ld: none'])
    expect(batch.requests.find((r) => r.url === LARAVEL_3086.url)?.status).toBe(404)

    const [support, recro, webreinvent] = batch.observations
    expect(support?.identity.nativeId).toBe('8295')
    expect(support?.normalized.title).toBe('Technical Support Engineer (Pacific Time)')
    expect(support?.normalized.companyName).toBe('Laravel')
    expect(support?.normalized.remote).toBe(true)

    expect(recro?.identity.nativeId).toBe('4390')
    expect(recro?.sourcePostingUrl).toBe(RECRO.url)
    expect(recro?.applicationUrl).toBeNull()
    expect(recro?.normalized.title).toBe('Principal Engineer')
    expect(recro?.normalized.companyName).toBe('Recro')
    expect(recro?.normalized.employmentType).toBe('FULL_TIME')
    expect(recro?.normalized.remote).toBeNull()
    expect(recro?.normalized.dates.map((d) => [d.semantics, d.raw, d.status])).toEqual([
      ['PUBLISHED', '2026-11-18', 'OK'],
      ['EXPIRY', '2026-12-18T00:00:00+00:00', 'OK'],
    ])

    expect(webreinvent?.identity.nativeId).toBe('2939')
    expect(webreinvent?.normalized.title).toBe('Full Stack Laravel Developer')
    expect(webreinvent?.normalized.companyName).toBe('WebReinvent Technologies Pvt. Ltd.')
    expect(webreinvent?.normalized.dates.map((d) => [d.semantics, d.raw])).toEqual([
      ['PUBLISHED', '2026-11-30'],
      ['EXPIRY', '2026-12-30T00:00:00+00:00'],
    ])
  })

  it('a 410 is skipped like a 404 and never fails the run', async () => {
    const { batch } = await run([
      { bodyText: INDEX },
      { bodyText: JOBS_2 },
      { bodyText: JOBS_1 },
      { status: 410, bodyText: 'Gone' },
      { bodyText: SUPPORT_PAGE },
      { bodyText: RECRO_PAGE },
      { status: 410, bodyText: 'Gone' },
      { bodyText: JSONLD_PAGE },
    ])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts.normalized).toBe(3)
    expect(batch.counts.invalid).toBe(0)
    expect(batch.requests.find((r) => r.url === SYNTHETIC.url)?.status).toBe(410)
    expect(batch.requests.find((r) => r.url === LARAVEL_3086.url)?.status).toBe(410)
  })

  it('honours robots.txt: a disallowed job page is never requested and the run fails closed', async () => {
    const { batch, f } = await run(
      [{ bodyText: INDEX }, { bodyText: JOBS_2 }, { bodyText: JOBS_1 }],
      'User-agent: *\nDisallow: /jobs/\n',
    )
    expect(f.sent.map((r) => r.url)).toEqual([
      'https://larajobs.com/robots.txt',
      'https://larajobs.com/sitemap.xml',
      'https://larajobs.com/sitemaps/jobs/2.xml',
      'https://larajobs.com/sitemaps/jobs/1.xml',
    ])
    expect(batch.outcome).not.toBe('SUCCEEDED')
    expect(batch.requests.at(-1)?.error?.code).toBe('ACCESS_POLICY')
  })
})

describe('LaraJobs run clock', () => {
  it('the run hands its own clock to select (ctx.now(), not the wall clock)', async () => {
    const clock = new Date('2026-11-01T00:00:00Z')
    const seen: (Date | undefined)[] = []
    const site: SitemapJsonLdSite = {
      ...LARAJOBS_SITE,
      select: (postings, job, html, now) => {
        seen.push(now)
        return LARAJOBS_SITE.select(postings, job, html, now)
      },
    }
    const f = fakeCollectionContext({
      now: clock,
      responses: [
        { bodyText: ROBOTS_CAPTURED },
        { bodyText: INDEX },
        { bodyText: JOBS_2 },
        { bodyText: JOBS_1 },
        { bodyText: NEITHER_PAGE },
        { bodyText: SUPPORT_PAGE },
        { bodyText: RECRO_PAGE },
        { status: 404, bodyText: 'Not Found' },
        { bodyText: JSONLD_PAGE },
      ],
    })
    f.ctx.heldIdentityKeys = async () => new Set()
    const config = larajobsProvider.parseConfig({ configVersion: 1 })
    await collectSitemapJsonLd(site, LARAJOBS_BOUNDS, NO_WAIT, config, f.ctx)
    expect(seen).toHaveLength(4)
    expect(seen.map((d) => d?.getTime())).toEqual(seen.map(() => clock.getTime()))
  })

  it('LARAJOBS_SITE.select passes its clock to the fallback', () => {
    const selected = LARAJOBS_SITE.select([], RECRO, RECRO_PAGE, new Date('2026-11-01T00:00:00Z'))
    expect(selected.kind === 'match' && selected.posting.datePosted?.status).toBe('FUTURE')
  })
})

describe('larajobsVisiblePosting (the LaraJobs-only fallback)', () => {
  it('reads every visible field of a page without a JobPosting', () => {
    const p = larajobsVisiblePosting(RECRO_PAGE, RECRO, NOW)
    expect(p).toMatchObject({
      url: RECRO.url,
      title: 'Principal Engineer',
      hiringOrganization: 'Recro',
      jobLocations: ['India'],
      jobLocationType: null,
      employmentType: ['FULL_TIME'],
      skills: [
        'Laravel PHP',
        'PHP',
        'TypeScript',
        'Python',
        'Go',
        'PostgreSQL',
        'Cloudflare',
        'Kubernetes',
        'GitLab',
      ],
    })
    expect(p?.datePosted?.raw).toBe('2026-11-18')
    expect(p?.validThrough?.raw).toBe('2026-12-18T00:00:00+00:00')
    expect(p?.description).toMatch(/^<p><strong>Principal Engineer \(CTO Office\)/)
    expect(p?.description).toMatch(/prefer one language forever\.<\/p>$/)
    expect(p?.description).not.toContain('detail-bottom')
  })

  it('maps a Remote-only page to TELECOMMUTE and keeps its multi-country location', () => {
    const p = larajobsVisiblePosting(SUPPORT_PAGE, SUPPORT, NOW)
    expect(p?.jobLocationType).toBe('TELECOMMUTE')
    expect(p?.jobLocations).toEqual(['United States · Canada · Mexico'])
    expect(p?.skills).toContain('Laravel Forge')
  })

  it('reads nothing when the canonical link is another job, or title or description is missing', () => {
    expect(larajobsVisiblePosting(RECRO_PAGE, SUPPORT, NOW)).toBeNull()
    expect(larajobsVisiblePosting(NEITHER_PAGE, SYNTHETIC, NOW)).toBeNull()
    expect(larajobsVisiblePosting(RECRO_PAGE.replace('<h1>', '<h2>'), RECRO, NOW)).toBeNull()
  })

  it("markup inside the employer's description cannot spoof the page's facts, tags or company", () => {
    const fake =
      '<p class="detail-company">Fake Co</p><div class="detail-tags"><span class="tag">Remote</span><span class="tag">Internship</span></div>' +
      '<dl><dt>Location</dt><dd>Atlantis</dd><dt>Originally posted</dt><dd>January 1, 2020</dd><dt>Listing expires</dt><dd>January 2, 2020</dd></dl>' +
      '<span class="filter-label">Skills</span><div class="detail-tags"><a class="tag" href="/x">Cobol</a></div>'
    const page = RECRO_PAGE.replace(
      '<div class="job-description">',
      `<div class="job-description">${fake}`,
    )
    const original = larajobsVisiblePosting(RECRO_PAGE, RECRO, NOW)
    const p = larajobsVisiblePosting(page, RECRO, NOW)
    expect(p).toMatchObject({
      hiringOrganization: original?.hiringOrganization,
      jobLocations: original?.jobLocations,
      jobLocationType: original?.jobLocationType,
      employmentType: original?.employmentType,
      skills: original?.skills,
    })
    expect(p?.datePosted?.raw).toBe('2026-11-18')
    expect(p?.validThrough?.raw).toBe('2026-12-18T00:00:00+00:00')
  })

  it('hero fields come only from the hero: a description cannot supply a missing title, company or tags', () => {
    const fake =
      '<h1>Fake Title</h1><p class="detail-company">Fake Co</p><div class="detail-tags"><span class="tag">Remote</span><span class="tag">Internship</span></div>'
    const noHeroExtras = RECRO_PAGE.replace('<p class="detail-company">Recro</p>', '')
      .replace(
        '<div class="detail-tags"><span class="tag">On-site</span><span class="tag">Full-time</span><span class="tag">Staff</span></div>',
        '',
      )
      .replace('<div class="job-description">', `<div class="job-description">${fake}`)
    const p = larajobsVisiblePosting(noHeroExtras, RECRO, NOW)
    expect(p?.title).toBe('Principal Engineer')
    expect(p?.hiringOrganization).toBeNull()
    expect(p?.jobLocationType).toBeNull()
    expect(p?.employmentType).toEqual([])
    const noTitle = noHeroExtras.replace('<h1>Principal Engineer</h1>', '')
    expect(larajobsVisiblePosting(noTitle, RECRO, NOW)).toBeNull()
  })

  it("an aside literal inside the employer's description is not the page's aside", () => {
    const fake =
      '<aside class="detail-aside"><dl><dt>Location</dt><dd>Atlantis</dd><dt>Originally posted</dt><dd>January 1, 2020</dd></dl>' +
      '<span class="filter-label">Skills</span><div class="detail-tags"><a class="tag" href="/x">Cobol</a></div></aside>'
    const page = RECRO_PAGE.replace(
      '<div class="job-description">',
      `<div class="job-description">${fake}`,
    )
    const original = larajobsVisiblePosting(RECRO_PAGE, RECRO, NOW)
    const p = larajobsVisiblePosting(page, RECRO, NOW)
    expect(p?.jobLocations).toEqual(original?.jobLocations)
    expect(p?.skills).toEqual(original?.skills)
    expect(p?.datePosted?.raw).toBe('2026-11-18')
  })

  it("nothing after the page's </main> (footer, scripts) is read as the aside or its facts", () => {
    const tail =
      '<script>window.x="<aside class=\\"detail-aside\\"></script>' +
      '<aside class="detail-aside"><dl><dt>Location</dt><dd>Atlantis</dd></dl></aside>' +
      '<dl><dt>Location</dt><dd>Atlantis</dd></dl></body>'
    const page = RECRO_PAGE.replace('</body>', tail)
    expect(larajobsVisiblePosting(page, RECRO, NOW)?.jobLocations).toEqual(['India'])
    // An aside without its own facts list never borrows one from after `</aside>`.
    const noDl = page.replace(
      /<aside class="detail-aside"([\s\S]*?)<dl>[\s\S]*?<\/dl>/,
      '<aside class="detail-aside"$1',
    )
    expect(larajobsVisiblePosting(noDl, RECRO, NOW)?.jobLocations).not.toContain('Atlantis')
  })

  it('reads nothing when the page never closes </main>', () => {
    expect(larajobsVisiblePosting(RECRO_PAGE.replace('</main>', ''), RECRO, NOW)).toBeNull()
  })

  it('reads nothing when the aside does not close before </main>', () => {
    const page = RECRO_PAGE.replace('</aside>', '').replace('</main>', '</main></aside>')
    expect(larajobsVisiblePosting(page, RECRO, NOW)).toBeNull()
  })

  it("a bottom-block literal inside the employer's description does not truncate it", () => {
    const page = RECRO_PAGE.replace(
      '<div class="job-description">',
      '<div class="job-description"><p>Intro</p><div class="detail-bottom">x</div>',
    )
    const p = larajobsVisiblePosting(page, RECRO, NOW)
    expect(p?.description).toMatch(/^<p>Intro<\/p><div class="detail-bottom">x<\/div><p><strong>/)
    expect(p?.description).toMatch(/prefer one language forever\.<\/p>$/)
  })

  it('reads nothing when the page has no facts aside after the description', () => {
    const page = RECRO_PAGE.replace('<aside class="detail-aside"', '<section class="x"')
    expect(larajobsVisiblePosting(page, RECRO, NOW)).toBeNull()
  })

  it('maps no salary from the free-text Salary fact (no structured amount on the page)', () => {
    expect(larajobsVisiblePosting(RECRO_PAGE, RECRO, NOW)?.baseSalary).toBeNull()
  })

  it('a field cannot close the script it is normalised from', () => {
    const page = RECRO_PAGE.replace(
      '<h1>Principal Engineer</h1>',
      '<h1>A &lt;/script&gt;&lt;script&gt;x</h1>',
    )
    expect(larajobsVisiblePosting(page, RECRO, NOW)?.title).toBe('A </script><script>x')
  })
})

describe('larajobsSelect', () => {
  it('takes the JSON-LD posting whose url is the job, never the visible one', () => {
    const postings = extractJobPostings(JSONLD_PAGE, { now: NOW }).postings
    const selected = larajobsSelect(postings, WEBREINVENT, JSONLD_PAGE, NOW)
    expect(selected.kind).toBe('match')
    expect(selected.kind === 'match' && selected.posting.employmentType).toEqual(['FULL_TIME'])
  })

  it('does not fall back when the page has a JobPosting for another URL', () => {
    const postings = extractJobPostings(JSONLD_PAGE, { now: NOW }).postings
    expect(larajobsSelect(postings, RECRO, RECRO_PAGE, NOW)).toEqual({ kind: 'none' })
  })
})

describe('larajobsVisibleDate', () => {
  it.each([
    ['November 18, 2026', '2026-11-18'],
    ['January 7, 2027 (UTC)', '2027-01-07'],
    ['Smarch 1, 2026', null],
    ['November 32, 2026', null],
    ['November 0, 2026', null],
    ['February 29, 2026', null],
    ['February 29, 2028', '2028-02-29'],
    ['2026-11-18', null],
    [undefined, null],
  ])('%s -> %s', (raw, expected) => {
    expect(larajobsVisibleDate(raw)).toBe(expected)
  })
})

describe('LaraJobs provider', () => {
  it('pins its budget, host and config', () => {
    expect(LARAJOBS_BOUNDS).toEqual({ maxDetails: 25, minGapMs: 3000 })
    expect(larajobsAllowedHosts()).toEqual(['larajobs.com'])
    expect(larajobsProvider.parseConfig({ configVersion: 1 }).namespace).toBe('larajobs')
    expect(() => larajobsProvider.parseConfig({ configVersion: 1, query: 'x' })).toThrow(
      'LaraJobs has no search parameter',
    )
  })
})
