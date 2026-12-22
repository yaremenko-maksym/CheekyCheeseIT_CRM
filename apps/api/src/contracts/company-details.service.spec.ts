import { describe, expect, it, vi } from 'vitest'
import type { CompanyDetails, JwtPayload } from '@crm/shared'
import { captureRejection } from '../common/testing/capture-rejection'
import type { DatabaseService } from '../database/database.service'
import type { AuditLogService } from '../users/audit-log.service'
import { companyDetails } from '../database/schema'
import { changedCompanyDetailKeys, CompanyDetailsService } from './company-details.service'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'

const ADMIN_ID = 'c0de0000-0000-4000-8000-000000000001'
const OPERATOR_ID = 'c0de0000-0000-4000-8000-000000000002'
const ADMIN: JwtPayload = { id: ADMIN_ID, email: 'admin@example.com', role: 'ADMIN' }
const SAVED_AT = new Date('2026-01-02T03:04:05.000Z')
const REDACTED = { before: '[redacted]', after: '[redacted]' }

const STORED: CompanyDetails = {
  companyName: 'Test Company',
  companyLegalName: 'Test Company Legal',
  companyAddress: 'Test Street 1',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Test Bank',
  companyAuthorityBasis: 'Test basis',
}

/** `written: false` is a write that matched no row: another save committed first. */
function setup(version: number | null, { written = true }: { written?: boolean } = {}) {
  const rows =
    version === null
      ? []
      : [{ id: 1, ...STORED, version, updatedAt: SAVED_AT, updatedBy: ADMIN_ID }]
  const lock = vi.fn(async () => rows)
  const select = vi.fn((_columns: unknown) => ({
    from: () => ({ where: () => ({ for: lock, limit: async () => rows }) }),
  }))
  const returning = vi.fn(async (_columns: unknown) => (written ? [{ id: 1 }] : []))
  const values = vi.fn((_row: Record<string, unknown>) => ({
    onConflictDoNothing: () => ({ returning }),
  }))
  const set = vi.fn((_row: Record<string, unknown>) => ({ where: () => ({ returning }) }))
  const tx = { select, insert: () => ({ values }), update: () => ({ set }) }
  const transaction = vi.fn(async (run: (t: typeof tx) => unknown) => run(tx))
  const record = vi.fn(async () => undefined)
  const service = new CompanyDetailsService(
    { db: { select, transaction } } as unknown as DatabaseService,
    { record } as unknown as AuditLogService,
  )
  return { service, tx, select, lock, returning, values, set, record }
}

async function expectStale(run: () => Promise<unknown>): Promise<void> {
  const err = await captureRejection(run)
  expect(err).toMatchObject({ status: 409, response: { code: 'COMPANY_DETAILS_STALE' } })
}

describe('changedCompanyDetailKeys', () => {
  it('names exactly the keys whose value differs', () => {
    expect(
      changedCompanyDetailKeys(STORED, { ...STORED, companyVat: '', companyName: 'Other' }),
    ).toEqual(['companyName', 'companyVat'])
  })

  it('is empty for equal values', () => {
    expect(changedCompanyDetailKeys(STORED, { ...STORED })).toEqual([])
  })
})

describe('CompanyDetailsService.get', () => {
  it('returns the nine values with version and updatedAt, and no storage columns', async () => {
    expect(await setup(4).service.get()).toEqual({ ...STORED, version: 4, updatedAt: SAVED_AT })
  })

  it('returns the default values with version 0 when the row is missing', async () => {
    expect(await setup(null).service.get()).toEqual({
      ...LEGACY_COMPANY_DETAILS,
      companyContactEmail: '',
      version: 0,
      updatedAt: null,
    })
  })
})

describe('CompanyDetailsService.update', () => {
  it('locks the row, bumps the version and audits the changed keys in the same transaction', async () => {
    const { service, tx, lock, set, record } = setup(4)
    const next = { ...STORED, companyBank: 'Other Test Bank', companyVat: '' }

    const saved = await service.update({ ...next, expectedVersion: 4 }, ADMIN)

    expect(lock).toHaveBeenCalledWith('update')
    expect(set).toHaveBeenCalledExactlyOnceWith({
      ...next,
      version: 5,
      updatedAt: expect.any(Date),
      updatedBy: ADMIN_ID,
    })
    expect(record).toHaveBeenCalledExactlyOnceWith(
      {
        actorId: ADMIN_ID,
        targetId: ADMIN_ID,
        action: 'company_details_update',
        changes: { companyVat: REDACTED, companyBank: REDACTED },
      },
      tx,
    )
    expect(saved).toEqual({ ...next, version: 5, updatedAt: set.mock.calls[0]![0]['updatedAt'] })
  })

  it('attributes the save to the real operator under impersonation', async () => {
    const { service, set, record } = setup(4)
    await service.update(
      { ...STORED, companyVat: '', expectedVersion: 4 },
      { ...ADMIN, impersonatorId: OPERATOR_ID },
    )
    expect(set.mock.calls[0]![0]['updatedBy']).toBe(OPERATOR_ID)
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: OPERATOR_ID, targetId: OPERATOR_ID }),
      expect.anything(),
    )
  })

  it.each([
    { name: 'the update', stored: 4 },
    { name: 'the insert', stored: null },
  ])('locks and returns the row id for $name', async ({ stored }) => {
    const { service, select, returning } = setup(stored)
    await service.update({ ...STORED, companyVat: '', expectedVersion: stored ?? 0 }, ADMIN)
    expect(select.mock.calls[0]).toEqual([{ id: companyDetails.id }])
    expect(returning).toHaveBeenCalledExactlyOnceWith({ id: companyDetails.id })
  })

  it('writes nothing when no value changed', async () => {
    const { service, set, values, record } = setup(4)
    expect(await service.update({ ...STORED, expectedVersion: 4 }, ADMIN)).toEqual({
      ...STORED,
      version: 4,
      updatedAt: SAVED_AT,
    })
    expect(set).not.toHaveBeenCalled()
    expect(values).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })

  it('writes nothing when the row is missing and the values equal the defaults', async () => {
    const { service, values, record } = setup(null)
    const defaults = { ...LEGACY_COMPANY_DETAILS, companyContactEmail: '' }
    expect(await service.update({ ...defaults, expectedVersion: 0 }, ADMIN)).toEqual({
      ...defaults,
      version: 0,
      updatedAt: null,
    })
    expect(values).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })

  it('inserts version 1 when the row is missing, and audits it', async () => {
    const { service, values, set, record } = setup(null)
    const next = {
      ...LEGACY_COMPANY_DETAILS,
      companyContactEmail: '',
      companyRegNumber: 'TEST-REG-000',
    }
    expect(await service.update({ ...next, expectedVersion: 0 }, ADMIN)).toMatchObject({
      companyRegNumber: 'TEST-REG-000',
      version: 1,
    })
    expect(values).toHaveBeenCalledExactlyOnceWith({
      ...next,
      id: 1,
      version: 1,
      updatedAt: expect.any(Date),
      updatedBy: ADMIN_ID,
    })
    expect(set).not.toHaveBeenCalled()
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { companyRegNumber: REDACTED } }),
      expect.anything(),
    )
  })

  it.each([
    { name: 'an older version', stored: 4, expectedVersion: 3 },
    { name: 'a newer version', stored: 4, expectedVersion: 5 },
    { name: 'a version other than 0 for a missing row', stored: null, expectedVersion: 1 },
  ])('refuses $name with 409, even when no value changed', async ({ stored, expectedVersion }) => {
    const { service, set, values, record } = setup(stored)
    const same = stored === null ? { ...LEGACY_COMPANY_DETAILS, companyContactEmail: '' } : STORED
    await expectStale(() => service.update({ ...same, expectedVersion }, ADMIN))
    expect(set).not.toHaveBeenCalled()
    expect(values).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'the insert', stored: null, expectedVersion: 0 },
    { name: 'the update', stored: 4, expectedVersion: 4 },
  ])('answers 409 without an audit row when $name matches no row', async (c) => {
    const { service, record } = setup(c.stored, { written: false })
    await expectStale(() =>
      service.update({ ...STORED, companyVat: '', expectedVersion: c.expectedVersion }, ADMIN),
    )
    expect(record).not.toHaveBeenCalled()
  })
})
