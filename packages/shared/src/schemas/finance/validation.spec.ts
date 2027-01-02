/**
 * validation.spec.ts — pins for the pure validation helpers that live in
 * `./validation` (split out of the old single-file `schemas/finance.ts`).
 *
 * Every expected value below is a hand-written literal taken from the contract
 * the helper documents (the https-only receipt rule, the explorer allowlist,
 * the `zod.<CODE>` keys) — never recomputed with the helper's own logic.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  extractOnChainTxHash,
  extractTransferHash,
  extractTypedTxHash,
  isExplorerUrl,
  looksLikeMalformedTxHash,
  mandatoryReceiptRefine,
  namesTwoTransfers,
  receiptFields,
  receiptXorMessage,
  salaryPaidAmountDeviation,
} from './validation'

type Issue = { code?: string; message?: string; path?: unknown }

function collect(): { ctx: z.RefinementCtx; issues: Issue[] } {
  const issues: Issue[] = []
  const ctx = { addIssue: (i: Issue) => void issues.push(i) } as unknown as z.RefinementCtx
  return { ctx, issues }
}

const UUID = 'a0000000-0000-4000-8000-000000000001'
const HASH = `0x${'ab12'.repeat(16)}`

describe('receiptFields.receiptExternalUrl — https-only write-side rule', () => {
  const field = receiptFields.receiptExternalUrl

  it('accepts an https link, any scheme casing, null and undefined', () => {
    expect(field.safeParse('https://example.com/r/1').success).toBe(true)
    expect(field.safeParse('HTTPS://example.com/r/1').success).toBe(true)
    expect(field.safeParse(null).success).toBe(true)
    expect(field.safeParse(undefined).success).toBe(true)
  })

  it.each(['http://example.com/r/1', 'example.com/r/1'])('rejects %s with a code', (link) => {
    const r = field.safeParse(link)
    expect(r.success).toBe(false)
    expect(r.error?.issues[0]?.message).toBe('zod.LINK_FORMAT')
  })

  it('rejects an http link that merely CONTAINS an https url later (the scheme must be at the start)', () => {
    expect(field.safeParse('http://example.com/?next=https://evil.example/').success).toBe(false)
  })

  it.each([
    'https://example.com',
    'https://example.com?a=b c',
    'https://example.com#a b',
    'https://example.com/a b?c=d e',
  ])('accepts %s: a space after the host is fine', (link) => {
    expect(field.parse(link)).toBe(link)
  })

  it('drops the whitespace around a link', () => {
    expect(field.parse(' \n https://example.com/r/1 ')).toBe('https://example.com/r/1')
  })

  describe('in a browser that accepts a space in the host', () => {
    afterEach(() => vi.unstubAllGlobals())

    it.each(['https://exa mple.com/x', 'https://example.com x', 'https:// example.com/x'])(
      'refuses %s with a code',
      (link) => {
        vi.stubGlobal('URL', { canParse: () => true })
        // The parser alone lets it through, as in Chromium.
        expect(z.string().url().safeParse(link).success).toBe(true)
        const r = field.safeParse(link)
        expect(r.error?.issues.map((i) => i.message)).toEqual(['zod.LINK_FORMAT'])
      },
    )
  })
})

describe('receiptXorMessage', () => {
  it('is the exact message + path the XOR refine reports', () => {
    expect(receiptXorMessage).toEqual({
      message: 'zod.RECEIPT_BOTH_NOT_ALLOWED',
      path: ['receiptExternalUrl'],
    })
  })
})

describe('isExplorerUrl — authority parsing', () => {
  it('accepts a bare userinfo prefix, user:pass userinfo and an explicit port on an allowlisted host', () => {
    expect(isExplorerUrl('https://@etherscan.io/tx/1')).toBe(true)
    expect(isExplorerUrl('https://user@etherscan.io/tx/1')).toBe(true)
    expect(isExplorerUrl('https://user:pw@etherscan.io/tx/1')).toBe(true)
    expect(isExplorerUrl('https://etherscan.io:443/tx/1')).toBe(true)
    expect(isExplorerUrl('https://user@etherscan.io:443/tx/1')).toBe(true)
  })

  it('accepts a query-only or fragment-only remainder (something after the host)', () => {
    expect(isExplorerUrl('https://etherscan.io?tx=1')).toBe(true)
    expect(isExplorerUrl('https://etherscan.io#tx')).toBe(true)
  })

  it('strips ONLY a leading www. — a www. in the middle of the host is a different host', () => {
    expect(isExplorerUrl('https://www.etherscan.io/tx/1')).toBe(true)
    expect(isExplorerUrl('https://etherscan.www.io/tx/1')).toBe(false)
    expect(isExplorerUrl('https://www.www.etherscan.io/tx/1')).toBe(false)
  })

  it('requires the string to START with https:// and to be a single line', () => {
    expect(isExplorerUrl('xhttps://etherscan.io/tx/1')).toBe(false)
    expect(isExplorerUrl(' https://etherscan.io/tx/1')).toBe(false)
    expect(isExplorerUrl('https://etherscan.io/tx/1\nanother line')).toBe(false)
  })

  it('rejects a userinfo that names an allowlisted host but really points elsewhere', () => {
    expect(isExplorerUrl('https://etherscan.io@evil.example/tx/1')).toBe(false)
    expect(isExplorerUrl('https://evil.example:80@evil.example/tx/1')).toBe(false)
  })

  it.each(['etherscan.io', 'tronscan.org'])(
    'takes a link for a page of %s only when a browser opens that host',
    (host) => {
      const hash = 'a'.repeat(64)
      const links = [
        `https://${host}/tx/${hash}`,
        `https://www.${host}:443/tx/${hash}`,
        `https://a:b@c@${host}/tx/${hash}`,
        `https://evil.example\\@${host}/tx/${hash}`,
        `https://evil.example\\\\@${host}/tx/${hash}`,
        `https://evil.example/@${host}/tx/${hash}`,
        `https://${host}:x@evil.example/tx/${hash}`,
        `https://${host}:443@evil.example/tx/${hash}`,
        `https://${host}\\@evil.example/tx/${hash}`,
        `https://${host}.evil.example/tx/${hash}`,
      ]
      const opened = links.map((link) => new URL(link).hostname.replace('www.', '') === host)
      // The next to last one opens the explorer, but nobody spells its page like that.
      opened[8] = false
      expect(links.map(isExplorerUrl)).toEqual(opened)
      expect(opened.filter(Boolean)).toHaveLength(3)
    },
  )

  it('reads no Tron hash from a link that a browser opens on another host', () => {
    const hash = 'a'.repeat(64)
    for (const start of [
      'evil.example\\@tronscan.org',
      'evil.example/@tronscan.org',
      'tronscan.org:x@evil.example',
      'tronscan.org:443@evil.example',
      'tronscan.org.evil.example',
    ]) {
      expect(extractTransferHash(`https://${start}/#/transaction/${hash}`)).toBeNull()
    }
    expect(extractTransferHash(`https://a:b@c@tronscan.org:443/#/transaction/${hash}`)).toBe(hash)
  })

  it('refuses a host spelled so that only a browser reads it, and one no browser opens', () => {
    expect(isExplorerUrl('https://tron%73can.org/#/transaction/1')).toBe(false)
    expect(isExplorerUrl('https://\uFF45therscan.io/tx/1')).toBe(false)
    expect(isExplorerUrl('https://etherscan.io:99999/tx/1')).toBe(false)
  })
})

describe('mandatoryReceiptRefine — issue shape', () => {
  const refine = mandatoryReceiptRefine(
    (d: { receiptExternalUrl?: string; receiptDocumentId?: string; cur?: string }) => d.cur,
  )

  it('reports a missing receipt as a custom issue on receiptExternalUrl', () => {
    const { ctx, issues } = collect()
    refine({ cur: 'USD' }, ctx)
    expect(issues).toEqual([
      { code: 'custom', message: 'zod.RECEIPT_REQUIRED', path: ['receiptExternalUrl'] },
    ])
  })

  it('reports a forbidden file on a USDT row on the receiptDocumentId path', () => {
    const { ctx, issues } = collect()
    refine({ receiptDocumentId: UUID, cur: 'USDT' }, ctx)
    expect(issues).toEqual([
      { code: 'custom', message: 'zod.RECEIPT_USDT_LINK_ONLY', path: ['receiptDocumentId'] },
    ])
  })

  it('reports both-present on the receiptDocumentId path (the doc id is checked first)', () => {
    const { ctx, issues } = collect()
    refine({ receiptDocumentId: UUID, receiptExternalUrl: 'https://e.example/x', cur: 'USD' }, ctx)
    expect(issues).toEqual([
      { code: 'custom', message: 'zod.RECEIPT_BOTH_NOT_ALLOWED', path: ['receiptDocumentId'] },
    ])
  })

  it('adds nothing when the receipt is valid for the effective currency', () => {
    const { ctx, issues } = collect()
    refine({ receiptExternalUrl: 'https://etherscan.io/tx/1', cur: 'USDT' }, ctx)
    refine({ receiptDocumentId: UUID, cur: 'USD' }, ctx)
    expect(issues).toEqual([])
  })
})

describe('extractOnChainTxHash', () => {
  it('lowercases a hash and finds it inside an explorer link', () => {
    expect(extractOnChainTxHash(HASH.toUpperCase().replace('0X', '0x'))).toBe(HASH)
    expect(extractOnChainTxHash(`https://etherscan.io/tx/${HASH}`)).toBe(HASH)
  })

  it('returns null for null, undefined, empty and non-hash input', () => {
    expect(extractOnChainTxHash(null)).toBeNull()
    expect(extractOnChainTxHash(undefined)).toBeNull()
    expect(extractOnChainTxHash('')).toBeNull()
    expect(extractOnChainTxHash('0xSIM1234')).toBeNull()
  })

  it('refuses a hex run longer than 64 characters instead of cutting it', () => {
    expect(extractOnChainTxHash(`${HASH}a`)).toBeNull()
    expect(extractOnChainTxHash(`${HASH}F`)).toBeNull()
    expect(extractOnChainTxHash(`${HASH}0`)).toBeNull()
    expect(extractOnChainTxHash(`https://etherscan.io/tx/${HASH}ab`)).toBeNull()
    expect(extractOnChainTxHash(`${HASH}${HASH.slice(2)}`)).toBeNull()
  })

  it('refuses a run shorter than 64 characters', () => {
    expect(extractOnChainTxHash(HASH.slice(0, -1))).toBeNull()
  })

  it('refuses a hash glued to a preceding hex run', () => {
    expect(extractOnChainTxHash(`a${HASH}`)).toBeNull()
    expect(extractOnChainTxHash(`F${HASH}`)).toBeNull()
    expect(extractOnChainTxHash(`9${HASH}`)).toBeNull()
    expect(extractOnChainTxHash(`https://etherscan.io/tx/12${HASH}`)).toBeNull()
    // Two hashes glued together: neither half may be picked.
    expect(extractOnChainTxHash(`${HASH}${HASH}`)).toBeNull()
  })

  it.each(['/', '?a=1', '#eventlog', ' ', '\n', '\t', '%20', '&x=1', ')', ''])(
    'reads a bare hash and a link followed by %j',
    (tail) => {
      expect(extractOnChainTxHash(`${HASH}${tail}`)).toBe(HASH)
      expect(extractOnChainTxHash(`https://etherscan.io/tx/${HASH}${tail}`)).toBe(HASH)
    },
  )

  it.each([' ', '\n', '/', '=', 'tx', 'hash:', '0x'])('reads a hash preceded by %j', (head) => {
    expect(extractOnChainTxHash(`${head}${HASH}`)).toBe(HASH)
  })

  it('reads a hash after a percent-escape, whose last character is a hex digit', () => {
    expect(extractOnChainTxHash(`https://x.io/?u=etherscan.io%2Ftx%2F${HASH}`)).toBe(HASH)
    expect(extractOnChainTxHash(`%3d${HASH}`)).toBe(HASH)
  })

  it('reads any letter case, the 0X prefix included', () => {
    expect(extractOnChainTxHash(HASH.toUpperCase())).toBe(HASH)
    expect(extractOnChainTxHash(`HTTPS://ETHERSCAN.IO/TX/${HASH.toUpperCase()}`)).toBe(HASH)
  })
})

describe('extractTransferHash', () => {
  const HEX = 'ab'.repeat(32)

  it.each([
    ['the hash page', `https://tronscan.org/#/transaction/${HEX}`],
    ['a page without the fragment', `https://tronscan.org/transaction/${HEX}`],
    ['the www host', `https://www.tronscan.org/#/transaction/${HEX}`],
    ['a port and a login', `https://me@tronscan.org:443/#/transaction/${HEX}`],
    ['a query after the hash', `https://tronscan.org/#/transaction/${HEX}?lang=en`],
    ['the hash in the query', `https://tronscan.org?hash=${HEX}`],
    ['the hash right after the slash', `https://tronscan.org/${HEX}`],
    ['an escaped slash', `https://tronscan.org/?u=%23%2Ftransaction%2F${HEX}`],
    ['upper case', `HTTPS://TRONSCAN.ORG/#/TRANSACTION/${HEX.toUpperCase()}`],
    ['a 0x in front of the hash', `https://tronscan.org/#/transaction/0x${HEX}`],
    ['spaces around the link', `  https://tronscan.org/#/transaction/${HEX}  `],
    ['the bare hash', HEX],
    ['the bare hash in upper case, with spaces', ` ${HEX.toUpperCase()} `],
  ])('reads a Tron hash from %s, without 0x', (_case, raw) => {
    expect(extractTransferHash(raw)).toBe(HEX)
  })

  it.each([
    ['a longer hex run', `https://tronscan.org/#/transaction/${HEX}a`],
    ['a longer hex run in front', `https://tronscan.org/#/transaction/a${HEX}`],
    ['a shorter hash', `https://tronscan.org/#/transaction/${HEX.slice(1)}`],
    ['another host', `https://files.example.com/${HEX}`],
    ['a host that only ends like Tronscan', `https://nottronscan.org/#/transaction/${HEX}`],
    ['a host that only starts like Tronscan', `https://tronscan.org.example.com/${HEX}`],
    ['Tronscan in the path of another host', `https://example.com/https://tronscan.org/${HEX}`],
    ['a link over http', `http://tronscan.org/#/transaction/${HEX}`],
    ['a bare hash with text after it', `${HEX} paid`],
    ['a bare hash with text in front of it', `paid ${HEX}`],
    ['nothing', null],
    ['no value', undefined],
  ])('reads no hash from %s', (_case, raw) => {
    expect(extractTransferHash(raw)).toBeNull()
  })

  it.each([
    'etherscan.io',
    'optimistic.etherscan.io',
    'bscscan.com',
    'polygonscan.com',
    'arbiscan.io',
    'basescan.org',
    'snowtrace.io',
  ])('reads a hash with 0x from %s', (host) => {
    expect(isExplorerUrl(`https://${host}/tx/0x${HEX}`)).toBe(true)
    expect(extractTransferHash(`https://${host}/tx/0x${HEX.toUpperCase()}`)).toBe(`0x${HEX}`)
  })

  it('keeps a Tron hash away from the on-chain check, with 0x or without', () => {
    expect(extractOnChainTxHash(`https://tronscan.org/#/transaction/${HEX}`)).toBeNull()
    expect(extractOnChainTxHash(`https://tronscan.org/#/transaction/0x${HEX}`)).toBeNull()
    expect(extractOnChainTxHash(HEX)).toBeNull()
  })

  it('a typed hash or link must name one transfer', () => {
    expect(extractTypedTxHash(`https://tronscan.org/#/transaction/0x${HEX}`)).toBe(HEX)
    expect(extractTypedTxHash(`https://etherscan.io/tx/0x${HEX}`)).toBe(`0x${HEX}`)
    const two = `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/0x${HEX}`
    expect(extractTransferHash(two)).toBe(`0x${'b'.repeat(64)}`)
    expect(extractTypedTxHash(two)).toBeNull()
    expect(extractOnChainTxHash(two)).toBeNull()
  })

  it.each([
    'http://tronscan.org',
    'tronscan.org',
    'https://tronscan.org.',
    'https://ü@tronscan.org',
  ])('a typed %s link with 0x gives no Ethereum hash', (site) => {
    expect(extractOnChainTxHash(`${site}/#/transaction/0x${HEX}`)).toBeNull()
  })
})

describe('salaryPaidAmountDeviation — non-finite inputs are "not comparable"', () => {
  it('returns null when EITHER side is infinite or NaN, even with a finite counterpart', () => {
    expect(salaryPaidAmountDeviation(Infinity, 100)).toBeNull()
    expect(salaryPaidAmountDeviation(100, Infinity)).toBeNull()
    expect(salaryPaidAmountDeviation(NaN, 100)).toBeNull()
    expect(salaryPaidAmountDeviation(100, NaN)).toBeNull()
    expect(salaryPaidAmountDeviation(Infinity, Infinity)).toBeNull()
  })

  it('still reports a finite deviation above the threshold', () => {
    expect(salaryPaidAmountDeviation(300, 30000)).toBeCloseTo(0.99, 10)
  })
})

describe('looksLikeMalformedTxHash — a hash attempt that is no valid hash', () => {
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
    ['an explorer transaction link with a fragment only', 'https://etherscan.io/TX#logs'],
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
      'a TRON link with a second hash',
      `https://tronscan.org/#/transaction/${'a'.repeat(64)}?x=${'b'.repeat(64)}`,
    ],
    [
      'a TRON link with a second hash before the page',
      `https://tronscan.org/?x=0x${'b'.repeat(64)}#/transaction/${'a'.repeat(64)}`,
    ],
    [
      'an Ethereum link with a second hash in its path',
      `https://etherscan.io/tx/0x${'b'.repeat(64)}/../${real}`,
    ],
    [
      'an Ethereum link with a second hash before the fragment',
      `https://etherscan.io/?x=0x${'b'.repeat(64)}#/tx/${real}`,
    ],
    [
      'a link whose second hash is percent-encoded',
      `https://tronscan.org/?x=${'b'.repeat(64)}#/transaction/%61${'a'.repeat(63)}`,
    ],
    [
      'a link whose decoding breaks the plain hash and completes another',
      `https://tronscan.org/?x=%${'b'.repeat(64)}#/transaction/%61${'a'.repeat(63)}`,
    ],
    [
      'a link whose percent sign takes the start of the hash',
      `https://tronscan.org/%${'a'.repeat(64)}`,
    ],
    [
      'a tab inside the second hash',
      `https://tronscan.org/?x=${'b'.repeat(64)}#/transaction/aa\t${'a'.repeat(62)}`,
    ],
    [
      'a line break between two hashes',
      `https://tronscan.org/#/transaction/${'a'.repeat(64)}\n${'b'.repeat(64)}`,
    ],
    [
      'a link whose escapes hide the page and the hash',
      `https://tronscan.org/#/tr%61nsaction/%61${'a'.repeat(63)}`,
    ],
    [
      'a link of another site whose escapes hide the page and the hash',
      `https://blockscout.com/t%78/0x%61${'a'.repeat(63)}`,
    ],
    ['a bare hash whose 0 is escaped', '%30xabc'],
    ['a hash that an escape makes longer', `https://etherscan.io/tx/${real}%61`],
    ['a host in front of a backslash, Etherscan', `https://evil.example\\@etherscan.io/tx/${real}`],
    [
      'a host in front of a backslash, Tronscan',
      `https://evil.example\\@tronscan.org/#/transaction/${'a'.repeat(64)}`,
    ],
    ['a backslash later in the link', `https://etherscan.io\\tx/${real}`],
    // A browser opens an explorer with these, but the ledger's SQL does not read them.
    ['a Tronscan link over http with 0x', `http://tronscan.org/#/transaction/${real}`],
    ['a Tronscan link without a scheme with 0x', `tronscan.org/#/transaction/${real}`],
    ['a Tronscan link over http', `http://tronscan.org/#/transaction/${'a'.repeat(64)}`],
    ['a dot after the host, Tronscan', `https://tronscan.org./#/transaction/${'a'.repeat(64)}`],
    ['a dot after the host, Etherscan', `https://etherscan.io./?x=0x${'b'.repeat(64)}#/tx/${real}`],
    ['a dot after the host with www', `https://www.etherscan.io./tx/${real}`],
    [
      'an escape in front of the host',
      `https://a%20b@etherscan.io/?x=0x${'b'.repeat(64)}#/tx/${real}`,
    ],
    [
      'a letter outside ASCII in front of the host',
      `https://ü@tronscan.org/#/transaction/${'a'.repeat(64)}?x=${'b'.repeat(64)}`,
    ],
    ['no slashes after the scheme', `https:etherscan.io/tx/${real}`],
    ['an explorer with nothing after the host', 'https://etherscan.io'],
    ['an explorer link whose case is mixed', 'https://etherscan.io/TX/0xabc'],
    ['a short hash on an explorer outside the allow-list', 'https://blockscout.com/eth/tx/0xabc'],
    ['a mangled hash outside a /tx/ path', `https://etherscan.io/search?q=${short}`],
    ['41 hex characters, one more than an address', `https://example.com/?q=0x${'a'.repeat(41)}`],
  ])('%s is refused', (_case, raw) => {
    expect(looksLikeMalformedTxHash(raw)).toBe(true)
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
    [
      'a file link with two checksums',
      `https://files.example.com/${'a'.repeat(64)}?sig=${'b'.repeat(64)}`,
    ],
  ])('%s is no hash attempt and stays accepted', (_case, raw) => {
    expect(looksLikeMalformedTxHash(raw)).toBe(false)
  })

  it('a valid hash, bare or in a link, is not malformed', () => {
    expect(looksLikeMalformedTxHash(real)).toBe(false)
    expect(looksLikeMalformedTxHash(`https://etherscan.io/tx/${real}`)).toBe(false)
    expect(looksLikeMalformedTxHash(`https://etherscan.io/tx/0x${'A'.repeat(64)}`)).toBe(false)
    expect(looksLikeMalformedTxHash(`https://tronscan.org/#/transaction/${'a'.repeat(64)}`)).toBe(
      false,
    )
    expect(
      looksLikeMalformedTxHash(`https://tronscan.org/#%2Ftransaction%2F${'a'.repeat(64)}`),
    ).toBe(false)
  })

  it.each([
    [
      'the same hash twice',
      `https://tronscan.org/#/transaction/${'a'.repeat(64)}?tx=0x${'A'.repeat(64)}`,
    ],
    [
      'a file link with a hash and a signature',
      `https://files.example.com/${real}.pdf?sig=${'b'.repeat(64)}`,
    ],
    [
      'a file link with a signature in front of the hash',
      `https://files.example.com/?sig=${'b'.repeat(64)}&file=${real}`,
    ],
    [
      'a file link with a hash and a signature behind a space',
      ` https://files.example.com/${real}.pdf?sig=${'b'.repeat(64)}`,
    ],
    ['a link to a host with www inside its name', `https://etherscan.www.io/tx/${real}`],
    ['an Etherscan link over http', `http://etherscan.io/tx/${real}`],
    ['an Etherscan link without a scheme', `etherscan.io/tx/${real}`],
    ['a longer hex run beside the hash', `https://etherscan.io/tx/${real}?t=${'b'.repeat(65)}`],
  ])('%s stays accepted', (_case, raw) => {
    expect(extractTransferHash(raw)).not.toBeNull()
    expect(looksLikeMalformedTxHash(raw)).toBe(false)
    expect(namesTwoTransfers(raw)).toBe(false)
  })
})

describe('namesTwoTransfers', () => {
  const A = 'a'.repeat(64)
  const B = 'b'.repeat(64)

  it.each([
    ['an Etherscan link', `https://etherscan.io/?x=0x${B}#/tx/0x${A}`],
    ['a Tronscan link', ` https://tronscan.org/#/transaction/${A}?x=${B}`],
    ['a link with an escaped hash', `https://tronscan.org/?x=${B}#/transaction/%61${A.slice(1)}`],
    ['a link over http', `http://etherscan.io/tx/0x${A}?x=0x${B}`],
    ['text', `0x${A} 0x${B}`],
    ['a hash and a file link', `0x${A} https://files.example.com/0x${B}`],
  ])('%s with two hashes: yes, and it is refused', (_case, raw) => {
    expect(namesTwoTransfers(raw)).toBe(true)
    expect(looksLikeMalformedTxHash(raw)).toBe(true)
  })

  it.each([
    ['nothing', null],
    ['no value', undefined],
    ['one hash', `0x${A}`],
    ['a short hash', '0xabc'],
    ['a hash that an escape makes longer', `https://etherscan.io/tx/0x${A}%61`],
    ['two checksums and no hash we read', `https://etherscan.io/file?a=${A}&b=${B}`],
  ])('%s: no', (_case, raw) => {
    expect(namesTwoTransfers(raw)).toBe(false)
  })
})
