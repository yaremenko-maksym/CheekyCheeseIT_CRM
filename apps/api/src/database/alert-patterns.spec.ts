import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  alertContractPattern,
  alertPattern,
  findAlertScript,
  parseGoldenSamples,
  parsePrinted,
  readAlertPattern,
  readGoldenSamples,
} from './__test-helpers__/alert-patterns'

/**
 * The alert PUBLISHES its patterns (`--print-pattern`, `--print-contract-pattern`) and this
 * package reads them. These tests pin the shape of that published interface, so that if the
 * alert changes how it prints them, the failure is here and says so — rather than a workaround
 * hiding it.
 */
describe('the alert’s published pattern interface', () => {
  it.each(['--print-pattern', '--print-contract-pattern'] as const)(
    '%s is byte-stable across invocations',
    (flag) => {
      expect(readAlertPattern(flag)).toBe(readAlertPattern(flag))
    },
  )

  it.each(['--print-pattern', '--print-contract-pattern'] as const)(
    '%s is something a RegExp constructor accepts, as one line',
    (flag) => {
      const printed = readAlertPattern(flag)
      expect(printed).not.toContain('\n')
      expect(() => new RegExp(printed, 'i')).not.toThrow()
    },
  )

  describe('findAlertScript walks up to the script, wherever the specs run from', () => {
    const SCRIPT_SUFFIX = join('scripts', 'devops', 'check-api-permission-denied.sh')

    it('finds it from deep inside the tree (Stryker runs from a deeper sandbox)', () => {
      const found = findAlertScript(join(__dirname, 'no', 'such', 'deeper', 'dir'))
      expect(found.endsWith(SCRIPT_SUFFIX)).toBe(true)
      expect(existsSync(found)).toBe(true)
    })

    it('finds it from the directory that holds it, on the first step', () => {
      const root = findAlertScript().slice(0, -SCRIPT_SUFFIX.length - 1)
      expect(findAlertScript(root)).toBe(join(root, SCRIPT_SUFFIX))
    })

    it('throws, naming where it looked, when no ancestor has it — and terminates at the root', () => {
      const outside = mkdtempSync(join(tmpdir(), 'no-alert-script-'))
      try {
        expect(() => findAlertScript(outside)).toThrow(/not found above .*no-alert-script-/)
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    })
  })

  it('the pattern functions return exactly what the flags print, case-insensitive', () => {
    expect(alertContractPattern().source).toBe(readAlertPattern('--print-contract-pattern'))
    expect(alertPattern().source).toBe(readAlertPattern('--print-pattern'))
    expect(alertContractPattern().flags).toBe('i')
    expect(alertPattern().flags).toBe('i')
  })

  it('the full pattern is the contract plus the secondary text tier', () => {
    const contract = readAlertPattern('--print-contract-pattern')
    expect(readAlertPattern('--print-pattern').startsWith(`${contract}|`)).toBe(true)
  })

  it('the contract is anchored on the logger context and the SQLSTATE', () => {
    const contract = readAlertPattern('--print-contract-pattern')
    expect(contract).toContain('\\[DatabasePrivilege\\]')
    expect(contract).toContain('db_privilege_denied')
    expect(contract).toContain('sqlstate=42501')
  })

  describe('parsePrinted rejects any shape other than one newline-terminated line', () => {
    it('accepts exactly one non-empty line and strips its newline', () => {
      expect(parsePrinted('abc\n')).toBe('abc')
    })

    it.each([
      ['empty output', ''],
      ['only a newline', '\n'],
      ['no trailing newline', 'abc'],
      ['two lines', 'a\nb\n'],
      ['a trailing blank line', 'abc\n\n'],
      ['a leading blank line', '\nabc\n'],
    ])('throws on %s', (_name, output) => {
      expect(() => parsePrinted(output)).toThrow(/unexpected shape/)
    })
  })
})

/**
 * Backlog 242: the alert's patterns are ERE (`grep -Ei`) and are read here as JavaScript RegExp.
 * The shared golden file pins inputs and verdicts, not syntax: the shell test asserts the same
 * lines through grep, so a construct the two dialects read differently fails one side.
 */
describe('golden samples agree with the JavaScript reading of the published patterns', () => {
  // Read inside each test, not at collection: a fault in the reader must fail a test, not the
  // whole file's collection (which the mutation gate cannot count as caught).
  it('reads a non-empty set covering both verdicts on both tiers', () => {
    const samples = readGoldenSamples()
    for (const tier of ['contract', 'full'] as const) {
      for (const verdict of ['MATCH', 'NOMATCH'] as const) {
        expect(
          samples.filter((s) => s.tier === tier && s.verdict === verdict).length,
        ).toBeGreaterThan(0)
      }
    }
  })

  it('every sample gets its verdict from its tier', () => {
    for (const { verdict, tier, text } of readGoldenSamples()) {
      const re = tier === 'contract' ? alertContractPattern() : alertPattern()
      expect(re.test(text), `${verdict} on ${tier}: ${text}`).toBe(verdict === 'MATCH')
    }
  })

  it('reads every sample line of the fixture whole, skipping only comments and blank lines', () => {
    const raw = readFileSync(
      join(dirname(findAlertScript()), 'tests', 'fixtures', 'permission-denied-golden.txt'),
      'utf8',
    )
    const sampleLines = raw.split('\n').filter((l) => /^(MATCH|NOMATCH)\t/.test(l))
    expect(sampleLines.length).toBeGreaterThan(0)
    expect(readGoldenSamples().map((s) => `${s.verdict}\t${s.tier}\t${s.text}`)).toEqual(
      sampleLines,
    )
  })
})

describe('parseGoldenSamples — the golden file grammar', () => {
  it('skips # comment lines and empty lines, keeping the text whole (tabs and # inside it too)', () => {
    const content = [
      '# a comment',
      '',
      'MATCH\tcontract\t[DatabasePrivilege] db_privilege_denied sqlstate=42501',
      '#MATCH\tfull\tcommented-out sample',
      'NOMATCH\tfull\tsome text # with a hash\tand a tab',
      '',
    ].join('\n')
    expect(parseGoldenSamples(content)).toEqual([
      {
        verdict: 'MATCH',
        tier: 'contract',
        text: '[DatabasePrivilege] db_privilege_denied sqlstate=42501',
      },
      { verdict: 'NOMATCH', tier: 'full', text: 'some text # with a hash\tand a tab' },
    ])
  })

  it('returns nothing for a file of only comments and blank lines', () => {
    expect(parseGoldenSamples('# only\n\n#  comments\n')).toEqual([])
  })

  it('keeps a line that merely ends with # (only a leading # comments a line out)', () => {
    expect(parseGoldenSamples('MATCH\tfull\tends with #')).toEqual([
      { verdict: 'MATCH', tier: 'full', text: 'ends with #' },
    ])
  })

  it.each([
    ['a line with leading text before the verdict', 'xMATCH\tfull\tabc'],
    ['an indented comment', '  # not a comment'],
    ['an unknown verdict', 'MAYBE\tfull\tabc'],
    ['an unknown tier', 'MATCH\tpartial\tabc'],
    ['an empty text', 'MATCH\tfull\t'],
    ['spaces instead of tabs', 'MATCH full abc'],
    ['a CRLF line ending', 'MATCH\tfull\tabc\r'],
  ])('throws on %s, quoting the line', (_name, line) => {
    expect(() => parseGoldenSamples(`# header\n${line}\n`)).toThrow(
      `alert-patterns: malformed golden line: ${JSON.stringify(line)}`,
    )
  })
})
