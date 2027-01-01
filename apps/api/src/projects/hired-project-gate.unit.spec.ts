/**
 * QA-M-40: `ProjectsService.assertMayCreateFromInterview` — the gates of `create()` for the project
 * a move to HIRED creates from the hire dialog. Unit doubles for the mutation gate; the real-DB
 * proof is `interviews/hired-project-move.rbac.integration.spec.ts`.
 */
import { describe, expect, it, vi } from 'vitest'
import { ForbiddenException } from '@nestjs/common'
import type { HiredProjectDto, SessionUser } from '@crm/shared'
import { buildProjectsService } from './__test-helpers__/build-projects-service'

const SENIOR_ID = 'senior-1'
const PROJECT: HiredProjectDto = {
  name: 'P',
  companyName: 'C',
  domain: 'Other',
  logoDocumentId: null,
  logoExternalUrl: null,
  rate: 1500,
  currency: 'USD',
  startDate: '2026-12-01T00:00:00.000Z',
}

function build(document?: {
  category: string
  deletedAt: Date | null
  projectId: string | null
  uploadedBy?: string
}) {
  const findFirst = vi.fn(async () => document)
  const access = {
    assertManagerMayStaff: vi.fn(async () => undefined),
    assertHrCanManageProject: vi.fn(async () => undefined),
  }
  const db = { db: { query: { documents: { findFirst } } } }
  const service = buildProjectsService(db as never, { access: access as never })
  return { service, access, findFirst }
}

const as = (role: SessionUser['role']) => ({ id: `${role}-1`, role }) as SessionUser

describe('ProjectsService.assertMayCreateFromInterview', () => {
  it.each(['SENIOR', 'JUNIOR', 'DROP'] as const)(
    '%s may not create a project for somebody else: 403',
    async (role) => {
      const { service, access } = build()
      await expect(
        service.assertMayCreateFromInterview(SENIOR_ID, PROJECT, as(role)),
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(access.assertHrCanManageProject).not.toHaveBeenCalled()
    },
  )

  it('backlog 569: a SENIOR hires from his own card, and the logo is still checked', async () => {
    const { service, access } = build({
      category: 'SCAN',
      deletedAt: null,
      projectId: null,
      uploadedBy: SENIOR_ID,
    })
    const own = { id: SENIOR_ID, role: 'SENIOR' } as SessionUser
    await service.assertMayCreateFromInterview(SENIOR_ID, PROJECT, own)
    expect(access.assertHrCanManageProject).not.toHaveBeenCalled()
    await expect(
      service.assertMayCreateFromInterview(SENIOR_ID, { ...PROJECT, logoDocumentId: 'doc-1' }, own),
    ).rejects.toMatchObject({ response: { code: 'LOGO_DOCUMENT_WRONG_CATEGORY' } })
  })

  it.each(['SENIOR', 'HR', 'MANAGER'] as const)(
    '%s cannot hire with the free logo file of another person',
    async (role) => {
      const { service } = build({
        category: 'LOGO',
        deletedAt: null,
        projectId: null,
        uploadedBy: 'other-1',
      })
      const user = role === 'SENIOR' ? ({ id: SENIOR_ID, role } as SessionUser) : as(role)
      await expect(
        service.assertMayCreateFromInterview(
          SENIOR_ID,
          { ...PROJECT, logoDocumentId: 'doc-1' },
          user,
        ),
      ).rejects.toMatchObject({ response: { code: 'LOGO_DOCUMENT_NOT_FOUND' } })
    },
  )

  it.each(['JUNIOR', 'DROP'] as const)(
    '%s with the id of the card senior is still 403',
    async (role) => {
      const { service } = build()
      await expect(
        service.assertMayCreateFromInterview(SENIOR_ID, PROJECT, {
          id: SENIOR_ID,
          role,
        } as SessionUser),
      ).rejects.toBeInstanceOf(ForbiddenException)
    },
  )

  it.each(['ADMIN', 'HR'] as const)(
    '%s passes the staffing and the team-scope checks',
    async (role) => {
      const { service, access, findFirst } = build()
      const user = as(role)
      await service.assertMayCreateFromInterview(SENIOR_ID, PROJECT, user)
      expect(access.assertManagerMayStaff).toHaveBeenCalledWith([SENIOR_ID, null], user)
      expect(access.assertHrCanManageProject).toHaveBeenCalledWith(
        { seniorId: SENIOR_ID, dropId: null },
        user,
      )
      expect(findFirst).not.toHaveBeenCalled()
    },
  )

  it('a MANAGER is held to the staffing check, not the HR team scope', async () => {
    const { service, access } = build()
    const user = as('MANAGER')
    await service.assertMayCreateFromInterview(SENIOR_ID, PROJECT, user)
    expect(access.assertManagerMayStaff).toHaveBeenCalledWith([SENIOR_ID, null], user)
    expect(access.assertHrCanManageProject).not.toHaveBeenCalled()
  })

  it('a refusal of the team scope propagates', async () => {
    const { service, access } = build()
    access.assertHrCanManageProject.mockRejectedValueOnce(new ForbiddenException())
    await expect(
      service.assertMayCreateFromInterview(SENIOR_ID, PROJECT, as('HR')),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('a logo document of another category is refused', async () => {
    const { service } = build({ category: 'SCAN', deletedAt: null, projectId: null })
    await expect(
      service.assertMayCreateFromInterview(
        SENIOR_ID,
        { ...PROJECT, logoDocumentId: 'doc-1' },
        as('ADMIN'),
      ),
    ).rejects.toMatchObject({ response: { code: 'LOGO_DOCUMENT_WRONG_CATEGORY' } })
  })

  it('a live LOGO document passes', async () => {
    const { service, findFirst } = build({ category: 'LOGO', deletedAt: null, projectId: null })
    await service.assertMayCreateFromInterview(
      SENIOR_ID,
      { ...PROJECT, logoDocumentId: 'doc-1' },
      as('ADMIN'),
    )
    expect(findFirst).toHaveBeenCalledTimes(1)
  })
})
