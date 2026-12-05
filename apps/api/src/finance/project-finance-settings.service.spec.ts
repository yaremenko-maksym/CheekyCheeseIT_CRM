/**
 * Unit coverage for ProjectFinanceSettingsService (moved verbatim out of
 * TransactionsService): role gate, upsert writes (insert vs update, the
 * projects mirror of the senior-share override) and the read-back.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { getTableName } from 'drizzle-orm'
import { ProjectFinanceSettingsService } from './project-finance-settings.service'

function user(role: SessionUser['role']): SessionUser {
  return {
    id: `${role}-1`,
    role,
    displayName: role,
    email: `${role}@test.spec`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
  }
}

function makeDb(opts: {
  project?: Record<string, unknown> | undefined
  existing?: unknown
  readBack?: unknown
}) {
  const projectsFindFirst = vi.fn(async () =>
    opts.project
      ? { seniorId: 'sen-1', managerId: null, seniorSharePercentOverride: null, ...opts.project }
      : undefined,
  )
  const readBackFindFirst = vi.fn(async () => opts.readBack ?? null)
  const txFindFirst = vi.fn(async () => opts.existing)
  const setCalls: Array<{ table: string; values: unknown }> = []
  const insertCalls: Array<{ table: string; values: unknown }> = []
  const whereCalls: unknown[] = []
  const tx = {
    query: { projectFinanceSettings: { findFirst: txFindFirst } },
    update: (table: never) => ({
      set: (values: unknown) => {
        setCalls.push({ table: getTableName(table), values })
        return {
          where: async (w: unknown) => {
            whereCalls.push(w)
          },
        }
      },
    }),
    insert: (table: never) => ({
      values: async (values: unknown) => {
        insertCalls.push({ table: getTableName(table), values })
      },
    }),
  }
  const transaction = vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx))
  const db = {
    db: {
      query: {
        projects: { findFirst: projectsFindFirst },
        projectFinanceSettings: { findFirst: readBackFindFirst },
      },
      transaction,
    },
  }
  return {
    db,
    setCalls,
    insertCalls,
    transaction,
    readBackFindFirst,
    txFindFirst,
    projectsFindFirst,
  }
}

describe('ProjectFinanceSettingsService role gate', () => {
  for (const role of ['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const) {
    it(`${role} is forbidden to read and write; no db access`, async () => {
      const { db, transaction, readBackFindFirst } = makeDb({ project: { status: 'ACTIVE' } })
      const svc = new ProjectFinanceSettingsService(db as never)
      await expect(svc.getProjectFinanceSettings('p1', user(role))).rejects.toMatchObject({
        status: 403,
      })
      await expect(
        svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 10 }, user(role)),
      ).rejects.toMatchObject({ status: 403 })
      expect(transaction).not.toHaveBeenCalled()
      expect(readBackFindFirst).not.toHaveBeenCalled()
    })
  }

  it('upsert on a missing project is 404 PROJECT_NOT_FOUND for ADMIN', async () => {
    const { db, transaction } = makeDb({ project: undefined })
    const svc = new ProjectFinanceSettingsService(db as never)
    await expect(
      svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 10 }, user('ADMIN')),
    ).rejects.toMatchObject({ status: 404, response: { code: 'PROJECT_NOT_FOUND' } })
    expect(transaction).not.toHaveBeenCalled()
  })
})

describe('ProjectFinanceSettingsService.upsertProjectFinanceSettings writes', () => {
  it('inserts when no row exists; stringifies junior salary, mirrors senior share into projects, returns read-back', async () => {
    const readBack = { projectId: 'p1', seniorSharePercentOverride: 30 }
    const { db, insertCalls, setCalls, readBackFindFirst } = makeDb({
      project: { status: 'ACTIVE' },
      existing: undefined,
      readBack,
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    const res = await svc.upsertProjectFinanceSettings(
      'p1',
      { seniorSharePercentOverride: 30, juniorSalaryOverride: 500 },
      user('ADMIN'),
    )
    expect(res).toBe(readBack)
    expect(readBackFindFirst).toHaveBeenCalledTimes(1)
    expect(insertCalls).toHaveLength(1)
    expect(insertCalls[0]!.table).toBe('project_finance_settings')
    expect(insertCalls[0]!.values).toMatchObject({
      projectId: 'p1',
      seniorSharePercentOverride: 30,
      juniorSalaryOverride: '500',
      updatedBy: 'ADMIN-1',
    })
    expect((insertCalls[0]!.values as { updatedAt: unknown }).updatedAt).toBeInstanceOf(Date)
    expect(setCalls).toEqual([{ table: 'projects', values: { seniorSharePercentOverride: 30 } }])
  })

  it('updates (no insert) when a row exists; junior salary 0 is stringified, not nulled', async () => {
    const { db, insertCalls, setCalls } = makeDb({
      project: { status: 'ACTIVE' },
      existing: { projectId: 'p1' },
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings(
      'p1',
      { seniorSharePercentOverride: 20, juniorSalaryOverride: 0 },
      user('ADMIN'),
    )
    expect(insertCalls).toHaveLength(0)
    expect(setCalls).toHaveLength(2)
    expect(setCalls[0]!.table).toBe('project_finance_settings')
    expect(setCalls[0]!.values).toMatchObject({
      seniorSharePercentOverride: 20,
      juniorSalaryOverride: '0',
      updatedBy: 'ADMIN-1',
    })
    expect(setCalls[1]).toEqual({ table: 'projects', values: { seniorSharePercentOverride: 20 } })
  })

  it('omitted fields null the settings columns and skip the projects mirror', async () => {
    const { db, setCalls, insertCalls } = makeDb({
      project: { status: 'ACTIVE' },
      existing: undefined,
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', {}, user('ADMIN'))
    expect(insertCalls[0]!.values).toMatchObject({
      seniorSharePercentOverride: null,
      juniorSalaryOverride: null,
    })
    expect(setCalls).toHaveLength(0)
  })

  it('explicit null clears the override and IS mirrored into projects as null', async () => {
    const { db, setCalls } = makeDb({
      project: { status: 'ACTIVE' },
      existing: { projectId: 'p1' },
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings(
      'p1',
      { seniorSharePercentOverride: null, juniorSalaryOverride: null },
      user('ADMIN'),
    )
    expect(setCalls[0]!.values).toMatchObject({
      seniorSharePercentOverride: null,
      juniorSalaryOverride: null,
    })
    expect(setCalls[1]).toEqual({ table: 'projects', values: { seniorSharePercentOverride: null } })
  })
})

describe('ProjectFinanceSettingsService lookups are scoped by a where clause', () => {
  it('read, project existence check and in-transaction existing-row lookup each pass a where', async () => {
    const { db, readBackFindFirst, projectsFindFirst, txFindFirst } = makeDb({
      project: { status: 'ACTIVE' },
      existing: undefined,
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 5 }, user('ADMIN'))
    for (const fn of [readBackFindFirst, projectsFindFirst, txFindFirst]) {
      expect(fn).toHaveBeenCalledTimes(1)
      const arg = (fn.mock.calls[0] as unknown as [{ where?: unknown }])[0]
      expect(arg.where).toBeDefined()
    }
  })
})

describe('upsertProjectFinanceSettings — manager-owned project (owner decision 2026-12-03)', () => {
  const OWNED = { status: 'ACTIVE', seniorId: 'mgr-1', managerId: 'mgr-1' }

  it('a new senior override is refused with 400 and nothing is written', async () => {
    const { db, transaction } = makeDb({ project: OWNED })
    const svc = new ProjectFinanceSettingsService(db as never)
    await expect(
      svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 40 }, user('ADMIN')),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('re-sending the stored override or omitting it still saves the junior salary', async () => {
    for (const data of [{ seniorSharePercentOverride: null }, {}]) {
      const { db, transaction } = makeDb({ project: OWNED, existing: { projectId: 'p1' } })
      const svc = new ProjectFinanceSettingsService(db as never)
      await svc.upsertProjectFinanceSettings(
        'p1',
        { ...data, juniorSalaryOverride: 500 },
        user('ADMIN'),
      )
      expect(transaction).toHaveBeenCalledOnce()
    }
  })

  it('with a stored override, omitting it would write null: refused like any change (CR-M-2)', async () => {
    const stored = { ...OWNED, seniorSharePercentOverride: 30 }
    const omitted = makeDb({ project: stored })
    await expect(
      new ProjectFinanceSettingsService(omitted.db as never).upsertProjectFinanceSettings(
        'p1',
        { juniorSalaryOverride: 500 },
        user('ADMIN'),
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(omitted.transaction).not.toHaveBeenCalled()

    const resent = makeDb({ project: stored })
    await new ProjectFinanceSettingsService(resent.db as never).upsertProjectFinanceSettings(
      'p1',
      { seniorSharePercentOverride: 30, juniorSalaryOverride: 500 },
      user('ADMIN'),
    )
    expect(resent.transaction).toHaveBeenCalledOnce()
  })

  it('a project that is not manager-owned takes the override', async () => {
    const { db, transaction } = makeDb({ project: { ...OWNED, managerId: 'mgr-2' } })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 40 }, user('ADMIN'))
    expect(transaction).toHaveBeenCalledOnce()
  })
})
