import { describe, expect, it, vi } from 'vitest'
import { normalizeUnicode, unicodeNormalizer } from './normalize-unicode'

const FORMS = ['NFC', 'NFD', 'NFKC', 'NFKD'] as const

/** xorshift32: the same texts on every run, so a failure can be repeated. */
function random(seed: number): (below: number) => number {
  let x = seed
  return (below) => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) % below
  }
}

const allCharacters = Array.from({ length: 0x110000 }, (_, c) => String.fromCodePoint(c))
const marks = allCharacters.filter((ch) => /\p{M}/u.test(ch))

describe('normalizeUnicode', () => {
  // 200,000 characters: the largest resume text a request may carry (`RESUME_LIMITS.extractionRawChars`)
  it.each([
    ['marks of two classes', '\u0301\u0323'],
    ['marks of the highest and the lowest class', '\u0345\u0334'],
    // U+FF9E is a letter that becomes a mark in NFKC
    ['a halfwidth sound mark and a mark', '\uFF9E\u0301'],
    // U+0344 is one mark that decomposes into two
    ['a mark that decomposes', '\u0344\u0323'],
  ])('is not quadratic on a long run of %s', { timeout: 120_000 }, (_, pair) => {
    const start = performance.now()
    const result = normalizeUnicode(`a${pair.repeat(100_000)}`, 'NFKC')
    expect(performance.now() - start).toBeLessThan(3000)
    expect(result.length).toBeGreaterThan(199_000)
  })

  it('answers exactly as the native call on every form', { timeout: 60_000 }, () => {
    expect(marks.length).toBeGreaterThan(2000)
    const others = [
      ...'aeouAZ09 .@-éệｶﾞﾟำﬁ™´가각😀',
      '\u200B',
      '\uD83D', // half of a surrogate pair
    ]
    const below = random(20261223)
    const pick = (list: readonly string[]) => list[below(list.length)] ?? ''
    for (let i = 0; i < 600; i++) {
      // a few marks repeated, or any: marks of one class keep their order, a mark of class 0 is a wall
      const pool = i % 2 === 0 ? marks : Array.from({ length: 5 }, () => pick(marks))
      let text = ''
      for (let part = 0; part < 3; part++) {
        for (let k = below(4); k > 0; k--) text += pick(others)
        for (let k = below(3) === 0 ? 500 + below(700) : below(90); k > 0; k--)
          text += pick(below(25) === 0 ? ['ﾞ', 'ﾟ'] : pool)
      }
      const differs = FORMS.filter((form) => normalizeUnicode(text, form) !== text.normalize(form))
      expect(differs, `round ${i}`).toEqual([])
    }
  })

  it('knows every character that a mark can move over', () => {
    // U+0345 has the highest class, so every character of another class but 0 moves in front of it
    const missed = allCharacters.filter(
      (ch) =>
        !/[\p{M}\uFF9E\uFF9F]/u.test(ch) && !`\u0345${ch}`.normalize('NFKD').startsWith('\u0345'),
    )
    expect(missed).toEqual([])
  })

  it('answers the same for a short text with and without the search for a long run', () => {
    // one character can give up to three marks, so 30 of them can give a run of up to 90
    const several = marks.filter((ch) => [...ch.normalize('NFKD')].length > 1)
    expect(several).toContain('\u0344')
    const below = random(344)
    // '.' composes with no mark; with 31 of them in front the same text takes the long way
    const front = '.'.repeat(31)
    for (let i = 0; i < 4000; i++) {
      const pool = [several, marks, ['a', '\u0344', '\u0323', '\u0301', '\u0345', 'ﾞ']][i % 3] ?? []
      const length = i % 2 === 0 ? 28 + below(6) : 1 + below(30)
      let text = ''
      while (text.length < length) text += pool[below(pool.length)] ?? ''
      const differs = FORMS.filter((form) => {
        const short = normalizeUnicode(text, form)
        return (
          short !== text.normalize(form) || front + short !== normalizeUnicode(front + text, form)
        )
      })
      expect(differs, `round ${i}`).toEqual([])
    }
  })

  it('searches for a long run only in a text that can hold one', () => {
    const replace = vi.spyOn(String.prototype, 'replace')
    normalizeUnicode('\u0301'.repeat(30), 'NFC')
    const short = replace.mock.calls.length
    normalizeUnicode('\u0301'.repeat(31), 'NFC')
    const long = replace.mock.calls.length
    replace.mockRestore()
    expect([short, long]).toEqual([0, 1])
  })

  it('gives the parts of one text as the native call gives them', () => {
    const below = random(31)
    for (let i = 0; i < 300; i++) {
      const parts = Array.from({ length: 4 }, () => {
        let part = 'a'
        for (let k = below(80); k > 0; k--) part += marks[below(marks.length)] ?? ''
        return part
      })
      const differs = FORMS.filter((form) => {
        const normalize = unicodeNormalizer(parts.join(''), form)
        return parts.some((part) => normalize(part) !== part.normalize(form))
      })
      expect(differs, `round ${i}`).toEqual([])
    }
  })
})
