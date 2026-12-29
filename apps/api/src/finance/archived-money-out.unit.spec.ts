import { randomUUID } from 'node:crypto'
/**
 * task-archived-user-completeness — AC3, unit-level.
 *
 * `archived-money-paths.realdb.integration.spec.ts` already drives this
 * guard against a real Postgres and asserts nothing is booked. This file
 * exists because that suite is invisible to two things the repo relies on:
 * the mutation gate (Stryker runs the UNIT suite — integration specs are
 * excluded from discovery on any run without the `integration.spec` filter,
 * see vitest.config.mts) and the unit-only CI job. Without a unit-level
 * assertion, deleting the guard is a change every gate accepts.
 *
 * The tests assert the REFUSAL TEXT by fragment, not by importing a constant:
 * an assertion that compares a message with the very literal it should be
 * pinning cannot fail when that literal is emptied.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

const ADMIN: SessionUser = {
  id: '11111111-0000-4000-aa00-000000000001',
  email: 'archived-money-out-admin@test.spec',
  displayName: 'Admin A',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}
const RECEIVER_ID = '11111111-0000-4000-aa00-000000000002'
const RECEIPT =
  'https://etherscan.io/tx/0x6702ab75c57d343f12d291a6345edba302b510b8c2bf183f3718149a61b40425'

const archivedAdminRow = {
  id: RECEIVER_ID,
  role: 'ADMIN' as const,
  archivedAt: new Date('2026-02-28T00:00:00.000Z'),
}

/**
 * A DB double that answers the two lookups these paths make before the guard
 * and then FAILS LOUDLY on anything further. The loudness is the point: if a
 * guard is removed, the call does not quietly succeed against a permissive
 * stub — it reaches a transaction that throws a recognisable error, and the
 * `rejects.toThrow(/…/)` assertion on the refusal text still goes red.
 */
function makeDb(userRow: unknown) {
  return {
    db: {
      query: {
        transactions: { findFirst: vi.fn().mockResolvedValue(undefined) },
        users: { findFirst: vi.fn().mockResolvedValue(userRow) },
      },
      transaction: vi.fn().mockRejectedValue(new Error('DB WRITE REACHED — guard did not fire')),
      execute: vi.fn().mockRejectedValue(new Error('DB WRITE REACHED — guard did not fire')),
      insert: vi.fn(() => {
        throw new Error('DB WRITE REACHED — guard did not fire')
      }),
    },
  } as never
}

describe('AC3 — partner transfers to an archived ADMIN', () => {
  it('createAdminTransfer refuses the RECEIVER, naming the transfer', async () => {
    const svc = makeTransactionsService({ db: makeDb(archivedAdminRow) })

    await expect(
      svc.createAdminTransfer(
        {
          idempotencyKey: randomUUID(),
          receiverId: RECEIVER_ID,
          amount: 50,
          receiptExternalUrl: RECEIPT,
        },
        ADMIN,
      ),
    ).rejects.toThrow(/transfer can't be made/)
  })

  it('createAdminTransfer refuses a link with a malformed hash', async () => {
    const svc = makeTransactionsService({ db: makeDb({ ...archivedAdminRow, archivedAt: null }) })
    await expect(
      svc.createAdminTransfer(
        {
          idempotencyKey: randomUUID(),
          receiverId: RECEIVER_ID,
          amount: 50,
          receiptExternalUrl: 'https://etherscan.io/tx/0xabc',
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_INVALID' } })
  })

  it('CONTROL: an active ADMIN receiver gets past the archival guard', async () => {
    const svc = makeTransactionsService({
      db: makeDb({ ...archivedAdminRow, archivedAt: null }),
    })

    await expect(
      svc.createAdminTransfer(
        {
          idempotencyKey: randomUUID(),
          receiverId: RECEIVER_ID,
          amount: 50,
          receiptExternalUrl: RECEIPT,
        },
        ADMIN,
      ),
    ).rejects.toThrow(/DB WRITE REACHED/)
  })
})
