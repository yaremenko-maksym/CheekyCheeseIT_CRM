import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every deploy replays the manual SQL files. DDL that waits for a lock without a `lock_timeout`
 * makes every later query on that table wait behind it, so each file bounds the wait first.
 *
 * What this check of the text does not see: a `SET LOCAL` limit that ended with a `COMMIT`, an
 * `EXECUTE` of a variable, and locking statements outside `DDL` below, such as `REINDEX` or `GRANT`.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
// `DROP TABLE` is left out: the files drop only their own temporary tables. So is `CREATE INDEX
// CONCURRENTLY`: no read or write waits behind its lock, and a limit can leave a half-built index.
const DDL =
  '(?:ALTER\\s+TABLE|TRUNCATE|CREATE\\s+(?:UNIQUE\\s+)?INDEX(?!\\s+CONCURRENTLY)|DROP\\s+INDEX|CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER|DROP\\s+TRIGGER|CREATE\\s+(?:OR\\s+REPLACE\\s+)?VIEW|DROP\\s+VIEW)\\b'
const SET_LIMIT =
  "(?:SET\\s+(?:(?:LOCAL|SESSION)\\s+)?lock_timeout\\s*(?:=|TO\\s)\\s*'?|PERFORM\\s+set_config\\('lock_timeout',\\s*')"
/** What starts a statement and matters here. A limit of zero means no limit, like `RESET`. */
const STEP = new RegExp(
  '(?:^|;|\\b(?:BEGIN|THEN|ELSE|LOOP)\\b)\\s*(?:' +
    `(?<limit>${SET_LIMIT}0*[1-9])|` +
    `(?<reset>${SET_LIMIT}(?:0|DEFAULT)|RESET\\s+(?:lock_timeout|ALL)\\b)|` +
    `(?<ddl>(?:EXECUTE\\s+(?:format\\s*\\(\\s*)?'\\s*)?${DDL}))`,
  'gim',
)

/** Strings are matched too, so that a comment mark inside one starts no comment. */
const withoutComments = (sql: string) =>
  sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, (token) =>
    token.startsWith("'") ? token : ' ',
  )

/** The locking statements in the order they run, each with whether a limit holds for it. */
function lockingStatements(sql: string, bounded = false): boolean[] {
  const found: boolean[] = []
  let from = 0
  const scan = (text: string) => {
    for (const { groups } of text.matchAll(STEP)) {
      if (groups?.['ddl']) found.push(bounded)
      else bounded = Boolean(groups?.['limit'])
    }
  }
  const code = withoutComments(sql)
  for (const block of code.matchAll(/\$(\w*)\$([\s\S]*?)\$\1\$/g)) {
    scan(code.slice(from, block.index))
    // A limit set inside a block ends with it: a file may run without one transaction around it.
    found.push(...lockingStatements(block[2]!, bounded))
    from = block.index + block[0].length
  }
  scan(code.slice(from))
  return found
}
const isLocking = (sql: string) => lockingStatements(sql).length > 0
const boundsFirst = (sql: string) => lockingStatements(sql).every(Boolean)

const files = readdirSync(DIR)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => ({ name, sql: readFileSync(join(DIR, name), 'utf8') }))
  .filter(({ sql }) => isLocking(sql))

describe('manual SQL lock timeout', () => {
  it('finds the files with locking DDL', () => {
    expect(files.length).toBeGreaterThan(50)
  })

  it.each(files)('$name bounds every locking statement', ({ sql }) => {
    expect(boundsFirst(sql)).toBe(true)
  })

  it.each([
    'ALTER  TABLE t ADD COLUMN a int;',
    'CREATE VIEW v AS SELECT 1;',
    'CREATE OR REPLACE VIEW v AS SELECT 1;',
    'TRUNCATE t;',
    "DO $$ BEGIN EXECUTE 'ALTER TABLE t ADD COLUMN a int'; END $$;",
    "DO $$ BEGIN\n  EXECUTE format(\n    'DROP INDEX %I', 'i');\nEND $$;",
    'DO $$ BEGIN EXECUTE $q$ DROP INDEX i $q$; END $$;',
    'DO $$ BEGIN IF true THEN DROP INDEX i; END IF; END $$;',
    '-- see drizzle/*.sql\nDROP INDEX i;\n/* done */',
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
    "-- SET lock_timeout = '10s';",
    "SET lock_timeout = '10s';\nRESET lock_timeout;",
    "SET lock_timeout = '10s';\nSET lock_timeout TO DEFAULT;",
    "DO $$ BEGIN PERFORM set_config('lock_timeout', '2s', true); END $$;",
  ])('%s is no limit', (set) => {
    expect(boundsFirst(`${set}\nALTER TABLE t ADD COLUMN a int;`)).toBe(false)
  })
})
