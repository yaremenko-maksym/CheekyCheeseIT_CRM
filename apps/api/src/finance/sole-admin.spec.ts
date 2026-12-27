import { HttpException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { lockActiveAdminPayer, resolveSoleAdmin } from './sole-admin'

const dialect = new PgDialect()

type Row = { id: string; walletUsdtErc20: string | null }

/** A stubbed tx recording every step of the select chain. */
function stubTx(rows: Row[]) {
  const calls: { where?: SQL; orderBy?: unknown; limit?: number; lock?: string } = {}
  const chain = {
    from: vi.fn(() => chain),
    where: vi.fn((c: SQL) => ((calls.where = c), chain)),
    orderBy: vi.fn((c: unknown) => ((calls.orderBy = c), chain)),
    limit: vi.fn((n: number) => ((calls.limit = n), chain)),
    for: vi.fn((mode: string) => ((calls.lock = mode), Promise.resolve(rows))),
  }
  const select = vi.fn(() => chain)
  return { tx: { select } as unknown as DrizzleTx, select, chain, calls }
}

async function rejectionOf(p: Promise<unknown>): Promise<HttpException> {
  const err = await p.then(
    () => {
      throw new Error('expected a rejection')
    },
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(HttpException)
  return err as HttpException
}

const A: Row = { id: 'a0000000-0000-4000-8000-000000000001', walletUsdtErc20: '0xabc' }
const B: Row = { id: 'b0000000-0000-4000-8000-000000000002', walletUsdtErc20: null }

describe('lockActiveAdminPayer', () => {
  const lock = (payer: { role: string; archivedAt: Date | null } | undefined) => {
    const h = stubTx(payer ? [payer as never] : [])
    return { h, done: lockActiveAdminPayer(h.tx, A.id) }
  }

  it('locks the payer FOR SHARE and lets an active ADMIN pay', async () => {
    const { h, done } = lock({ role: 'ADMIN', archivedAt: null })
    await expect(done).resolves.toBeUndefined()
    expect(h.calls.lock).toBe('share')
    expect(dialect.sqlToQuery(h.calls.where!).params).toEqual([A.id])
  })

  it.each([
    ['is gone', undefined, 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN'],
    [
      'is not an ADMIN any more',
      { role: 'SENIOR', archivedAt: null },
      'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN',
    ],
    ['is archived', { role: 'ADMIN', archivedAt: new Date(0) }, 'FINANCE_PAYER_ADMIN_ARCHIVED'],
  ])('refuses with 400 a payer who %s', async (_what, payer, code) => {
    const err = await rejectionOf(lock(payer).done)
    expect(err.getStatus()).toBe(400)
    expect(err.getResponse()).toMatchObject({ code })
  })
})

describe('resolveSoleAdmin', () => {
  it('reads id + USDT wallet of active ADMINs ordered by id, at most 2 rows, FOR SHARE', async () => {
    const { tx, select, chain, calls } = stubTx([A])
    await resolveSoleAdmin(tx)

    expect(select).toHaveBeenCalledWith({ id: users.id, walletUsdtErc20: users.walletUsdtErc20 })
    expect(chain.from).toHaveBeenCalledWith(users)
    const q = dialect.sqlToQuery(calls.where!)
    expect(q.sql).toBe('("users"."role" = $1 and "users"."archived_at" is null)')
    expect(q.params).toEqual(['ADMIN'])
    expect(calls.orderBy).toBe(users.id)
    expect(calls.limit).toBe(2)
    expect(calls.lock).toBe('share')
  })

  it('exactly one active ADMIN: returns its id and wallet', async () => {
    expect(await resolveSoleAdmin(stubTx([A]).tx)).toEqual(A)
    expect(await resolveSoleAdmin(stubTx([B]).tx)).toEqual(B)
  })

  it.each([
    ['no active ADMIN', []],
    ['two active ADMINs', [A, B]],
  ])('%s: 409 FINANCE_SOLE_ADMIN_REQUIRED', async (_label, rows: Row[]) => {
    const err = await rejectionOf(resolveSoleAdmin(stubTx(rows).tx))
    expect(err.getStatus()).toBe(409)
    expect(err.getResponse()).toMatchObject({
      statusCode: 409,
      code: 'FINANCE_SOLE_ADMIN_REQUIRED',
      message: 'Exactly one active admin is required for this operation',
    })
  })
})
