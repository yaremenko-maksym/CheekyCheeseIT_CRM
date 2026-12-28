/**
 * Manager-role plan PR 7b (AC 4, 7) at the PayoutConfirmationService seam: a MANAGER confirms a
 * payout of his own post-cutoff snapshot as its recipient, never for another user, and his claim
 * UPDATE also matches his snapshot so a racing re-snapshot loses him the row. The real-DB proof is
 * `manager-cash-payout.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { transactions, users } from '../database/schema'
import { compiled, makeHarness, payoutRow, user } from '../test/payout-confirmation-harness'

// OD-HASH: the CRYPTO claim is unit-tested in payout-confirmation.service.spec.ts; stubbed here.
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ claimed: true, reclaimedAfterRelease: false })),
  findConsumedTxHash: vi.fn(async () => null),
}))

const NOW = new Date('2026-12-10T10:00:00.000Z')
const ADMIN = user('ADMIN', 'admin-1')
const MANAGER = user('MANAGER', 'manager-1')
const HASH = `0x${'ab'.repeat(32)}`
const readBack = vi.fn(async (id: string) => `dto:${id}`)
const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
const NOT_ALLOWED = { response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' }, status: 403 }

/**
 * A payout of the given snapshot, dated after the cutoff and before NOW. `partyRows` is what the
 * D-PAYOUT allowed-party read on the write transaction returns; the shared harness's `dbtx` does not
 * know that read, so it is added here around each transaction callback. `preRows` is what the fix round 1
 * pre-check (on the base connection, before the recipient lookup) returns; default `partyRows`.
 */
const harness = (
  payout: Record<string, unknown> | null,
  recipient: unknown,
  archivedBatchRows: unknown[] = [],
  partyRows: unknown[] = [{ allowed: true }],
  preRows: unknown[] = partyRows,
) => {
  const h = makeHarness({
    archivedBatchRows,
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
  const partySelect = vi.fn((_fields: { allowed: SQL }) => ({
    from: () => ({ where: () => ({ limit: async () => partyRows }) }),
  }))
  const lockParty = vi.fn(async (_party: SQL, _mode: string) => [recipient])
  const run = h.transaction.getMockImplementation()!
  h.transaction.mockImplementation(async (cb: (tx: object) => Promise<unknown>) =>
    run(async (tx: object) =>
      cb({
        ...tx,
        // The party check is the only read here that selects `allowed`, and the lock before it the
        // only one of `users.archivedAt` (`lockUserRowsFirst`); the rest is the settlement.
        select: (fields: { allowed: SQL } | { archivedAt?: unknown }) => {
          if ('allowed' in fields) return partySelect(fields)
          if (fields.archivedAt === users.archivedAt) {
            return {
              from: () => ({
                where: (party: SQL) => ({ for: (mode: string) => lockParty(party, mode) }),
              }),
            }
          }
          return (tx as { select: (f: unknown) => unknown }).select(fields)
        },
      }),
    ),
  )
  // Fix round 1 (item 5): the base connection serves both the batch read and the party pre-check.
  const preSelect = vi.fn((_fields: { allowed: SQL }) => ({
    from: () => ({ where: () => ({ limit: async () => preRows }) }),
  }))
  const batchSelect = h.select.getMockImplementation()!
  h.select.mockImplementation(((fields?: Record<string, unknown>) =>
    fields && 'allowed' in fields
      ? preSelect(fields as { allowed: SQL })
      : (batchSelect as () => unknown)()) as never)
  return { ...h, partySelect, preSelect, lockParty }
}

/** An income of the payout's request whose project is archived. */
const ARCHIVED_INCOME = { id: 'income-2', payoutRequestId: 'req-1' }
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
    // The batch read and the D-PAYOUT pre-check, both on the base connection.
    expect(h.select).toHaveBeenCalledTimes(2)
    expect(h.preSelect).toHaveBeenCalledTimes(1)
    expect(compiled(h.partySelect.mock.calls[0]![0].allowed).params).toEqual(
      expect.arrayContaining([MANAGER.id]),
    )
  })

  it('confirms with an allowed ADMIN as recipient, checked on the write transaction', async () => {
    const adminRow = { id: ADMIN.id, role: 'ADMIN', archivedAt: null }
    const h = harness({}, adminRow)
    await expect(
      h.svc.confirmPayout('payout-1', ADMIN.id, MANAGER, { txHash: HASH }, readBack),
    ).resolves.toBeDefined()
    expect(h.partySelect).toHaveBeenCalledTimes(1)
    expect(compiled(h.partySelect.mock.calls[0]![0].allowed).params).toEqual(
      expect.arrayContaining([MANAGER.id, ADMIN.id]),
    )
    // His row is held before the check on the write transaction reads it.
    const [party, mode] = h.lockParty.mock.calls[0]!
    expect([compiled(party).params, mode]).toEqual([[ADMIN.id], 'share'])
    expect(h.lockParty.mock.invocationCallOrder[0]).toBeLessThan(
      h.partySelect.mock.invocationCallOrder[0]!,
    )
    const credit = h.inserts.find((i) => i.values['type'] === 'PAYOUT_CONFIRMED')
    expect(credit?.values['receiverId']).toBe(ADMIN.id)
  })

  it.each([
    ['an archived ADMIN', { id: 'admin-old', role: 'ADMIN', archivedAt: new Date() }],
    ['a former (demoted) ADMIN', { id: 'admin-old', role: 'SENIOR', archivedAt: null }],
    ['a non-ADMIN user', { id: 'senior-9', role: 'SENIOR', archivedAt: null }],
  ])('refuses %s as recipient with 403 NOT_ALLOWED and writes nothing', async (_l, row) => {
    const h = harness({}, row, [], [{ allowed: false }])
    await expect(
      h.svc.confirmPayout('payout-1', row.id, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.updates).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('refuses a batch with any archived project before any write (SR-H-1)', async () => {
    const h = harness({}, MANAGER_ROW, [ARCHIVED_INCOME])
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
      const h = harness(payout, MANAGER_ROW, [ARCHIVED_INCOME])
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

  it('refuses an unknown recipient with 403 NOT_ALLOWED before the lookup and the transaction (fix round 1)', async () => {
    const UNKNOWN = '7f1c0d1e-1111-4222-8333-944455556666'
    const h = harness({}, undefined, [], [{ allowed: true }], [])
    await expect(
      h.svc.confirmPayout('payout-1', UNKNOWN, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(compiled(h.preSelect.mock.calls[0]![0].allowed).params).toEqual([UNKNOWN, MANAGER.id])
    expect(h.usersFindFirst).not.toHaveBeenCalled()
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('refuses a recipient revoked after the pre-check: the in-tx check answers 403, nothing written', async () => {
    const adminRow = { id: ADMIN.id, role: 'ADMIN', archivedAt: null }
    const h = harness({}, adminRow, [], [{ allowed: false }], [{ allowed: true }])
    await expect(
      h.svc.confirmPayout('payout-1', ADMIN.id, MANAGER, { txHash: HASH }, readBack),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.preSelect).toHaveBeenCalledTimes(1)
    expect(h.partySelect).toHaveBeenCalledTimes(1)
    expect(h.updates).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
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
    expect(h.partySelect).not.toHaveBeenCalled()
    // The recipient is locked for an ADMIN too, so a demotion or archival cannot slip in between.
    expect(h.lockParty).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'share')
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

  it('still refuses an archived ADMIN recipient with the ADMIN-path code', async () => {
    const h = harness({}, { id: 'admin-old', role: 'ADMIN', archivedAt: new Date() })
    await expect(
      h.svc.confirmPayout('payout-1', 'admin-old', ADMIN, { txHash: HASH }, readBack),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_RECIPIENT_ADMIN_ARCHIVED' } })
    expect(h.transaction).not.toHaveBeenCalled()
  })
})
