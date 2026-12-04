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
    expect(fingerprintAlgorithm(xmlEnvelopeFingerprint(xml('<a/>')))).toBe('xml-envelope')
    expect(fingerprintAlgorithm(createHash('sha256').update('["a","b","c"]').digest('hex'))).toBe(
      'legacy',
    )
  })
})

describe('envelope fingerprint: XML envelope (task-sources-health-false-positives)', () => {
  // Rule: the root and its element/attribute names; a child name that repeats among its siblings
  // is a record, recorded by name and never walked into; a lone child is walked. Literals are
  // sha256 over the sorted name list written out by hand (JSON form), tagged `feed0003`.

  it('RSS: items that differ only in optional tags give the same fingerprint', () => {
    const one = xmlEnvelopeFingerprint(
      xml(
        '<rss v="2"><channel><title>t</title><item><title>a</title><link>b</link></item><item><title>c</title></item></channel></rss>',
      ),
    )
    const two = xmlEnvelopeFingerprint(
      xml(
        '<rss v="2"><channel><title>t</title><item><title>a</title><enclosure url="u"/></item><item><title>c</title><link>d</link><guid>g</guid></item></channel></rss>',
      ),
    )
    expect(one).toBe(two)
    expect(one).toBe('feed0003394f4efdf84da76ee4664197ecf41e90dd1da7165392f1a4b359515b')
  })

  it('Personio: an optional tag inside one position does not move the fingerprint', () => {
    const plain = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id><name>a</name></position><position><id>2</id><name>b</name></position></workzag-jobs>',
      ),
    )
    const withOptional = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id><name>a</name><salary>9</salary></position><position><id>2</id><name>b</name></position></workzag-jobs>',
      ),
    )
    expect(withOptional).toBe(plain)
    expect(plain).toBe('feed0003a670f2c1128cf0e752b4fe3419475a2444954a054e745ceffb9c3ec7')
  })

  it('a renamed record element gives a different fingerprint', () => {
    const position = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id></position><position><id>2</id></position></workzag-jobs>',
      ),
    )
    const posting = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><posting><id>1</id></posting><posting><id>2</id></posting></workzag-jobs>',
      ),
    )
    expect(position).not.toBe(posting)
    expect(posting).toBe('feed000336d410aa0b9383d0b414eb8a6424463c84711ad278b38d90556e6b26')
  })

  it('a renamed root element gives a different fingerprint', () => {
    const root = xmlEnvelopeFingerprint(
      xml(
        '<workzag-jobs><position><id>1</id></position><position><id>2</id></position></workzag-jobs>',
      ),
    )
    const renamed = xmlEnvelopeFingerprint(
      xml('<jobs><position><id>1</id></position><position><id>2</id></position></jobs>'),
    )
    expect(root).not.toBe(renamed)
  })

  it('XML: an attribute on the root is part of the envelope; an attribute is not the element of the same name', () => {
    expect(xmlEnvelopeFingerprint(xml('<rss v="2"/>'))).toBe(
      'feed00037a511e5eb297d945d578586597b1d82c794419cc404ac81c1511285d',
    )
    expect(xmlEnvelopeFingerprint(xml('<a title="x"/>'))).not.toBe(
      xmlEnvelopeFingerprint(xml('<a><title>x</title></a>')),
    )
  })
})
