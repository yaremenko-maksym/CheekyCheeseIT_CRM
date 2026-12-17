import { randomUUID } from 'crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, or } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import * as schema from '../database/schema'
import { transactions, users } from '../database/schema'
import type { DatabaseService } from '../database/database.service'
import { hasDatabaseUrl } from '../test/require-real-db'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { holdingBalance } from './holding'
import { PendingSettlementService } from './pending-settlement.service'

/**
 * Company-account removal S2, AC 1 / 3 / 4 (design note D7) over a real Postgres.
 *
 *   AC 3 — an ADMIN IOU (S2 booking) and a historical COMPANY IOU settle three ways: an ADMIN
 *          with no payer (-> the sole active ADMIN A), an ADMIN with an explicit payer, and a
 *          MANAGER paying himself. Each ends ADMIN_PERSONAL with sender = payer, and the payer's
 *          HOLDING falls exactly once by the IOU amount. A DROP IOU settle stores ADMIN_PERSONAL.
 *   AC 1 — no settle writes the COMPANY_ACCOUNT marker or the 'COMPANY' sender label, even for a
 *          `fundingSource: 'COMPANY_ACCOUNT'` body.
 *   AC 4 — historical COMPANY obligations still appear in the ADMIN list next to ADMIN ones.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_s2_lb \
 *     pnpm --filter @crm/api exec vitest run src/finance/pending-settlement.sole-admin.integration.spec.ts
 */

const ADMIN_A = randomUUID()
const ADMIN_B = randomUUID()
const MANAGER = randomUUID()
const SENIOR = randomUUID()
const DROP = randomUUID()
const PROJECT_ID = randomUUID()
const USER_IDS = [ADMIN_A, ADMIN_B, MANAGER, SENIOR, DROP]
// A USDT settle needs an explorer link; a fresh hash per call keeps consumed-hash checks quiet.
const receipt = () => ({
  receiptExternalUrl: `https://etherscan.io/tx/0x${randomUUID().replace(/-/g, '').padEnd(64, '0')}`,
})
const RATES = { usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '20261210' }

const session = (id: string, role: SessionUser['role'], name: string): SessionUser => ({
  id,
  email: `${name.toLowerCase()}-${id}@s2-sole-admin.spec`,
  displayName: name,
  avatarUrl: null,
  role,
  seniorSharePercent: 26,
  locale: 'en',
})
const adminA = session(ADMIN_A, 'ADMIN', 'AdminA')
const manager = session(MANAGER, 'MANAGER', 'Manager')

// DROP: a legacy DROP-debt (the drop owes the senior), still settled by an ADMIN (contract item 4).
type Debtor = 'ADMIN' | 'COMPANY' | 'DROP'
type PayMode = 'admin-default' | 'admin-explicit' | 'manager-self'

describe.skipIf(!hasDatabaseUrl())('settle-by-admin — sole ADMIN payer, S2 (real Postgres)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let svc: PendingSettlementService
  let restore: (() => Promise<void>) | null = null
  let seq = 0

  const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await pool.query(text, params)).rows as T[]

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE project_id = $1`
    await q(`DELETE FROM pending_obligations WHERE source_transaction_id IN (${txs})`, [PROJECT_ID])
    await q(`DELETE FROM invoice_signatures WHERE transaction_id IN (${txs})`, [PROJECT_ID])
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [PROJECT_ID])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [PROJECT_ID],
    )
    await q(`DELETE FROM transactions WHERE project_id = $1`, [PROJECT_ID])
    await q(`DELETE FROM projects WHERE id = $1`, [PROJECT_ID])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [USER_IDS])
  }

  /** A PENDING senior or drop IOU with its obligation, owed by the given debtor. */
  async function seedIou(debtor: Debtor, kind: 'SENIOR' | 'DROP' = 'SENIOR') {
    const id = randomUUID()
    const amount = String(100 + ++seq)
    const creditor = kind === 'SENIOR' ? SENIOR : DROP
    await q(
      `INSERT INTO transactions (id, type, status, amount, currency, sender_label, receiver_id,
         recipient_id, project_id, period_month, tx_date, created_by, manager_id,
         manager_share_percent, manager_share_percent_source, drop_share_percent,
         drop_share_percent_source)
       VALUES ($1, $2, 'PENDING_PAYMENT', $3, 'USDT', $4, $5, $5, $6, '2026-12', now(), $7, $8, 10,
         'USER_DEFAULT', $9, $10)`,
      [
        id,
        kind === 'SENIOR' ? 'SENIOR_PENDING_PAYOUT' : 'DROP_PENDING_PAYOUT',
        amount,
        // The historical COMPANY row carries the old label; an S2 booking leaves it NULL.
        debtor === 'COMPANY' ? 'COMPANY' : null,
        creditor,
        PROJECT_ID,
        ADMIN_A,
        MANAGER,
        kind === 'DROP' ? 10 : null,
        kind === 'DROP' ? 'USER_DEFAULT' : null,
      ],
    )
    const [ob] = await q<{ id: string }>(
      `INSERT INTO pending_obligations (creditor_user_id, debtor_type, debtor_user_id,
         source_transaction_id, amount, currency, status)
       VALUES ($1, $2, $3, $4, $5, 'USDT', 'PENDING') RETURNING id`,
      [
        creditor,
        debtor,
        debtor === 'ADMIN' ? ADMIN_A : debtor === 'DROP' ? DROP : null,
        id,
        amount,
      ],
    )
    return { sourceId: id, obligationId: ob!.id, amount: Number(amount) }
  }

  /** HOLDING (holding.ts, the one definition) of `userId` over PAID rows touching him. */
  async function holdingOf(userId: string) {
    const rows = await db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.status, 'PAID'),
          or(eq(transactions.senderId, userId), eq(transactions.receiverId, userId)),
        ),
      )
    return holdingBalance(rows, userId, new Map(), RATES).balance
  }

  const sourceRow = async (sourceId: string) => {
    const [row] = await q<{
      status: string
      sender_id: string | null
      sender_label: string | null
      funding_source: string | null
      ob: string
    }>(
      `SELECT t.status, t.sender_id, t.sender_label, t.funding_source, o.status AS ob
       FROM transactions t JOIN pending_obligations o ON o.source_transaction_id = t.id
       WHERE t.id = $1`,
      [sourceId],
    )
    return row
  }

  async function settle(mode: PayMode, obligationId: string) {
    if (mode === 'admin-default') return svc.settleByAdmin(obligationId, adminA)
    if (mode === 'admin-explicit') {
      // F5: an archived ADMIN cannot pay, so the explicit payer must be active. `isolateSoleAdmin`
      // archived B; an explicit payer never reaches `resolveSoleAdmin`, so re-activating B is safe.
      await q(`UPDATE users SET archived_at = NULL WHERE id = $1`, [ADMIN_B])
      return svc.settleByAdmin(obligationId, adminA, {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: ADMIN_B,
        ...receipt(),
      })
    }
    return svc.settleByAdmin(obligationId, manager, {
      fundingSource: 'ADMIN_PERSONAL',
      ...receipt(),
    })
  }
  const payerOf = (mode: PayMode) =>
    mode === 'admin-default' ? ADMIN_A : mode === 'admin-explicit' ? ADMIN_B : MANAGER

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    const dbSvc = { db } as unknown as DatabaseService
    svc = new PendingSettlementService(
      dbSvc,
      { autoCreateForSeniorPayout: () => Promise.resolve() } as never,
      { getRates: () => Promise.resolve(RATES) } as never,
    )
    await cleanup()
    const roles = ['ADMIN', 'ADMIN', 'MANAGER', 'SENIOR', 'DROP'] as const
    const names = ['AdminA', 'AdminB', 'Manager', 'Senior', 'Drop']
    await db.insert(users).values(
      USER_IDS.map((id, i) => ({
        id,
        email: `u-${id}@s2-sole-admin.spec`,
        displayName: names[i]!,
        role: roles[i]!,
        googleId: `g-${id}`,
      })),
    )
    await q(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status,
         manager_id)
       VALUES ($1, 'S2 sole admin', 'S2 Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJECT_ID, SENIOR, MANAGER],
    )
  }, 60_000)

  beforeEach(async () => {
    restore = await isolateSoleAdmin(db, ADMIN_A)
  })
  afterEach(async () => {
    await restore?.()
    restore = null
  })
  afterAll(async () => {
    if (pool) {
      await cleanup()
      await pool.end()
    }
  })

  const cases: Array<[Debtor, PayMode]> = []
  for (const debtor of ['ADMIN', 'COMPANY', 'DROP'] as const)
    for (const mode of ['admin-default', 'admin-explicit', 'manager-self'] as const)
      cases.push([debtor, mode])

  it.each(cases)(
    'AC 3: a %s IOU settled by %s ends ADMIN_PERSONAL, sender = payer, HOLDING falls once',
    async (debtor, mode) => {
      const iou = await seedIou(debtor)
      const payer = payerOf(mode)
      const before = await holdingOf(payer)

      await settle(mode, iou.obligationId)

      expect(await sourceRow(iou.sourceId)).toEqual({
        status: 'PAID',
        sender_id: payer,
        sender_label:
          mode === 'admin-default' ? 'AdminA' : mode === 'admin-explicit' ? 'AdminB' : 'Manager',
        funding_source: 'ADMIN_PERSONAL',
        ob: 'PAID',
      })
      // USDT at the fixed rate: the USD figure equals the USDT amount.
      expect(await holdingOf(payer)).toBeCloseTo(before - iou.amount, 6)
    },
  )

  it('F5: an archived explicit ADMIN payer is refused 400 and nothing moves', async () => {
    const iou = await seedIou('ADMIN')
    // `isolateSoleAdmin` left B archived.
    await expect(
      svc.settleByAdmin(iou.obligationId, adminA, {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: ADMIN_B,
        ...receipt(),
      }),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ADMIN_ARCHIVED', statusCode: 400 },
    })
    expect(await sourceRow(iou.sourceId)).toMatchObject({
      status: 'PENDING_PAYMENT',
      ob: 'PENDING',
    })
  })

  it('AC 3: a DROP IOU settle stores ADMIN_PERSONAL and the sole ADMIN as sender (regression)', async () => {
    const iou = await seedIou('ADMIN', 'DROP')
    await svc.settleByAdmin(iou.obligationId, adminA)
    const row = await sourceRow(iou.sourceId)
    expect(row).toMatchObject({
      status: 'PAID',
      sender_id: ADMIN_A,
      funding_source: 'ADMIN_PERSONAL',
    })
  })

  it('AC 1: a COMPANY_ACCOUNT body writes no company marker or label; the sole ADMIN pays', async () => {
    const iou = await seedIou('COMPANY')
    const before = await holdingOf(ADMIN_A)
    await svc.settleByAdmin(iou.obligationId, adminA, {
      fundingSource: 'COMPANY_ACCOUNT',
      ...receipt(),
    })
    const row = await sourceRow(iou.sourceId)
    expect(row).toMatchObject({
      status: 'PAID',
      sender_id: ADMIN_A,
      sender_label: 'AdminA',
      funding_source: 'ADMIN_PERSONAL',
    })
    expect(await holdingOf(ADMIN_A)).toBeCloseTo(before - iou.amount, 6)
    const [marked] = await q<{ n: string }>(
      `SELECT count(*) AS n FROM transactions WHERE project_id = $1
         AND (funding_source = 'COMPANY_ACCOUNT' OR (status = 'PAID' AND sender_label = 'COMPANY'))`,
      [PROJECT_ID],
    )
    expect(marked!.n).toBe('0')
  })

  it('AC 3: with two active ADMINs a default-payer settle is refused 409 and nothing moves', async () => {
    const iou = await seedIou('ADMIN')
    await restore?.()
    restore = null
    // Both A and B are active now (plus any other file's admins): not exactly one.
    await q(`UPDATE users SET archived_at = NULL WHERE id = ANY($1::uuid[])`, [[ADMIN_A, ADMIN_B]])
    await expect(svc.settleByAdmin(iou.obligationId, adminA)).rejects.toMatchObject({
      response: { code: 'FINANCE_SOLE_ADMIN_REQUIRED' },
    })
    expect(await sourceRow(iou.sourceId)).toMatchObject({
      status: 'PENDING_PAYMENT',
      ob: 'PENDING',
    })
  })

  it('AC 4: historical COMPANY obligations are listed next to ADMIN ones for the ADMIN', async () => {
    const company = await seedIou('COMPANY')
    const admin = await seedIou('ADMIN')
    const listed = (await svc.listAdminObligations(adminA)).map((i) => i.obligationId)
    expect(listed).toEqual(expect.arrayContaining([company.obligationId, admin.obligationId]))
    const seniorView = (await svc.listSeniorObligations(session(SENIOR, 'SENIOR', 'Senior'))).map(
      (i) => i.obligationId,
    )
    expect(seniorView).toEqual(expect.arrayContaining([company.obligationId, admin.obligationId]))
    await q(`DELETE FROM pending_obligations WHERE id = ANY($1::uuid[])`, [
      [company.obligationId, admin.obligationId],
    ])
    await q(`DELETE FROM transactions WHERE id = ANY($1::uuid[])`, [
      [company.sourceId, admin.sourceId],
    ])
  })
})
