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
 * Manager-role plan PR 7b (AC 4, 6, 7, 8) over the real app and a real DB: the MANAGER expense
 * write path. In scope (PROJECT scope, a project he manages) he gets 201 and the row is his;
 * every other shape passes the `@Roles` guard and is refused by the service with a code.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-expense.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e01'
const SENIOR_ID = nsId(NS, 0x10)
const PROJECT_MINE = nsId(NS, 0x20)
const PROJECT_OTHER = nsId(NS, 0x21)
const PROJECT_NONE = nsId(NS, 0x22)
const PROJECT_ARCHIVED = nsId(NS, 0x23)
const NOTE = 'pm7b-expense'
const RECEIPT = 'https://example.com/pm7b-expense-receipt'

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })

describe.skipIf(!hasDatabaseUrl())('PR 7b — MANAGER expense write path over HTTP', () => {
  let app: ManagerDenyApp
  let seq = 0

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const rowsByNote = (note: string) =>
    q<{
      sender_id: string | null
      manager_id: string | null
      expense_scope: string
      project_id: string | null
    }>(
      `SELECT sender_id, manager_id, expense_scope, project_id FROM transactions WHERE notes = $1`,
      [note],
    )

  /** One expense body; each call gets its own note so a refusal can prove no row was written. */
  const expense = (extra: Record<string, unknown>) => ({
    idempotencyKey: randomUUID(),
    amount: 25,
    currency: 'USD',
    category: 'Hosting',
    receiptExternalUrl: RECEIPT,
    notes: `${NOTE}-${++seq}`,
    ...extra,
  })

  async function cleanup() {
    const scope = `notes LIKE '${NOTE}-%'`
    await q(
      `DELETE FROM transaction_audit_log WHERE target_id IN (SELECT id FROM transactions WHERE ${scope})`,
    )
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION'
         AND subject_id IN (SELECT id FROM transactions WHERE ${scope})`,
    )
    await q(`DELETE FROM transactions WHERE ${scope}`)
    const projects = [PROJECT_MINE, PROJECT_OTHER, PROJECT_NONE, PROJECT_ARCHIVED]
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [projects])
    await q(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'PM7b senior', 'SENIOR')`,
      [SENIOR_ID, `senior-${NS}@pm7b.spec`],
    )
    for (const [id, managerId, archived] of [
      [PROJECT_MINE, app.manager.id, false],
      [PROJECT_OTHER, app.otherManager.id, false],
      [PROJECT_NONE, null, false],
      [PROJECT_ARCHIVED, app.manager.id, true],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, archived_at)
         VALUES ($1, $2, 'PM7b Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, CASE WHEN $5 THEN now() END)`,
        [id, `PM7b expense ${id.slice(-2)}`, SENIOR_ID, managerId, archived],
      )
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const post = (who: Session, body: Record<string, unknown>) =>
    app.call(who, 'POST', '/api/transactions/expense', body)

  async function expectRefused(who: Session, body: Record<string, unknown>, code: string) {
    const res = await post(who, body)
    expect(deniedReason(res)).toBeNull()
    expect((res.body as { code?: string }).code).toBe(code)
    expect(await rowsByNote(body.notes as string)).toEqual([])
  }

  it('AC 4: a PROJECT expense on his own project is written, paid by him, with his snapshot', async () => {
    const body = expense({ expenseScope: 'PROJECT', projectId: PROJECT_MINE })
    const res = await post(app.manager, body)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await rowsByNote(body.notes)).toEqual([
      {
        sender_id: app.manager.id,
        manager_id: app.manager.id,
        expense_scope: 'PROJECT',
        project_id: PROJECT_MINE,
      },
    ])
  })

  it('Task 1.1: a replay gives him his row only while he manages its project', async () => {
    const body = expense({ expenseScope: 'PROJECT', projectId: PROJECT_MINE })
    const first = await post(app.manager, body)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const again = await post(app.manager, body)
    expect(again.status).toBe(201)
    expect((again.body as { id: string }).id).toBe((first.body as { id: string }).id)

    const setManager = (id: string) =>
      q(`UPDATE projects SET manager_id = $2 WHERE id = $1`, [PROJECT_MINE, id])
    await setManager(app.otherManager.id)
    try {
      const late = await post(app.manager, body)
      expect(late.status).toBe(403)
      expect(late.body).toMatchObject({ code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' })
      expect(late.body).not.toHaveProperty('id')
    } finally {
      await setManager(app.manager.id)
    }
    expect(await rowsByNote(body.notes)).toHaveLength(1)
  })

  // #1615 g3 keeps the row of an archived project readable for him; a replay is not a read.
  it('Task 1.1: a project archived between two attempts refuses the replay like a create', async () => {
    const body = expense({ expenseScope: 'PROJECT', projectId: PROJECT_MINE })
    expect((await post(app.manager, body)).status).toBe(201)

    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJECT_MINE])
    try {
      const replay = await post(app.manager, body)
      const create = await post(app.manager, { ...body, idempotencyKey: randomUUID() })
      expect(replay.status).toBe(403)
      expect(replay.body).toMatchObject({ code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' })
      expect({ status: create.status, body: create.body }).toEqual({
        status: replay.status,
        body: replay.body,
      })
    } finally {
      await q(`UPDATE projects SET archived_at = NULL WHERE id = $1`, [PROJECT_MINE])
    }
    expect(await rowsByNote(body.notes)).toHaveLength(1)
  })

  it("AC 4: another manager's project is refused by the service", async () => {
    await expectRefused(
      app.manager,
      expense({ expenseScope: 'PROJECT', projectId: PROJECT_OTHER }),
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
  })

  it('AC 4: a project with no manager is refused by the service', async () => {
    await expectRefused(
      app.manager,
      expense({ expenseScope: 'PROJECT', projectId: PROJECT_NONE }),
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
  })

  it('AC 4: his own archived project is refused (out of his scope, owner Q1)', async () => {
    await expectRefused(
      app.manager,
      expense({ expenseScope: 'PROJECT', projectId: PROJECT_ARCHIVED }),
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
  })

  it('AC 7: a GENERAL expense, explicit or by an absent scope, is ADMIN only', async () => {
    await expectRefused(
      app.manager,
      expense({ expenseScope: 'GENERAL' }),
      'FINANCE_MANAGER_CASH_ADMIN_ONLY',
    )
    await expectRefused(app.manager, expense({}), 'FINANCE_MANAGER_CASH_ADMIN_ONLY')
  })

  // Manager finance parity (D4 / D-EXP): his own MANAGER_SETTLEMENT is written, paid by him or by
  // the named active ADMIN; another manager's stays ADMIN only.
  it('parity: his own MANAGER_SETTLEMENT is written, sender = him or the named payer', async () => {
    for (const [extra, sender] of [
      [{}, app.manager.id],
      [{ payerAdminId: app.admin.id }, app.admin.id],
    ] as const) {
      const body = expense({
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: app.manager.id,
        ...extra,
      })
      const res = await post(app.manager, body)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await rowsByNote(body.notes)).toEqual([
        {
          sender_id: sender,
          manager_id: app.manager.id,
          expense_scope: 'MANAGER_SETTLEMENT',
          project_id: null,
        },
      ])
      // Owner 2026-12-27: he reads an expense the ADMIN paid as paid by the company.
      const url = `/api/transactions/${(res.body as { id: string }).id}`
      const own = sender === app.manager.id
      expect((await app.call(app.manager, 'GET', url)).body).toMatchObject({
        senderId: own ? sender : null,
        senderLabel: own ? null : 'CheekyCheeseIT',
      })
      expect((await app.call(app.admin, 'GET', url)).body).toMatchObject({
        senderId: sender,
        senderLabel: null,
      })
    }
  })

  // Fix round 3 (SR3 LOW-1 / LOW-2): Zod `.uuid()` admits upper case; the stored id is lower case.
  it('fix round 3: upper-case own ids — MANAGER settlement is 201, ADMIN payer retry replays', async () => {
    const settlement = expense({
      expenseScope: 'MANAGER_SETTLEMENT',
      managerId: app.manager.id.toUpperCase(),
    })
    const res = await post(app.manager, settlement)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await rowsByNote(settlement.notes)).toEqual([
      expect.objectContaining({ sender_id: app.manager.id, manager_id: app.manager.id }),
    ])

    const own = expense({ payerAdminId: app.admin.id })
    const first = await post(app.admin, own)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const retry = await post(app.admin, { ...own, payerAdminId: app.admin.id.toUpperCase() })
    expect(retry.status, JSON.stringify(retry.body)).toBe(201)
    expect(retry.body).toEqual(first.body)
    expect(await rowsByNote(own.notes)).toHaveLength(1)
  })

  // SR-M-1 / CR-M-1: the payer is part of the intent; the same key naming another payer is refused.
  it('fix round 1: the same key with another payerAdminId is 409 INTENT_MISMATCH, one row', async () => {
    const body = expense({ expenseScope: 'MANAGER_SETTLEMENT', managerId: app.manager.id })
    const first = await post(app.manager, body)
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    const again = await post(app.manager, { ...body, payerAdminId: app.admin.id })
    expect(again.status).toBe(409)
    expect(again.body).toMatchObject({
      code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
      reason: 'INTENT_MISMATCH',
      existingTransactionId: (first.body as { id: string }).id,
    })
    expect(await rowsByNote(body.notes)).toEqual([
      expect.objectContaining({ sender_id: app.manager.id }),
    ])
  })

  // SP-5 (owner decision 2026-12-15): naming the payer is MANAGER-only.
  it('fix round 1: an ADMIN naming another payer is 403 PAYER_MUST_BE_SELF, no row', async () => {
    await expectRefused(
      app.admin,
      expense({ payerAdminId: app.manager.id }),
      'FINANCE_EXPENSE_PAYER_MUST_BE_SELF',
    )
  })

  it('fix round 1: an ADMIN naming himself and a MANAGER naming the ADMIN are written', async () => {
    const own = expense({ payerAdminId: app.admin.id })
    expect((await post(app.admin, own)).status).toBe(201)
    expect((await rowsByNote(own.notes))[0]).toMatchObject({ sender_id: app.admin.id })

    const named = expense({
      expenseScope: 'PROJECT',
      projectId: PROJECT_MINE,
      payerAdminId: app.admin.id,
    })
    const res = await post(app.manager, named)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect((await rowsByNote(named.notes))[0]).toMatchObject({
      sender_id: app.admin.id,
      manager_id: app.manager.id,
    })
  })

  it("AC 7: another manager's MANAGER_SETTLEMENT is ADMIN only", async () => {
    await expectRefused(
      app.manager,
      expense({ expenseScope: 'MANAGER_SETTLEMENT', managerId: app.otherManager.id }),
      'FINANCE_MANAGER_CASH_ADMIN_ONLY',
    )
  })

  // Company-account removal S2: COMPANY_ACCOUNT is no funding source any more. The schema
  // refuses it (400) for every role, before any role check, and nothing is written (AC 1).
  it('AC 8 (S2): company-account funding is rejected by the schema for every role (400), nothing written', async () => {
    for (const who of [app.admin, app.manager]) {
      const body = expense({
        expenseScope: 'PROJECT',
        projectId: PROJECT_MINE,
        fundingSource: 'COMPANY_ACCOUNT',
        currency: 'USDT',
        receiptExternalUrl: `https://etherscan.io/tx/0x${'a'.repeat(64)}`,
      })
      const res = await post(who, body)
      expect(res.status).toBe(400)
      // The Zod filter lists field paths only to an ADMIN; other roles get the bare 400.
      expect((res.body as { errors?: { path: string }[] }).errors?.map((e) => e.path)).toEqual(
        who === app.admin ? ['fundingSource'] : undefined,
      )
      expect(await rowsByNote(body.notes)).toEqual([])
    }
  })

  it('AC 6: a date older than the policy window is refused (400), as for any non-exempt role', async () => {
    const body = expense({ expenseScope: 'PROJECT', projectId: PROJECT_MINE, txDate: kyivDay(-40) })
    const res = await post(app.manager, body)
    expect(res.status).toBe(400)
    expect((res.body as { code?: string }).code).toBe('FINANCE_TX_DATE_TOO_OLD')
    expect(await rowsByNote(body.notes)).toEqual([])
  })

  it('ADMIN unchanged: a GENERAL expense and one on any project are written as before', async () => {
    const general = expense({})
    expect((await post(app.admin, general)).status).toBe(201)
    expect((await rowsByNote(general.notes))[0]).toMatchObject({
      sender_id: app.admin.id,
      expense_scope: 'GENERAL',
      manager_id: null,
    })
    const other = expense({ expenseScope: 'PROJECT', projectId: PROJECT_OTHER })
    expect((await post(app.admin, other)).status).toBe(201)
    expect((await rowsByNote(other.notes))[0]).toMatchObject({ manager_id: app.otherManager.id })
  })

  // Owner decision D-2 (backlog 329).
  it('an ADMIN gives a reason for a date outside the window, and the reason is in the journal', async () => {
    expect(await post(app.admin, expense({ txDate: kyivDay(-40) }))).toMatchObject({
      status: 400,
      body: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED' },
    })
    const res = await post(
      app.admin,
      expense({ txDate: kyivDay(-40), backdateReason: 'late statement' }),
    )
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const journal = await q(
      `SELECT actor_id, metadata FROM transaction_audit_log
       WHERE target_id = $1 AND action = 'TX_DATE_BACKDATED'`,
      [(res.body as { id: string }).id],
    )
    expect(journal).toEqual([
      {
        actor_id: app.admin.id,
        metadata: { txDate: kyivDay(-40), backdateReason: 'late statement' },
      },
    ])
  })

  it('an ADMIN cannot date an expense in the future', async () => {
    const body = expense({ txDate: kyivDay(1) })
    expect(await post(app.admin, body)).toMatchObject({
      status: 400,
      body: { code: 'FINANCE_TX_DATE_IN_FUTURE' },
    })
    expect(await rowsByNote(body.notes)).toEqual([])
  })
})
