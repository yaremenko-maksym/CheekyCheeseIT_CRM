import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every deploy replays the manual SQL files. DDL that waits for a lock without a `lock_timeout`
 * makes every later query on that table wait behind it, so each file bounds the wait first.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const LOCKING_DDL =
  /^\s*(ALTER TABLE|CREATE (UNIQUE )?INDEX|DROP INDEX|CREATE (OR REPLACE )?(CONSTRAINT )?TRIGGER|DROP TRIGGER|CREATE OR REPLACE VIEW|DROP VIEW)\b/im
const BOUND = /^\s*(SET (LOCAL )?lock_timeout|PERFORM set_config\('lock_timeout')/im

const files = readdirSync(DIR)
  .filter((name) => name.endsWith('.sql'))
  .map((name) => ({ name, sql: readFileSync(join(DIR, name), 'utf8') }))
  .filter(({ sql }) => LOCKING_DDL.test(sql))

describe('manual SQL lock timeout', () => {
  it('finds the files with locking DDL', () => {
    expect(files.length).toBeGreaterThan(50)
  })

  it.each(files)('$name sets a lock timeout before its first locking statement', ({ sql }) => {
    const bound = sql.search(BOUND)
    expect(bound).toBeGreaterThanOrEqual(0)
    expect(bound).toBeLessThan(sql.search(LOCKING_DDL))
  })
})
