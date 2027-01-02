/**
 * task-pending-share (position 5 of docs/superpowers/specs/2026-09-01-
 * notifications-and-confirmations-design.md §4.3). Dedicated coverage for
 * the PROJECT-level senior-share-override propose -> approve -> reject
 * flow, beyond what `projects.service.spec.ts`'s rewritten RBAC/implicit-
 * null tests already cover (those prove propose(); this file proves AC2
 * /AC3/AC4/AC5/AC6 — the CONSEQUENCES of a pending proposal existing).
 *
 * AC2 and AC6 are the money-critical ones (task file: "ошибка в них — это
 * деньги, посчитанные не по тому проценту") — both are proven here against
 * the REAL, untouched `resolveSeniorShare` (a pure function), not against a
 * mock echoing back whatever the test configured.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ApprovalGroupStatus, SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { ProjectAccessService } from './project-access.service'
import { projectFinanceSettings, projects, transactions } from '../database/schema'
import { resolveSeniorShare } from '../finance/senior-share-resolver'
import { makeProposeInTxStub } from '../approvals/__test-helpers__/approvals-stub'
import { lockUserRowFirst, lockUserRowsFirst } from '../common/lock-order'
import { buildProjectsService } from './__test-helpers__/build-projects-service'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
vi.mock('../common/lock-order')

const adminUser: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'a@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const seniorUser: SessionUser = {
  id: 'senior-1',
  role: 'SENIOR',
  displayName: 'Senior One',
  email: 's@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

interface ProjectRow {
  id: string
  name: string
  companyName: string
  domain: string
  logoDocumentId: string | null
  logoExternalUrl: string | null
  startDate: Date
  seniorId: string
  rate: number
  currency: string
  seniorSharePercentOverride: number | null
  pendingSeniorSharePercentOverride: number | null
  dropSharePercentOverride: number | null
  drop: { id: string; dropSharePercent: number | null } | null
  techStack: string | null
  teamSize: string | null
  benefits: string | null
  paymentType: string | null
  salaryReview: string | null
  corpTech: string | null
  notesGeneral: string | null
  status: string
  archivedAt: Date | null
  createdAt: Date
  updatedAt: Date
  senior: { id: string; displayName: string; seniorSharePercent: number; role?: string } | null
  members: unknown[]
}

/**
 * `tx` is a DISTINCT object from `db.db` — its `update`/`select` are their
 * OWN spies, never called by anything running OUTSIDE
 * `db.db.transaction(cb)`. This is what makes "the swap happened via tx"
 * (AC3 — one atomic operation) an assertion the test can actually make,
 * rather than trusting that the code merely COULD be atomic.
 */
// task-648-fix-round-1 (AC9 mutation-gate gap-fill). `teamMembers.findMany`
// defaults to `[]` below (no team override — the common case). A test that
// needs `loadPendingSeniorShare`'s `effectivePercentAfterApproval` to
// resolve via the TEAM level (not USER_DEFAULT) passes a row here instead.
function buildHarness(
  overrides: Partial<ProjectRow> = {},
  teamMembershipRows: Array<{
    userId: string
    team: { id: string; seniorSharePercentOverride: number | null; archivedAt: Date | null }
  }> = [],
) {
  const projectRow: ProjectRow = {
    id: 'proj-1',
    name: 'Acme Project',
    companyName: 'Acme Corp',
    domain: 'Other',
    logoDocumentId: null,
    logoExternalUrl: null,
    startDate: new Date('2026-01-01'),
    seniorId: 'senior-1',
    rate: 4000,
    currency: 'USDT',
    seniorSharePercentOverride: null,
    pendingSeniorSharePercentOverride: 40,
    dropSharePercentOverride: null,
    drop: null,
    techStack: null,
    teamSize: null,
    benefits: null,
    paymentType: null,
    salaryReview: null,
    corpTech: null,
    notesGeneral: null,
    status: 'ACTIVE',
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    senior: { id: 'senior-1', displayName: 'Senior One', seniorSharePercent: 26 },
    members: [],
    ...overrides,
  }
  const financeRows: Array<{ projectId: string; seniorSharePercentOverride: number | null }> = []
  const transactionRows = [
    {
      id: 'tx-historic-1',
      projectId: 'proj-1',
      type: 'SENIOR_INCOME',
      seniorSharePercent: 26,
      seniorSharePercentSource: 'USER_DEFAULT',
    },
  ]

  const txUpdateCalls: Array<{ table: unknown; values: Record<string, unknown> }> = []
  const topLevelUpdateCalls: Array<{ table: unknown }> = []

  // task-648-fix-round-3 (SR-M-8 / CR-H-4): ordered log of the two lock
  // families each transaction on this half touches (`projects` rows vs
  // `approvals` rows) — the twin of `users.pending-share.spec.ts`'s array of
  // the same name. Round 2 left this half asserting only that `.for('update')`
  // HAPPENED, never in which order, so the ABBA inversion the cancel path
  // acquired that round was invisible to every test here.
  const lockOrder: string[] = []
  // PR #1623 fix round 3 (SR-M-3): the users row the transaction's FK writes reference, first.
  vi.mocked(lockUserRowFirst).mockImplementation(async (tx, userId) => {
    lockOrder.push(`users:key-share:${userId}${(tx as unknown) === txHandle ? '' : ':wrong-tx'}`)
  })

  vi.mocked(lockUserRowsFirst).mockImplementation(async (_tx, locks) =>
    [...locks].map(([id, strength]) => {
      lockOrder.push(`users:${strength}:${id}`)
      return { id, role: 'SENIOR' as const, archivedAt: null }
    }),
  )

  const makeUpdateChain = (
    log: Array<{ table: unknown; values?: Record<string, unknown> }>,
    isTx: boolean,
  ) => ({
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          log.push({ table, values })
          // task-648-fix-round-3 (SR-M-8 / CR-H-4): a write to `projects` takes
          // a row lock exactly like the `SELECT … FOR UPDATE` above does, so it
          // belongs in the same ordered log — otherwise a path whose ONLY
          // `projects` lock is the write (propose, reject) has nothing to
          // compare against `approvals`.
          if (isTx && table === projects) lockOrder.push('projects:update')
          if (table === projects) Object.assign(projectRow, values)
          if (table === projectFinanceSettings) {
            if (financeRows[0]) Object.assign(financeRows[0], values)
            else
              financeRows.push({ projectId: 'proj-1', seniorSharePercentOverride: null, ...values })
          }
          if (!isTx) topLevelUpdateCalls.push({ table })
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => {
        log.push({ table, values })
        if (table === projectFinanceSettings) {
          financeRows.push({ projectId: 'proj-1', seniorSharePercentOverride: null, ...values })
        }
      },
    }),
  })

  // task-pending-share follow-up (AC9 gap-fill): records the mode string
  // passed to `.for(...)` on the row-lock select inside approve/reject, so a
  // test can assert it is really `'update'` (a mutant that swaps it for `""`
  // is otherwise unobservable — the mock chain doesn't care what string it's
  // handed).
  const selectForCalls: unknown[] = []
  // `undefined` = default behavior (return the live projectRow); an explicit
  // array (incl. `[]`) overrides it — lets a test simulate "row vanished
  // between the approval check and the lock" without a second harness shape.
  let selectForUpdateOverride: ProjectRow[] | undefined
  const txHandle = {
    ...makeUpdateChain(txUpdateCalls, true),
    // Without a lock it is the HR's scope read: his teams, then their people (the senior is one).
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: async () => [{ userId: projectRow.seniorId, role: 'SENIOR' }],
        }),
        where: () =>
          Object.assign(Promise.resolve([{ teamId: 'team-1' }]), {
            for: (mode: unknown) => {
              selectForCalls.push(mode)
              lockOrder.push(`projects:for-${String(mode).replaceAll(' ', '-')}`)
              const rows = (selectForUpdateOverride ?? [projectRow]).map((r) => ({ ...r }))
              return Object.assign(Promise.resolve(rows), { limit: async () => rows })
            },
          }),
      }),
    }),
    query: {
      projectFinanceSettings: {
        findFirst: async () => (financeRows[0] ? { ...financeRows[0] } : null),
      },
    },
  }

  const db = {
    db: {
      query: {
        projects: { findFirst: async () => ({ ...projectRow }) },
        projectFinanceSettings: {
          findFirst: async () => (financeRows[0] ? { ...financeRows[0] } : null),
        },
        // `findOne`'s `computeEffectiveTeam` reads this directly (no
        // try/catch there, unlike `loadTeamOverridesBySenior`'s
        // `teamMembers.findMany`) — "senior has no team" is both the safe
        // default and the common case for these fixtures.
        teamMembers: {
          findFirst: async () => undefined,
          findMany: async () => teamMembershipRows,
        },
      },
      ...makeUpdateChain([], false),
      transaction: vi.fn(async <T>(fn: (tx: typeof txHandle) => Promise<T>): Promise<T> =>
        fn(txHandle),
      ),
    },
  }

  const projectAuditLogService = { record: vi.fn(async () => undefined) }
  const usersService = {}
  const approvals = {
    proposeInTx: vi.fn(async (tx: unknown, input: { approverUserIds: string[] }) => {
      lockOrder.push('approvals:proposeInTx')
      // QA-H-1 (круг 3): двойник отвечает тем же, чем Postgres, — строкой на
      // каждого подтверждающего; производитель берёт из неё идентификатор.
      return makeProposeInTxStub()(tx, input)
    }),
    approveInTx: vi.fn(async () => {
      lockOrder.push('approvals:approveInTx')
    }),
    rejectInTx: vi.fn(async () => {
      lockOrder.push('approvals:rejectInTx')
    }),
    getStatus: vi.fn(async (): Promise<ApprovalGroupStatus> => 'PENDING'),
    findOpenShare: vi.fn(async () => ({
      approvalId: 'approval-1',
      percent: projectRow.pendingSeniorSharePercentOverride,
    })),
    // task-648-fix-round-1 (SR-H-1): default succeeds, matching this
    // harness's own `getStatus: 'PENDING'` default (a live proposal exists
    // to cancel in most of this file's scenarios).
    cancelInTx: vi.fn(async () => {
      lockOrder.push('approvals:cancelInTx')
    }),
  }

  const service = buildProjectsService(db as never, {
    projectAuditLogService: projectAuditLogService as never,
    usersService: usersService as never,
    hrAccess: new HrAccessService(db as never),
    approvals: approvals as never,
  })

  return {
    service,
    projectRow,
    financeRows,
    transactionRows,
    approvals,
    auditRecord: projectAuditLogService.record,
    txUpdateCalls,
    topLevelUpdateCalls,
    txHandle,
    selectForCalls,
    lockOrder,
    setSelectForUpdateRows: (rows: ProjectRow[]) => {
      selectForUpdateOverride = rows
    },
  }
}

describe('ProjectsService — pending share AC2 (resolver returns previous value while pending)', () => {
  it('resolveSeniorShare, called with the LIVE column, is unaffected by a pending proposal', () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
    })
    // The real, untouched resolver — same call `mapProject` makes. Feeding
    // it the project's LIVE column (never the pending one) is the whole of
    // AC2: the resolver has no pending-awareness AT ALL, so as long as the
    // live column never moved, its output cannot have moved either.
    const result = resolveSeniorShare(
      { seniorSharePercentOverride: h.projectRow.seniorSharePercentOverride },
      { seniorSharePercent: h.projectRow.senior!.seniorSharePercent },
      [],
    )
    expect(result).toEqual({ value: 26, source: 'USER_DEFAULT' })
  })

  it('a previously-set override is still what the resolver returns, even with 40 pending', () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: 40,
    })
    const result = resolveSeniorShare(
      { seniorSharePercentOverride: h.projectRow.seniorSharePercentOverride },
      { seniorSharePercent: h.projectRow.senior!.seniorSharePercent },
      [],
    )
    expect(result).toEqual({ value: 30, source: 'PROJECT' })
  })
})

describe('ProjectsService.approveSeniorShareChange — AC3 (one atomic swap)', () => {
  it('swaps pending into active AND syncs the finance mirror inside the SAME transaction', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
    })
    await h.service.approveSeniorShareChange('proj-1', seniorUser)

    expect(h.projectRow.seniorSharePercentOverride).toBe(40)
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBeNull()
    // Both writes (projects + the finance mirror) happened via `tx`, never
    // via `db.db` directly — the atomicity proof. Deleting the
    // `db.db.transaction(...)` wrapper around `approveSeniorShareChange`
    // (verified by hand — see PR body) makes `topLevelUpdateCalls` non-empty
    // and this assertion fail.
    expect(h.txUpdateCalls.map((c) => c.table)).toEqual(
      expect.arrayContaining([projects, projectFinanceSettings]),
    )
    expect(h.topLevelUpdateCalls).toEqual([])
    // approveInTx was handed the SAME tx object the writes went through —
    // the other half of "one operation": the approval-row flip and the
    // share swap cannot observably disagree.
    expect(h.approvals.approveInTx).toHaveBeenCalledWith(h.txHandle, expect.anything())
  })

  it('clears the pending column even when the proposal was to CLEAR the override (null)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: null,
    })
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    expect(h.projectRow.seniorSharePercentOverride).toBeNull()
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBeNull()
  })
})

describe('ProjectsService.rejectSeniorShareChange — AC4 (reason required, active untouched)', () => {
  it('discards the pending value and leaves the active column untouched', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: 40,
    })
    await h.service.rejectSeniorShareChange('proj-1', 'Слишком высокий процент', seniorUser)
    expect(h.projectRow.seniorSharePercentOverride).toBe(30)
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBeNull()
    expect(h.approvals.rejectInTx).toHaveBeenCalledWith(
      h.txHandle,
      expect.objectContaining({
        subjectType: 'PROJECT_SENIOR_SHARE',
        subjectId: 'proj-1',
        approverUserId: 'senior-1',
        reason: 'Слишком высокий процент',
      }),
    )
  })

  it('never touches the finance mirror on reject (nothing became real)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: 40,
    })
    await h.service.rejectSeniorShareChange('proj-1', 'причина', seniorUser)
    expect(h.txUpdateCalls.some((c) => c.table === projectFinanceSettings)).toBe(false)
  })
})

describe('ProjectsService — AC6 (past transactions never recalculated)', () => {
  it('approving a share change does not touch the transactions table at all', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
    })
    const before = { ...h.transactionRows[0] }
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    // Nothing in approveSeniorShareChange ever references the `transactions`
    // table — asserted structurally (no update call against it) AND against
    // the fixture's own unchanged snapshot, so a future change that DID
    // start touching transactions would fail loudly here rather than
    // silently drift.
    expect(h.txUpdateCalls.some((c) => c.table === transactions)).toBe(false)
    expect(h.transactionRows[0]).toEqual(before)
  })
})

describe('ProjectsService — AC5 (team override applies immediately, no gate)', () => {
  it('resolveSeniorShare picks up a NEW team override the instant it is passed in — no pending concept exists at this level', () => {
    // No ProjectsService/ApprovalsService involvement at all: the TEAM level
    // is untouched by this task (task file's own "На каких уровнях" table),
    // and the resolver — which is ALSO untouched — has no branch that could
    // even express "team override pending". Proven directly against the
    // real function with a before/after team row, matching the task's own
    // wording ("смена командного значения меняет результат резолвера
    // немедленно").
    const before = resolveSeniorShare(
      { seniorSharePercentOverride: null },
      { seniorSharePercent: 26 },
      [{ seniorSharePercentOverride: null }],
    )
    expect(before).toEqual({ value: 26, source: 'USER_DEFAULT' })

    const after = resolveSeniorShare(
      { seniorSharePercentOverride: null },
      { seniorSharePercent: 26 },
      [{ seniorSharePercentOverride: 35 }],
    )
    expect(after).toEqual({ value: 35, source: 'TEAM' })
  })
})

// AC7 (re-propose supersedes the previous generation; both attempts stay in
// history with the rejection reason) is proven generically, subject-
// agnostically, by approvals.service.spec.ts's "propose() supersedes any
// live rows for the subject, then inserts one PENDING row per approver" and
// "sets status=REJECTED with the reason on the row, THEN supersedes every
// other live sibling" — `proposeSeniorShareChange` / `rejectSeniorShareChange`
// are thin callers of `proposeInTx` / `rejectInTx` (see the call-argument
// assertions in projects.service.spec.ts and above), so that foundation-
// level proof covers this subject type too. Not re-proven here to avoid
// re-deriving what a lower layer already guarantees.

describe('ProjectsService — notification seam (position 6 hand-off)', () => {
  it('notifyPendingSeniorShareProposed fires exactly once, with the proposed + previous percent, when update() opens a proposal', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: null,
    })
    const spy = vi.spyOn(
      (
        h.service as unknown as {
          shareChange: { notifyPendingSeniorShareProposed: (i: unknown) => void }
        }
      ).shareChange,
      'notifyPendingSeniorShareProposed',
    )
    await h.service.update('proj-1', { seniorSharePercentOverride: 30 }, adminUser)
    expect(spy).toHaveBeenCalledTimes(1)
    // task-notification-types-producers (позиция 6): шов заполнен и получил
    // `tx` первым аргументом — запись уведомления пишется в той же
    // транзакции, что и предложение. Название проекта передаётся сюда
    // вызывающим, у которого строка уже на руках.
    //
    // ORCH-3 (fix-round 7): `companyName` ('Acme Corp'), не `name` ('Acme
    // Project') — оба поля намеренно различаются в `projectRow` выше, чтобы
    // эта проверка ловила регресс на `project.name` (попап должен называть
    // проект тем же словом, что и экран «Ждут решения», copy r2 на #667).
    expect(spy).toHaveBeenCalledWith(h.txHandle, {
      subjectId: 'proj-1',
      approverUserId: 'senior-1',
      proposedPercent: 30,
      // The current percent that applies: no project override, so the senior's own 26.
      previousPercent: 26,
      // S5 H1 (item 193): effective-after-approval for the project override 30 —
      // PROJECT level wins over TEAM/default, so it equals the requested value.
      effectiveAfterApproval: { value: 30, source: 'PROJECT' },
      projectName: 'Acme Corp',
      // QA-H-1 (круг 3): идентификатор ОТКРЫВШЕЙСЯ строки согласования.
      approvalId: 'approval-1',
    })
  })

  it('a PATCH that renames the company too: the notification carries the new name', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: null })
    const { shareChange } = h.service as unknown as {
      shareChange: { notifyPendingSeniorShareProposed: (tx: unknown, i: unknown) => void }
    }
    const spy = vi.spyOn(shareChange, 'notifyPendingSeniorShareProposed')
    await h.service.update(
      'proj-1',
      { companyName: 'Acme Renamed', seniorSharePercentOverride: 30 },
      adminUser,
    )
    expect(spy).toHaveBeenCalledWith(
      h.txHandle,
      expect.objectContaining({ projectName: 'Acme Renamed' }),
    )
  })

  // Item 193: clearing the override falls back to the TEAM level (33), not the senior's default.
  it('sends the team override as the effective percent when update() proposes clearing the override', async () => {
    const h = buildHarness(
      { seniorSharePercentOverride: 55, pendingSeniorSharePercentOverride: null },
      [
        {
          userId: 'senior-1',
          team: { id: 'team-1', seniorSharePercentOverride: 33, archivedAt: null },
        },
      ],
    )
    const spy = vi.spyOn(
      (
        h.service as unknown as {
          shareChange: { notifyPendingSeniorShareProposed: (tx: unknown, i: unknown) => void }
        }
      ).shareChange,
      'notifyPendingSeniorShareProposed',
    )
    await h.service.update('proj-1', { seniorSharePercentOverride: null }, adminUser)
    expect(spy).toHaveBeenCalledWith(
      h.txHandle,
      expect.objectContaining({
        proposedPercent: null,
        previousPercent: 55,
        effectiveAfterApproval: { value: 33, source: 'TEAM' },
      }),
    )
  })

  it("clearing the override with no team override proposes the senior's own percent", async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 55,
      pendingSeniorSharePercentOverride: null,
    })
    const { shareChange } = h.service as unknown as {
      shareChange: { notifyPendingSeniorShareProposed: (tx: unknown, i: unknown) => void }
    }
    const spy = vi.spyOn(shareChange, 'notifyPendingSeniorShareProposed')
    await h.service.update('proj-1', { seniorSharePercentOverride: null }, adminUser)
    expect(spy).toHaveBeenCalledWith(
      h.txHandle,
      expect.objectContaining({ effectiveAfterApproval: { value: 26, source: 'USER_DEFAULT' } }),
    )
  })

  it.each([
    [20, 32],
    [20, null],
  ])(
    'an ADMIN senior is owed no cut: override %j → %j is announced as 0 before and after',
    async (active, requested) => {
      const h = buildHarness({
        senior: {
          id: 'senior-1',
          displayName: 'Senior One',
          seniorSharePercent: 26,
          role: 'ADMIN',
        },
        seniorSharePercentOverride: active,
        pendingSeniorSharePercentOverride: null,
      })
      const { shareChange } = h.service as unknown as {
        shareChange: { notifyPendingSeniorShareProposed: (tx: unknown, i: unknown) => void }
      }
      const spy = vi.spyOn(shareChange, 'notifyPendingSeniorShareProposed')
      await h.service.update('proj-1', { seniorSharePercentOverride: requested }, adminUser)
      expect(spy).toHaveBeenCalledWith(
        h.txHandle,
        expect.objectContaining({
          previousPercent: 0,
          effectiveAfterApproval: { value: 0, source: null },
        }),
      )
    },
  )

  it('a failed load of the team overrides: the stored override is announced, no percent after', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 55,
      pendingSeniorSharePercentOverride: null,
    })
    const { read, shareChange } = h.service as unknown as {
      read: { loadTeamOverridesBySenior: () => Promise<unknown> }
      shareChange: { notifyPendingSeniorShareProposed: (tx: unknown, i: unknown) => void }
    }
    vi.spyOn(read, 'loadTeamOverridesBySenior').mockResolvedValue(null)
    const spy = vi.spyOn(shareChange, 'notifyPendingSeniorShareProposed')
    await h.service.update('proj-1', { seniorSharePercentOverride: 30 }, adminUser)
    expect(spy).toHaveBeenCalledWith(
      h.txHandle,
      expect.objectContaining({ previousPercent: 55, effectiveAfterApproval: undefined }),
    )
  })

  it('does NOT fire when the request is a no-op (value unchanged)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: null,
    })
    const spy = vi.spyOn(
      (
        h.service as unknown as {
          shareChange: { notifyPendingSeniorShareProposed: (i: unknown) => void }
        }
      ).shareChange,
      'notifyPendingSeniorShareProposed',
    )
    await h.service.update('proj-1', { seniorSharePercentOverride: 30 }, adminUser)
    expect(spy).not.toHaveBeenCalled()
  })

  // task-648-fix-round-2 (SR-H-2). Round 1 turned "slider back to the active
  // value" into an implicit cancel. Round 2 revokes that: an implicit cancel
  // through a side effect is unreachable from the product on this surface
  // anyway (the form only sends `seniorSharePercentOverride` when it DIFFERS
  // from the active value, so the branch could never fire here), while on the
  // user half the same branch let an unrelated phone edit kill a live
  // proposal (SR-M-5 / QA-HIGH-3). Cancelling is EXPLICIT only now, via
  // `POST /projects/:id/senior-share/cancel` behind a named button.
  it('SR-H-2: requesting the ACTIVE value while a DIFFERENT value is pending leaves the proposal ALIVE (no implicit cancel)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: 70,
    })
    await h.service.update('proj-1', { seniorSharePercentOverride: 30 }, adminUser)
    expect(h.approvals.cancelInTx).not.toHaveBeenCalled()
    expect(h.approvals.proposeInTx).not.toHaveBeenCalled()
    // Both columns survive: the proposal still waits for its approver, and
    // the active override is untouched (AC2 — the money still resolves to 30).
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBe(70)
    expect(h.projectRow.seniorSharePercentOverride).toBe(30)
  })

  // task-648-fix-round-1 (SR-H-1, AC9 mutation-gate gap-fill round 2), kept
  // in round 2 for the SAME mutant it was written for: the propose gate's
  // `overrideEffective !== undefined` degenerating to always-true against a
  // PATCH that omits the field entirely — the routine "I changed something
  // else on this project, the share slider was never touched" request, with
  // a live pending proposal present.
  it('a PATCH that never mentions seniorSharePercentOverride leaves an open proposal untouched (overrideEffective genuinely undefined, not merely equal-to-active)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 30,
      pendingSeniorSharePercentOverride: 70,
    })
    await h.service.update('proj-1', { name: 'Renamed, share untouched' }, adminUser)
    expect(h.approvals.cancelInTx).not.toHaveBeenCalled()
    expect(h.approvals.proposeInTx).not.toHaveBeenCalled()
    // The pending proposal from BEFORE this call is still exactly there.
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBe(70)
  })

  it('previousPercent is the prior TRUTHY override, not null (?? vs && boundary, distinct from the audit-log one)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 25,
      pendingSeniorSharePercentOverride: null,
    })
    const spy = vi.spyOn(
      (
        h.service as unknown as {
          shareChange: { notifyPendingSeniorShareProposed: (i: unknown) => void }
        }
      ).shareChange,
      'notifyPendingSeniorShareProposed',
    )
    await h.service.update('proj-1', { seniorSharePercentOverride: 40 }, adminUser)
    expect(spy).toHaveBeenCalledWith(
      h.txHandle,
      expect.objectContaining({ proposedPercent: 40, previousPercent: 25 }),
    )
  })
})

// ---------------------------------------------------------------------------
// task-pending-share follow-up (AC9 mutation-gate gap-fill, 2026-09-03): the
// four describe blocks below close survivors the mutation gate found on the
// FULL diff that the blocks above did not reach — `findOne`'s JUNIOR-skip
// optimization, `loadPendingSeniorShare`'s own defensive branches, the
// impersonation/not-found guards on approve+reject, and the exact shape of
// the row-lock + audit-log calls approve makes.
// ---------------------------------------------------------------------------

describe('ProjectsService.findOne — pendingSeniorShare (JUNIOR skip-the-lookup)', () => {
  it('is populated for a non-JUNIOR viewer when a proposal is PENDING', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
    })
    const result = await h.service.findOne('proj-1', adminUser)
    expect(result.pendingSeniorShare).toEqual({
      percent: 40,
      // task-648-fix-round-1 (COPY-H-2/COPY-H-3): a concrete (non-null)
      // proposed value becomes the project override outright if approved —
      // no TEAM/USER_DEFAULT fallback needed, so this equals `percent`.
      effectivePercentAfterApproval: 40,
      approverId: 'senior-1',
      approverName: 'Senior One',
      approvalId: 'approval-1',
    })
  })

  it('is ALSO populated for the affected SENIOR themselves (assertAccess guarantees a SENIOR viewer here IS the project senior)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
    })
    const result = await h.service.findOne('proj-1', seniorUser)
    expect(result.pendingSeniorShare).toEqual({
      percent: 40,
      effectivePercentAfterApproval: 40,
      approverId: 'senior-1',
      approverName: 'Senior One',
      approvalId: 'approval-1',
    })
  })

  // task-648-fix-round-1 (COPY-H-2/COPY-H-3): the actual bug this fix
  // closes — a PROJECT-level proposal to CLEAR the override (`percent: null`)
  // must resolve `effectivePercentAfterApproval` via the SAME PROJECT →
  // TEAM → USER_DEFAULT resolver `effectiveSeniorSharePercent` uses, not
  // render "0%" (the old `percent ?? 0` client-side bug) nor the raw
  // `seniorSharePercentDefault` (which ignores the TEAM level — OOS-1, a
  // separate, out-of-scope bug). This harness's `teamMembers.findMany`
  // returns `[]` (no team override), so the resolver falls all the way
  // through to `senior.seniorSharePercent` (26 — see `seniorUser`/`adminUser`
  // fixtures' shared value and `buildHarness`'s default `senior` row).
  it('resolves effectivePercentAfterApproval to the USER_DEFAULT fallback (26) for a null (clear-override) proposal, never "0"', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 55,
      pendingSeniorSharePercentOverride: null,
    })
    const result = await h.service.findOne('proj-1', adminUser)
    expect(result.pendingSeniorShare).toEqual({
      percent: null,
      effectivePercentAfterApproval: 26,
      approverId: 'senior-1',
      approverName: 'Senior One',
      approvalId: 'approval-1',
    })
  })

  // task-648-fix-round-1 (AC9 mutation-gate gap-fill): the test above's
  // senior sits at the harness default (26) — the SAME number
  // `resolveSeniorShare`'s own `?? 26` fallback would produce even if
  // `{ seniorSharePercent: senior.seniorSharePercent }` were mutated to
  // `{}` (undefined ?? 26 === 26). A senior at a NON-default percent is
  // what makes passing the REAL value observably different from passing
  // nothing.
  it("resolves effectivePercentAfterApproval using the SENIOR's actual (non-default) percent, not the 26 fallback", async () => {
    const h = buildHarness({
      senior: { id: 'senior-1', displayName: 'Senior One', seniorSharePercent: 40 },
      seniorSharePercentOverride: 55,
      pendingSeniorSharePercentOverride: null,
    })
    const result = await h.service.findOne('proj-1', adminUser)
    expect(
      (result.pendingSeniorShare as { effectivePercentAfterApproval: number })
        .effectivePercentAfterApproval,
    ).toBe(40)
  })

  // task-648-fix-round-1 (AC9 mutation-gate gap-fill): with NO team
  // override (every other test in this file), `teamOverridesBySeniorId.get(
  // senior.id)` always resolves `undefined`, so its `?? []` fallback (and
  // the fallback array's own CONTENTS) never differs observably from a
  // mutated version — `resolveSeniorShare`'s `.filter(...)` step discards a
  // garbage array entry the same way it discards a real non-matching one.
  // A genuine team override is the one case where `.get(...)` returns a
  // REAL, non-empty array, which is what actually exercises the resolver's
  // TEAM level (not just its safety-net fallback).
  it('resolves effectivePercentAfterApproval via the TEAM level when the senior has exactly one active team override', async () => {
    const h = buildHarness(
      {
        seniorSharePercentOverride: 55,
        pendingSeniorSharePercentOverride: null,
      },
      [
        {
          userId: 'senior-1',
          team: { id: 'team-1', seniorSharePercentOverride: 33, archivedAt: null },
        },
      ],
    )
    const result = await h.service.findOne('proj-1', adminUser)
    expect(
      (result.pendingSeniorShare as { effectivePercentAfterApproval: number })
        .effectivePercentAfterApproval,
    ).toBe(33)
  })

  // task-648-fix-round-1 (QA-HIGH-1): accountant is the exact role QA caught
  // seeing this field (it has unconditional `assertAccess`, unlike HR/DROP
  // which need extra scope-membership mocking this harness does not set up —
  // those two are covered instead in `projects.service.spec.ts`, which
  // already has richer HR/DROP-access fixtures).

  it('skips the approvals.getStatus lookup entirely for a JUNIOR viewer (never just masks after the fact)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
      members: [{ userId: 'junior-1', leftAt: null }],
    })
    const juniorUser: SessionUser = {
      id: 'junior-1',
      role: 'JUNIOR',
      displayName: 'Junior One',
      email: 'j@x.com',
      avatarUrl: null,
      avatarDocumentId: null,
      seniorSharePercent: 26,
      locale: 'uk',
    }
    const result = await h.service.findOne('proj-1', juniorUser)
    expect(result.pendingSeniorShare).toBeNull()
    // The optimization itself (not just its visible effect): a mutant that
    // makes the JUNIOR branch fall through to the real lookup anyway would
    // still produce `null` here (mapProject's OWN masking catches it too),
    // so the round-trip-avoidance can only be proven by call count.
    expect(h.approvals.getStatus).not.toHaveBeenCalled()
  })
})

describe('ProjectsService — loadPendingSeniorShare defensive branches', () => {
  it('returns null when the project has no senior at all, even with getStatus mocked PENDING', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
      seniorId: undefined as unknown as string,
      senior: null,
    })
    const result = await h.service.findOne('proj-1', adminUser)
    expect(result.pendingSeniorShare).toBeNull()
  })

  it('returns null when a senior exists but the live status is not PENDING (e.g. NONE)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: 40,
    })
    h.approvals.getStatus.mockResolvedValueOnce('NONE')
    const result = await h.service.findOne('proj-1', adminUser)
    expect(result.pendingSeniorShare).toBeNull()
  })
})

describe('ProjectsService.approveSeniorShareChange — guards + exact call shapes', () => {
  it('refuses an impersonated session with the exact consent message', async () => {
    const h = buildHarness()
    await expect(
      h.service.approveSeniorShareChange('proj-1', { ...seniorUser, impersonatorId: 'admin-1' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SHARE_APPROVE_IMPERSONATION_FORBIDDEN' }),
    })
    expect(h.approvals.approveInTx).not.toHaveBeenCalled()
  })

  it('throws NotFoundException when the row-lock select finds nothing (row vanished)', async () => {
    const h = buildHarness()
    h.setSelectForUpdateRows([])
    await expect(h.service.approveSeniorShareChange('proj-1', seniorUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_NOT_FOUND' }),
    })
  })

  it('locks the row FOR UPDATE (not a plain select) before reading the pending value', async () => {
    const h = buildHarness()
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    expect(h.selectForCalls).toContain('update')
  })

  it('calls approveInTx with the exact subject shape', async () => {
    const h = buildHarness()
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    expect(h.approvals.approveInTx).toHaveBeenCalledWith(h.txHandle, {
      subjectType: 'PROJECT_SENIOR_SHARE',
      subjectId: 'proj-1',
      approverUserId: 'senior-1',
    })
  })

  it('audit-logs the real before/after — "before" is the prior TRUTHY override, not null (?? vs && boundary)', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 25,
      pendingSeniorSharePercentOverride: 40,
    })
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    expect(h.auditRecord).toHaveBeenCalledWith(
      {
        actorId: 'senior-1',
        targetId: 'proj-1',
        action: 'project_edited',
        changes: {
          seniorSharePercentOverride: { before: 25, after: 40 },
        },
      },
      h.txHandle,
    )
  })
})

describe('ProjectsService.approveSeniorShareChange — the ground is checked again on the locked rows', () => {
  const approver = (row: { role: SessionUser['role']; archivedAt: Date | null } | undefined) =>
    vi.mocked(lockUserRowsFirst).mockResolvedValue(row ? [{ id: 'senior-1', ...row }] : [])

  const expectRefused = async (h: ReturnType<typeof buildHarness>, code: string) => {
    await expect(h.service.approveSeniorShareChange('proj-1', seniorUser)).rejects.toMatchObject({
      status: 400,
      response: { code },
    })
    // Inside the transaction and after the approval, so the throw rolls that back.
    expect(h.approvals.approveInTx).toHaveBeenCalledOnce()
    expect(h.txUpdateCalls).toEqual([])
    expect(h.auditRecord).not.toHaveBeenCalled()
  }

  it('an archived project', async () => {
    await expectRefused(
      buildHarness({ archivedAt: new Date('2026-01-01') }),
      'PROJECT_ALREADY_ARCHIVED',
    )
  })

  it.each(['SENIOR', 'ADMIN'] as const)('an archived approver (%s)', async (role) => {
    const h = buildHarness()
    approver({ role, archivedAt: new Date('2026-01-01') })
    await expectRefused(h, 'ENTITLEMENT_TARGET_ARCHIVED')
  })

  it.each(['JUNIOR', 'HR', 'MANAGER', 'DROP'] as const)(
    'an approver who is a %s by now, whatever the session says',
    async (role) => {
      const h = buildHarness()
      approver({ role, archivedAt: null })
      await expectRefused(h, 'USER_NOT_SENIOR_OR_ADMIN')
    },
  )

  it('an approver who is gone', async () => {
    const h = buildHarness()
    approver(undefined)
    await expectRefused(h, 'USER_NOT_SENIOR_OR_ADMIN')
  })

  it('an ADMIN approver passes', async () => {
    const h = buildHarness()
    approver({ role: 'ADMIN', archivedAt: null })
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    expect(h.projectRow.seniorSharePercentOverride).toBe(40)
  })
})

describe('ProjectsService.rejectSeniorShareChange — impersonation guard', () => {
  it('refuses an impersonated session with the exact consent message', async () => {
    const h = buildHarness()
    await expect(
      h.service.rejectSeniorShareChange('proj-1', 'причина', {
        ...seniorUser,
        impersonatorId: 'admin-1',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SHARE_REJECT_IMPERSONATION_FORBIDDEN' }),
    })
    expect(h.approvals.rejectInTx).not.toHaveBeenCalled()
  })
})

// task-648-fix-round-1 (SR-H-1, AC9 mutation-gate gap-fill): NOTHING
// previously called `cancelSeniorShareChange` (public) or exercised
// `cancelSeniorShareChangeCore`'s actual DB effect at all — the mutation
// gate's own BlockStatement mutant (silencing the whole method body) went
// unnoticed because no test observed a difference between "cancel actually
// ran" and "cancel did nothing".
// ---------------------------------------------------------------------------
// task-648-fix-round-3 (SR-M-8 = CR-H-4). Round 2 fixed an ABBA inversion on
// the USER half by making every path there lock `users` before `approvals`,
// and justified it in writing with "the project half locks `approvals` first
// EVERYWHERE". That sentence stopped being true in the same round: the cancel
// path this branch introduced took `SELECT projects … FOR UPDATE` FIRST and
// only then `approvals.cancelInTx` — the mirror image of propose/approve/
// reject on the very same service. An ADMIN withdrawing a proposal while the
// senior confirms it could therefore deadlock (Postgres `40P01`, surfaced to
// the admin as a 500); the security reviewer reproduced exactly that on a
// scratch database.
//
// Nothing in this file could see it: the only lock assertion here was
// `selectForCalls).toContain('update')`, which is true of BOTH orders. These
// four tests assert the SEQUENCE with `toEqual` (the twin of
// `users.pending-share.spec.ts`'s SR-M-6 block), so the whole half is pinned,
// not just the path that was wrong.
//
// The invariant, stated once: on this half `approvals` is locked before the
// project row on every path. PR #1623 fix round 3 (SR-M-3) puts one more
// lock in front: the `users` row the transaction's later FK writes reference
// (audit `actor_id`, `project_finance_settings.updated_by`), `FOR KEY SHARE`,
// so the global order is users -> approvals -> projects. Propose takes the
// approver's row `FOR SHARE` (a role change or an archive waits for it); its approvals
// insert takes the operator's KEY SHARE before the project write already.
// ---------------------------------------------------------------------------
describe('ProjectsService — SR-M-8: uniform lock order (approvals → projects) on every path', () => {
  it('propose (update) touches approvals before writing the project row', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: null,
      pendingSeniorSharePercentOverride: null,
    })
    await h.service.update('proj-1', { seniorSharePercentOverride: 30 }, adminUser)
    expect(h.lockOrder).toEqual([
      // The edit, a transaction of its own.
      ...['projects:for-no-key-update', 'projects:update'],
      ...['users:share:senior-1', 'approvals:proposeInTx'],
      ...['projects:for-no-key-update', 'projects:update'],
    ])
  })

  it('approve locks approvals BEFORE the project row', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 26,
      pendingSeniorSharePercentOverride: 55,
    })
    await h.service.approveSeniorShareChange('proj-1', seniorUser)
    expect(h.lockOrder).toEqual([
      'users:share:senior-1',
      'approvals:approveInTx',
      'projects:for-update',
      'projects:update',
    ])
    // ...and the project lock is a real row LOCK, not a plain read. Order
    // alone would be satisfied by `.for('')`, which locks nothing and so
    // prevents nothing.
    expect(h.selectForCalls).toEqual(['update'])
  })

  it('reject locks approvals BEFORE the project row', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 26,
      pendingSeniorSharePercentOverride: 55,
    })
    await h.service.rejectSeniorShareChange('proj-1', 'Слишком много', seniorUser)
    expect(h.lockOrder).toEqual([
      'users:key-share:senior-1',
      'approvals:rejectInTx',
      'projects:update',
    ])
  })

  it('cancel locks approvals BEFORE the project row', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    await h.service.cancelSeniorShareChange('proj-1', adminUser)
    expect(h.lockOrder).toEqual([
      'users:key-share:admin-1',
      'approvals:cancelInTx',
      'projects:for-update',
      'projects:update',
    ])
    // Same reasoning as the approve twin above.
    expect(h.selectForCalls).toEqual(['update'])
  })

  it('cancel under impersonation locks the real operator row, the audit actor', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    await h.service.cancelSeniorShareChange('proj-1', {
      ...adminUser,
      impersonatorId: 'real-admin',
    })
    expect(h.lockOrder[0]).toBe('users:key-share:real-admin')
  })
})

// ---------------------------------------------------------------------------
// task-648-fix-round-3 (SR-L-4). `findOne` and `loadForResponse` both gate the
// pending-proposal lookup by role (ADMIN or the affected SENIOR — everyone
// else has the field masked by `mapProject` one line later). `update()`'s own
// tail did not: it resolved the proposal for every caller, including the
// accountant the propose-gate explicitly admits. Same defect SR-bm-3 fixed on
// `loadForResponse` in round 2, on the one response path that was missed.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// task-648-fix-round-3 (AC9 / SR-L-4). `mapProject` masks `pendingSeniorShare`
// for every role except ADMIN and the affected SENIOR — the allow-list half of
// the pair, the second line of defence behind the lookup gates. Nothing
// reached it: every path that hands `mapProject` a NON-null pending value has
// already gated the lookup by the same rule, so the mask only ever saw `null`
// and deleting it outright changed no test. Exercised directly here, through
// the same private-access cast this file already uses for the notify spy.
// ---------------------------------------------------------------------------
describe('ProjectsService.mapProject — the pending-share mask itself', () => {
  type MapProject = (
    project: unknown,
    teamOverrides: Map<string, unknown>,
    viewerRole: string | undefined,
    // merge of origin/main into PR #646: `mapProject` gained the two batched
    // maps of task-project-status-filter-ui (parameters 4 and 5, defaulted),
    // so the pending share is now the sixth positional argument.
    rejectionReasonByProjectId: Map<string, string> | undefined,
    pendingApproverIdsByProjectId: Map<string, Set<string>> | undefined,
    pending: unknown,
  ) => { pendingSeniorShare: unknown }

  const callMapProject = (viewerRole: string | undefined) => {
    const h = buildHarness({ seniorSharePercentOverride: 26 })
    const mapProject = (h.service as unknown as { mapProject: MapProject }).mapProject.bind(
      h.service,
    )
    const pending = {
      percent: 55,
      effectivePercentAfterApproval: 55,
      approverId: 'senior-1',
      approverName: 'Senior One',
    }
    return mapProject(h.projectRow, new Map(), viewerRole, undefined, undefined, pending)
  }

  it.each(['ADMIN', 'SENIOR'])('passes the value through for %s', (role) => {
    expect(callMapProject(role).pendingSeniorShare).not.toBeNull()
  })

  it.each(['HR', 'JUNIOR', 'DROP', undefined])(
    'masks it to null for %s, even when a live value is handed in',
    (role) => {
      expect(callMapProject(role).pendingSeniorShare).toBeNull()
    },
  )
})

describe('ProjectsService.update — SR-L-4: pending lookup gated by role, like findOne', () => {
  const hrUser: SessionUser = {
    id: 'hr-1',
    role: 'HR',
    displayName: 'HR',
    email: 'hr@x.com',
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
    locale: 'uk',
  }

  // HR can PATCH a project it manages but cannot see the pending share. The
  // HR scope check is stubbed (it is not what this test is about); `name`
  // opens no proposal, so a `getStatus` call could only come from the
  // unconditional tail lookup.
  it('does not ask approvals for a role that cannot see the field (HR)', async () => {
    const h = buildHarness({ seniorSharePercentOverride: 26 })
    const manage = vi
      .spyOn(ProjectAccessService.prototype, 'assertHrCanManageProject')
      .mockResolvedValue(undefined)
    const access = vi
      .spyOn(ProjectAccessService.prototype, 'assertAccess')
      .mockResolvedValue(undefined)
    try {
      await h.service.update('proj-1', { name: 'Renamed' }, hrUser)
      expect(h.approvals.getStatus).not.toHaveBeenCalled()
    } finally {
      manage.mockRestore()
      access.mockRestore()
    }
  })

  it('still asks for ADMIN, who can see it', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 26,
      pendingSeniorSharePercentOverride: 55,
    })
    await h.service.update('proj-1', { paymentType: 'USDT' }, adminUser)
    expect(h.approvals.getStatus).toHaveBeenCalledWith(
      'PROJECT_SENIOR_SHARE',
      'proj-1',
      expect.anything(),
    )
  })
})

describe('ProjectsService.cancelSeniorShareChange — RBAC + actual effect', () => {
  it('rejects a SENIOR caller (RBAC: only ADMIN may cancel a proposal they did not open)', async () => {
    const h = buildHarness()
    await expect(h.service.cancelSeniorShareChange('proj-1', seniorUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY' }),
    })
    expect(h.approvals.cancelInTx).not.toHaveBeenCalled()
  })

  it('ADMIN: calls approvals.cancelInTx with the exact subject, and clears pendingSeniorSharePercentOverride on the project row', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 26,
      pendingSeniorSharePercentOverride: 55,
    })
    await h.service.cancelSeniorShareChange('proj-1', adminUser)
    expect(h.approvals.cancelInTx).toHaveBeenCalledWith(
      h.txHandle,
      'PROJECT_SENIOR_SHARE',
      'proj-1',
      undefined,
    )
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBeNull()
    // The ACTIVE override is untouched — cancel withdraws the PROPOSAL,
    // never the value that is already live.
    expect(h.projectRow.seniorSharePercentOverride).toBe(26)
  })

  // task-648-fix-round-2 (SR-M-7 / CR-M-2). Withdrawing a proposal moved
  // `projects.pendingSeniorSharePercentOverride` and left no trace of WHO
  // did it, while `approveSeniorShareChange` on the same service already
  // recorded a `project_edited` entry. The project half has no `@AuditLog`
  // interceptor equivalent (that one diffs the `users` table), so the record
  // is written explicitly, inside the SAME transaction as the write.
  it('SR-M-7: records a project_edited audit entry naming the actor and the withdrawn value', async () => {
    const h = buildHarness({
      seniorSharePercentOverride: 26,
      pendingSeniorSharePercentOverride: 55,
    })
    await h.service.cancelSeniorShareChange('proj-1', adminUser)
    expect(h.auditRecord).toHaveBeenCalledWith(
      {
        actorId: adminUser.id,
        targetId: 'proj-1',
        action: 'project_edited',
        changes: {
          pendingSeniorSharePercentOverride: { before: 55, after: null },
        },
      },
      h.txHandle,
    )
  })

  it('SR-M-7: attributes the withdrawal to the REAL operator under impersonation, not the impersonated identity', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    await h.service.cancelSeniorShareChange('proj-1', {
      ...adminUser,
      impersonatorId: 'real-admin-9',
    })
    expect(h.auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'real-admin-9' }),
      h.txHandle,
    )
  })

  // task-648-fix-round-2 (SR-bm-3): the gate names TWO roles, and only one of
  // them was exercised — an assertion covering ADMIN alone leaves "or SENIOR"
  // free to be deleted. The SENIOR reaches `loadForResponse` through
  // approve/reject of their own share proposal (and through approve/rejectDraft
  // while a share proposal is separately live — that method's own comment).
  it('SR-bm-3: resolves it for the affected SENIOR too, not only for ADMIN', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    const result = await h.service.rejectSeniorShareChange('proj-1', 'Слишком мало', seniorUser)
    expect(h.approvals.getStatus).toHaveBeenCalledWith(
      'PROJECT_SENIOR_SHARE',
      'proj-1',
      expect.anything(),
    )
    expect((result as { pendingSeniorShare: unknown }).pendingSeniorShare).not.toBeNull()
  })

  it('SR-bm-3: still resolves it for ADMIN, who can', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    const result = await h.service.cancelSeniorShareChange('proj-1', adminUser)
    expect(h.approvals.getStatus).toHaveBeenCalledWith(
      'PROJECT_SENIOR_SHARE',
      'proj-1',
      expect.anything(),
    )
    // Asserted on the RESPONSE too, not only on the lookup: the gate's job is
    // to decide what the caller RECEIVES, and a gate stuck at "nobody" would
    // still satisfy a call-count assertion elsewhere in the suite.
    expect((result as { pendingSeniorShare: unknown }).pendingSeniorShare).not.toBeNull()
  })

  // task-648-fix-round-2 (SR-M-7 / AC9): the row lock and its not-found guard
  // are the first two statements of the cancel transaction, and nothing
  // reached them — every other cancel test has a project row present.
  // task-648-fix-round-3 (SR-M-8 / CR-H-4): the expectation below is INVERTED
  // relative to round 2. Round 2 read "cancelInTx was never called" as the
  // safety property; it was really just a restatement of the lock order that
  // caused the deadlock. With `approvals` locked first (as every other path on
  // this half already does), a project that vanished IS reached after
  // `cancelInTx` has run — and that is harmless, because the throw aborts the
  // whole transaction and the cancelled approval rolls back with it. What
  // must hold is the OUTCOME (nothing committed), not the call count.
  it('throws NotFoundException with the exact message when the project vanished before the lock', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    h.setSelectForUpdateRows([])
    await expect(h.service.cancelSeniorShareChange('proj-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_NOT_FOUND' }),
    })
    // `cancelInTx` ran inside the transaction that is now unwinding: the
    // approval row is NOT withdrawn in the database, because the throw
    // reaches `db.transaction`'s ROLLBACK. Asserted on the write that would
    // outlive a rollback if there were one — the pending column is untouched.
    expect(h.approvals.cancelInTx).toHaveBeenCalledOnce()
    expect(h.txUpdateCalls).toEqual([])
    expect(h.projectRow.pendingSeniorSharePercentOverride).toBe(40)
  })

  it('locks the project row FOR UPDATE before cancelling (not a plain select)', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    await h.service.cancelSeniorShareChange('proj-1', adminUser)
    expect(h.selectForCalls).toContain('update')
  })

  it('returns the reloaded project via mapProject (pendingSeniorShare is null in the response after cancel)', async () => {
    const h = buildHarness({ pendingSeniorSharePercentOverride: 40 })
    // The harness's `approvals.getStatus` defaults to 'PENDING' (most of
    // this file's scenarios need a live proposal); the REAL ApprovalsService
    // would report 'NONE' here once `cancelInTx` has actually superseded
    // the row — simulate that real state transition explicitly, rather
    // than letting the static default silently say something the real
    // system never would immediately after a successful cancel.
    h.approvals.getStatus.mockResolvedValue('NONE')
    const result = await h.service.cancelSeniorShareChange('proj-1', adminUser)
    expect((result as { pendingSeniorShare: unknown }).pendingSeniorShare).toBeNull()
  })
})
