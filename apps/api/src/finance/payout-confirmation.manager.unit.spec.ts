/**
 * Manager-role plan PR 7b (AC 4, 7) at the PayoutConfirmationService seam: a MANAGER confirms a
 * payout of his own post-cutoff snapshot as its recipient, never for another user, and his claim
 * UPDATE also matches his snapshot so a racing re-snapshot loses him the row. The real-DB proof is
 * `manager-cash-payout.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transactions } from '../database/schema'
import { compiled, makeHarness, payoutRow, user } from '../test/payout-confirmation-harness'

const NOW = new Date('2026-12-10T10:00:00.000Z')
const ADMIN = user('ADMIN', 'admin-1')
const MANAGER = user('MANAGER', 'manager-1')
const HASH = '0xabcdef1234567890'
const readBack = vi.fn(async (id: string) => `dto:${id}`)
const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }

/** A payout of the given snapshot, dated after the cutoff and before NOW. */
const harness = (
  payout: Record<string, unknown> | null,
  recipient: unknown,
  archivedBatchProjects: unknown[] = [],
) =>
  makeHarness({
    archivedBatchProjects,
    txRows: [
      payout === null
        ? undefined
        : payoutRow({
            periodMonth: '2026-12',
            managerId: MANAGER.id,
            txDate: new Date('2026-12-02T00:00:00.000Z'),
            createdAt: new Date('2026-12-02T00:00:00.000Z'),
            ...payout,
          }),
      { id: 'credit-1' },
    ],
    user: recipient,
  })

const MANAGER_ROW = { id: MANAGER.id, role: 'MANAGER', archivedAt: null }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('confirmPayout — MANAGER (PR 7b)', () => {
  it('confirms a payout of his own snapshot to himself, claiming only his own row', async () => {
    const h = harness({}, MANAGER_ROW)
    await expect(
      h.svc.confirmPayout('payout-1', MANAGER.id, MANAGER, { txHash: HASH }, readBack),
    ).resolves.toBeDefined()
    const claim = h.updates.find((u) => u.table === transactions && u.set['status'] === 'PAID')!
    const where = compiled(claim.where)
    expect(where.params).toEqual(['payout-1', 'PENDING_PAYMENT', MANAGER.id, '2026-11'])
    expect(where.sql).toContain('"manager_id" = $3')
    expect(where.sql).toContain('"period_month" > $4')
    expect(h.select).toHaveBeenCalledTimes(1)
  })

  it('refuses a batch with any archived project before any write (SR-H-1)', async () => {
    const h = harness({}, MANAGER_ROW, [{ id: 'project-2' }])
    await expect(
      h.svc.confirmPayout('payout-1', MANAGER.id, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it.each([
    ['already confirmed', { status: 'PAID' }],
    ['not a payout', { type: 'EXPENSE' }],
  ])(
    'his own row %s with an archived batch project answers the scope 403 first (CR-L-7)',
    async (_label, payout) => {
      const h = harness(payout, MANAGER_ROW, [{ id: 'project-2' }])
      await expect(
        h.svc.confirmPayout('payout-1', MANAGER.id, MANAGER, { txHash: HASH }, readBack),
      ).rejects.toMatchObject(OUT_OF_SCOPE)
      expect(h.transaction).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['an unknown id', null],
    ['another manager, already confirmed', { managerId: 'manager-2', status: 'PAID' }],
    ['another manager, not a payout', { managerId: 'manager-2', type: 'EXPENSE' }],
  ])('answers the scope 403 first for %s (SR-M-2)', async (_label, payout) => {
    const h = harness(payout, MANAGER_ROW)
    await expect(
      h.svc.confirmPayout('payout-1', MANAGER.id, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('refuses another recipient before any read', async () => {
    const h = harness({}, MANAGER_ROW)
    await expect(
      h.svc.confirmPayout('payout-1', ADMIN.id, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_SELF' },
      status: 403,
    })
    expect(h.txFindFirst).not.toHaveBeenCalled()
  })

  it.each([
    ['another manager', { managerId: 'manager-2' }],
    ['no manager', { managerId: null }],
    ['a legacy month', { periodMonth: '2026-11' }],
  ])('refuses a payout of %s and writes nothing', async (_label, payout) => {
    const h = harness(payout, MANAGER_ROW)
    await expect(
      h.svc.confirmPayout('payout-1', MANAGER.id, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.transaction).not.toHaveBeenCalled()
  })
})

describe('confirmPayout — ADMIN keeps his rules (PR 7b)', () => {
  it('claims any snapshot without a manager predicate', async () => {
    const h = harness({ managerId: 'manager-2' }, { id: ADMIN.id, role: 'ADMIN', archivedAt: null })
    await h.svc.confirmPayout('payout-1', ADMIN.id, ADMIN, { txHash: HASH }, readBack)
    const claim = h.updates.find((u) => u.table === transactions && u.set['status'] === 'PAID')!
    expect(compiled(claim.where).params).toEqual(['payout-1', 'PENDING_PAYMENT'])
    expect(h.select).not.toHaveBeenCalled()
  })

  it('still answers 404 for an unknown id', async () => {
    const h = harness(null, { id: ADMIN.id, role: 'ADMIN', archivedAt: null })
    await expect(
      h.svc.confirmPayout('payout-1', ADMIN.id, ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' }, status: 404 })
  })

  it('still refuses a non-ADMIN recipient', async () => {
    const h = harness({}, MANAGER_ROW)
    await expect(
      h.svc.confirmPayout('payout-1', MANAGER.id, ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_RECIPIENT_MUST_BE_ADMIN' } })
    expect(h.transaction).not.toHaveBeenCalled()
  })
})
