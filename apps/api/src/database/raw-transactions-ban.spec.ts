/**
 * Backlog 19: the ban on the raw `transactions` table is the default for `src/**`, and its owners
 * are the named exceptions. ESLint replaces a rule's options with the last matching config block,
 * so a later block can switch the ban off without an error (it happened once, see
 * `eslint.config.mjs`). This spec lints a file of each kind through the real config.
 */
import { resolve } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { API_ROOT } from '../test/__test-helpers__/repo-root'

const eslint = new ESLint({ cwd: API_ROOT })

async function banErrors(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(API_ROOT, filePath) })
  return result!.messages
    .filter((m) => m.severity === 2)
    .map((m) => m.ruleId ?? `parse error: ${m.message}`)
}

const IMPORT = `import { transactions } from '../database/schema'\nexport const t = transactions\n`
const QUERY = `export const q = (db: any) => db.query.transactions.findMany({})\n`
const COMPUTED = `export const q = (db: any) => db.query['transactions'].findMany({})\n`
const NAMESPACE = `import * as schema from '../database/schema'\nexport const s = schema\n`
const TYPE_ONLY = `import type * as schema from '../database/schema'\nexport type S = typeof schema\n`
const RELATION = `export const w = { with: { transactions: true } }\n`

describe('raw `transactions` ban', () => {
  it.each([
    'src/a-module-added-tomorrow/a.service.ts',
    'src/documents/a.service.ts',
    'src/admin/a.service.ts',
    'src/projects/a.service.ts',
    'src/interviews/a.service.ts',
    'src/users/users-access.service.ts',
  ])('%s: every route to the raw table is an error', async (file) => {
    expect(await banErrors(file, IMPORT)).toEqual(['@typescript-eslint/no-restricted-imports'])
    expect(await banErrors(file, NAMESPACE)).toContain('@typescript-eslint/no-restricted-imports')
    expect(await banErrors(file, QUERY)).toEqual(['no-restricted-syntax'])
    expect(await banErrors(file, COMPUTED)).toEqual(['no-restricted-syntax'])
    expect(await banErrors(file, RELATION)).toEqual(['no-restricted-syntax'])
  })

  it('a type-only import of the schema is not a read', async () => {
    expect(await banErrors('src/teams/a.util.ts', TYPE_ONLY)).toEqual([])
  })

  it.each([
    'src/finance/a.service.ts',
    'src/invoices/a.service.ts',
    'src/users/user-archive.service.ts',
    'src/a-module-added-tomorrow/a.integration.spec.ts',
  ])('%s: an owner of the table, or a spec, may import it', async (file) => {
    expect(await banErrors(file, IMPORT)).not.toContain('@typescript-eslint/no-restricted-imports')
    expect(await banErrors(file, QUERY)).not.toContain('no-restricted-syntax')
  })

  it.each(['src/interviews/a.service.ts', 'src/admin/a.service.ts'])(
    '%s: keeps the `projects` ban next to it',
    async (file) => {
      const code = `import { projects } from '../database/schema'\nexport const p = projects\n`
      expect(await banErrors(file, code)).toEqual(['@typescript-eslint/no-restricted-imports'])
    },
  )
})
