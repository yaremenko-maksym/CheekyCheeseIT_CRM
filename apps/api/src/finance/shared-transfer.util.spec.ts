import { and, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { transactions } from '../database/schema'
import { areSharesOfOneProject, sharedTransferIncomeIds } from './shared-transfer.util'

const H1 = `0x${'a'.repeat(64)}`
const H2 = `0x${'b'.repeat(64)}`
const LINK = `https://etherscan.io/tx/0x${'A'.repeat(64)}`

const income = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  type: 'ADMIN_INCOME' as const,
  projectId: 'p-1',
  receiverId: 'admin-1',
  managerId: null as string | null,
  txHash: H1 as string | null,
  receiptExternalUrl: null as string | null,
  receiver: { role: 'ADMIN' },
  ...over,
})
const managerShare = (id: string, over: Record<string, unknown> = {}) =>
  income(id, { receiverId: 'man-1', managerId: 'man-1', receiver: { role: 'MANAGER' }, ...over })

/** `ids(rows, live)`: the rows a page shows, and the live incomes the database holds. */
async function ids(rows: unknown[], live: unknown[] = rows) {
  const findMany = vi.fn(async (_args: unknown) => live)
  const shared = await sharedTransferIncomeIds(
    { query: { transactions: { findMany } } } as never,
    rows as never,
  )
  return { shared: [...shared].sort(), findMany }
}

describe('areSharesOfOneProject', () => {
  it("is the admin's and the manager's share of one project, in either order", () => {
    expect(areSharesOfOneProject(income('a'), managerShare('m'))).toBe(true)
    expect(areSharesOfOneProject(managerShare('m'), income('a'))).toBe(true)
  })

  it.each([
    ['two admin shares', income('a'), income('b')],
    ['two manager shares', managerShare('a'), managerShare('b')],
    ['two projects', income('a'), managerShare('b', { projectId: 'p-2' })],
    ['no project', income('a', { projectId: null }), managerShare('b', { projectId: null })],
    ['a senior income first', income('a', { type: 'SENIOR_INCOME' }), managerShare('b')],
    ['a senior income second', managerShare('a'), income('b', { type: 'SENIOR_INCOME' })],
  ])('is not %s', (_case, a, b) => {
    expect(areSharesOfOneProject(a, b)).toBe(false)
  })

  it('a row with the receiver as its manager is the manager share, whatever the role is now', () => {
    expect(
      areSharesOfOneProject(income('a'), managerShare('b', { receiver: { role: 'SENIOR' } })),
    ).toBe(true)
  })

  it('a row older than the snapshot is told by the role of its receiver', () => {
    expect(areSharesOfOneProject(income('a'), managerShare('b', { managerId: null }))).toBe(true)
  })

  it('no receiver and no manager is not a manager share', () => {
    const nobody = income('a', { receiverId: null, receiver: null })
    expect(areSharesOfOneProject(nobody, income('b'))).toBe(false)
    expect(areSharesOfOneProject(nobody, managerShare('b'))).toBe(true)
  })
})

describe('sharedTransferIncomeIds', () => {
  it('names both incomes of one transfer, the recorded hash and the link being one hash', async () => {
    const { shared } = await ids([
      income('a'),
      income('b', { txHash: null, receiptExternalUrl: LINK }),
    ])
    expect(shared).toEqual(['a', 'b'])
  })

  it('the normal pair of shares is not named, a third income on the same transfer names all', async () => {
    const pair = [income('a'), managerShare('m')]
    expect((await ids(pair)).shared).toEqual([])
    const third = income('s', {
      type: 'SENIOR_INCOME',
      receiverId: 'sen-1',
      receiver: { role: 'SENIOR' },
    })
    expect((await ids([...pair, third])).shared).toEqual(['a', 'm', 's'])
  })

  it('finds the other income when the page shows only one of them', async () => {
    const { shared, findMany } = await ids([income('a')], [income('a'), income('b')])
    expect(shared).toContain('a')
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: and(
        inArray(transactions.type, ['ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME']),
        isNull(transactions.deletedAt),
        ne(transactions.status, 'REJECTED'),
        or(isNotNull(transactions.txHash), isNotNull(transactions.receiptExternalUrl)),
      ),
      columns: {
        id: true,
        type: true,
        projectId: true,
        receiverId: true,
        managerId: true,
        txHash: true,
        receiptExternalUrl: true,
      },
      with: { receiver: { columns: { role: true } } },
    })
  })

  it('one income, two transfers, or a pair nobody asked about: nothing is named', async () => {
    expect((await ids([income('a')])).shared).toEqual([])
    expect((await ids([income('a'), income('b', { txHash: H2 })])).shared).toEqual([])
    const other = [income('x', { txHash: H2 }), income('y', { txHash: H2 })]
    expect((await ids([income('a')], [income('a'), ...other])).shared).toEqual([])
  })

  it('reads nothing when no row is an income that names a transfer', async () => {
    const { shared, findMany } = await ids([
      income('a', { txHash: null }),
      income('b', { type: 'SALARY' }),
    ])
    expect(shared).toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })
})
