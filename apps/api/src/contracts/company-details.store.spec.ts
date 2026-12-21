import { describe, expect, it, vi } from 'vitest'
import type { CompanyDetails } from '@crm/shared'
import type { EmployeeContract } from '../database/schema'
import {
  companyDetailsForContract,
  LEGACY_COMPANY_DETAILS,
  signedContractCompany,
  withoutCompanySnapshot,
} from './company-details.store'

const STORED: CompanyDetails = {
  companyName: 'Stored Company',
  companyLegalName: 'Stored Company B.V.',
  companyAddress: 'Stored Street 1',
  companyCountry: 'Storedland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Test Bank',
  companyAuthorityBasis: 'test statute',
}
const FROZEN: CompanyDetails = { ...STORED, companyLegalName: 'Frozen Company B.V.' }

function makeDb() {
  const limit = vi.fn(async () => [
    { id: 1, version: 3, updatedAt: new Date(), updatedBy: null, ...STORED },
  ])
  const select = vi.fn(() => ({ from: () => ({ where: () => ({ limit }) }) }))
  return { select, db: { select } as unknown as Parameters<typeof companyDetailsForContract>[0] }
}

describe('companyDetailsForContract', () => {
  it.each([
    ['no contract yet', null],
    ['a DRAFT', { status: 'DRAFT' as const, companyDetailsSnapshot: null }],
    // A draft never keeps a snapshot; if one is there anyway, the stored details still win.
    [
      'a DRAFT with a leftover snapshot',
      { status: 'DRAFT' as const, companyDetailsSnapshot: FROZEN },
    ],
  ])('%s reads the stored details', async (_name, contract) => {
    await expect(companyDetailsForContract(makeDb().db, contract)).resolves.toEqual(STORED)
  })

  it.each(['READY_TO_SIGN', 'SIGNED'] as const)(
    '%s uses its snapshot and never reads the stored details',
    async (status) => {
      const { db, select } = makeDb()
      await expect(
        companyDetailsForContract(db, { status, companyDetailsSnapshot: FROZEN }),
      ).resolves.toEqual(FROZEN)
      expect(select).not.toHaveBeenCalled()
    },
  )

  it.each(['READY_TO_SIGN', 'SIGNED'] as const)(
    '%s without a snapshot (marked ready earlier) uses the old values, with no email key',
    async (status) => {
      const { db, select } = makeDb()
      const details = await companyDetailsForContract(db, { status, companyDetailsSnapshot: null })
      expect(details).toEqual(LEGACY_COMPANY_DETAILS)
      expect(details).not.toHaveProperty('companyContactEmail')
      expect(select).not.toHaveBeenCalled()
    },
  )
})

describe('signedContractCompany', () => {
  const LEGACY_HEADER = {
    companyLegalName: LEGACY_COMPANY_DETAILS.companyLegalName,
    companyAddress: LEGACY_COMPANY_DETAILS.companyAddress,
    companyCountry: LEGACY_COMPANY_DETAILS.companyCountry,
  }

  it('takes the three header fields from the signed values, and only them', () => {
    expect(signedContractCompany({ ...FROZEN, employeeName: 'Test' })).toEqual({
      companyLegalName: 'Frozen Company B.V.',
      companyAddress: 'Stored Street 1',
      companyCountry: 'Storedland',
    })
  })

  it('falls back field by field when a value is absent or not a string', () => {
    expect(signedContractCompany({ companyLegalName: 'X B.V.', companyAddress: 7 })).toEqual({
      ...LEGACY_HEADER,
      companyLegalName: 'X B.V.',
    })
  })

  it.each([[{}], [null], [undefined], ['text']])('falls back whole for %j', (variablesFilled) => {
    expect(signedContractCompany(variablesFilled)).toEqual(LEGACY_HEADER)
  })
})

describe('withoutCompanySnapshot', () => {
  it('drops the snapshot and keeps the rest of the row', () => {
    const row = { id: 'c-1', status: 'READY_TO_SIGN', companyDetailsSnapshot: FROZEN }
    expect(withoutCompanySnapshot(row as unknown as EmployeeContract)).toEqual({
      id: 'c-1',
      status: 'READY_TO_SIGN',
    })
  })
})
