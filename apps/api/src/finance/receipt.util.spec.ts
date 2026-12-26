import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { lockStoredReceipt, replacedReceipt } from './receipt.util'

const receipt = (receiptDocumentId: string | null, receiptExternalUrl: string | null) => ({
  receiptDocumentId,
  receiptExternalUrl,
})
const NONE = { oldDocId: null, oldExtUrl: null }

describe('replacedReceipt', () => {
  it.each([
    ['a file by a link', receipt('d0', null), receipt(null, 'u1'), { ...NONE, oldDocId: 'd0' }],
    ['a link by a file', receipt(null, 'u0'), receipt('d1', null), { ...NONE, oldExtUrl: 'u0' }],
    ['both', receipt('d0', 'u0'), receipt('d1', 'u1'), { oldDocId: 'd0', oldExtUrl: 'u0' }],
    ['only the link', receipt('d0', 'u0'), receipt('d0', 'u1'), { ...NONE, oldExtUrl: 'u0' }],
    ['the same receipt', receipt('d0', 'u0'), receipt('d0', 'u0'), NONE],
    ['none on the row', receipt(null, null), receipt('d1', 'u1'), NONE],
    ['no row', undefined, receipt('d1', 'u1'), NONE],
    ['a pay that kept the receipt', receipt('d0', 'u0'), null, NONE],
  ])('%s', (_name, stored, written, expected) => {
    expect(replacedReceipt(stored, written)).toStrictEqual(expected)
  })
})

describe('lockStoredReceipt', () => {
  it('reads the receipt of that row under the lock its write takes', async () => {
    const lock = vi.fn(async (_strength: string) => [receipt('d0', null)])
    const where = vi.fn((_where: unknown) => ({ for: lock }))
    const select = vi.fn((_columns: Record<string, unknown>) => ({ from: () => ({ where }) }))

    await expect(lockStoredReceipt({ select } as never, 'tx-1')).resolves.toEqual(
      receipt('d0', null),
    )

    expect(Object.keys(select.mock.calls[0]![0])).toEqual([
      'receiptDocumentId',
      'receiptExternalUrl',
    ])
    expect(new PgDialect().sqlToQuery(where.mock.calls[0]![0] as never)).toMatchObject({
      sql: '"transactions"."id" = $1',
      params: ['tx-1'],
    })
    expect(lock).toHaveBeenCalledWith('no key update')
  })
})
