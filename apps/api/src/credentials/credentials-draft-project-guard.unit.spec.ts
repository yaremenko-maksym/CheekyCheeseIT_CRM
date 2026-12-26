/**
 * security-review round 3 (SR-M-1, task-project-draft-status).
 * `CredentialsService.assertAccess` did not check `project.status` — a
 * JUNIOR seated on a DRAFT/REJECTED project (`ProjectsService.addMember`
 * does not gate on status either — see `resolveJuniorSalaryPopulation`'s
 * SR-H-1 comment in salary.service.ts for why the fix lives in the
 * resolver, not there) could see and reveal that project's credentials even
 * though the project's own card already 404s that same JUNIOR
 * (`ProjectsService.assertAccess`) — two different answers to "does this
 * project exist for you".
 *
 * No unit spec existed for `CredentialsService`'s RBAC AT ALL before this
 * file (only `credentials.rbac.integration.spec.ts`, which the mutation
 * gate structurally cannot execute — see
 * `.claude/rules/common/mutation-gate-integration-specs.md`). This file is
 * scoped to the status gate this task added, not a full backfill of the
 * pre-existing RBAC matrix (that matrix's own real-DB coverage is untouched
 * and unaffected by this change).
 *
 * Each test calls `svc.list(...)` exactly ONCE (a single rejection is
 * captured, then both its type and message are asserted on the same catch)
 * — `limit` below is a one-shot queue (`mockResolvedValueOnce` per expected
 * `.limit()` call in THAT test's own call path), which cannot support a
 * second invocation of the method under test.
 */
import { HttpException, HttpStatus } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { CredentialsService } from './credentials.service'
import { CredentialsCryptoService } from './credentials-crypto.service'

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@test.spec',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const JUNIOR: SessionUser = {
  id: 'junior-1',
  role: 'JUNIOR',
  displayName: 'Junior',
  email: 'junior@test.spec',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const PROJECT_ID = 'proj-1'

/**
 * `db.db.select(...).from(...).where(...).limit(...)` — one shared chain;
 * `limit` is a queue, resolved in the exact order the code under test calls
 * it (`assertAccess`'s project-row select first, then — only if the status
 * gate lets execution continue — `juniorIsActiveMember`'s membership select,
 * then — only past `canAccess` — `list`'s own credentials select).
 */
function makeSvc(...limitResolutions: unknown[][]) {
  const limit = vi.fn()
  for (const rows of limitResolutions) limit.mockResolvedValueOnce(rows)
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    // `list()`'s own credentials query terminates at `.orderBy(...)`
    // directly (no `.limit()`) — resolves empty by default; a test that
    // needs `list()` to actually reach this far overrides it.
    orderBy: vi.fn().mockResolvedValue([]),
    limit,
  }
  // The TOP-LEVEL `.select(projection)` call — this is what receives the
  // projection object argument the code passes; `chain` above is only what
  // `.select(...)` RETURNS (`.from`/`.where`/`.limit` chain further off it).
  const dbSelect = vi.fn((_projection?: unknown) => chain)
  const db = { db: { select: dbSelect } }
  const crypto = {} as CredentialsCryptoService
  const hrAccess = new HrAccessService(db as never)
  const svc = new CredentialsService(db as never, crypto, hrAccess)
  return { svc, limit, dbSelect }
}

describe('CredentialsService.list — SR-M-1: a non-ACTIVE project is invisible to a JUNIOR member', () => {
  for (const status of ['DRAFT', 'REJECTED']) {
    it(`JUNIOR gets NotFoundException on a ${status} project — never reaches the membership check`, async () => {
      const { svc, limit } = makeSvc([{ id: PROJECT_ID, seniorId: 'senior-1', status }])

      const err = await svc.list(JUNIOR, PROJECT_ID).catch((e: unknown) => e)

      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND)
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
      // Exactly one .limit() call (the project fetch) — the status gate
      // short-circuited before juniorIsActiveMember's own select ran.
      expect(limit).toHaveBeenCalledTimes(1)
    })
  }

  it("assertAccess's own SELECT projects `status` (not a columnless read the gate could not see)", async () => {
    const { svc, dbSelect } = makeSvc([{ id: PROJECT_ID, seniorId: 'senior-1', status: 'DRAFT' }])
    await svc.list(JUNIOR, PROJECT_ID).catch(() => undefined)

    expect(dbSelect).toHaveBeenCalledTimes(1)
    const projection = dbSelect.mock.calls[0]?.[0] as Record<string, unknown> | undefined
    expect(projection).toBeDefined()
    expect(Object.keys(projection!).sort()).toEqual([
      'archivedAt',
      'dropId',
      'id',
      'managerId',
      'seniorId',
      'status',
    ])
  })

  it('an ACTIVE project still enforces real JUNIOR membership (the gate did not swallow the RBAC check)', async () => {
    const { svc } = makeSvc(
      [{ id: PROJECT_ID, seniorId: 'senior-1', status: 'ACTIVE' }], // project select
      [], // juniorIsActiveMember select — no membership row
    )

    const err = await svc.list(JUNIOR, PROJECT_ID).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(HttpStatus.FORBIDDEN)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'CREDENTIALS_PROJECT_FORBIDDEN',
    })
  })

  it('ADMIN is exempt from the status gate on a DRAFT project', async () => {
    const { svc } = makeSvc([{ id: PROJECT_ID, seniorId: 'senior-1', status: 'DRAFT' }])

    await expect(svc.list(ADMIN, PROJECT_ID)).resolves.toEqual([])
  })

  it('refuses with NotFoundException when the project does not exist at all — same message as the status gate', async () => {
    const { svc } = makeSvc([]) // no project row

    const err = await svc.list(JUNIOR, PROJECT_ID).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND)
    expect((err as HttpException).getResponse()).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
  })
})

describe('CredentialsService.list — a MANAGER works the credentials of his live project (PR 3 item 3)', () => {
  const MANAGER: SessionUser = { ...JUNIOR, id: 'manager-1', role: 'MANAGER' }
  const row = (managerId: string | null, archivedAt: Date | null = null) => ({
    id: PROJECT_ID,
    seniorId: 'senior-1',
    dropId: null,
    status: 'ACTIVE',
    managerId,
    archivedAt,
  })

  it('his live ACTIVE project: allowed, no membership lookup', async () => {
    const { svc, limit } = makeSvc([row('manager-1')])
    await expect(svc.list(MANAGER, PROJECT_ID)).resolves.toEqual([])
    expect(limit).toHaveBeenCalledTimes(1)
  })

  for (const [label, project] of [
    ['a foreign project', row('manager-2')],
    ['an unmanaged project', row(null)],
    ['his archived project', row('manager-1', new Date('2026-11-01'))],
  ] as const) {
    it(`${label}: 403 CREDENTIALS_PROJECT_FORBIDDEN`, async () => {
      const { svc } = makeSvc([project])
      const err = await svc.list(MANAGER, PROJECT_ID).catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(HttpStatus.FORBIDDEN)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'CREDENTIALS_PROJECT_FORBIDDEN',
      })
    })
  }
})
