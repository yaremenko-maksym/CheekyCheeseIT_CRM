import { describe, expect, it } from 'vitest'

import { shortenLockTimeout } from './shorten-lock-timeout'

describe('shortenLockTimeout', () => {
  it.each([
    [`SET lock_timeout = '10s';`, `SET lock_timeout = '1s';`],
    [`SET LOCAL lock_timeout = '10s';`, `SET LOCAL lock_timeout = '1s';`],
    [
      `PERFORM set_config('lock_timeout', '10s', true);`,
      `PERFORM set_config('lock_timeout', '1s', true);`,
    ],
  ])('shortens %s', (from, to) => {
    expect(shortenLockTimeout(from, '1s')).toBe(to)
  })

  it('leaves every other timeout alone', () => {
    const rest = `SET statement_timeout = '10s';\nSET lock_timeout = '5min';`
    expect(shortenLockTimeout(`SET lock_timeout = '10s';\n${rest}`, '1s')).toBe(
      `SET lock_timeout = '1s';\n${rest}`,
    )
  })

  it('ignores a comment line that quotes the bound', () => {
    const comment = `-- under one SET lock_timeout = '10s' the build fails\n`
    expect(shortenLockTimeout(`${comment}SET lock_timeout = '10s';`, '1s')).toBe(
      `${comment}SET lock_timeout = '1s';`,
    )
  })

  it.each([
    ['no bound', 'ALTER TABLE t ADD COLUMN c text;', 0],
    ['another bound', `SET lock_timeout = '30s';`, 0],
    ['the bound twice', `SET lock_timeout = '10s'; SET lock_timeout = '10s';`, 2],
  ])('refuses a file with %s', (_name, sqlText, found) => {
    expect(() => shortenLockTimeout(sqlText, '1s')).toThrow(`found ${found}`)
  })
})
