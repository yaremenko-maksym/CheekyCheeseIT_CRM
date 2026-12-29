import { extractOnChainTxHash } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'

import {
  consumeTxHash,
  findConsumedTxHash,
  normalizeEthAddress,
  normalizeOnChainTxHash,
  settlementConsumesTransfer,
  txHashOrRefuse,
  txHashRefusal,
  usdtToMinorUnits,
} from './onchain-tx'
import { consumedTxHashes } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * task-onchain-payment-integrity — unit tests for the shared on-chain money
 * primitives. These are small pure functions, but they decide whether real USDT
 * settlements are accepted, so every branch is pinned:
 *
 *   • `usdtToMinorUnits` — the EXACT amount comparison (replaces the ±1% band).
 *   • `normalizeOnChainTxHash` — what counts as a real, consumable transfer.
 *   • `normalizeEthAddress` — how the observed sender is stored.
 *   • `consumeTxHash` / `findConsumedTxHash` — cross-path registry plumbing.
 */

describe('usdtToMinorUnits — exact decimal → integer minor units', () => {
  it('converts the numeric(18,6) strings Drizzle returns', () => {
    expect(usdtToMinorUnits('740.000000')).toBe(740_000_000n)
    expect(usdtToMinorUnits('0.000001')).toBe(1n)
  })

  it('converts plain integers and short fractions', () => {
    expect(usdtToMinorUnits('740')).toBe(740_000_000n)
    expect(usdtToMinorUnits('740.5')).toBe(740_500_000n)
  })

  it('is EXACT for values a float pipeline would corrupt', () => {
    // IEEE-754 cannot represent these decimals, so `parseFloat(v) * 1e6` lands
    // between integers: 1.005 → 1004999.9999999999, 16.08 → 16079999.999999998,
    // 8.22 → 8220000.000000001. An exact comparison built on floats would
    // reject honest payers (or need a tolerance to paper over it) — which is
    // precisely the band this task removed.
    expect(1.005 * 1e6).not.toBe(1_005_000)
    expect(16.08 * 1e6).not.toBe(16_080_000)
    expect(8.22 * 1e6).not.toBe(8_220_000)
    // String parsing: exact, every time.
    expect(usdtToMinorUnits('1.005')).toBe(1_005_000n)
    expect(usdtToMinorUnits('16.08')).toBe(16_080_000n)
    expect(usdtToMinorUnits('8.22')).toBe(8_220_000n)
  })

  it('stays exact at magnitudes beyond Number.MAX_SAFE_INTEGER', () => {
    // 10 billion USDT = 10^16 minor units — still exact as BigInt.
    expect(usdtToMinorUnits('10000000000.000000')).toBe(10_000_000_000_000_000n)
  })

  it('handles a negative sign', () => {
    expect(usdtToMinorUnits('-12.5')).toBe(-12_500_000n)
  })

  it('rejects more than 6 decimals rather than truncating', () => {
    // Silently dropping a digit would mean accepting an amount that is not the
    // declared one — exactly what this task removes.
    expect(usdtToMinorUnits('1.0000001')).toBeNull()
  })

  it('rejects non-numeric / malformed / empty input', () => {
    expect(usdtToMinorUnits('abc')).toBeNull()
    expect(usdtToMinorUnits('')).toBeNull()
    expect(usdtToMinorUnits('1e6')).toBeNull() // scientific notation is not a payable
    expect(usdtToMinorUnits(null)).toBeNull()
    expect(usdtToMinorUnits(undefined)).toBeNull()
  })

  it('rejects a trailing decimal point (review LOW)', () => {
    // "740." is malformed input, not the number 740 — a decimal point that
    // decides money must be followed by digits.
    expect(usdtToMinorUnits('740.')).toBeNull()
  })

  it('accepts numbers as well as strings', () => {
    expect(usdtToMinorUnits(740)).toBe(740_000_000n)
  })

  it('an on-chain amount 0.5% off is NOT equal (the removed tolerance)', () => {
    const payable = usdtToMinorUnits('1000.000000')
    const onChain = usdtToMinorUnits('995.000000') // −0.5%: inside the OLD ±1%
    expect(onChain).not.toBe(payable)
  })
})

describe('normalizeOnChainTxHash — what may be consumed', () => {
  const real = '0x' + 'a'.repeat(64)

  it('lowercases a real hash (mixed-case explorer links)', () => {
    expect(normalizeOnChainTxHash('0x' + 'A'.repeat(64))).toBe(real)
  })

  it('trims surrounding whitespace', () => {
    expect(normalizeOnChainTxHash(`  ${real}  `)).toBe(real)
  })

  it('returns null for synthetic markers (nothing on-chain to consume)', () => {
    expect(normalizeOnChainTxHash('0xSIM' + 'b'.repeat(56))).toBeNull()
    expect(normalizeOnChainTxHash('0xMANUAL' + 'c'.repeat(52))).toBeNull()
  })

  it('returns null for wrong-length / non-hex / empty input', () => {
    expect(normalizeOnChainTxHash('0x' + 'a'.repeat(63))).toBeNull()
    expect(normalizeOnChainTxHash('0x' + 'z'.repeat(64))).toBeNull()
    expect(normalizeOnChainTxHash('')).toBeNull()
    expect(normalizeOnChainTxHash(null)).toBeNull()
  })

  // ── HIGH-1 (security-review PR #438) ──────────────────────────────────────
  // The registry regex used to be ANCHORED while `submitDeposit` extracted with
  // a non-anchored one — the gap let a link-shaped input credit money without a
  // claim. The registry now uses the SAME extraction as every entry path, so no
  // input format can produce a credit the registry cannot see.
  it('EXTRACTS the hash from an explorer link (was null → the HIGH-1 bypass)', () => {
    expect(normalizeOnChainTxHash(`https://etherscan.io/tx/${real}`)).toBe(real)
    expect(normalizeOnChainTxHash(`https://etherscan.io/tx/${real}#eventlog`)).toBe(real)
    expect(normalizeOnChainTxHash(`  https://etherscan.io/tx/${'0x' + 'A'.repeat(64)}  `)).toBe(
      real,
    )
  })

  it('a link and its bare hash normalise to the SAME key (they collide)', () => {
    expect(normalizeOnChainTxHash(`https://etherscan.io/tx/${real}`)).toBe(
      normalizeOnChainTxHash(real),
    )
  })
})

describe('txHashOrRefuse — a hash attempt that is no valid hash', () => {
  const real = '0x' + 'a'.repeat(64)
  const short = '0x' + 'a'.repeat(63)

  it.each([
    ['a bare hash one character short', short],
    ['a bare hash one character long', `${real}a`],
    ['a bare value with non-hex characters', `0x${'z'.repeat(64)}`],
    ['an upper-case 0X prefix', '0Xabc'],
    ['surrounding whitespace', `  ${short}  `],
    ['a stub behind leading whitespace', '  0xabc'],
    ['an explorer link with a short hash', `https://etherscan.io/tx/${short}`],
    ['an explorer link with a long hash', `https://etherscan.io/tx/${real}a`],
    ['an explorer transaction link with no hash', 'https://etherscan.io/tx/'],
    ['an explorer transaction link that ends at the segment', 'https://etherscan.io/tx'],
    ['an explorer transaction link with a query instead of a hash', 'https://etherscan.io/tx?x=1'],
    ['an explorer hash link without 0x', `https://etherscan.io/tx/${'a'.repeat(64)}`],
    [
      'a TRON link with a hash one character short',
      `https://tronscan.org/#/transaction/${'a'.repeat(63)}`,
    ],
    [
      'a TRON link with a hash one character long',
      `https://tronscan.org/#/transaction/${'a'.repeat(65)}`,
    ],
    ['a TRON transaction link with no hash', 'https://tronscan.org/#/transaction/'],
    [
      'a host in front of a backslash',
      `https://evil.example\\@tronscan.org/#/transaction/${'a'.repeat(64)}`,
    ],
    ['an explorer link whose case is mixed', 'https://etherscan.io/TX/0xabc'],
    ['a short hash on an explorer outside the allow-list', 'https://blockscout.com/eth/tx/0xabc'],
    ['a mangled hash outside a /tx/ path', `https://etherscan.io/search?q=${short}`],
    ['41 hex characters, one more than an address', `https://example.com/?q=0x${'a'.repeat(41)}`],
  ])('%s is refused', (_case, raw) => {
    expect(() => txHashOrRefuse(raw)).toThrow(
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({ code: 'FINANCE_TX_HASH_INVALID' }),
      }),
    )
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['whitespace', '   '],
    ['an address page', `https://etherscan.io/address/0x${'a'.repeat(40)}`],
    ['a token page', `https://etherscan.io/token/0x${'a'.repeat(40)}`],
    ['an address list page', `https://etherscan.io/txs?a=0x${'a'.repeat(40)}`],
    ['a TRON address page', 'https://tronscan.org/#/address/TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf'],
    ['a file link', 'https://files.example.com/receipt-0x1.pdf'],
    ["a bank's own transaction page", 'https://bank.example.com/tx/123'],
  ])('%s is no hash attempt and stays accepted', (_case, raw) => {
    expect(txHashOrRefuse(raw)).toBeNull()
  })

  it('a valid hash, bare or in a link, is returned normalised', () => {
    expect(txHashOrRefuse(`https://etherscan.io/tx/0x${'A'.repeat(64)}`)).toBe(real)
    expect(txHashOrRefuse(`https://tronscan.org/#/transaction/${'A'.repeat(64)}`)).toBe(
      'a'.repeat(64),
    )
  })
})

describe('normalizeEthAddress — how the observed sender is stored', () => {
  it('lowercases a valid address', () => {
    expect(normalizeEthAddress('0xAbC1230000000000000000000000000000000DEF')).toBe(
      '0xabc1230000000000000000000000000000000def',
    )
  })

  it('returns null for malformed / missing input', () => {
    expect(normalizeEthAddress('0x123')).toBeNull()
    expect(normalizeEthAddress('not-an-address')).toBeNull()
    expect(normalizeEthAddress(null)).toBeNull()
  })
})

describe('consumeTxHash / findConsumedTxHash — registry plumbing', () => {
  function makeTx(previousRow: { releasedAt: Date | null } | undefined = undefined) {
    const returning = vi.fn().mockResolvedValue([{ id: 'inserted-row' }])
    const values = vi.fn(() => ({ returning }))
    const insert = vi.fn(() => ({ values }))
    // MED-J/MED-O (rounds 5-6) + LOW (round 7): after the INSERT,
    // `consumeTxHash` reads the row immediately PRECEDING ours to decide
    // whether this claim follows an ADMIN release. The read runs after the
    // insert on purpose — see the MED-O note in the source.
    const limit = vi.fn().mockResolvedValue(previousRow ? [previousRow] : [])
    const select = vi.fn(() => ({
      from: () => ({ where: () => ({ orderBy: () => ({ limit }) }) }),
    }))
    return {
      handle: { insert, select } as unknown as DrizzleTx,
      insert,
      values,
      select,
    }
  }

  it('inserts the NORMALISED hash so case cannot bypass the unique index', async () => {
    const { handle, values } = makeTx()
    await consumeTxHash(handle, {
      txHash: '0x' + 'A'.repeat(64),
      purpose: 'PAYOUT',
      referenceId: 'ref-1',
      consumedByUserId: 'user-1',
    })
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ txHash: '0x' + 'a'.repeat(64), purpose: 'PAYOUT' }),
    )
  })

  it('HIGH-1: a LINK is claimed under its bare hash (no unregistered credit)', async () => {
    const { handle, values } = makeTx()
    await consumeTxHash(handle, {
      txHash: `https://etherscan.io/tx/${'0x' + 'A'.repeat(64)}`,
      purpose: 'PAYOUT',
      referenceId: 'ref-link',
      consumedByUserId: 'user-1',
    })
    // Before the fix this inserted NOTHING — the credit went through unclaimed.
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ txHash: '0x' + 'a'.repeat(64) }))
  })

  it('no-ops for synthetic markers (no row, no collision)', async () => {
    const { handle, insert } = makeTx()
    await consumeTxHash(handle, {
      txHash: '0xMANUAL' + 'c'.repeat(52),
      purpose: 'PAYOUT',
      referenceId: 'ref-2',
      consumedByUserId: 'user-1',
    })
    expect(insert).not.toHaveBeenCalled()
  })

  it('MED-J: reports a claim that follows an ADMIN release', async () => {
    const { handle } = makeTx({ releasedAt: new Date('2026-07-27T00:00:00Z') })
    const result = await consumeTxHash(handle, {
      txHash: '0x' + 'a'.repeat(64),
      purpose: 'COMPANY_DEPOSIT',
      referenceId: 'ref-1',
      consumedByUserId: 'user-1',
    })
    // Legitimate (that is what a release is FOR) — but the caller must record
    // the second half of the "released → spent again" pair.
    expect(result).toEqual({ claimed: true, reclaimedAfterRelease: true })
  })

  it('a first-time claim is not reported as a re-claim', async () => {
    const { handle } = makeTx(undefined)
    const result = await consumeTxHash(handle, {
      txHash: '0x' + 'b'.repeat(64),
      purpose: 'PAYOUT',
      referenceId: 'ref-2',
      consumedByUserId: 'user-1',
    })
    expect(result).toEqual({ claimed: true, reclaimedAfterRelease: false })
  })

  describe('an income on a transfer that is already claimed (owner decision 2026-12-27)', () => {
    /** The partial unique index as a double: DO NOTHING returns no row, a plain insert raises. */
    function heldBy(purpose: string) {
      const dup = Object.assign(new Error('dup'), { code: '23505' })
      const plain = vi.fn().mockRejectedValue(dup)
      const lock = vi.fn().mockResolvedValue([{ purpose }])
      const tried = vi.fn().mockResolvedValue([])
      const limit = vi.fn().mockResolvedValue([])
      const select = vi.fn((_columns: unknown) => ({
        from: () => ({ where: () => ({ for: lock, orderBy: () => ({ limit }) }) }),
      }))
      const handle = {
        insert: () => ({
          values: () => ({
            returning: plain,
            onConflictDoNothing: () => ({ returning: tried }),
          }),
        }),
        select,
      } as unknown as DrizzleTx
      const claim = (as: 'ADMIN_INCOME' | 'SALARY' | 'PAYOUT' | 'COMPANY_DEPOSIT') =>
        consumeTxHash(handle, {
          txHash: '0x' + 'b'.repeat(64),
          purpose: as,
          referenceId: 'ref-2',
          consumedByUserId: 'user-1',
        })
      return { claim, plain, lock, tried, select, dup }
    }

    it('an income claims nothing when another income holds it', async () => {
      const h = heldBy('ADMIN_INCOME')
      await expect(h.claim('ADMIN_INCOME')).resolves.toEqual({
        claimed: false,
        reclaimedAfterRelease: false,
      })
      expect(h.lock).toHaveBeenCalledExactlyOnceWith('share')
      expect(h.tried).toHaveBeenCalledExactlyOnceWith({ id: consumedTxHashes.id })
      expect(h.select).toHaveBeenCalledExactlyOnceWith({ purpose: consumedTxHashes.purpose })
      expect(h.plain).not.toHaveBeenCalled()
    })

    it('an income claims a transfer whose holder was released in between', async () => {
      const h = heldBy('PAYOUT')
      h.lock.mockResolvedValue([])
      h.plain.mockResolvedValue([{ id: 'claim-1' }])
      await expect(h.claim('ADMIN_INCOME')).resolves.toEqual({
        claimed: true,
        reclaimedAfterRelease: false,
      })
      expect(h.plain).toHaveBeenCalledExactlyOnceWith({ id: consumedTxHashes.id })
    })

    it.each(['PAYOUT', 'SALARY', 'COMPANY_DEPOSIT'])(
      'an income meets the unique index when a %s holds it',
      async (purpose) => {
        const h = heldBy(purpose)
        await expect(h.claim('ADMIN_INCOME')).rejects.toBe(h.dup)
      },
    )

    it.each(['PAYOUT', 'SALARY', 'COMPANY_DEPOSIT'] as const)(
      'a %s meets the unique index when an income holds it',
      async (purpose) => {
        const h = heldBy('ADMIN_INCOME')
        await expect(h.claim(purpose)).rejects.toBe(h.dup)
        expect(h.lock).not.toHaveBeenCalled()
      },
    )
  })

  it('findConsumedTxHash normalises before looking up, and skips markers', async () => {
    const findFirst = vi.fn().mockResolvedValue({ purpose: 'COMPANY_DEPOSIT' })
    const db = { query: { consumedTxHashes: { findFirst } } } as unknown as Pick<DrizzleTx, 'query'>

    await expect(findConsumedTxHash(db, '0x' + 'A'.repeat(64))).resolves.toEqual({
      purpose: 'COMPANY_DEPOSIT',
    })
    expect(findFirst).toHaveBeenCalledOnce()

    findFirst.mockClear()
    await expect(findConsumedTxHash(db, '0xSIM' + 'b'.repeat(56))).resolves.toBeNull()
    expect(findFirst).not.toHaveBeenCalled()
  })
})

describe('settlementConsumesTransfer — which settlement spends its transfer', () => {
  it('ADMIN_INCOME always consumes (OD-HASH: personal incomes claim too after S2)', () => {
    expect(settlementConsumesTransfer({ kind: 'ADMIN_INCOME' })).toBe(true)
  })

  it('PAYOUT consumes only with a real on-chain hash', () => {
    expect(settlementConsumesTransfer({ kind: 'PAYOUT', hasRealTxHash: true })).toBe(true)
    expect(settlementConsumesTransfer({ kind: 'PAYOUT', hasRealTxHash: false })).toBe(false)
  })

  it('COMPANY_DEPOSIT consumes only once credited', () => {
    expect(settlementConsumesTransfer({ kind: 'COMPANY_DEPOSIT', credited: true })).toBe(true)
    expect(settlementConsumesTransfer({ kind: 'COMPANY_DEPOSIT', credited: false })).toBe(false)
  })
})

describe('one transfer, one key', () => {
  const hex = 'a'.repeat(64)

  // Payouts and typed hashes read with extractOnChainTxHash, incomes and salary links with
  // normalizeOnChainTxHash. A payout may refuse a link, but it never claims it under another key.
  it.each([
    ['a bare hash', `0x${hex}`, `0x${hex}`, `0x${hex}`],
    ['an Etherscan link', `https://etherscan.io/tx/0x${hex.toUpperCase()}`, `0x${hex}`, `0x${hex}`],
    ['a Tronscan link', `https://tronscan.org/#/transaction/${hex}`, hex, null],
    ['a Tronscan link with 0x', `https://tronscan.org/#/transaction/0x${hex}`, hex, null],
  ])('%s', (_case, raw, incomeKey, payoutKey) => {
    expect(normalizeOnChainTxHash(raw)).toBe(incomeKey)
    expect(extractOnChainTxHash(raw)).toBe(payoutKey)
  })

  it('a link that names two transfers is refused in its own words', () => {
    const raw = `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/0x${hex}`
    expect(() => txHashOrRefuse(raw)).toThrow(
      expect.objectContaining({
        status: 400,
        response: expect.objectContaining({ code: 'FINANCE_TX_LINK_TWO_TRANSFERS' }),
      }),
    )
    expect(txHashRefusal('0xabc').getResponse()).toMatchObject({ code: 'FINANCE_TX_HASH_INVALID' })
    expect(txHashRefusal('0xabc', 'FINANCE_ETHEREUM_TX_HASH_INVALID').getResponse()).toMatchObject({
      code: 'FINANCE_ETHEREUM_TX_HASH_INVALID',
    })
  })
})
