import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: the MANAGER salary write
 * paths (`POST /transactions/salary`, `PATCH /transactions/:id/pay`). Owner 2026-12-20: he creates
 * and pays the post-cutoff salary of any active JUNIOR or HR but himself, and still pays a row of
 * his own snapshot whatever the receiver role.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-salary.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e03'
const JUNIOR_MINE = nsId(NS, 0x10)
const JUNIOR_OTHER = nsId(NS, 0x11)
const PROJECT_MINE = nsId(NS, 0x20)
const PROJECT_OTHER = nsId(NS, 0x21)
const PROJECT_ARCHIVED = nsId(NS, 0x22)
const JUNIOR_MIXED = nsId(NS, 0x12)
const PROJECT_UNMANAGED = nsId(NS, 0x23)
const JUNIORS = [JUNIOR_MINE, JUNIOR_OTHER, JUNIOR_MIXED]
const PROJECTS = [PROJECT_MINE, PROJECT_OTHER, PROJECT_ARCHIVED, PROJECT_UNMANAGED]
const POST_CUTOFF = '2026-12'
const LEGACY = '2026-11'
const RECEIPT = 'https://example.com/pm7b-salary-receipt'
const PNG = {
  name: 'pm7b-salary-receipt.png',
  mimeType: 'image/png',
  content: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
}

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code
const idOf = (res: { body: unknown }) => (res.body as { id: string }).id

describe.skipIf(!hasDatabaseUrl())('PR 7b — MANAGER salary write paths over HTTP', () => {
  let app: ManagerDenyApp

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const rowByKey = async (key: string) =>
    (
      await q<{ manager_id: string | null; created_by: string }>(
        `SELECT manager_id, created_by FROM transactions WHERE type = 'SALARY' AND idempotency_key = $1`,
        [key],
      )
    )[0]

  const rowById = async (id: string) =>
    (
      await q<{ status: string; sender_id: string | null; funding_source: string | null }>(
        `SELECT status, sender_id, funding_source FROM transactions WHERE id = $1`,
        [id],
      )
    )[0]

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE receiver_id = ANY($1::uuid[])`
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [JUNIORS])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [JUNIORS])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [JUNIORS],
    )
    await q(`DELETE FROM transactions WHERE receiver_id = ANY($1::uuid[])`, [JUNIORS])
    await q(`DELETE FROM documents WHERE owner_id = ANY($1::uuid[])`, [JUNIORS])
    await q(`DELETE FROM salary_month_initializations WHERE receiver_id = ANY($1::uuid[])`, [
      JUNIORS,
    ])
    await q(`DELETE FROM project_members WHERE project_id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [JUNIORS])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    for (const id of JUNIORS) {
      await q(
        `INSERT INTO users (id, email, display_name, role, monthly_salary)
         VALUES ($1, $2, 'PM7b junior', 'JUNIOR', 500)`,
        [id, `junior-${id.slice(-2)}-${NS}@pm7b.spec`],
      )
    }
    for (const [id, managerId] of [
      [PROJECT_MINE, app.manager.id],
      [PROJECT_OTHER, app.otherManager.id],
      [PROJECT_ARCHIVED, app.manager.id],
      [PROJECT_UNMANAGED, null],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
         VALUES ($1, $2, 'PM7b Co', 'Other', now(), $3, 1000, 'ACTIVE', $4)`,
        [id, `PM7b salary ${id.slice(-2)}`, app.admin.id, managerId],
      )
    }
    await q(
      `INSERT INTO project_members (project_id, user_id, joined_at)
       VALUES ($1, $2, '2026-01-01'), ($3, $4, '2026-01-01')`,
      [PROJECT_MINE, JUNIOR_MINE, PROJECT_OTHER, JUNIOR_OTHER],
    )
    await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [PROJECT_ARCHIVED])
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const createSalary = (who: Session, extra: Record<string, unknown> = {}) => {
    const body = {
      receiverId: JUNIOR_MINE,
      amount: 500,
      salaryMonth: POST_CUTOFF,
      idempotencyKey: randomUUID(),
      ...extra,
    }
    return app.call(who, 'POST', '/api/transactions/salary', body).then((res) => ({ res, body }))
  }

  /** A PENDING salary row seeded straight in the DB (the create path is tested above). */
  async function seedPending(receiverId: string, salaryMonth: string, managerId: string | null) {
    const id = randomUUID()
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, receiver_id, salary_month, period_month,
         salary_origin, salary_creation_intent, idempotency_key, tx_date, created_by, manager_id,
         manager_share_percent, manager_share_percent_source)
       VALUES ($1, 'SALARY', 'PENDING', 500, 'USD', $2, $3, $3, 'MANUAL', '{}'::jsonb, $1, now(), $4, $5,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 10 END,
         CASE WHEN $5::uuid IS NULL THEN NULL ELSE 'USER_DEFAULT' END)`,
      [id, receiverId, salaryMonth, app.admin.id, managerId],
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

  async function expectPayRefused(
    who: Session,
    id: string,
    extra: Record<string, unknown>,
    code: string,
  ) {
    const res = await pay(who, id, extra)
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe(code)
    expect((await rowById(id))?.status).toBe('PENDING')
  }

  describe('createSalary', () => {
    it("AC 4: his junior's post-cutoff salary is recorded with his snapshot", async () => {
      const { res, body } = await createSalary(app.manager)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await rowByKey(body.idempotencyKey)).toEqual({
        manager_id: app.manager.id,
        created_by: app.manager.id,
      })
    })

    it("owner 2026-12-20: another manager's junior is recorded, the snapshot stays that manager's", async () => {
      const { res, body } = await createSalary(app.manager, { receiverId: JUNIOR_OTHER })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await rowByKey(body.idempotencyKey)).toEqual({
        manager_id: app.otherManager.id,
        created_by: app.manager.id,
      })
    })

    it('AC 4: a legacy month (no snapshot) is refused by the service', async () => {
      const { res, body } = await createSalary(app.manager, { salaryMonth: LEGACY })
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect(await rowByKey(body.idempotencyKey)).toBeUndefined()
    })

    it('AC 6: a date older than the window is refused', async () => {
      const { res, body } = await createSalary(app.manager, { txDate: kyivDay(-40) })
      expect(res.status).toBe(400)
      expect(codeOf(res)).toBe('FINANCE_TX_DATE_TOO_OLD')
      expect(await rowByKey(body.idempotencyKey)).toBeUndefined()
    })

    it("AC 4: replaying an ADMIN's key is refused, his own replays", async () => {
      const admins = await createSalary(app.admin, { receiverId: JUNIOR_OTHER })
      expect(admins.res.status, JSON.stringify(admins.res.body)).toBe(201)
      const { res } = await createSalary(app.manager, admins.body)
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')

      const mine = await createSalary(app.manager)
      expect(mine.res.status).toBe(201)
      const again = await createSalary(app.manager, mine.body)
      expect(again.res.status).toBe(201)
      expect(idOf(again.res)).toBe(idOf(mine.res))
    })

    it('an ADMIN books a legacy month for any junior; an old date needs a reason, a planned day does not', async () => {
      const legacy = (extra: Record<string, unknown>) =>
        createSalary(app.admin, { receiverId: JUNIOR_OTHER, salaryMonth: LEGACY, ...extra })
      const refused = await legacy({ txDate: kyivDay(-40) })
      expect(`${refused.res.status} ${codeOf(refused.res)}`).toBe(
        '400 FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED',
      )
      for (const extra of [
        { txDate: kyivDay(-40), backdateReason: 'late statement' },
        { txDate: kyivDay(5) },
      ]) {
        const { res } = await legacy(extra)
        expect(res.status, JSON.stringify(res.body)).toBe(201)
      }
    })
  })

  describe('paySalary', () => {
    it('AC 4 + 8: he pays his own row from his own pocket', async () => {
      const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      for (const extra of [{}, { payerAdminId: app.manager.id }]) {
        const target = extra.payerAdminId
          ? await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
          : id
        const res = await pay(app.manager, target, extra)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await rowById(target)).toEqual({
          status: 'PAID',
          sender_id: app.manager.id,
          funding_source: 'ADMIN_PERSONAL',
        })
      }
    })

    // Item 3 (fix round 2): a cron row of his archived project left his read scope, so paying it
    // would commit and then 403 on the read-back; it is refused before the write instead.
    it('item 3: a salary row of his archived project is refused and stays PENDING', async () => {
      const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      await q(`UPDATE transactions SET project_id = $1 WHERE id = $2`, [PROJECT_ARCHIVED, id])
      await expectPayRefused(app.manager, id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      const live = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      await q(`UPDATE transactions SET project_id = $1 WHERE id = $2`, [PROJECT_MINE, live])
      const res = await pay(app.manager, live)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
    })

    // Owner D-PAY-SCOPE (fix round 5): any receiver role in his scope, except himself, is payable
    // and named in his list; this reverts the fix-4 JUNIOR-only narrowing.
    it.each(['HR', 'SENIOR'])(
      'D-PAY-SCOPE: a row whose receiver is %s is paid (200) and named in his list',
      async (role) => {
        const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
        await q(`UPDATE users SET role = $1 WHERE id = $2`, [role, JUNIOR_MINE])
        try {
          const list = await app.call(app.manager, 'GET', '/api/transactions')
          const rows = list.body as { id: string; receiverName: string | null }[]
          expect(rows.find((r) => r.id === id)?.receiverName).toBe('PM7b junior')
          const res = await pay(app.manager, id)
          expect(res.status, JSON.stringify(res.body)).toBe(200)
          expect((await rowById(id))?.status).toBe('PAID')
        } finally {
          await q(`UPDATE users SET role = 'JUNIOR' WHERE id = $1`, [JUNIOR_MINE])
        }
      },
    )

    it('D-PAY-SCOPE: his own salary is refused, stays PENDING and is not named', async () => {
      const id = await seedPending(app.manager.id, POST_CUTOFF, app.manager.id)
      try {
        await expectPayRefused(app.manager, id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
        const list = await app.call(app.manager, 'GET', '/api/transactions')
        const rows = list.body as { id: string; receiverName: string | null }[]
        expect(rows.find((r) => r.id === id)?.receiverName ?? null).toBeNull()
      } finally {
        await q(`DELETE FROM transaction_audit_log WHERE target_id = $1`, [id])
        await q(`DELETE FROM transactions WHERE id = $1`, [id])
      }
    })

    it("owner 2026-12-20: another manager's row is paid from his pocket, the snapshot stays", async () => {
      const id = await seedPending(JUNIOR_OTHER, POST_CUTOFF, app.otherManager.id)
      const res = await pay(app.manager, id)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await q(`SELECT sender_id, manager_id FROM transactions WHERE id = $1`, [id])).toEqual(
        [{ sender_id: app.manager.id, manager_id: app.otherManager.id }],
      )
    })

    it('SR-M-2: a missing row is the same 403 as a foreign one', async () => {
      const res = await pay(app.manager, ABSENT_ID)
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
    })

    it('AC 4: a legacy row of his junior (no snapshot) is refused by the service', async () => {
      const id = await seedPending(JUNIOR_MINE, LEGACY, null)
      await expectPayRefused(app.manager, id, {}, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
    })

    // Manager finance parity (D2 / D-AUDIT): he may name an active ADMIN as the payer; the row
    // debits that ADMIN and the PAY entry names him as the paying manager.
    it('parity: an active ADMIN as the payer is written, his PAY entry names him', async () => {
      const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      const res = await pay(app.manager, id, { payerAdminId: app.admin.id })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await rowById(id)).toEqual({
        status: 'PAID',
        sender_id: app.admin.id,
        funding_source: 'ADMIN_PERSONAL',
      })
      const entries = await q<{ actor_id: string; metadata: Record<string, unknown> }>(
        `SELECT actor_id, metadata FROM transaction_audit_log WHERE target_id = $1 AND action = 'PAY'`,
        [id],
      )
      expect(entries).toHaveLength(1)
      expect(entries[0]).toMatchObject({
        actor_id: app.manager.id,
        metadata: { payingManagerId: app.manager.id },
      })
    })

    // Company-account removal S2: COMPANY_ACCOUNT is no salary funding any more. The schema
    // refuses it (400) for every role, before any role check; the salary stays PENDING (AC 1).
    it('AC 8 (S2): company-account funding is rejected by the schema for every role (400)', async () => {
      for (const who of [app.admin, app.manager]) {
        const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
        const res = await pay(who, id, {
          fundingSource: 'COMPANY_ACCOUNT',
          currency: 'USDT',
          receiptExternalUrl: `https://etherscan.io/tx/0x${'b'.repeat(64)}`,
        })
        expect(res.status).toBe(400)
        // The Zod filter lists field paths only to an ADMIN; other roles get the bare 400.
        expect((res.body as { errors?: { path: string }[] }).errors?.map((e) => e.path)).toEqual(
          who === app.admin ? ['fundingSource'] : undefined,
        )
        expect((await rowById(id))?.status).toBe('PENDING')
      }
    })

    it('AC 6: a payment date older than the window is refused', async () => {
      const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      const res = await pay(app.manager, id, { txDate: kyivDay(-40) })
      expect(res.status).toBe(400)
      expect(codeOf(res)).toBe('FINANCE_TX_DATE_TOO_OLD')
      expect((await rowById(id))?.status).toBe('PENDING')
    })

    it("ADMIN unchanged: he pays another manager's row and a legacy row", async () => {
      for (const id of [
        await seedPending(JUNIOR_OTHER, POST_CUTOFF, app.otherManager.id),
        await seedPending(JUNIOR_MINE, LEGACY, null),
      ]) {
        const res = await pay(app.admin, id)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect((await rowById(id))?.sender_id).toBe(app.admin.id)
      }
    })

    // SR-M-5 (fix round 4): a RECEIPT upload on his salary row is bound by the pay path while the
    // row is PENDING; once he paid it, no path of his binds one (an attach after pay is ADMIN only),
    // so the upload is the scope 403 before any storage write instead of an orphaned file.
    it('SR-M-5: a receipt uploads on his PENDING salary, never on one he already paid', async () => {
      const { S3Service } = requireCompiled<{
        S3Service: abstract new (...a: never[]) => { upload: (...a: unknown[]) => Promise<void> }
      }>('documents/s3.service')
      const s3Upload = vi.fn(async () => undefined)
      const spy = vi.spyOn(app.get(S3Service), 'upload').mockImplementation(s3Upload)
      const upload = (transactionId: string) =>
        app.upload(app.manager, '/api/documents', { category: 'RECEIPT', transactionId }, PNG)
      try {
        const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
        const pending = await upload(id)
        expect(pending.status, JSON.stringify(pending.body)).toBe(201)
        expect(s3Upload).toHaveBeenCalled()

        expect((await pay(app.manager, id)).status).toBe(200)
        s3Upload.mockClear()
        const paid = await upload(id)
        expect(deniedReason(paid)).toBeNull()
        expect(paid.status).toBe(403)
        expect(codeOf(paid)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
        expect(s3Upload).not.toHaveBeenCalled()

        // SO-3 (fix round 5): the gate is the full pay predicate, so a PENDING row whose receiver is
        // archived (pay answers RECEIVER_ARCHIVED) takes no file either.
        const archived = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
        await q(`UPDATE users SET archived_at = now() WHERE id = $1`, [JUNIOR_MINE])
        try {
          const refused = await upload(archived)
          expect(refused.status).toBe(403)
          expect(codeOf(refused)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
          expect(s3Upload).not.toHaveBeenCalled()
        } finally {
          await q(`UPDATE users SET archived_at = NULL WHERE id = $1`, [JUNIOR_MINE])
        }
      } finally {
        spy.mockRestore()
      }
    })
  })

  describe('QA-MED-1: the duplicate-salary read of his salary form', () => {
    const MONTH = '2027-02'
    const partsOf = async (who: Session, month: string) => {
      const res = await app.call(
        who,
        'GET',
        `/api/finance/salary-parts?receiverId=${JUNIOR_MINE}&month=${month}`,
      )
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (res.body as { parts: { id: string }[] }).parts.map((p) => p.id).sort()
    }

    it("he sees every part of a junior he may pay, another manager's too, never a legacy month", async () => {
      const mine = await seedPending(JUNIOR_MINE, MONTH, app.manager.id)
      const other = await seedPending(JUNIOR_MINE, MONTH, app.otherManager.id)
      const legacy = await seedPending(JUNIOR_MINE, LEGACY, app.manager.id)

      expect(await partsOf(app.manager, MONTH)).toEqual([mine, other].sort())
      expect(await partsOf(app.otherManager, MONTH)).toEqual([mine, other].sort())
      expect(await partsOf(app.manager, LEGACY)).toEqual([])
      // ADMIN unchanged: every live part of that person and month
      expect(await partsOf(app.admin, MONTH)).toEqual([mine, other].sort())
      expect(await partsOf(app.admin, LEGACY)).toContain(legacy)
    })

    // #1615 g3 (owner 2026-12-10, supersedes Q1): his archived project's rows are readable.
    it('item 1 (SR-M-4): a part on his archived project is read by him and by ADMIN', async () => {
      const month = '2027-03'
      const archived = await seedPending(JUNIOR_MINE, month, app.manager.id)
      await q(`UPDATE transactions SET project_id = $1 WHERE id = $2`, [PROJECT_ARCHIVED, archived])
      expect(await partsOf(app.manager, month)).toEqual([archived])
      expect(await partsOf(app.admin, month)).toEqual([archived])
    })
  })

  // D-PAYEE (owner, fix round 3): on a salary row he may pay, he sees who he pays; every other
  // counterparty in his list stays masked.
  describe('D-PAYEE: the receiver name in his list', () => {
    it('shows the junior on exactly the salary rows he may pay, a manual row with no project included', async () => {
      const payable = await seedPending(JUNIOR_MINE, '2027-04', app.manager.id)
      await q(`UPDATE transactions SET project_id = $1 WHERE id = $2`, [PROJECT_MINE, payable])
      // QA-MED-2 (fix round 4): his manual row with no project is one the pay path accepts, so the
      // payee shows on it as well (`isManagerSalaryRow` is the gate of both).
      const noProject = await seedPending(JUNIOR_MINE, '2027-04', app.manager.id)
      const payNoProject = await pay(app.manager, noProject)
      expect(payNoProject.status, JSON.stringify(payNoProject.body)).toBe(200)
      const manual = await seedPending(JUNIOR_MINE, '2027-04', app.manager.id)
      const onArchived = await seedPending(JUNIOR_MINE, '2027-04', app.manager.id)
      await q(`UPDATE transactions SET project_id = $1 WHERE id = $2`, [
        PROJECT_ARCHIVED,
        onArchived,
      ])

      const res = await app.call(app.manager, 'GET', '/api/transactions')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const rows = res.body as {
        id: string
        type: string
        projectId: string | null
        receiverName: string | null
      }[]
      expect(rows.find((r) => r.id === payable)?.receiverName).toBe('PM7b junior')
      expect(rows.find((r) => r.id === manual)?.receiverName).toBe('PM7b junior')
      // Paid ones included: the owner's rule is the row's scope, not its status.
      expect(rows.find((r) => r.id === noProject)?.receiverName).toBe('PM7b junior')
      // A name shows only on his salary rows with no project or his live project. #1615 g3: an
      // archived project's row is in his list now (read-only), still without the payee name.
      const named = rows.filter((r) => r.receiverName !== null)
      expect(
        named.every(
          (r) => r.type === 'SALARY' && (r.projectId === null || r.projectId === PROJECT_MINE),
        ),
      ).toBe(true)
      expect(rows.find((r) => r.id === onArchived)?.receiverName).toBeNull()
    })
  })

  // Fix round 6: a receipt already on his salary row (SO-6), and a PAY entry that lands after an
  // ADMIN's REPLACE (SO-4).
  describe('a receipt already on the row', () => {
    const ADMIN_LINK = 'https://example.com/pm7b-admin-receipt'
    const receiptOf = async (id: string) =>
      (
        await q<{ url: string | null }>(
          `SELECT receipt_external_url AS url FROM transactions WHERE id = $1`,
          [id],
        )
      )[0]?.url
    const journal = (id: string, actor: string, action: string, newExtUrl: string, at = 'now()') =>
      q(
        `INSERT INTO transaction_audit_log (actor_id, target_id, action, metadata, created_at)
         VALUES ($1, $2, $3, jsonb_build_object('newDocId', null, 'newExtUrl', $4::text), ${at})`,
        [actor, id, action, newExtUrl],
      )
    async function seedWithAdminLink() {
      const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [ADMIN_LINK, id])
      await journal(id, app.admin.id, 'ATTACH', ADMIN_LINK)
      return id
    }
    const listRow = async (id: string) => {
      const res = await app.call(app.manager, 'GET', '/api/transactions')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (
        res.body as {
          id: string
          receiptExternalUrl: string | null
          canAttachReceipt?: boolean | null
        }[]
      ).find((r) => r.id === id)
    }

    // Fix round 10 (CPY-L-1): his stale dialog sends his own receipt over the ADMIN's one that landed
    // meanwhile: the 409 that tells him to refresh, not the scope 403; nothing is written.
    it("SO-6: he never pays over an ADMIN's receipt (409); it stays, and the row stays PENDING", async () => {
      const id = await seedWithAdminLink()
      const res = await pay(app.manager, id)
      expect(res.status, JSON.stringify(res.body)).toBe(409)
      expect(codeOf(res)).toBe('FINANCE_MANAGER_RECEIPT_CHANGED')
      expect((await rowById(id))?.status).toBe('PENDING')
      expect(await receiptOf(id)).toBe(ADMIN_LINK)
      const journaled = await q<{ action: string }>(
        `SELECT action FROM transaction_audit_log WHERE target_id = $1 ORDER BY created_at`,
        [id],
      )
      expect(journaled.map((r) => r.action)).toEqual(['ATTACH'])
    })

    // Owner decision 2026-12-08 (fix round 7, SO-1): without a receipt he pays it, and the ADMIN's
    // receipt stays on the row unchanged; it is still never his to read (D-RECEIPT).
    it('SO-1: without a receipt he pays it; the ADMIN receipt stays, still masked from him', async () => {
      const id = await seedWithAdminLink()
      expect(await listRow(id)).toMatchObject({ payKeepsReceipt: true, receiptExternalUrl: null })
      const res = await pay(app.manager, id, { receiptExternalUrl: undefined })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect((await rowById(id))?.status).toBe('PAID')
      expect(await receiptOf(id)).toBe(ADMIN_LINK)
      const [entry] = await q<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM transaction_audit_log WHERE target_id = $1 AND action = 'PAY'`,
        [id],
      )
      expect(entry?.metadata).toMatchObject({ newDocId: null, newExtUrl: null })
      expect((await listRow(id))?.receiptExternalUrl).toBeNull()
      // Fix round 8 (SO7 SO-1): the pay response is his list's projection too.
      expect(res.body).toMatchObject({ id, status: 'PAID', receiptExternalUrl: null })
    })

    // Fix round 9 (SO8 SO-1, CPY-M-1; Master A1 withdraws the fix-8 QA-LOW-9 rule): the kept
    // receipt stays unchanged in every currency (owner keep-receipt decision); no USDT rule on it.
    describe('a kept receipt in USDT', () => {
      async function seedKept(kept: { file: true } | { url: string }) {
        const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
        if ('file' in kept) {
          const [doc] = await q<{ id: string }>(
            `INSERT INTO documents (owner_id, category, name, s3_key, size_bytes, mime_type, uploaded_by)
             VALUES ($1, 'RECEIPT', 'r.pdf', $2, 1, 'application/pdf', $3) RETURNING id`,
            [JUNIOR_MINE, `pm9-salary/${id}`, app.admin.id],
          )
          await q(`UPDATE transactions SET receipt_document_id = $1 WHERE id = $2`, [doc!.id, id])
        } else {
          await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [kept.url, id])
          await journal(id, app.admin.id, 'ATTACH', kept.url)
        }
        return id
      }
      const receiptRow = async (id: string) =>
        (
          await q<{ doc: string | null; url: string | null }>(
            `SELECT receipt_document_id AS doc, receipt_external_url AS url FROM transactions WHERE id = $1`,
            [id],
          )
        )[0]

      it.each([
        ['a kept file', { file: true } as const],
        ['a kept plain link', { url: ADMIN_LINK }],
      ])('%s pays in USDT and the row keeps the ADMIN receipt', async (_l, kept) => {
        const id = await seedKept(kept)
        const before = await receiptRow(id)
        const res = await pay(app.manager, id, { receiptExternalUrl: undefined, currency: 'USDT' })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect((await rowById(id))?.status).toBe('PAID')
        expect(await receiptRow(id)).toEqual(before)
        expect(before?.doc ?? before?.url).toBeTruthy()
      })
    })

    // Fix round 10 (CPY-L-1): the ADMIN link landed after his dialog opened, so the answer is the 409
    // (refresh), not the scope 403; nothing is stored either way.
    it('SO-1: a receipt upload on that row is the 409 before any storage write', async () => {
      const { S3Service } = requireCompiled<{
        S3Service: abstract new (...a: never[]) => { upload: (...a: unknown[]) => Promise<void> }
      }>('documents/s3.service')
      const s3Upload = vi.fn(async () => undefined)
      const spy = vi.spyOn(app.get(S3Service), 'upload').mockImplementation(s3Upload)
      const docs = async () =>
        (
          await q<{ n: number }>(
            `SELECT count(*)::int AS n FROM documents WHERE uploaded_by = $1`,
            [app.manager.id],
          )
        )[0]?.n
      try {
        const id = await seedWithAdminLink()
        const before = await docs()
        const res = await app.upload(
          app.manager,
          '/api/documents',
          { category: 'RECEIPT', transactionId: id },
          PNG,
        )
        expect(res.status, JSON.stringify(res.body)).toBe(409)
        expect(codeOf(res)).toBe('FINANCE_MANAGER_RECEIPT_CHANGED')
        expect(s3Upload).not.toHaveBeenCalled()
        expect(await docs()).toBe(before)
        expect(await receiptOf(id)).toBe(ADMIN_LINK)
      } finally {
        spy.mockRestore()
      }
    })

    it('SO-6: ADMIN unchanged, he pays over any receipt', async () => {
      const id = await seedWithAdminLink()
      const res = await pay(app.admin, id)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await receiptOf(id)).toBe(RECEIPT)
    })

    it("SO-4: his late PAY entry never makes an ADMIN's later receipt his", async () => {
      const id = await seedPending(JUNIOR_MINE, POST_CUTOFF, app.manager.id)
      const paid = await pay(app.manager, id)
      expect(paid.status, JSON.stringify(paid.body)).toBe(200)
      const [entry] = await q<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM transaction_audit_log WHERE target_id = $1 AND action = 'PAY'`,
        [id],
      )
      expect(entry?.metadata).toMatchObject({ newDocId: null, newExtUrl: RECEIPT })
      expect((await listRow(id))?.receiptExternalUrl).toBe(RECEIPT)

      // An ADMIN replaces it, then a PAY entry carrying his old value lands after (best-effort).
      await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = $2`, [ADMIN_LINK, id])
      await journal(id, app.admin.id, 'REPLACE', ADMIN_LINK)
      await journal(id, app.manager.id, 'PAY', RECEIPT, "now() + interval '1 second'")
      const row = await listRow(id)
      expect(row?.receiptExternalUrl).toBeNull()
      expect(row?.canAttachReceipt).toBe(false)
    })
  })

  // PR #1689 QA finding F7: "403 even with the junior on his project". Manager-role design
  // (2026-11-27), decision 10 / §4.4: a junior's salary belongs to the manager of ALL his ACTIVE
  // projects; a managed project next to an unmanaged one is mixed, owner-only until ADMIN sets it.
  // Since the owner decision of 2026-12-20 that decides only the snapshot, not whether he may
  // create the salary.
  describe('F7: a junior on his project and on an unmanaged ACTIVE project (mixed)', () => {
    beforeAll(async () => {
      await q(
        `INSERT INTO project_members (project_id, user_id, joined_at)
         VALUES ($1, $3, '2026-01-01'), ($2, $3, '2026-01-01')`,
        [PROJECT_MINE, PROJECT_UNMANAGED, JUNIOR_MIXED],
      )
    })

    it('is created since the owner decision of 2026-12-20, still with no snapshot', async () => {
      const { res, body } = await createSalary(app.manager, { receiverId: JUNIOR_MIXED })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await rowByKey(body.idempotencyKey)).toEqual({
        manager_id: null,
        created_by: app.manager.id,
      })
    })

    it('is his once the other project is his too', async () => {
      await q(`UPDATE projects SET manager_id = $2 WHERE id = $1`, [
        PROJECT_UNMANAGED,
        app.manager.id,
      ])
      const { res, body } = await createSalary(app.manager, { receiverId: JUNIOR_MIXED })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect((await rowByKey(body.idempotencyKey))?.manager_id).toBe(app.manager.id)
    })
  })
})
