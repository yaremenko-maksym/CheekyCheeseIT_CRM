import { describe, expect, it } from 'vitest'
import type { Document, DocumentCategory } from '@crm/shared'
import {
  PAGE_SIZE,
  groupByCategory,
  listDate,
  narrowDocuments,
  ownerNames,
  pageSlots,
  sliceSections,
} from '../documents-list'

function doc(id: string, category: DocumentCategory, extra: Partial<Document> = {}): Document {
  return {
    id,
    ownerId: 'o1',
    projectId: null,
    category,
    name: `${id}.pdf`,
    originalName: null,
    thumbnailS3Key: null,
    sizeBytes: 1,
    mimeType: 'application/pdf',
    uploadedBy: 'admin',
    uploadedByDisplayName: 'Адмін Тест',
    deletedAt: null,
    deletedBy: null,
    createdAt: '2026-11-17T10:00:00.000Z',
    invoiceTransactionId: null,
    ...extra,
  }
}

const ids = (docs: Document[]) => docs.map((d) => d.id)

describe('narrowDocuments', () => {
  const docs = [
    doc('a', 'RESUME'),
    doc('b', 'SCAN', { ownerId: 'o2' }),
    doc('c', 'SCAN', { deletedAt: '2026-11-18T10:00:00.000Z' }),
  ]
  const all = { archive: false, category: 'ALL', ownerId: 'ALL' } as const

  it('keeps every active row without a filter', () => {
    expect(ids(narrowDocuments(docs, all))).toEqual(['a', 'b'])
  })
  it('shows only deleted rows in the archive', () => {
    expect(ids(narrowDocuments(docs, { ...all, archive: true }))).toEqual(['c'])
  })
  it('narrows by category', () => {
    expect(ids(narrowDocuments(docs, { ...all, category: 'SCAN' }))).toEqual(['b'])
  })
  it('narrows by owner', () => {
    expect(ids(narrowDocuments(docs, { ...all, ownerId: 'o1' }))).toEqual(['a'])
  })
})

describe('groupByCategory', () => {
  it('makes no section for a category without documents', () => {
    expect(groupByCategory([doc('cv', 'RESUME')]).map((s) => s.category)).toEqual(['RESUME'])
    expect(groupByCategory([])).toEqual([])
  })

  it('orders the sections and keeps the row order inside each', () => {
    const sections = groupByCategory([
      doc('logo', 'LOGO'),
      doc('avatar', 'AVATAR'),
      doc('inv', 'INVOICE'),
      doc('rec', 'RECEIPT'),
      doc('scan2', 'SCAN'),
      doc('cv', 'RESUME'),
      doc('scan1', 'SCAN'),
      doc('con', 'CONTRACT'),
    ])
    expect(sections.map((s) => [s.category, s.total, ids(s.docs)])).toEqual([
      ['CONTRACT', 1, ['con']],
      ['RESUME', 1, ['cv']],
      ['SCAN', 2, ['scan2', 'scan1']],
      ['RECEIPT', 1, ['rec']],
      ['INVOICE', 1, ['inv']],
      ['AVATAR', 1, ['avatar']],
      ['LOGO', 1, ['logo']],
    ])
  })
})

describe('sliceSections', () => {
  const sections = groupByCategory([
    doc('c1', 'CONTRACT'),
    doc('c2', 'CONTRACT'),
    doc('r1', 'RESUME'),
    doc('r2', 'RESUME'),
    doc('s1', 'SCAN'),
  ])

  it('cuts across sections, keeps the full totals and drops sections outside the window', () => {
    expect(sliceSections(sections, 1, 3).map((s) => [s.category, s.total, ids(s.docs)])).toEqual([
      ['CONTRACT', 2, ['c2']],
      ['RESUME', 2, ['r1']],
    ])
    expect(sliceSections(sections, 3, 5).map((s) => [s.category, ids(s.docs)])).toEqual([
      ['RESUME', ['r2']],
      ['SCAN', ['s1']],
    ])
  })
})

describe('pageSlots', () => {
  it('lists every page up to seven', () => {
    expect(pageSlots(1, 7)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })
  it.each([
    [1, [1, 2, 3, 4, 5, 'gap-end', 13]],
    [4, [1, 2, 3, 4, 5, 'gap-end', 13]],
    [5, [1, 'gap-start', 4, 5, 6, 'gap-end', 13]],
    [9, [1, 'gap-start', 8, 9, 10, 'gap-end', 13]],
    [10, [1, 'gap-start', 9, 10, 11, 12, 13]],
    [13, [1, 'gap-start', 9, 10, 11, 12, 13]],
  ])('page %i of 13 keeps seven slots', (page, slots) => {
    expect(pageSlots(page, 13)).toEqual(slots)
  })
  it('uses the page size of the spec', () => {
    expect(PAGE_SIZE).toBe(50)
  })
})

describe('ownerNames', () => {
  it('reads the viewer, the users list and rows the owner uploaded, and guesses nothing', () => {
    const names = ownerNames(
      [
        doc('a', 'SCAN', {
          ownerId: 'self',
          uploadedBy: 'self',
          uploadedByDisplayName: 'Марта Демо',
        }),
        doc('b', 'SCAN', { ownerId: 'unknown' }),
        doc('c', 'SCAN', { ownerId: 'gone', uploadedBy: 'gone', uploadedByDisplayName: null }),
      ],
      [{ id: 'u1', displayName: 'Ірина Тест' }],
      { id: 'me', displayName: 'Олег Демо' },
    )
    expect(Object.fromEntries(names)).toEqual({
      self: 'Марта Демо',
      u1: 'Ірина Тест',
      me: 'Олег Демо',
    })
  })
  it('works before the users list has arrived', () => {
    expect(ownerNames([], undefined, { id: 'me', displayName: 'Я' }).get('me')).toBe('Я')
  })
})

describe('listDate', () => {
  const now = new Date('2026-12-01T12:00:00Z')
  it('is day and month in the current year', () => {
    expect(listDate('2026-11-17T10:00:00.000Z', 'uk', now)).toBe('17.11')
    expect(listDate('2026-11-17T10:00:00.000Z', 'en', now)).toBe('17/11')
  })
  it('adds the year to an older date', () => {
    expect(listDate('2025-11-17T10:00:00.000Z', 'uk', now)).toBe('17.11.25')
  })
})
