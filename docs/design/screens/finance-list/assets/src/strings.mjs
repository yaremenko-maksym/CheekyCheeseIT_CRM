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
// frame → table: the normalised string, or its text with placeholders as wildcards, is in the spec.
const specLoose = spec.replace(/\{[a-z]+\}/g, '\u0000')
const inSpec = (t) => {
  if (spec.includes(t)) return true
  const parts = t
    .split(/\{[a-z]+\}/)
    .map((x) => x.trim())
    .filter((x) => x.length > 2)
  return parts.every((p) => spec.includes(p) || specLoose.includes(p))
}
// A composed string (an accessible name, a meta line) passes when each of its parts does; a
// direction «payer → receiver» is data (`FromTo`), not copy.
const partOk = (x) => !x || x.includes('→') || /^[{}a-z ≈]+$/.test(x) || inSpec(x)
const ok = (t) =>
  inSpec(t) ||
  t
    .split(/,\s|\s*·\s*|(?<=\.)\s(?=[А-ЯІЇЄҐ])/)
    .map((x) => x.trim())
    .every(partOk)
const missing = [...seen].filter(([t]) => !ok(t))
// table → frame: §8 rows (uk | en | status) whose status names frame ids.
const table = specRaw
  .split('## 8. Strings')[1]
  .split('## 9.')[0]
  .split('\n')
  .filter((l) => /^\| /.test(l) && !/^\| -/.test(l))
  .map((l) => l.split(' | ').map((c) => c.replace(/^\| ?|\s*\|$/g, '').trim()))
  .filter((c) => c.length >= 3 && !/^uk\b/.test(c[0]))
const reverse = []
let rowsChecked = 0
for (const [ukCell, , status] of table) {
  const named = [
    ...status.matchAll(/`([a-z0-9-]+-(?:320|375|768|1000|1024|1180|1440|1920)(?:-[a-z-]+)?)`/g),
  ]
    .map((m) => m[1])
    .filter((n) => frameText.has(n))
  // a row that names no frame must still show up in at least one frame (or be marked as not drawn)
  if (!named.length) named.push(...frameText.keys())
  rowsChecked++
  if (/interaction|not drawn|announce|toast|live region/i.test(status + ukCell)) continue
  // the uk cell is the string, then an optional parenthesised note about where it shows
  const uk = norm(
    ukCell
      .replace(/\s\([^)]*\)/g, '')
      .replace(/ \+ count badge/, '')
      .replace(/«|»/g, ''),
  )
  const segs = uk
    .split(/ \/ | · /)
    .map((x) => x.trim())
    .filter((x) => x.length > 1 && !/\{[a-z]+, plural/.test(x))
  for (const seg of segs) {
    const re = new RegExp(
      esc(seg)
        .replace(/\\\{[a-z]+\\\}/g, '.+?')
        .replace(/ /g, '\\s*'),
    )
    if (!named.some((n) => re.test(frameText.get(n).replace(/«|»/g, ''))))
      reverse.push(`${JSON.stringify(seg)} -> not in ${named.slice(0, 3).join(', ')}`)
  }
}
for (const r of reverse) console.log(`table→frame: ${r}`)
for (const [t, fr] of missing)
  console.log(
    `frame→table: ${JSON.stringify(t)} <- ${[...fr].slice(0, 3).join(', ')}${fr.size > 3 ? ` +${fr.size - 3}` : ''}`,
  )
console.log(
  `strings both ways: ${seen.size} distinct frame strings, not in the spec: ${missing.length}; §8 rows naming a frame: ${rowsChecked}, segments not in their frame: ${reverse.length}`,
)
if (!seen.size || !rowsChecked)
  throw new Error('nothing was read: no frame strings or no §8 rows naming a frame')
process.exit(missing.length + reverse.length ? 1 : 0)
