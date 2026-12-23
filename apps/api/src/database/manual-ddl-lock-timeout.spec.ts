import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every deploy replays the manual SQL files. DDL that waits for a lock without a `lock_timeout`
 * makes every later query on that table wait behind it, so each file bounds the wait first.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
// `DROP TABLE` is left out: the files drop only their own temporary tables.
const LOCKING_DDL =
  /^\s*(ALTER\s+TABLE|TRUNCATE|CREATE\s+(UNIQUE\s+)?INDEX|DROP\s+INDEX|CREATE\s+(OR\s+REPLACE\s+)?(CONSTRAINT\s+)?TRIGGER|DROP\s+TRIGGER|CREATE\s+(OR\s+REPLACE\s+)?VIEW|DROP\s+VIEW)\b/im
// The value must not be zero: `lock_timeout = 0` means no limit.
const BOUND =
  /^\s*(SET\s+((LOCAL|SESSION)\s+)?lock_timeout\s*(=|TO\s)\s*'?|PERFORM\s+set_config\('lock_timeout',\s*')0*[1-9]/im

const withoutBlockComments = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, '')
const isLocking = (sql: string) => LOCKING_DDL.test(withoutBlockComments(sql))
const boundsFirst = (sql: string) => {
  const code = withoutBlockComments(sql)
  const bound = code.search(BOUND)
  return bound >= 0 && bound < code.search(LOCKING_DDL)
}

const files = readdirSync(DIR)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => ({ name, sql: readFileSync(join(DIR, name), 'utf8') }))
  .filter(({ sql }) => isLocking(sql))

describe('manual SQL lock timeout', () => {
  it('finds the files with locking DDL', () => {
    expect(files.length).toBeGreaterThan(50)
  })

  it.each(files)('$name sets a lock timeout before its first locking statement', ({ sql }) => {
    expect(boundsFirst(sql)).toBe(true)
  })

  it.each([
    'ALTER  TABLE t ADD COLUMN a int;',
    'CREATE VIEW v AS SELECT 1;',
    'CREATE OR REPLACE VIEW v AS SELECT 1;',
    'TRUNCATE t;',
  ])('%s is a locking statement', (sql) => {
    expect(isLocking(sql)).toBe(true)
  })

  it.each([
    "SET lock_timeout = '10s';",
    'SET lock_timeout TO 500;',
    "SET LOCAL lock_timeout = '10s';",
    "SET SESSION lock_timeout = '10s';",
    "PERFORM set_config('lock_timeout', '2s', true);",
  ])('%s is a limit', (set) => {
    expect(boundsFirst(`${set}\nALTER TABLE t ADD COLUMN a int;`)).toBe(true)
  })

  it.each([
    'SET lock_timeout = 0;',
    "SET LOCAL lock_timeout = '0s';",
    "PERFORM set_config('lock_timeout', '0', true);",
    "/*\nSET lock_timeout = '10s';\n*/",
  ])('%s is no limit', (set) => {
    expect(boundsFirst(`${set}\nALTER TABLE t ADD COLUMN a int;`)).toBe(false)
  })
})
