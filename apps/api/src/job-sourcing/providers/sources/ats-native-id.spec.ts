import { describe, expect, it } from 'vitest'
import type { ZodType } from 'zod'
import { sourceFixture } from '../../../test/source-fixtures'
import { arbeitnowProvider, arbeitnowSpec } from './arbeitnow.provider'
import { ashbyProvider, ashbySpec } from './ashby.provider'
import { greenhouseProvider, greenhouseSpec } from './greenhouse.provider'
import { himalayasBrowseSpec, himalayasProvider, himalayasSearchSpec } from './himalayas.provider'
import { hnHiringProvider, hnSpec } from './hn-hiring.provider'
import { jobgetherProvider, jobgetherSpecFor } from './jobgether.provider'
import { jobicyProvider, jobicySpec } from './jobicy.provider'
import { leverProvider, leverSpec } from './lever.provider'
import { remoteokProvider, remoteokSpec } from './remoteok.provider'
import { remotiveProvider, remotiveSpec } from './remotive.provider'

/**
 * `nativeIdOf` is the provider's own id for an item, and the loop's collision check compares it
 * across items that landed on one identity key. The check is reachable only for URL-keyed
 * identity, which none of these adapters uses for a normal id, so nothing but a look at the spec
 * object can see that `nativeIdOf` and the `mapItem` native id are the SAME field. One table
 * for every provider (item 321 folded the former `native-id.spec.ts` rows in here). Expected
 * ids are literals read from the captures.
 */

interface Row {
  name: string
  /** The fixture the row's items come from, under `__fixtures__/<name>/`. */
  fixture: string
  spec: {
    itemSchema: ZodType<unknown>
    nativeIdOf: (item: never, config: never) => string | null
    mapItem: (item: never, config: never) => { nativeId?: string | null }
  }
  config: unknown
  rawItem: unknown
  expected: string
}

const jobs = (provider: string, name: string): unknown[] => {
  const doc = sourceFixture(provider, name)
  return Array.isArray(doc) ? doc : (doc as { jobs: unknown[] }).jobs
}

// The former `native-id.spec.ts` rows addressed their item by key (or, for a bare-array feed,
// by index 1 — the first posting is a promoted slot on some boards).
const first = (provider: string, name: string, key: string): unknown => {
  const doc = sourceFixture(provider, name)
  const list = Array.isArray(doc) ? doc.slice(1) : (doc as Record<string, unknown[]>)[key]
  return list?.[0]
}

const rows: Row[] = [
  {
    name: 'greenhouse',
    fixture: 'airbnb-board',
    spec: greenhouseSpec as Row['spec'],
    config: greenhouseProvider.parseConfig({ configVersion: 1, board: 'airbnb' }),
    rawItem: jobs('greenhouse', 'airbnb-board')[0],
    expected: '8102684',
  },
  {
    name: 'lever',
    fixture: 'spotify-page1',
    spec: leverSpec as Row['spec'],
    config: leverProvider.parseConfig({ configVersion: 1, board: 'spotify' }),
    rawItem: jobs('lever', 'spotify-page1')[0],
    expected: 'e2c7bbb8-f873-42c7-811f-0bd45bf452ae',
  },
  {
    name: 'ashby',
    fixture: 'linear-board',
    spec: ashbySpec as Row['spec'],
    config: ashbyProvider.parseConfig({ configVersion: 1, board: 'linear' }),
    rawItem: jobs('ashby', 'linear-board')[0],
    expected: 'c97e034e-19a8-4ec7-89a5-c81987451da8',
  },
  // --- folded in from the former `native-id.spec.ts` (item 321); `fixture` is unused for these:
  // their raw item came from `first()` above, by key/index rather than the `{jobs}` shape.
  {
    name: 'remoteok',
    fixture: 'feed',
    spec: remoteokSpec as Row['spec'],
    config: remoteokProvider.parseConfig({ configVersion: 1 }),
    rawItem: first('remoteok', 'feed', ''),
    expected: '1137557',
  },
  {
    name: 'remotive',
    fixture: 'software-dev',
    spec: remotiveSpec as Row['spec'],
    config: remotiveProvider.parseConfig({ configVersion: 1, category: 'devops' }),
    rawItem: first('remotive', 'software-dev', 'jobs'),
    expected: '2091158',
  },
  {
    name: 'himalayas (browse)',
    fixture: 'browse-page1',
    spec: himalayasBrowseSpec as Row['spec'],
    config: himalayasProvider.parseConfig({ configVersion: 1 }),
    rawItem: first('himalayas', 'browse-page1', 'jobs'),
    expected:
      'https://himalayas.app/companies/bright-vision-technologies/jobs/data-platform-architect-1149275416',
  },
  {
    name: 'himalayas (search)',
    fixture: 'search-page1',
    spec: himalayasSearchSpec as Row['spec'],
    config: himalayasProvider.parseConfig({ configVersion: 1, endpoint: 'search' }),
    rawItem: first('himalayas', 'search-page1', 'jobs'),
    expected:
      'https://himalayas.app/companies/micro1/jobs/mechanical-engineering-expert-msc-or-phd',
  },
  {
    name: 'jobicy',
    fixture: 'seeded-page1',
    spec: jobicySpec as Row['spec'],
    config: jobicyProvider.parseConfig({ configVersion: 1 }),
    rawItem: first('jobicy', 'seeded-page1', 'jobs'),
    expected: '156602',
  },
  {
    name: 'arbeitnow',
    fixture: 'page-1',
    spec: arbeitnowSpec as Row['spec'],
    config: arbeitnowProvider.parseConfig({ configVersion: 1 }),
    rawItem: first('arbeitnow', 'page-1', 'data'),
    expected: 'inside-solutions-engineer-454685',
  },
  {
    name: 'jobgether',
    fixture: 'page-1',
    spec: jobgetherSpecFor(new Date('2026-10-24T03:00:00Z')) as Row['spec'],
    config: jobgetherProvider.parseConfig({ configVersion: 1 }),
    rawItem: first('jobgether', 'page-1', 'jobs'),
    expected: '6adc0a6822c2644c03e6a821',
  },
  {
    name: 'hn-hiring (thread step)',
    fixture: 'thread-2026-10',
    spec: hnSpec(new Date('2026-10-24T03:00:00Z'), 45) as Row['spec'],
    config: hnHiringProvider.parseConfig({ configVersion: 1 }),
    rawItem: first('hn-hiring', 'thread-2026-10', 'children'),
    expected: '49922584',
  },
]

describe('nativeIdOf is the provider id, and the same field mapItem keys identity on', () => {
  it.each(rows.map((r) => [r.name, r] as const))('%s', (_name, row) => {
    const item = row.spec.itemSchema.parse(row.rawItem) as never
    expect(row.spec.nativeIdOf(item, row.config as never)).toBe(row.expected)
    expect(row.spec.mapItem(item, row.config as never).nativeId).toBe(row.expected)
  })

  it('the next posting gives a different id (the id is not a constant)', () => {
    // Only the ATS rows above are `{jobs}`-shaped, so only they can be re-read through `jobs()`.
    for (const row of rows.filter((r) => ['greenhouse', 'lever', 'ashby'].includes(r.name))) {
      const second = row.spec.itemSchema.parse(jobs(row.name, row.fixture)[1]) as never
      expect(row.spec.nativeIdOf(second, row.config as never)).not.toBe(row.expected)
    }
  })

  it('two different items give two different ids (the id is not a constant)', () => {
    const a = remotiveSpec.itemSchema.parse(first('remotive', 'software-dev', 'jobs'))
    const doc = sourceFixture('remotive', 'software-dev') as { jobs: unknown[] }
    const b = remotiveSpec.itemSchema.parse(doc.jobs[1])
    const cfg = remotiveProvider.parseConfig({ configVersion: 1, category: 'devops' })
    expect(remotiveSpec.nativeIdOf(a, cfg)).not.toBe(remotiveSpec.nativeIdOf(b, cfg))
  })
})
