import { describe, expect, it } from 'vitest'
import type { Document, SessionUser } from '@crm/shared'
import { getDocumentRowActions } from '../row-actions'

const viewer = (role: SessionUser['role']) => ({ id: 'me', role })
const doc = (extra: Partial<Document> = {}) =>
  ({ ownerId: 'me', category: 'RESUME', deletedAt: null, ...extra }) as Document

const NONE = { download: false, remove: false, restore: false, hardDelete: false }

describe('getDocumentRowActions', () => {
  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const)(
    '%s downloads and deletes an own document',
    (role) => {
      expect(getDocumentRowActions(doc(), viewer(role))).toEqual({
        ...NONE,
        download: true,
        remove: true,
      })
    },
  )
  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'] as const)(
    '%s only downloads a document of another person',
    (role) => {
      expect(getDocumentRowActions(doc({ ownerId: 'x' }), viewer(role))).toEqual({
        ...NONE,
        download: true,
      })
    },
  )
  it('lets an ADMIN delete a document of anyone', () => {
    expect(getDocumentRowActions(doc({ ownerId: 'x' }), viewer('ADMIN')).remove).toBe(true)
  })
  it.each(['RECEIPT', 'INVOICE'] as const)('never deletes a %s from here', (category) => {
    expect(getDocumentRowActions(doc({ category }), viewer('ADMIN')).remove).toBe(false)
  })
  it('never deletes a contract made by the system', () => {
    const contract = doc({ category: 'CONTRACT', source: 'employee_contract' })
    expect(getDocumentRowActions(contract, viewer('ADMIN'))).toEqual({ ...NONE, download: true })
    const deleted = { ...contract, deletedAt: '2026-11-18T00:00:00.000Z' }
    expect(getDocumentRowActions(deleted, viewer('ADMIN'))).toEqual(NONE)
  })
  it('gives an ADMIN restore and permanent delete in the archive', () => {
    const deleted = doc({ deletedAt: '2026-11-18T00:00:00.000Z' })
    expect(getDocumentRowActions(deleted, viewer('ADMIN'))).toEqual({
      ...NONE,
      restore: true,
      hardDelete: true,
    })
    expect(getDocumentRowActions(deleted, viewer('SENIOR'))).toEqual(NONE)
    for (const category of ['RECEIPT', 'INVOICE'] as const)
      expect(getDocumentRowActions({ ...deleted, category }, viewer('ADMIN'))).toEqual({
        ...NONE,
        restore: true,
        hardDelete: true,
      })
  })
  it('offers only the restore of a document a transaction holds', () => {
    const held = doc({ deletedAt: '2026-11-18T00:00:00.000Z', heldByTransaction: true })
    expect(getDocumentRowActions(held, viewer('ADMIN'))).toEqual({ ...NONE, restore: true })
  })
})
