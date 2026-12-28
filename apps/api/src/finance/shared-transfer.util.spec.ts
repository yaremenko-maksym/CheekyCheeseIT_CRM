import { and, inArray, isNull, ne } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { transactions } from '../database/schema'
import { namesTransferIn } from './onchain-tx'
import { areSharesOfOneProject, sharedTransferIds } from './shared-transfer.util'

const H1 = `0x${'a'.repeat(64)}`
const H2 = `0x${'b'.repeat(64)}`
const LINK = `https://etherscan.io/tx/0x${'A'.repeat(64)}`

const income = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  type: 'ADMIN_INCOME' as const,
  fundingSource: null as string | null,
  projectId: 'p-1',
  receiverId: 'admin-1',
  managerId: null as string | null,
  payoutRequestId: null as string | null,
  txHash: H1 as string | null,
  receiptExternalUrl: null as string | null,
  receiver: { role: 'ADMIN' },
  ...over,
})
const managerShare = (id: string, over: Record<string, unknown> = {}) =>
  income(id, { receiverId: 'man-1', managerId: 'man-1', receiver: { role: 'MANAGER' }, ...over })

/** `ids(rows, live)`: the rows a page shows, and the live records the database holds. */
async function ids(rows: unknown[], live: unknown[] = rows) {
  const findMany = vi.fn(async (_args: unknown) => live)
  const shared = await sharedTransferIds(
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

describe('sharedTransferIds', () => {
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

  it.each([
    ['two admin shares and a manager share', [income('a'), income('b'), managerShare('m')]],
    ['an admin share and two manager shares', [income('a'), managerShare('b'), managerShare('m')]],
  ])(
    '%s of one project are more than the normal pair: all three are named',
    async (_case, rows) => {
      expect((await ids(rows)).shared).toEqual(['a', 'b', 'm'])
    },
  )

  it.each([
    'PAYOUT',
    'PAYOUT_DROP',
    'SALARY',
    'COMPANY_DEPOSIT',
    'EXPENSE',
    'ADMIN_TRANSFER',
    'MANAGER_PAYOUT',
  ])('a %s on the transfer of a senior income names both', async (type) => {
    const rows = [income('s', { type: 'SENIOR_INCOME' }), income('x', { type })]
    expect((await ids(rows)).shared).toEqual(['s', 'x'])
  })

  it('the payout of the income itself is not named, a payout of another income is', async () => {
    const senior = income('s', { type: 'SENIOR_INCOME', payoutRequestId: 'req-1' })
    const payout = (id: string, payoutRequestId: string | null) =>
      income(id, { type: 'PAYOUT', payoutRequestId })
    expect((await ids([senior, payout('own', 'req-1')])).shared).toEqual([])
    expect((await ids([senior, payout('x', 'req-2')])).shared).toEqual(['s', 'x'])
    const withThird = await ids([senior, payout('own', 'req-1'), payout('x', null)])
    expect(withThird.shared).toEqual(['own', 's', 'x'])
  })

  it.each([
    ['ADMIN_INCOME', []],
    ['SENIOR_INCOME', []],
    ['DROP_INCOME', []],
    // Only an income has its own payout.
    ['SALARY', ['a', 'b']],
    ['PAYOUT', ['a', 'b']],
  ])('a %s and the payout of the same request, in either order', async (type, expected) => {
    const row = income('a', { type, payoutRequestId: 'req-1' })
    const payout = income('b', { type: 'PAYOUT', payoutRequestId: 'req-1' })
    expect((await ids([row, payout])).shared).toEqual(expected)
    expect((await ids([payout, row])).shared).toEqual(expected)
  })

  it('a funding source alone does not make a record a paid share', async () => {
    const salary = (id: string) => income(id, { type: 'SALARY', fundingSource: 'ADMIN_PERSONAL' })
    expect((await ids([salary('a'), salary('b')])).shared).toEqual(['a', 'b'])
  })

  it('a share booked from the payout of the income is not its payout', async () => {
    const senior = income('s', { type: 'SENIOR_INCOME', payoutRequestId: 'req-1' })
    const share = income('x', { type: 'DROP_PENDING_PAYOUT', payoutRequestId: 'req-1' })
    expect((await ids([senior, share])).shared).toEqual(['s', 'x'])
    expect((await ids([share, senior])).shared).toEqual(['s', 'x'])
  })

  it('two incomes of one payout request are still two incomes', async () => {
    const senior = (id: string) => income(id, { type: 'SENIOR_INCOME', payoutRequestId: 'req-1' })
    expect((await ids([senior('a'), senior('b')])).shared).toEqual(['a', 'b'])
  })

  it.each([
    ['EXPENSE', 'PAYOUT'],
    ['SALARY', 'EXPENSE'],
    ['ADMIN_TRANSFER', 'PAYOUT_DROP'],
    ['MANAGER_PAYOUT', 'COMPANY_DEPOSIT'],
    ['PAYOUT', 'SALARY'],
    ['PAYOUT', 'PAYOUT'],
    ['SALARY', 'SALARY'],
    ['COMPANY_DEPOSIT', 'COMPANY_DEPOSIT'],
    ['ADMIN_TRANSFER', 'ADMIN_TRANSFER'],
    ['MANAGER_PAYOUT', 'MANAGER_PAYOUT'],
  ])('a %s and a %s on one transfer are named without an income', async (a, b) => {
    const rows = [income('a', { type: a }), income('b', { type: b })]
    expect((await ids(rows)).shared).toEqual(['a', 'b'])
  })

  it.each([
    ['two expenses', { type: 'EXPENSE' }, { type: 'EXPENSE' }],
    ['two paid drop shares', { type: 'PAYOUT_DROP' }, { type: 'PAYOUT_DROP' }],
    [
      'two paid senior shares',
      { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' },
      { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' },
    ],
    [
      'a paid senior share and a paid drop share',
      { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' },
      { type: 'PAYOUT_DROP', fundingSource: 'ADMIN_PERSONAL' },
    ],
  ])('%s on one transfer are not named', async (_case, a, b) => {
    expect((await ids([income('a', a), income('b', b)])).shared).toEqual([])
  })

  it.each([
    ['senior', { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' }, 'SALARY'],
    ['senior', { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' }, 'PAYOUT'],
    ['drop', { type: 'PAYOUT_DROP', fundingSource: 'ADMIN_PERSONAL' }, 'PAYOUT'],
    ['drop', { type: 'PAYOUT_DROP', fundingSource: 'ADMIN_PERSONAL' }, 'COMPANY_DEPOSIT'],
  ])('a paid %s share beside a claiming record names both (%s, %s)', async (_who, share, type) => {
    const rows = [income('a', share), income('b', { type })]
    expect((await ids(rows)).shared).toEqual(['a', 'b'])
  })

  // An edit of the source income reopens a paid share and keeps the receipt of its payment.
  it.each(['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'])(
    'a reopened share (%s) beside a salary names both, beside the shares paid with it nothing',
    async (type) => {
      const reopened = income('a', { type })
      const drop = income('b', { type: 'PAYOUT_DROP', fundingSource: 'ADMIN_PERSONAL' })
      const senior = income('c', { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' })
      expect((await ids([reopened, income('b', { type: 'SALARY' })])).shared).toEqual(['a', 'b'])
      expect((await ids([reopened, drop, senior])).shared).toEqual([])
    },
  )

  it('three expenses of one receipt are not named', async () => {
    const rows = ['a', 'b', 'c'].map((id) => income(id, { type: 'EXPENSE' }))
    expect((await ids(rows)).shared).toEqual([])
  })

  it('a past dividend beside an income names both', async () => {
    const rows = [income('a', { type: 'DIVIDEND_TO_ADMIN' }), income('b')]
    expect((await ids(rows)).shared).toEqual(['a', 'b'])
  })

  it('two expenses beside a record of another kind are named with it', async () => {
    const expense = (id: string) => income(id, { type: 'EXPENSE' })
    const rows = [expense('a'), expense('b'), income('c', { type: 'SALARY' })]
    expect((await ids(rows)).shared).toEqual(['a', 'b', 'c'])
  })

  it('a paid senior share on the transfer of a client income names both', async () => {
    const paid = income('s', { type: 'SENIOR_INCOME', fundingSource: 'ADMIN_PERSONAL' })
    expect((await ids([income('a'), paid])).shared).toEqual(['a', 's'])
  })

  it('finds the other income when the page shows only one of them', async () => {
    const { shared, findMany } = await ids([income('a')], [income('a'), income('b')])
    expect(shared).toContain('a')
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: and(
        inArray(transactions.type, [
          'ADMIN_INCOME',
          'SENIOR_INCOME',
          'DROP_INCOME',
          'PAYOUT',
          'PAYOUT_DROP',
          'SENIOR_PENDING_PAYOUT',
          'DROP_PENDING_PAYOUT',
          'DIVIDEND_TO_ADMIN',
          'SALARY',
          'COMPANY_DEPOSIT',
          'EXPENSE',
          'ADMIN_TRANSFER',
          'MANAGER_PAYOUT',
        ]),
        isNull(transactions.deletedAt),
        ne(transactions.status, 'REJECTED'),
        namesTransferIn([H1]),
      ),
      columns: {
        id: true,
        type: true,
        projectId: true,
        fundingSource: true,
        receiverId: true,
        managerId: true,
        payoutRequestId: true,
        txHash: true,
        receiptExternalUrl: true,
      },
      with: { receiver: { columns: { role: true } } },
    })
  })

  it('one income or two transfers: nothing is named', async () => {
    expect((await ids([income('a')])).shared).toEqual([])
    expect((await ids([income('a'), income('b', { txHash: H2 })])).shared).toEqual([])
  })

  it('reads nothing when no row names a transfer', async () => {
    const { shared, findMany } = await ids([income('a', { txHash: null })])
    expect(shared).toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })
})
