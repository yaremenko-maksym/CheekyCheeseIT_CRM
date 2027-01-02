import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { COMPANY_DETAIL_KEYS, type CompanyDetails, type SessionUser } from '@crm/shared'
import { companyDetails, contractTemplates, type EmployeeContract } from '../database/schema'
import { LEGACY_COMPANY_DETAILS } from './company-details.store'
import { EmployeeContractsService } from './employee-contracts.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'

// ─── Helpers ──────────────────────────────────────────────────────────────────

const mockViewer: SessionUser = {
  id: 'admin-uuid',
  email: 'admin@test.com',
  role: 'ADMIN',
  displayName: 'Admin User',
  legalFullName: null,
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const makeContract = (overrides: Partial<EmployeeContract> = {}): EmployeeContract => ({
  id: 'contract-uuid',
  userId: 'user-uuid',
  sourceTemplateId: 'template-uuid',
  bodyMarkdown: '# Contract body',
  status: 'DRAFT',
  signedContractId: null,
  createdByUserId: 'admin-uuid',
  customValues: {},
  companyDetailsSnapshot: null,
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-01'),
  ...overrides,
})

/** Stored company details (fake data). */
const storedDetails: CompanyDetails = {
  companyName: 'Test Brand',
  companyLegalName: 'Test Legal Entity LLC',
  companyAddress: 'Test Street 1, Test City',
  companyCountry: 'Testland',
  companyContactEmail: 'contracts@example.com',
  companyRegNumber: 'TEST-REG-000',
  companyVat: 'TEST-VAT-000',
  companyBank: 'Test Bank\nIBAN TEST-000',
  companyAuthorityBasis: 'Test Charter',
}

// ─── Mocks ────────────────────────────────────────────────────────────────────

function makeDb(overrides: Record<string, unknown> = {}) {
  const query = {
    users: { findFirst: vi.fn() },
    employeeContracts: { findFirst: vi.fn() },
    // LOW-1: template lookup for custom-values cross-validation
    contractTemplates: { findFirst: vi.fn() },
  }
  // mark-ready re-reads its row `FOR UPDATE` inside the transaction; by default the locked
  // row is the pre-read one, a test overrides `lockedLimit` to make them differ.
  const lockedLimit = vi.fn(async () => [await query.employeeContracts.findFirst()])
  const lockFor = vi.fn(() => ({ limit: lockedLimit }))
  const lockWhere = vi.fn((_cond: SQL) => ({ for: lockFor }))
  // No stored company details by default: `readCompanyDetails` then returns the old values.
  const companyLimit = vi.fn(async (): Promise<unknown[]> => [])
  const selectFrom = (rows: unknown[]) => ({
    from: vi.fn((table: unknown) => ({
      where: vi.fn().mockReturnValue({
        limit: table === companyDetails ? companyLimit : vi.fn().mockResolvedValue(rows),
      }),
    })),
  })
  const dbMethods = {
    // `select()` (no fields) = the locked contract read or the company details; `select({...})` =
    // the label lookup, served by the outer `db.select` mock so `mockTemplateCustomVariables`
    // covers both.
    select: vi.fn((fields?: unknown) =>
      fields === undefined
        ? {
            from: (table: unknown) => ({
              where: table === companyDetails ? () => ({ limit: companyLimit }) : lockWhere,
            }),
          }
        : outer.db.select(fields),
    ),
    update: vi.fn().mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([makeContract()]),
        }),
      }),
    }),
    delete: vi.fn().mockReturnValue({
      where: vi.fn().mockResolvedValue(undefined),
    }),
  }

  const outer = {
    lockFor,
    lockWhere,
    lockedLimit,
    selectFrom,
    /** The stored company details row. */
    storeCompanyDetails: (details: CompanyDetails) =>
      companyLimit.mockResolvedValue([
        { id: 1, version: 3, updatedAt: new Date('2026-01-01'), updatedBy: null, ...details },
      ]),
    db: {
      query,
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([makeContract()]),
        }),
      }),
      ...dbMethods,
      select: vi.fn().mockReturnValue(selectFrom([])),
      // Default transaction: runs the callback with the same db methods (no real rollback in unit tests)
      transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        return cb(dbMethods)
      }),
      ...overrides,
    },
  }
  return outer
}

function makeTemplates(template: unknown = null) {
  return {
    getCurrentForRole: vi.fn().mockResolvedValue(template),
  }
}

function makeService(
  dbOverrides: Record<string, unknown> = {},
  template: unknown = { id: 'template-uuid', bodyMarkdown: '# Template' },
) {
  const db = makeDb(dbOverrides)
  const templates = makeTemplates(template)
  const service = new EmployeeContractsService(
    db as unknown as ConstructorParameters<typeof EmployeeContractsService>[0],
    templates as unknown as ConstructorParameters<typeof EmployeeContractsService>[1],
    makeNotificationsStub(),
  )
  return { service, db, templates }
}

/** The signer row mark-ready renders with (fake data). */
const markReadyUser = {
  id: 'user-uuid',
  role: 'HR',
  displayName: 'Test HR',
  legalFullName: 'Тест Менеджер',
  email: 'hr@example.test',
}

/** The template `customVariables` mark-ready reads labels from. */
function mockTemplateCustomVariables(
  db: ReturnType<typeof makeDb>,
  customVariables: { key: string; label?: string; defaultValue?: string }[] | null,
) {
  db.db.select.mockReturnValue(db.selectFrom(customVariables === null ? [] : [{ customVariables }]))
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('EmployeeContractsService', () => {
  describe('getOrCreateForUser', () => {
    it('returns existing non-CANCELLED contract', async () => {
      const existing = makeContract({ status: 'READY_TO_SIGN' })
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'SENIOR' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(existing)

      const result = await service.getOrCreateForUser('user-uuid', mockViewer)

      expect(result).toBe(existing)
      expect(db.db.insert).not.toHaveBeenCalled()
    })

    it('creates DRAFT contract when no active contract exists', async () => {
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'JUNIOR' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      const created = makeContract()
      db.db.insert.mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([created]),
        }),
      })

      const result = await service.getOrCreateForUser('user-uuid', mockViewer)

      expect(result).toBe(created)
      expect(db.db.insert).toHaveBeenCalled()
    })

    it('throws 400 for ADMIN user', async () => {
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue({ id: 'admin-uuid', role: 'ADMIN' })

      await expect(service.getOrCreateForUser('admin-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_ADMIN_NOT_ALLOWED', statusCode: 400 }),
      })
    })

    it('throws 400 CONTRACT_MANAGER_NOT_ALLOWED when creating for a MANAGER', async () => {
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue({ id: 'mgr-uuid', role: 'MANAGER' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(undefined)

      await expect(service.getOrCreateForUser('mgr-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'CONTRACT_MANAGER_NOT_ALLOWED',
          statusCode: 400,
        }),
      })
      expect(db.db.insert).not.toHaveBeenCalled()
    })

    it('returns an existing MANAGER contract untouched (no create)', async () => {
      const existing = makeContract({ status: 'SIGNED' })
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue({ id: 'mgr-uuid', role: 'MANAGER' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(existing)

      await expect(service.getOrCreateForUser('mgr-uuid', mockViewer)).resolves.toBe(existing)
      expect(db.db.insert).not.toHaveBeenCalled()
    })

    it('throws 404 when user not found', async () => {
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue(null)

      await expect(service.getOrCreateForUser('nonexistent', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_NOT_FOUND', statusCode: 404 }),
      })
    })

    it('throws 404 with the CONTRACT_TEMPLATE_MISSING envelope code when no active template for role (task-i18n-stage2-task5)', async () => {
      const { service, db } = makeService({}, null)
      db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'JUNIOR' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      // COPY-M-6 (PR #694 round 3) removed `role` from this code's params
      // (`API_ERROR_PARAMS.CONTRACT_TEMPLATE_MISSING` is `[]` now) — the
      // envelope no longer carries a `params` field to pin here at all.
      await expect(service.getOrCreateForUser('user-uuid', mockViewer)).rejects.toMatchObject({
        status: 404,
        response: { code: 'CONTRACT_TEMPLATE_MISSING' },
      })
    })
  })

  describe('updateBody', () => {
    it('updates body when contract is DRAFT', async () => {
      const contract = makeContract({ status: 'DRAFT' })
      const updated = makeContract({ status: 'DRAFT', bodyMarkdown: '# Updated' })

      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([updated]),
          }),
        }),
      })

      const result = await service.updateBody('user-uuid', '# Updated', mockViewer)

      expect(result.bodyMarkdown).toBe('# Updated')
    })

    it('throws 409 CONTRACT_NOT_EDITABLE when contract is READY_TO_SIGN (MED#2)', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      const err = await service.updateBody('user-uuid', '# New', mockViewer).catch((e) => e)
      expect(err).toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE', statusCode: 409 }),
      })
    })

    it('throws 409 CONTRACT_NOT_EDITABLE when contract is SIGNED (MED#2)', async () => {
      const contract = makeContract({ status: 'SIGNED' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      const err = await service.updateBody('user-uuid', '# New', mockViewer).catch((e) => e)
      expect(err).toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE', statusCode: 409 }),
      })
    })

    it('throws 404 when no active contract', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      await expect(service.updateBody('user-uuid', '# New', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'EMPLOYEE_CONTRACT_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('markReady', () => {
    it('transitions DRAFT → READY_TO_SIGN', async () => {
      const contract = makeContract({ status: 'DRAFT' })
      const ready = makeContract({ status: 'READY_TO_SIGN' })

      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([ready]),
          }),
        }),
      })

      const result = await service.markReady('user-uuid', mockViewer)
      expect(result.status).toBe('READY_TO_SIGN')
      // The snapshot is rendered for THIS signer: the user lookup filters by the contract's user id.
      const { where } = db.db.query.users.findFirst.mock.calls[0]![0] as {
        where: (tbl: { id: string }, ops: { eq: (a: unknown, b: unknown) => unknown }) => unknown
      }
      expect(where({ id: 'users.id' }, { eq: (a, b) => [a, b] })).toEqual(['users.id', 'user-uuid'])
    })

    it('throws 404 USER_NOT_FOUND before any write when the signer row is gone', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract())
      db.db.query.users.findFirst.mockResolvedValue(undefined)

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(404)
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'USER_NOT_FOUND' })
      expect(db.db.transaction).not.toHaveBeenCalled()
    })

    it('throws 409 when already READY_TO_SIGN', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(service.markReady('user-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_DRAFT', statusCode: 409 }),
      })
    })

    it('throws 409 when SIGNED', async () => {
      const contract = makeContract({ status: 'SIGNED' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(service.markReady('user-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_DRAFT', statusCode: 409 }),
      })
    })

    // CR-M-1 / SO2-M-1 / QA-HIGH-1: a contract never reaches READY_TO_SIGN while its snapshot
    // would hold an unfilled custom variable, a leftover `{{key}}` or a `[ВПИШИ` stub.
    it('refuses 400 CONTRACT_UNFILLED_PLACEHOLDER naming, by label, the stub / blank / unsaved fields', async () => {
      const contract = makeContract({
        bodyMarkdown:
          'Share {{managerSharePercent}} %, ref {{privacyNoticeRef}}, mail {{companyEmail}}, ' +
          'law {{governingLaw}}, note {{note}}, raw {{undeclaredKey}}, name {{employeeName}}.',
        customValues: {
          managerSharePercent: '[ВПИШИ: число]',
          privacyNoticeRef: '[ВПИШИ: посилання]',
          companyEmail: 'ops@example.test',
          note: '  ',
          // governingLaw / undeclaredKey: never saved — the toolbar path (QA-HIGH-1)
        },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [
        { key: 'managerSharePercent', label: 'Частка менеджера, %' },
        { key: 'privacyNoticeRef', label: 'Посилання (п. 9.8)' },
        { key: 'companyEmail', label: 'Email' },
        { key: 'governingLaw', label: 'Право' },
        { key: 'note', label: '   ' },
        // A stored definition without a label (legacy JSON) falls back to its key.
        { key: 'undeclaredKey' },
      ])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(400)
      // Sorted by key; a blank label or an undeclared key falls back to the key; never a value.
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_UNFILLED_PLACEHOLDER',
        // CR-L-1: labels hold `,` / `;`, so each is quoted; 5 fit, none left over.
        params: {
          fields: '«Право», «Частка менеджера, %», «note», «Посилання (п. 9.8)», «undeclaredKey»',
          more: 0,
          unsaved: 'no',
        },
      })
      expect(db.db.select).toHaveBeenCalledWith({
        customVariables: contractTemplates.customVariables,
      })
      expect(db.db.update).not.toHaveBeenCalled()
    })

    it('names the fields by key when the source template row is gone', async () => {
      const contract = makeContract({
        bodyMarkdown: 'Ref {{privacyNoticeRef}}, law {{governingLaw}}.',
        customValues: {},
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, null)

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(400)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_UNFILLED_PLACEHOLDER',
        // QA-LOW-1: nothing saved at all — the fix is "save the fill form first".
        params: { fields: '«governingLaw», «privacyNoticeRef»', more: 0, unsaved: 'yes' },
      })
    })

    it('lists 5 labels and counts the rest when more fields are unfilled', async () => {
      const keys = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
      const contract = makeContract({
        bodyMarkdown: keys.map((k) => `{{${k}}}`).join(' '),
        customValues: { a1: '' },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_UNFILLED_PLACEHOLDER',
        params: { fields: '«a1», «a2», «a3», «a4», «a5»', more: 2, unsaved: 'no' },
      })
    })

    it('says "save the form first" when a refused field shows a default in the form', async () => {
      const contract = makeContract({
        bodyMarkdown: 'Days {{noticeDays}}, ref {{ref}}.',
        customValues: { ref: 'R-1' },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [{ key: 'noticeDays', label: 'Days', defaultValue: '30' }])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        params: { fields: '«Days»', more: 0, unsaved: 'yes' },
      })
    })

    it('a stub default is not a usable default: saving the form would not help', async () => {
      const contract = makeContract({
        bodyMarkdown: 'Days {{noticeDays}}, ref {{ref}}.',
        customValues: { ref: 'R-1' },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [
        { key: 'noticeDays', label: 'Days', defaultValue: '[ВПИШИ: дні]' },
      ])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        params: { fields: '«Days»', more: 0, unsaved: 'no' },
      })
    })

    it('one refused field with a usable default is enough to say "save the form first"', async () => {
      const contract = makeContract({
        bodyMarkdown: 'Days {{noticeDays}}, ref {{ref}}.',
        customValues: { other: 'x' },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [
        { key: 'noticeDays', label: 'Days', defaultValue: '30' },
        { key: 'ref', label: 'Ref', defaultValue: '[ВПИШИ: ref]' },
      ])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        params: { fields: '«Days», «Ref»', more: 0, unsaved: 'yes' },
      })
    })

    it('SO4-L-1: a field saved blank is not "unsaved", even with a default in the form', async () => {
      const contract = makeContract({
        bodyMarkdown: 'Days {{noticeDays}}.',
        customValues: { noticeDays: '' },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [{ key: 'noticeDays', label: 'Days', defaultValue: '30' }])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        params: { fields: '«Days»', more: 0, unsaved: 'no' },
      })
    })

    // Security r3 LOW: the check reads the row locked `FOR UPDATE` in the transition's
    // transaction, not the unlocked pre-read.
    it('checks the locked row: a value cleared after the pre-read is refused, nothing written', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({ bodyMarkdown: 'Ref {{ref}}.', customValues: { ref: 'R-1' } }),
      )
      db.lockedLimit.mockResolvedValue([
        makeContract({ bodyMarkdown: 'Ref {{ref}}.', customValues: { ref: ' ' } }),
      ])
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      mockTemplateCustomVariables(db, [{ key: 'ref', label: 'Ref' }])

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_UNFILLED_PLACEHOLDER',
        params: { fields: '«Ref»' },
      })
      expect(db.lockFor).toHaveBeenCalledWith('update')
      expect(db.lockedLimit).toHaveBeenCalledWith(1)
      // the lock re-checks DRAFT: a row another request already moved is not re-locked
      const lockedOn = new PgDialect().sqlToQuery(db.lockWhere.mock.calls[0]![0])
      expect(lockedOn.params).toEqual(['contract-uuid', 'DRAFT'])
      expect(db.db.update).not.toHaveBeenCalled()
    })

    it('409 CONTRACT_NOT_DRAFT when the row left DRAFT before the lock, nothing written', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract())
      db.lockedLimit.mockResolvedValue([])
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'CONTRACT_NOT_DRAFT' })
      expect(db.db.update).not.toHaveBeenCalled()
    })

    it('refuses 400 CONTRACT_BODY_UNFILLED_PLACEHOLDER when the stub is in the body text', async () => {
      const contract = makeContract({ bodyMarkdown: 'Notice [ВПИШИ: link].' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(400)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_BODY_UNFILLED_PLACEHOLDER',
        params: { source: 'body' },
      })
      expect(db.db.update).not.toHaveBeenCalled()
    })

    // SO2-L / CR-L-2: a stub that only `sign` used to see (a profile field) is refused at
    // mark-ready, before the contract reaches the signer.
    it('refuses 400 CONTRACT_BODY_UNFILLED_PLACEHOLDER for a stub in a profile field', async () => {
      const contract = makeContract({ bodyMarkdown: 'Address {{registrationAddress}}.' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue({
        ...markReadyUser,
        registrationAddress: '[ВПИШИ: адреса]',
      })

      const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_BODY_UNFILLED_PLACEHOLDER',
        params: { source: 'profile' },
      })
      expect(db.db.update).not.toHaveBeenCalled()
    })

    it('marks ready once every stub is filled', async () => {
      const contract = makeContract({
        bodyMarkdown: 'Share {{managerSharePercent}} %.',
        customValues: { managerSharePercent: '40' },
      })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      // OD-7: no company requisites at all — the mock has no `companyAccount` query, so a read
      // would throw; mark-ready still passes.
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([makeContract({ status: 'READY_TO_SIGN' })]),
          }),
        }),
      })

      const result = await service.markReady('user-uuid', mockViewer)
      expect(result.status).toBe('READY_TO_SIGN')
    })

    describe('company details', () => {
      function setup(contract: Partial<EmployeeContract>, details: CompanyDetails) {
        const { service, db } = makeService()
        db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract(contract))
        db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
        db.storeCompanyDetails(details)
        const set = vi.fn().mockReturnValue({
          where: vi
            .fn()
            .mockReturnValue({ returning: vi.fn().mockResolvedValue([makeContract()]) }),
        })
        db.db.update.mockReturnValue({ set })
        return { service, db, set }
      }
      const BLANK_BANK_VAT = { ...storedDetails, companyBank: '', companyVat: '  ' }

      it('freezes the stored details in the UPDATE that sets the status', async () => {
        const { service, set } = setup({ bodyMarkdown: 'Bank {{companyBank}}.' }, storedDetails)

        await service.markReady('user-uuid', mockViewer)

        expect(set).toHaveBeenCalledTimes(1)
        expect(set).toHaveBeenCalledWith({
          status: 'READY_TO_SIGN',
          companyDetailsSnapshot: storedDetails,
          updatedAt: expect.any(Date),
        })
      })

      it.each([
        ['uk', '«Банківські реквізити», «VAT-номер»'],
        ['en', '«Bank details», «VAT number»'],
      ] as const)(
        'refuses 400 CONTRACT_COMPANY_DETAILS_MISSING with %s labels of the blank details the body uses',
        async (locale, fields) => {
          const { service, db } = setup(
            { bodyMarkdown: 'Bank {{companyBank}}, VAT {{companyVat}}, {{companyName}}.' },
            BLANK_BANK_VAT,
          )

          const err = await service.markReady('user-uuid', mockViewer, locale).catch((e) => e)

          expect((err as HttpException).getStatus()).toBe(400)
          const response = (err as HttpException).getResponse() as {
            code: string
            params: { fields: string }
          }
          expect(response.code).toBe('CONTRACT_COMPANY_DETAILS_MISSING')
          expect(response.params.fields.split(', ').sort()).toEqual(fields.split(', ').sort())
          expect(db.db.update).not.toHaveBeenCalled()
        },
      )

      it('a blank detail the body does not use never blocks', async () => {
        const { service, set } = setup({ bodyMarkdown: '{{companyName}}' }, BLANK_BANK_VAT)

        await service.markReady('user-uuid', mockViewer)

        expect(set).toHaveBeenCalledTimes(1)
      })

      it('reports unfilled fields first, then a stub in the text, then the company details', async () => {
        const codeFor = async (bodyMarkdown: string) => {
          const { service } = setup({ bodyMarkdown }, BLANK_BANK_VAT)
          const err = await service.markReady('user-uuid', mockViewer).catch((e) => e)
          return ((err as HttpException).getResponse() as { code: string }).code
        }

        expect(await codeFor('{{ref}} [ВПИШИ: x] {{companyBank}}')).toBe(
          'CONTRACT_UNFILLED_PLACEHOLDER',
        )
        expect(await codeFor('[ВПИШИ: x] {{companyBank}}')).toBe(
          'CONTRACT_BODY_UNFILLED_PLACEHOLDER',
        )
        expect(await codeFor('{{companyBank}}')).toBe('CONTRACT_COMPANY_DETAILS_MISSING')
      })
    })
  })

  describe('revert', () => {
    it.each(['READY_TO_SIGN', 'SIGNED'] as const)(
      'from %s: drops the frozen company details in the UPDATE that sets DRAFT',
      async (status) => {
        const { service, db } = makeService()
        db.db.query.employeeContracts.findFirst.mockResolvedValue(
          makeContract({ status, companyDetailsSnapshot: storedDetails }),
        )
        const set = vi.fn().mockReturnValue({
          where: vi
            .fn()
            .mockReturnValue({ returning: vi.fn().mockResolvedValue([makeContract()]) }),
        })
        db.db.update.mockReturnValue({ set })

        await service.revert('user-uuid', status, mockViewer)

        expect(set).toHaveBeenCalledWith(
          expect.objectContaining({ status: 'DRAFT', companyDetailsSnapshot: null }),
        )
      },
    )

    it('reverts READY_TO_SIGN → DRAFT', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const reverted = makeContract({ status: 'DRAFT' })

      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([reverted]),
          }),
        }),
      })

      const result = await service.revert('user-uuid', 'READY_TO_SIGN', mockViewer)
      expect(result.status).toBe('DRAFT')
      // No ToS deletion for READY_TO_SIGN
      expect(db.db.delete).not.toHaveBeenCalled()
    })

    it('reverts SIGNED → DRAFT and deletes tos_acceptances', async () => {
      const contract = makeContract({ status: 'SIGNED', signedContractId: 'sc-uuid' })
      const reverted = makeContract({ status: 'DRAFT', signedContractId: null })
      const deleteWhere = vi.fn().mockResolvedValue(undefined)

      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([reverted]),
          }),
        }),
      })
      db.db.delete.mockReturnValue({ where: deleteWhere })

      const result = await service.revert('user-uuid', 'SIGNED', mockViewer)

      expect(result.status).toBe('DRAFT')
      expect(db.db.delete).toHaveBeenCalled()
      expect(deleteWhere).toHaveBeenCalled()
    })

    it('runs UPDATE + DELETE in a single db.transaction for SIGNED revert (MED#1)', async () => {
      const contract = makeContract({ status: 'SIGNED', signedContractId: 'sc-uuid' })
      const reverted = makeContract({ status: 'DRAFT', signedContractId: null })

      // Spy on transaction to verify it is called
      const txUpdate = vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([reverted]),
          }),
        }),
      })
      const txDelete = vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      })
      const txFn = vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = { update: txUpdate, delete: txDelete }
        return cb(tx)
      })

      const { service, db } = makeService({ transaction: txFn })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      const result = await service.revert('user-uuid', 'SIGNED', mockViewer)
      expect(result.status).toBe('DRAFT')
      // Both writes must go through the transaction
      expect(txFn).toHaveBeenCalledOnce()
      expect(txUpdate).toHaveBeenCalled()
      expect(txDelete).toHaveBeenCalled()
    })

    it('rolls back if tos_acceptances DELETE throws (MED#1 atomicity)', async () => {
      const contract = makeContract({ status: 'SIGNED', signedContractId: 'sc-uuid' })
      const reverted = makeContract({ status: 'DRAFT', signedContractId: null })

      const txUpdate = vi.fn().mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([reverted]),
          }),
        }),
      })
      // DELETE fails — transaction must propagate the error (rollback simulated by rejection)
      const txDelete = vi.fn().mockReturnValue({
        where: vi.fn().mockRejectedValue(new Error('DB constraint failure')),
      })
      const txFn = vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = { update: txUpdate, delete: txDelete }
        return cb(tx) // real Drizzle would rollback; here we just propagate the throw
      })

      const { service, db } = makeService({ transaction: txFn })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(service.revert('user-uuid', 'SIGNED', mockViewer)).rejects.toThrow(
        'DB constraint failure',
      )
    })

    it('refuses with 409 CONTRACT_STATUS_CHANGED when the shown status differs (QA-M-1: READY shown, SIGNED now)', async () => {
      const contract = makeContract({ status: 'SIGNED', signedContractId: 'sc-uuid' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      const err = await service.revert('user-uuid', 'READY_TO_SIGN', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_STATUS_CHANGED',
      })
      // Nothing written: no UPDATE, no ToS delete — the signature survives.
      expect(db.db.update).not.toHaveBeenCalled()
      expect(db.db.delete).not.toHaveBeenCalled()
    })

    it('refuses with 409 when SIGNED is expected but the contract is READY_TO_SIGN', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({ status: 'READY_TO_SIGN' }),
      )

      const err = await service.revert('user-uuid', 'SIGNED', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_STATUS_CHANGED',
      })
      expect(db.db.update).not.toHaveBeenCalled()
      expect(db.db.delete).not.toHaveBeenCalled()
    })

    it('throws 409 when already DRAFT', async () => {
      const contract = makeContract({ status: 'DRAFT' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(service.revert('user-uuid', 'READY_TO_SIGN', mockViewer)).rejects.toMatchObject({
        response: {
          code: 'CONTRACT_ALREADY_STATUS_CANNOT_REVERT',
          statusCode: 409,
          params: { status: 'DRAFT' },
        },
      })
    })

    it('throws 409 when CANCELLED', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null) // CANCELLED → no active contract

      await expect(service.revert('user-uuid', 'READY_TO_SIGN', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'EMPLOYEE_CONTRACT_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('resetToTemplate — edge cases (GAP 5)', () => {
    it('throws 404 with the CONTRACT_TEMPLATE_MISSING envelope code when no active template exists for the role (task-i18n-stage2-task5)', async () => {
      // makeService with null template = no active template
      const { service, db } = makeService({}, null)
      db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'SENIOR' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract({ status: 'DRAFT' }))

      const err = await service.resetToTemplate('user-uuid', mockViewer).catch((e) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(404)
      // COPY-M-6 (PR #694 round 3) removed `role` from this code's params.
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_TEMPLATE_MISSING',
      })
    })
  })

  describe('getOrCreateForUser — CANCELLED row edge case (GAP 5)', () => {
    it('creates new DRAFT when existing row is CANCELLED (partial-unique allows it)', async () => {
      // The query uses ne(status, 'CANCELLED') so a CANCELLED row is invisible to findFirst.
      // Simulating: findFirst returns null (CANCELLED row filtered out) → creates new DRAFT.
      const { service, db } = makeService()
      db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'JUNIOR' })
      // findFirst returns null → behaves as if no active contract (CANCELLED is skipped by query)
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      const newDraft = makeContract({ status: 'DRAFT' })
      db.db.insert.mockReturnValue({
        values: vi.fn().mockReturnValue({
          returning: vi.fn().mockResolvedValue([newDraft]),
        }),
      })

      const result = await service.getOrCreateForUser('user-uuid', mockViewer)

      // A new DRAFT must be created — not the CANCELLED row
      expect(result.status).toBe('DRAFT')
      expect(db.db.insert).toHaveBeenCalled()
    })
  })

  describe('MANAGER target — prepare paths refused', () => {
    // SO-3: the MANAGER refusal runs before the contract lookup, so a MANAGER target never reads
    // as 404 (no row) or 409 (not DRAFT); every case is the 400.
    const managerCases = [
      ['with a DRAFT row', makeContract({ status: 'DRAFT' })],
      ['with no row', undefined],
      ['with a non-DRAFT row', makeContract({ status: 'SIGNED' })],
    ] as const

    it.each(managerCases)(
      'markReady throws 400 CONTRACT_MANAGER_NOT_ALLOWED %s',
      async (_, row) => {
        const { service, db } = makeService()
        db.db.query.employeeContracts.findFirst.mockResolvedValue(row)
        db.db.query.users.findFirst.mockResolvedValue({ ...markReadyUser, role: 'MANAGER' })

        await expect(service.markReady('user-uuid', mockViewer)).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'CONTRACT_MANAGER_NOT_ALLOWED',
            statusCode: 400,
          }),
        })
        expect(db.db.query.employeeContracts.findFirst).not.toHaveBeenCalled()
        expect(db.db.transaction).not.toHaveBeenCalled()
      },
    )

    it.each(managerCases)(
      'resetToTemplate throws 400 CONTRACT_MANAGER_NOT_ALLOWED %s',
      async (_, row) => {
        const { service, db, templates } = makeService()
        db.db.query.employeeContracts.findFirst.mockResolvedValue(row)
        db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'MANAGER' })

        await expect(service.resetToTemplate('user-uuid', mockViewer)).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'CONTRACT_MANAGER_NOT_ALLOWED',
            statusCode: 400,
          }),
        })
        expect(db.db.query.employeeContracts.findFirst).not.toHaveBeenCalled()
        expect(templates.getCurrentForRole).not.toHaveBeenCalled()
      },
    )
  })

  describe('resetToTemplate', () => {
    it('resets body from active template when DRAFT', async () => {
      const contract = makeContract({ status: 'DRAFT', bodyMarkdown: '# Old' })
      const newBody = '# Fresh template'
      const reset = makeContract({ bodyMarkdown: newBody })

      const { service, db } = makeService({}, { id: 'new-template-uuid', bodyMarkdown: newBody })
      db.db.query.users.findFirst.mockResolvedValue({ id: 'user-uuid', role: 'JUNIOR' })
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([reset]),
          }),
        }),
      })

      const result = await service.resetToTemplate('user-uuid', mockViewer)
      expect(result.bodyMarkdown).toBe(newBody)
      // The role the template is picked by is THIS user's: the lookup filters by the target id.
      const { where } = db.db.query.users.findFirst.mock.calls[0]![0] as {
        where: (tbl: { id: string }, ops: { eq: (a: unknown, b: unknown) => unknown }) => unknown
      }
      expect(where({ id: 'users.id' }, { eq: (a, b) => [a, b] })).toEqual(['users.id', 'user-uuid'])
    })

    it('throws 409 when not DRAFT', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(service.resetToTemplate('user-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_DRAFT', statusCode: 409 }),
      })
    })

    it('throws USER_NOT_FOUND when the user row is missing (DRAFT contract, orphaned user)', async () => {
      const contract = makeContract({ status: 'DRAFT' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(null)

      await expect(service.resetToTemplate('user-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('cancel', () => {
    it('sets status to CANCELLED', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const cancelled = makeContract({ status: 'CANCELLED' })

      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([cancelled]),
          }),
        }),
      })

      const result = await service.cancel('user-uuid', mockViewer)
      expect(result.status).toBe('CANCELLED')
    })

    it('throws 404 if no active contract', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      await expect(service.cancel('user-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'EMPLOYEE_CONTRACT_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('getReadyForSigning', () => {
    it('returns READY_TO_SIGN contract', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      const result = await service.getReadyForSigning('user-uuid')
      expect(result.status).toBe('READY_TO_SIGN')
    })

    it('throws 409 CONTRACT_NOT_READY when no READY_TO_SIGN contract', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      const error = await service.getReadyForSigning('user-uuid').catch((e) => e)
      expect(error).toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_READY', statusCode: 409 }),
      })
    })
  })

  describe('hasSignedContract', () => {
    it('returns true when SIGNED row exists (A3-4)', async () => {
      const { service, db } = makeService()
      db.db.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ exists: true }]),
          }),
        }),
      })

      const result = await service.hasSignedContract('user-uuid')
      expect(result).toBe(true)
    })

    it('returns false when no SIGNED row (DRAFT/READY_TO_SIGN/none) (A3-4)', async () => {
      const { service, db } = makeService()
      db.db.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      })

      const result = await service.hasSignedContract('user-uuid')
      expect(result).toBe(false)
    })
  })

  describe('hasReadyContract', () => {
    it('returns true when READY_TO_SIGN row exists', async () => {
      const { service, db } = makeService()
      db.db.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ exists: true }]),
          }),
        }),
      })

      const result = await service.hasReadyContract('user-uuid')
      expect(result).toBe(true)
    })

    it('returns false when no READY_TO_SIGN row', async () => {
      const { service, db } = makeService()
      db.db.select.mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([]),
          }),
        }),
      })

      const result = await service.hasReadyContract('user-uuid')
      expect(result).toBe(false)
    })
  })

  describe('markSigned', () => {
    it('transitions READY_TO_SIGN → SIGNED with signedContractId', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const signed = makeContract({ status: 'SIGNED', signedContractId: 'sc-uuid' })

      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([signed]),
          }),
        }),
      })

      const result = await service.markSigned('user-uuid', 'sc-uuid')
      expect(result.status).toBe('SIGNED')
      expect(result.signedContractId).toBe('sc-uuid')
    })

    it('throws 409 CONTRACT_NOT_READY if no READY_TO_SIGN contract', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      await expect(service.markSigned('user-uuid', 'sc-uuid')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_READY', statusCode: 409 }),
      })
    })
  })

  // ─── Screen 2: updateCustomValues ─────────────────────────────────────────

  describe('updateCustomValues', () => {
    it('saves custom values when contract is DRAFT', async () => {
      const contract = makeContract({ status: 'DRAFT' })
      const updated = makeContract({ customValues: { projectName: 'ACME' } })
      const { service, db } = makeService()

      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      // LOW-1: template must declare the key used in customValues
      db.db.query.contractTemplates.findFirst.mockResolvedValue({
        id: 'template-uuid',
        customVariables: [{ key: 'projectName', label: 'Project Name', required: false }],
      })
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([updated]),
          }),
        }),
      })

      const result = await service.updateCustomValues(
        'user-uuid',
        { projectName: 'ACME' },
        mockViewer,
      )

      expect(result.customValues).toEqual({ projectName: 'ACME' })
    })

    it('LOW-1: rejects unknown key not declared in template customVariables', async () => {
      const contract = makeContract({ status: 'DRAFT' })
      const { service, db } = makeService()

      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      // Template declares only 'projectName' — 'arbitraryKey' is unknown
      db.db.query.contractTemplates.findFirst.mockResolvedValue({
        id: 'template-uuid',
        customVariables: [{ key: 'projectName', label: 'Project Name', required: false }],
      })

      await expect(
        service.updateCustomValues(
          'user-uuid',
          { arbitraryKey: 'value', anotherBadKey: 'value2' },
          mockViewer,
        ),
      ).rejects.toMatchObject({
        // Two keys, not one — join(', ') vs join('') are only distinguishable
        // with >= 2 elements (a single-element join ignores the separator).
        response: {
          code: 'CONTRACT_UNKNOWN_CUSTOM_VARIABLE_KEYS',
          statusCode: 400,
          params: { keys: 'arbitraryKey, anotherBadKey' },
        },
      })
    })

    it('LOW-1: allows all keys when template has no declared variables (null/empty)', async () => {
      // When template has no customVariables (empty array), no keys are unknown.
      // This handles templates that predate the customVariables feature.
      const contract = makeContract({ status: 'DRAFT' })
      const updated = makeContract({ customValues: {} })
      const { service, db } = makeService()

      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.contractTemplates.findFirst.mockResolvedValue({
        id: 'template-uuid',
        customVariables: [],
      })
      db.db.update.mockReturnValue({
        set: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([updated]),
          }),
        }),
      })

      // Empty customValues passes when template has no declared vars
      await expect(service.updateCustomValues('user-uuid', {}, mockViewer)).resolves.toBeDefined()
    })

    it('throws 409 CONTRACT_NOT_EDITABLE when status is READY_TO_SIGN', async () => {
      const contract = makeContract({ status: 'READY_TO_SIGN' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(
        service.updateCustomValues('user-uuid', { key: 'val' }, mockViewer),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE', statusCode: 409 }),
      })
    })

    it('throws 409 CONTRACT_NOT_EDITABLE when status is SIGNED', async () => {
      const contract = makeContract({ status: 'SIGNED' })
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)

      await expect(
        service.updateCustomValues('user-uuid', { key: 'val' }, mockViewer),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_NOT_EDITABLE', statusCode: 409 }),
      })
    })

    it('throws 404 when no active contract found', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(null)

      await expect(
        service.updateCustomValues('user-uuid', { key: 'val' }, mockViewer),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'EMPLOYEE_CONTRACT_NOT_FOUND', statusCode: 404 }),
      })
    })

    it('LOW-1: throws 404 CONTRACT_TEMPLATE_NOT_FOUND when sourceTemplateId is orphaned', async () => {
      // Simulates the case where the contract's sourceTemplateId points to a
      // deleted template. Before the fix this produced a misleading 400
      // ("unknown keys") because the allowed-key set was empty. After the fix
      // it throws NotFoundException with the correct code so the caller knows
      // the data is inconsistent, not that the submitted keys are wrong.
      const contract = makeContract({ status: 'DRAFT', sourceTemplateId: 'deleted-template-uuid' })
      const { service, db } = makeService()

      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      // Orphaned: contractTemplates.findFirst returns null
      db.db.query.contractTemplates.findFirst.mockResolvedValue(null)

      const err = await service
        .updateCustomValues('user-uuid', { anyKey: 'value' }, mockViewer)
        .catch((e) => e)

      expect(err).toMatchObject({
        response: expect.objectContaining({ code: 'CONTRACT_TEMPLATE_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  describe('getContractVariables — user row missing', () => {
    it('throws USER_NOT_FOUND when the user row is missing', async () => {
      const contract = makeContract()
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(null)

      await expect(service.getContractVariables('user-uuid', mockViewer)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'USER_NOT_FOUND', statusCode: 404 }),
      })
    })
  })

  // ─── fix(bug-4): sharePercent must NOT block gate for non-SENIOR/DROP roles ──

  describe('getContractVariables — sharePercent isEmpty for non-SENIOR/DROP', () => {
    /**
     * Helper: sets up service + mocks so getContractVariables resolves.
     * `role` controls the user row; `body` is the contract markdown (may
     * contain {{sharePercent}} to trigger the classification branch).
     */
    function makeServiceForVariables(role: string, body: string, userOver = {}) {
      const contract = makeContract({ bodyMarkdown: body, customValues: {} })
      const { service, db } = makeService(
        {},
        { id: 'template-uuid', bodyMarkdown: body, customVariables: [] },
      )
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue({
        id: 'user-uuid',
        role,
        seniorSharePercent: 26,
        dropSharePercent: null,
        email: 'test@example.com',
        displayName: 'Test',
        legalFullName: null,
        walletUsdtErc20: null,
        walletUsdtLabel: null,
        bankUahRecipient: null,
        bankUahIban: null,
        bankUahRnokpp: null,
        bankUahBankName: null,
        paymentMethod: null,
        monthlySalary: null,
        salaryCurrency: null,
        phone: null,
        registrationAddress: null,
        ...userOver,
      })
      // select for template customVariables
      mockTemplateCustomVariables(db, [])
      return service
    }

    it('HR: sharePercent isEmpty=false (not applicable — must not block gate)', async () => {
      const service = makeServiceForVariables('HR', '{{sharePercent}}')
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'sharePercent')
      expect(v).toBeDefined()
      expect(v?.isEmpty).toBe(false)
    })

    it('JUNIOR: sharePercent isEmpty=false (not applicable)', async () => {
      const service = makeServiceForVariables('JUNIOR', '{{sharePercent}}')
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'sharePercent')
      expect(v?.isEmpty).toBe(false)
    })

    it('SENIOR: sharePercent isEmpty=false (has seniorSharePercent=26)', async () => {
      const service = makeServiceForVariables('SENIOR', '{{sharePercent}}')
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'sharePercent')
      expect(v?.isEmpty).toBe(false)
    })

    // manager-role plan PR 3b: a MANAGER reading another user's contract never gets the wallet
    it('a MANAGER gets the wallet withheld; the ADMIN reads it from the same row', async () => {
      const manager = { id: 'mgr-uuid', role: 'MANAGER' as const }
      const service = makeServiceForVariables('JUNIOR', '{{walletUsdt}}', {
        walletUsdtErc20: '0xWALLET',
      })
      const asAdmin = await service.getContractVariables('user-uuid', mockViewer)
      expect(asAdmin.variables.find((x) => x.key === 'walletUsdt')?.value).toBe('0xWALLET')
      const asManager = await service.getContractVariables('user-uuid', manager)
      const v = asManager.variables.find((x) => x.key === 'walletUsdt')
      expect(v?.value).not.toContain('0xWALLET')
      expect(v?.isEmpty).toBe(true)
    })

    it('a MANAGER learns only filled or not filled for company fields; the ADMIN gets values', async () => {
      const manager = { id: 'mgr-uuid', role: 'MANAGER' as const }
      const service = makeServiceForVariables('JUNIOR', '{{companyLegalName}} {{companyVat}}')
      const asAdmin = await service.getContractVariables('user-uuid', mockViewer)
      expect(asAdmin.variables[0]).toMatchObject({ key: 'companyLegalName', isEmpty: false })
      expect(asAdmin.variables[0]?.value).not.toBe('')
      const asManager = await service.getContractVariables('user-uuid', manager)
      expect(asManager.variables).toEqual(asAdmin.variables.map((v) => ({ ...v, value: '' })))
    })

    it('DROP with null dropSharePercent: sharePercent isEmpty=true', async () => {
      const contract = makeContract({ bodyMarkdown: '{{sharePercent}}', customValues: {} })
      const { service, db } = makeService(
        {},
        { id: 'template-uuid', bodyMarkdown: '{{sharePercent}}', customVariables: [] },
      )
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue({
        id: 'user-uuid',
        role: 'DROP',
        dropSharePercent: null,
        seniorSharePercent: 26,
        email: 't@t.com',
        displayName: 'D',
        legalFullName: null,
        walletUsdtErc20: null,
        walletUsdtLabel: null,
        bankUahRecipient: null,
        bankUahIban: null,
        bankUahRnokpp: null,
        bankUahBankName: null,
        paymentMethod: null,
        monthlySalary: null,
        salaryCurrency: null,
        phone: null,
        registrationAddress: null,
      })
      mockTemplateCustomVariables(db, [])
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'sharePercent')
      expect(v?.isEmpty).toBe(true)
    })
  })

  // ─── getContractVariables — real resolved values (not key names) ─────────────

  describe('getContractVariables — value field contains real resolved values', () => {
    /** Minimal user fixture for value-resolution tests. */
    const baseUser = {
      id: 'user-uuid',
      role: 'SENIOR' as const,
      seniorSharePercent: 26,
      dropSharePercent: null,
      email: 'test@example.com',
      displayName: 'Test User',
      legalFullName: null,
      walletUsdtErc20: null,
      walletUsdtLabel: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
      bankUahBankName: null,
      paymentMethod: null,
      monthlySalary: null,
      salaryCurrency: null,
      phone: null,
      registrationAddress: null,
    }

    function makeValueService(body: string, userOverrides: Record<string, unknown> = {}) {
      const contract = makeContract({ bodyMarkdown: body, customValues: {} })
      const { service, db } = makeService(
        {},
        { id: 'template-uuid', bodyMarkdown: body, customVariables: [] },
      )
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue({ ...baseUser, ...userOverrides })
      mockTemplateCustomVariables(db, [])
      return service
    }

    it('companyName value is "Cheeky Cheese IT" (not the key string "companyName")', async () => {
      const service = makeValueService('{{companyName}}')
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'companyName')
      expect(v?.source).toBe('company')
      expect(v?.value).toBe('Cheeky Cheese IT')
      expect(v?.isEmpty).toBe(false)
    })

    it('employeeName value is the real display name when legalFullName is null', async () => {
      const service = makeValueService('{{employeeName}}', { displayName: 'Максим Яременко' })
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'employeeName')
      expect(v?.source).toBe('user')
      expect(v?.value).toBe('Максим Яременко')
      expect(v?.isEmpty).toBe(false)
    })

    it('employeeName value is legalFullName when it is set', async () => {
      const service = makeValueService('{{employeeName}}', {
        legalFullName: 'Яременко Максим Олександрович',
        displayName: 'Maksym',
      })
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'employeeName')
      expect(v?.value).toBe('Яременко Максим Олександрович')
    })

    it('employeeName value is "" and isEmpty=true when both name fields are null', async () => {
      const service = makeValueService('{{employeeName}}', {
        legalFullName: null,
        displayName: null,
      })
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'employeeName')
      expect(v?.isEmpty).toBe(true)
      expect(v?.value).toBe('')
    })

    it('salary value is "<amount> <currency>" when filled', async () => {
      const service = makeValueService('{{salary}}', {
        monthlySalary: '800.00',
        salaryCurrency: 'USD',
      })
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'salary')
      expect(v?.source).toBe('user')
      expect(v?.value).toBe('800 USD')
      expect(v?.isEmpty).toBe(false)
    })

    it('salary value is "" and isEmpty=true when monthlySalary is null', async () => {
      const service = makeValueService('{{salary}}', { monthlySalary: null })
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'salary')
      expect(v?.isEmpty).toBe(true)
      expect(v?.value).toBe('')
    })

    it('onboardingDate (auto) value is a YYYY-MM-DD date string', async () => {
      const service = makeValueService('{{onboardingDate}}')
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'onboardingDate')
      expect(v?.source).toBe('auto')
      expect(v?.isEmpty).toBe(false)
      expect(v?.value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it('custom variable value comes from savedCustomValues', async () => {
      const contract = makeContract({
        bodyMarkdown: '{{projectName}}',
        customValues: { projectName: 'ACME Corp' },
      })
      const { service, db } = makeService(
        {},
        {
          id: 'template-uuid',
          bodyMarkdown: '{{projectName}}',
          customVariables: [{ key: 'projectName', label: 'Project Name' }],
        },
      )
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue(baseUser)
      mockTemplateCustomVariables(db, [{ key: 'projectName', label: 'Project Name' }])
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'projectName')
      expect(v?.source).toBe('custom')
      expect(v?.value).toBe('ACME Corp')
      expect(v?.isEmpty).toBe(false)
    })

    it('a custom key the template repeats takes the label of its first definition', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({ bodyMarkdown: '{{projectName}}' }),
      )
      db.db.query.users.findFirst.mockResolvedValue(baseUser)
      const definitions = [
        { key: 'projectName', label: 'First' },
        { key: 'projectName', label: 'Second' },
      ]
      mockTemplateCustomVariables(db, definitions)
      const result = await service.getContractVariables('user-uuid', mockViewer)
      expect(result.variables.map((v) => v.label)).toEqual(['First'])
      expect(result.customVariables).toEqual(definitions)
    })

    const usdt = { paymentMethod: 'USDT_ERC20' }
    const fop = { paymentMethod: 'BANK_UAH_FOP' }
    const blankBank = {
      bankUahRecipient: ' ',
      bankUahIban: ' ',
      bankUahRnokpp: ' ',
      bankUahBankName: ' ',
    }

    it.each<[string, Record<string, unknown>, string]>([
      ['employeeName', { legalFullName: ' Тест Іван ' }, 'Тест Іван'],
      ['employeeName', { legalFullName: ' ' }, 'Test User'],
      ['employeeEmail', {}, 'test@example.com'],
      ['role', {}, 'Senior'],
      ['walletUsdt', { walletUsdtErc20: ' 0xW ' }, '0xW'],
      ['bankUahFop', { ...blankBank, bankUahRecipient: 'R' }, 'R'],
      ['bankUahFop', { ...blankBank, bankUahIban: 'I' }, 'I'],
      ['bankUahFop', { ...blankBank, bankUahRnokpp: 'N' }, 'N'],
      ['bankUahFop', { ...blankBank, bankUahBankName: 'B' }, 'B'],
      ['preferredMethod', usdt, 'USDT (ERC-20)'],
      ['requisites', { ...usdt, walletUsdtErc20: '0xW' }, '0xW'],
      ['requisites', { ...fop, ...blankBank, bankUahRecipient: 'R' }, 'R'],
      ['requisites', { ...fop, ...blankBank, bankUahIban: 'I' }, 'I'],
      ['requisites', { ...fop, ...blankBank, bankUahRnokpp: 'N' }, 'N'],
      ['requisites', { ...fop, ...blankBank, bankUahBankName: 'B' }, 'B'],
      ['salary', { monthlySalary: '800.00', salaryCurrency: 'EUR' }, '800 EUR'],
      ['salaryCurrency', { salaryCurrency: 'EUR' }, 'EUR'],
      ['sharePercent', {}, '26'],
      ['companySharePercent', {}, '74'],
      ['sharePercent', { role: 'DROP', dropSharePercent: 0 }, '0'],
      ['companySharePercent', { role: 'DROP', dropSharePercent: 5 }, '95'],
      ['rnokpp', { bankUahRnokpp: ' 123 ' }, '123'],
      ['phone', { phone: ' +380 ' }, '+380'],
      ['registrationAddress', { registrationAddress: ' Київ ' }, 'Київ'],
    ])('%s from %j is filled with "%s"', async (key, user, value) => {
      const { variables } = await makeValueService(`{{${key}}}`, user).getContractVariables(
        'user-uuid',
        mockViewer,
      )
      expect(variables).toEqual([
        { key, label: expect.any(String), source: 'user', value, isEmpty: false },
      ])
    })

    it.each<[string, Record<string, unknown>]>([
      ['employeeName', { legalFullName: ' ', displayName: '' }],
      ['employeeEmail', { email: null }],
      ['role', { role: '' }],
      ['walletUsdt', {}],
      ['walletUsdt', { walletUsdtErc20: ' ' }],
      ['bankUahFop', {}],
      ['bankUahFop', blankBank],
      ['preferredMethod', {}],
      ['requisites', { walletUsdtErc20: '0xW', bankUahIban: 'I' }],
      ['requisites', { ...usdt, bankUahIban: 'I' }],
      ['requisites', { ...usdt, walletUsdtErc20: ' ' }],
      ['requisites', { ...fop, walletUsdtErc20: '0xW' }],
      ['requisites', { ...fop, ...blankBank }],
      ['salary', { monthlySalary: ' ', salaryCurrency: 'EUR' }],
      ['salaryCurrency', {}],
      ['companySharePercent', { role: 'DROP' }],
      ['rnokpp', {}],
      ['rnokpp', { bankUahRnokpp: ' ' }],
      ['phone', {}],
      ['phone', { phone: ' ' }],
      ['registrationAddress', {}],
      ['registrationAddress', { registrationAddress: ' ' }],
    ])('%s from %j is empty', async (key, user) => {
      const { variables } = await makeValueService(`{{${key}}}`, user).getContractVariables(
        'user-uuid',
        mockViewer,
      )
      expect(variables).toEqual([
        { key, label: expect.any(String), source: 'user', value: '', isEmpty: true },
      ])
    })

    it('a token named like an Object.prototype member is an unknown, empty variable', async () => {
      const keys = ['constructor', 'toString', '__proto__']
      const { variables } = await makeValueService(
        keys.map((key) => `{{${key}}}`).join(' '),
      ).getContractVariables('user-uuid', mockViewer)
      expect(variables).toEqual(
        keys.map((key) => ({ key, label: key, source: 'unknown', value: '', isEmpty: true })),
      )
    })

    it('lists each token once, in the order of the text, with the source and the label of each kind', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({
          bodyMarkdown: '{{ref_1}} {{onboardingDate}} {{ref_1}} {{other}} {{bare}} {{not a token}}',
          customValues: { other: 'saved', bare: ' ' },
        }),
      )
      db.db.query.users.findFirst.mockResolvedValue(baseUser)
      const custom = [{ key: 'bare', label: 'Bare label' }, { key: 'ref_1' }]
      mockTemplateCustomVariables(db, custom)

      const result = await service.getContractVariables('user-uuid', mockViewer)

      expect(result.customVariables).toEqual(custom)
      expect(result.variables).toEqual([
        { key: 'ref_1', label: 'ref_1', source: 'custom', value: '', isEmpty: true },
        {
          key: 'onboardingDate',
          label: expect.any(String),
          source: 'auto',
          value: new Date().toISOString().slice(0, 10),
          isEmpty: false,
        },
        { key: 'other', label: 'other', source: 'unknown', value: 'saved', isEmpty: false },
        { key: 'bare', label: 'Bare label', source: 'custom', value: ' ', isEmpty: true },
      ])
    })

    it('reads the asked user and the template of the contract; a missing template row is fine', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({ bodyMarkdown: '{{ref}}', customValues: {} }),
      )
      db.db.query.users.findFirst.mockResolvedValue(baseUser)
      const limit = vi.fn().mockResolvedValue([])
      const where = vi.fn((_cond: SQL) => ({ limit }))
      const from = vi.fn(() => ({ where }))
      db.db.select.mockReturnValueOnce({ from })

      await expect(service.getContractVariables('user-uuid', mockViewer)).resolves.toEqual({
        variables: [{ key: 'ref', label: 'ref', source: 'unknown', value: '', isEmpty: true }],
        customVariables: [],
      })

      const userWhere = db.db.query.users.findFirst.mock.calls[0]![0].where
      expect(userWhere({ id: 'id' }, { eq: (...args: unknown[]) => args })).toEqual([
        'id',
        'user-uuid',
      ])
      expect(db.db.select).toHaveBeenNthCalledWith(1, {
        customVariables: contractTemplates.customVariables,
      })
      expect(from).toHaveBeenCalledWith(contractTemplates)
      expect(new PgDialect().sqlToQuery(where.mock.calls[0]![0])).toMatchObject({
        sql: '"contract_templates"."id" = $1',
        params: [makeContract().sourceTemplateId],
      })
      expect(limit).toHaveBeenCalledWith(1)
    })
  })

  // ─── getContractVariables — company details ─────────────────────────────────

  describe('getContractVariables — company details', () => {
    async function companyVariables(
      contract: Partial<EmployeeContract>,
      details: CompanyDetails = storedDetails,
    ) {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({
          bodyMarkdown: COMPANY_DETAIL_KEYS.map((key) => `{{${key}}}`).join(' '),
          ...contract,
        }),
      )
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      db.storeCompanyDetails(details)
      const { variables } = await service.getContractVariables('user-uuid', mockViewer)
      expect(variables.map((v) => [v.key, v.source])).toEqual(
        COMPANY_DETAIL_KEYS.map((key) => [key, 'company']),
      )
      return {
        values: Object.fromEntries(variables.map((v) => [v.key, v.value])),
        empty: variables.filter((v) => v.isEmpty).map((v) => v.key),
      }
    }

    it('a DRAFT shows the stored values, bank details with normal line breaks', async () => {
      const { values, empty } = await companyVariables({})
      expect(values).toEqual(storedDetails)
      expect(empty).toEqual([])
    })

    it('a blank value is reported empty', async () => {
      const { empty } = await companyVariables(
        {},
        { ...storedDetails, companyVat: '', companyBank: ' ' },
      )
      expect(empty).toEqual(['companyVat', 'companyBank'])
    })

    it('a READY contract shows the details frozen in it, not the stored ones', async () => {
      const frozen = { ...storedDetails, companyLegalName: 'Frozen Entity LLC' }
      const { values } = await companyVariables({
        status: 'READY_TO_SIGN',
        companyDetailsSnapshot: frozen,
      })
      expect(values).toEqual(frozen)
    })

    it('a READY contract without a snapshot shows the old values and an empty email', async () => {
      const { values, empty } = await companyVariables({ status: 'READY_TO_SIGN' })
      expect(values).toEqual({ ...LEGACY_COMPANY_DETAILS, companyContactEmail: '' })
      expect(empty).toEqual([
        'companyContactEmail',
        'companyRegNumber',
        'companyVat',
        'companyBank',
        'companyAuthorityBasis',
      ])
    })
  })

  // ─── getContractVariables — label renders on the VIEWER's locale ─────────────
  // task-i18n-stage4-task5, fix-round 1 (COPY-H-3/CR-H-1): `CONTRACT_-
  // VARIABLE_DESCRIPTIONS` became `MessageDescriptor`s — `label` is resolved
  // through `createI18n(viewerLocale)`, not read as a plain string. The
  // endpoint is `@Roles('ADMIN', 'MANAGER')` on the whole controller — the
  // reader is the admin, or a manager with the user in his read scope, never
  // the employee themselves — so `label` follows the VIEWER's (the requesting
  // reader's) locale, not `user.locale` (the employee's own).
  describe('getContractVariables — label locale (fix-round 1, COPY-H-3/CR-H-1)', () => {
    const baseUser = {
      id: 'user-uuid',
      role: 'SENIOR' as const,
      seniorSharePercent: 26,
      dropSharePercent: null,
      email: 'test@example.com',
      displayName: 'Test User',
      legalFullName: null,
      walletUsdtErc20: null,
      walletUsdtLabel: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
      bankUahBankName: null,
      paymentMethod: null,
      monthlySalary: null,
      salaryCurrency: null,
      phone: null,
      registrationAddress: null,
    }

    function makeLabelService(userOverrides: Record<string, unknown> = {}) {
      const contract = makeContract({ bodyMarkdown: '{{employeeName}}', customValues: {} })
      const { service, db } = makeService(
        {},
        { id: 'template-uuid', bodyMarkdown: '{{employeeName}}', customVariables: [] },
      )
      db.db.query.employeeContracts.findFirst.mockResolvedValue(contract)
      db.db.query.users.findFirst.mockResolvedValue({ ...baseUser, ...userOverrides })
      mockTemplateCustomVariables(db, [])
      return service
    }

    it('admin viewer=uk + employee.locale=en → uk label (viewer wins, not the employee)', async () => {
      const service = makeLabelService({ locale: 'en' })
      const result = await service.getContractVariables('user-uuid', mockViewer, 'uk')
      const v = result.variables.find((x) => x.key === 'employeeName')
      expect(v?.label).toBe('Юридичне ПІБ співробітника для контракту')
    })

    it('admin viewer=en + employee.locale=uk → en label (the reverse pairing)', async () => {
      const service = makeLabelService({ locale: 'uk' })
      const result = await service.getContractVariables('user-uuid', mockViewer, 'en')
      const v = result.variables.find((x) => x.key === 'employeeName')
      expect(v?.label).toBe("Employee's full legal name for the contract")
    })

    it('defaults to uk when no viewerLocale argument is passed (defensive default, not the real caller path)', async () => {
      const service = makeLabelService({ locale: 'en' })
      const result = await service.getContractVariables('user-uuid', mockViewer)
      const v = result.variables.find((x) => x.key === 'employeeName')
      expect(v?.label).toBe('Юридичне ПІБ співробітника для контракту')
    })
  })

  // SO4-M-1 / CR4-M-1 / SR-M-1 / SR-L-1: every writer re-checks the status it decided on in its
  // own UPDATE; a row that moved after the unlocked read updates zero rows and gets an API error.
  describe('status predicate on the write (round 4)', () => {
    function mockUpdateReturning(db: ReturnType<typeof makeDb>, rows: EmployeeContract[]) {
      const where = vi.fn((_cond: SQL) => ({ returning: vi.fn().mockResolvedValue(rows) }))
      db.db.update.mockReturnValue({ set: vi.fn().mockReturnValue({ where }) })
      return where
    }
    const paramsOf = (where: ReturnType<typeof mockUpdateReturning>) =>
      new PgDialect().sqlToQuery(where.mock.calls[0]![0]).params

    it('updateBody: writes only a DRAFT row; zero rows → 409 CONTRACT_NOT_EDITABLE', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract())
      const where = mockUpdateReturning(db, [])

      const err = await service.updateBody('user-uuid', '# New', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'CONTRACT_NOT_EDITABLE' })
      expect(paramsOf(where)).toEqual(['contract-uuid', 'DRAFT'])
    })

    it('updateCustomValues: writes only a DRAFT row; zero rows → 409 CONTRACT_NOT_EDITABLE', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract())
      db.db.query.contractTemplates.findFirst.mockResolvedValue({
        id: 'template-uuid',
        customVariables: [{ key: 'ref', label: 'Ref' }],
      })
      const where = mockUpdateReturning(db, [])

      const err = await service
        .updateCustomValues('user-uuid', { ref: 'R-1' }, mockViewer)
        .catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'CONTRACT_NOT_EDITABLE' })
      expect(paramsOf(where)).toEqual(['contract-uuid', 'DRAFT'])
    })

    it('resetToTemplate: writes only a DRAFT row; zero rows → 409 CONTRACT_NOT_DRAFT', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract())
      db.db.query.users.findFirst.mockResolvedValue(markReadyUser)
      const where = mockUpdateReturning(db, [])

      const err = await service.resetToTemplate('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'CONTRACT_NOT_DRAFT' })
      expect(paramsOf(where)).toEqual(['contract-uuid', 'DRAFT'])
    })

    it('revert: writes only the status it read; zero rows → 409, ToS untouched', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(
        makeContract({ status: 'SIGNED', signedContractId: 'sc-uuid' }),
      )
      const where = mockUpdateReturning(db, [])

      const err = await service.revert('user-uuid', 'SIGNED', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(409)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CONTRACT_STATUS_CHANGED',
      })
      expect(paramsOf(where)).toEqual(['contract-uuid', 'SIGNED'])
      expect(db.db.delete).not.toHaveBeenCalled()
    })

    it('cancel: writes only a non-CANCELLED row; zero rows → 404 EMPLOYEE_CONTRACT_NOT_FOUND', async () => {
      const { service, db } = makeService()
      db.db.query.employeeContracts.findFirst.mockResolvedValue(makeContract({ status: 'SIGNED' }))
      const where = mockUpdateReturning(db, [])

      const err = await service.cancel('user-uuid', mockViewer).catch((e) => e)

      expect((err as HttpException).getStatus()).toBe(404)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'EMPLOYEE_CONTRACT_NOT_FOUND',
      })
      expect(paramsOf(where)).toEqual(['contract-uuid', 'CANCELLED'])
    })
  })
})
