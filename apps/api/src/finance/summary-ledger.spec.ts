import { drizzle } from 'drizzle-orm/node-postgres'
import { describe, expect, it } from 'vitest'
import * as schema from '../database/schema'
import { readSummaryLedger } from './summary-ledger'

/**
 * The query text and the row mapping of the folding read, over a client that answers one row.
 * That its figures equal the row-by-row ones is proved on a real database by
 * `ledger-reads-parity.integration.spec.ts`.
 */
async function run() {
  const sent: Array<{ text: string; params: unknown[] }> = []
  const client = {
    query: async (query: { text: string }, params: unknown[]) => {
      sent.push({ text: query.text, params })
      return {
        rows: [
          [
            '',
            'SALARY',
            'PAID',
            'USDT',
            null,
            '2026-11',
            'a1',
            null,
            true,
            '12.500000',
            3,
            '2026-11-30 21:30:00+00',
          ],
        ],
      }
    },
  }
  const rows = await readSummaryLedger(drizzle(client as never, { schema }) as never)
  expect(sent).toHaveLength(1)
  return { rows, ...sent[0]! }
}

describe('readSummaryLedger', () => {
  it('maps a folded row: exact sum, number of rows, a date of their month', async () => {
    expect((await run()).rows).toEqual([
      {
        id: '',
        type: 'SALARY',
        status: 'PAID',
        currency: 'USDT',
        fundingSource: null,
        periodMonth: '2026-11',
        senderId: 'a1',
        receiverId: null,
        closesObligation: true,
        amount: '12.500000',
        count: 3,
        txDate: new Date('2026-11-30T21:30:00Z'),
      },
    ])
  })

  it('sends one grouped query over the view without deleted rows', async () => {
    const { text, params } = await run()
    expect({ text, params }).toMatchInlineSnapshot(`
      {
        "params": [
          "ADMIN",
          "DROP",
          "ADMIN",
          "DROP",
          "PAID",
          "DROP_INCOME",
          "PAYOUT",
          "DROP_PENDING_PAYOUT",
        ],
        "text": "select "row_id", "type", "status", "currency", "funding_source", "period_month", "sender", "receiver", "closes_obligation", sum("amount"), count(*)::int, min("tx_date") from (select case when "currency" in ('USD', 'USDT') and "tx_date" is not null then '' else "id"::text end as "row_id", "type", "status", "currency", "funding_source", "period_month", case when "sender_id" in (select "id" from "users" where ("users"."role" in ($1, $2) or "users"."admin_until" is not null)) then "sender_id" end as "sender", case when "receiver_id" in (select "id" from "users" where ("users"."role" in ($3, $4) or "users"."admin_until" is not null)) then "receiver_id" end as "receiver", "id" in (select "closing_transaction_id" from "pending_obligations" where "pending_obligations"."closing_transaction_id" is not null) as "closes_obligation", date_trunc('month', "tx_date" at time zone 'UTC') as "month", "amount", "tx_date" from "non_deleted_transactions" where ("non_deleted_transactions"."status" = $5 or "non_deleted_transactions"."type" in ($6, $7, $8))) "ledger_row" group by "row_id", "ledger_row"."type", "ledger_row"."status", "ledger_row"."currency", "ledger_row"."funding_source", "ledger_row"."period_month", "sender", "receiver", "closes_obligation", "month"",
      }
    `)
  })
})
