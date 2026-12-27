import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import { waitUntilAllBlockedBy } from './__test-helpers__/real-locks'

/**
 * Manager-role plan PR 5c over the real app and a real DB (scratch only, DATABASE_URL inline):
 *
 * 1. Every writer stamps the 3 snapshot columns: the manual SALARY, the cron junior SALARY (and
 *    the override-conflict flag), the cron HR SALARY (empty), and each expense scope.
 * 2. A MANAGER never sees a GENERAL, MANAGER_SETTLEMENT or PROJECT expense, not even on his own
 *    project: list and detail. His own project income is the control row he does see.
 * 3. The row-level edit of the attribution is ADMIN only: ADMIN 200 + an audit row old -> new,
 *    MANAGER and every other role 403 with the row unchanged.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm5c \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-salary-expense-attribution.rbac.integration.spec.ts
 */

const NS = 'b2a1005c-005c'
const SENIOR_ID = nsId(NS, 0x10)
const JUNIOR_ID = nsId(NS, 0x11)
const JUNIOR_CONFLICT_ID = nsId(NS, 0x12)
const HR_ID = nsId(NS, 0x13)
const DROP_ID = nsId(NS, 0x14)
// Owner decision 2026-12-06: juniors with no monthlySalary and no single override amount.
const JUNIOR_NOSAL_DIFF_ID = nsId(NS, 0x15)
const JUNIOR_NOSAL_PARTIAL_ID = nsId(NS, 0x16)
const PROJECT_ID = nsId(NS, 0x20)
const PROJECT_B_ID = nsId(NS, 0x21)
const PROJECT_C_ID = nsId(NS, 0x22)
const INCOME_TX_ID = nsId(NS, 0x30)
// Far-future months: no live cron data collides, and cleanup is safe by month alone.
const MANUAL_MONTH = '2099-08'
const CRON_MONTH = '2099-07'
const MANAGER_PERCENT = 7
const RECEIPT = 'https://example.com/pm5c-receipt'

type TxRow = {
  manager_id: string | null
  manager_share_percent: number | null
  manager_share_percent_source: string | null
}

describe.skipIf(!hasDatabaseUrl())('PR 5c — salary and expense attribution over HTTP', () => {
  let app: ManagerDenyApp
  let hr: Session
  let senior: Session
  let junior: Session
  let drop: Session

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const snapshot = async (id: string) =>
    (
      await q<TxRow & { expense_scope: string | null; project_id: string | null }>(
        `SELECT manager_id, manager_share_percent, manager_share_percent_source, expense_scope, project_id
         FROM transactions WHERE id = $1`,
        [id],
      )
    )[0]

  const expenseIdByNote = async (note: string) =>
    (await q<{ id: string }>(`SELECT id FROM transactions WHERE notes = $1`, [note]))[0]?.id

  async function cleanup() {
    const scope = `created_by = $1 OR salary_month = ANY($2::text[]) OR receiver_id = ANY($3::uuid[])`
    const args = [
      app.admin.id,
      [MANUAL_MONTH, CRON_MONTH],
      [
        JUNIOR_ID,
        JUNIOR_CONFLICT_ID,
        HR_ID,
        SENIOR_ID,
        JUNIOR_NOSAL_DIFF_ID,
        JUNIOR_NOSAL_PARTIAL_ID,
      ],
    ]
    await q(
      `DELETE FROM transaction_audit_log WHERE target_id IN (SELECT id FROM transactions WHERE ${scope})`,
      args,
    )
    // The cron run books SALARY for every salaried seed user too; their TRANSACTION_ADDED
    // notifications (and queued e-mails, by cascade) must go with those rows, or the shared
    // outbox leaks into the next spec that drains it.
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION'
         AND subject_id IN (SELECT id FROM transactions WHERE ${scope})`,
      args,
    )
    await q(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [
      [
        JUNIOR_ID,
        JUNIOR_CONFLICT_ID,
        HR_ID,
        SENIOR_ID,
        DROP_ID,
        JUNIOR_NOSAL_DIFF_ID,
        JUNIOR_NOSAL_PARTIAL_ID,
        app.manager.id,
        app.admin.id,
      ],
    ])
    await q(`DELETE FROM transactions WHERE ${scope}`, args)
    await q(`DELETE FROM salary_month_initializations WHERE salary_month = ANY($1::text[])`, [
      [MANUAL_MONTH, CRON_MONTH],
    ])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [
      [PROJECT_ID, PROJECT_B_ID, PROJECT_C_ID],
    ])
    await q(`DELETE FROM project_finance_settings WHERE project_id = ANY($1::uuid[])`, [
      [PROJECT_ID, PROJECT_B_ID, PROJECT_C_ID],
    ])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [
      [PROJECT_ID, PROJECT_B_ID, PROJECT_C_ID],
    ])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [
        JUNIOR_ID,
        JUNIOR_CONFLICT_ID,
        HR_ID,
        SENIOR_ID,
        DROP_ID,
        JUNIOR_NOSAL_DIFF_ID,
        JUNIOR_NOSAL_PARTIAL_ID,
      ],
    ])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    hr = { id: HR_ID, email: `hr-${NS}@pm5c.spec`, role: 'HR' }
    senior = { id: SENIOR_ID, email: `senior-${NS}@pm5c.spec`, role: 'SENIOR' }
    junior = { id: JUNIOR_ID, email: `junior-${NS}@pm5c.spec`, role: 'JUNIOR' }
    drop = { id: DROP_ID, email: `drop-${NS}@pm5c.spec`, role: 'DROP' }
    const conflictJunior = `junior2-${NS}@pm5c.spec`
    for (const [id, email, role, salary] of [
      [SENIOR_ID, senior.email, 'SENIOR', null],
      [JUNIOR_ID, junior.email, 'JUNIOR', '1000'],
      [JUNIOR_CONFLICT_ID, conflictJunior, 'JUNIOR', '1100'],
      [HR_ID, hr.email, 'HR', '500'],
      [DROP_ID, drop.email, 'DROP', null],
      [JUNIOR_NOSAL_DIFF_ID, `junior3-${NS}@pm5c.spec`, 'JUNIOR', null],
      [JUNIOR_NOSAL_PARTIAL_ID, `junior4-${NS}@pm5c.spec`, 'JUNIOR', null],
    ] as const) {
      await q(
        `INSERT INTO users (id, email, display_name, role, monthly_salary)
         VALUES ($1, $2, $3, $4::role, $5)`,
        [id, email, `PM5c spec ${role}`, role, salary],
      )
    }
    await q(`UPDATE users SET manager_share_percent = $2 WHERE id = $1`, [
      app.manager.id,
      MANAGER_PERCENT,
    ])
    // Three ACTIVE projects of the same manager: differing junior overrides, and one with none.
    for (const [id, override] of [
      [PROJECT_ID, '900'],
      [PROJECT_B_ID, '950'],
      [PROJECT_C_ID, null],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'PM5c Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `PM5c project ${id.slice(-2)}`, SENIOR_ID, app.manager.id],
      )
      await q(
        `INSERT INTO project_finance_settings (project_id, junior_salary_override) VALUES ($1, $2)`,
        [id, override],
      )
    }
    // JUNIOR: one project (agreeing overrides). JUNIOR_CONFLICT: both (overrides differ).
    await q(
      `INSERT INTO project_members (project_id, user_id) VALUES ($1, $2), ($1, $3), ($4, $3)`,
      [PROJECT_ID, JUNIOR_ID, JUNIOR_CONFLICT_ID, PROJECT_B_ID],
    )
    // No monthlySalary: NOSAL_DIFF on two projects with differing overrides, NOSAL_PARTIAL on
    // one project with an override and one without.
    await q(
      `INSERT INTO project_members (project_id, user_id) VALUES ($1, $2), ($3, $2), ($1, $4), ($5, $4)`,
      [PROJECT_ID, JUNIOR_NOSAL_DIFF_ID, PROJECT_B_ID, JUNIOR_NOSAL_PARTIAL_ID, PROJECT_C_ID],
    )
    await q(
      // PR 7a: a MANAGER reads money by the row's manager snapshot, which the income writer stamps.
      `INSERT INTO transactions (id, type, status, amount, tx_date, period_month, created_by, receiver_id, project_id, manager_id)
       VALUES ($1, 'SENIOR_INCOME', 'VALIDATED', 100, now(), to_char(now() AT TIME ZONE 'Europe/Kyiv', 'YYYY-MM'), $2, $2, $3, $4)`,
      [INCOME_TX_ID, SENIOR_ID, PROJECT_ID, app.manager.id],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  it('manual SALARY of a junior: his single manager at the user default', async () => {
    const res = await app.call(app.admin, 'POST', '/api/transactions/salary', {
      receiverId: JUNIOR_ID,
      amount: 1000,
      salaryMonth: MANUAL_MONTH,
      idempotencyKey: randomUUID(),
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const [row] = await q<TxRow>(
      `SELECT manager_id, manager_share_percent, manager_share_percent_source
       FROM transactions WHERE type = 'SALARY' AND receiver_id = $1 AND salary_month = $2`,
      [JUNIOR_ID, MANUAL_MONTH],
    )
    expect(row).toEqual({
      manager_id: app.manager.id,
      manager_share_percent: MANAGER_PERCENT,
      manager_share_percent_source: 'USER_DEFAULT',
    })
  })

  it('cron SALARY: junior snapshot, override conflict flagged at monthlySalary, HR empty', async () => {
    // The booted app is the compiled API: its provider token is the compiled class.
    const { SalaryPaymentService } = requireCompiled<{
      SalaryPaymentService: abstract new (...a: never[]) => {
        createMonthlySalaries(month: string): Promise<void>
      }
    }>('finance/salary-payment.service')
    await app.get(SalaryPaymentService).createMonthlySalaries(CRON_MONTH)
    const rows = await q<
      TxRow & { receiver_id: string; amount: string; salary_override_conflict: boolean | null }
    >(
      `SELECT receiver_id, amount, salary_override_conflict, manager_id, manager_share_percent,
              manager_share_percent_source
       FROM transactions
       WHERE type = 'SALARY' AND salary_month = $1 AND receiver_id = ANY($2::uuid[])`,
      [CRON_MONTH, [JUNIOR_ID, JUNIOR_CONFLICT_ID, HR_ID]],
    )
    const by = (id: string) => rows.find((r) => r.receiver_id === id)
    const managed = {
      manager_id: app.manager.id,
      manager_share_percent: MANAGER_PERCENT,
      manager_share_percent_source: 'USER_DEFAULT',
    }
    expect(by(JUNIOR_ID)).toEqual({
      receiver_id: JUNIOR_ID,
      amount: '900.000000',
      salary_override_conflict: false,
      ...managed,
    })
    expect(by(JUNIOR_CONFLICT_ID)).toEqual({
      receiver_id: JUNIOR_CONFLICT_ID,
      amount: '1100.000000',
      salary_override_conflict: true,
      ...managed,
    })
    expect(by(HR_ID)).toEqual({
      receiver_id: HR_ID,
      amount: '500.000000',
      salary_override_conflict: null,
      manager_id: null,
      manager_share_percent: null,
      manager_share_percent_source: null,
    })
  })

  it('a junior with no resolvable salary: no SALARY row, listed in the gap with the reason', async () => {
    // Owner decision 2026-12-06: no guessed amount, and the junior stays visible in the gap.
    // Runs after the cron test above, which booked CRON_MONTH for everyone else.
    const nosal = [JUNIOR_NOSAL_DIFF_ID, JUNIOR_NOSAL_PARTIAL_ID]
    expect(
      await q(
        `SELECT id FROM transactions
         WHERE type = 'SALARY' AND salary_month = $1 AND receiver_id = ANY($2::uuid[])`,
        [CRON_MONTH, nosal],
      ),
    ).toEqual([])
    const res = await app.call(
      app.admin,
      'GET',
      `/api/finance/salary-month-gap?month=${CRON_MONTH}`,
    )
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const missing = (res.body as { missing: Array<Record<string, unknown>> }).missing
    for (const userId of nosal) {
      expect(missing.find((m) => m.userId === userId)).toMatchObject({
        role: 'JUNIOR',
        expectedAmount: null,
        reason: 'MISSING_MONTHLY_SALARY',
      })
    }
    // the accrued juniors are not in the gap
    expect(
      missing.filter((m) => m.userId === JUNIOR_ID || m.userId === JUNIOR_CONFLICT_ID),
    ).toEqual([])
  })

  it('each expense scope writes its own snapshot', async () => {
    const post = (note: string, extra: Record<string, unknown>) =>
      app.call(app.admin, 'POST', '/api/transactions/expense', {
        idempotencyKey: randomUUID(),
        amount: 10,
        currency: 'USD',
        category: 'pm5c',
        notes: note,
        receiptExternalUrl: RECEIPT,
        expenseCategory: 'TAX',
        ...extra,
      })
    for (const [note, extra] of [
      ['pm5c-general', {}],
      ['pm5c-project', { expenseScope: 'PROJECT', projectId: PROJECT_ID }],
      ['pm5c-settlement', { expenseScope: 'MANAGER_SETTLEMENT', managerId: app.manager.id }],
    ] as const) {
      const res = await post(note, extra)
      expect(res.status, `${note}: ${JSON.stringify(res.body)}`).toBe(201)
    }

    expect(await snapshot((await expenseIdByNote('pm5c-general'))!)).toEqual({
      manager_id: null,
      manager_share_percent: null,
      manager_share_percent_source: null,
      expense_scope: 'GENERAL',
      project_id: null,
    })
    // The project carries no override and no team: the manager's user default.
    expect(await snapshot((await expenseIdByNote('pm5c-project'))!)).toEqual({
      manager_id: app.manager.id,
      manager_share_percent: MANAGER_PERCENT,
      manager_share_percent_source: 'USER_DEFAULT',
      expense_scope: 'PROJECT',
      project_id: PROJECT_ID,
    })
    expect(await snapshot((await expenseIdByNote('pm5c-settlement'))!)).toEqual({
      manager_id: app.manager.id,
      manager_share_percent: MANAGER_PERCENT,
      manager_share_percent_source: 'USER_DEFAULT',
      expense_scope: 'MANAGER_SETTLEMENT',
      project_id: null,
    })
  })

  // PR 7a (AC 4) supersedes the PR 5c "no expense at all" rule: an expense carrying his snapshot
  // (scope PROJECT or MANAGER_SETTLEMENT) is part of his money and reaches him stripped; a GENERAL
  // expense never does.
  it('a MANAGER sees his project income and his snapshot expenses stripped, never a GENERAL expense (list and detail)', async () => {
    const [generalId, projectId, settlementId] = await Promise.all(
      ['pm5c-general', 'pm5c-project', 'pm5c-settlement'].map(expenseIdByNote),
    )
    expect([generalId, projectId, settlementId].every(Boolean)).toBe(true)
    const rows = (r: { body: unknown }) =>
      r.body as Array<{ id: string; expenseCategory: string | null }>

    const list = await app.call(app.manager, 'GET', '/api/transactions')
    expect(list.status).toBe(200)
    // control: the list is not empty for a reason unrelated to the scope
    expect(rows(list).map((t) => t.id)).toContain(INCOME_TX_ID)
    expect(rows(list).map((t) => t.id)).not.toContain(generalId)
    for (const id of [projectId, settlementId]) {
      const row = rows(list).find((t) => t.id === id)
      expect(row, id!).toBeDefined()
      expect(row!.expenseCategory).toBeNull()
    }

    expect(
      deniedReason(await app.call(app.manager, 'GET', `/api/transactions/${generalId}`)),
    ).toBeNull()
    for (const id of [projectId, settlementId]) {
      const detail = await app.call(app.manager, 'GET', `/api/transactions/${id}`)
      expect(detail.status).toBe(200)
      expect((detail.body as { expenseCategory: string | null }).expenseCategory).toBeNull()
    }
    for (const id of [generalId, projectId, settlementId]) {
      // ADMIN control: the row exists and carries the ADMIN-only classification
      const admin = await app.call(app.admin, 'GET', `/api/transactions/${id}`)
      expect(admin.status).toBe(200)
      expect((admin.body as { expenseCategory: string }).expenseCategory).toBe('TAX')
    }
  })

  it('row edit: ADMIN 200 with an audit row old -> new; MANAGER and other roles 403', async () => {
    const [salary] = await q<{ id: string }>(
      `SELECT id FROM transactions WHERE type = 'SALARY' AND receiver_id = $1 AND salary_month = $2`,
      [JUNIOR_ID, MANUAL_MONTH],
    )
    const url = `/api/transactions/${salary!.id}/manager-attribution`
    const body = { managerId: app.otherManager.id, managerSharePercent: 12 }

    for (const who of [app.manager, hr, senior, junior, drop]) {
      const res = await app.call(who, 'PATCH', url, body)
      expect(res.status, `${who.role}: ${JSON.stringify(res.body)}`).toBe(403)
    }
    // ACCOUNTANT left the DB role enum (PR 1d), and the JWT guard re-hydrates the role from
    // `users`, so no HTTP session can carry it. A stale session that reaches the service body
    // is refused there, against the real row.
    const { TransactionManagerAttributionService } = requireCompiled<{
      TransactionManagerAttributionService: abstract new (...a: never[]) => {
        setAttribution(actor: Session, id: string, body: unknown): Promise<unknown>
      }
    }>('finance/transaction-manager-attribution.service')
    await expect(
      app
        .get(TransactionManagerAttributionService)
        .setAttribution({ ...senior, role: 'ACCOUNTANT' as Session['role'] }, salary!.id, body),
    ).rejects.toMatchObject({
      response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE', statusCode: 403 },
    })
    // the onboarded MANAGER is refused by the role gate itself, not by onboarding
    expect(deniedReason(await app.call(app.manager, 'PATCH', url, body))).toBeNull()
    expect(await snapshot(salary!.id)).toMatchObject({ manager_id: app.manager.id })
    expect(
      await q(
        `SELECT 1 FROM transaction_audit_log
         WHERE target_id = $1 AND action = 'MANAGER_ATTRIBUTION_CHANGE'`,
        [salary!.id],
      ),
    ).toEqual([])

    const res = await app.call(app.admin, 'PATCH', url, body)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toEqual({
      id: salary!.id,
      managerId: app.otherManager.id,
      managerSharePercent: 12,
      managerSharePercentSource: 'ADMIN',
    })
    expect(await snapshot(salary!.id)).toMatchObject({
      manager_id: app.otherManager.id,
      manager_share_percent: 12,
      manager_share_percent_source: 'ADMIN',
    })
    const audit = await q<{ actor_id: string; action: string; metadata: unknown }>(
      `SELECT actor_id, action, metadata FROM transaction_audit_log
       WHERE target_id = $1 AND action = 'MANAGER_ATTRIBUTION_CHANGE'`,
      [salary!.id],
    )
    expect(audit).toEqual([
      {
        actor_id: app.admin.id,
        action: 'MANAGER_ATTRIBUTION_CHANGE',
        metadata: {
          managerShare: {
            before: {
              managerId: app.manager.id,
              managerSharePercent: MANAGER_PERCENT,
              managerSharePercentSource: 'USER_DEFAULT',
            },
            after: {
              managerId: app.otherManager.id,
              managerSharePercent: 12,
              managerSharePercentSource: 'ADMIN',
            },
          },
        },
      },
    ])
  })

  it('row edit: waits for an archive of the new manager that is under way, then refuses him', async () => {
    const [salary] = await q<{ id: string }>(
      `SELECT id FROM transactions WHERE type = 'SALARY' AND receiver_id = $1 AND salary_month = $2`,
      [JUNIOR_ID, MANUAL_MONTH],
    )
    const before = await snapshot(salary!.id)
    const rival = await app.pool.connect()
    try {
      await rival.query('BEGIN')
      await rival.query('UPDATE users SET archived_at = now() WHERE id = $1', [app.otherManager.id])
      const edit = app.call(
        app.admin,
        'PATCH',
        `/api/transactions/${salary!.id}/manager-attribution`,
        { managerId: app.otherManager.id, managerSharePercent: 34 },
      )
      await waitUntilAllBlockedBy(app.pool, rival, [edit])
      await rival.query('COMMIT')
      const res = await edit
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(res.body).toMatchObject({ code: 'MANAGER_ASSIGN_NOT_A_MANAGER' })
      expect(await snapshot(salary!.id)).toEqual(before)
    } finally {
      await rival.query('ROLLBACK')
      rival.release()
      await q('UPDATE users SET archived_at = NULL WHERE id = $1', [app.otherManager.id])
    }
  })
})
