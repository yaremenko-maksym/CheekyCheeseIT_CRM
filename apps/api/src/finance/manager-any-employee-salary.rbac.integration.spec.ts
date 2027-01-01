import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { kyivDayOf } from '@crm/shared'
import { hasDatabaseUrl } from '../test/require-real-db'
import { requireCompiled } from '../test/__test-helpers__/compiled-api'
import {
  ABSENT_ID,
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Owner 2026-12-20: a MANAGER records and pays the salary of any active JUNIOR or HR but himself,
 * whatever the person's projects and the row's snapshot. Real guard chain, real DB: the allowed and
 * refused receivers of both writes, the races between the gate and the write, the recipient list,
 * the parts he sees before he pays, and whose account a payment moves.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_<scratch> \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-any-employee-salary.rbac.integration.spec.ts
 */

const NS = 'c5e20001-1220'
const JUNIOR_FREE = nsId(NS, 0x10) // no project at all
const JUNIOR_MINE = nsId(NS, 0x11) // active member of PROJECT_MINE
const JUNIOR_OTHER = nsId(NS, 0x12) // active member of PROJECT_OTHER (another manager's)
const JUNIOR_GONE = nsId(NS, 0x13) // an archived JUNIOR
const HR = nsId(NS, 0x14)
const SENIOR = nsId(NS, 0x15)
const DROP = nsId(NS, 0x16)
const HR_GONE = nsId(NS, 0x17) // an archived HR
const RACER = nsId(NS, 0x18) // archived, or given another role, in the middle of a write
const STAFF = [
  [JUNIOR_FREE, 'JUNIOR'],
  [JUNIOR_MINE, 'JUNIOR'],
  [JUNIOR_OTHER, 'JUNIOR'],
  [JUNIOR_GONE, 'JUNIOR'],
  [HR, 'HR'],
  [SENIOR, 'SENIOR'],
  [DROP, 'DROP'],
  [HR_GONE, 'HR'],
  [RACER, 'JUNIOR'],
] as const
const STAFF_IDS = STAFF.map(([id]) => id)
const PROJECT_MINE = nsId(NS, 0x20)
const PROJECT_OTHER = nsId(NS, 0x21)
const PROJECT_ARCHIVED = nsId(NS, 0x22)
const PROJECTS = [PROJECT_MINE, PROJECT_OTHER, PROJECT_ARCHIVED]
const POST_CUTOFF = '2026-12'
const LEGACY = '2026-11'
const RECEIPT = 'https://example.com/any-employee-salary-receipt'
const FOREIGN_RECEIPT = 'https://example.com/any-employee-salary-foreign-receipt'
const OUT_OF_SCOPE = 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'

const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code
const idOf = (res: { body: unknown }) => (res.body as { id: string }).id
/** The business day `n` days before today (Kyiv), so the dates stay inside a MANAGER's window. */
const daysAgo = (n: number) =>
  new Date(Date.parse(kyivDayOf(new Date())) - n * 86_400_000).toISOString().slice(0, 10)
type ListRow = {
  id: string
  status: string
  receiverName: string | null
  receiptExternalUrl: string | null
}

let app: ManagerDenyApp

const PAYERS = [
  ['MANAGER', () => app.manager],
  ['ADMIN', () => app.admin],
] as const

/** The refused receivers of both writes. Thunks: the sessions exist only after `beforeAll`. */
type ReceiverCase = [label: string, receiver: () => string]
const REFUSED_RECEIVERS: ReceiverCase[] = [
  ['a SENIOR', () => SENIOR],
  ['a DROP', () => DROP],
  ['an ADMIN', () => app.admin.id],
  ['himself', () => app.manager.id],
  ['another MANAGER', () => app.otherManager.id],
]

describe.skipIf(!hasDatabaseUrl())('MANAGER pays any junior or HR over HTTP', () => {
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  /** The whole row, so a refusal that touched any column is caught. */
  const fullRow = async (id: string) =>
    (
      await q<{ row: unknown }>(`SELECT row_to_json(t) AS row FROM transactions t WHERE id = $1`, [
        id,
      ])
    )[0]?.row
  const countOf = async (sql: string, params: unknown[]) =>
    (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params))[0]?.n
  const journalCount = (id: string) => countOf('transaction_audit_log WHERE target_id = $1', [id])
  const salaryRow = async (id: string) =>
    (
      await q<{
        status: string
        sender_id: string | null
        manager_id: string | null
        created_by: string
      }>(`SELECT status, sender_id, manager_id, created_by FROM transactions WHERE id = $1`, [id])
    )[0]

  async function cleanup() {
    const receivers = [...STAFF_IDS, app.admin.id, app.manager.id, app.otherManager.id]
    const txs = `SELECT id FROM transactions WHERE receiver_id = ANY($1::uuid[])`
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [receivers])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [receivers])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [receivers],
    )
    await q(`DELETE FROM transactions WHERE receiver_id = ANY($1::uuid[])`, [receivers])
    await q(`DELETE FROM documents WHERE owner_id = ANY($1::uuid[])`, [STAFF_IDS])
    await q(`DELETE FROM salary_month_initializations WHERE receiver_id = ANY($1::uuid[])`, [
      receivers,
    ])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [STAFF_IDS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [STAFF_IDS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [STAFF_IDS])
  }

  const session = (id: string, role: Session['role']): Session => ({
    id,
    email: `${role.toLowerCase()}-${id.slice(-2)}-${NS}@anyemp.spec`,
    role,
  })

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, role] of STAFF) {
      await q(
        `INSERT INTO users (id, email, display_name, role, monthly_salary)
         VALUES ($1, $2, $3, $4::role, 500)`,
        [id, session(id, role).email, `Any employee ${id.slice(-2)}`, role],
      )
    }
    const onboarded = [SENIOR, JUNIOR_FREE, HR, DROP]
    await app.signContracts(onboarded)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, id FROM tos_versions, unnest($1::uuid[]) AS u WHERE is_active
       ON CONFLICT DO NOTHING`,
      [onboarded],
    )
    for (const [id, managerId] of [
      [PROJECT_MINE, app.manager.id],
      [PROJECT_OTHER, app.otherManager.id],
      [PROJECT_ARCHIVED, app.manager.id],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'Any employee Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `Any employee ${id.slice(-2)}`, app.admin.id, managerId],
      )
    }
    await q(
      `INSERT INTO project_members (project_id, user_id, joined_at)
       VALUES ($1, $2, '2026-01-01'), ($3, $4, '2026-01-01')`,
      [PROJECT_MINE, JUNIOR_MINE, PROJECT_OTHER, JUNIOR_OTHER],
    )
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJECT_ARCHIVED])
    await q(`UPDATE users SET archived_at = now() WHERE id = ANY($1::uuid[])`, [
      [JUNIOR_GONE, HR_GONE],
    ])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const resetRacer = () =>
    q(`UPDATE users SET archived_at = NULL, role = 'JUNIOR' WHERE id = $1`, [RACER])

  /** A PENDING salary seeded straight in the DB; `managerId` null = no snapshot. */
  async function seedPending(
    receiverId: string,
    opts: { month?: string; managerId?: string | null; projectId?: string | null } = {},
  ) {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, salary_month, period_month,
         salary_origin, salary_creation_intent, idempotency_key, tx_date, created_by, manager_id,
         manager_share_percent, manager_share_percent_source, project_id, notes)
       VALUES ($1, 'SALARY', 'PENDING', 500, 'USD', $2, $3, $3, 'MANUAL', '{}'::jsonb, $1, now(), $4, $5,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END, $6, 'private note')`,
      [
        id,
        receiverId,
        opts.month ?? POST_CUTOFF,
        app.admin.id,
        opts.managerId ?? null,
        opts.projectId ?? null,
      ],
    )
    return id
  }

  const SET_TX_DATE = `UPDATE transactions SET tx_date = $2::timestamptz WHERE id = $1`
  const statusAndDay = async (id: string) =>
    (
      await q<{ status: string; day: string }>(
        `SELECT status, to_char(tx_date AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
         FROM transactions WHERE id = $1`,
        [id],
      )
    )[0]

  const pay = (who: Session, id: string, extra: Record<string, unknown> = {}) =>
    app.call(who, 'PATCH', `/api/transactions/${id}/pay`, {
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USD',
      receiptExternalUrl: RECEIPT,
      ...extra,
    })
  const create = async (who: Session, receiverId: string, salaryMonth = POST_CUTOFF) => {
    const idempotencyKey = randomUUID()
    const res = await app.call(who, 'POST', '/api/transactions/salary', {
      receiverId,
      amount: 500,
      salaryMonth,
      idempotencyKey,
    })
    return { res, idempotencyKey }
  }
  const listed = async (who: Session, id: string) => {
    const res = await app.call(who, 'GET', '/api/transactions')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return (res.body as ListRow[]).find((r) => r.id === id)
  }

  /** Refused with `code`: the whole row and its journal are unchanged. */
  async function expectPayRefused(
    id: string,
    expected: { status: number; code: string },
    who: Session = app.manager,
  ) {
    const before = await fullRow(id)
    expect(before).toBeDefined()
    const journalBefore = await journalCount(id)
    const res = await pay(who, id)
    expect({ status: res.status, code: codeOf(res) }).toEqual(expected)
    expect(await fullRow(id)).toEqual(before)
    expect(await journalCount(id)).toBe(journalBefore)
  }

  /** The receiver's salary rows and month markers, to show that a refused create wrote neither. */
  const written = async (receiverId: string) => ({
    rows: await countOf(`transactions WHERE type = 'SALARY' AND receiver_id = $1`, [receiverId]),
    markers: await countOf('salary_month_initializations WHERE receiver_id = $1', [receiverId]),
  })

  // ── create, then pay ──────────────────────────────────────────────────────

  describe('allowed: he records the salary, sees the payee on the row, and pays it', () => {
    const payees: [label: string, receiverId: string, snapshot: () => string | null][] = [
      ['an HR', HR, () => null],
      ['a junior with no project', JUNIOR_FREE, () => null],
      ['another manager’s junior', JUNIOR_OTHER, () => app.otherManager.id],
      ['his own junior', JUNIOR_MINE, () => app.manager.id],
    ]
    it.each(payees)('%s', async (_label, receiverId, snapshot) => {
      const { res } = await create(app.manager, receiverId)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      const id = idOf(res)
      const name = `Any employee ${receiverId.slice(-2)}`
      expect(await salaryRow(id)).toEqual({
        status: 'PENDING',
        sender_id: null,
        manager_id: snapshot(),
        created_by: app.manager.id,
      })
      expect(await listed(app.manager, id)).toMatchObject({ status: 'PENDING', receiverName: name })

      const paid = await pay(app.manager, id)
      expect(paid.status, JSON.stringify(paid.body)).toBe(200)
      // The payer fronted the cash; the snapshot (whose profit it is) did not move.
      expect(await salaryRow(id)).toEqual({
        status: 'PAID',
        sender_id: app.manager.id,
        manager_id: snapshot(),
        created_by: app.manager.id,
      })
      expect(await listed(app.manager, id)).toMatchObject({ status: 'PAID', receiverName: name })
    })

    it('a row an ADMIN created, with another manager’s snapshot and project', async () => {
      const id = await seedPending(JUNIOR_OTHER, {
        managerId: app.otherManager.id,
        projectId: PROJECT_OTHER,
      })
      expect((await listed(app.manager, id))?.receiverName).toBe('Any employee 12')
      const res = await pay(app.manager, id)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await salaryRow(id)).toMatchObject({
        status: 'PAID',
        sender_id: app.manager.id,
        manager_id: app.otherManager.id,
      })
    })

    it('unchanged: a SENIOR or DROP row with his own snapshot stays payable', async () => {
      for (const receiverId of [SENIOR, DROP]) {
        const id = await seedPending(receiverId, { managerId: app.manager.id })
        const res = await pay(app.manager, id)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
      }
    })
  })

  // ── refused ───────────────────────────────────────────────────────────────

  describe('refused: create writes neither a row nor a month marker', () => {
    const receivers: ReceiverCase[] = [
      ...REFUSED_RECEIVERS,
      ['an archived JUNIOR', () => JUNIOR_GONE],
      ['an archived HR', () => HR_GONE],
      ['an unknown id', () => ABSENT_ID],
    ]
    it.each(receivers)('%s: the one scope 403', async (_label, receiver) => {
      const before = await written(receiver())
      const { res } = await create(app.manager, receiver())
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe(OUT_OF_SCOPE)
      expect(await written(receiver())).toEqual(before)
    })

    it('a month up to the cutoff', async () => {
      const before = await written(HR)
      const { res } = await create(app.manager, HR, LEGACY)
      expect({ status: res.status, code: codeOf(res) }).toEqual({ status: 403, code: OUT_OF_SCOPE })
      expect(await written(HR)).toEqual(before)
    })
  })

  describe('refused: pay leaves the row and its journal unchanged', () => {
    it.each(REFUSED_RECEIVERS)('%s without his snapshot: the scope 403', async (_label, to) => {
      for (const managerId of [null, app.otherManager.id]) {
        const id = await seedPending(to(), { managerId })
        await expectPayRefused(id, { status: 403, code: OUT_OF_SCOPE })
        // And the row never enters his list (A4).
        expect(await listed(app.manager, id)).toBeUndefined()
      }
    })

    it('a row up to the cutoff, and a row on an archived project: the scope 403', async () => {
      const legacy = await seedPending(HR, { month: LEGACY })
      const onArchived = await seedPending(JUNIOR_FREE, { projectId: PROJECT_ARCHIVED })
      for (const id of [legacy, onArchived]) {
        await expectPayRefused(id, { status: 403, code: OUT_OF_SCOPE })
      }
    })

    // Unchanged: a row that is neither payable nor in his reads answers the one scope 403, so the
    // answer never tells him why; a row with his snapshot keeps the pay path's own errors.
    it('an archived receiver: the scope 403, with his own snapshot the archived 400', async () => {
      const foreign = await seedPending(JUNIOR_GONE)
      await expectPayRefused(foreign, { status: 403, code: OUT_OF_SCOPE })
      expect(await listed(app.manager, foreign)).toBeUndefined()
      const own = await seedPending(JUNIOR_GONE, { managerId: app.manager.id })
      await expectPayRefused(own, { status: 400, code: 'FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED' })
    })

    it('already PAID: not pending when he still reads the row, the scope 403 when he does not', async () => {
      // His snapshot; no snapshot, from his pocket; no snapshot, from an ADMIN's (the PAY journal).
      for (const [receiver, managerId, extra] of [
        [JUNIOR_MINE, app.manager.id, {}],
        [HR, null, {}],
        [HR, null, { payerAdminId: app.admin.id }],
      ] as const) {
        const his = await seedPending(receiver, { managerId })
        expect((await pay(app.manager, his, extra)).status).toBe(200)
        expect(await listed(app.manager, his)).toMatchObject({ status: 'PAID' })
        await expectPayRefused(his, { status: 400, code: 'FINANCE_TRANSACTION_NOT_PENDING' })
        // The same row is not in the other manager's reads, unless it carries their snapshot.
        await expectPayRefused(his, { status: 403, code: OUT_OF_SCOPE }, app.otherManager)
      }

      const theirs = await seedPending(HR)
      expect((await pay(app.admin, theirs)).status).toBe(200)
      await expectPayRefused(theirs, { status: 403, code: OUT_OF_SCOPE })
      // A4: a salary someone else paid is in neither of his reads.
      expect(await listed(app.manager, theirs)).toBeUndefined()
      const read = await app.call(app.manager, 'GET', `/api/transactions/${theirs}`)
      expect(read.status).toBe(403)
    })

    it.each([
      ['SENIOR', SENIOR],
      ['JUNIOR', JUNIOR_FREE],
      ['HR', HR],
      ['DROP', DROP],
    ] as const)('%s may neither create nor pay', async (role, id) => {
      const who = session(id, role)
      const salary = await seedPending(JUNIOR_MINE)
      const before = { row: await fullRow(salary), written: await written(JUNIOR_MINE) }
      expect(deniedReason(await pay(who, salary))).toBeNull()
      expect(deniedReason((await create(who, JUNIOR_MINE)).res)).toBeNull()
      expect({ row: await fullRow(salary), written: await written(JUNIOR_MINE) }).toEqual(before)
    })
  })

  // ── races ─────────────────────────────────────────────────────────────────

  const CHANGES = [
    ['archived', `archived_at = now()`, 'FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED'],
    ['made a SENIOR', `role = 'SENIOR'`, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
  ] as const

  describe('the receiver or the row changes between the gate and the write', () => {
    /** Runs `body` while `sql` commits right after the last read of a payment, before its claim. */
    async function withChangeBeforeClaim(
      sql: string,
      params: unknown[],
      body: () => Promise<void>,
    ) {
      const { SalaryService } = requireCompiled<{
        SalaryService: abstract new (...a: never[]) => {
          assertSalaryReceiverNotArchived: (...a: unknown[]) => Promise<void>
        }
      }>('finance/salary.service')
      const svc = app.get(SalaryService)
      // The last receiver read before the claim: the change commits right after it.
      const original = svc.assertSalaryReceiverNotArchived.bind(svc)
      const spy = vi
        .spyOn(svc, 'assertSalaryReceiverNotArchived')
        .mockImplementationOnce(async (...args) => {
          await original(...args)
          await q(sql, params)
        })
      try {
        await body()
        expect(spy).toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    }

    it.each(CHANGES)('pay: %s, the claim matches no row', async (_label, change, code) => {
      await resetRacer()
      const id = await seedPending(RACER)
      try {
        await withChangeBeforeClaim(`UPDATE users SET ${change} WHERE id = $1`, [RACER], () =>
          expectPayRefused(id, { status: 400, code }),
        )
      } finally {
        await resetRacer()
      }
    })

    // SR-H-1: the web sends an empty note as null, and null copies the note the payment read. A
    // note of the payment's own is written behind the one it read, so the same holds for it.
    it.each([
      ['a null note', null],
      ['a note of its own', 'bank transfer 17'],
    ])('pay with %s: a note edited meanwhile is not overwritten', async (_label, notes) => {
      const id = await seedPending(JUNIOR_FREE)
      const journalBefore = await journalCount(id)
      await withChangeBeforeClaim(
        `UPDATE transactions SET notes = 'edited by an admin' WHERE id = $1`,
        [id],
        async () => {
          const res = await pay(app.manager, id, { notes })
          expect({ status: res.status, code: codeOf(res) }).toEqual({
            status: 400,
            code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
          })
        },
      )
      expect(await fullRow(id)).toMatchObject({ status: 'PENDING', notes: 'edited by an admin' })
      expect(await journalCount(id)).toBe(journalBefore)
    })

    it.each(PAYERS)('pay by a %s: the first note stays, his own is added', async (_label, who) => {
      const id = await seedPending(JUNIOR_FREE)
      await q(`UPDATE transactions SET notes = 'agreed with HR' WHERE id = $1`, [id])
      expect((await pay(who(), id, { notes: 'bank transfer 17' })).status).toBeLessThan(300)
      expect(await fullRow(id)).toMatchObject({
        status: 'PAID',
        notes: 'agreed with HR / bank transfer 17',
      })
    })

    // SR-H-2: "not before the salary date" is checked on the date the payment read.
    it.each(PAYERS)('pay by a %s: a salary date moved meanwhile is kept', async (_label, who) => {
      const id = await seedPending(JUNIOR_FREE)
      await q(SET_TX_DATE, [id, `${daysAgo(2)}T00:00:00Z`])
      const journalBefore = await journalCount(id)
      await withChangeBeforeClaim(SET_TX_DATE, [id, `${daysAgo(0)}T00:00:00Z`], async () => {
        const res = await pay(who(), id, { txDate: daysAgo(1) })
        expect({ status: res.status, code: codeOf(res) }).toEqual({
          status: 400,
          code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
        })
      })
      expect(await statusAndDay(id)).toEqual({ status: 'PENDING', day: daysAgo(0) })
      expect(await journalCount(id)).toBe(journalBefore)
    })

    /** The backends that wait for the backend `pid`. */
    const waitingFor = async (pid: number | undefined) =>
      (
        await q<{ pid: number }>(
          'SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
          [pid],
        )
      ).map((row) => row.pid)
    const WAIT = { timeout: 10_000, interval: 50 }

    // The create locks the receiver first, so a change under way is waited for and then read.
    it.each(CHANGES)('create: %s meanwhile, nothing is written', async (_label, change) => {
      await resetRacer()
      const before = await written(RACER)
      const blocker = await app.pool.connect()
      let pending: ReturnType<typeof create> | undefined
      try {
        await blocker.query('BEGIN')
        const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
          ?.pid
        await blocker.query(`UPDATE users SET ${change} WHERE id = $1`, [RACER])
        pending = create(app.manager, RACER, '2027-01')
        await vi.waitFor(async () => expect(await waitingFor(pid)).toHaveLength(1), WAIT)
        await blocker.query('COMMIT')
        const { res } = await pending
        expect({ status: res.status, code: codeOf(res) }).toEqual({
          status: 403,
          code: OUT_OF_SCOPE,
        })
        expect(await written(RACER)).toEqual(before)
      } finally {
        await blocker.query('ROLLBACK')
        blocker.release()
        await Promise.allSettled([pending])
        await resetRacer()
      }
    })

    it.each(CHANGES)('create: %s waits until the salary is written', async (label, change) => {
      await resetRacer()
      const month = label === 'archived' ? '2027-02' : '2027-03'
      const before = await written(RACER)
      const blocker = await app.pool.connect()
      let pending: ReturnType<typeof create> | undefined
      let changed: ReturnType<typeof q> | undefined
      try {
        // An uncommitted marker of the same month holds the create inside its transaction, past the
        // receiver's checks: its own marker insert waits for this one.
        await blocker.query('BEGIN')
        const pid = (await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]
          ?.pid
        await blocker.query(
          `INSERT INTO salary_month_initializations (receiver_id, salary_month, initialized_by)
           VALUES ($1, $2, $3)`,
          [RACER, month, app.admin.id],
        )
        pending = create(app.admin, RACER, month)
        const creating = await vi.waitFor(async () => {
          const pids = await waitingFor(pid)
          expect(pids).toHaveLength(1)
          return pids[0]
        }, WAIT)
        changed = q(`UPDATE users SET ${change} WHERE id = $1`, [RACER])
        // The change waits for the create's own backend, which lets go only at its commit.
        await vi.waitFor(async () => expect(await waitingFor(creating)).toHaveLength(1), WAIT)
        await blocker.query('ROLLBACK')
        expect((await pending).res.status).toBe(201)
        await changed
        expect(await written(RACER)).toEqual({
          rows: (before.rows ?? 0) + 1,
          markers: (before.markers ?? 0) + 1,
        })
        expect(
          await countOf(`users WHERE id = $1 AND archived_at IS NULL AND role = 'JUNIOR'`, [RACER]),
        ).toBe(0)
      } finally {
        await blocker.query('ROLLBACK')
        blocker.release()
        await Promise.allSettled([pending, changed])
        await resetRacer()
      }
    })
  })

  // The claim compares the date the payment read. These rows do not change, so they must pay.
  describe('a salary date a JS Date cannot hold exactly still pays', () => {
    it.each(PAYERS)('%s: microseconds', async (_label, who) => {
      const id = await seedPending(JUNIOR_FREE)
      await q(SET_TX_DATE, [id, `${daysAgo(2)}T10:20:30.123999Z`])
      const res = await pay(who(), id, { txDate: daysAgo(1) })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await statusAndDay(id)).toEqual({ status: 'PAID', day: daysAgo(1) })
    })

    it.each(PAYERS)('%s: NULL, as before the column became NOT NULL', async (_label, who) => {
      const id = await seedPending(JUNIOR_FREE)
      await q('ALTER TABLE transactions ALTER COLUMN tx_date DROP NOT NULL')
      try {
        await q(SET_TX_DATE, [id, null])
        const res = await pay(who(), id, { txDate: daysAgo(0) })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await statusAndDay(id)).toEqual({ status: 'PAID', day: daysAgo(0) })
      } finally {
        await q('UPDATE transactions SET tx_date = created_at WHERE id = $1 AND tx_date IS NULL', [
          id,
        ])
        await q('ALTER TABLE transactions ALTER COLUMN tx_date SET NOT NULL')
      }
    })
  })

  // ── the recipient list ────────────────────────────────────────────────────

  describe('GET /api/finance/salary-recipients', () => {
    const URL = '/api/finance/salary-recipients'

    it('MANAGER and ADMIN: every active JUNIOR and HR; id, name and role only', async () => {
      const expected = await q<{ id: string; displayName: string; role: string }>(
        `SELECT id, display_name AS "displayName", role::text AS role FROM users
         WHERE role IN ('JUNIOR', 'HR') AND archived_at IS NULL ORDER BY id`,
      )
      const ids = expected.map((r) => r.id)
      for (const present of [JUNIOR_FREE, JUNIOR_MINE, JUNIOR_OTHER, HR]) {
        expect(ids).toContain(present)
      }
      for (const who of [app.manager, app.admin]) {
        const res = await app.call(who, 'GET', URL)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        const rows = res.body as { id: string }[]
        // Whole objects: an extra field (salary, contacts) fails here.
        expect([...rows].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(expected)
      }
    })

    it.each([
      ['SENIOR', SENIOR],
      ['JUNIOR', JUNIOR_FREE],
      ['HR', HR],
      ['DROP', DROP],
    ] as const)('%s: 403 from the handler gate', async (role, id) => {
      expect(deniedReason(await app.call(session(id, role), 'GET', URL))).toBeNull()
    })
  })

  // ── the parts he sees before he pays ──────────────────────────────────────

  describe('GET /api/finance/salary-parts (no blind double pay)', () => {
    const partsOf = async (who: Session, receiverId: string, month: string) => {
      const res = await app.call(
        who,
        'GET',
        `/api/finance/salary-parts?receiverId=${receiverId}&month=${month}`,
      )
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (res.body as { parts: Record<string, unknown>[] }).parts
    }

    it('a receiver he may pay: every part of the month, without notes, payer or receipt', async () => {
      const month = '2027-02'
      const paid = await seedPending(JUNIOR_OTHER, { month, managerId: app.otherManager.id })
      expect((await pay(app.admin, paid)).status).toBe(200)
      const open = await seedPending(JUNIOR_OTHER, { month })
      const parts = await partsOf(app.manager, JUNIOR_OTHER, month)
      expect(parts).toHaveLength(2)
      for (const [id, status] of [
        [paid, 'PAID'],
        [open, 'PENDING'],
      ]) {
        // Whole object: a payer or a receipt field would fail here.
        expect(parts.find((p) => p.id === id)).toEqual({
          id,
          amount: 500,
          currency: 'USD',
          status,
          salaryOrigin: 'MANUAL',
          txDate: expect.any(String),
          notes: null,
        })
      }
    })

    it('any other receiver: only the parts his transactions list shows', async () => {
      const month = '2027-03'
      const mine = await seedPending(SENIOR, { month, managerId: app.manager.id })
      const foreign = await seedPending(SENIOR, { month })
      const gone = await seedPending(JUNIOR_GONE, { month })
      expect((await partsOf(app.manager, SENIOR, month)).map((p) => p.id)).toEqual([mine])
      expect(await partsOf(app.manager, JUNIOR_GONE, month)).toEqual([])
      // Control: the hidden parts exist.
      expect((await partsOf(app.admin, SENIOR, month)).map((p) => p.id)).toContain(foreign)
      expect((await partsOf(app.admin, JUNIOR_GONE, month)).map((p) => p.id)).toEqual([gone])
    })

    it('a month up to the cutoff: nothing', async () => {
      await seedPending(HR, { month: LEGACY })
      expect(await partsOf(app.manager, HR, LEGACY)).toEqual([])
    })
  })

  // ── a receipt another manager put on the row ──────────────────────────────

  describe('another manager’s receipt on a row both may pay', () => {
    async function seedWithForeignReceipt() {
      const id = await seedPending(JUNIOR_OTHER, { managerId: app.otherManager.id })
      await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [
        FOREIGN_RECEIPT,
        id,
      ])
      await q(
        `INSERT INTO transaction_audit_log (actor_id, target_id, action, metadata)
         VALUES ($1, $2, 'ATTACH', jsonb_build_object('newDocId', null, 'newExtUrl', $3::text))`,
        [app.otherManager.id, id, FOREIGN_RECEIPT],
      )
      return id
    }
    const receiptOf = async (id: string) =>
      (
        await q<{ url: string | null }>(
          `SELECT receipt_external_url AS url FROM transactions WHERE id = $1`,
          [id],
        )
      )[0]?.url

    it('a receipt of his own is the 409, nothing is overwritten', async () => {
      const id = await seedWithForeignReceipt()
      await expectPayRefused(id, { status: 409, code: 'FINANCE_MANAGER_RECEIPT_CHANGED' })
    })

    it('without one he pays; the receipt stays and he never reads it', async () => {
      const id = await seedWithForeignReceipt()
      expect(await listed(app.manager, id)).toMatchObject({
        payKeepsReceipt: true,
        receiptExternalUrl: null,
      })
      const res = await pay(app.manager, id, { receiptExternalUrl: undefined })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await receiptOf(id)).toBe(FOREIGN_RECEIPT)
      expect((await listed(app.manager, id))?.receiptExternalUrl).toBeNull()
    })
  })

  // ── balances ──────────────────────────────────────────────────────────────

  describe('whose account a payment moves', () => {
    const accountOf = async (userId: string) => {
      const res = await app.call(app.admin, 'GET', `/api/finance/partner-accounts/${userId}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const { earned, inHand, balance } = res.body as {
        earned: number
        inHand: number
        balance: number
      }
      return { earned, inHand, balance }
    }
    const holdingOf = async (adminId: string) => {
      const res = await app.call(app.admin, 'GET', '/api/finance/partner-accounts')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const { owners } = res.body as { owners: { userId: string; holdingAfterCutoff: number }[] }
      const owner = owners.find((o) => o.userId === adminId)
      expect(owner, 'the ADMIN is listed as an owner').toBeDefined()
      return owner?.holdingAfterCutoff ?? Number.NaN
    }
    const read = async () => ({
      snapshot: await accountOf(app.otherManager.id),
      payer: await accountOf(app.manager.id),
      admin: await holdingOf(app.admin.id),
    })
    /** The change one new 500 USD salary of the other manager's junior makes, once `payIt` ran. */
    async function deltaOf(payIt: (id: string) => Promise<{ status: number; body: unknown }>) {
      const before = await read()
      const id = await seedPending(JUNIOR_OTHER, { managerId: app.otherManager.id })
      const res = await payIt(id)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const after = await read()
      const round = (n: number) => Math.round(n * 100) / 100 || 0
      return {
        snapshotEarned: round(after.snapshot.earned - before.snapshot.earned),
        snapshotInHand: round(after.snapshot.inHand - before.snapshot.inHand),
        snapshotBalance: round(after.snapshot.balance - before.snapshot.balance),
        payerEarned: round(after.payer.earned - before.payer.earned),
        payerInHand: round(after.payer.inHand - before.payer.inHand),
        admin: round(after.admin - before.admin),
      }
    }

    it('the snapshot manager’s share is the same whoever pays; only the payer is debited', async () => {
      // 10% of the 500 USD cost is the snapshot manager's, whoever hands over the cash.
      const share = { snapshotEarned: -50, snapshotInHand: 0, snapshotBalance: -50, payerEarned: 0 }
      expect(await deltaOf((id) => pay(app.admin, id))).toEqual({
        ...share,
        payerInHand: 0,
        admin: -500,
      })
      expect(await deltaOf((id) => pay(app.manager, id))).toEqual({
        ...share,
        payerInHand: -500,
        admin: 0,
      })
      expect(await deltaOf((id) => pay(app.manager, id, { payerAdminId: app.admin.id }))).toEqual({
        ...share,
        payerInHand: 0,
        admin: -500,
      })
    })
  })
})
