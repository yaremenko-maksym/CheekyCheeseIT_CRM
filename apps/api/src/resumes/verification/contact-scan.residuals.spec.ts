/**
 * Contact scanner residuals after PR #1351. Backlog 449: the redaction runs to a fixed point, so a
 * contact glued to another falls in the same call. Backlog 453: the gate refuses split parts of a
 * stored name joined by a hyphen or a comma (a) and in any subsequence (b); non-ASCII digits (c)
 * and a mark on a digit (e) are phones; a digit next to a name is an edge for the redaction (d).
 * Backlog 456-458: more joiners, the first name in a joined pair, the gate's digit edge, `@` runs.
 */
import { describe, expect, it } from 'vitest'
import { mainSpans, redactContacts, scanContacts, type ContactContext } from './contact-scan'

const IVAN: ContactContext = { fullName: 'Ivan Petrenko', emails: [], telegram: '@ivan_dev' }

describe('the redaction is a fixed point (449)', () => {
  it.each([
    ['0671234567Petrenko', '[REDACTED]'],
    ['tg: @ivan_dev0671234567', '[REDACTED]'],
    ['ping @ivan_dev0671234567 now', 'ping [REDACTED] now'],
    ['by Ivan Petrenko#', 'by [REDACTED]#'],
  ])('%j reads %j', (text, redacted) => {
    expect(redactContacts(text, IVAN)).toBe(redacted)
  })

  it('a contact that only a second pass finds is redacted in the same call', () => {
    // the handle is glued to the phone (`v0`, both `\w`), so it is a whole token only once the
    // phone is gone
    expect(redactContacts('ping @ivan_dev0671234567', IVAN)).toBe('ping [REDACTED]')
    expect(scanContacts('ping @ivan_dev0671234567', IVAN).map((hit) => hit.kind)).toEqual(['phone'])
  })

  it('a field that never settles is redacted whole: fail-closed', () => {
    // a stored handle equal to the placeholder hits every placeholder a pass writes
    const redacted: ContactContext = { fullName: 'Ivan Petrenko', emails: [], telegram: 'redacted' }
    expect(redactContacts('call 0671234567 today', redacted)).toBe('[REDACTED]')
    // and a field with nothing to redact is not touched by the bound
    expect(redactContacts('Senior engineer', redacted)).toBe('Senior engineer')
  })

  it('redactContacts(redactContacts(x)) === redactContacts(x) on a corpus of glued contacts', () => {
    const atoms = [
      'Ivan',
      'Petrenko',
      '@ivan_dev',
      'ivan_dev',
      '0671234567',
      '+380 67 123 45 67',
      'ivan@corp.io',
      'github.com/ivan',
      'tg: mark_dev',
      '1990',
      '#',
      '+',
      ' ',
      '-',
      'x',
      '_',
      '\u{200B}',
      '\u{0301}',
      '\u{0661}',
    ]
    let seed = 449
    const next = () => (seed = (seed * 48271) % 2147483647)
    const unstable: string[] = []
    let changed = 0
    for (let i = 0; i < 3000; i++) {
      const length = 2 + (next() % 6)
      const text = Array.from({ length }, () => atoms[next() % atoms.length]).join('')
      const once = redactContacts(text, IVAN)
      if (once !== text.normalize('NFC')) changed++
      if (redactContacts(once, IVAN) !== once) unstable.push(text)
    }
    expect(unstable).toEqual([])
    // not vacuous: most texts hold a contact
    expect(changed).toBeGreaterThan(2000)
  })
})

describe('a digit next to a name part is an edge for the redaction (453d)', () => {
  it.each([
    ['Petrenko1990', '[REDACTED]1990'],
    ['1990Petrenko', '1990[REDACTED]'],
    ['by Ivan Petrenko2020.', 'by [REDACTED]2020.'],
    ['Petrenko\u{0661}\u{0669}\u{0669}\u{0660}', '[REDACTED]\u{0661}\u{0669}\u{0669}\u{0660}'],
  ])('%j reads %j', (text, redacted) => {
    expect(redactContacts(text, IVAN)).toBe(redacted)
  })

  it('a letter is still not an edge', () => {
    expect(redactContacts('Petrenkox', IVAN)).toBe('Petrenkox')
    // no letter count in the redaction, unlike the gate (457)
    expect(redactContacts('by Li1990', { fullName: 'Ivan Li', emails: [] })).toBe(
      'by [REDACTED]1990',
    )
  })
})

describe('a digit next to a name of four letters or more is an edge for the gate too (457)', () => {
  it.each(['Petrenko1990', '1990Petrenko', 'by Ivan Petrenko2020.'])('refuses %j', (text) => {
    expect(scanContacts(text, IVAN).map((hit) => hit.kind)).toEqual(['name'])
  })

  it('a letter is not an edge', () => {
    expect(scanContacts('Petrenkox', IVAN)).toEqual([])
  })

  // under four letters a surname with a digit is an ordinary technical word
  it.each([
    ['Sha', 'signed with SHA256'],
    ['Win', 'a Win32 service'],
    ['Ng', 'an ng2 migration'],
  ])('a surname %j passes %j, and four letters are enough', (surname, text) => {
    expect(scanContacts(text, { fullName: `Ivan ${surname}`, emails: [] })).toEqual([])
    const four = { fullName: `Ivan ${surname}`.padEnd(9, 'o'), emails: [] }
    expect(scanContacts(`${four.fullName.slice(5)}2`, four)).toHaveLength(1)
  })

  it('an apostrophe is no letter: a surname of three passes with a digit, one of four does not', () => {
    const scan = (surname: string) =>
      scanContacts(`the ${surname}2 module`, { fullName: `Ivan ${surname}`, emails: [] })
    expect(scan("D'Ar")).toEqual([])
    expect(scan("D'Arc")).toHaveLength(1)
  })
})

describe('non-ASCII digits and marks on digits are phones (453c, 453e)', () => {
  it.each([
    [
      'call \u{0660}\u{0666}\u{0667}\u{0661}\u{0662}\u{0663}\u{0664}\u{0665}\u{0666}\u{0667}',
      'call [REDACTED]',
    ],
    [
      'call \u{06F0}\u{06F6}\u{06F7} \u{06F1}\u{06F2}\u{06F3} \u{06F4}\u{06F5} \u{06F6}\u{06F7} now',
      'call [REDACTED] now',
    ],
    ['call 067\u{0301} 123 45 67', 'call [REDACTED]'],
    ['call 06\u{0300}7 123 45 67', 'call [REDACTED]'],
    ['call \u{104A0}\u{104A6}\u{104A7}1234567', 'call [REDACTED]'],
  ])('%j reads %j', (text, redacted) => {
    expect(redactContacts(text, [])).toBe(redacted)
    expect(scanContacts(text, IVAN).map((hit) => hit.kind)).toEqual(['phone'])
  })

  it('a mark on the surname is still redacted, as on main', () => {
    const petrin: ContactContext = { fullName: 'Ivan Petrin', emails: [] }
    expect(redactContacts('by Petrin\u{0301} now', petrin)).toBe('by [REDACTED] now')
    expect(redactContacts('by Petrin\u{0353} now', petrin)).toBe('by [REDACTED] now')
    expect(scanContacts('by Petrin\u{0353}', petrin).map((hit) => hit.kind)).toEqual(['name'])
    // S2 (AC6): the gate row for the mark the task names; the leak on main is recorded in the PR body
    expect(scanContacts('by Petrin\u{0301}', petrin).map((hit) => hit.kind)).toEqual(['name'])
  })

  it('a year list in Arabic-Indic digits is not a phone', () => {
    const years =
      '\u{0662}\u{0660}\u{0661}\u{0669} \u{00B7} \u{0662}\u{0660}\u{0662}\u{0660} \u{00B7} \u{0662}\u{0660}\u{0662}\u{0661}'
    expect(redactContacts(years, [])).toBe(years)
  })

  // the differential against main: the fold must not take away the edge a non-ASCII digit was
  it.each([
    ['\u{0661}www.site.devBo', '\u{0661}[REDACTED]'],
    ['\u{0661}www.site.dev today', '\u{0661}[REDACTED] today'],
    // the NFKC pass reads `xhttps://x.io/p` and takes the fullwidth `x` too
    ['@\u{0661}\u{FF58}https://x.io/p', '@\u{0661}[REDACTED]'],
  ])('a URL after a non-ASCII digit %j is still redacted, as on main', (text, redacted) => {
    expect(redactContacts(text, [])).toBe(redacted)
    expect(scanContacts(text, IVAN).map((hit) => hit.kind)).toEqual(['url'])
  })
})

describe('the gate refuses split parts joined by punctuation (453a, 456, 457)', () => {
  const liYu: ContactContext = { fullName: 'Ivan Li\u{200B}Yu', emails: [] }

  it.each(['Li Yu', 'Li-Yu', 'Li - Yu', 'Li, Yu', 'Li ,Yu', 'Yu-Li', 'Yu, Li', 'Li\u{2010}Yu'])(
    'refuses %j',
    (text) => {
      expect(scanContacts(`by ${text} today`, liYu).map((hit) => hit.kind)).toEqual(['name'])
    },
  )

  // one row per joiner the run gap takes beyond the hyphen and comma above (backlog 453a, fix item 10)
  it.each([
    'Li\u{2012}Yu',
    'Li\u{2013}Yu',
    'Li\u{2014}Yu',
    'Li\u{2015}Yu',
    'Li\u{2011}Yu',
    'Li\u{2212}Yu',
    'Li.Yu',
    'Li_Yu',
    'Li\u{00B7}Yu',
  ])('refuses %j: joiner added with the dash family and . _ middle dot', (text) => {
    expect(scanContacts(`by ${text} today`, liYu).map((hit) => hit.kind)).toEqual(['name'])
  })

  // backlog 456: each joiner added after the false-positive measure, then repeated and mixed ones
  it.each([
    'Li / Yu',
    'Li/Yu',
    'Li; Yu',
    'Li | Yu',
    'Li + Yu',
    'Li ~ Yu',
    'Li\u{058A}Yu',
    'Li\u{2E3A}Yu',
    'Li\u{2E3B}Yu',
    'Li\u{301C}Yu',
    'Li -- Yu',
    'Li--Yu',
    'Li ... Yu',
    'Li,, Yu',
    'Li \\n- Yu',
    'Yu / Li',
  ])('refuses %j: joiner added by 456', (text) => {
    expect(scanContacts(`by ${text} today`, liYu).map((hit) => hit.kind)).toEqual(['name'])
  })

  // backlog 578
  it.each([
    'Li \u{2022} Yu',
    'Li\u{2022}Yu',
    'Li & Yu',
    'Li&Yu',
    'Li * Yu',
    'Li*Yu',
    'Li \\ Yu',
    'Li\\Yu',
    'Li\u{3001}Yu',
    'Yu \u{2022} Li',
  ])('refuses %j: joiner added by 578', (text) => {
    expect(scanContacts(`by ${text} today`, liYu).map((hit) => hit.kind)).toEqual(['name'])
  })

  // `label: value` is ordinary prose (`CI: a`), so the colon stays out
  it.each(['Li: Yu', 'Li and Yu', 'Li (Yu)', 'Li, but Yu'])(
    'passes %j: not a joiner the gate takes',
    (text) => {
      expect(scanContacts(`by ${text} today`, liYu)).toEqual([])
    },
  )

  // backlog 457: the first name with one later part takes the same joiners
  it.each([
    ['Ivan Li\u{200B}Yu', 'Li, Ivan'],
    ['Ivan Li\u{200B}Yu', 'Ivan-Li'],
    ['Ivan Li\u{200B}Yu', 'Ivan / Yu'],
    // the first stored part is half of the surname (`LiYu Chen`)
    ['Li\u{200B}Yu Chen', 'Li - Yu'],
    ['Li\u{200B}Yu Chen', 'Yu/Li'],
  ])('stored %j refuses %j', (fullName, text) => {
    expect(scanContacts(`by ${text} today`, { fullName, emails: [] })).toEqual([
      { kind: 'name', match: text },
    ])
  })

  it.each(['by Ivan today', 'by Ivan, today', 'by Li today', 'Ivan: Li'])(
    'a first name or a short part alone still passes: %j',
    (text) => {
      expect(scanContacts(text, liYu)).toEqual([])
    },
  )

  it('the joiners are the gate only: the redaction of a joined pair is unchanged', () => {
    expect(redactContacts('by Li, Ivan today', liYu)).toBe('by [REDACTED], Ivan today')
  })

  it('ordinary text still passes for a fragment split stored name', () => {
    const petrin: ContactContext = { fullName: 'Ivan Petr\u{200C}in', emails: [] }
    expect(scanContacts('Senior engineer in Kyiv since 2020', petrin)).toEqual([])
    expect(scanContacts('Senior engineer, in Kyiv since 2020', petrin)).toEqual([])
  })
})

describe('the gate refuses non-adjacent split parts (453b)', () => {
  const liYuBo: ContactContext = { fullName: 'Ivan Li\u{200B}Yu\u{200B}Bo', emails: [] }

  // `LI BO`: the in-text filter on the parts folds case like the match does
  it.each(['Li Bo', 'Bo Li', 'Li-Bo', 'Bo, Li', 'Li Yu Bo', 'Yu Bo', 'Bo Yu Li', 'LI BO', 'bo li'])(
    'refuses %j',
    (text) => {
      expect(scanContacts(`by ${text} today`, liYuBo).map((hit) => hit.kind)).toEqual(['name'])
    },
  )

  it('a subsequence of two letters alone is no source, as with runs', () => {
    const liBo: ContactContext = { fullName: 'Ivan L\u{200B}Y\u{200B}B', emails: [] }
    expect(scanContacts('by L B today', liBo)).toEqual([])
  })

  it('a stored name past the bound keeps round 7 gate: lone parts refuse, subsequences add none', () => {
    const many = Array.from({ length: 9 }, (_, i) => ['Li', 'Yu', 'Bo'][i % 3] ?? '').join(
      '\u{200B}',
    )
    const stored: ContactContext = { fullName: `Ivan ${many}`, emails: [] }
    expect(scanContacts('by Li today', stored)).toEqual([{ kind: 'name', match: 'Li' }])
  })
})

describe('any number of `@`s in front of the stored handle is part of the hit (458)', () => {
  it.each([
    ['ping @@ivan_dev now', 'ping [REDACTED] now'],
    ['ping @@@@ivan_dev now', 'ping [REDACTED] now'],
    ['x@ivan_dev', 'x@[REDACTED]'],
    // a word character in front bars only the first `@`
    ['x@@@ivan_dev', 'x@[REDACTED]'],
    ['@@ivan_devops', '@@ivan_devops'],
  ])('%j reads %j', (text, redacted) => {
    expect(redactContacts(text, IVAN)).toBe(redacted)
    expect(mainSpans(text, IVAN)).toHaveLength(redacted.includes('[REDACTED]') ? 1 : 0)
  })
})
