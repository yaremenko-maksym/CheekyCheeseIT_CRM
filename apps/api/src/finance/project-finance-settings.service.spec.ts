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
    locale: 'uk',
  }
}

function makeDb(opts: {
  project?: Record<string, unknown> | Array<Record<string, unknown>> | undefined
  existing?: unknown
  readBack?: unknown
}) {
  const readBackFindFirst = vi.fn(async () => opts.readBack ?? null)
  const steps: string[] = []
  const txFindFirst = vi.fn(async () => opts.existing)
  const setCalls: Array<{ table: string; values: unknown }> = []
  const insertCalls: Array<{ table: string; values: unknown }> = []
  // One row, or one row per attempt (the last one repeats).
  const attempts = Array.isArray(opts.project) ? opts.project : [opts.project]
  const lockedProject = () => {
    const row = attempts[Math.min(transaction.mock.calls.length, attempts.length) - 1]
    return row
      ? [{ seniorId: 'sen-1', managerId: null, seniorSharePercentOverride: null, ...row }]
      : []
  }
  const tx = {
    select: () => ({
      from: (table: never) => ({
        where: (where: unknown) => ({
          for: async (strength: string) => {
            expect(where).toBeDefined()
            steps.push(`lock ${getTableName(table)} ${strength}`)
            return getTableName(table) === 'projects' ? lockedProject() : []
          },
        }),
      }),
    }),
    query: { projectFinanceSettings: { findFirst: txFindFirst } },
    update: (table: never) => ({
      set: (values: unknown) => {
        setCalls.push({ table: getTableName(table), values })
        steps.push(`update ${getTableName(table)}`)
        return { where: async () => undefined }
      },
    }),
    insert: (table: never) => ({
      values: async (values: unknown) => {
        insertCalls.push({ table: getTableName(table), values })
        steps.push(`insert ${getTableName(table)}`)
      },
    }),
  }
  const transaction = vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx))
  const db = {
    db: {
      query: { projectFinanceSettings: { findFirst: readBackFindFirst } },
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
    steps,
  }
}
/** Both locks and nothing after them. */
const LOCKS_ONLY = ['lock users key share', 'lock projects no key update']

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
    const { db, steps } = makeDb({ project: undefined })
    const svc = new ProjectFinanceSettingsService(db as never)
    await expect(
      svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 10 }, user('ADMIN')),
    ).rejects.toMatchObject({ status: 404, response: { code: 'PROJECT_NOT_FOUND' } })
    expect(steps).toEqual(LOCKS_ONLY)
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
    expect(setCalls).toEqual([
      {
        table: 'projects',
        values: { seniorSharePercentOverride: 30, updatedAt: expect.any(Date) },
      },
    ])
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
    expect(setCalls[1]).toEqual({
      table: 'projects',
      values: { seniorSharePercentOverride: 20, updatedAt: expect.any(Date) },
    })
  })

  it('SO-1: omitted fields change nothing: the share is the projects row value, the junior salary is untouched', async () => {
    const { db, setCalls, insertCalls } = makeDb({
      project: { status: 'ACTIVE', seniorSharePercentOverride: 30 },
      existing: { projectId: 'p1' },
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', {}, user('ADMIN'))
    expect(insertCalls).toHaveLength(0)
    expect(setCalls).toHaveLength(1)
    expect(setCalls[0]!.table).toBe('project_finance_settings')
    expect(setCalls[0]!.values).toMatchObject({ seniorSharePercentOverride: 30 })
    expect(setCalls[0]!.values).not.toHaveProperty('juniorSalaryOverride')
  })

  it('SO-1: a first row with omitted fields copies the projects share and leaves the salary to its default', async () => {
    const { db, setCalls, insertCalls } = makeDb({
      project: { status: 'ACTIVE', seniorSharePercentOverride: 25 },
      existing: undefined,
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', {}, user('ADMIN'))
    expect(insertCalls[0]!.values).toMatchObject({
      projectId: 'p1',
      seniorSharePercentOverride: 25,
    })
    expect(insertCalls[0]!.values).not.toHaveProperty('juniorSalaryOverride')
    expect(setCalls).toHaveLength(0)
  })

  it('explicit null clears the override and IS mirrored into projects as null', async () => {
    const { db, setCalls } = makeDb({
      project: { status: 'ACTIVE', seniorSharePercentOverride: 30 },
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
    expect(setCalls[1]).toEqual({
      table: 'projects',
      values: { seniorSharePercentOverride: null, updatedAt: expect.any(Date) },
    })
  })
})

describe('ProjectFinanceSettingsService lookups are scoped by a where clause', () => {
  it('the read-back and the in-transaction existing-row lookup each pass a where', async () => {
    const { db, readBackFindFirst, txFindFirst } = makeDb({
      project: { status: 'ACTIVE' },
      existing: undefined,
    })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 5 }, user('ADMIN'))
    for (const fn of [readBackFindFirst, txFindFirst]) {
      expect(fn).toHaveBeenCalledTimes(1)
      const arg = (fn.mock.calls[0] as unknown as [{ where?: unknown }])[0]
      expect(arg.where).toBeDefined()
    }
  })
})

describe('upsertProjectFinanceSettings against another write of the project', () => {
  const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' })

  it('locks the user row, then the project, before it writes the settings and the project', async () => {
    for (const [existing, write] of [
      [undefined, 'insert'],
      [{ projectId: 'p1' }, 'update'],
    ] as const) {
      const { db, steps } = makeDb({ project: { status: 'ACTIVE' }, existing })
      const svc = new ProjectFinanceSettingsService(db as never)
      await svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 5 }, user('ADMIN'))
      expect(steps).toEqual([...LOCKS_ONLY, `${write} project_finance_settings`, 'update projects'])
    }
  })

  it('runs again after a deadlock', async () => {
    const { db, transaction, txFindFirst, insertCalls } = makeDb({ project: { status: 'ACTIVE' } })
    txFindFirst.mockRejectedValueOnce(deadlock())
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 5 }, user('ADMIN'))
    expect(transaction).toHaveBeenCalledTimes(2)
    expect(insertCalls).toHaveLength(1)
  })

  it('checks the project again on the retry: manager-owned by then, 400 and nothing written', async () => {
    const { db, txFindFirst, steps } = makeDb({
      project: [{ managerId: 'mgr-2' }, { seniorId: 'mgr-1', managerId: 'mgr-1' }],
    })
    txFindFirst.mockRejectedValueOnce(deadlock())
    const svc = new ProjectFinanceSettingsService(db as never)
    await expect(
      svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 5 }, user('ADMIN')),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(steps).toEqual([...LOCKS_ONLY, ...LOCKS_ONLY])
  })
})

describe('upsertProjectFinanceSettings — manager-owned project (owner decision 2026-12-03)', () => {
  const OWNED = { status: 'ACTIVE', seniorId: 'mgr-1', managerId: 'mgr-1' }

  it('a new senior override is refused with 400 and nothing is written', async () => {
    const { db, steps } = makeDb({ project: OWNED })
    const svc = new ProjectFinanceSettingsService(db as never)
    await expect(
      svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 40 }, user('ADMIN')),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(steps).toEqual(LOCKS_ONLY)
  })

  it('re-sending the stored override or omitting it still saves the junior salary', async () => {
    for (const data of [{ seniorSharePercentOverride: null }, {}]) {
      const { db, setCalls } = makeDb({ project: OWNED, existing: { projectId: 'p1' } })
      const svc = new ProjectFinanceSettingsService(db as never)
      await svc.upsertProjectFinanceSettings(
        'p1',
        { ...data, juniorSalaryOverride: 500 },
        user('ADMIN'),
      )
      expect(setCalls[0]).toMatchObject({
        table: 'project_finance_settings',
        values: { juniorSalaryOverride: '500' },
      })
    }
  })

  it('with a stored override, omitting it keeps it (SO-1) and saves the salary; clearing it is a change, refused', async () => {
    const stored = { ...OWNED, seniorSharePercentOverride: 30 }
    const omitted = makeDb({ project: stored })
    await new ProjectFinanceSettingsService(omitted.db as never).upsertProjectFinanceSettings(
      'p1',
      { juniorSalaryOverride: 500 },
      user('ADMIN'),
    )
    expect(omitted.insertCalls[0]!.values).toMatchObject({
      seniorSharePercentOverride: 30,
      juniorSalaryOverride: '500',
    })
    expect(omitted.setCalls).toHaveLength(0)

    const cleared = makeDb({ project: stored })
    await expect(
      new ProjectFinanceSettingsService(cleared.db as never).upsertProjectFinanceSettings(
        'p1',
        { seniorSharePercentOverride: null },
        user('ADMIN'),
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(cleared.steps).toEqual(LOCKS_ONLY)

    const resent = makeDb({ project: stored })
    await new ProjectFinanceSettingsService(resent.db as never).upsertProjectFinanceSettings(
      'p1',
      { seniorSharePercentOverride: 30, juniorSalaryOverride: 500 },
      user('ADMIN'),
    )
    expect(resent.insertCalls[0]!.values).toMatchObject({ juniorSalaryOverride: '500' })
  })

  it('a project that is not manager-owned takes the override', async () => {
    const { db, setCalls } = makeDb({ project: { ...OWNED, managerId: 'mgr-2' } })
    const svc = new ProjectFinanceSettingsService(db as never)
    await svc.upsertProjectFinanceSettings('p1', { seniorSharePercentOverride: 40 }, user('ADMIN'))
    expect(setCalls).toEqual([
      {
        table: 'projects',
        values: { seniorSharePercentOverride: 40, updatedAt: expect.any(Date) },
      },
    ])
  })
})

describe('upsertProjectFinanceSettings: the updatedAt the form was opened with', () => {
  const AT = '2026-12-25T10:00:00.123Z'
  const stored = { updatedAt: new Date(AT) }

  it.each<[string, { updatedAt: Date } | undefined, string | null | undefined, boolean]>([
    ['the stored one', stored, AT, true],
    ['left out', stored, undefined, true],
    ['null and no settings yet', undefined, null, true],
    ['another one', stored, '2026-12-25T10:00:00.122Z', false],
    ['null, but settings exist', stored, null, false],
    ['a date, but no settings', undefined, AT, false],
  ])('%s', async (_name, existing, expectedUpdatedAt, saved) => {
    const { db, steps } = makeDb({ project: { status: 'ACTIVE' }, existing })
    const call = new ProjectFinanceSettingsService(db as never).upsertProjectFinanceSettings(
      'p1',
      { juniorSalaryOverride: 500, expectedUpdatedAt },
      user('ADMIN'),
    )
    const answer = await call.then(
      () => 'saved',
      (error: { status: number; response: { code: string } }) =>
        `${error.status} ${error.response.code}`,
    )
    expect(answer).toBe(saved ? 'saved' : '409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
    expect(steps.length > LOCKS_ONLY.length).toBe(saved)
  })
})
