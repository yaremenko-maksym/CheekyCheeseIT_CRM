/**
 * `findAll`: which rows each role keeps, what each optional filter narrows, and the query it asks
 * for. The MANAGER scope is pinned by `transactions.find-all-manager.unit.spec.ts`, the deleted
 * rows by `transactions.find-all-include-deleted.spec.ts`; real rows by the rbac integration specs.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { managerPaidRowSql } from './manager-cash-write.policy'

const ME = 'aaaaaaaa-0000-4000-8000-000000000001'
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002'
const PROJECT = 'aaaaaaaa-0000-4000-8000-000000000003'

const viewer = (role: string) =>
  ({
    id: ME,
    role,
    displayName: 'V',
    email: 'v@test.com',
    avatarUrl: null,
  }) as unknown as SessionUser

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  type: 'SENIOR_INCOME',
  status: 'PENDING',
  amount: '10',
  currency: 'USD',
  projectId: null,
  senderId: OTHER,
  receiverId: OTHER,
  salaryMonth: null,
  sender: null,
  receiver: null,
  project: null,
  txDate: new Date('2026-08-01T00:00:00.000Z'),
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
  ...over,
})

type Filters = Parameters<ReturnType<typeof makeTransactionsService>['findAll']>[1]

async function list(role: string, rows: unknown[], filters?: Filters) {
  const findMany = vi.fn(async (_args: Record<string, unknown>) => rows)
  const select = () => ({
    from: () => ({ where: () => ({ limit: async () => [{ adminUntil: null }] }) }),
  })
  const db = {
    db: { query: { transactions: { findMany }, users: { findMany: async () => [] } }, select },
  }
  const out = await makeTransactionsService({ db: db as never }).findAll(viewer(role), filters)
  return { out, ids: out.map((tx) => tx.id), args: findMany.mock.calls[0]![0] }
}

describe('TransactionsService.findAll: the rows a role keeps', () => {
  const rows = [
    row('foreign'),
    row('sent', { senderId: ME }),
    row('received', { receiverId: ME }),
    row('admin-sent', { type: 'PAYOUT_ADMIN', senderId: ME }),
    row('admin-received', { type: 'PAYOUT_ADMIN', receiverId: ME }),
    row('confirmed-sent', { type: 'PAYOUT_CONFIRMED', senderId: ME }),
    row('confirmed-received', { type: 'PAYOUT_CONFIRMED', receiverId: ME }),
  ]
  const all = rows.map((r) => r.id)

  it.each([
    ['ADMIN', all],
    ['SENIOR', ['sent', 'received']],
    ['DROP', ['sent', 'received']],
    ['HR', all.slice(1)],
    ['JUNIOR', ['received', 'admin-received', 'confirmed-received']],
    ['GUEST', []],
  ])('%s', async (role, expected) => {
    expect((await list(role, rows)).ids).toEqual(expected)
  })
})

describe('TransactionsService.findAll: the viewer', () => {
  // The mapper decides by the viewer it gets: only an ADMIN may read who the company side was,
  // and any other viewer reads only himself as the author.
  it.each([
    ['ADMIN', OTHER],
    ['SENIOR', null],
  ])('%s gets the ADMIN sender as %s and himself as the author', async (role, senderId) => {
    const fromAdmin = row('tx', {
      receiverId: ME,
      createdBy: ME,
      sender: { displayName: 'Admin', role: 'ADMIN' },
    })
    expect((await list(role, [fromAdmin])).out).toEqual([
      expect.objectContaining({ senderId, createdBy: ME }),
    ])
  })

  it('a MANAGER gets himself back as the author of his own row only', async () => {
    const rows = [
      row('his', { createdBy: ME, deletedAt: null }),
      row('foreign', { createdBy: OTHER, deletedAt: null }),
    ]
    expect((await list('MANAGER', rows)).out.map((tx) => tx.createdBy)).toEqual([ME, null])
  })
})

describe('TransactionsService.findAll: the optional filters', () => {
  const rows = [
    row('plain'),
    row('salary', { type: 'SALARY' }),
    row('paid', { status: 'PAID' }),
    row('project', { projectId: PROJECT }),
    row('sent', { senderId: ME }),
    row('received', { receiverId: ME }),
    row('month', { salaryMonth: '2026-11' }),
  ]

  it.each<[string, NonNullable<Filters>, string[]]>([
    ['type', { type: 'SALARY' }, ['salary']],
    ['status', { status: 'PAID' }, ['paid']],
    ['projectId, in any case', { projectId: PROJECT.toUpperCase() }, ['project']],
    ['seniorId, in any case', { seniorId: ME.toUpperCase() }, ['sent', 'received']],
    ['partyUserId, in any case', { partyUserId: ME.toUpperCase() }, ['sent', 'received']],
    ['month', { month: '2026-11' }, ['month']],
    ['empty values', { type: '', status: '', projectId: '', month: '' }, rows.map((r) => r.id)],
  ])('%s', async (_name, filters, expected) => {
    expect((await list('ADMIN', rows, filters)).ids).toEqual(expected)
  })

  // His rows come back without counterparties, so the filter must not answer who they were.
  it('a MANAGER cannot filter by seniorId', async () => {
    expect((await list('MANAGER', rows, { seniorId: ME })).ids).toEqual(rows.map((r) => r.id))
  })
})

describe('TransactionsService.findAll: the query', () => {
  const RELATIONS = {
    sender: { columns: { displayName: true, role: true } },
    receiver: { columns: { displayName: true, role: true, archivedAt: true } },
    project: { columns: { name: true, archivedAt: true, managerId: true } },
  }

  it('newest business date first, with the columns the row mapper reads', async () => {
    const { args } = await list('ADMIN', [])
    expect(args.with).toEqual(RELATIONS)
    expect(args).not.toHaveProperty('extras')
    expect((args.orderBy as unknown[]).map((key) => compileWhere(key).sql)).toEqual([
      'coalesce("transactions"."tx_date", "transactions"."created_at") desc',
      '"transactions"."id" desc',
    ])
  })

  const party = '("transactions"."sender_id" = $ or "transactions"."receiver_id" = $)'
  const live = '"transactions"."deleted_at" is null'
  it.each<[string, string, Filters, string | undefined, unknown[]]>([
    ['the whole live ledger', 'ADMIN', {}, live, []],
    ['the deleted rows too', 'ADMIN', { includeDeleted: true }, undefined, []],
    ['his own rows', 'SENIOR', { includeDeleted: true }, `(${live} and ${party})`, [ME, ME]],
    ['the party', 'ADMIN', { partyUserId: OTHER }, `(${live} and ${party})`, [OTHER, OTHER]],
    [
      'the other filters, ids by their own type so that an index can serve them',
      'ADMIN',
      { seniorId: OTHER, projectId: PROJECT, type: 'T', status: 'S', month: '2026-11' },
      `(${live} and ${party}` +
        ' and "transactions"."project_id" = $ and "transactions"."type"::text = $' +
        ' and "transactions"."status"::text = $ and "transactions"."salary_month" = $)',
      [OTHER, OTHER, PROJECT, 'T', 'S', '2026-11'],
    ],
    [
      'nothing for a senior id that is no uuid',
      'ADMIN',
      { seniorId: 'no-uuid' },
      `(${live} and (false or false))`,
      [],
    ],
    [
      'nothing for a project id that is no uuid',
      'ADMIN',
      { projectId: `${PROJECT}0` },
      `(${live} and false)`,
      [],
    ],
  ])('asks the database for %s', async (_name, role, filters, sql, params) => {
    const { where } = (await list(role, [], filters)).args
    const sent = where ? compileWhere(where) : undefined
    expect({ sql: sent?.sql.replace(/\$\d+/g, '$'), params: sent?.params ?? [] }).toEqual({
      sql,
      params,
    })
  })

  it('reads who bound the receipt for a MANAGER only', async () => {
    const { args } = await list('MANAGER', [])
    expect(args.with).toEqual({
      ...RELATIONS,
      receiptDocument: { columns: { uploadedBy: true } },
    })
    const extras = args.extras as Record<string, { fieldAlias: string; sql: unknown }>
    expect(Object.entries(extras).map(([key, sql]) => [key, sql.fieldAlias])).toEqual([
      ['receiptAttachActorId', 'receipt_attach_actor_id'],
      ['paidByHim', 'paid_by_him'],
    ])
    expect(compileWhere(extras.paidByHim!.sql)).toEqual(compileWhere(managerPaidRowSql(ME)))
  })
})
