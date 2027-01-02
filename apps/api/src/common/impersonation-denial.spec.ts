/**
 * Backlog 215: every `*_IMPERSONATION` 403 writes one `user_audit_log` row
 * (actor = real operator, target = impersonated employee, code + route) and
 * still answers the same 403 envelope. Unit level: the helper itself, then
 * each throw site with a fake db whose `insert` records what was written.
 * The row really persisting on a live database is proven by
 * `impersonation-denial.integration.spec.ts`.
 */
import '../test/__test-helpers__/stub-heavy-packages'
import { HttpException, HttpStatus, Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { auditActionSchema, type SessionUser } from '@crm/shared'
import { userAuditLog } from '../database/schema'
import { SignedContractsService } from '../contracts/signed-contracts.service'
import { InvoicesService } from '../invoices/invoices.service'
import { NotificationsController } from '../notifications/notifications.controller'
import { ProjectDraftService } from '../projects/project-draft.service'
import { ProjectShareChangeService } from '../projects/project-share-change.service'
import { TosService } from '../tos/tos.service'
import { SeniorShareChangeService } from '../users/senior-share-change.service'
import { apiError } from './api-error'
import {
  denyUnderImpersonation,
  IMPERSONATION_DENIED_ACTION,
  type ImpersonationDenialCode,
} from './impersonation-denial'

const ADMIN_ID = 'a2150000-0000-4000-a000-000000000001'
const EMPLOYEE_ID = 'a2150000-0000-4000-a000-000000000002'

function fakeDb(opts: { failInsert?: boolean } = {}) {
  const values = vi.fn(() =>
    opts.failInsert ? Promise.reject(new Error('audit db down')) : Promise.resolve(undefined),
  )
  const insert = vi.fn(() => ({ values }))
  return { db: { insert }, insert, values }
}

const impersonated: SessionUser = {
  id: EMPLOYEE_ID,
  email: 'senior@cheekycheese.tech',
  displayName: 'Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  impersonatorId: ADMIN_ID,
  locale: 'uk',
}

async function catchHttp(p: Promise<unknown>): Promise<HttpException> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(HttpException)
  return err as HttpException
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('denyUnderImpersonation', () => {
  it('writes one audit row with actor, target, code and path, then throws the unchanged 403', async () => {
    const { db, insert, values } = fakeDb()

    const err = await catchHttp(
      denyUnderImpersonation({ db } as never, {
        code: 'TOS_ACCEPT_IMPERSONATION',
        actorId: ADMIN_ID,
        targetId: EMPLOYEE_ID,
        path: 'POST /tos/accept',
      }),
    )

    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert).toHaveBeenCalledWith(userAuditLog)
    expect(values).toHaveBeenCalledWith({
      actorId: ADMIN_ID,
      targetId: EMPLOYEE_ID,
      action: 'impersonation_denied',
      changes: {
        code: { before: null, after: 'TOS_ACCEPT_IMPERSONATION' },
        path: { before: null, after: 'POST /tos/accept' },
      },
    })
    // Byte-for-byte the same envelope the path threw before backlog 215.
    const expected = apiError('TOS_ACCEPT_IMPERSONATION', HttpStatus.FORBIDDEN)
    expect(err.getStatus()).toBe(403)
    expect(JSON.stringify(err.getResponse())).toBe(JSON.stringify(expected.getResponse()))
  })

  it('an audit write failure is logged and still answers 403, never a 500', async () => {
    const { db } = fakeDb({ failInsert: true })
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const err = await catchHttp(
      denyUnderImpersonation({ db } as never, {
        code: 'SHARE_DECISION_IMPERSONATION',
        actorId: ADMIN_ID,
        targetId: EMPLOYEE_ID,
        path: 'POST /users/:id/senior-share/approve',
      }),
    )

    expect(err.getStatus()).toBe(403)
    expect(err.getResponse()).toMatchObject({ code: 'SHARE_DECISION_IMPERSONATION' })
    expect(logged).toHaveBeenCalledTimes(1)
    expect(String(logged.mock.calls[0]?.[0])).toContain('impersonation_denial_audit_failed')
    expect(logged.mock.contexts[0]).toMatchObject({ context: 'ImpersonationDenial' })
  })

  it('a missing db handle is caught too: still 403, never a 500', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const err = await catchHttp(
      denyUnderImpersonation({} as never, {
        code: 'INVOICE_SIGN_IMPERSONATION',
        actorId: ADMIN_ID,
        targetId: EMPLOYEE_ID,
        path: 'POST /invoices/:transactionId/sign',
      }),
    )

    expect(err.getStatus()).toBe(403)
  })

  it('the audit action parses as a member of the shared enum (list endpoint stays valid)', () => {
    expect(auditActionSchema.parse(IMPERSONATION_DENIED_ACTION)).toBe('impersonation_denied')
  })
})

// Every throw site is the method's first statement, so the other
// collaborators are never reached and stay empty stubs. `call` receives the
// `DatabaseService` shape (`{ db }`) the sites hand to the helper.
type Site = {
  name: string
  code: ImpersonationDenialCode
  path: string
  call: (db: unknown) => Promise<unknown>
}

const SITES: Site[] = [
  {
    name: 'SignedContractsService.sign',
    code: 'CONTRACT_SIGN_IMPERSONATION',
    path: 'POST /contracts/sign',
    call: (db) =>
      new SignedContractsService(db as never, {} as never, {} as never).sign({
        userId: EMPLOYEE_ID,
        userRole: 'SENIOR',
        typedName: undefined,
        textHash: undefined,
        ip: '127.0.0.1',
        userAgent: 'vt',
        impersonatorId: ADMIN_ID,
        openedByUserId: EMPLOYEE_ID,
      }),
  },
  {
    name: 'InvoicesService.signInvoice',
    code: 'INVOICE_SIGN_IMPERSONATION',
    path: 'POST /invoices/:transactionId/sign',
    call: (db) =>
      new InvoicesService(
        db as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ).signInvoice(impersonated, 'tx-1', {} as never),
  },
  {
    name: 'NotificationsController.updatePreferences',
    code: 'NOTIFICATION_PREFERENCES_IMPERSONATION',
    path: 'PUT /notifications/preferences',
    call: (db) =>
      new NotificationsController({} as never, {} as never, db as never).updatePreferences(
        impersonated,
        { items: [] },
      ),
  },
  {
    name: 'ProjectDraftService.approveDraft',
    code: 'PROJECT_DECISION_IMPERSONATION',
    path: 'POST /projects/:id/approve',
    call: (db) =>
      new ProjectDraftService(db as never, {} as never, {} as never, {} as never).approveDraft(
        'p-1',
        impersonated,
      ),
  },
  {
    name: 'ProjectDraftService.rejectDraft',
    code: 'PROJECT_DECISION_IMPERSONATION',
    path: 'POST /projects/:id/reject',
    call: (db) =>
      new ProjectDraftService(db as never, {} as never, {} as never, {} as never).rejectDraft(
        'p-1',
        'reason',
        impersonated,
      ),
  },
  {
    name: 'TosService.accept',
    code: 'TOS_ACCEPT_IMPERSONATION',
    path: 'POST /tos/accept',
    call: (db) =>
      new TosService(db as never).accept({
        userId: EMPLOYEE_ID,
        ip: '127.0.0.1',
        userAgent: 'vt',
        impersonatorId: ADMIN_ID,
        input: undefined,
      }),
  },
  {
    name: 'SeniorShareChangeService.approveSeniorShareChange',
    code: 'SHARE_DECISION_IMPERSONATION',
    path: 'POST /users/:id/senior-share/approve',
    call: (db) =>
      new SeniorShareChangeService(
        db as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ).approveSeniorShareChange(EMPLOYEE_ID, impersonated),
  },
  {
    name: 'SeniorShareChangeService.rejectSeniorShareChange',
    code: 'SHARE_DECISION_IMPERSONATION',
    path: 'POST /users/:id/senior-share/reject',
    call: (db) =>
      new SeniorShareChangeService(
        db as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ).rejectSeniorShareChange(EMPLOYEE_ID, 'reason', impersonated),
  },
  {
    name: 'ProjectShareChangeService.approveSeniorShareChange',
    code: 'SHARE_APPROVE_IMPERSONATION_FORBIDDEN',
    path: 'POST /projects/:id/senior-share/approve',
    call: (db) =>
      new ProjectShareChangeService(
        db as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ).approveSeniorShareChange('p-1', impersonated),
  },
  {
    name: 'ProjectShareChangeService.rejectSeniorShareChange',
    code: 'SHARE_REJECT_IMPERSONATION_FORBIDDEN',
    path: 'POST /projects/:id/senior-share/reject',
    call: (db) =>
      new ProjectShareChangeService(
        db as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ).rejectSeniorShareChange('p-1', 'reason', impersonated),
  },
]

describe.each(SITES)('$name under impersonation', ({ code, path, call }) => {
  it(`answers 403 ${code} and writes the denial audit row`, async () => {
    const { db, insert, values } = fakeDb()

    const err = await catchHttp(call({ db }))

    expect(err.getStatus()).toBe(403)
    expect(err.getResponse()).toMatchObject({ code })
    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert).toHaveBeenCalledWith(userAuditLog)
    expect(values).toHaveBeenCalledWith({
      actorId: ADMIN_ID,
      targetId: EMPLOYEE_ID,
      action: 'impersonation_denied',
      changes: { code: { before: null, after: code }, path: { before: null, after: path } },
    })
  })

  it('still answers 403 when the audit write fails', async () => {
    const { db } = fakeDb({ failInsert: true })
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const err = await catchHttp(call({ db }))

    expect(err.getStatus()).toBe(403)
    expect(err.getResponse()).toMatchObject({ code })
  })
})
