import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: the MANAGER income write
 * paths (`POST /transactions/admin-income`, `POST /finance/usdt-income`). In scope he gets 201 and
 * is the receiver; out of scope the service refuses with a code after the `@Roles` guard passed.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-income.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e02'
const SENIOR_ID = nsId(NS, 0x10)
/** FOP projects the MANAGER runs himself (he is the senior): his snapshot, then another's. */
const OWN_MINE = nsId(NS, 0x20)
const OWN_OTHER_MGR = nsId(NS, 0x21)
/** A FOP project of a real senior, managed by him: `createAdminIncome` stays the owner's only. */
const SENIOR_MINE = nsId(NS, 0x22)
/** USDT projects of a real senior: managed by him, then by the other manager. */
const USDT_MINE = nsId(NS, 0x23)
const USDT_OTHER_MGR = nsId(NS, 0x24)
const ADMIN_OWN = nsId(NS, 0x25)
const PROJECTS = [OWN_MINE, OWN_OTHER_MGR, SENIOR_MINE, USDT_MINE, USDT_OTHER_MGR, ADMIN_OWN]
const NOTE = 'pm7b-income'

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })
const explorer = () => `https://etherscan.io/tx/0x${randomBytes(32).toString('hex')}`
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code

describe.skipIf(!hasDatabaseUrl())('PR 7b — MANAGER income write paths over HTTP', () => {
  let app: ManagerDenyApp
  let seq = 0

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const incomeByNote = (note: string) =>
    q<{ receiver_id: string; manager_id: string | null; funding_source: string | null }>(
      `SELECT receiver_id, manager_id, funding_source FROM transactions
       WHERE type = 'ADMIN_INCOME' AND notes = $1`,
      [note],
    )

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE project_id = ANY($1::uuid[]) OR notes LIKE '${NOTE}-%'`
    await q(
      `DELETE FROM pending_obligations WHERE source_transaction_id IN (${txs})
         OR closing_transaction_id IN (${txs})`,
      [PROJECTS],
    )
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [PROJECTS])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [PROJECTS],
    )
    await q(`DELETE FROM transactions WHERE id IN (${txs})`, [PROJECTS])
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM users WHERE id = $1`, [SENIOR_ID])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, senior_share_percent)
       VALUES ($1, $2, 'PM7b senior', 'SENIOR', 30)`,
      [SENIOR_ID, `senior-${NS}@pm7b.spec`],
    )
    for (const [id, seniorId, managerId, paymentType] of [
      [OWN_MINE, app.manager.id, app.manager.id, 'FOP'],
      [OWN_OTHER_MGR, app.manager.id, app.otherManager.id, 'FOP'],
      [SENIOR_MINE, SENIOR_ID, app.manager.id, 'FOP'],
      [USDT_MINE, SENIOR_ID, app.manager.id, 'USDT'],
      [USDT_OTHER_MGR, SENIOR_ID, app.otherManager.id, 'USDT'],
      [ADMIN_OWN, app.admin.id, null, 'FOP'],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, payment_type)
         VALUES ($1, $2, 'PM7b Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, $5::project_payment_type)`,
        [id, `PM7b income ${id.slice(-2)}`, seniorId, managerId, paymentType],
      )
    }
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const adminIncome = (who: Session, extra: Record<string, unknown>) => {
    const notes = `${NOTE}-${++seq}`
    const body = {
      projectId: OWN_MINE,
      amount: 100,
      currency: 'USD',
      receiptExternalUrl: 'https://example.com/pm7b-income-receipt',
      notes,
      ...extra,
    }
    return app
      .call(who, 'POST', '/api/transactions/admin-income', body)
      .then((res) => ({ res, notes }))
  }

  const usdtIncome = (who: Session, extra: Record<string, unknown>) => {
    const notes = `${NOTE}-${++seq}`
    const body = {
      projectId: USDT_MINE,
      amount: 100,
      currency: 'USDT',
      receiverId: who.id,
      idempotencyKey: randomUUID(),
      receiptExternalUrl: explorer(),
      notes,
      ...extra,
    }
    return app
      .call(who, 'POST', '/api/finance/usdt-income', body)
      .then((res) => ({ res, notes, body }))
  }

  async function expectRefused(
    call: Promise<{ res: { status: number; body: unknown }; notes: string }>,
    code: string,
  ) {
    const { res, notes } = await call
    expect(deniedReason(res)).toBeNull()
    expect(codeOf(res)).toBe(code)
    expect(await incomeByNote(notes)).toEqual([])
  }

  describe('createAdminIncome', () => {
    it('AC 4: his own project of his own snapshot is written with him as the receiver', async () => {
      for (const extra of [{}, { receiverId: app.manager.id }]) {
        const { res, notes } = await adminIncome(app.manager, extra)
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        expect(await incomeByNote(notes)).toEqual([
          { receiver_id: app.manager.id, manager_id: app.manager.id, funding_source: null },
        ])
      }
    })

    it("AC 4: his own project under another manager's snapshot is refused by the service", async () => {
      await expectRefused(
        adminIncome(app.manager, { projectId: OWN_OTHER_MGR }),
        'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
      )
    })

    it("AC 4: a senior's project he manages stays the owner's (the existing own-projects rule)", async () => {
      await expectRefused(
        adminIncome(app.manager, { projectId: SENIOR_MINE }),
        'FINANCE_INCOME_OWN_PROJECTS_ONLY',
      )
    })

    it('AC 8: another ADMIN as the receiver is refused', async () => {
      await expectRefused(
        adminIncome(app.manager, { receiverId: app.admin.id }),
        'FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
      )
    })

    it('AC 8: the company pool as the receiver is ADMIN only', async () => {
      await expectRefused(
        adminIncome(app.manager, {
          receiverId: COMPANY_ACCOUNT_RECEIVER,
          currency: 'USDT',
          receiptExternalUrl: explorer(),
        }),
        'FINANCE_MANAGER_CASH_ADMIN_ONLY',
      )
    })

    it('AC 6: a date older than the window is refused even with a reason (not exempt)', async () => {
      for (const extra of [
        { txDate: kyivDay(-40) },
        { txDate: kyivDay(-40), backdateReason: 'late bank statement' },
      ]) {
        const { res, notes } = await adminIncome(app.manager, extra)
        expect(res.status).toBe(400)
        expect(codeOf(res)).toBe('FINANCE_TX_DATE_TOO_OLD')
        expect(await incomeByNote(notes)).toEqual([])
      }
    })

    it('ADMIN unchanged: his own project, crediting himself', async () => {
      const { res, notes } = await adminIncome(app.admin, { projectId: ADMIN_OWN })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect((await incomeByNote(notes))[0]?.receiver_id).toBe(app.admin.id)
    })
  })

  describe('declareUsdtProjectIncome', () => {
    it('AC 4: a USDT project of his snapshot is declared with him as the receiver', async () => {
      const { res, notes } = await usdtIncome(app.manager, {})
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await incomeByNote(notes)).toEqual([
        { receiver_id: app.manager.id, manager_id: app.manager.id, funding_source: null },
      ])
    })

    it("AC 4: another manager's USDT project is refused by the service", async () => {
      await expectRefused(
        usdtIncome(app.manager, { projectId: USDT_OTHER_MGR }),
        'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
      )
    })

    it('AC 8: another ADMIN as the receiver is refused', async () => {
      await expectRefused(
        usdtIncome(app.manager, { receiverId: app.admin.id }),
        'FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
      )
    })

    it('AC 8: the company pool as the receiver is ADMIN only', async () => {
      await expectRefused(
        usdtIncome(app.manager, { receiverId: COMPANY_ACCOUNT_RECEIVER }),
        'FINANCE_MANAGER_CASH_ADMIN_ONLY',
      )
    })

    it('AC 6: a date older than the window is refused', async () => {
      const { res, notes } = await usdtIncome(app.manager, { txDate: kyivDay(-40) })
      expect(res.status).toBe(400)
      expect(codeOf(res)).toBe('FINANCE_TX_DATE_TOO_OLD')
      expect(await incomeByNote(notes)).toEqual([])
    })

    it("AC 4: replaying an ADMIN's idempotency key is refused, his own replays", async () => {
      const first = await usdtIncome(app.admin, { projectId: USDT_OTHER_MGR })
      expect(first.res.status, JSON.stringify(first.res.body)).toBe(201)
      const stolen = await usdtIncome(app.manager, { idempotencyKey: first.body.idempotencyKey })
      expect(deniedReason(stolen.res)).toBeNull()
      expect(codeOf(stolen.res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')

      const mine = await usdtIncome(app.manager, {})
      expect(mine.res.status).toBe(201)
      const again = await usdtIncome(app.manager, { idempotencyKey: mine.body.idempotencyKey })
      expect(again.res.status).toBe(201)
      expect((again.res.body as { id: string }).id).toBe((mine.res.body as { id: string }).id)
    })
  })
})
