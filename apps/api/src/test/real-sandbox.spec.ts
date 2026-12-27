import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { REAL_SANDBOX } from './real-sandbox'

describe('REAL_SANDBOX', () => {
  it('is on wherever there is a /bin/sh, so no sandbox case can skip on Linux or macOS', () => {
    expect(REAL_SANDBOX).toBe(existsSync('/bin/sh'))
  })
})
