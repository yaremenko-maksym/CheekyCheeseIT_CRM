/**
 * The personal-data scan of the committed job-source fixtures: the `@`-token grammar, the placeholder and
 * the decode-first profile-link match. What it measures, and what it does not, is stated beside the tests
 * in `fixture-provenance.spec.ts`.
 *
 * A module and not part of that spec, because the mutation gate does not mutate spec files: there, a
 * loosened slug class, decode cap or placeholder had no mutant to kill (backlog 334). The gate excludes
 * `src/test/**` too, so do not move this file there. Only that spec imports it.
 */
const TOKEN = String.raw`(?:@|%40|%2540|&#0*64;|&#x0*40;|&commat;|\\u0040)`
const AT = String.raw`(?:\s*(?:\[at\]|\(at\))\s*)`
const DOT = String.raw`(?:\.|\s*(?:\[dot\]|\(dot\))\s*)`
const LABEL = String.raw`[A-Za-z0-9-]+`
const TOKEN_HIT = String.raw`[A-Za-z0-9._%+-]*${TOKEN}[A-Za-z0-9.-]*`
const OBFUSCATED_HIT = String.raw`[A-Za-z0-9._%+-]+${AT}${LABEL}(?:${DOT}${LABEL})*`
const HIT = new RegExp(`${TOKEN_HIT}|${OBFUSCATED_HIT}`, 'gi')
// The WHOLE placeholder, local part included: only the parser's `redacted@example.invalid`. A real
// local part on the reserved domain is NOT a placeholder: `Jane.Tan%40example.invalid` is the defect
// this scan exists to catch. (A second form, a run of x characters before `%40example.invalid`, was the
// Safelinks redaction in the deleted Arbeitnow capture; no committed file has it, so it is not accepted:
// a guard branch with no subject only widens what the scan lets through.)
export const isPlaceholder = (hit: string) => /^redacted@example\.invalid$/i.test(hit)

export function hitsOf(text: string): string[] {
  const hits = (text.match(HIT) ?? []).map((h) => h.replace(/\s+/g, ' ').replace(/[.-]+$/, ''))
  return [...new Set(hits)].sort()
}

// A personal LinkedIn profile link: `linkedin.com/in/<slug>` AFTER the delimiters are decoded. The
// earlier misses (`%40` for the at-sign, `&#x2F;` for the slash) were always an ENCODING of a delimiter,
// so this does not list slash spellings: it decodes entities (numeric with any padding, and the named
// ones), percent-escapes (as UTF-8 where they form it), `\uXXXX`, `\xXX` and JSON's `\/`, repeatedly
// (double-escaping occurs in this corpus), and then matches the plain text. A slug that is only x
// characters is the redaction.
//
// DECODE CEILING: at most DECODE_ROUNDS = 4 layers are peeled; a fifth is not seen (pinned by a test).
// A numeric entity WITHOUT a semicolon is read as an ASCII character, taking at most two hex or three
// decimal digits, because a slug may start with a hex digit (`&#x2Fbob`). The bound is the whole story:
// a slug that starts with a DIGIT directly after an unterminated decimal entity is misread (`&#47123` is
// taken as code point 471, where a browser would read all five digits), so that one spelling is missed. Named entities use a `Map`, so `&constructor;` stays text.
const NAMED_ENTITIES = new Map<string, string>([
  ['sol', '/'],
  ['period', '.'],
  ['commat', '@'],
  ['amp', '&'],
])
const DECODE_ROUNDS = 4
// The callers pass a run of digits, so a code is never negative or fractional.
const fromCode = (code: number, original: string) =>
  code <= 0x10ffff ? String.fromCodePoint(code) : original
const percentRun = (run: string) => {
  try {
    return decodeURIComponent(run)
  } catch {
    return run.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
  }
}
export function decodeDelimiters(input: string): string {
  let text = input
  for (let round = 0; round < DECODE_ROUNDS; round += 1) {
    text = text
      .replace(/&#x([0-9a-f]+);|&#x([0-9a-f]{1,2})/gi, (m, withSemi?: string, bare?: string) =>
        fromCode(parseInt((withSemi ?? bare) as string, 16), m),
      )
      .replace(/&#(\d+);|&#(\d{1,3})/g, (m, withSemi?: string, bare?: string) =>
        fromCode(parseInt((withSemi ?? bare) as string, 10), m),
      )
      .replace(/&([a-z]+);/gi, (m, n: string) => NAMED_ENTITIES.get(n.toLowerCase()) ?? m)
      .replace(/(?:%[0-9a-f]{2})+/gi, percentRun)
      .replace(/\\u([0-9a-f]{4})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\\//g, '/')
  }
  return text
}
// The slug is any Unicode letter or digit, `_`, `-` or a leftover `%`: an accented or Cyrillic slug is a
// slug (`\w` is ASCII-only and would not see it). The class is written twice and the pattern is a regex
// LITERAL, so that the mutation gate mutates the class itself; a pattern built from strings it only blanks.
const PROFILE_LINK = /linkedin\.com\/in\/(?!x+(?![\p{L}\p{N}_%-]))[\p{L}\p{N}_%-]+/giu
export const profileLinksIn = (text: string) => decodeDelimiters(text).match(PROFILE_LINK) ?? []
