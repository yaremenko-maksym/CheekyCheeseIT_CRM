/**
 * documents-filter-sort.spec.ts — unit tests for filterDocuments / sortDocuments.
 *
 * TDD: RED phase — these tests are written before the implementation.
 * AC6 (task-documents-search-sort).
 */
import { describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import type { Document, InvoiceListItem } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import {
  DEFAULT_SORT,
  SORT_OPTION_MESSAGES,
  filterAndSortInvoices,
  filterDocuments,
  sortDocuments,
  type SortKey,
} from './documents-filter-sort'

// ---------------------------------------------------------------------------
// Minimal Document fixture factory
// ---------------------------------------------------------------------------

function makeDoc(overrides: Partial<Document>): Document {
  return {
    id: 'doc-' + Math.random().toString(36).slice(2),
    ownerId: 'owner-1',
    projectId: null,
    category: 'RESUME',
    name: 'file.pdf',
    originalName: null,
    s3Key: 'documents/RESUME/owner-1/file.pdf',
    thumbnailS3Key: null,
    sizeBytes: 1024,
    mimeType: 'application/pdf',
    uploadedBy: 'owner-1',
    uploadedByDisplayName: null,
    deletedAt: null,
    deletedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    invoiceTransactionId: null,
    invoicePendingSignature: false,
    source: null,
    statusBadge: null,
    ...overrides,
  } as Document
}

// ---------------------------------------------------------------------------
// filterDocuments
// ---------------------------------------------------------------------------

describe('filterDocuments', () => {
  it('returns full list when query is empty string', () => {
    const docs = [makeDoc({ originalName: 'Резюме.pdf' }), makeDoc({ originalName: 'Скан.jpg' })]
    expect(filterDocuments(docs, '', i18n)).toHaveLength(2)
  })

  it('returns full list when query is whitespace only', () => {
    const docs = [makeDoc({ originalName: 'foo.pdf' })]
    expect(filterDocuments(docs, '   ', i18n)).toHaveLength(1)
  })

  it('filters by substring in originalName (case-insensitive)', () => {
    const docs = [
      makeDoc({ originalName: 'Резюме Senior.pdf', name: 'rezyume.pdf' }),
      makeDoc({ originalName: 'Скан паспорта.jpg', name: 'scan.jpg' }),
    ]
    expect(filterDocuments(docs, 'резюме', i18n)).toHaveLength(1)
    expect(filterDocuments(docs, 'РЕЗЮМЕ', i18n)).toHaveLength(1)
    expect(filterDocuments(docs, 'senior', i18n)).toHaveLength(1)
  })

  it('falls back to name when originalName is null', () => {
    const docs = [
      makeDoc({ originalName: null, name: 'my-contract.pdf' }),
      makeDoc({ originalName: null, name: 'avatar.png' }),
    ]
    expect(filterDocuments(docs, 'contract', i18n)).toHaveLength(1)
    expect(filterDocuments(docs, 'CONTRACT', i18n)).toHaveLength(1)
  })

  it('matches kirilic in originalName', () => {
    const docs = [
      makeDoc({ originalName: 'Підписаний договір.pdf' }),
      makeDoc({ originalName: 'Invoice_2026.pdf' }),
    ]
    expect(filterDocuments(docs, 'договір', i18n)).toHaveLength(1)
    expect(filterDocuments(docs, 'ДОГОВІР', i18n)).toHaveLength(1)
  })

  it('returns empty array when no match', () => {
    const docs = [makeDoc({ originalName: 'Резюме.pdf' })]
    expect(filterDocuments(docs, 'totally-absent', i18n)).toHaveLength(0)
  })

  it('matches partial substring in middle of filename', () => {
    const docs = [makeDoc({ originalName: 'Трудовий_договір_CHK-7F3A9C.pdf' })]
    expect(filterDocuments(docs, 'CHK-7F', i18n)).toHaveLength(1)
    expect(filterDocuments(docs, 'chk-7f', i18n)).toHaveLength(1)
  })

  it('does NOT mutate the original array', () => {
    const docs = [makeDoc({ originalName: 'A.pdf' }), makeDoc({ originalName: 'B.pdf' })]
    const original = [...docs]
    filterDocuments(docs, 'A', i18n)
    expect(docs).toEqual(original)
  })
})

// ---------------------------------------------------------------------------
// sortDocuments
// ---------------------------------------------------------------------------

describe('sortDocuments', () => {
  it('date_desc: newest first (default sort)', () => {
    const docs = [
      makeDoc({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' }),
      makeDoc({ id: 'new', createdAt: '2026-06-01T00:00:00.000Z' }),
    ]
    const sorted = sortDocuments(docs, 'date_desc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('new')
    expect(sorted[1]?.id).toBe('old')
  })

  it('date_asc: oldest first', () => {
    const docs = [
      makeDoc({ id: 'new', createdAt: '2026-06-01T00:00:00.000Z' }),
      makeDoc({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' }),
    ]
    const sorted = sortDocuments(docs, 'date_asc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('old')
    expect(sorted[1]?.id).toBe('new')
  })

  it('name_asc: alphabetical A→Z using compareNames(locale)', () => {
    const docs = [
      makeDoc({ id: 'c', originalName: 'Цена.pdf', name: 'tsena.pdf' }),
      makeDoc({ id: 'a', originalName: 'Абитуриент.pdf', name: 'abiturient.pdf' }),
      makeDoc({ id: 'b', originalName: 'Балans.pdf', name: 'balans.pdf' }),
    ]
    const sorted = sortDocuments(docs, 'name_asc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('a')
    expect(sorted[1]?.id).toBe('b')
    expect(sorted[2]?.id).toBe('c')
  })

  it('name_desc: alphabetical Z→A using compareNames(locale)', () => {
    const docs = [
      makeDoc({ id: 'a', originalName: 'Абитуриент.pdf', name: 'abiturient.pdf' }),
      makeDoc({ id: 'b', originalName: 'Балans.pdf', name: 'balans.pdf' }),
      makeDoc({ id: 'c', originalName: 'Цена.pdf', name: 'tsena.pdf' }),
    ]
    const sorted = sortDocuments(docs, 'name_desc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('c')
    expect(sorted[1]?.id).toBe('b')
    expect(sorted[2]?.id).toBe('a')
  })

  // task-i18n-stage2-task8 (audit §2, COPY-M-core-15): the whole point of
  // taking `locale` as a parameter is that `і`/`ї`/`є` collate correctly
  // under the Ukrainian collator (they don't exist in the Russian alphabet
  // `localeCompare(…, 'ru')` used before this change, and `Intl.Collator`
  // with `sensitivity: 'base'` folds them to a Latin-adjacent position
  // under a `ru` tag instead of their real Ukrainian alphabetic slot).
  // Ukrainian alphabetic order for the initials used here: А < Є < І.
  it('name_asc: sorts Ukrainian names with і/ї/є correctly under the uk collation', () => {
    const docs = [
      makeDoc({ id: 'i', originalName: 'Ірина.pdf', name: 'irina.pdf' }),
      makeDoc({ id: 'a', originalName: 'Андрій.pdf', name: 'andriy.pdf' }),
      makeDoc({ id: 'e', originalName: 'Євген.pdf', name: 'yevgen.pdf' }),
    ]
    const sorted = sortDocuments(docs, 'name_asc', 'uk', i18n)
    expect(sorted.map((d) => d.id)).toEqual(['a', 'e', 'i'])
  })

  it('size_desc: largest first', () => {
    const docs = [
      makeDoc({ id: 'small', sizeBytes: 512 }),
      makeDoc({ id: 'large', sizeBytes: 99999 }),
      makeDoc({ id: 'medium', sizeBytes: 4096 }),
    ]
    const sorted = sortDocuments(docs, 'size_desc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('large')
    expect(sorted[1]?.id).toBe('medium')
    expect(sorted[2]?.id).toBe('small')
  })

  it('size_asc: smallest first', () => {
    const docs = [
      makeDoc({ id: 'large', sizeBytes: 99999 }),
      makeDoc({ id: 'small', sizeBytes: 512 }),
      makeDoc({ id: 'medium', sizeBytes: 4096 }),
    ]
    const sorted = sortDocuments(docs, 'size_asc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('small')
    expect(sorted[1]?.id).toBe('medium')
    expect(sorted[2]?.id).toBe('large')
  })

  it('name sort: falls back to name when originalName is null', () => {
    const docs = [
      makeDoc({ id: 'b', originalName: null, name: 'zebra.pdf' }),
      makeDoc({ id: 'a', originalName: null, name: 'apple.pdf' }),
    ]
    const sorted = sortDocuments(docs, 'name_asc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('a')
    expect(sorted[1]?.id).toBe('b')
  })

  it('does NOT mutate the original array', () => {
    const docs = [
      makeDoc({ id: 'b', createdAt: '2026-06-01T00:00:00.000Z' }),
      makeDoc({ id: 'a', createdAt: '2026-01-01T00:00:00.000Z' }),
    ]
    const original = [...docs]
    sortDocuments(docs, 'date_asc', 'uk', i18n)
    expect(docs[0]?.id).toBe('b') // original order preserved
    expect(docs).toEqual(original)
  })

  it('is stable: equal keys preserve original order', () => {
    const sameDate = '2026-03-15T12:00:00.000Z'
    const docs = [
      makeDoc({ id: 'first', createdAt: sameDate }),
      makeDoc({ id: 'second', createdAt: sameDate }),
      makeDoc({ id: 'third', createdAt: sameDate }),
    ]
    const sorted = sortDocuments(docs, 'date_desc', 'uk', i18n)
    expect(sorted[0]?.id).toBe('first')
    expect(sorted[1]?.id).toBe('second')
    expect(sorted[2]?.id).toBe('third')
  })
})

// ---------------------------------------------------------------------------
// SORT_OPTION_MESSAGES (task-i18n-stage3a, Task 2, Step 3 — fix-round 1,
// SPEC-H-3; the legacy plain-string export removed by task-i18n-stage3e-pr1
// once its only consumer, `documents.tsx`, migrated onto this canon).
// ---------------------------------------------------------------------------

const SORT_KEYS: SortKey[] = [
  'date_desc',
  'date_asc',
  'name_asc',
  'name_desc',
  'size_desc',
  'size_asc',
]

describe('SORT_OPTION_MESSAGES', () => {
  it('has exactly one entry per SortKey', () => {
    expect(SORT_OPTION_MESSAGES.map((o) => o.value).sort()).toEqual([...SORT_KEYS].sort())
  })

  it('resolves to uk/en text per the active locale', async () => {
    await loadCatalog('uk')
    const dateDesc = SORT_OPTION_MESSAGES.find((o) => o.value === 'date_desc')
    expect(dateDesc && i18n._(dateDesc.label)).toBe('Спочатку нові')
    await loadCatalog('en')
    expect(dateDesc && i18n._(dateDesc.label)).toBe('Newest first')
  })

  // Mutation-gate gap-fill: the assertion above only ever resolves
  // 'date_desc' — every OTHER entry's `msg` template was a StringLiteral
  // mutant with zero test reaching it (Stryker: "Survived").
  it('resolves every remaining entry to its own uk text', async () => {
    await loadCatalog('uk')
    const resolve = (value: (typeof SORT_OPTION_MESSAGES)[number]['value']) => {
      const entry = SORT_OPTION_MESSAGES.find((o) => o.value === value)
      return entry && i18n._(entry.label)
    }
    expect(resolve('date_asc')).toBe('Спочатку старі')
    expect(resolve('name_asc')).toBe('Ім’я: А–Я')
    expect(resolve('name_desc')).toBe('Ім’я: Я–А')
    expect(resolve('size_desc')).toBe('Спочатку більші')
    expect(resolve('size_asc')).toBe('Спочатку менші')
  })

  it('DEFAULT_SORT points at an entry that actually exists in SORT_OPTION_MESSAGES', () => {
    expect(SORT_OPTION_MESSAGES.some((o) => o.value === DEFAULT_SORT)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Integration: filter then sort
// ---------------------------------------------------------------------------

describe('filterDocuments + sortDocuments combined', () => {
  it('applies filter and then sort correctly', () => {
    const docs = [
      makeDoc({ id: 'r2', originalName: 'Резюме Б.pdf', sizeBytes: 200 }),
      makeDoc({ id: 'other', originalName: 'Скан.jpg', sizeBytes: 50 }),
      makeDoc({ id: 'r1', originalName: 'Резюме А.pdf', sizeBytes: 500 }),
    ]
    const filtered = filterDocuments(docs, 'резюме', i18n)
    const sorted = sortDocuments(filtered, 'size_desc', 'uk', i18n)
    expect(sorted).toHaveLength(2)
    expect(sorted[0]?.id).toBe('r1')
    expect(sorted[1]?.id).toBe('r2')
  })
})

// ---------------------------------------------------------------------------
// i18n server-text PR2 — a virtual employee contract has no server-composed
// name: search and name-sort must work on what the user SEES (the catalog name
// in the viewer's locale), not on the `employee-contract` marker in `name`.
// ---------------------------------------------------------------------------

describe('filter/sort on a virtual employee contract (PR2)', () => {
  const contract = makeDoc({
    id: 'contract',
    category: 'CONTRACT',
    name: 'employee-contract',
    originalName: null,
    source: 'employee_contract',
    nameKind: 'CONTRACT_SIGNED',
    contractNumber: 'CHK-7F3A9C',
  })

  it('uk: found by the visible word and number, not by the marker', async () => {
    await loadCatalog('uk')
    expect(filterDocuments([contract], 'контракт', i18n)).toHaveLength(1)
    expect(filterDocuments([contract], 'chk-7f', i18n)).toHaveLength(1)
    expect(filterDocuments([contract], 'employee-contract', i18n)).toHaveLength(0)
  })

  it('en: found by the English visible word', async () => {
    await loadCatalog('en')
    expect(filterDocuments([contract], 'employee contract', i18n)).toHaveLength(1)
    expect(filterDocuments([contract], 'контракт', i18n)).toHaveLength(0)
  })

  it('name sort orders the contract by its visible name', async () => {
    await loadCatalog('uk')
    const before = makeDoc({ id: 'a', originalName: 'Анкета.pdf' })
    const after = makeDoc({ id: 'z', originalName: 'Я.pdf' })
    const sorted = sortDocuments([after, contract, before], 'name_asc', 'uk', i18n)
    // «Анкета» < «Контракт співробітника …» < «Я»; the marker «employee-contract»
    // would have sorted by latin «e» instead.
    expect(sorted.map((d) => d.id)).toEqual(['a', 'contract', 'z'])
  })
})

// Issue #1615 group 5 (owner D3): the MANAGER INVOICE tab sorts and searches invoice list items.
describe('filterAndSortInvoices', () => {
  const inv = (id: string, name: string, amount: string, createdAt: string): InvoiceListItem => ({
    transactionId: id,
    status: 'PENDING',
    type: 'SALARY',
    amount,
    currency: 'USDT',
    counterpartyName: name,
    createdAt,
  })
  // Each key orders these three differently, so a swapped comparator fails.
  const items = [
    inv('a', 'Bohdan', '20.00', '2026-03-01T00:00:00.000Z'),
    inv('b', 'anna', '300.00', '2026-01-01T00:00:00.000Z'),
    inv('c', 'Cyril', '100.00', '2026-02-01T00:00:00.000Z'),
  ]
  const ids = (key: SortKey, query = '') =>
    filterAndSortInvoices(items, query, key, 'en').map((i) => i.transactionId)

  it.each([
    ['date_desc', ['a', 'c', 'b']],
    ['date_asc', ['b', 'c', 'a']],
    ['name_asc', ['b', 'a', 'c']],
    ['name_desc', ['c', 'a', 'b']],
    ['size_desc', ['b', 'c', 'a']],
    ['size_asc', ['a', 'c', 'b']],
  ] as [SortKey, string[]][])('%s', (key, expected) => {
    expect(ids(key)).toEqual(expected)
  })

  it('search matches the counterparty name, trimmed and case-insensitive', () => {
    expect(ids('name_asc', '  ANN ')).toEqual(['b'])
    expect(ids('name_asc', 'zzz')).toEqual([])
  })

  it('does not reorder the input array', () => {
    filterAndSortInvoices(items, '', 'name_asc', 'en')
    expect(items.map((i) => i.transactionId)).toEqual(['a', 'b', 'c'])
  })
})
