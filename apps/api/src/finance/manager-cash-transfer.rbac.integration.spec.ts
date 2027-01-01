import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, type Mock, vi } from 'vitest'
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
 * Manager-role plan PR 7b (AC 4, 6, 8) over the real app and a real DB: a MANAGER hands cash over
 * to an ADMIN (`POST /transactions/admin-transfer`). The handover stays PENDING, moves nothing,
 * until the receiving ADMIN confirms it (`PATCH /transactions/:id/confirm-handover`). Another
 * sender, a non-ADMIN receiver, an old date and a confirm by anyone but the receiver are refused.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm7b \
 *     pnpm --filter @crm/api exec vitest run src/finance/manager-cash-transfer.rbac.integration.spec.ts
 */

const NS = 'b2a1007b-0e06'
const FILE_RECEIPT = { receiptExternalUrl: 'https://drive.google.com/file/pm7b-handover-receipt' }

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })
const codeOf = (res: { body: unknown }) => (res.body as { code?: string }).code
const idOf = (res: { body: unknown }) => (res.body as { id: string }).id

describe.skipIf(!hasDatabaseUrl())('PR 7b — MANAGER cash handover over HTTP', () => {
  let app: ManagerDenyApp
  let admin2: Session
  let seq = 0

  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await app.pool.query(sql, params)).rows as T[]

  const parties = () => [app.manager.id, app.otherManager.id, app.admin.id, admin2.id]

  async function cleanup() {
    const txs = `SELECT id FROM transactions WHERE sender_id = ANY($1::uuid[]) OR receiver_id = ANY($1::uuid[])`
    await q(`DELETE FROM transaction_audit_log WHERE target_id IN (${txs})`, [parties()])
    await q(
      `DELETE FROM notifications WHERE subject_type = 'TRANSACTION' AND subject_id IN (${txs})`,
      [parties()],
    )
    await q(
      `DELETE FROM transactions WHERE sender_id = ANY($1::uuid[]) OR receiver_id = ANY($1::uuid[])`,
      [parties()],
    )
    await q(`DELETE FROM users WHERE id = $1`, [admin2.id])
  }

  beforeAll(async () => {
    app = await bootManagerDenyApp(NS)
    admin2 = { id: nsId(NS, 0x30), email: `admin2-${NS}@pm7b.spec`, role: 'ADMIN' }
    await cleanup()
    await q(
      `INSERT INTO users (id, email, display_name, role) VALUES ($1, $2, 'PM7b admin 2', 'ADMIN')`,
      [admin2.id, admin2.email],
    )
  }, 300_000)

  afterAll(async () => {
    if (app) await cleanup()
    await app?.close()
  })

  const transfer = (who: Session, receiverId: string, extra: Record<string, unknown> = {}) =>
    app.call(who, 'POST', '/api/transactions/admin-transfer', {
      idempotencyKey: randomUUID(),
      receiverId,
      amount: 300 + ++seq,
      currency: 'USD',
      ...FILE_RECEIPT,
      ...extra,
    })

  const confirm = (who: Session, id: string) =>
    app.call(who, 'PATCH', `/api/transactions/${id}/confirm-handover`)

  const rowOf = async (id: string) =>
    (
      await q<{ status: string; sender_id: string; receiver_id: string }>(
        `SELECT status, sender_id, receiver_id FROM transactions WHERE id = $1`,
        [id],
      )
    )[0]

  // manager-role plan PR 9: the summary's partner HOLDING reads legacy months (<= 2026-11) only;
  // the owner's HOLDING after the cutoff is the partner-accounts `owners[].holdingAfterCutoff`
  const holdingOf = async (adminId: string) => {
    const res = await app.call(app.admin, 'GET', '/api/finance/partner-accounts')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = (res.body as { owners: { userId: string; holdingAfterCutoff: number }[] }).owners
    return rows.find((r) => r.userId === adminId)?.holdingAfterCutoff ?? 0
  }

  const managerTransfers = async () =>
    Number(
      (
        await q<{ n: string }>(
          `SELECT count(*) AS n FROM transactions WHERE type = 'ADMIN_TRANSFER' AND sender_id = $1`,
          [app.manager.id],
        )
      )[0]!.n,
    )

  async function expectHandoverRefused(
    res: { status: number; body: unknown },
    status: number,
    code: string,
  ) {
    expect(res.status, JSON.stringify(res.body)).toBe(status)
    expect(codeOf(res)).toBe(code)
  }

  it('AC 4 + 8: his handover stays pending and moves nothing until the receiver confirms', async () => {
    const before = await holdingOf(app.admin.id)
    const res = await transfer(app.manager, app.admin.id, { amount: 250 })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = idOf(res)
    expect(await rowOf(id)).toEqual({
      status: 'PENDING',
      sender_id: app.manager.id,
      receiver_id: app.admin.id,
    })
    expect(await holdingOf(app.admin.id)).toBe(before)

    const ok = await confirm(app.admin, id)
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect((await rowOf(id))!.status).toBe('PAID')
    expect(await holdingOf(app.admin.id)).toBe(before + 250)
  })

  it('AC 8: a handover on behalf of someone else is refused', async () => {
    const n = await managerTransfers()
    const res = await transfer(app.manager, app.admin.id, { senderId: admin2.id })
    await expectHandoverRefused(res, 403, 'FINANCE_MANAGER_CASH_PARTY_NOT_SELF')
    expect(await managerTransfers()).toBe(n)
  })

  it('AC 8 + item 6c: a handover to a non-ADMIN is a 403 (ADMIN receiver only)', async () => {
    const n = await managerTransfers()
    const res = await transfer(app.manager, app.otherManager.id)
    await expectHandoverRefused(res, 403, 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN')
    expect(await managerTransfers()).toBe(n)
  })

  it('SO-2: an unknown receiver is the same 403 as a non-ADMIN one', async () => {
    const n = await managerTransfers()
    const res = await transfer(app.manager, ABSENT_ID)
    await expectHandoverRefused(res, 403, 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN')
    expect(await managerTransfers()).toBe(n)
  })

  it('SPEC-M-2: a MANAGER booking the ADMIN -> MANAGER direction (an ADMIN sender, a MANAGER receiver) is a 403', async () => {
    const booked = async () =>
      Number(
        (
          await q<{ n: string }>(
            `SELECT count(*) AS n FROM transactions WHERE type = 'ADMIN_TRANSFER' AND created_by = $1`,
            [app.manager.id],
          )
        )[0]!.n,
      )
    const n = await booked()
    for (const receiverId of [app.manager.id, app.otherManager.id]) {
      const res = await transfer(app.manager, receiverId, { senderId: app.admin.id })
      expect(deniedReason(res)).toBeNull()
      expect(codeOf(res)).toBe('FINANCE_MANAGER_CASH_PARTY_NOT_SELF')
    }
    expect(await booked()).toBe(n)
  })

  // SO-1: inside the backdate window but before the cutoff month, the handover is refused before
  // any insert. Pin ONLY Date (pg timers and DB now() stay real) so 2026-11-30 is inside the window
  // (BACKDATE_LIMIT_DAYS) on whatever day this runs.
  it('SO-1: a handover dated before December 2026 is refused (period closed to a MANAGER)', async () => {
    const n = await managerTransfers()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-15T12:00:00.000Z'))
      const res = await transfer(app.manager, app.admin.id, { txDate: '2026-11-30' })
      await expectHandoverRefused(res, 403, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
    } finally {
      vi.useRealTimers()
    }
    expect(await managerTransfers()).toBe(n)
  })

  it('item 6a: an ADMIN transfer to a MANAGER is booked PAID at once (no handover)', async () => {
    const res = await transfer(app.admin, app.manager.id)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(await rowOf(idOf(res))).toEqual({
      status: 'PAID',
      sender_id: app.admin.id,
      receiver_id: app.manager.id,
    })
  })

  it('AC 6: a date older than the window is refused (MANAGER is not backdate-exempt)', async () => {
    const n = await managerTransfers()
    const res = await transfer(app.manager, app.admin.id, { txDate: kyivDay(-40) })
    await expectHandoverRefused(res, 400, 'FINANCE_TX_DATE_TOO_OLD')
    expect(await managerTransfers()).toBe(n)
  })

  it('AC 8: only the receiving ADMIN confirms, once', async () => {
    const id = idOf(await transfer(app.manager, app.admin.id))

    const byManager = await confirm(app.manager, id)
    expect(byManager.status).toBe(403)
    expect(codeOf(byManager)).toBe('FORBIDDEN_INSUFFICIENT_ROLE')
    await expectHandoverRefused(await confirm(admin2, id), 409, 'FINANCE_HANDOVER_NOT_PENDING')
    expect((await rowOf(id))!.status).toBe('PENDING')

    expect((await confirm(app.admin, id)).status).toBe(200)
    await expectHandoverRefused(await confirm(app.admin, id), 409, 'FINANCE_HANDOVER_NOT_PENDING')
  })

  it('AC 8: no other status route flips a pending handover (validate, pay, confirm-payout)', async () => {
    const id = idOf(await transfer(app.manager, app.admin.id))
    const hash = `0x${'ab'.repeat(32)}`
    const attempts = [
      [
        'validate',
        await app.call(admin2, 'PATCH', `/api/transactions/${id}/validate`, { action: 'validate' }),
      ],
      [
        'pay',
        await app.call(admin2, 'PATCH', `/api/transactions/${id}/pay`, {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: admin2.id,
          currency: 'USD',
          amount: 301,
          ...FILE_RECEIPT,
        }),
      ],
      [
        'confirm-payout',
        await app.call(admin2, 'POST', `/api/transactions/${id}/confirm-payout`, {
          recipientAdminId: admin2.id,
          method: 'CRYPTO',
          txHash: hash,
        }),
      ],
    ] as const
    expect(
      attempts.map(([route, res]) => ({ route, status: res.status, code: codeOf(res) })),
    ).toEqual([
      { route: 'validate', status: 400, code: 'FINANCE_VALIDATE_WRONG_TYPE' },
      { route: 'pay', status: 400, code: 'FINANCE_PAY_SALARY_ONLY' },
      { route: 'confirm-payout', status: 400, code: 'FINANCE_CONFIRM_PAYOUT_ONLY' },
    ])
    expect((await rowOf(id))!.status).toBe('PENDING')
  })

  it('AC 8: only the author swaps the receipt, and only until the ADMIN confirms', async () => {
    const id = idOf(await transfer(app.manager, app.admin.id))
    const swap = (who: Session, n: number) =>
      app.call(who, 'PATCH', `/api/transactions/${id}/receipt`, {
        receiptExternalUrl: `https://drive.google.com/file/pm7b-handover-swap-${n}`,
      })
    // SO-2: another manager's swap is the scope 403, the same answer as for an unknown row.
    await expectHandoverRefused(
      await swap(app.otherManager, 1),
      403,
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
    expect((await swap(app.manager, 2)).status).toBe(200)
    expect((await confirm(app.admin, id)).status).toBe(200)
    await expectHandoverRefused(
      await swap(app.manager, 3),
      403,
      'FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN',
    )
  })

  it('AC 8: an ADMIN transfer is not a handover and cannot be confirmed', async () => {
    const res = await transfer(app.admin, admin2.id, {
      txDate: kyivDay(-40),
      backdateReason: 'late statement',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = idOf(res)
    expect(await rowOf(id)).toEqual({
      status: 'PAID',
      sender_id: app.admin.id,
      receiver_id: admin2.id,
    })
    await expectHandoverRefused(await confirm(admin2, id), 409, 'FINANCE_HANDOVER_NOT_PENDING')
  })

  // SR-M-5 / CR-L-10 / SO-2 (fix round 4): the RECEIPT upload gate is the attach gate
  // (`isManagerReceiptBindable`): his own live row takes the file; a party-only row an ADMIN booked to
  // him and a soft-deleted row of his are the scope 403, refused before any storage write.
  describe('RECEIPT upload on a cash row (fix round 4)', () => {
    // A real 1x1 PNG: the upload sniffs the content, a fake file is refused before the scope matters.
    const PNG = {
      name: 'pm7b-handover-receipt.png',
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

    const upload = (who: Session, transactionId: string) =>
      app.upload(who, '/api/documents', { category: 'RECEIPT', transactionId }, PNG)

    async function expectNoStorage(res: { status: number; body: unknown }) {
      expect(deniedReason(res)).toBeNull()
      await expectHandoverRefused(res, 403, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      expect(s3Upload).not.toHaveBeenCalled()
    }

    it('his own handover takes the file', async () => {
      const id = idOf(await transfer(app.manager, app.admin.id))
      s3Upload.mockClear()
      const res = await upload(app.manager, id)
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(s3Upload).toHaveBeenCalled()
    })

    it('a party-only row he did not create: he reads it, the upload is refused before storage', async () => {
      const id = idOf(await transfer(app.admin, app.manager.id))
      expect((await app.call(app.manager, 'GET', `/api/transactions/${id}`)).status).toBe(200)
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, id))
    })

    it('a soft-deleted handover of his is refused before storage', async () => {
      const id = idOf(await transfer(app.manager, app.admin.id))
      await q(`UPDATE transactions SET deleted_at = now() WHERE id = $1`, [id])
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, id))
    })

    it('a USDT handover of his is refused before storage (its attach takes an explorer link only)', async () => {
      const id = idOf(await transfer(app.manager, app.admin.id))
      await q(`UPDATE transactions SET currency = 'USDT' WHERE id = $1`, [id])
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, id))
    })

    it('an unknown row is the same 403', async () => {
      s3Upload.mockClear()
      await expectNoStorage(await upload(app.manager, ABSENT_ID))
    })

    // SO-1 / QA-MED-3/4 on the real read path: his DTO carries the receipt and his own `createdBy`
    // only on his receipt row; a party-only row keeps both masked.
    it('his read shows the receipt and his authorship only on his own row', async () => {
      const own = idOf(await transfer(app.manager, app.admin.id))
      const partyOnly = idOf(await transfer(app.admin, app.manager.id))
      const url = 'https://receipts.test/pm7b-r4.pdf'
      await q(`UPDATE transactions SET receipt_external_url = $1 WHERE id = ANY($2::uuid[])`, [
        url,
        [own, partyOnly],
      ])
      const read = async (id: string) =>
        (await app.call(app.manager, 'GET', `/api/transactions/${id}`)).body as Record<
          string,
          unknown
        >
      expect(await read(own)).toMatchObject({ createdBy: app.manager.id, receiptExternalUrl: url })
      expect(await read(partyOnly)).toMatchObject({ createdBy: null, receiptExternalUrl: null })
    })

    // QA-LOW-5 (fix round 5): on his own handover he is the sender and picked the receiving ADMIN, so
    // both names show; a handover an ADMIN booked to him keeps every counterparty masked.
    it('his own handover names him and the receiving ADMIN; a party-only one stays masked', async () => {
      const own = idOf(await transfer(app.manager, admin2.id))
      const partyOnly = idOf(await transfer(app.admin, app.manager.id))
      const [me] = await q<{ display_name: string }>(
        `SELECT display_name FROM users WHERE id = $1`,
        [app.manager.id],
      )
      const read = async (id: string) =>
        (await app.call(app.manager, 'GET', `/api/transactions/${id}`)).body as Record<
          string,
          unknown
        >
      expect(await read(own)).toMatchObject({
        senderName: me!.display_name,
        receiverName: 'PM7b admin 2',
        senderId: null,
        receiverId: null,
      })
      expect(await read(partyOnly)).toMatchObject({ senderName: null, receiverName: null })
    })

    // SO-1 + SO-2 (fix round 5): once an ADMIN replaces the link on his handover, the receipt is no
    // longer his: his read hides it and his own swap is refused, the ADMIN's link kept.
    it('an ADMIN-replaced link on his handover is hidden from him and he cannot swap it', async () => {
      const id = idOf(await transfer(app.manager, app.admin.id))
      const adminUrl = 'https://drive.google.com/file/pm7b-admin-replaced'
      const adminSwap = await app.call(app.admin, 'PATCH', `/api/transactions/${id}/receipt`, {
        receiptExternalUrl: adminUrl,
      })
      expect(adminSwap.status, JSON.stringify(adminSwap.body)).toBe(200)
      const read = (await app.call(app.manager, 'GET', `/api/transactions/${id}`)).body as Record<
        string,
        unknown
      >
      expect(read).toMatchObject({ receiptExternalUrl: null, receiptDocumentId: null })
      const mine = await app.call(app.manager, 'PATCH', `/api/transactions/${id}/receipt`, {
        receiptExternalUrl: 'https://drive.google.com/file/pm7b-manager-takeback',
      })
      await expectHandoverRefused(mine, 403, 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE')
      const [row] = await q<{ receipt_external_url: string | null }>(
        `SELECT receipt_external_url FROM transactions WHERE id = $1`,
        [id],
      )
      expect(row!.receipt_external_url).toBe(adminUrl)
    })
  })
})
