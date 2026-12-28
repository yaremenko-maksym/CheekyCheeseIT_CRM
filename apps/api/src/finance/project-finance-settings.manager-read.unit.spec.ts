/**
 * Manager-role plan PR 3 part 2a, item 4: a MANAGER reads the finance settings of his live project
 * (design §5 "Finance views: his rows"); a foreign, unmanaged, archived or missing project is 403.
 * The real-DB proof is `projects.manager-writes.rbac.integration.spec.ts`; this file is what the
 * mutation gate can execute.
 */
import { ForbiddenException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { ProjectFinanceSettingsService } from './project-finance-settings.service'

const MANAGER = {
  id: 'manager-1',
  role: 'MANAGER',
  displayName: 'Manager',
  email: 'manager@test.spec',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
} as SessionUser
const SETTINGS = { projectId: 'proj-1', seniorSharePercentOverride: 40 }

function makeSvc(rows: unknown[]) {
  const limit = vi.fn().mockResolvedValue(rows)
  const chain = { from: vi.fn().mockReturnThis(), where: vi.fn().mockReturnThis(), limit }
  const findFirst = vi.fn().mockResolvedValue(SETTINGS)
  const select = vi.fn((_fields: Record<string, unknown>) => chain)
  const db = {
    db: {
      select,
      query: { projectFinanceSettings: { findFirst } },
    },
  }
  return { svc: new ProjectFinanceSettingsService(db as never), limit, findFirst, select }
}

describe('ProjectFinanceSettingsService.getProjectFinanceSettings — MANAGER', () => {
  it('his live project: returns the settings', async () => {
    const { svc, findFirst } = makeSvc([{ managerId: 'manager-1', archivedAt: null }])
    await expect(svc.getProjectFinanceSettings('proj-1', MANAGER)).resolves.toEqual(SETTINGS)
    // The old project salary is not read: it never leaves the API.
    expect(findFirst).toHaveBeenCalledExactlyOnceWith({
      where: expect.anything(),
      columns: { juniorSalaryOverride: false },
    })
  })

  it('reads only the scope columns of the project', async () => {
    const { svc, select } = makeSvc([{ managerId: 'manager-1', archivedAt: null }])
    await svc.getProjectFinanceSettings('proj-1', MANAGER)
    expect(Object.keys(select.mock.calls[0]![0]).sort()).toEqual(['archivedAt', 'managerId'])
  })

  for (const [label, rows] of [
    ['a foreign project', [{ managerId: 'manager-2', archivedAt: null }]],
    ['an unmanaged project', [{ managerId: null, archivedAt: null }]],
    ['his archived project', [{ managerId: 'manager-1', archivedAt: new Date('2026-11-01') }]],
    ['a missing project', []],
  ] as const) {
    it(`${label}: ForbiddenException, settings never read`, async () => {
      const { svc, findFirst } = makeSvc([...rows])
      await expect(svc.getProjectFinanceSettings('proj-1', MANAGER)).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(findFirst).not.toHaveBeenCalled()
    })
  }
})
