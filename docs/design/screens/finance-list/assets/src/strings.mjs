// Strings check, both directions (ported from the users screen, council #1392 R6-21):
// - frame → table: every visible string and accessible name a frame shows is in finance-list.md (the
//   §8 Strings table or the spec text that quotes it), after fixture data is dropped;
// - table → frame: every §8 row whose status names a frame id has each of its uk segments in that frame.
// Usage: HTML_OUT=<dir with the rendered .html files> node strings.mjs
// Exit code 1 when anything is missing; an error when nothing was read.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const specRaw = readFileSync(join(here, '../../finance-list.md'), 'utf8')
const norm = (s) => s.replace(/[  ]/g, ' ').replace(/\s+/g, ' ')
const spec0 = norm(specRaw)
// ICU plurals: «pre {count, plural, one {# A} few {# B} …} post» also stands as «pre {n} A post», … so
// the form a frame renders is found (uk one / few / many / other, en one / other).
const forms = [
  ...spec0.matchAll(/([^|{}]*)\{\w+, plural, ((?:\w+ \{[^{}]*\}\s*)+)\}([^|{}]*)/g),
].flatMap(([, pre, body, post]) =>
  [...body.matchAll(/\w+ \{([^{}]*)\}/g)].map((m) => `${pre}${m[1].replace('#', '{n}')}${post}`),
)
const spec = `${spec0} ${forms.join(' | ')}`
const dir = process.env.HTML_OUT
if (!dir) throw new Error('HTML_OUT is required: the directory render.mjs wrote the .html files to')

// Fixture data, not product strings: amounts, dates, times, counts, hashes, initials.
const FIXTURE =
  /^([≈−+]?\s?[\d\s.,:%–/-]+(USD|UAH|USDT)?|0x[\da-f.…]+|[A-ZА-ЯІЇЄҐ]{2}|\d{1,2}:\d{2}.*)$/
const decode = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
// Strings owned by the foundation shell and primitives are not this screen's.
const foundation = norm(
  readdirSync(join(here, '../../../_foundation/assets/src'))
    .filter((n) => n.endsWith('.mjs'))
    .map((n) => readFileSync(join(here, '../../../_foundation/assets/src', n), 'utf8'))
    .join('\n'),
).replace(/\d+/g, '{n}')
// Fixture parties and projects are read from the generators: quoted Cyrillic names of two words,
// «Клієнт «…»», «Проєкт «…»» and the bare project names.
const gen = readdirSync(here)
  .filter((n) => n.endsWith('.mjs') && n !== 'strings.mjs')
  .map((n) => readFileSync(join(here, n), 'utf8'))
  .join('\n')
const PEOPLE = [
  ...new Set([...gen.matchAll(/['`]([А-ЯІЇЄҐ][а-яіїєґ’]+ (?:Демо|\d))['`]/g)].map((m) => m[1])),
  // counterparties the fixtures pay (the `SPEND` list), numbered developers, the fixture projects
  ...[...(gen.match(/const SPEND = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(
    (m) => m[1],
  ),
  'Розробник з дуже довгим ім’ям і прізвищем для перевірки переносу',
  'Платформа онлайн-курсів для корпоративних клієнтів',
  'Сума не збігається з рахунком клієнта',
  'Альфа',
  'Бета',
  'Гамма',
  'Інфраструктура',
].sort((a, b) => b.length - a.length)
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NAME = PEOPLE.length ? new RegExp(PEOPLE.map(esc).join('|'), 'g') : /$^/
const seen = new Map()
const frameText = new Map()
for (const f of readdirSync(dir).filter((n) => n.endsWith('.html'))) {
  const html = readFileSync(join(dir, f), 'utf8')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
  const names = [...html.matchAll(/(?:aria-label|title|placeholder)="([^"]+)"/g)].map((m) => m[1])
  const texts = [...html.replace(/<[^>]+>/g, '\n').split('\n'), ...names]
  const id = f.replace(/\.html$/, '')
  frameText.set(id, norm(decode(`${html.replace(/<[^>]+>/g, ' ')} ${names.join(' ')}`)))
  for (const raw of texts) {
    const t = norm(decode(raw))
      .replace(NAME, '{name}')
      .replace(/(≈ )?[\u2212+]?\d[\d ]*,\d{2}( (USD|UAH|USDT))?/g, '{amount}')
      .replace(/0x[\da-f]+…?/g, '{hash}')
      .replace(/^Дії: .+/, 'Дії: {title}')
      .replace(/^Прибрати фільтр: .+/, 'Прибрати фільтр: {chip}')
      .replace(/(Статус|Тип|Сортування): [^·,]+$/, '$1: {x}')
      .replace(
        /\d{2}\.\d{2}\.\d{4}|\d{1,2} (листопада|жовтня|вересня|серпня|липня) \d{4}/g,
        '{date}',
      )
      .replace(
        /(Січень|Лютий|Березень|Квітень|Травень|Червень|Липень|Серпень|Вересень|Жовтень|Листопад|Грудень) \d{4}/g,
        '{month}',
      )
      .replace(/(Проєкт|Клієнт) «[^»]+»/g, '$1 «{x}»')
      .replace(/Розробник \d+/g, '{name}')
      .replace(/\d+/g, '{n}')
      .trim()
    // nothing but values and punctuation (a date, a time, a count, a range): fixture data
    if (!t.replace(/\{[a-z]+\}|[\s.,:%–−+≈/·×-]|вт|лист|жовтня|листопада/g, '')) continue
    if (t.length < 2 || !/[A-Za-zА-Яа-яІіЇїЄєҐґ]/.test(t) || FIXTURE.test(t)) continue
    if (foundation.includes(t) || /^\{(name|amount|date|month)\}$/.test(t)) continue
    if (!seen.has(t)) seen.set(t, new Set())
    seen.get(t).add(id)
  }
}
// ---------- Matching (R4-18: bounded slots; a bare slot never counts as a hit) ----------
// A placeholder stands for one value: at most four words with no separator inside, never a whole line.
const TOKEN = String.raw`(?:[^\s,·;()«»]|,(?=\d)){1,40}`
const SLOT = String.raw`${TOKEN}(?:\s${TOKEN}){0,3}`
// A segment needs at least three letters outside its slots to be checkable; «{kind}» alone is not.
const literal = (x) => x.replace(/\{[a-z]+\}/g, '').replace(/[^A-Za-zА-Яа-яІіЇїЄєҐґ]/g, '')
const checkable = (x) => literal(x).length >= 3
const toRe = (seg) =>
  new RegExp(
    esc(seg)
      .replace(/\\\{[a-z]+\\\}/g, SLOT)
      .replace(/ /g, '\\s*'),
  )
// frame → table: the normalised string is in the spec as written, or every literal part of it is.
// A part made only of slots is data inside a composed string and is passed only when the string
// has at least one checkable literal part.
// A string of values with only a preposition or a dash between them («{n}–{n} з {n}») is checked by
// its shape: the spec must hold the same shape with placeholders («{from}–{to} з {total}»).
const shape = (x) => x.replace(/\{[a-z]+\}/g, '{}')
const specShape = shape(spec)
const inSpec = (t) => {
  if (!checkable(t))
    return /[^{}\s]/.test(shape(t).replace(/\{\}/g, '')) && specShape.includes(shape(t))
  if (spec.includes(t) || specShape.includes(shape(t))) return true
  const parts = t
    .split(/\{[a-z]+\}/)
    .map((x) => x.trim())
    .filter(checkable)
  return parts.length > 0 && parts.every((p) => spec.includes(p))
}
// A composed string (an accessible name, a meta line) passes when each checkable part does; a
// direction «payer → receiver» is data (`FromTo`), not copy.
const ok = (t) => {
  if (inSpec(t)) return true
  const parts = t
    .split(/,\s|\s*·\s*|(?<=\.)\s(?=[А-ЯІЇЄҐ])/)
    .map((x) => x.trim())
    .filter((x) => x && !x.includes('→'))
  const lit = parts.filter(checkable)
  // «{title} · payer → receiver» (the «Опис» tooltip): data slots around a direction
  if (!lit.length && t.includes('→')) return parts.every((x) => /^\{[a-z]+\}$/.test(x))
  return lit.length > 0 && lit.every(inSpec)
}

// Self-test (negative cases): the checker must fail on these, or it is not looking.
{
  const fails = []
  if (toRe('{kind}').test('anything at all') && checkable('{kind}'))
    fails.push('bare slot is checkable')
  if (toRe('Тип: {x} кінець').test('Тип: один два три чотири п’ять шість кінець'))
    fails.push('slot spans a whole line')
  if (!toRe('Тип: {x}').test('Тип: Витрата')) fails.push('bounded slot misses a value')
  if (!toRe('Фільтр: {x} кінець').test('Фільтр: старі записи кінець'))
    fails.push('bounded slot misses a two-word value')
  if (inSpec('{x}')) fails.push('a bare slot frame string passes frame → table')
  if (ok('Зовсім вигаданий рядок, {amount}')) fails.push('an invented composed string passes')
  if (fails.length) throw new Error(`strings.mjs self-test failed: ${fails.join('; ')}`)
}

const missing = [...seen].filter(([t]) => !ok(t))
// table → frame: every §8 row. A drawn row (no `interaction` mark) must show each of its checkable uk
// segments in a frame it names, or in some frame; every plural form counts as an alternative and at
// least one must be drawn. An `interaction` row must NOT be drawn (a drawn string marked undrawn is a
// wrong mark, as «Спочатку нові» was). Every row needs a non-empty en value.
const table = specRaw
  .split('## 8. Strings')[1]
  .split('## 9.')[0]
  .split('\n')
  .filter((l) => /^\| /.test(l) && !/^\| -/.test(l))
  .map((l) => l.split(' | ').map((c) => c.replace(/^\| ?|\s*\|$/g, '').trim()))
  .filter((c) => c.length >= 3 && !/^uk\b/.test(c[0]))
const reverse = []
const wrongMark = []
const noEn = []
let rowsChecked = 0
let bare = 0
const allText = [...frameText.values()].map((x) => x.replace(/«|»/g, '')).join(' ¶ ')
for (const [ukCell, enCell, status] of table) {
  rowsChecked++
  if (!enCell || (/^[-–—]?$|catalog value|tbd/i.test(enCell) && !/^[-–—]/.test(ukCell)))
    noEn.push(ukCell.slice(0, 60))
  const named = [
    ...status.matchAll(/`([a-z0-9-]+-(?:320|375|768|1000|1024|1180|1440|1920)(?:-[a-z-]+)?)`/g),
  ]
    .map((m) => m[1])
    .filter((n) => frameText.has(n))
  const uk = norm(
    ukCell
      .replace(/\s\([^)]*\)/g, '')
      .replace(/ \+ count badge/, '')
      .replace(/«|»/g, ''),
  )
  // plural forms are alternatives of one segment
  const pluralForms = [...uk.matchAll(/\{\w+, plural, ((?:\w+ \{[^{}]*\}\s*)+)\}/g)].map((m) =>
    [...m[1].matchAll(/\w+ \{([^{}]*)\}/g)].map((f) => f[1].replace('#', '{n}')),
  )
  const base = uk.replace(/\{\w+, plural, (?:\w+ \{[^{}]*\}\s*)+\}/g, '{n}')
  const segs = base
    .split(/ \/ | · /)
    .map((x) => x.trim())
    .filter((x) => x.length > 1)
  const alts = [...segs.map((s) => [s]), ...pluralForms]
  const interaction = /interaction/i.test(status)
  // a partly drawn row lists its undrawn alternatives: «undrawn: «старі», «більші»»
  const undrawn = new Set(
    [...(status.match(/undrawn: (.*)$/)?.[1] ?? '').matchAll(/«([^»]+)»/g)].map((m) => m[1]),
  )
  const where = named.length
    ? named.map((n) => frameText.get(n).replace(/«|»/g, '')).join(' ¶ ')
    : allText
  for (const group of alts) {
    const usable = group.filter((g) => checkable(g) && !undrawn.has(g))
    if (group.some((g) => undrawn.has(g))) {
      if (group.filter((g) => undrawn.has(g)).some((g) => toRe(g).test(allText)))
        wrongMark.push(`${JSON.stringify(group[0])} is drawn but listed undrawn`)
      if (!usable.length) continue
    }
    if (!usable.length) {
      bare++
      continue
    }
    const hit = usable.some((g) => toRe(g).test(interaction ? allText : where))
    if (interaction && hit)
      wrongMark.push(`${JSON.stringify(usable[0])} is drawn but marked interaction`)
    if (!interaction && !hit)
      reverse.push(
        `${JSON.stringify(usable[0])} -> not in ${named.slice(0, 3).join(', ') || 'any frame'}`,
      )
  }
}
for (const r of reverse) console.log(`table→frame: ${r}`)
for (const r of wrongMark) console.log(`mark: ${r}`)
for (const r of noEn) console.log(`en missing: ${r}`)
for (const [t, fr] of missing)
  console.log(
    `frame→table: ${JSON.stringify(t)} <- ${[...fr].slice(0, 3).join(', ')}${fr.size > 3 ? ` +${fr.size - 3}` : ''}`,
  )
console.log(
  `strings both ways: ${seen.size} distinct frame strings, not in the spec: ${missing.length}; §8 rows: ${rowsChecked}, segments not drawn: ${reverse.length}, drawn but marked interaction: ${wrongMark.length}, en missing: ${noEn.length}, bare-slot segments not counted: ${bare}; self-test 6/6`,
)
if (!seen.size || !rowsChecked) throw new Error('nothing was read: no frame strings or no §8 rows')
process.exit(missing.length + reverse.length + wrongMark.length + noEn.length ? 1 : 0)
