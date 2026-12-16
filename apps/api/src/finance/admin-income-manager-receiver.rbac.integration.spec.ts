import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { drizzle } from 'drizzle-orm/node-postgres'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  bootManagerDenyApp,
  deniedReason,
  nsId,
  type ManagerDenyApp,
  type Session,
} from '../test/__test-helpers__/manager-deny-app'

/**
 * Owner request 2026-12-10: an ADMIN booking project income may name the PROJECT's manager
 * (`projects.manager_id`, an active MANAGER) as the receiver — on both write paths
 * (`POST /transactions/admin-income`, `POST /finance/usdt-income`). Never another manager. The
 * money lands in the manager's hand: his partner account `inHand` rises by the amount and his
 * balance drops by it; the row keeps the project's manager snapshot.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_<scratch> \
 *     pnpm --filter @crm/api exec vitest run src/finance/admin-income-manager-receiver.rbac.integration.spec.ts
 */

const NS = 'b2a1615c-0e03'
const SENIOR_ID = nsId(NS, 0x10)
const ARCHIVED_MGR_ID = nsId(NS, 0x11)
/** FOP: the ADMIN's own project, managed by `app.manager`. */
const FOP_MINE = nsId(NS, 0x20)
/** USDT: a senior's project, managed by `app.manager`. */
const USDT_MINE = nsId(NS, 0x21)
/** FOP: the ADMIN's own project whose manager is archived. */
const FOP_ARCHIVED_MGR = nsId(NS, 0x22)
const PROJECTS = [FOP_MINE, USDT_MINE, FOP_ARCHIVED_MGR]
const NOTE = 'i1615-recv'

const explorer = () => `https://etherscan.io/tx/0x${randomBytes(32).toString('hex')}`
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code

describe.skipIf(!hasDatabaseUrl())('ADMIN income with the project manager as receiver', () => {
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
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[SENIOR_ID, ARCHIVED_MGR_ID]])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, senior_share_percent)
       VALUES ($1, $2, 'I1615 senior', 'SENIOR', 30)`,
      [SENIOR_ID, `senior-${NS}@i1615.spec`],
    )
    await q(
      `INSERT INTO users (id, email, display_name, role, archived_at)
       VALUES ($1, $2, 'I1615 archived manager', 'MANAGER', now())`,
      [ARCHIVED_MGR_ID, `mgr-archived-${NS}@i1615.spec`],
    )
    for (const [id, seniorId, managerId, paymentType] of [
      [FOP_MINE, app.admin.id, app.manager.id, 'FOP'],
      [USDT_MINE, SENIOR_ID, app.manager.id, 'USDT'],
      [FOP_ARCHIVED_MGR, app.admin.id, ARCHIVED_MGR_ID, 'FOP'],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, payment_type)
         VALUES ($1, $2, 'I1615 Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, $5::project_payment_type)`,
        [id, `I1615 income ${id.slice(-2)}`, seniorId, managerId, paymentType],
      )
    }
  }, 300_000)

  // S2 (L-B, D11): IOU booking and settle resolve the sole active ADMIN; archive the others per test.
  let restoreSoleAdmin: (() => Promise<void>) | undefined
  beforeEach(async () => {
    restoreSoleAdmin = await isolateSoleAdmin(drizzle(app.pool), app.admin.id)
  })
  afterEach(async () => {
    await restoreSoleAdmin?.()
    restoreSoleAdmin = undefined
  })

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const adminIncome = (who: Session, extra: Record<string, unknown>) => {
    const notes = `${NOTE}-${++seq}`
    const body = {
      idempotencyKey: randomUUID(),
      projectId: FOP_MINE,
      amount: 100,
      currency: 'USD',
      receiptExternalUrl: 'https://example.com/i1615-income-receipt',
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
    return app.call(who, 'POST', '/api/finance/usdt-income', body).then((res) => ({ res, notes }))
  }

  const accountOf = async (userId: string) => {
    const res = await app.call(app.admin, 'GET', `/api/finance/partner-accounts/${userId}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body as { inHand: number; earned: number; balance: number | null }
  }

  async function expectRefused(
    call: Promise<{ res: { status: number; body: unknown }; notes: string }>,
    code: string,
  ) {
    const { res, notes } = await call
    // A receiver choice is a payload error (400), like the sibling active-admin check.
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(codeOf(res)).toBe(code)
    expect(await incomeByNote(notes)).toEqual([])
  }

  describe('GET /api/projects managerId (feeds the receiver Select)', () => {
    const managerIdOf = async (session: typeof app.admin, projectId: string) => {
      const res = await app.call(session, 'GET', '/api/projects')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      return (res.body as Array<{ id: string; managerId?: string | null }>).find(
        (p) => p.id === projectId,
      )?.managerId
    }

    it('ADMIN reads the project manager id', async () => {
      expect(await managerIdOf(app.admin, FOP_MINE)).toBe(app.manager.id)
    })

    it('a MANAGER reads null, even on his own project', async () => {
      expect(await managerIdOf(app.manager, USDT_MINE)).toBeNull()
    })
  })

  describe('createAdminIncome', () => {
    it("credits the project's manager: his in-hand rises, his balance drops by the amount", async () => {
      const before = await accountOf(app.manager.id)
      const { res, notes } = await adminIncome(app.admin, { receiverId: app.manager.id })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await incomeByNote(notes)).toEqual([
        { receiver_id: app.manager.id, manager_id: app.manager.id, funding_source: null },
      ])
      const after = await accountOf(app.manager.id)
      expect(after.inHand - before.inHand).toBeCloseTo(100, 2)
      expect(after.balance! - before.balance!).toBeCloseTo(after.earned - before.earned - 100, 2)
    })

    it('refuses another manager as the receiver', async () => {
      await expectRefused(
        adminIncome(app.admin, { receiverId: app.otherManager.id }),
        'FINANCE_INCOME_RECEIVER_NOT_ALLOWED',
      )
    })

    it("refuses the project's manager once he is archived", async () => {
      await expectRefused(
        adminIncome(app.admin, { projectId: FOP_ARCHIVED_MGR, receiverId: ARCHIVED_MGR_ID }),
        'FINANCE_INCOME_RECEIVER_NOT_ALLOWED',
      )
    })

    it('still credits an active ADMIN (unchanged)', async () => {
      const { res, notes } = await adminIncome(app.admin, { receiverId: app.admin.id })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect((await incomeByNote(notes))[0]?.receiver_id).toBe(app.admin.id)
    })
  })

  describe('declareUsdtProjectIncome', () => {
    it("credits the project's manager", async () => {
      const before = await accountOf(app.manager.id)
      const { res, notes } = await usdtIncome(app.admin, { receiverId: app.manager.id })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await incomeByNote(notes)).toEqual([
        { receiver_id: app.manager.id, manager_id: app.manager.id, funding_source: null },
      ])
      const after = await accountOf(app.manager.id)
      expect(after.inHand - before.inHand).toBeGreaterThan(0)
    })

    it('refuses another manager as the receiver', async () => {
      await expectRefused(
        usdtIncome(app.admin, { receiverId: app.otherManager.id }),
        'FINANCE_INCOME_RECEIVER_NOT_ALLOWED',
      )
    })
  })

  describe('MANAGER caller', () => {
    // Fix round 1 (D-INCOME): a MANAGER may name only himself or an active ADMIN.
    it('cannot name the other manager as the receiver on his USDT project', async () => {
      const { res, notes } = await usdtIncome(app.manager, { receiverId: app.otherManager.id })
      expect(deniedReason(res)).toBeNull()
      expect(res.status).toBe(403)
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED')
      expect(await incomeByNote(notes)).toEqual([])
    })
  })
})
