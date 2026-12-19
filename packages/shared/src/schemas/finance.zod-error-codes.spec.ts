/**
 * task-i18n-stage4-task4 (mutation-gate closure). A handful of `finance.ts`
 * schemas — soft-delete/restore reasons and the on-chain release flow — had
 * NO test coverage anywhere before this
 * task, so migrating their `message:` literals to `'zod.<CODE>'` keys left
 * every one of them a `StringLiteral '' ` mutant away from silently emitting
 * an empty message. Each block below pins the exact code AND, where the
 * field is a regex/length boundary, at least one case per anchor/quantifier.
 */
import { describe, expect, it } from 'vitest'
import {
  deleteTransactionSchema,
  manualConfirmPayoutSchema,
  releaseOnChainHashSchema,
  restoreTransactionSchema,
} from './finance'

const VALID_TX_HASH = `0x${'a'.repeat(64)}`

describe('deleteTransactionSchema.reason — code and boundary', () => {
  it('rejects below the 3-char minimum with the exact code', () => {
    const result = deleteTransactionSchema.safeParse({ reason: 'ab' })
    expect(result.success).toBe(false)
    const message = !result.success ? result.error.issues[0]?.message : undefined
    expect(message).toBe('zod.REASON_REQUIRED_DELETE')
  })

  it('accepts exactly the 3-char boundary', () => {
    expect(deleteTransactionSchema.safeParse({ reason: 'abc' }).success).toBe(true)
  })

  // mutation-gate closure: `.min(3, CODE)` alone does not observe `.trim()` —
  // a 3-char value that is only 3 chars BEFORE trimming (2 real chars + 1
  // leading space) crosses the min boundary in OPPOSITE directions with and
  // without the trim, which a bare short-string case cannot distinguish.
  it('rejects a value that is 3 chars only before trimming (pins .trim() running before .min)', () => {
    const result = deleteTransactionSchema.safeParse({ reason: ' ab' })
    expect(result.success).toBe(false)
    const message = !result.success ? result.error.issues[0]?.message : undefined
    expect(message).toBe('zod.REASON_REQUIRED_DELETE')
  })
})

describe('restoreTransactionSchema.reason — code and boundary', () => {
  it('rejects below the 3-char minimum with the exact code', () => {
    const result = restoreTransactionSchema.safeParse({ reason: 'ab' })
    expect(result.success).toBe(false)
    const message = !result.success ? result.error.issues[0]?.message : undefined
    expect(message).toBe('zod.REASON_REQUIRED_RESTORE')
  })

  it('accepts exactly the 3-char boundary', () => {
    expect(restoreTransactionSchema.safeParse({ reason: 'abc' }).success).toBe(true)
  })

  it('rejects a value that is 3 chars only before trimming (pins .trim() running before .min)', () => {
    const result = restoreTransactionSchema.safeParse({ reason: ' ab' })
    expect(result.success).toBe(false)
    const message = !result.success ? result.error.issues[0]?.message : undefined
    expect(message).toBe('zod.REASON_REQUIRED_RESTORE')
  })
})

describe('releaseOnChainHashSchema — txHash format and reason codes', () => {
  it('rejects a txHash with no real on-chain hash, with the exact code', () => {
    const result = releaseOnChainHashSchema.safeParse({ txHash: 'not-a-hash', reason: 'typo fix' })
    expect(result.success).toBe(false)
    const issue = (result.error?.issues ?? []).find((i) => i.path[0] === 'txHash')
    expect(issue?.message).toBe('zod.TX_HASH_FORMAT')
  })

  it('accepts a bare valid hash', () => {
    expect(
      releaseOnChainHashSchema.safeParse({ txHash: VALID_TX_HASH, reason: 'typo fix' }).success,
    ).toBe(true)
  })

  it('reason: rejects below the 3-char minimum with the exact code', () => {
    const result = releaseOnChainHashSchema.safeParse({ txHash: VALID_TX_HASH, reason: 'ab' })
    expect(result.success).toBe(false)
    const issue = (result.error?.issues ?? []).find((i) => i.path[0] === 'reason')
    expect(issue?.message).toBe('zod.REASON_REQUIRED_RELEASE')
  })

  it('reason: rejects a value that is 3 chars only before trimming (pins .trim() running before .min)', () => {
    const result = releaseOnChainHashSchema.safeParse({ txHash: VALID_TX_HASH, reason: ' ab' })
    expect(result.success).toBe(false)
    const issue = (result.error?.issues ?? []).find((i) => i.path[0] === 'reason')
    expect(issue?.message).toBe('zod.REASON_REQUIRED_RELEASE')
  })
})

describe('manualConfirmPayoutSchema.txHash — format-or-empty code', () => {
  it('rejects an invalid, non-empty txHash with the exact code', () => {
    const result = manualConfirmPayoutSchema.safeParse({
      method: 'ADMIN_USDT',
      txHash: 'not-a-hash',
    })
    expect(result.success).toBe(false)
    const issue = (result.error?.issues ?? []).find((i) => i.path[0] === 'txHash')
    expect(issue?.message).toBe('zod.TX_HASH_FORMAT_OR_EMPTY')
  })

  it('accepts an empty string (leave-empty is the whole point of this code)', () => {
    expect(manualConfirmPayoutSchema.safeParse({ method: 'ADMIN_USDT', txHash: '' }).success).toBe(
      true,
    )
  })

  it('accepts a valid hash', () => {
    expect(
      manualConfirmPayoutSchema.safeParse({ method: 'ADMIN_USDT', txHash: VALID_TX_HASH }).success,
    ).toBe(true)
  })
})
