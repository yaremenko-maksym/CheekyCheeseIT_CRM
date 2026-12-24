import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { seniorResumes, users } from '../../database/schema'

/** A row with all columns, as the driver gives it: the values in the order of the table. */
export const rowOf = (table: PgTable, values: Record<string, unknown>) =>
  Object.keys(getTableColumns(table)).map((name) => values[name] ?? null)

const literal = (param: unknown) =>
  param === null ? 'null' : `'${param instanceof Date ? param.toISOString() : String(param)}'`

/**
 * A real drizzle without a database: `statements` holds each statement with its parameters put in,
 * and `answer` gives the rows of a statement.
 */
export function recordingDb(answer: (statement: string) => unknown[][]) {
  const statements: string[] = []
  const db = drizzle(
    async (sql, params) => {
      const statement = sql.replace(/\$(\d+)/g, (_, n) => literal(params[Number(n) - 1]))
      statements.push(statement)
      return { rows: answer(statement) }
    },
    { schema: { seniorResumes, users } },
  )
  // The proxy driver has no transactions: the work runs on the same recorder.
  Object.assign(db, { transaction: (work: (tx: typeof db) => unknown) => work(db) })
  return { db, statements }
}
