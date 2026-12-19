/**
 * Company-account removal S2 (round 3 H8, design note D5). `uq_transactions_payout_confirmed_per_request`
 * is declared in `schema/transactions.ts` (what `db:push` builds in dev / test / CI) and created in
 * prod only by `drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql`. The integration spec
 * `payout-wallet-switch-guard.integration.spec.ts` proves the file against real Postgres, but the
 * mutation gate runs the unit suite only (`mutation-gate-integration-specs.md`), so this spec pins
 * the TypeScript side: name, uniqueness, column and the compiled WHERE, compared with the file's
 * literal DDL. Pure introspection, no database.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getTableConfig, PgDialect, type IndexedColumn } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'

import { transactions } from './schema'

const GUARD_FILE = join(
  import.meta.dirname,
  '../../drizzle/manual/2026-12-16_payout_wallet_switch_guard.sql',
)
const INDEX = 'uq_transactions_payout_confirmed_per_request'

const normalize = (s: string): string =>
  s
    .replace(/"/g, '')
    .replace(/\btransactions\./gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

function declared() {
  const idx = getTableConfig(transactions).indexes.find((i) => i.config.name === INDEX)
  if (!idx) throw new Error(`${INDEX} is not declared on transactions`)
  return idx
}

describe(`${INDEX}: schema.ts matches the S2 guard file`, () => {
  it('is a UNIQUE index on payout_request_id only', () => {
    const { config } = declared()
    expect(config.unique).toBe(true)
    expect(config.columns.map((c) => (c as IndexedColumn).name)).toEqual(['payout_request_id'])
  })

  it('carries the same partial WHERE as the guard file', () => {
    const { config } = declared()
    const tsWhere = normalize(new PgDialect().sqlToQuery(config.where!, 'indexes').sql)
    const ddl =
      /create\s+unique\s+index\s+if\s+not\s+exists\s+uq_transactions_payout_confirmed_per_request\s+on\s+transactions\s*\(\s*payout_request_id\s*\)\s*where\s+([^;]+);/is.exec(
        readFileSync(GUARD_FILE, 'utf8'),
      )
    expect(ddl, 'guard file must CREATE the index with the same shape').not.toBeNull()
    expect(tsWhere).toBe(normalize(ddl![1]!))
    expect(tsWhere).toBe("type = 'payout_confirmed' and payout_request_id is not null")
  })
})
