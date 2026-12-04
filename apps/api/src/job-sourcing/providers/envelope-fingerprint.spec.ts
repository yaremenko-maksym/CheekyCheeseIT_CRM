import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { xmlPort } from '../xml'
import {
  fingerprintAlgorithm,
  jsonEnvelopeFingerprint,
  xmlEnvelopeFingerprint,
} from './envelope-fingerprint'

const xml = (text: string) => xmlPort.parseDocument(new TextEncoder().encode(text)).root

describe('envelope fingerprint (U2 AC 4)', () => {
  // Hand-computed: tag `feed0002` + the first 56 hex of sha256 over the sorted top-level key list.
  const tagged = (input: string) =>
    `feed0002${createHash('sha256').update(input).digest('hex').slice(0, 56)}`

  it('JSON: the tagged sha256 of the sorted TOP-LEVEL keys only (hand-computed)', () => {
    expect(jsonEnvelopeFingerprint({ b: 1, a: [{ c: 2 }, { c: 3, d: 4 }] })).toBe(
      tagged('["a","b"]'),
    )
    expect(jsonEnvelopeFingerprint({ b: 1, a: 2 })).toMatch(/^[0-9a-f]{64}$/)
  })

  it('JSON: items with different optional keys give the same fingerprint (HN_HIRING drift)', () => {
    const one = jsonEnvelopeFingerprint({ hits: [{ id: 1, title: 'x' }], nbHits: 1 })
    const two = jsonEnvelopeFingerprint({ nbHits: 9, hits: [{ id: 2, story_text: 'y', url: 'u' }] })
    expect(one).toBe(two)
  })

  it('JSON: a 1-item last page and a 50-item page give the same fingerprint (JOBICY_API resume)', () => {
    const item = (i: number) => (i % 2 ? { id: i, salaryMin: 1 } : { id: i, tags: ['a'] })
    const last = jsonEnvelopeFingerprint({ jobs: [item(0)], jobCount: 1 })
    const full = jsonEnvelopeFingerprint({
      jobs: Array.from({ length: 50 }, (_, i) => item(i)),
      jobCount: 50,
    })
    expect(last).toBe(full)
  })

  it('JSON: a renamed or added top-level key gives a different fingerprint', () => {
    const one = jsonEnvelopeFingerprint({ jobs: [], total: 1 })
    const renamed = jsonEnvelopeFingerprint({ items: [], total: 1 })
    const added = jsonEnvelopeFingerprint({ jobs: [], total: 1, next: null })
    expect(new Set([one, renamed, added]).size).toBe(3)
  })

  it('JSON: a root array hashes a fixed marker, whatever its items (LEVER_ATS); array vs object differs', () => {
    const marker = tagged('array')
    expect(jsonEnvelopeFingerprint([{ id: 1, a: 1 }])).toBe(marker)
    expect(jsonEnvelopeFingerprint([{ id: 2, b: 2 }, { id: 3 }])).toBe(marker)
    expect(jsonEnvelopeFingerprint([])).toBe(marker)
    expect(jsonEnvelopeFingerprint({})).toBe(tagged('[]'))
    expect(jsonEnvelopeFingerprint({ array: 1 })).not.toBe(marker)
  })

  it('JSON: a scalar root has no keys', () => {
    expect(jsonEnvelopeFingerprint('text')).toBe(tagged('[]'))
    expect(jsonEnvelopeFingerprint(null)).toBe(tagged('[]'))
  })

  it('JSON: a key that looks like a separator cannot collide with two keys', () => {
    expect(jsonEnvelopeFingerprint({ 'a","b': 1 })).not.toBe(
      jsonEnvelopeFingerprint({ a: 1, b: 2 }),
    )
  })

  it('the algorithm is told apart: JSON, new XML and legacy fingerprints never compare', () => {
    expect(fingerprintAlgorithm(jsonEnvelopeFingerprint({ a: 1 }))).toBe('json-top-level')
    expect(fingerprintAlgorithm(xmlEnvelopeFingerprint(xml('<a/>'), []))).toBe('xml-envelope')
    expect(fingerprintAlgorithm(createHash('sha256').update('["a","b","c"]').digest('hex'))).toBe(
      'legacy',
    )
  })
})

describe('envelope fingerprint: XML envelope (task-sources-health-false-positives)', () => {
  // Rule: the root and the names along it (elements and `@` attributes). A declared record element
  // is skipped entirely: it adds no name, whatever its count, so 0, 1 and 3 records hash the same.
  // Literals are sha256 over the sorted name list written out by hand (JSON form), tagged `feed0003`.

  it('RSS: items that differ only in optional tags give the same fingerprint', () => {
    const one = xmlEnvelopeFingerprint(
      xml(
        '<rss v="2"><channel><title>t</title><item><title>a</title><link>b</link></item><item><title>c</title></item></channel></rss>',
      ),
      ['item'],
    )
    const two = xmlEnvelopeFingerprint(
      xml(
        '<rss v="2"><channel><title>t</title><item><title>a</title><enclosure url="u"/></item><item><title>c</title><link>d</link><guid>g</guid></item></channel></rss>',
      ),
      ['item'],
    )
    expect(one).toBe(two)
    expect(one).toBe('feed0003c74f43bb04cdbc5e8d8afd8116cd45543d7c94feed3c9191e44aeb30')
  })

  it('RSS: 0, 1 and 3 items of the same feed give the same fingerprint', () => {
    const feed = (items: string): string =>
      xmlEnvelopeFingerprint(xml(`<rss v="2"><channel><title>t</title>${items}</channel></rss>`), [
        'item',
      ])
    const none = feed('')
    expect(feed('<item><title>a</title></item>')).toBe(none)
    expect(
      feed(
        '<item><title>a</title></item><item><title>b</title><link>x</link></item><item><title>c</title></item>',
      ),
    ).toBe(none)
  })

  it('Personio: an optional tag inside one position does not move the fingerprint', () => {
    const plain = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id><name>a</name></position><position><id>2</id><name>b</name></position></workzag-jobs>',
      ),
      ['position'],
    )
    const withOptional = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id><name>a</name><salary>9</salary></position><position><id>2</id><name>b</name></position></workzag-jobs>',
      ),
      ['position'],
    )
    expect(withOptional).toBe(plain)
    expect(plain).toBe('feed00038efd24cf645390dc307a1433c427129a9fea910b4e5d7ce85cb1a07a')
  })

  it('Personio: 0, 1 and 3 positions give the same fingerprint (the lone-record case)', () => {
    const board = (positions: string): string =>
      xmlEnvelopeFingerprint(xml(`<workzag-jobs>${positions}</workzag-jobs>`), ['position'])
    const none = board('')
    expect(board('<position><id>1</id></position>')).toBe(none)
    expect(
      board(
        '<position><id>1</id></position><position><id>2</id></position><position><id>3</id></position>',
      ),
    ).toBe(none)
  })

  it('a renamed record element gives a different fingerprint', () => {
    const position = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id></position><position><id>2</id></position></workzag-jobs>',
      ),
      ['position'],
    )
    const posting = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><posting><id>1</id></posting><posting><id>2</id></posting></workzag-jobs>',
      ),
      ['position'],
    )
    expect(position).not.toBe(posting)
    expect(posting).toBe('feed0003c10a90b30b73caaac2d519c816581185a1e47dcbb182bff1f096d8ef')
  })

  it('a renamed root element gives a different fingerprint', () => {
    const root = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id></position><position><id>2</id></position></workzag-jobs>',
      ),
      ['position'],
    )
    const renamed = xmlEnvelopeFingerprint(
      xml('<jobs><position><id>1</id></position><position><id>2</id></position></jobs>'),
      ['position'],
    )
    expect(root).not.toBe(renamed)
  })

  it('XML: an attribute on the root is part of the envelope; an attribute is not the element of the same name', () => {
    expect(xmlEnvelopeFingerprint(xml('<rss v="2"/>'), [])).toBe(
      'feed00037a511e5eb297d945d578586597b1d82c794419cc404ac81c1511285d',
    )
    expect(xmlEnvelopeFingerprint(xml('<a title="x"/>'), [])).not.toBe(
      xmlEnvelopeFingerprint(xml('<a><title>x</title></a>'), []),
    )
  })
})
