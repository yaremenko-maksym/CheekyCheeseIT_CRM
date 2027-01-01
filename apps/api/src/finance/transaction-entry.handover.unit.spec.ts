/**
 * Manager-role plan PR 7b (AC 6, 8) — the MANAGER cash handover at the TransactionEntryService seam:
 * `createAdminTransfer` by a MANAGER (PENDING, himself only, ADMIN receiver, no backdate) and
 * `confirmHandover` by the receiving ADMIN (one conditional UPDATE + audit row). The real-DB proof
 * is `manager-cash-transfer.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { ForbiddenException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { transactionAuditLog, transactions } from '../database/schema'
import { TransactionEntryService } from './transaction-entry.service'

const dialect = new PgDialect()
const sqlOf = (where: unknown) => dialect.sqlToQuery(where as never)

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@x.com',
  avatarUrl: null,
  locale: 'uk',
  seniorSharePercent: 0,
}
const MANAGER: SessionUser = { ...ADMIN, id: 'manager-1', role: 'MANAGER' }
const SENIOR: SessionUser = { ...ADMIN, id: 'senior-1', role: 'SENIOR' }
const RECEIVER = { id: 'admin-1', role: 'ADMIN', archivedAt: null }
const FILE = { currency: 'USD', receiptExternalUrl: 'https://drive.google.com/file/x' }

const kyivDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('sv-SE', {
    timeZone: 'Europe/Kyiv',
  })

function make(
  opts: {
    receiver?: Record<string, unknown> | null
    /** The receiver under the lock of the write transaction; default unchanged since the read. */
    lockedReceiver?: Record<string, unknown> | null
    updated?: unknown[]
  } = {},
) {
  const inserted: Record<string, unknown>[] = []
  const audits: Record<string, unknown>[] = []
  const locks: string[] = []
  const updates: { set: Record<string, unknown>; where: unknown; returning: unknown }[] = []
  const dbtx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: async (mode: string) => {
            locks.push(mode)
            if (opts.lockedReceiver === null) return []
            return [opts.lockedReceiver ?? opts.receiver ?? RECEIVER]
          },
        }),
      }),
    }),
    update: (table: unknown) => {
      expect(table).toBe(transactions)
      return {
        set: (set: Record<string, unknown>) => ({
          where: (where: unknown) => ({
            returning: async (returning: unknown) => {
              updates.push({ set, where, returning })
              return opts.updated ?? [{ amount: '250', currency: 'USD' }]
            },
          }),
        }),
      }
    },
    insert: (table: unknown) => {
      if (table === transactions) {
        return {
          values: (row: Record<string, unknown>) => ({
            returning: async () => {
              inserted.push(row)
              return [{ id: 'tx-1', ...row }]
            },
          }),
        }
      }
      expect(table).toBe(transactionAuditLog)
      return { values: async (row: Record<string, unknown>) => void audits.push(row) }
    },
  }
  const usersFindFirst = vi.fn(async () =>
    opts.receiver === null ? undefined : (opts.receiver ?? RECEIVER),
  )
  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx))
  const db = {
    db: {
      transaction,
      query: {
        users: { findFirst: usersFindFirst },
        // Task 1.1: the create reads for a replay first; these cases have none.
        transactions: { findFirst: vi.fn(async () => undefined) },
      },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  return { svc, inserted, audits, locks, updates, usersFindFirst, transaction, lifecycle }
}

describe('TransactionEntryService.createAdminTransfer — MANAGER handover', () => {
  const base = { idempotencyKey: 'key-1', receiverId: RECEIVER.id, amount: 250, ...FILE }

  it('books a PENDING handover from himself to the ADMIN', async () => {
    const h = make()
    await expect(h.svc.createAdminTransfer(base, MANAGER)).resolves.toEqual({ id: 'tx-1' })
    expect(h.inserted).toHaveLength(1)
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_TRANSFER',
      status: 'PENDING',
      senderId: MANAGER.id,
      receiverId: RECEIVER.id,
      createdBy: MANAGER.id,
    })
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(1)
  })

  it('accepts himself named as the sender', async () => {
    const h = make()
    await h.svc.createAdminTransfer({ ...base, senderId: MANAGER.id }, MANAGER)
    expect(h.inserted[0]).toMatchObject({ senderId: MANAGER.id, status: 'PENDING' })
  })

  it('refuses another sender before any read or write', async () => {
    const h = make()
    await expect(
      h.svc.createAdminTransfer({ ...base, senderId: 'admin-2' }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_SELF' },
      status: 403,
    })
    expect(h.usersFindFirst).not.toHaveBeenCalled()
    expect(h.inserted).toHaveLength(0)
  })

  it.each([
    ['MANAGER', { id: 'manager-2', role: 'MANAGER', archivedAt: null }],
    ['SENIOR', { id: 'senior-2', role: 'SENIOR', archivedAt: null }],
  ])('refuses a %s receiver with 403 (plan AC 7)', async (_label, receiver) => {
    const h = make({ receiver })
    await expect(
      h.svc.createAdminTransfer({ ...base, receiverId: receiver.id }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN' },
      status: 403,
    })
    expect(h.inserted).toHaveLength(0)
  })

  it('refuses an unknown receiver with the same 403 as a non-ADMIN one (SO-2)', async () => {
    const h = make({ receiver: null })
    await expect(
      h.svc.createAdminTransfer({ ...base, receiverId: 'missing-1' }, MANAGER),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN' },
      status: 403,
    })
    expect(h.inserted).toHaveLength(0)
  })

  it('keeps the 404 for an ADMIN naming an unknown receiver', async () => {
    const h = make({ receiver: null })
    await expect(
      h.svc.createAdminTransfer({ ...base, receiverId: 'missing-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'USER_NOT_FOUND' }, status: 404 })
  })

  it('refuses a pre-cutoff date inside the window before the insert (SO-1)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'))
    try {
      const legacy = make()
      await expect(
        legacy.svc.createAdminTransfer({ ...base, txDate: '2026-11-28' }, MANAGER),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' },
        status: 403,
      })
      expect(legacy.inserted).toHaveLength(0)

      const open = make()
      await open.svc.createAdminTransfer({ ...base, txDate: '2026-12-01' }, MANAGER)
      expect(open.inserted[0]).toMatchObject({ periodMonth: '2026-12', status: 'PENDING' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a date older than the window (AC 6), and books one inside it', async () => {
    const old = make()
    await expect(
      old.svc.createAdminTransfer({ ...base, txDate: kyivDay(-40) }, MANAGER),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_TOO_OLD' }, status: 400 })
    expect(old.inserted).toHaveLength(0)

    const recent = make()
    await recent.svc.createAdminTransfer({ ...base, txDate: kyivDay(-5) }, MANAGER)
    expect(recent.inserted).toHaveLength(1)
  })

  it('lets an ADMIN transfer to a MANAGER, PAID at once (SPEC-H-1)', async () => {
    const h = make({ receiver: { id: 'manager-2', role: 'MANAGER', archivedAt: null } })
    await h.svc.createAdminTransfer({ ...base, receiverId: 'manager-2' }, ADMIN)
    expect(h.inserted[0]).toMatchObject({
      type: 'ADMIN_TRANSFER',
      status: 'PAID',
      senderId: ADMIN.id,
      receiverId: 'manager-2',
    })
  })

  it.each([
    ['demoted', { role: 'SENIOR', archivedAt: null }, 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN'],
    [
      'archived',
      { role: 'MANAGER', archivedAt: new Date('2026-12-01T00:00:00Z') },
      'FINANCE_TRANSFER_RECEIVER_ARCHIVED',
    ],
    ['deleted', null, 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN'],
  ])('refuses a receiver %s after the read: locked, nothing written', async (_, locked, code) => {
    const h = make({
      receiver: { id: 'manager-2', role: 'MANAGER', archivedAt: null },
      lockedReceiver: locked,
    })
    await expect(
      h.svc.createAdminTransfer({ ...base, receiverId: 'manager-2' }, ADMIN),
    ).rejects.toMatchObject({ response: { code }, status: 400 })
    expect(h.locks).toEqual(['share'])
    expect(h.inserted).toHaveLength(0)
  })

  it('keeps the 400 for an ADMIN transfer to a role that is neither ADMIN nor MANAGER', async () => {
    const h = make({ receiver: { id: 'senior-2', role: 'SENIOR', archivedAt: null } })
    await expect(
      h.svc.createAdminTransfer({ ...base, receiverId: 'senior-2' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN' },
      status: 400,
    })
    expect(h.inserted).toHaveLength(0)
  })

  it('never applies the period cutoff to an ADMIN transfer', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'))
    try {
      const h = make({ receiver: { id: 'admin-2', role: 'ADMIN', archivedAt: null } })
      await h.svc.createAdminTransfer(
        { ...base, receiverId: 'admin-2', txDate: '2026-11-28' },
        ADMIN,
      )
      expect(h.inserted[0]).toMatchObject({ periodMonth: '2026-11', status: 'PAID' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an ADMIN transfer PAID, an old date included', async () => {
    const h = make({ receiver: { id: 'admin-2', role: 'ADMIN', archivedAt: null } })
    await h.svc.createAdminTransfer(
      { ...base, receiverId: 'admin-2', txDate: kyivDay(-40), backdateReason: 'found late' },
      ADMIN,
    )
    expect(h.inserted[0]).toMatchObject({ status: 'PAID', senderId: ADMIN.id })
  })
})

describe('TransactionEntryService.confirmHandover', () => {
  it('refuses every role but ADMIN before touching the db', async () => {
    for (const user of [MANAGER, SENIOR]) {
      const h = make()
      await expect(h.svc.confirmHandover('tx-1', user)).rejects.toBeInstanceOf(ForbiddenException)
      expect(h.transaction).not.toHaveBeenCalled()
    }
  })

  it('flips only a live PENDING handover addressed to him, and journals it', async () => {
    const h = make()
    await expect(h.svc.confirmHandover('tx-1', ADMIN)).resolves.toBeUndefined()
    expect(h.updates).toHaveLength(1)
    const [u] = h.updates
    expect(u!.set).toMatchObject({ status: 'PAID', validatedBy: ADMIN.id })
    expect(u!.set['validatedAt']).toBeInstanceOf(Date)
    expect(u!.set['updatedAt']).toBe(u!.set['validatedAt'])
    const where = sqlOf(u!.where)
    expect(where.params).toEqual(['tx-1', 'ADMIN_TRANSFER', 'PENDING', ADMIN.id])
    expect(where.sql).toContain('"id" = $1')
    expect(where.sql).toContain('"type" = $2')
    expect(where.sql).toContain('"status" = $3')
    expect(where.sql).toContain('"receiver_id" = $4')
    expect(where.sql).toContain('"deleted_at" is null')
    expect(u!.returning).toEqual({ amount: transactions.amount, currency: transactions.currency })
    expect(h.audits).toEqual([
      {
        actorId: ADMIN.id,
        targetId: 'tx-1',
        action: 'CONFIRM_HANDOVER',
        metadata: { type: 'ADMIN_TRANSFER', amount: '250', currency: 'USD' },
      },
    ])
  })

  it('journals the real operator under impersonation, but matches the impersonated receiver', async () => {
    const h = make()
    await h.svc.confirmHandover('tx-1', { ...ADMIN, impersonatorId: 'owner-1' })
    expect(h.updates[0]!.set).toMatchObject({ validatedBy: 'owner-1' })
    expect(sqlOf(h.updates[0]!.where).params).toContain(ADMIN.id)
    expect(h.audits[0]).toMatchObject({ actorId: 'owner-1' })
  })

  it('answers 409 and journals nothing when no pending handover matched', async () => {
    const h = make({ updated: [] })
    await expect(h.svc.confirmHandover('tx-1', ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_HANDOVER_NOT_PENDING' },
      status: 409,
    })
    expect(h.audits).toHaveLength(0)
  })
})
