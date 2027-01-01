import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadCatalog } from '@/test/i18n'
import { transferUrl, txHashError, txLinkError, useCheckedError } from './tx-hash'

const HEX = 'ab'.repeat(32)
const HASH = `0x${HEX}`
const ADDRESS = `0x${'c'.repeat(40)}`
const TEXT =
  'Некоректний хеш транзакції — потрібне посилання на Etherscan або 0x і 64 шістнадцяткові символи'
const LINK_TEXT = 'Вкажіть повне посилання на транзакцію, наприклад https://etherscan.io/tx/0x…'

beforeEach(() => loadCatalog('uk'))

describe('txHashError', () => {
  it.each([
    ['a bare hash', HASH],
    ['an upper-case hash', `0x${HEX.toUpperCase()}`],
    ['a hash with spaces around it', `  ${HASH}\n`],
    ['an explorer link', `https://etherscan.io/tx/${HASH}`],
    ['nothing', ''],
    ['only spaces', '   '],
  ])('accepts %s', (_name, value) => {
    expect(txHashError(value)).toBeNull()
  })

  it.each([
    ['63 hex characters', HASH.slice(0, -1)],
    ['65 hex characters', `${HASH}a`],
    ['a hash without 0x', HEX],
    ['a short value', '0xabc'],
    ['a text', 'paid yesterday'],
    ['a link without a hash', 'https://etherscan.io/tx/'],
    ['a TRON transaction link', `https://tronscan.org/#/transaction/${HEX}`],
    ['a TRON transaction link over http with 0x', `http://tronscan.org/#/transaction/${HASH}`],
  ])('refuses %s', (_name, value) => {
    expect(txHashError(value)).toBe(TEXT)
  })
})

describe('txLinkError', () => {
  it.each([
    ['no link', null],
    ['nothing', ''],
    ['only spaces', '   '],
    ['a transaction link', `https://etherscan.io/tx/${HASH}`],
    ['a transaction link with an upper-case scheme', `HTTPS://etherscan.io/tx/${HASH}`],
    ['an address page', `https://etherscan.io/address/${ADDRESS}`],
    ['a token page', `https://etherscan.io/token/${ADDRESS}`],
    ['a TRON transaction link, which has no 0x', `https://tronscan.org/#/transaction/${HEX}`],
    ["a bank's own link with /tx/ in it", 'https://bank.example.com/tx/123'],
    ['a page whose name only starts with tx', 'https://etherscan.io/txs?block=1'],
    ['a plain link', 'https://drive.example.com/receipt'],
  ])('accepts %s', (_name, value) => {
    expect(txLinkError(value)).toBeNull()
  })

  it.each([
    // The API stores an https link only, so a whole hash is not enough here.
    ['a bare hash', HASH],
    ['a bare upper-case hash', `0X${HEX.toUpperCase()}`],
    ['a transaction link without a scheme', `etherscan.io/tx/${HASH}`],
    ['a transaction link over http', `http://etherscan.io/tx/${HASH}`],
    ['a hash in front of a link', `${HASH} https://etherscan.io`],
    ['a bare TRON hash', HEX],
    ['a TRON transaction link with a short hash', 'https://tronscan.org/#/transaction/abc123'],
    ['a host in front of a backslash', `https://evil.example\\@tronscan.org/#/transaction/${HEX}`],
    ['a dot after the host', `https://tronscan.org./#/transaction/${HEX}`],
    ['a bare short hash', '0xabc'],
    ['a bare short hash with spaces and 0X', '  0Xabc'],
    ['a short hash in a transaction link', 'https://etherscan.io/tx/0xabc'],
    ['a hash one character short', `https://etherscan.io/tx/${HASH.slice(0, -1)}`],
    ['a hash one character long', `https://etherscan.io/tx/${HASH}a`],
    ['a transaction link without a hash', 'https://etherscan.io/tx/'],
    ['a transaction link that ends at tx', 'https://etherscan.io/tx'],
    ['a transaction link with a query only', 'https://etherscan.io/tx?a=1'],
    ['a transaction link with a fragment only', 'https://etherscan.io/TX#logs'],
    ['a hash without 0x in a transaction link', `https://etherscan.io/tx/${HEX}`],
    ['a short hash in a link of another explorer', 'https://blockscout.com/eth/tx/0xabc'],
    ['a short hash in a link of an unknown site', 'https://explorer.example.com/TX/0Xabc'],
    ['a cut hash in a search link', `https://etherscan.io/search?q=0x${'A'.repeat(41)}`],
  ])('refuses %s', (_name, value) => {
    expect(txLinkError(value)).toBe(LINK_TEXT)
  })

  it('says that a link names two transfers, in a link field and in a hash field', () => {
    const text = 'Посилання вказує на два перекази — вставте посилання лише на один'
    const two = `https://tronscan.org/#/transaction/${HEX}?x=${'c'.repeat(64)}`
    expect(txLinkError(two)).toBe(text)
    expect(txHashError(two)).toBe(text)
    expect(txHashError(`https://etherscan.io/?x=0x${'c'.repeat(64)}#/tx/${HASH}`)).toBe(text)
  })

  it.each(['javascript:alert(1)', 'http://drive.example.com/receipt', 'receipt'])(
    'names the format of any other link the API refuses: %s',
    (value) => {
      expect(txLinkError(value)).toBe('Введіть повне посилання, яке починається з https://')
    },
  )
})

describe('transferUrl', () => {
  it.each([
    ['the Etherscan page without a link', HASH, null, `https://etherscan.io/tx/${HASH}`],
    ['the Tronscan page without a link', HEX, null, `https://tronscan.org/#/transaction/${HEX}`],
    [
      'the link that names the hash',
      HASH,
      `https://bscscan.com/tx/${HASH}`,
      `https://bscscan.com/tx/${HASH}`,
    ],
    [
      'the link of a hash in another case',
      `0x${HEX.toUpperCase()}`,
      `https://bscscan.com/tx/${HASH}`,
      `https://bscscan.com/tx/${HASH}`,
    ],
    [
      'its own page if the link names another hash',
      HASH,
      `https://bscscan.com/tx/0x${'c'.repeat(64)}`,
      `https://etherscan.io/tx/${HASH}`,
    ],
    [
      'its own page if the link is not of an explorer',
      HASH,
      `https://files.example.com/${HASH}`,
      `https://etherscan.io/tx/${HASH}`,
    ],
  ])('opens %s', (_name, hash, link, url) => {
    expect(transferUrl(hash, link)).toBe(url)
  })
})

describe('txLinkError where only an explorer link is taken', () => {
  it.each([
    ['a file', 'https://drive.google.com/file/d/1'],
    ['a hash in a link of another site', 'https://example.com/tx/0xabc'],
    ['upper case', 'HTTPS://EXAMPLE.COM/1'],
    ['the first letter after the scheme', 'https://e'],
  ])('names the wrong site: %s', (_name, value) => {
    expect(txLinkError(value, true)).toMatch(/Посилання має вести на etherscan.io/)
    expect(txLinkError(value)).not.toEqual(
      expect.stringMatching(/Посилання має вести на etherscan.io/),
    )
  })

  it.each([
    'https:etherscan.io/tx/1',
    'https:/etherscan.io/tx/1',
    'https:/drive.example.com',
    'https://',
  ])('asks for a full link, not for another site, while the start is not complete: %s', (value) => {
    expect(txLinkError(value, true)).toMatch(
      /^(Введіть повне посилання, яке починається з https|Вкажіть повне посилання на транзакцію)/,
    )
  })

  it('leaves everything else to the rules of a link', () => {
    expect(txLinkError(`https://etherscan.io/tx/${HASH}`, true)).toBeNull()
    expect(txLinkError(`https://tronscan.org/#/transaction/${HEX}`, true)).toBeNull()
    expect(txLinkError('', true)).toBeNull()
    expect(txLinkError(null, true)).toBeNull()
    expect(txLinkError(HASH, true)).toBe(LINK_TEXT)
    expect(txLinkError(`${HASH} https://etherscan.io`, true)).toBe(LINK_TEXT)
    expect(txLinkError(`http://etherscan.io/tx/${HASH}`, true)).toBe(LINK_TEXT)
    expect(txLinkError('https://etherscan.io/tx/0xabc', true)).toBe(LINK_TEXT)
  })
})

describe('useCheckedError', () => {
  function render() {
    return renderHook(({ value }) => useCheckedError(value, txHashError), {
      initialProps: { value: '0xabc' },
    })
  }

  it('says nothing until the value is checked, then shows the error of that value only', () => {
    const { result, rerender } = render()
    expect(result.current.error).toBeNull()

    act(() => {
      expect(result.current.check()).toBe(TEXT)
    })
    expect(result.current.error).toBe(TEXT)

    rerender({ value: '0xabcd' })
    expect(result.current.error).toBeNull()
  })

  it('reports no error for a valid value', () => {
    const { result, rerender } = render()
    rerender({ value: HASH })
    act(() => {
      expect(result.current.check()).toBeNull()
    })
    expect(result.current.error).toBeNull()
  })
})
