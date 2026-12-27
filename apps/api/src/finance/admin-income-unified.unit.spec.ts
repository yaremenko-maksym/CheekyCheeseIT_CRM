import { randomUUID } from 'node:crypto'
/**
 * task-admin-income-unified — unit-level (mocked db) coverage of
 * `createAdminIncome`'s receiver-resolution rewrite (§2, owner decision
 * 2026-08-12).
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM THE INTEGRATION SPECS: the mutation
 * gate (task-mutation-gate, #507) runs vitest in NON-integration mode, which
 * structurally excludes every `*.integration.spec.ts` file (see
 * `vitest.config.mts` / `INTEGRATION_SPEC_EXCLUDE_GLOB`) — so real-DB
 * coverage in `admin-income-unified.integration.spec.ts` /
 * `transactions.create.rbac.integration.spec.ts` is INVISIBLE to
 * it. Without a mocked-db unit spec, the entire new receiver-resolution
 * block (RBAC-for-receiverId, the undefined/specific-admin branch (S2: the
 * COMPANY_ACCOUNT pool arm is gone), the active-ADMIN validation, and the currency-forcing that
 * follows from it) reports 0% mutation coverage — confirmed by a real run
 * that surfaced exactly this gap before this file existed.
 *
 * Scope: only the code BEFORE/AROUND `db.transaction(...)` that decides
 * `receiverId` / `fundingSource` / effective currency — the same lines the
 * mutation report flagged (transactions.service.ts:1637-1715). Business
 * outcomes (obligations booked, real persisted rows) stay proven on a real
 * DB in the integration specs; this file is deliberately narrow.
 */
import { BadRequestException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { getTableName } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { COMPANY_ACCOUNT_RECEIVER } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

// The manager share snapshot (PR 5a) is pinned by `manager-share-writers.unit.spec.ts` and
// `manager-share-snapshot.util.spec.ts`; stubbed here so this double needs no manager rows.
vi.mock('./manager-share-snapshot.util', () => ({
  resolveManagerShareSnapshot: vi.fn(async () => ({
    managerId: null,
    managerSharePercent: null,
    managerSharePercentSource: null,
  })),
}))

const ADMIN: SessionUser = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin-caller@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  locale: 'uk',
}

const PROJECT_ID = 'project-1'
const OTHER_ADMIN_ID = 'other-admin-1'

// An address-style explorer link — passes `receiptMandatoryError`'s
// explorer-only check (needs a recognised host + something after it) but
// carries NO extractable 0x+64hex hash, so `consumeTxHash` short-circuits to
// {claimed:false} without touching a `consumed_tx_hashes` table this mock
// does not model. Same trick `onchain-tx-cross-path.integration.spec.ts`
// uses for the identical reason ("An address link passes receipt validation
// but carries no tx hash").
const EXPLORER_NO_HASH = 'https://etherscan.io/address/0xabc'
const PLAIN_URL = 'https://example.com/receipt.png'

function makeProjectRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT_ID,
    seniorId: ADMIN.id,
    companyName: 'Test Co',
    paymentType: 'FOP',
    // task-project-draft-status: required by `assertProjectActive`'s fused
    // fetch+status guard (Д2) — this suite tests receiver resolution, not
    // project confirmation, so every row here is already confirmed.
    status: 'ACTIVE',
    ...overrides,
  }
}

interface MockState {
  projectRow: ReturnType<typeof makeProjectRow> | undefined
  // `users.findFirst` is called AT MOST twice per request (ADMIN's
  // owner lookup, OR ADMIN's specific-receiver lookup — never both in the
  // same call) — a plain shift-queue, same convention as the sibling
  // `usdt-income-idempotency.unit.spec.ts` mock.
  userQueue: Array<{ id: string; role: string; archivedAt: Date | null } | undefined>
  inserts: Array<{
    table: 'transactions' | 'transactionAuditLog' | 'unknown'
    row: Record<string, unknown>
  }>
  // Captures the `where` argument of every `users.findFirst` call — the mock
  // otherwise ignores it entirely (returns the next queued row regardless of
  // what was asked for), which would let a mutant that drops the `where`
  // clause survive silently.
  usersFindFirstArgs: unknown[]
}

function makeService(initial: Partial<MockState> = {}) {
  const state: MockState = {
    projectRow: makeProjectRow(),
    userQueue: [],
    inserts: [],
    usersFindFirstArgs: [],
    ...initial,
  }

  function classify(
    row: Record<string, unknown>,
  ): 'transactions' | 'transactionAuditLog' | 'unknown' {
    if (row['type'] === 'ADMIN_INCOME') return 'transactions'
    if (row['action'] !== undefined) return 'transactionAuditLog'
    return 'unknown'
  }

  const makeInsertBuilder = () => ({
    values: (row: Record<string, unknown>) => {
      const insertedRow = { id: 'generated-tx-id', ...row }
      state.inserts.push({ table: classify(insertedRow), row: insertedRow })
      // Supports BOTH call shapes createAdminIncome/recordUnclaimedCredit use:
      //   await dbtx.insert(transactions).values({...}).returning()
      //   await dbtx.insert(transactionAuditLog).values({...})            (no .returning())
      return { returning: async () => [insertedRow] }
    },
  })

  // #1622: the named receiver is re-read under `FOR SHARE` in the transaction; the lock read
  // returns the same rows the pre-check saw (the lock itself is pinned in admin-income.service.spec).
  let lastUser: Record<string, unknown> | undefined
  const lockedRow = (table: unknown) =>
    getTableName(table as never) === 'users'
      ? lastUser
      : {
          managerId: (state.projectRow as { managerId?: unknown } | undefined)?.managerId ?? null,
          status: state.projectRow?.status,
        }
  const drizzleClient = {
    insert: () => makeInsertBuilder(),
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
      const dbtx = {
        query: { projects: { findFirst: async () => state.projectRow } },
        insert: () => makeInsertBuilder(),
        select: () => ({
          from: (table: unknown) => ({
            where: () => ({
              for: async () => {
                const row = lockedRow(table)
                return row ? [row] : []
              },
            }),
          }),
        }),
      }
      return cb(dbtx)
    },
    query: {
      transactions: { findFirst: vi.fn() },
      projects: { findFirst: async () => state.projectRow },
      users: {
        findFirst: async (args: unknown) => {
          state.usersFindFirstArgs.push(args)
          lastUser = state.userQueue.shift()
          return lastUser
        },
      },
    },
  }
  const db = { db: drizzleClient } as unknown
  const svc = makeTransactionsService({ db: db as never })
  vi.spyOn(svc, 'findOne').mockImplementation(
    async (id: string) => ({ id, type: 'ADMIN_INCOME' }) as never,
  )
  return { svc, state }
}

describe('createAdminIncome — receiver resolution (unit, mocked db)', () => {
  describe('ADMIN: the 3-way receiverId branch', () => {
    it('receiverId undefined → legacy default, credits self, fundingSource stays null', async () => {
      const { svc, state } = makeService({ projectRow: makeProjectRow({ seniorId: ADMIN.id }) })
      await svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 500,
          currency: 'USD',
          receiptExternalUrl: PLAIN_URL,
        },
        ADMIN,
      )
      const txInsert = state.inserts.find((i) => i.table === 'transactions')!
      expect(txInsert.row['receiverId']).toBe(ADMIN.id)
      expect(txInsert.row['fundingSource']).toBeNull()
      expect(txInsert.row['currency']).toBe('USD')
    })

    // Company-account removal S2: the pool sentinel is no receiver any more (the schema takes a
    // uuid only). One that slipped past is an unknown receiver: refused, nothing written, and
    // never a fundingSource=COMPANY_ACCOUNT row (AC 1).
    it('receiverId = a stale COMPANY_ACCOUNT_RECEIVER → refused as an unknown receiver, nothing inserted', async () => {
      const { svc, state } = makeService({
        projectRow: makeProjectRow({ seniorId: ADMIN.id }),
        userQueue: [undefined],
      })
      await expect(
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 500,
            currency: 'UAH',
            receiptExternalUrl: EXPLORER_NO_HASH,
            receiverId: COMPANY_ACCOUNT_RECEIVER,
          },
          ADMIN,
        ),
      ).rejects.toThrow('The recipient must be an active admin')
      expect(state.inserts).toHaveLength(0)
    })

    it('receiverId = a uuid with no matching user → BadRequestException, nothing inserted', async () => {
      const { svc, state } = makeService({
        projectRow: makeProjectRow({ seniorId: ADMIN.id }),
        userQueue: [undefined],
      })
      await expect(
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 500,
            currency: 'USD',
            receiptExternalUrl: PLAIN_URL,
            receiverId: OTHER_ADMIN_ID,
          },
          ADMIN,
        ),
      ).rejects.toThrow('The recipient must be an active admin')
      expect(state.inserts).toHaveLength(0)
      // The mock's `findFirst` returns the next queued row regardless of
      // ARGS — without this, a mutant that drops the `where` clause entirely
      // (`findFirst({})`) would still pass every assertion above.
      expect(state.usersFindFirstArgs[0]).toHaveProperty('where')
    })

    it('receiverId = a uuid whose user is NOT an ADMIN → BadRequestException', async () => {
      const { svc, state } = makeService({
        projectRow: makeProjectRow({ seniorId: ADMIN.id }),
        userQueue: [{ id: OTHER_ADMIN_ID, role: 'SENIOR', archivedAt: null }],
      })
      await expect(
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 500,
            currency: 'USD',
            receiptExternalUrl: PLAIN_URL,
            receiverId: OTHER_ADMIN_ID,
          },
          ADMIN,
        ),
      ).rejects.toThrow('The recipient must be an active admin')
      expect(state.inserts).toHaveLength(0)
      expect(state.usersFindFirstArgs[0]).toHaveProperty('where')
    })

    it('receiverId = an ARCHIVED admin → BadRequestException', async () => {
      const { svc, state } = makeService({
        projectRow: makeProjectRow({ seniorId: ADMIN.id }),
        userQueue: [{ id: OTHER_ADMIN_ID, role: 'ADMIN', archivedAt: new Date('2026-01-01') }],
      })
      await expect(
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 500,
            currency: 'USD',
            receiptExternalUrl: PLAIN_URL,
            receiverId: OTHER_ADMIN_ID,
          },
          ADMIN,
        ),
      ).rejects.toThrow('The recipient must be an active admin')
      expect(state.inserts).toHaveLength(0)
    })

    it('receiverId = an ACTIVE admin → credits THAT admin, fundingSource stays null, currency NOT forced', async () => {
      const { svc, state } = makeService({
        projectRow: makeProjectRow({ seniorId: ADMIN.id }),
        userQueue: [{ id: OTHER_ADMIN_ID, role: 'ADMIN', archivedAt: null }],
      })
      await svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 500,
          currency: 'UAH',
          receiptExternalUrl: PLAIN_URL,
          receiverId: OTHER_ADMIN_ID,
        },
        ADMIN,
      )
      const txInsert = state.inserts.find((i) => i.table === 'transactions')!
      expect(txInsert.row['receiverId']).toBe(OTHER_ADMIN_ID)
      expect(txInsert.row['fundingSource']).toBeNull()
      expect(txInsert.row['currency']).toBe('UAH')
    })
  })

  describe('receipt currency resolution follows data.currency (S2: no company forcing)', () => {
    it('USDT + a non-explorer receipt → rejected (the receipt follows the chosen currency)', async () => {
      const { svc, state } = makeService({ projectRow: makeProjectRow({ seniorId: ADMIN.id }) })
      await expect(
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 500,
            currency: 'USDT',
            receiptExternalUrl: PLAIN_URL,
          },
          ADMIN,
        ),
      ).rejects.toThrow(BadRequestException)
      expect(state.inserts).toHaveLength(0)
    })

    it('personal (non-company) income + a non-explorer url + non-USDT currency → accepted (currency NOT forced)', async () => {
      const { svc, state } = makeService({ projectRow: makeProjectRow({ seniorId: ADMIN.id }) })
      await svc.createAdminIncome(
        {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 500,
          currency: 'UAH',
          receiptExternalUrl: PLAIN_URL,
        },
        ADMIN,
      )
      const txInsert = state.inserts.find((i) => i.table === 'transactions')!
      expect(txInsert.row['currency']).toBe('UAH')
    })
  })

  // AC4 — unit-level complement to the real-DB proof in
  // admin-income-unified.integration.spec.ts: fires identically regardless of
  // which receiverId shape the (now-irrelevant, since it throws first) caller sent.
  describe('USDT-project guard (AC4) — runs before receiverId is ever used', () => {
    it('paymentType=USDT → BadRequestException naming the correct route, nothing inserted', async () => {
      const { svc, state } = makeService({
        projectRow: makeProjectRow({ seniorId: ADMIN.id, paymentType: 'USDT' }),
      })
      await expect(
        svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 500,
            currency: 'USDT',
            receiptExternalUrl: EXPLORER_NO_HASH,
          },
          ADMIN,
        ),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE', statusCode: 400 },
      })
      expect(state.inserts).toHaveLength(0)
    })
  })
})
