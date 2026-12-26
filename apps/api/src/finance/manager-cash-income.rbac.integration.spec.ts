import { randomBytes, randomUUID } from 'node:crypto'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest'
import { drizzle } from 'drizzle-orm/node-postgres'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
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
/** His own project, archived after he records income on it (item 3: attach-receipt scope). */
const OWN_LATER_ARCHIVED = nsId(NS, 0x26)
/** His own projects for the D-RECEIPT upload: one archived after the row, one kept live. */
const UPLOAD_ARCHIVED = nsId(NS, 0x27)
/** Fix round 1 (D-INCOME): ADMIN rows a MANAGER may not name — archived, and a former partner. */
const ARCHIVED_ADMIN = nsId(NS, 0x11)
const FORMER_PARTNER = nsId(NS, 0x12)
const PROJECTS = [
  OWN_MINE,
  OWN_OTHER_MGR,
  SENIOR_MINE,
  USDT_MINE,
  USDT_OTHER_MGR,
  ADMIN_OWN,
  OWN_LATER_ARCHIVED,
  UPLOAD_ARCHIVED,
]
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
    if (app) {
      await q(
        `DELETE FROM documents WHERE category = 'RECEIPT' AND uploaded_by = ANY($1::uuid[])`,
        [[app.manager.id, app.admin.id]],
      )
    }
    await q(`DELETE FROM projects WHERE id = ANY($1::uuid[])`, [PROJECTS])
    await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      [SENIOR_ID, ARCHIVED_ADMIN, FORMER_PARTNER],
    ])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role, senior_share_percent)
       VALUES ($1, $2, 'PM7b senior', 'SENIOR', 30)`,
      [SENIOR_ID, `senior-${NS}@pm7b.spec`],
    )
    await q(
      `INSERT INTO users (id, email, display_name, role, archived_at, admin_until) VALUES
         ($1, $2, 'PM7b archived admin', 'ADMIN', now(), NULL),
         ($3, $4, 'PM7b former partner', 'ADMIN', NULL, '2026-12-01')`,
      [
        ARCHIVED_ADMIN,
        `admin-archived-${NS}@pm7b.spec`,
        FORMER_PARTNER,
        `admin-former-${NS}@pm7b.spec`,
      ],
    )
    for (const [id, seniorId, managerId, paymentType] of [
      [OWN_MINE, app.manager.id, app.manager.id, 'FOP'],
      [OWN_OTHER_MGR, app.manager.id, app.otherManager.id, 'FOP'],
      [SENIOR_MINE, SENIOR_ID, app.manager.id, 'FOP'],
      [USDT_MINE, SENIOR_ID, app.manager.id, 'USDT'],
      [USDT_OTHER_MGR, SENIOR_ID, app.otherManager.id, 'USDT'],
      [ADMIN_OWN, app.admin.id, null, 'FOP'],
      [OWN_LATER_ARCHIVED, app.manager.id, app.manager.id, 'FOP'],
      [UPLOAD_ARCHIVED, app.manager.id, app.manager.id, 'FOP'],
    ] as const) {
      await q(
        `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id, payment_type)
         VALUES ($1, $2, 'PM7b Co', 'Other', now(), $3, 1000, 'ACTIVE', $4, $5::project_payment_type)`,
        [id, `PM7b income ${id.slice(-2)}`, seniorId, managerId, paymentType],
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

    // Manager finance parity (D-INCOME): an active ADMIN may be the receiver.
    it('parity: an active ADMIN as the receiver is written', async () => {
      const { res, notes } = await adminIncome(app.manager, { receiverId: app.admin.id })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await incomeByNote(notes)).toEqual([
        { receiver_id: app.admin.id, manager_id: app.manager.id, funding_source: null },
      ])
    })

    // Company-account removal S2: the pool sentinel is no receiver any more. The schema takes a
    // uuid only (400) for every role, before any role check, and nothing is written (AC 1).
    it('AC 8 (S2): the company pool as the receiver is rejected by the schema for every role (400)', async () => {
      for (const who of [app.admin, app.manager]) {
        const { res, notes } = await adminIncome(who, {
          receiverId: COMPANY_ACCOUNT_RECEIVER,
          currency: 'USDT',
          receiptExternalUrl: explorer(),
        })
        expect(res.status).toBe(400)
        // The Zod filter lists field paths only to an ADMIN; other roles get the bare 400.
        expect((res.body as { errors?: { path: string }[] }).errors?.map((e) => e.path)).toEqual(
          who === app.admin ? ['receiverId'] : undefined,
        )
        expect(await incomeByNote(notes)).toEqual([])
      }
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

  // Item 3 (fix round 2): the receipt route answers with the `findOne` read-back, which hides a row
  // of an archived project from him; the write is refused first instead of committing, then 403.
  describe('attachReceipt on his own income', () => {
    const receiptOf = async (id: string) =>
      (
        await q<{ receipt_external_url: string | null }>(
          `SELECT receipt_external_url FROM transactions WHERE id = $1`,
          [id],
        )
      )[0]?.receipt_external_url

    it('item 3: is refused once its project is archived, and the receipt stays as it was', async () => {
      const { res } = await adminIncome(app.manager, { projectId: OWN_LATER_ARCHIVED })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      const id = (res.body as { id: string }).id
      // A PENDING row: the author may still replace its receipt, so only the scope can refuse.
      await q(`UPDATE transactions SET status = 'PENDING' WHERE id = $1`, [id])
      const before = await receiptOf(id)
      await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [OWN_LATER_ARCHIVED])
      const attach = await app.call(app.manager, 'PATCH', `/api/transactions/${id}/receipt`, {
        receiptExternalUrl: 'https://example.com/pm7b-income-receipt-2',
      })
      expect(deniedReason(attach)).toBeNull()
      expect(codeOf(attach)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect(await receiptOf(id)).toBe(before)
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

    // Fix round 1 (owner decision 2026-12-15, D2 override): the #1639 self-pin is gone.
    // An ADMIN has no partner account (MANAGER only) and the summary's adminBalances reads only
    // legacy periods (<= 2026-11), so his own personal-credit balance is the reader here.
    it('D-INCOME: an active ADMIN as the receiver is written and his balance rises', async () => {
      const holding = async () => {
        const res = await app.call(app.admin, 'GET', `/api/balances/admin/${app.admin.id}`)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        return (res.body as { breakdown: { income: number } }).breakdown.income
      }
      // Security review round 2: the manager's own partner account does not move (AC6).
      const managerInHand = async () => {
        const res = await app.call(
          app.admin,
          'GET',
          `/api/finance/partner-accounts/${app.manager.id}`,
        )
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        return (res.body as { inHand: number }).inHand
      }
      const before = await holding()
      const managerBefore = await managerInHand()
      const { res, notes } = await usdtIncome(app.manager, { receiverId: app.admin.id })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(await incomeByNote(notes)).toEqual([
        { receiver_id: app.admin.id, manager_id: app.manager.id, funding_source: null },
      ])
      expect((await holding()) - before).toBeCloseTo(100, 2)
      expect(await managerInHand()).toBeCloseTo(managerBefore, 2)
    })

    it.each([
      ['another MANAGER', () => app.otherManager.id],
      ['an archived ADMIN', () => ARCHIVED_ADMIN],
      ['a former partner (admin_until set)', () => FORMER_PARTNER],
      ['a SENIOR', () => SENIOR_ID],
    ])('D-INCOME: %s as the receiver is 403 NOT_ALLOWED, nothing written', async (_l, party) => {
      const { res, notes } = await usdtIncome(app.manager, { receiverId: party() })
      expect(res.status, JSON.stringify(res.body)).toBe(403)
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED')
      expect(await incomeByNote(notes)).toEqual([])
    })

    it('D-INCOME: replaying his key naming another receiver is 409, one row', async () => {
      const mine = await usdtIncome(app.manager, {})
      expect(mine.res.status, JSON.stringify(mine.res.body)).toBe(201)
      const other = await usdtIncome(app.manager, {
        idempotencyKey: mine.body.idempotencyKey,
        receiverId: app.admin.id,
      })
      expect(other.res.status, JSON.stringify(other.res.body)).toBe(409)
      expect(other.res.body).toMatchObject({ reason: 'INTENT_MISMATCH' })
      const rows = await q(
        `SELECT id FROM transactions WHERE type = 'ADMIN_INCOME' AND idempotency_key = $1`,
        [mine.body.idempotencyKey],
      )
      expect(rows).toHaveLength(1)
    })

    it('AC 8 (S2): the company pool as the receiver is rejected by the schema for every role (400)', async () => {
      for (const who of [app.admin, app.manager]) {
        const { res, notes } = await usdtIncome(who, { receiverId: COMPANY_ACCOUNT_RECEIVER })
        expect(res.status).toBe(400)
        // The Zod filter lists field paths only to an ADMIN; other roles get the bare 400.
        expect((res.body as { errors?: { path: string }[] }).errors?.map((e) => e.path)).toEqual(
          who === app.admin ? ['receiverId'] : undefined,
        )
        expect(await incomeByNote(notes)).toEqual([])
      }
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
      // The plain 403 of `createAdminIncome`: it says nothing about the row under the key.
      expect(JSON.stringify(stolen.res.body)).not.toContain((first.res.body as { id: string }).id)

      const mine = await usdtIncome(app.manager, {})
      expect(mine.res.status).toBe(201)
      const again = await usdtIncome(app.manager, mine.body)
      expect(again.res.status).toBe(201)
      expect((again.res.body as { id: string }).id).toBe((mine.res.body as { id: string }).id)
      // His key with another submission (a new note and link here) is refused (backlog 530).
      const other = await usdtIncome(app.manager, { idempotencyKey: mine.body.idempotencyKey })
      expect(other.res.status).toBe(409)
      expect(codeOf(other.res)).toBe('FINANCE_CREATE_IDEMPOTENCY_CONFLICT')
    })
  })

  // SO-2 (fix round 3): a MANAGER hears one scope 403 for a project or row that does not exist,
  // the same answer as for another manager's, so the answer never tells him whether an id exists.
  describe('scope-first refusals (SO-2)', () => {
    const OUT_OF_SCOPE = 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'

    it('createAdminIncome: an unknown project is the same 403 as a foreign one', async () => {
      await expectRefused(adminIncome(app.manager, { projectId: ABSENT_ID }), OUT_OF_SCOPE)
      await expectRefused(adminIncome(app.manager, { projectId: OWN_OTHER_MGR }), OUT_OF_SCOPE)
    })

    it('declareUsdtProjectIncome: a foreign non-USDT project is the scope 403, not a type mismatch', async () => {
      await expectRefused(usdtIncome(app.manager, { projectId: OWN_OTHER_MGR }), OUT_OF_SCOPE)
      await expectRefused(usdtIncome(app.manager, { projectId: ABSENT_ID }), OUT_OF_SCOPE)
      // His own non-USDT project still answers the type mismatch: the scope check passed.
      const own = await usdtIncome(app.manager, { projectId: OWN_MINE })
      expect(own.res.status).toBe(400)
      expect(codeOf(own.res)).toBe('FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH')
    })

    it('PATCH :id/receipt: an unknown row is the same 403 as a foreign one', async () => {
      const foreign = await adminIncome(app.admin, { projectId: ADMIN_OWN })
      expect(foreign.res.status, JSON.stringify(foreign.res.body)).toBe(201)
      const foreignId = (foreign.res.body as { id: string }).id
      for (const id of [ABSENT_ID, foreignId]) {
        const res = await app.call(app.manager, 'PATCH', `/api/transactions/${id}/receipt`, {
          receiptExternalUrl: 'https://example.com/pm7b-income-receipt-so2',
        })
        expect(deniedReason(res)).toBeNull()
        expect(codeOf(res)).toBe(OUT_OF_SCOPE)
      }
    })
  })

  // D-RECEIPT (owner, fix round 3): a MANAGER uploads a RECEIPT file for a cash row he may attach
  // to; the scope is the attach scope, checked before any storage write.
  describe('RECEIPT upload (D-RECEIPT)', () => {
    // A real 1x1 PNG: the upload sniffs the content, a fake file is refused before the scope matters.
    const PNG = {
      name: 'pm7b-receipt.png',
      mimeType: 'image/png',
      content: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
    }
    let s3Upload: Mock<(...args: unknown[]) => Promise<void>>

    beforeAll(() => {
      const { S3Service } = requireCompiled<{
        S3Service: abstract new (...a: never[]) => { upload: (...a: unknown[]) => Promise<void> }
      }>('documents/s3.service')
      s3Upload = vi.fn(async () => undefined)
      vi.spyOn(app.get(S3Service), 'upload').mockImplementation(s3Upload)
    })

    const upload = (who: Session, transactionId?: string, projectId?: string) =>
      app.upload(
        who,
        '/api/documents',
        {
          category: 'RECEIPT',
          ...(transactionId ? { transactionId } : {}),
          ...(projectId ? { projectId } : {}),
        },
        PNG,
      )

    // His income is booked PAID with a receipt link; the attach path lets him add a receipt to a PAID
    // row only while it has none (a replace after pay is ADMIN only), so the fixture drops the link.
    const ownIncome = async (projectId: string, keepReceipt = false) => {
      const { res } = await adminIncome(app.manager, { projectId })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      const id = (res.body as { id: string }).id
      if (!keepReceipt) {
        await q(`UPDATE transactions SET receipt_external_url = NULL WHERE id = $1`, [id])
      }
      return id
    }

    async function expectNoStorage(res: { status: number; body: unknown }) {
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect(s3Upload).not.toHaveBeenCalled()
    }

    it('in scope: his own live row takes the file', async () => {
      s3Upload.mockClear()
      const res = await upload(app.manager, await ownIncome(OWN_MINE))
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect((res.body as { ownerId: string; category: string }).ownerId).toBe(app.manager.id)
      expect(s3Upload).toHaveBeenCalled()
    })

    it('a foreign row, an unknown row and no row are refused before storage', async () => {
      const foreign = await adminIncome(app.admin, { projectId: ADMIN_OWN })
      expect(foreign.res.status).toBe(201)
      for (const id of [(foreign.res.body as { id: string }).id, ABSENT_ID, undefined]) {
        s3Upload.mockClear()
        await expectNoStorage(await upload(app.manager, id))
      }
    })

    // SR-M-5 (fix round 4): the attach path would refuse this replace, so the upload is refused too.
    it('his PAID row that already has a receipt is refused before storage', async () => {
      const id = await ownIncome(OWN_MINE, true)
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, id))
    })

    it('a row of an archived project is refused before storage', async () => {
      const id = await ownIncome(UPLOAD_ARCHIVED)
      await q(`UPDATE projects SET archived_at = now() WHERE id = $1`, [UPLOAD_ARCHIVED])
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, id))
    })

    it('a row of a legacy month is refused before storage', async () => {
      const id = await ownIncome(OWN_MINE)
      await q(`UPDATE transactions SET period_month = '2026-11' WHERE id = $1`, [id])
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, id))
    })

    // SO-3 (fix round 4): a project named with the file must be the row's own; another project
    // and an unknown one are the same scope 403 (never a 500), refused before storage.
    it("SO-3: his row's own project takes the file; another or an unknown project is refused", async () => {
      const id = await ownIncome(OWN_MINE)
      for (const projectId of [ADMIN_OWN, ABSENT_ID]) {
        s3Upload.mockClear()
        await expectNoStorage(await upload(app.manager, id, projectId))
      }
      s3Upload.mockClear()
      const res = await upload(app.manager, id, OWN_MINE)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(s3Upload).toHaveBeenCalled()
    })

    it('ADMIN unchanged: a RECEIPT with no row still uploads', async () => {
      s3Upload.mockClear()
      const res = await upload(app.admin)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(s3Upload).toHaveBeenCalled()
    })
  })
})
