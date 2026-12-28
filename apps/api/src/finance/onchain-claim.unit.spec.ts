/**
 * Characterization of the on-chain claim registry surface of TransactionsService:
 *
 *   public   releaseOnChainHash, inspectOnChainHash
 *   private  describeReferent, resolveReceiptHashTransition,
 *            recordReclaimAfterRelease, recordReceiptClaimDivergence
 *
 * Their only collaborators are `this.db` and `this.logger`. Real-DB behaviour is
 * covered by onchain-tx-cross-path.integration.spec.ts; THESE unit tests pin the
 * observable contract against a recording drizzle double so the mutation gate
 * (which runs the unit suite only) has a net under the code.
 *
 * Pins CURRENT behaviour: which rows are read, which audit rows are written, in
 * which order relative to the transaction boundary, and what is returned.
 *
 * The double mirrors the drizzle surface these methods touch:
 *   db.transaction(cb)                          — cb receives the same client
 *   db.update(t).set(v).where(w).returning(c)   — releaseConsumedTxHash
 *   db.insert(t).values(v)                      — audit journal
 *   db.query.consumedTxHashes.findFirst/findMany
 *   db.query.transactions.findFirst
 *   db.query.payoutRequests.findFirst
 */
import { ForbiddenException } from '@nestjs/common'
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { ON_CHAIN_TX_HASH_RE, TRON_TX_HASH_RE, type SessionUser } from '@crm/shared'
import { COMPANY_ACCOUNT_FUNDING_SOURCE } from './company-account-balance'
import {
  consumedTxHashes,
  payoutRequests,
  transactionAuditLog,
  transactions,
} from '../database/schema'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { OnChainClaimService } from './onchain-claim.service'

const H1 = `0x${'a'.repeat(64)}`
const H2 = `0x${'b'.repeat(64)}`
const H1_URL_UPPER = `https://etherscan.io/tx/0x${'A'.repeat(64)}`

const ADMIN: SessionUser = {
  id: 'admin-actor',
  role: 'ADMIN',
  displayName: 'Admin Actor',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  locale: 'uk',
}
const SENIOR: SessionUser = { ...ADMIN, id: 'senior-actor', role: 'SENIOR' }
const JUNIOR: SessionUser = { ...ADMIN, id: 'junior-actor', role: 'JUNIOR' }
const HR: SessionUser = { ...ADMIN, id: 'hr-actor', role: 'HR' }
const DROP: SessionUser = { ...ADMIN, id: 'drop-actor', role: 'DROP' }

interface Doubles {
  /** rows `update(...).returning()` yields (release) */
  released?: Array<{ txHash: string; purpose: string; referenceId: string | null }>
  consumedFindFirst?: { purpose: string; referenceId: string | null } | undefined
  consumedFindMany?: Array<Record<string, unknown>>
  txRow?: Record<string, unknown> | undefined
  payoutRow?: Record<string, unknown> | undefined
  payoutRequestRow?: Record<string, unknown> | undefined
  /** live incomes that may name the released transfer */
  incomeRows?: Array<Record<string, unknown>>
}

function makeHarness(d: Doubles = {}) {
  const events: string[] = []
  const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = []
  const updates: Array<{
    table: unknown
    set: Record<string, unknown>
    where: unknown
    returning: unknown
  }> = []

  const consumedFindFirst = vi.fn(async (_a: unknown) => d.consumedFindFirst)
  const consumedFindMany = vi.fn(async (_a: unknown) => d.consumedFindMany ?? [])
  const txFindFirst = vi.fn(async (_a: unknown) => d.txRow)
  const txFindMany = vi.fn(async (_a: unknown) => d.incomeRows ?? [])
  const payoutRequestFindFirst = vi.fn(async (_a: unknown) => d.payoutRequestRow)
  // The PAYOUT branch reads `transactions.findFirst` too; a dedicated payout row
  // takes precedence there so one double serves both branches.
  txFindFirst.mockImplementation(async () => d.payoutRow ?? d.txRow)

  const client = {
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      events.push('tx-begin')
      const out = await cb(client)
      events.push('tx-end')
      return out
    }),
    update: vi.fn((table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => ({
          returning: async (returning: unknown) => {
            events.push('update')
            updates.push({ table, set, where, returning })
            return d.released ?? []
          },
        }),
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        events.push('insert')
        inserts.push({ table, values })
        // `consumeTxHash` chains; the journal insert awaits the values() call itself.
        const returning = async () => [{ id: 'claim-1' }]
        return Object.assign(Promise.resolve(), {
          returning,
          onConflictDoNothing: () => ({ returning }),
        })
      },
    })),
    /** `consumeTxHash` looks for the released claim before this one */
    select: vi.fn(() => ({
      from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [] }) }) }),
    })),
    query: {
      consumedTxHashes: { findFirst: consumedFindFirst, findMany: consumedFindMany },
      transactions: { findFirst: txFindFirst, findMany: txFindMany },
      payoutRequests: { findFirst: payoutRequestFindFirst },
    },
  }
  const svc = makeTransactionsService({ db: { db: client } as never })
  const collaborator = (svc as unknown as { onChainClaim: object }).onChainClaim
  const logger = (collaborator as unknown as { logger: { warn: (m: string) => void } }).logger
  const warn = vi.spyOn(logger, 'warn').mockImplementation((m: string) => {
    events.push(`warn:${m}`)
  })
  const priv = collaborator as unknown as {
    describeReferent: (
      tx: unknown,
      purpose: string,
      referenceId: string | null,
    ) => Promise<Record<string, unknown>>
    resolveReceiptHashTransition: (
      tx: Record<string, unknown>,
      next: string | null,
      currentUser: SessionUser,
    ) => Promise<Record<string, unknown>>
    recordReclaimAfterRelease: (tx: unknown, p: Record<string, unknown>) => Promise<void>
    recordReceiptClaimDivergence: (tx: unknown, p: Record<string, unknown>) => Promise<void>
  }
  return {
    svc,
    svcClaim: collaborator as unknown as OnChainClaimService,
    priv,
    client,
    events,
    inserts,
    updates,
    warn,
    consumedFindFirst,
    consumedFindMany,
    txFindFirst,
    txFindMany,
    payoutRequestFindFirst,
  }
}

const MISSING = {
  exists: false,
  settled: false,
  status: null,
  fundingSource: null,
  currency: null,
  creditsCompanyAccount: false,
  deletedAt: null,
  type: null,
}

describe('releaseOnChainHash', () => {
  it.each([
    ['SENIOR', SENIOR],
    ['JUNIOR', JUNIOR],
    ['HR', HR],
    ['DROP', DROP],
  ])('%s is forbidden before any db work', async (_n, user) => {
    const h = makeHarness()
    await expect(h.svc.releaseOnChainHash(H1, 'typo', user)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(h.client.transaction).not.toHaveBeenCalled()
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('rejects a value with no on-chain hash as 400 FINANCE_TX_HASH_INVALID, before the reason check', async () => {
    const h = makeHarness()
    // Reason is also empty: the hash error must win (order of the guards).
    await expect(h.svc.releaseOnChainHash('0xSIM-not-a-hash', '   ', ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_INVALID', statusCode: 400 },
      status: 400,
    })
    expect(h.client.transaction).not.toHaveBeenCalled()
  })

  it('rejects a blank / whitespace-only reason as 400 FINANCE_TX_HASH_RELEASE_REASON_REQUIRED', async () => {
    const h = makeHarness()
    await expect(h.svc.releaseOnChainHash(H1, '  \t ', ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_RELEASE_REASON_REQUIRED', statusCode: 400 },
      status: 400,
    })
    await expect(h.svc.releaseOnChainHash(H1, '', ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_RELEASE_REASON_REQUIRED' },
    })
    expect(h.client.transaction).not.toHaveBeenCalled()
  })

  it('unclaimed hash → 404 FINANCE_TX_HASH_NOT_CONSUMED, nothing journaled, nothing logged', async () => {
    const h = makeHarness({ released: [] })
    await expect(h.svc.releaseOnChainHash(H1, 'why', ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_NOT_CONSUMED', statusCode: 404 },
      status: 404,
    })
    expect(h.updates).toHaveLength(1)
    expect(h.inserts).toHaveLength(0)
    expect(h.warn).not.toHaveBeenCalled()
    expect(h.events).toEqual(['tx-begin', 'update'])
  })

  it('happy path: tombstones the normalized hash, journals inside the tx, logs after commit, returns released + referent', async () => {
    const REF = 'tx-row-1'
    const h = makeHarness({
      released: [{ txHash: H1, purpose: 'ADMIN_INCOME', referenceId: REF }],
      txRow: {
        type: 'ADMIN_INCOME',
        status: 'PAID',
        currency: 'USDT',
        fundingSource: 'COMPANY_ACCOUNT',
      },
    })

    const res = await h.svc.releaseOnChainHash(H1_URL_UPPER, '  typo in hash  ', ADMIN)

    // update: consumed_tx_hashes tombstone, trimmed reason, actor, a Date
    expect(h.updates).toHaveLength(1)
    const upd = h.updates[0]!
    expect(upd.table).toBe(consumedTxHashes)
    expect(upd.set.releasedBy).toBe('admin-actor')
    expect(upd.set.releasedReason).toBe('typo in hash')
    expect(upd.set.releasedAt).toBeInstanceOf(Date)
    expect(Object.keys(upd.set).sort()).toEqual(['releasedAt', 'releasedBy', 'releasedReason'])
    expect(upd.where).toEqual(
      and(eq(consumedTxHashes.txHash, H1), isNull(consumedTxHashes.releasedAt)),
    )
    expect(upd.returning).toEqual({
      txHash: consumedTxHashes.txHash,
      purpose: consumedTxHashes.purpose,
      referenceId: consumedTxHashes.referenceId,
    })

    const referent = {
      exists: true,
      settled: true,
      status: 'PAID',
      fundingSource: 'COMPANY_ACCOUNT',
      currency: 'USDT',
      creditsCompanyAccount: true,
      deletedAt: null,
      type: 'ADMIN_INCOME',
    }
    // journal row
    expect(h.inserts).toHaveLength(1)
    expect(h.inserts[0]!.table).toBe(transactionAuditLog)
    expect(h.inserts[0]!.values).toEqual({
      actorId: 'admin-actor',
      targetId: REF,
      action: 'ONCHAIN_HASH_RELEASED',
      metadata: {
        txHash: H1,
        purpose: 'ADMIN_INCOME',
        referenceId: REF,
        reason: 'typo in hash',
        referent,
        heldBy: null,
      },
    })

    // returned shape
    expect(res).toEqual({
      txHash: H1,
      purpose: 'ADMIN_INCOME',
      referenceId: REF,
      referent,
      heldBy: null,
    })

    // log strictly AFTER the commit, exact text
    expect(h.events).toEqual([
      'tx-begin',
      'update',
      'insert',
      'tx-end',
      'warn:[onchain-registry] hash RELEASED by admin admin-actor — ' +
        'purpose=ADMIN_INCOME referenceId=tx-row-1 referentSettled=true ' +
        'referentCreditsCompanyAccount=true. The transfer can be settled again.',
    ])
  })

  it('attributes the journal row to the impersonator when impersonating', async () => {
    const h = makeHarness({
      released: [{ txHash: H1, purpose: 'ADMIN_INCOME', referenceId: 'r1' }],
    })
    await h.svc.releaseOnChainHash(H1, 'r', { ...ADMIN, impersonatorId: 'real-admin' })
    expect(h.inserts[0]!.values.actorId).toBe('real-admin')
    // the tombstone still names the session user
    expect(h.updates[0]!.set.releasedBy).toBe('admin-actor')
    // log names the session user
    expect(h.events.at(-1)).toContain('RELEASED by admin admin-actor')
  })

  it('claim with no referenceId: audit target falls back to the actor, referent is "missing", log says referenceId=none', async () => {
    const h = makeHarness({
      released: [{ txHash: H1, purpose: 'PAYOUT', referenceId: null }],
    })
    const res = await h.svc.releaseOnChainHash(H1, 'orphan', ADMIN)

    expect(res).toEqual({
      txHash: H1,
      purpose: 'PAYOUT',
      referenceId: null,
      referent: MISSING,
      heldBy: null,
    })
    expect(h.inserts[0]!.values).toEqual({
      actorId: 'admin-actor',
      targetId: 'admin-actor',
      action: 'ONCHAIN_HASH_RELEASED',
      metadata: {
        txHash: H1,
        purpose: 'PAYOUT',
        referenceId: null,
        reason: 'orphan',
        referent: MISSING,
        heldBy: null,
      },
    })
    // no referent lookup at all when there is no referenceId
    expect(h.txFindFirst).not.toHaveBeenCalled()
    expect(h.payoutRequestFindFirst).not.toHaveBeenCalled()
    expect(h.events.at(-1)).toBe(
      'warn:[onchain-registry] hash RELEASED by admin admin-actor — ' +
        'purpose=PAYOUT referenceId=none referentSettled=false ' +
        'referentCreditsCompanyAccount=false. The transfer can be settled again.',
    )
  })

  it('log reflects a settled-but-not-crediting referent (CASH payout is spent without entering the pool)', async () => {
    const h = makeHarness({
      released: [{ txHash: H1, purpose: 'PAYOUT', referenceId: 'pr-1' }],
      payoutRow: { status: 'PAID', fundingSource: null, currency: 'USDT' },
    })
    const res = await h.svc.releaseOnChainHash(H1, 'r', ADMIN)
    expect(res.referent).toEqual({
      exists: true,
      settled: true,
      status: 'PAID',
      fundingSource: null,
      currency: 'USDT',
      creditsCompanyAccount: false,
      deletedAt: null,
      type: 'PAYOUT',
    })
    expect(h.events.at(-1)).toContain('referentSettled=true referentCreditsCompanyAccount=false.')
  })

  it('another live income that names the transfer takes the claim over (owner decision 2026-12-27)', async () => {
    const h = makeHarness({
      released: [{ txHash: H1, purpose: 'ADMIN_INCOME', referenceId: 'inc-1' }],
      txRow: { type: 'ADMIN_INCOME', status: 'PAID', currency: 'USDT', fundingSource: null },
      incomeRows: [
        // The recorded hash wins over the link: this income names another transfer.
        { id: 'inc-0', txHash: H2, receiptExternalUrl: H1_URL_UPPER },
        { id: 'inc-2', txHash: null, receiptExternalUrl: H1_URL_UPPER },
        { id: 'inc-3', txHash: H1, receiptExternalUrl: null },
      ],
    })
    const res = await h.svc.releaseOnChainHash(H1, 'wrong row', ADMIN)
    expect(res.heldBy).toBe('inc-2')
    expect(h.inserts[0]).toEqual({
      table: consumedTxHashes,
      values: {
        txHash: H1,
        purpose: 'ADMIN_INCOME',
        referenceId: 'inc-2',
        consumedByUserId: 'admin-actor',
      },
    })
    expect(h.inserts[1]?.values).toMatchObject({
      targetId: 'inc-1',
      action: 'ONCHAIN_HASH_RELEASED',
      metadata: { heldBy: 'inc-2' },
    })
    expect(h.events.slice(0, -1)).toEqual(['tx-begin', 'update', 'insert', 'insert', 'tx-end'])
    expect(h.events.at(-1)).toContain('The claim moved to income inc-2.')
    // Live incomes other than the one that lost the claim, oldest first.
    const [args] = h.txFindMany.mock.calls[0] as unknown as [
      { where: SQL; orderBy: unknown; columns: unknown },
    ]
    expect(args.columns).toEqual({ id: true, txHash: true, receiptExternalUrl: true })
    const { sql: text, params } = new PgDialect().sqlToQuery(args.where)
    expect(text).toContain('"deleted_at" is null')
    expect(text).toContain('"id" <> ')
    expect(params).toEqual([
      'ADMIN_INCOME',
      'inc-1',
      TRON_TX_HASH_RE.source,
      ON_CHAIN_TX_HASH_RE.source,
      TRON_TX_HASH_RE.source,
      ON_CHAIN_TX_HASH_RE.source,
      H1,
    ])
    expect(args.orderBy).toEqual([transactions.createdAt])
  })
})

describe('a link that names two transfers', () => {
  it('releases and shows no claim: 400 in its own words', async () => {
    const h = makeHarness()
    const two = `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/0x${'a'.repeat(64)}`
    const refused = { status: 400, response: { code: 'FINANCE_TX_LINK_TWO_TRANSFERS' } }
    await expect(h.svc.releaseOnChainHash(two, 'reason', ADMIN)).rejects.toMatchObject(refused)
    await expect(h.svc.inspectOnChainHash(two, ADMIN)).rejects.toMatchObject(refused)
    expect(h.client.transaction).not.toHaveBeenCalled()
  })
})

describe('inspectOnChainHash', () => {
  it.each([
    ['SENIOR', SENIOR],
    ['JUNIOR', JUNIOR],
    ['HR', HR],
    ['DROP', DROP],
  ])('%s is forbidden before any db work', async (_n, user) => {
    const h = makeHarness()
    await expect(h.svc.inspectOnChainHash(H1, user)).rejects.toBeInstanceOf(ForbiddenException)
    expect(h.consumedFindMany).not.toHaveBeenCalled()
  })

  it('rejects a non-hash as 400 FINANCE_TX_HASH_INVALID', async () => {
    const h = makeHarness()
    await expect(h.svc.inspectOnChainHash('0xMANUAL-123', ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_INVALID', statusCode: 400 },
      status: 400,
    })
    expect(h.consumedFindMany).not.toHaveBeenCalled()
  })

  it.each([['ADMIN', ADMIN]])(
    '%s may inspect; unknown hash → { txHash (normalized), claimed:false } and nothing else',
    async (_n, user) => {
      const h = makeHarness({ consumedFindMany: [] })
      const res = await h.svc.inspectOnChainHash(H1_URL_UPPER, user)
      expect(res).toEqual({ txHash: H1, claimed: false })
      expect(Object.keys(res)).toEqual(['txHash', 'claimed'])
      expect(h.consumedFindMany).toHaveBeenCalledWith({ where: eq(consumedTxHashes.txHash, H1) })
      // no referent lookup for an unknown hash
      expect(h.txFindFirst).not.toHaveBeenCalled()
    },
  )

  it('active claim: claimed:true, ISO dates, null release fields, referent described', async () => {
    const created = new Date('2026-05-01T10:00:00.000Z')
    const h = makeHarness({
      consumedFindMany: [
        {
          txHash: H1,
          purpose: 'COMPANY_DEPOSIT',
          referenceId: 'dep-1',
          consumedByUserId: 'u-1',
          createdAt: created,
          releasedAt: null,
          releasedBy: null,
          releasedReason: null,
        },
      ],
      txRow: { type: 'COMPANY_DEPOSIT', status: 'PAID', currency: 'USDT', fundingSource: null },
    })
    const res = await h.svc.inspectOnChainHash(H1, ADMIN)
    expect(res).toEqual({
      txHash: H1,
      claimed: true,
      purpose: 'COMPANY_DEPOSIT',
      referenceId: 'dep-1',
      consumedByUserId: 'u-1',
      consumedAt: '2026-05-01T10:00:00.000Z',
      releasedAt: null,
      releasedBy: null,
      releasedReason: null,
      referent: {
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: null,
        currency: 'USDT',
        creditsCompanyAccount: true,
        deletedAt: null,
        type: 'COMPANY_DEPOSIT',
      },
    })
  })

  it('released tombstone: claimed:false with release facts and ISO releasedAt', async () => {
    const h = makeHarness({
      consumedFindMany: [
        {
          txHash: H1,
          purpose: 'ADMIN_INCOME',
          referenceId: null,
          consumedByUserId: null,
          createdAt: new Date('2026-05-01T10:00:00.000Z'),
          releasedAt: new Date('2026-05-02T11:30:00.000Z'),
          releasedBy: 'admin-1',
          releasedReason: 'typo',
        },
      ],
    })
    const res = await h.svc.inspectOnChainHash(H1, ADMIN)
    expect(res).toEqual({
      txHash: H1,
      claimed: false,
      purpose: 'ADMIN_INCOME',
      referenceId: null,
      consumedByUserId: null,
      consumedAt: '2026-05-01T10:00:00.000Z',
      releasedAt: '2026-05-02T11:30:00.000Z',
      releasedBy: 'admin-1',
      releasedReason: 'typo',
      referent: MISSING,
    })
  })

  it('MED-J: re-claim after release — the ACTIVE claim wins over a newer-listed tombstone', async () => {
    const tomb = {
      txHash: H1,
      purpose: 'ADMIN_INCOME',
      referenceId: 'old',
      consumedByUserId: 'u-old',
      createdAt: new Date('2026-05-03T00:00:00.000Z'),
      releasedAt: new Date('2026-05-04T00:00:00.000Z'),
      releasedBy: 'admin-1',
      releasedReason: 'r',
    }
    const active = {
      txHash: H1,
      purpose: 'PAYOUT',
      referenceId: 'new',
      consumedByUserId: 'u-new',
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
      releasedAt: null,
      releasedBy: null,
      releasedReason: null,
    }
    const h = makeHarness({ consumedFindMany: [tomb, active] })
    const res = await h.svc.inspectOnChainHash(H1, ADMIN)
    expect(res).toMatchObject({ claimed: true, purpose: 'PAYOUT', referenceId: 'new' })
  })

  it('with only tombstones, the NEWEST one is reported regardless of list order', async () => {
    const mk = (ref: string, created: string, released: string) => ({
      txHash: H1,
      purpose: 'ADMIN_INCOME',
      referenceId: ref,
      consumedByUserId: null,
      createdAt: new Date(created),
      releasedAt: new Date(released),
      releasedBy: 'a',
      releasedReason: 'r',
    })
    const oldest = mk('oldest', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')
    const newest = mk('newest', '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00.000Z')
    const mid = mk('mid', '2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z')
    for (const order of [
      [oldest, newest, mid],
      [newest, oldest, mid],
      [mid, oldest, newest],
    ]) {
      const h = makeHarness({ consumedFindMany: order })
      const res = await h.svc.inspectOnChainHash(H1, ADMIN)
      expect(res).toMatchObject({ claimed: false, referenceId: 'newest' })
    }
  })

  it('describes the referent through the pooled client with the claim purpose/referenceId', async () => {
    const h = makeHarness({
      consumedFindMany: [
        {
          txHash: H1,
          purpose: 'PAYOUT',
          referenceId: 'pr-9',
          consumedByUserId: 'u',
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          releasedAt: null,
          releasedBy: null,
          releasedReason: null,
        },
      ],
      payoutRow: {
        status: 'PAID',
        fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        currency: 'USDT',
      },
    })
    const res = (await h.svc.inspectOnChainHash(H1, ADMIN)) as { referent: Record<string, unknown> }
    expect(res.referent).toMatchObject({ exists: true, settled: true, creditsCompanyAccount: true })
    expect(h.txFindFirst).toHaveBeenCalledTimes(1)
  })
})

describe('describeReferent', () => {
  it('no referenceId → missing, for any purpose, without querying', async () => {
    const h = makeHarness()
    expect(await h.priv.describeReferent(h.client, 'PAYOUT', null)).toEqual(MISSING)
    expect(await h.priv.describeReferent(h.client, 'ADMIN_INCOME', null)).toEqual(MISSING)
    expect(h.txFindFirst).not.toHaveBeenCalled()
    expect(h.payoutRequestFindFirst).not.toHaveBeenCalled()
  })

  describe('PAYOUT', () => {
    it('queries the newest PAYOUT ledger row for the request (deterministic pick)', async () => {
      const h = makeHarness({
        payoutRow: { status: 'PENDING', fundingSource: null, currency: 'USDT' },
      })
      await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-1')
      expect(h.txFindFirst).toHaveBeenCalledWith({
        where: and(eq(transactions.payoutRequestId, 'pr-1'), eq(transactions.type, 'PAYOUT')),
        orderBy: [sql`${transactions.deletedAt} IS NOT NULL`, desc(transactions.createdAt)],
        columns: { status: true, fundingSource: true, currency: true, deletedAt: true },
      })
    })

    it('PAID + COMPANY_ACCOUNT marker + USDT → settled and credits the pool', async () => {
      const h = makeHarness({
        payoutRow: {
          status: 'PAID',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
          currency: 'USDT',
        },
      })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-1')).toEqual({
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        currency: 'USDT',
        creditsCompanyAccount: true,
        deletedAt: null,
        type: 'PAYOUT',
      })
      expect(h.payoutRequestFindFirst).not.toHaveBeenCalled()
    })

    it('PAID but no company marker (CASH / ADMIN_USDT) → settled, does NOT credit', async () => {
      const h = makeHarness({
        payoutRow: { status: 'PAID', fundingSource: null, currency: 'USDT' },
      })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-1')).toMatchObject({
        settled: true,
        creditsCompanyAccount: false,
        fundingSource: null,
      })
    })

    it('PAID with company marker but non-USDT currency → does NOT credit', async () => {
      const h = makeHarness({
        payoutRow: {
          status: 'PAID',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
          currency: 'EUR',
        },
      })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-1')).toMatchObject({
        settled: true,
        currency: 'EUR',
        creditsCompanyAccount: false,
      })
    })

    it('not PAID (marker + USDT present) → not settled, does NOT credit', async () => {
      const h = makeHarness({
        payoutRow: {
          status: 'PENDING',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
          currency: 'USDT',
        },
      })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-1')).toEqual({
        exists: true,
        settled: false,
        status: 'PENDING',
        fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        currency: 'USDT',
        creditsCompanyAccount: false,
        deletedAt: null,
        type: 'PAYOUT',
      })
    })

    it('no ledger stub but payout_request PAID (imported payout) → exists + settled, funding unknown, no credit', async () => {
      const h = makeHarness({ payoutRequestRow: { status: 'PAID', txHash: H1 } })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-imp')).toEqual({
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: null,
        currency: null,
        creditsCompanyAccount: false,
        deletedAt: null,
        type: null,
      })
      expect(h.payoutRequestFindFirst).toHaveBeenCalledWith({
        where: eq(payoutRequests.id, 'pr-imp'),
        columns: { status: true, txHash: true },
      })
    })

    it('no ledger stub, payout_request not PAID → exists but not settled', async () => {
      const h = makeHarness({ payoutRequestRow: { status: 'PENDING', txHash: null } })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-2')).toEqual({
        exists: true,
        settled: false,
        status: 'PENDING',
        fundingSource: null,
        currency: null,
        creditsCompanyAccount: false,
        deletedAt: null,
        type: null,
      })
    })

    it('neither ledger stub nor payout_request nor PAYOUT row by id → missing', async () => {
      const h = makeHarness()
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-3')).toEqual(MISSING)
      expect(h.txFindFirst).toHaveBeenCalledTimes(2)
    })

    it('a request-less confirmPayout claim (referenceId = the PAYOUT row id) is described from that row', async () => {
      const h = makeHarness()
      h.txFindFirst
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ status: 'PAID', fundingSource: null, currency: 'USDT' })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'payout-tx-1')).toEqual({
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: null,
        currency: 'USDT',
        creditsCompanyAccount: false,
        deletedAt: null,
        type: 'PAYOUT',
      })
      expect(h.txFindFirst).toHaveBeenLastCalledWith({
        where: and(eq(transactions.id, 'payout-tx-1'), eq(transactions.type, 'PAYOUT')),
        columns: { status: true, fundingSource: true, currency: true, deletedAt: true },
      })
    })

    it('a request-less PAYOUT row still PENDING_PAYMENT → exists, not settled', async () => {
      const h = makeHarness()
      h.txFindFirst
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ status: 'PENDING_PAYMENT', fundingSource: null, currency: 'USDT' })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'payout-tx-2')).toMatchObject({
        exists: true,
        settled: false,
        status: 'PENDING_PAYMENT',
      })
    })
  })

  describe('a soft-deleted referent is reported as deleted, not settled, crediting nothing', () => {
    const deletedAt = new Date('2026-12-10T08:00:00.000Z')
    const creditingRow = {
      status: 'PAID',
      fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
      currency: 'USDT',
      deletedAt,
    }
    const DELETED = {
      exists: true,
      settled: false,
      status: 'PAID',
      fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
      currency: 'USDT',
      creditsCompanyAccount: false,
      deletedAt: '2026-12-10T08:00:00.000Z',
    }

    it('PAYOUT found by its request', async () => {
      const h = makeHarness({ payoutRow: creditingRow })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-1')).toEqual({
        ...DELETED,
        type: 'PAYOUT',
      })
    })

    it('PAYOUT found by its own id', async () => {
      const h = makeHarness()
      h.txFindFirst.mockResolvedValueOnce(undefined).mockResolvedValueOnce(creditingRow)
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'payout-tx-1')).toEqual({
        ...DELETED,
        type: 'PAYOUT',
      })
    })

    it.each(['ADMIN_INCOME', 'COMPANY_DEPOSIT', 'SALARY'])('%s', async (type) => {
      const h = makeHarness({ txRow: { ...creditingRow, type } })
      expect(await h.priv.describeReferent(h.client, type, 'tx-1')).toEqual({ ...DELETED, type })
    })

    it('a live SALARY is settled and credits nothing', async () => {
      const h = makeHarness({
        txRow: { type: 'SALARY', status: 'PAID', currency: 'USDT', fundingSource: null },
      })
      expect(await h.priv.describeReferent(h.client, 'SALARY', 'tx-1')).toEqual({
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: null,
        currency: 'USDT',
        creditsCompanyAccount: false,
        deletedAt: null,
        type: 'SALARY',
      })
    })

    it('a payout request without a ledger row names no transaction: no type, not deleted', async () => {
      const h = makeHarness({ payoutRequestRow: { status: 'PAID', txHash: H1 } })
      expect(await h.priv.describeReferent(h.client, 'PAYOUT', 'pr-2')).toMatchObject({
        exists: true,
        settled: true,
        deletedAt: null,
        type: null,
      })
    })
  })

  describe('non-PAYOUT purposes (read the transaction by id)', () => {
    it('looks the row up by id with the narrow column set', async () => {
      const h = makeHarness({
        txRow: { type: 'ADMIN_INCOME', status: 'PENDING', currency: 'USDT', fundingSource: null },
      })
      await h.priv.describeReferent(h.client, 'ADMIN_INCOME', 'tx-1')
      expect(h.txFindFirst).toHaveBeenCalledWith({
        where: eq(transactions.id, 'tx-1'),
        columns: {
          type: true,
          status: true,
          currency: true,
          fundingSource: true,
          deletedAt: true,
        },
      })
      expect(h.payoutRequestFindFirst).not.toHaveBeenCalled()
    })

    it('row gone → missing', async () => {
      const h = makeHarness()
      expect(await h.priv.describeReferent(h.client, 'ADMIN_INCOME', 'gone')).toEqual(MISSING)
    })

    it('COMPANY_DEPOSIT PAID USDT → credits (no funding-source condition)', async () => {
      const h = makeHarness({
        txRow: { type: 'COMPANY_DEPOSIT', status: 'PAID', currency: 'USDT', fundingSource: null },
      })
      expect(await h.priv.describeReferent(h.client, 'COMPANY_DEPOSIT', 'd')).toEqual({
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: null,
        currency: 'USDT',
        creditsCompanyAccount: true,
        deletedAt: null,
        type: 'COMPANY_DEPOSIT',
      })
    })

    it('COMPANY_DEPOSIT PAID but non-USDT → settled, does NOT credit', async () => {
      const h = makeHarness({
        txRow: { type: 'COMPANY_DEPOSIT', status: 'PAID', currency: 'USD', fundingSource: null },
      })
      expect(await h.priv.describeReferent(h.client, 'COMPANY_DEPOSIT', 'd')).toMatchObject({
        settled: true,
        currency: 'USD',
        creditsCompanyAccount: false,
      })
    })

    it('COMPANY_DEPOSIT USDT but not PAID → not settled, does NOT credit', async () => {
      const h = makeHarness({
        txRow: {
          type: 'COMPANY_DEPOSIT',
          status: 'PENDING',
          currency: 'USDT',
          fundingSource: null,
        },
      })
      expect(await h.priv.describeReferent(h.client, 'COMPANY_DEPOSIT', 'd')).toMatchObject({
        settled: false,
        status: 'PENDING',
        creditsCompanyAccount: false,
      })
    })

    it('ADMIN_INCOME PAID USDT with the company marker → credits', async () => {
      const h = makeHarness({
        txRow: {
          type: 'ADMIN_INCOME',
          status: 'PAID',
          currency: 'USDT',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        },
      })
      expect(await h.priv.describeReferent(h.client, 'ADMIN_INCOME', 'i')).toEqual({
        exists: true,
        settled: true,
        status: 'PAID',
        fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        currency: 'USDT',
        creditsCompanyAccount: true,
        deletedAt: null,
        type: 'ADMIN_INCOME',
      })
    })

    it('ADMIN_INCOME PAID USDT personal (no marker) → settled, does NOT credit', async () => {
      const h = makeHarness({
        txRow: { type: 'ADMIN_INCOME', status: 'PAID', currency: 'USDT', fundingSource: null },
      })
      expect(await h.priv.describeReferent(h.client, 'ADMIN_INCOME', 'i')).toMatchObject({
        settled: true,
        creditsCompanyAccount: false,
      })
    })

    it('ADMIN_INCOME with the marker but non-USDT / not PAID → does NOT credit', async () => {
      const eur = makeHarness({
        txRow: {
          type: 'ADMIN_INCOME',
          status: 'PAID',
          currency: 'EUR',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        },
      })
      expect(await eur.priv.describeReferent(eur.client, 'ADMIN_INCOME', 'i')).toMatchObject({
        creditsCompanyAccount: false,
      })
      const pending = makeHarness({
        txRow: {
          type: 'ADMIN_INCOME',
          status: 'PENDING',
          currency: 'USDT',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        },
      })
      expect(
        await pending.priv.describeReferent(pending.client, 'ADMIN_INCOME', 'i'),
      ).toMatchObject({
        settled: false,
        creditsCompanyAccount: false,
      })
    })

    it('any other row type (e.g. a payout/salary row reached by transaction id) never credits, even PAID USDT with the marker', async () => {
      const h = makeHarness({
        txRow: {
          type: 'SALARY',
          status: 'PAID',
          currency: 'USDT',
          fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
        },
      })
      expect(await h.priv.describeReferent(h.client, 'COMPANY_DEPOSIT', 's')).toMatchObject({
        exists: true,
        settled: true,
        creditsCompanyAccount: false,
      })
    })
  })
})

describe('resolveReceiptHashTransition', () => {
  const ownRow = (over: Record<string, unknown> = {}) => ({
    id: 'tx-own',
    type: 'ADMIN_INCOME',
    fundingSource: COMPANY_ACCOUNT_FUNDING_SOURCE,
    txHash: null,
    ...over,
  })
  const NOOP = { txHashPatch: {}, claimHash: null, staleClaim: false }

  it('a row that does not consume a transfer (not ADMIN_INCOME) → no-op, no registry read', async () => {
    const h = makeHarness()
    const res = await h.priv.resolveReceiptHashTransition(
      ownRow({ type: 'PAYOUT', txHash: H2 }),
      H1_URL_UPPER,
      ADMIN,
    )
    expect(res).toEqual(NOOP)
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })

  it('a PERSONAL ADMIN_INCOME (no funding marker) claims the new transfer too (OD-HASH)', async () => {
    const h = makeHarness()
    const res = await h.priv.resolveReceiptHashTransition(
      ownRow({ fundingSource: null }),
      H1_URL_UPPER,
      ADMIN,
    )
    expect(res).toEqual({ txHashPatch: { txHash: H1 }, claimHash: H1, staleClaim: false })
    expect(h.consumedFindFirst).toHaveBeenCalledTimes(1)
  })

  it('unchanged evidence (same hash, even in another notation) → no-op', async () => {
    const h = makeHarness()
    expect(
      await h.priv.resolveReceiptHashTransition(ownRow({ txHash: H1 }), H1_URL_UPPER, ADMIN),
    ).toEqual(NOOP)
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })

  it('no hash before and none now → no-op (not a stale claim)', async () => {
    const h = makeHarness()
    expect(
      await h.priv.resolveReceiptHashTransition(
        ownRow({ txHash: null }),
        'https://example.com/x',
        ADMIN,
      ),
    ).toEqual(NOOP)
    expect(
      await h.priv.resolveReceiptHashTransition(ownRow({ txHash: null }), null, ADMIN),
    ).toEqual(NOOP)
  })

  it('a row that records no hash drops its link → staleClaim only for a transfer it holds', async () => {
    const linked = ownRow({ txHash: null, receiptExternalUrl: H1_URL_UPPER })
    for (const [owner, staleClaim] of [
      ['tx-own', true],
      ['tx-other', false],
      [null, false],
    ] as const) {
      const h = makeHarness()
      h.consumedFindFirst.mockResolvedValue(
        owner ? { purpose: 'SALARY', referenceId: owner } : undefined,
      )
      for (const next of ['https://example.com/receipt.pdf', null]) {
        expect(await h.priv.resolveReceiptHashTransition(linked, next, ADMIN)).toEqual({
          ...NOOP,
          staleClaim,
        })
      }
    }
  })

  it('new evidence drops the hash while a claim stands → staleClaim, recorded hash and claim both kept', async () => {
    const h = makeHarness()
    // The old link names the hash in another notation: the comparison is by value.
    const linked = ownRow({ txHash: H1, receiptExternalUrl: H1_URL_UPPER })
    const res = await h.priv.resolveReceiptHashTransition(
      linked,
      'https://example.com/receipt.pdf',
      ADMIN,
    )
    expect(res).toEqual({ txHashPatch: {}, claimHash: null, staleClaim: true })
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
    const resNull = await h.priv.resolveReceiptHashTransition(linked, null, ADMIN)
    expect(resNull).toEqual({ txHashPatch: {}, claimHash: null, staleClaim: true })
  })

  it.each([
    ['a file (no link)', null],
    ['a link without a hash', 'https://example.com/old.pdf'],
    ['a link to another transfer', `https://etherscan.io/tx/${H2}`],
  ])(
    'the hash was typed separately and the old receipt was %s → a new file drops nothing',
    async (_label, receiptExternalUrl) => {
      const h = makeHarness()
      const row = ownRow({ txHash: H1, receiptExternalUrl })
      expect(await h.priv.resolveReceiptHashTransition(row, null, ADMIN)).toEqual(NOOP)
      expect(
        await h.priv.resolveReceiptHashTransition(row, 'https://example.com/new.pdf', ADMIN),
      ).toEqual(NOOP)
    },
  )

  it('first hash on the row, not yet consumed → patch the column and claim it', async () => {
    const h = makeHarness({ consumedFindFirst: undefined })
    const res = await h.priv.resolveReceiptHashTransition(
      ownRow({ txHash: null }),
      H1_URL_UPPER,
      ADMIN,
    )
    expect(res).toEqual({ txHashPatch: { txHash: H1 }, claimHash: H1, staleClaim: false })
    expect(h.consumedFindFirst).toHaveBeenCalledWith({
      where: and(eq(consumedTxHashes.txHash, H1), isNull(consumedTxHashes.releasedAt)),
      columns: { purpose: true, referenceId: true },
    })
  })

  it('hash swapped to a different, unconsumed one → patch to the new hash and claim it', async () => {
    const h = makeHarness()
    const res = await h.priv.resolveReceiptHashTransition(ownRow({ txHash: H2 }), H1, ADMIN)
    expect(res).toEqual({ txHashPatch: { txHash: H1 }, claimHash: H1, staleClaim: false })
  })

  it.each([
    ['recorded on the row', { txHash: H2 }],
    ['recorded, with an old receipt that never named it', { txHash: H2, receiptExternalUrl: null }],
    ['named only by the old link', { receiptExternalUrl: `https://etherscan.io/tx/${H2}` }],
  ])(
    'a link to another transfer, the old one %s → staleClaim if the row holds it',
    async (_, row) => {
      for (const [owner, staleClaim] of [
        ['tx-own', true],
        ['tx-other', false],
        [null, false],
      ] as const) {
        const h = makeHarness()
        h.consumedFindFirst.mockResolvedValueOnce(undefined)
        h.consumedFindFirst.mockResolvedValueOnce(
          owner ? { purpose: 'SALARY', referenceId: owner } : undefined,
        )
        expect(await h.priv.resolveReceiptHashTransition(ownRow(row), H1_URL_UPPER, ADMIN)).toEqual(
          {
            txHashPatch: { txHash: H1 },
            claimHash: H1,
            staleClaim,
          },
        )
        expect(h.consumedFindFirst).toHaveBeenLastCalledWith(
          expect.objectContaining({
            where: and(eq(consumedTxHashes.txHash, H2), isNull(consumedTxHashes.releasedAt)),
          }),
        )
      }
    },
  )

  it('the same transfer in another notation of the link is not a dropped one', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'SALARY', referenceId: 'tx-own' } })
    expect(
      await h.priv.resolveReceiptHashTransition(
        ownRow({ receiptExternalUrl: `https://etherscan.io/tx/${H1}` }),
        H1_URL_UPPER,
        ADMIN,
      ),
    ).toEqual({ txHashPatch: { txHash: H1 }, claimHash: null, staleClaim: false })
  })

  it('new hash already owned by THIS row → patch the column, claim nothing again', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'ADMIN_INCOME', referenceId: 'tx-own' } })
    const res = await h.priv.resolveReceiptHashTransition(ownRow({ txHash: null }), H1, ADMIN)
    expect(res).toEqual({ txHashPatch: { txHash: H1 }, claimHash: null, staleClaim: false })
  })

  it('an income may move to a transfer another income holds: the claim is left to consumeTxHash', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'ADMIN_INCOME', referenceId: 'inc-2' } })
    const res = await h.priv.resolveReceiptHashTransition(ownRow({ txHash: null }), H1, ADMIN)
    expect(res).toEqual({ txHashPatch: { txHash: H1 }, claimHash: H1, staleClaim: false })
  })

  it('a salary never moves to a transfer an income holds', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'ADMIN_INCOME', referenceId: 'inc-2' } })
    await expect(
      h.priv.resolveReceiptHashTransition(
        ownRow({ type: 'SALARY', status: 'PAID', txHash: null }),
        H1,
        ADMIN,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } })
  })

  it('new hash owned by ANOTHER row → 400 FINANCE_TX_HASH_ALREADY_CONSUMED', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'PAYOUT', referenceId: 'someone-else' } })
    await expect(
      h.priv.resolveReceiptHashTransition(ownRow({ txHash: null }), H1, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED', statusCode: 400 },
      status: 400,
    })
  })

  it('new hash held by a DELETED record → an ADMIN is told so, a MANAGER is not (#1697)', async () => {
    const d = {
      consumedFindFirst: { purpose: 'SALARY', referenceId: 'gone' },
      txRow: { type: 'SALARY', status: 'PAID', currency: 'USDT', deletedAt: new Date() },
    }
    await expect(
      makeHarness(d).priv.resolveReceiptHashTransition(ownRow({ txHash: null }), H1, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_HELD_BY_DELETED' } })
    await expect(
      makeHarness(d).priv.resolveReceiptHashTransition(ownRow({ txHash: null }), H1, {
        ...ADMIN,
        role: 'MANAGER',
      }),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } })
  })

  it('new hash owned by a claim with no referenceId → also a different owner → 400', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'PAYOUT', referenceId: null } })
    await expect(
      h.priv.resolveReceiptHashTransition(ownRow({ txHash: null }), H1, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } })
  })
})

describe('resolveReceiptHashTransition — malformed hash', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'tx-own',
    type: 'ADMIN_INCOME',
    txHash: null,
    receiptExternalUrl: null,
    ...over,
  })
  const MALFORMED = `https://etherscan.io/tx/0x${'a'.repeat(63)}`
  const NOOP = { txHashPatch: {}, claimHash: null, staleClaim: false }

  it('a new link with a malformed hash → 400 FINANCE_TX_HASH_INVALID, no registry read', async () => {
    for (const txHash of [null, H1]) {
      const h = makeHarness()
      await expect(
        h.priv.resolveReceiptHashTransition(row({ txHash }), MALFORMED, ADMIN),
      ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } })
      expect(h.consumedFindFirst).not.toHaveBeenCalled()
    }
  })

  it('the malformed link the row already stores is no new evidence → no-op', async () => {
    const h = makeHarness()
    expect(
      await h.priv.resolveReceiptHashTransition(
        row({ receiptExternalUrl: MALFORMED }),
        MALFORMED,
        ADMIN,
      ),
    ).toEqual(NOOP)
  })

  it('a PAID salary follows the same transition as an income (#1697)', async () => {
    const paid = (over = {}) => row({ type: 'SALARY', status: 'PAID', ...over })
    expect(
      await makeHarness().priv.resolveReceiptHashTransition(paid({ txHash: H2 }), H1, ADMIN),
    ).toEqual({ txHashPatch: { txHash: H1 }, claimHash: H1, staleClaim: false })
    expect(
      await makeHarness().priv.resolveReceiptHashTransition(
        paid({ txHash: H2, receiptExternalUrl: `https://etherscan.io/tx/${H2}` }),
        null,
        ADMIN,
      ),
    ).toEqual({ txHashPatch: {}, claimHash: null, staleClaim: true })
    await expect(
      makeHarness().priv.resolveReceiptHashTransition(paid(), MALFORMED, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_INVALID' } })
    const held = makeHarness({ consumedFindFirst: { purpose: 'PAYOUT', referenceId: 'other' } })
    await expect(held.priv.resolveReceiptHashTransition(paid(), H1, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
    })
  })

  it('a PENDING salary claims nothing yet (its pay does), but refuses a malformed new link', async () => {
    const pending = row({ type: 'SALARY', status: 'PENDING' })
    const h = makeHarness()
    expect(await h.priv.resolveReceiptHashTransition(pending, H1, ADMIN)).toEqual(NOOP)
    await expect(
      h.priv.resolveReceiptHashTransition(pending, MALFORMED, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_INVALID' } })
    expect(
      await h.priv.resolveReceiptHashTransition(
        { ...pending, receiptExternalUrl: MALFORMED },
        MALFORMED,
        ADMIN,
      ),
    ).toEqual(NOOP)
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })

  it('a row that consumes no transfer claims nothing, but refuses a malformed new link', async () => {
    const h = makeHarness()
    const expense = row({ type: 'EXPENSE' })
    expect(await h.priv.resolveReceiptHashTransition(expense, H1, ADMIN)).toEqual(NOOP)
    await expect(
      h.priv.resolveReceiptHashTransition(expense, MALFORMED, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_HASH_INVALID' } })
    expect(
      await h.priv.resolveReceiptHashTransition(
        { ...expense, receiptExternalUrl: MALFORMED },
        MALFORMED,
        ADMIN,
      ),
    ).toEqual(NOOP)
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })
})

describe('assertIncomeLinkFree — a SENIOR or DROP income link (#1721)', () => {
  const MALFORMED = `https://etherscan.io/tx/0x${'a'.repeat(63)}`
  const PLAIN = 'https://drive.google.com/file/d/1abc/view'
  const INVALID = { status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } }
  const CONSUMED = { status: 400, response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } }
  const stored = (receiptExternalUrl: string | null, payoutRequestId: string | null = null) => ({
    receiptExternalUrl,
    payoutRequestId,
  })

  it('a malformed new link is refused without a registry read, on creation and on an edit', async () => {
    const h = makeHarness()
    await expect(h.svcClaim.assertIncomeLinkFree(MALFORMED, SENIOR)).rejects.toMatchObject(INVALID)
    await expect(
      h.svcClaim.assertIncomeLinkFree(MALFORMED, DROP, stored(PLAIN)),
    ).rejects.toMatchObject(INVALID)
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })

  it.each([undefined, null, PLAIN])('%s names no transfer: nothing is read', async (link) => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'SALARY', referenceId: 'sal-1' } })
    await expect(h.svcClaim.assertIncomeLinkFree(link, SENIOR)).resolves.toBeUndefined()
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })

  it('a free transfer passes; the lookup is by the normalised hash of an active claim', async () => {
    const h = makeHarness()
    await expect(h.svcClaim.assertIncomeLinkFree(H1_URL_UPPER, SENIOR)).resolves.toBeUndefined()
    expect(h.consumedFindFirst).toHaveBeenCalledExactlyOnceWith({
      where: and(eq(consumedTxHashes.txHash, H1), isNull(consumedTxHashes.releasedAt)),
      columns: { purpose: true, referenceId: true },
    })
  })

  it.each([
    ['on creation', undefined, 'sal-1'],
    ['on an edit of an income without a payout', stored(PLAIN), 'sal-1'],
    ['by a claim that names no record', stored(PLAIN), null],
    ['by another payout', stored(PLAIN, 'req-own'), 'req-other'],
  ])('a transfer held %s is refused', async (_case, row, referenceId) => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'SALARY', referenceId } })
    await expect(h.svcClaim.assertIncomeLinkFree(H1, SENIOR, row)).rejects.toMatchObject(CONSUMED)
  })

  it('a transfer another income holds is accepted (owner decision 2026-12-27)', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'ADMIN_INCOME', referenceId: 'inc-2' } })
    await expect(h.svcClaim.assertIncomeLinkFree(H1, SENIOR)).resolves.toBeUndefined()
  })

  it('the transfer that paid the payout of this income is accepted', async () => {
    const h = makeHarness({ consumedFindFirst: { purpose: 'PAYOUT', referenceId: 'req-own' } })
    await expect(
      h.svcClaim.assertIncomeLinkFree(H1, SENIOR, stored(null, 'req-own')),
    ).resolves.toBeUndefined()
  })

  it.each([MALFORMED, H1])(
    'the stored link %s is no new evidence: nothing is read',
    async (link) => {
      const h = makeHarness({ consumedFindFirst: { purpose: 'SALARY', referenceId: 'sal-1' } })
      await expect(
        h.svcClaim.assertIncomeLinkFree(link, SENIOR, stored(link)),
      ).resolves.toBeUndefined()
      expect(h.consumedFindFirst).not.toHaveBeenCalled()
    },
  )

  it.each(['SENIOR_INCOME', 'DROP_INCOME'])(
    'attach-receipt and the ADMIN edit apply it to a %s, which still claims nothing',
    async (type) => {
      const row = { id: 'inc-1', type, status: 'PENDING', txHash: null, ...stored(null) }
      const free = makeHarness()
      expect(await free.priv.resolveReceiptHashTransition(row, H1, ADMIN)).toEqual({
        txHashPatch: {},
        claimHash: null,
        staleClaim: false,
      })
      const held = makeHarness({ consumedFindFirst: { purpose: 'SALARY', referenceId: 'sal-1' } })
      await expect(held.priv.resolveReceiptHashTransition(row, H1, ADMIN)).rejects.toMatchObject(
        CONSUMED,
      )
      await expect(
        free.priv.resolveReceiptHashTransition(row, MALFORMED, ADMIN),
      ).rejects.toMatchObject(INVALID)
    },
  )
})

describe('consumedRefusal — who learns that the holder is deleted (#1697, criterion 7)', () => {
  it('reads on the connection it is given', async () => {
    const h = makeHarness()
    const conn = makeHarness(holder())
    const err = await h.svcClaim.consumedRefusal(H1, ADMIN, conn.client as never)
    expect(err.getResponse()).toMatchObject({ code: 'FINANCE_TX_HASH_HELD_BY_DELETED' })
    expect(h.consumedFindFirst).not.toHaveBeenCalled()
  })

  const DELETED_AT = new Date('2026-12-18T09:30:00.000Z')
  const holder = (over: Record<string, unknown> = {}) => ({
    consumedFindFirst: { purpose: 'SALARY', referenceId: 'tx-1' },
    txRow: {
      type: 'SALARY',
      status: 'PAID',
      currency: 'USDT',
      fundingSource: 'ADMIN_PERSONAL',
      deletedAt: DELETED_AT,
      ...over,
    },
  })
  const bodyOf = async (h: ReturnType<typeof makeHarness>, hash: string | null, u: SessionUser) => {
    const err = await h.svcClaim.consumedRefusal(hash, u)
    expect(err.getStatus()).toBe(400)
    return err.getResponse() as { code: string }
  }

  it('an ADMIN is told that a deleted record holds the hash', async () => {
    const h = makeHarness(holder())
    expect((await bodyOf(h, H1, ADMIN)).code).toBe('FINANCE_TX_HASH_HELD_BY_DELETED')
    expect(h.txFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: eq(transactions.id, 'tx-1') }),
    )
  })

  it('an ADMIN gets the generic code for a live holder, a free hash and no hash', async () => {
    expect((await bodyOf(makeHarness(holder({ deletedAt: null })), H1, ADMIN)).code).toBe(
      'FINANCE_TX_HASH_ALREADY_CONSUMED',
    )
    const free = makeHarness({ ...holder(), consumedFindFirst: undefined })
    expect((await bodyOf(free, H1, ADMIN)).code).toBe('FINANCE_TX_HASH_ALREADY_CONSUMED')
    expect(free.txFindFirst).not.toHaveBeenCalled()
    const none = makeHarness(holder())
    expect((await bodyOf(none, null, ADMIN)).code).toBe('FINANCE_TX_HASH_ALREADY_CONSUMED')
    expect(none.consumedFindFirst).not.toHaveBeenCalled()
  })

  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT', 'DROP'] as const)(
    'a %s gets the generic body, the same for a deleted and a live holder, and nothing is read',
    async (role) => {
      const user = { ...ADMIN, role } as SessionUser
      const deleted = makeHarness(holder())
      const body = await bodyOf(deleted, H1, user)
      expect(body.code).toBe('FINANCE_TX_HASH_ALREADY_CONSUMED')
      expect(body).toEqual(await bodyOf(makeHarness(holder({ deletedAt: null })), H1, user))
      expect(deleted.consumedFindFirst).not.toHaveBeenCalled()
      expect(deleted.txFindFirst).not.toHaveBeenCalled()
    },
  )
})

describe('audit record helpers', () => {
  it('recordReclaimAfterRelease: journals the normalized hash, returns the record, logs nothing yet', async () => {
    const h = makeHarness()
    const record = {
      path: 'createAdminIncome',
      txHash: H1_URL_UPPER,
      referenceId: 'tx-7',
      actorId: 'actor-1',
    }
    expect(await h.priv.recordReclaimAfterRelease(h.client, record)).toEqual(record)
    expect(h.inserts).toHaveLength(1)
    expect(h.inserts[0]!.table).toBe(transactionAuditLog)
    expect(h.inserts[0]!.values).toEqual({
      actorId: 'actor-1',
      targetId: 'tx-7',
      action: 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE',
      metadata: { path: 'createAdminIncome', txHash: H1, referenceId: 'tx-7' },
    })
    // #1697: the transaction may still roll back or be retried, so the WARN waits for the commit.
    expect(h.events).toEqual(['insert'])
  })

  it('recordReclaimAfterRelease: no referenceId → target is the actor', async () => {
    const h = makeHarness()
    await h.priv.recordReclaimAfterRelease(h.client, {
      path: 'p',
      txHash: H2,
      referenceId: null,
      actorId: 'actor-2',
    })
    expect(h.inserts[0]!.values).toEqual({
      actorId: 'actor-2',
      targetId: 'actor-2',
      action: 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE',
      metadata: { path: 'p', txHash: H2, referenceId: null },
    })
  })

  it('logReclaimAfterRelease: warns once per record, nothing for a claim that follows no release', () => {
    const h = makeHarness()
    const record = { path: 'p', txHash: H2, referenceId: 'tx-7', actorId: 'actor-2' }
    h.svcClaim.logReclaimAfterRelease(null)
    expect(h.events).toEqual([])
    h.svcClaim.logReclaimAfterRelease(record)
    h.svcClaim.logReclaimAfterRelease({ ...record, referenceId: null })
    expect(h.events).toEqual([
      'warn:[onchain-registry] previously RELEASED hash consumed again — ' +
        'path=p referenceId=tx-7 actorId=actor-2.',
      'warn:[onchain-registry] previously RELEASED hash consumed again — ' +
        'path=p referenceId=none actorId=actor-2.',
    ])
  })

  it('recordReceiptClaimDivergence: journals against the transaction and warns', async () => {
    const h = makeHarness()
    await h.priv.recordReceiptClaimDivergence(h.client, {
      path: 'attachOrReplaceReceipt',
      transactionId: 'tx-9',
      actorId: 'actor-3',
    })
    expect(h.inserts).toHaveLength(1)
    expect(h.inserts[0]!.table).toBe(transactionAuditLog)
    expect(h.inserts[0]!.values).toEqual({
      actorId: 'actor-3',
      targetId: 'tx-9',
      action: 'RECEIPT_DROPPED_ONCHAIN_HASH',
      metadata: {
        path: 'attachOrReplaceReceipt',
        reason: 'new-receipt-does-not-name-the-held-transfer-claim-kept',
      },
    })
    expect(h.events).toEqual([
      'insert',
      'warn:[onchain-registry] receipt of a crediting row no longer names a transfer the row holds — ' +
        'path=attachOrReplaceReceipt transactionId=tx-9 actorId=actor-3. ' +
        'The previous claim is kept; use releaseOnChainHash if it was wrong.',
    ])
  })
})

describe('facade wiring — adminUpdateTransaction forwards the new receipt link to the collaborator', () => {
  const row = {
    id: 'tx-wire-1',
    type: 'ADMIN_INCOME',
    status: 'PAID',
    fundingSource: null,
    amount: '100.000000',
    currency: 'USD',
    payoutRequestId: null,
    receiverId: 'recv-1',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: null,
    notes: null,
    sender: null,
    receiver: null,
    project: null,
    payoutRequest: null,
  }

  it('passes the patched receiptExternalUrl (not null) to resolveReceiptHashTransition', async () => {
    const updateWhere = vi
      .fn()
      .mockReturnValue({ returning: () => Promise.resolve([{ id: row.id }]) })
    const dbStub = {
      db: {
        query: { transactions: { findFirst: () => Promise.resolve(row) } },
        update: () => ({ set: () => ({ where: updateWhere }) }),
        transaction: (cb: (dbtx: unknown) => Promise<unknown>) =>
          cb({
            update: () => ({ set: () => ({ where: updateWhere }) }),
            insert: () => ({ values: () => Promise.resolve() }),
          }),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(svc as unknown as { findOne: unknown }).findOne = vi.fn().mockResolvedValue({ id: row.id })
    const collaborator = (
      svc as unknown as {
        onChainClaim: { resolveReceiptHashTransition: (...a: unknown[]) => unknown }
      }
    ).onChainClaim
    const resolve = vi
      .spyOn(collaborator, 'resolveReceiptHashTransition')
      .mockResolvedValue({ txHashPatch: {}, claimHash: null, staleClaim: false } as never)

    await svc.adminUpdateTransaction(row.id, { receiptExternalUrl: H1_URL_UPPER }, ADMIN)

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve).toHaveBeenCalledWith(row, H1_URL_UPPER, ADMIN)
  })
})
