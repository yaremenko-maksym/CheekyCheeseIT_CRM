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

/**
 * Manager finance parity (task-manager-finance-parity, AC 1-3, 5-9) over the real app and a real
 * DB. On every manager cash write path the paying / receiving party may be himself or an ACTIVE
 * ADMIN (`role = 'ADMIN' AND archived_at IS NULL AND admin_until IS NULL`); an archived ADMIN, a
 * former partner and a SENIOR are 403 `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED` with nothing
 * written. A salary he paid with an ADMIN payer stays in his read scope through its PAY entry
 * (D-READ), with his own receipt (D-RECEIPT) and the ADMIN party masked. `GET
 * /api/finance/cash-parties` lists the active ADMINs (id + displayName) to ADMIN and MANAGER only.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_<scratch> \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-finance-parity.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e09'
const ARCHIVED_ADMIN = nsId(NS, 0x10)
/** An ADMIN row with `admin_until` set: isolates the `admin_until IS NULL` clause from the role. */
const FORMER_PARTNER = nsId(NS, 0x11)
const SENIOR_PARTY = nsId(NS, 0x12)
/** The senior of his project: the IOU creditor and the payout sender (never a named party). */
const SENIOR_OWNER = nsId(NS, 0x13)
const JUNIOR = nsId(NS, 0x14)
const HR = nsId(NS, 0x15)
/** ACCOUNTANT is retired (not in the role enum); DROP is the remaining non-cash role. */
const DROP = nsId(NS, 0x16)
const USERS = [ARCHIVED_ADMIN, FORMER_PARTNER, SENIOR_PARTY, SENIOR_OWNER, JUNIOR, HR, DROP]
const ONBOARDED = [SENIOR_PARTY, JUNIOR, HR, DROP]
/** His live project: senior = SENIOR_OWNER, the junior is a member. */
const PROJECT_MINE = nsId(NS, 0x20)
/** A FOP project he runs himself (he is its senior): `createAdminIncome` is his here. */
const OWN_FOP = nsId(NS, 0x21)
const PROJECTS = [PROJECT_MINE, OWN_FOP]
const POST_CUTOFF = '2026-12'
const NOTE = 'mfp-parity'
const RECEIPT = 'https://example.com/mfp-parity-receipt'
const ADMIN_RECEIPT = 'https://example.com/mfp-parity-admin-receipt'

const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code
const NOT_ALLOWED = 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED'
let app: ManagerDenyApp
/**
 * AC 2 / AC 9 denial matrix. The id is a thunk: `app.otherManager` exists only after `beforeAll`,
 * while `it.each` collects its cases before that.
 */
const REFUSED_PARTIES: readonly (readonly [string, () => string])[] = [
  ['an archived ADMIN', () => ARCHIVED_ADMIN],
  ['a former partner (admin_until set)', () => FORMER_PARTNER],
  ['a SENIOR', () => SENIOR_PARTY],
  ['an HR', () => HR],
  ['another MANAGER', () => app.otherManager.id],
]

const session = (id: string, role: Session['role']): Session => ({
  id,
  email: `${role.toLowerCase()}-${id.slice(-2)}-${NS}@mfp.spec`,
  role,
})

describe.skipIf(!hasDatabaseUrl())('Manager finance parity — allowed cash party over HTTP', () => {
  let seq = 0

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  /** Every row this spec could write, and their journal entries. */
  const MINE = `SELECT id FROM transactions WHERE project_id = ANY($1::uuid[]) OR receiver_id = $2
                  OR notes LIKE '${NOTE}-%'`
  const footprint = async () =>
    (
      await q<{ txs: number; audit: number; obligations: number }>(
        `SELECT (SELECT count(*)::int FROM (${MINE}) t) AS txs,
                (SELECT count(*)::int FROM transaction_audit_log WHERE target_id IN (${MINE})) AS audit,
                (SELECT count(*)::int FROM pending_obligations
                   WHERE status = 'PAID' AND source_transaction_id IN (${MINE})) AS obligations`,
        [PROJECTS, JUNIOR],
      )
    )[0]

  async function cleanup() {
    const p = [PROJECTS, JUNIOR]
    await q(
      `DELETE FROM pending_obligations WHERE source_transaction_id IN (${MINE})
         OR closing_transaction_id IN (${MINE})`,
      p,
    )
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${MINE})`, p)
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${MINE})`, p)
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${MINE})`,
      p,
    )
    await q(`DELETE FROM transactions WHERE id IN (${MINE})`, p)
    await q(`DELETE FROM payout_requests WHERE senior_id = $1`, [SENIOR_OWNER])
    await q(`DELETE FROM salary_month_initializations WHERE receiver_id = $1`, [JUNIOR])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM tos_acceptances WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM employee_contracts WHERE user_id = ANY($1::uuid[])`, [USERS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USERS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const [id, role, name, extra] of [
      [ARCHIVED_ADMIN, 'ADMIN', 'MFP archived admin', `archived_at = now()`],
      [FORMER_PARTNER, 'ADMIN', 'MFP former partner', `admin_until = '2026-12-01'`],
      [SENIOR_PARTY, 'SENIOR', 'MFP senior party', null],
      [SENIOR_OWNER, 'SENIOR', 'MFP senior owner', null],
      [JUNIOR, 'JUNIOR', 'MFP junior', `monthly_salary = 500`],
      [HR, 'HR', 'MFP hr', null],
      [DROP, 'DROP', 'MFP drop', null],
    ] as const) {
      await q(`INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, $3, $4::role)`, [
        id,
        session(id, role).email,
        name,
        role,
      ])
      if (extra) await q(`UPDATE users SET ${extra} WHERE id = $1`, [id])
    }
    await app.signContracts(ONBOARDED)
    await q(
      `INSERT INTO tos_acceptances (user_id, tos_version_id)
       SELECT u, id FROM tos_versions, unnest($1::uuid[]) AS u WHERE is_active
       ON CONFLICT DO NOTHING`,
      [ONBOARDED],
    )
    for (const [id, seniorId] of [
      [PROJECT_MINE, SENIOR_OWNER],
      [OWN_FOP, app.manager.id],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, payment_type)
         VALUES ($1, $2, 'MFP Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, 'FOP')`,
        [id, `MFP parity ${id.slice(-2)}`, seniorId, app.manager.id],
      )
    }
    await q(
      `INSERT INTO project_members (project_id, user_id, joined_at) VALUES ($1, $2, '2026-01-01')`,
      [PROJECT_MINE, JUNIOR],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  /** A refusal: the 403 comes from the service, and this spec's rows and journal are unchanged. */
  async function expectNothingWritten(
    call: () => Promise<{ status: number; body: unknown }>,
    code = NOT_ALLOWED,
  ) {
    const before = await footprint()
    const res = await call()
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe(code)
    expect(await footprint()).toEqual(before)
  }

  // ── salary pay ────────────────────────────────────────────────────────────

  /** A PENDING post-cutoff salary of his junior on his project; `managerId` null = no snapshot. */
  async function seedSalary(managerId: string | null) {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, project_id, salary_month,
         period_month, salary_origin, salary_creation_intent, idempotency_key, tx_date, created_by,
         manager_id, manager_share_percent, manager_share_percent_source)
       VALUES ($1, 'SALARY', 'PENDING', 500, 'USD', $2, $3, $4, $4, 'MANUAL', '{}'::jsonb, $1, now(), $5,
         $6, CASE WHEN $6::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $6::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END)`,
      [id, JUNIOR, PROJECT_MINE, POST_CUTOFF, app.admin.id, managerId],
    )
    return id
  }

  const pay = (who: Session, id: string, extra: Record<string, unknown> = {}) =>
    app.call(who, 'PATCH', `/api/transactions/${id}/pay`, {
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USD',
      receiptExternalUrl: RECEIPT,
      ...extra,
    })

  const payAudit = (id: string) =>
    q<{ actor_id: string; metadata: Record<string, unknown> }>(
      `SELECT actor_id, metadata FROM transaction_audit_log WHERE target_id = $1 AND action = 'PAY'`,
      [id],
    )

  // partner-accounts serves MANAGER ids only (404 for an ADMIN), so it reads the manager's side.
  const accountOf = async (userId: string) => {
    const res = await app.call(app.admin, 'GET', `/api/finance/partner-accounts/${userId}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body as { inHand: number }
  }

  // The ADMIN's holding: the list's `owners[].holdingAfterCutoff` (`computeInHand`, which debits
  // every PAID row he sent). `/api/balances/admin/:id` reads no SALARY row, so it cannot show this.
  const ownerHolding = async (adminId: string) => {
    const res = await app.call(app.admin, 'GET', '/api/finance/partner-accounts')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const owner = (
      res.body as { owners: { userId: string; holdingAfterCutoff: number }[] }
    ).owners.find((o) => o.userId === adminId)
    expect(owner, `owner ${adminId} listed`).toBeDefined()
    return owner?.holdingAfterCutoff ?? Number.NaN
  }

  /** His salary-parts read (`getSalaryParts`) of the junior's post-cutoff month, the part by id. */
  const salaryPart = async (who: Session, id: string) => {
    const res = await app.call(
      who,
      'GET',
      `/api/finance/salary-parts?receiverId=${JUNIOR}&month=${POST_CUTOFF}`,
    )
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return (res.body as { parts: { id: string }[] }).parts.find((p) => p.id === id)
  }

  describe('salary pay payerAdminId', () => {
    it('an active ADMIN: written, the ADMIN pays, the PAY entry names him as actor', async () => {
      const id = await seedSalary(app.manager.id)
      const managerBefore = await accountOf(app.manager.id)
      const adminBefore = await ownerHolding(app.admin.id)
      const res = await pay(app.manager, id, { payerAdminId: app.admin.id })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const [row] = await q<{
        status: string
        sender_id: string
        funding_source: string
        amount: string
        currency: string
      }>(
        `SELECT status, sender_id, funding_source, amount, currency FROM transactions WHERE id = $1`,
        [id],
      )
      // AC 6: the row debits the ADMIN's own pocket, not the manager's.
      expect(row).toEqual({
        status: 'PAID',
        sender_id: app.admin.id,
        funding_source: 'ADMIN_PERSONAL',
        amount: expect.any(String),
        currency: 'USD',
      })
      // SP-2: the ADMIN's holding moved by exactly the paid amount (USD row, no rate).
      expect((await ownerHolding(app.admin.id)) - adminBefore).toBeCloseTo(-Number(row?.amount), 2)
      // SP-4: his salary-parts read still lists the part, now PAID. The DTO carries no payer
      // field; the ADMIN payer is the `sender_id` asserted above.
      expect(await salaryPart(app.manager, id)).toMatchObject({ id, status: 'PAID' })
      expect(await payAudit(id)).toEqual([
        expect.objectContaining({
          actor_id: app.manager.id,
          metadata: expect.objectContaining({ payingManagerId: app.manager.id }),
        }),
      ])
      // AC 6: the manager is not credited as having fronted the cash.
      expect((await accountOf(app.manager.id)).inHand).toBeCloseTo(managerBefore.inHand, 2)
    })

    it.each(REFUSED_PARTIES)(
      '%s: 403, the row stays PENDING, nothing written',
      async (_l, party) => {
        const id = await seedSalary(app.manager.id)
        await expectNothingWritten(() => pay(app.manager, id, { payerAdminId: party() }))
        const [row] = await q<{ status: string; sender_id: string | null }>(
          `SELECT status, sender_id FROM transactions WHERE id = $1`,
          [id],
        )
        expect(row).toEqual({ status: 'PENDING', sender_id: null })
      },
    )

    it('ADMIN actor unchanged: a non-ADMIN payer is the 400 FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN', async () => {
      const id = await seedSalary(app.manager.id)
      const res = await pay(app.admin, id, { payerAdminId: SENIOR_PARTY })
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(codeOf(res)).toBe('FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN')
      const [row] = await q<{ status: string }>(`SELECT status FROM transactions WHERE id = $1`, [
        id,
      ])
      expect(row?.status).toBe('PENDING')
    })
  })

  describe('read-back of a salary he paid with an ADMIN payer (D-READ, D-RECEIPT)', () => {
    type Row = {
      id: string
      senderId: string | null
      senderName: string | null
      senderLabel: string | null
      receiptExternalUrl: string | null
    }
    const listRow = async (who: Session, id: string) => {
      const res = await app.call(who, 'GET', '/api/transactions')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (res.body as Row[]).find((r) => r.id === id)
    }

    it('his list and the single read return it through the PAY entry, party masked, his receipt shown', async () => {
      // No snapshot and PAID with an ADMIN as sender: only the PAY-entry branch keeps it his.
      const id = await seedSalary(null)
      const res = await pay(app.manager, id, { payerAdminId: app.admin.id })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const [row] = await q<{ status: string; manager_id: string | null; sender_id: string }>(
        `SELECT status, manager_id, sender_id FROM transactions WHERE id = $1`,
        [id],
      )
      expect(row).toEqual({ status: 'PAID', manager_id: null, sender_id: app.admin.id })
      expect(await salaryPart(app.manager, id)).toMatchObject({ id, status: 'PAID' })
      // Owner 2026-12-20: the other manager may pay this employee too, so the duplicate warning
      // shows him the part; the row itself stays out of his list and single read (below).
      expect(await salaryPart(app.otherManager, id)).toMatchObject({ id, status: 'PAID' })

      const masked = {
        id,
        senderId: null,
        senderName: null,
        senderLabel: null,
        receiptExternalUrl: RECEIPT,
      }
      expect(await listRow(app.manager, id)).toMatchObject(masked)
      const one = await app.call(app.manager, 'GET', `/api/transactions/${id}`)
      expect(one.status, JSON.stringify(one.body)).toBe(200)
      expect(one.body).toMatchObject(masked)

      // The branch keys on him: the other manager does not read it.
      expect(await listRow(app.otherManager, id)).toBeUndefined()
      const foreign = await app.call(app.otherManager, 'GET', `/api/transactions/${id}`)
      expect(foreign.status).not.toBe(200)
    })

    it('a salary the ADMIN paid himself (no PAY entry of his): readable, the receipt is not his', async () => {
      const id = await seedSalary(app.manager.id)
      const res = await pay(app.admin, id, { receiptExternalUrl: ADMIN_RECEIPT })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const found = await listRow(app.manager, id)
      expect(found).toBeDefined()
      expect(found).toMatchObject({ senderId: null, receiptExternalUrl: null })
    })
  })

  // ── pending settle ────────────────────────────────────────────────────────

  describe('settle payerAdminId', () => {
    async function seedIou() {
      const id = randomUUID()
      const amount = 200 + ++seq
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, sender_label, receiver_id, recipient_id,
           project_id, period_month, tx_date, created_by, manager_id, manager_share_percent,
           manager_share_percent_source)
         VALUES ($1, 'SENIOR_PENDING_PAYOUT', 'PENDING_PAYMENT', $2, 'USDT', 'COMPANY', $3, $3, $4, $5,
           now() - interval '60 days', $6, $7, 10, 'USER_DEFAULT')`,
        [id, amount, SENIOR_OWNER, PROJECT_MINE, POST_CUTOFF, app.admin.id, app.manager.id],
      )
      await q(
        `INSERT INTO pending_obligations (creditor_user_id, debtor_type, source_transaction_id, amount,
           currency, status)
         VALUES ($1, 'COMPANY', $2, $3, 'USDT', 'PENDING')`,
        [SENIOR_OWNER, id, amount],
      )
      return id
    }
    const settle = (id: string, payerAdminId: string) =>
      app.call(
        app.manager,
        'POST',
        `/api/pending-settlements/by-source-transaction/${id}/settle-admin`,
        {
          fundingSource: 'ADMIN_PERSONAL',
          currency: 'USD',
          receiptExternalUrl: RECEIPT,
          payerAdminId,
        },
      )

    it('an active ADMIN: settled, the ADMIN pays, the PAY entry names him as actor', async () => {
      const id = await seedIou()
      const res = await settle(id, app.admin.id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      const [row] = await q<{ status: string; sender_id: string }>(
        `SELECT status, sender_id FROM transactions WHERE id = $1`,
        [id],
      )
      expect(row).toEqual({ status: 'PAID', sender_id: app.admin.id })
      expect(await payAudit(id)).toEqual([
        expect.objectContaining({
          actor_id: app.manager.id,
          metadata: expect.objectContaining({ payingManagerId: app.manager.id }),
        }),
      ])
    })

    it.each(REFUSED_PARTIES)('%s: 403, the IOU stays open, nothing written', async (_l, party) => {
      const id = await seedIou()
      await expectNothingWritten(() => settle(id, party()))
      const [row] = await q<{ status: string; ob: string }>(
        `SELECT t.status, o.status AS ob FROM transactions t
         JOIN pending_obligations o ON o.source_transaction_id = t.id WHERE t.id = $1`,
        [id],
      )
      expect(row).toEqual({ status: 'PENDING_PAYMENT', ob: 'PENDING' })
    })
  })

  // ── admin income ──────────────────────────────────────────────────────────

  describe('createAdminIncome receiverId', () => {
    const income = (receiverId: string) => {
      const notes = `${NOTE}-${++seq}`
      return {
        notes,
        call: () =>
          app.call(app.manager, 'POST', '/api/transactions/admin-income', {
            idempotencyKey: randomUUID(),
            projectId: OWN_FOP,
            amount: 100,
            currency: 'USD',
            receiptExternalUrl: RECEIPT,
            notes,
            receiverId,
          }),
      }
    }
    const byNote = (notes: string) =>
      q<{ receiver_id: string; created_by: string }>(
        `SELECT receiver_id, created_by FROM transactions WHERE type = 'ADMIN_INCOME' AND notes = $1`,
        [notes],
      )

    it('an active ADMIN: written with the ADMIN as receiver, created by him', async () => {
      const { notes, call } = income(app.admin.id)
      const res = await call()
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await byNote(notes)).toEqual([
        { receiver_id: app.admin.id, created_by: app.manager.id },
      ])
    })

    it.each(REFUSED_PARTIES)('%s: 403, nothing written', async (_l, party) => {
      const { notes, call } = income(party())
      await expectNothingWritten(call)
      expect(await byNote(notes)).toEqual([])
    })
  })

  // ── payout confirmation ───────────────────────────────────────────────────

  describe('confirmPayout recipientAdminId', () => {
    async function seedPayout() {
      const id = randomUUID()
      await q(
        `INSERT INTO transactions (id, type, status, amount, currency, sender_id, project_id, period_month,
           tx_date, created_by, manager_id, manager_share_percent, manager_share_percent_source)
         VALUES ($1, 'PAYOUT', 'PENDING_PAYMENT', $2, 'USD', $3, $4, $5, now(), $3, $6, 10, 'USER_DEFAULT')`,
        [id, 300 + ++seq, SENIOR_OWNER, PROJECT_MINE, POST_CUTOFF, app.manager.id],
      )
      return id
    }
    const confirm = (id: string, recipientAdminId: string) =>
      app.call(app.manager, 'POST', `/api/transactions/${id}/confirm-payout`, {
        recipientAdminId,
        method: 'CASH',
      })
    const statusOf = async (id: string) =>
      (await q<{ status: string }>(`SELECT status FROM transactions WHERE id = $1`, [id]))[0]
        ?.status

    it('an active ADMIN: confirmed, landed with the ADMIN', async () => {
      const id = await seedPayout()
      const res = await confirm(id, app.admin.id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await statusOf(id)).toBe('PAID')
      const landed = await q<{ receiver_id: string }>(
        `SELECT c.receiver_id FROM transactions c JOIN transactions p ON p.id = $1
           AND c.project_id = p.project_id AND c.amount = p.amount WHERE c.type = 'PAYOUT_CONFIRMED'`,
        [id],
      )
      expect(landed).toEqual([{ receiver_id: app.admin.id }])
    })

    it.each(REFUSED_PARTIES)(
      '%s: 403, the payout stays pending, nothing written',
      async (_l, party) => {
        const id = await seedPayout()
        await expectNothingWritten(() => confirm(id, party()))
        expect(await statusOf(id)).toBe('PENDING_PAYMENT')
      },
    )

    // Fix round 1 (item 5): the party check runs before the existence lookup for a MANAGER.
    it('an unknown recipient id is the 403 NOT_ALLOWED, not the 400 NOT_FOUND', async () => {
      const id = await seedPayout()
      const before = await footprint()
      const res = await confirm(id, randomUUID())
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(codeOf(res)).toBe(NOT_ALLOWED)
      expect(await footprint()).toEqual(before)
      expect(await statusOf(id)).toBe('PENDING_PAYMENT')
    })
  })

  // ── expense ───────────────────────────────────────────────────────────────

  describe('expense payerAdminId', () => {
    const expense = (payerAdminId: string) => {
      const notes = `${NOTE}-${++seq}`
      return {
        notes,
        call: () =>
          app.call(app.manager, 'POST', '/api/transactions/expense', {
            idempotencyKey: randomUUID(),
            amount: 25,
            currency: 'USD',
            category: 'Hosting',
            receiptExternalUrl: RECEIPT,
            notes,
            expenseScope: 'PROJECT',
            projectId: PROJECT_MINE,
            payerAdminId,
          }),
      }
    }
    const byNote = (notes: string) =>
      q<{ sender_id: string; created_by: string }>(
        `SELECT sender_id, created_by FROM transactions WHERE notes = $1`,
        [notes],
      )

    it('an active ADMIN: written with the ADMIN as sender, created by him', async () => {
      const { notes, call } = expense(app.admin.id)
      const res = await call()
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await byNote(notes)).toEqual([{ sender_id: app.admin.id, created_by: app.manager.id }])
    })

    it.each(REFUSED_PARTIES)('%s: 403, nothing written', async (_l, party) => {
      const { notes, call } = expense(party())
      await expectNothingWritten(call)
      expect(await byNote(notes)).toEqual([])
    })
  })

  // ── the party leaves while the write runs ─────────────────────────────────

  /** The answer of `call` to an ADMIN whose archive commits after the write has reached his row. */
  async function whileArchiving(call: (partyId: string) => ReturnType<typeof app.call>) {
    await q('UPDATE users SET archived_at = NULL WHERE id = $1', [ARCHIVED_ADMIN])
    const client = await app.pool.connect()
    try {
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
      await client.query('BEGIN')
      await client.query('UPDATE users SET archived_at = now() WHERE id = $1', [ARCHIVED_ADMIN])
      let answered = false
      const answer = call(ARCHIVED_ADMIN).finally(() => (answered = true))
      const waiting = async () =>
        (await q('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid.pid]))
          .length > 0
      while (!answered && !(await waiting())) await new Promise((r) => setTimeout(r, 20))
      await client.query('COMMIT')
      return await answer
    } finally {
      await client.query('ROLLBACK')
      client.release()
      await q('UPDATE users SET archived_at = now() WHERE id = $1', [ARCHIVED_ADMIN])
    }
  }

  it('an expense whose payer is archived meanwhile: 403, nothing written', async () => {
    const before = await footprint()
    const res = await whileArchiving((payerAdminId) =>
      app.call(app.manager, 'POST', '/api/transactions/expense', {
        idempotencyKey: randomUUID(),
        amount: 25,
        currency: 'USD',
        category: 'Hosting',
        receiptExternalUrl: RECEIPT,
        notes: `${NOTE}-${++seq}`,
        expenseScope: 'PROJECT',
        projectId: PROJECT_MINE,
        payerAdminId,
      }),
    )
    expect([res.status, codeOf(res)]).toEqual([403, NOT_ALLOWED])
    expect(await footprint()).toEqual(before)
  })

  it('a payout whose recipient is archived meanwhile: 403, it stays pending', async () => {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_id, project_id, period_month,
         tx_date, created_by, manager_id, manager_share_percent, manager_share_percent_source)
       VALUES ($1, 'PAYOUT', 'PENDING_PAYMENT', $2, 'USD', $3, $4, $5, now(), $3, $6, 10, 'USER_DEFAULT')`,
      [id, 300 + ++seq, SENIOR_OWNER, PROJECT_MINE, POST_CUTOFF, app.manager.id],
    )
    const before = await footprint()
    const res = await whileArchiving((recipientAdminId) =>
      app.call(app.manager, 'POST', `/api/transactions/${id}/confirm-payout`, {
        recipientAdminId,
        method: 'CASH',
      }),
    )
    expect([res.status, codeOf(res)]).toEqual([403, NOT_ALLOWED])
    expect(await footprint()).toEqual(before)
    expect(await q('SELECT status FROM transactions WHERE id = $1', [id])).toEqual([
      { status: 'PENDING_PAYMENT' },
    ])
  })

  // ── the party list ────────────────────────────────────────────────────────

  describe('GET /api/finance/cash-parties', () => {
    it('MANAGER: only active non-former ADMINs, id + displayName only', async () => {
      const res = await app.call(app.manager, 'GET', '/api/finance/cash-parties')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const parties = res.body as Record<string, unknown>[]
      expect(parties).toContainEqual({ id: app.admin.id, displayName: 'Deny spec ADMIN' })
      const ids = parties.map((p) => p.id)
      for (const absent of [ARCHIVED_ADMIN, FORMER_PARTNER, SENIOR_PARTY, app.manager.id]) {
        expect(ids).not.toContain(absent)
      }
      for (const p of parties) expect(Object.keys(p).sort()).toEqual(['displayName', 'id'])
      // Every listed id is an active, non-former ADMIN in the DB.
      const [{ bad } = { bad: -1 }] = await q<{ bad: number }>(
        `SELECT count(*)::int AS bad FROM unnest($1::uuid[]) AS u(id)
         LEFT JOIN users x ON x.id = u.id
         WHERE x.id IS NULL OR x.role <> 'ADMIN' OR x.archived_at IS NOT NULL OR x.admin_until IS NOT NULL`,
        [ids],
      )
      expect(bad).toBe(0)
    })

    it('ADMIN: the same list (unchanged role)', async () => {
      const res = await app.call(app.admin, 'GET', '/api/finance/cash-parties')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body).toContainEqual({ id: app.admin.id, displayName: 'Deny spec ADMIN' })
    })

    it.each([
      ['SENIOR', SENIOR_PARTY],
      ['JUNIOR', JUNIOR],
      ['HR', HR],
      ['DROP', DROP],
    ] as const)('%s: 403 from the handler gate', async (role, id) => {
      const res = await app.call(session(id, role), 'GET', '/api/finance/cash-parties')
      expect(deniedReason(res)).toBeNull()
    })
  })
})
