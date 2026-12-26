/**
 * Backlog 94: the normal path of the ADMIN dashboard summary. Its only spec was an integration
 * spec, which the unit job and the mutation gate do not run. Real drizzle over a recorder, so the
 * SQL is checked too: the unpaid-this-month counter once compiled to a predicate that was always
 * false and counted every project as unpaid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { recordingDb } from '../test/__test-helpers__/recording-db'
import { AdminSummaryService } from './admin-summary.service'

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const ADMIN = { id: ID(1), role: 'ADMIN' } as SessionUser

// Values in the order of the select list of the feed.
const PAYOUT_ROW = [
  ID(2),
  'PAYOUT',
  'PENDING_PAYMENT',
  ID(3),
  null, // sender_label: none, so the sender's display name is the label
  'Sender Person',
  ID(1),
  'Company label',
  'Receiver Person',
  ID(4),
  'Project A',
  '1250.500000',
  'USDT',
  '2026-12-30T10:00:00.000Z',
  '2026-12-29T10:00:00.000Z',
  ID(5),
]
const SALARY_ROW = [
  ID(6),
  'SALARY',
  'PENDING',
  null,
  null,
  null,
  ID(7),
  null,
  'Paid Person',
  null,
  null,
  '900.000000',
  'UAH',
  '2026-12-28T10:00:00.000Z',
  '2026-12-28T10:00:00.000Z',
  null,
]

function build() {
  const { db, statements } = recordingDb((statement) => {
    if (statement.includes('from "visible_projects"')) return [['7', '2']]
    if (statement.includes('from "interviews"')) return [['3']]
    if (statement.includes('from "non_deleted_transactions" left join')) {
      return [PAYOUT_ROW, SALARY_ROW]
    }
    return [['11']]
  })
  const svc = new AdminSummaryService({ db } as unknown as DatabaseService)
  return {
    svc,
    statements,
    statementWith: (part: string) => statements.find((s) => s.includes(part))!,
  }
}

describe('AdminSummaryService.getSummary, normal path', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // The last evening of the month, still December both in UTC and in Kyiv.
    vi.setSystemTime(new Date('2026-12-31T21:30:00.000Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('puts each count in its own counter', async () => {
    const { svc } = build()
    expect((await svc.getSummary(ADMIN)).kpis).toEqual({
      activeProjects: 7,
      employees: 11,
      projectsUnpaidThisMonth: 2,
      activeInterviews: 3,
    })
  })

  it('gives every open transaction with its parties, amount and payable flag', async () => {
    const { svc } = build()
    expect((await svc.getSummary(ADMIN)).activeTransactions).toEqual([
      {
        id: ID(2),
        type: 'PAYOUT',
        status: 'PENDING_PAYMENT',
        senderId: ID(3),
        senderName: 'Sender Person',
        senderLabel: 'Sender Person',
        receiverId: ID(1),
        receiverName: 'Receiver Person',
        receiverLabel: 'Company label',
        projectId: ID(4),
        projectName: 'Project A',
        amount: '1250.500000',
        currency: 'USDT',
        txDate: '2026-12-30T10:00:00.000Z',
        payoutRequestId: ID(5),
        canPay: true,
      },
      {
        id: ID(6),
        type: 'SALARY',
        status: 'PENDING',
        senderId: null,
        senderName: null,
        senderLabel: null,
        receiverId: ID(7),
        receiverName: 'Paid Person',
        receiverLabel: 'Paid Person',
        projectId: null,
        projectName: null,
        amount: '900.000000',
        currency: 'UAH',
        txDate: '2026-12-28T10:00:00.000Z',
        payoutRequestId: null,
        canPay: false,
      },
    ])
  })

  it('reads only the three open statuses, newest first', async () => {
    const { svc, statementWith } = build()
    await svc.getSummary(ADMIN)
    const feed = statementWith('left join')
    expect(feed).toContain(
      `"non_deleted_transactions"."status" in ('PENDING', 'PENDING_PAYMENT', 'PENDING_CASH_CONFIRM')`,
    )
    expect(feed).toMatch(/order by coalesce\(.*"tx_date", .*"created_at"\) desc$/)
  })

  it('names the sender and the receiver from their own columns', async () => {
    const { svc, statementWith } = build()
    await svc.getSummary(ADMIN)
    const feed = statementWith('left join')
    expect(feed).toContain(`"active_tx_sender"."id" = "non_deleted_transactions"."sender_id"`)
    expect(feed).toContain(`"active_tx_receiver"."id" = "non_deleted_transactions"."receiver_id"`)
  })

  it('counts every user as an employee', async () => {
    const { svc, statementWith } = build()
    await svc.getSummary(ADMIN)
    expect(statementWith('count(*) from "users"')).toBe('select count(*) from "users"')
  })

  it('counts an interview as active until it is hired, rejected or archived', async () => {
    const { svc, statementWith } = build()
    await svc.getSummary(ADMIN)
    expect(statementWith('from "interviews"')).toContain(
      `"stage" not in ('HIRED', 'REJECTED', 'ARCHIVED')`,
    )
  })

  it('counts a project as unpaid when it has no income of its own in the current month', async () => {
    const { svc, statementWith } = build()
    await svc.getSummary(ADMIN)
    const counters = statementWith('from "visible_projects"')
    expect(counters).toContain(`"non_deleted_transactions"."project_id" = "visible_projects"."id"`)
    expect(counters).toContain(
      `"non_deleted_transactions"."type" in ('ADMIN_INCOME', 'TOV_INCOME', 'DROP_INCOME')`,
    )
    expect(counters).toContain(`"non_deleted_transactions"."tx_date" >= '2026-12-01T00:00:00.000Z'`)
    expect(counters).toContain(`"non_deleted_transactions"."tx_date" < '2027-01-01T00:00:00.000Z'`)
  })

  it('moves to the new month at Kyiv midnight, while it is still the old month in UTC', async () => {
    vi.setSystemTime(new Date('2026-12-31T23:30:00.000Z'))
    const { svc, statementWith } = build()
    await svc.getSummary(ADMIN)
    const counters = statementWith('from "visible_projects"')
    expect(counters).toContain(`"non_deleted_transactions"."tx_date" >= '2027-01-01T00:00:00.000Z'`)
    expect(counters).toContain(`"non_deleted_transactions"."tx_date" < '2027-02-01T00:00:00.000Z'`)
  })
})
