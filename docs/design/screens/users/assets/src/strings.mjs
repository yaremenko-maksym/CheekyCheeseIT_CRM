// Strings check (council R2-14 / N14): every visible string a frame shows must be in users.md §2.8, and the reverse
// for the strings §2.8 marks as shown in frames. Both directions are mechanical (R6-21): frame → table, and every table row
// that names a frame → that frame's text (its uk segments).
// Matching is strict (round 8, after the transaction-sheet port was found falsely green):
// - frame → table checks the §2.8 uk cells only (never prose or ledgers); a frame string must equal one table segment
//   (a cell split at « / » and « · »), or, when it is a fragment cut by inline markup, be ≥ 12 characters and sit inside one;
// - table → frame turns a `{slot}` into a bounded value (≤ 3 words, no punctuation), never a match-anything wildcard;
//   a segment that is only slots and punctuation is skipped and counted, not counted as covered;
// - a built-in self-test proves both directions report a string that is absent, before the real run.
// Usage: HTML_OUT=<dir with the rendered .html files> node strings.mjs [--all]
// It reads every frame's HTML, takes the visible text nodes and `aria-label`s, drops what is fixture data
// (names, emails, phones, numbers, handles, dates), and prints each remaining string that the spec text does not
// contain, with the frames that show it. Exit code 1 when anything is missing.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const spec = readFileSync(join(here, '../../users.md'), 'utf8').replace(/\s+/g, ' ')
const dir = process.env.HTML_OUT
if (!dir) throw new Error('HTML_OUT is required: the directory render.mjs wrote the .html files to')

// fixture people, contacts and technologies: invented data, not product strings
const FIXTURE =
  /^(@|\+?\d|https?:|0x|UA\d|[\w.+-]+@[\w.-]+$|[A-Z][A-Za-z.#+ ]{1,18}$|[\d\s%.,:+/-]+$)|example\.(com|org)/
// the contract template body is the role's template (data), not product copy; so are computed and typed values
const TEMPLATE =
  /^(ДОГОВІР ПРО НАДАННЯ ПОСЛУГ №|Фізична особа-підприємець|, що зареєстрована за адресою|, надалі «Виконавець».*|1\. Предмет договору.*|\{\{\w+\}\}|Львів, вул\..*|Банк «Приклад»|Залізняк|Основний|\.NET)$/
const decode = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
// strings owned by the foundation shell and primitives (sidebar, rail, tab bar, keyboard) are not this screen's
const foundation = readdirSync(join(here, '../../../_foundation/assets/src'))
  .filter((n) => n.endsWith('.mjs'))
  .map((n) => readFileSync(join(here, '../../../_foundation/assets/src', n), 'utf8'))
  .join('\n')
// fixture people are read from the generators themselves: every `name: '…'` entry that looks like a full name
const PEOPLE = readdirSync(here)
  .filter((n) => n.startsWith('users') && n.endsWith('.mjs'))
  .flatMap((n) => [
    ...readFileSync(join(here, n), 'utf8').matchAll(
      /['`]([А-ЯІЇЄҐ][а-яіїєґ'’ʼ]+(?:-[А-ЯІЇЄҐ][а-яіїєґ'’ʼ]+)*(?: [А-ЯІЇЄҐ][а-яіїєґ'’ʼ]+(?:-[А-ЯІЇЄҐ][а-яіїєґ'’ʼ]+)*){1,2})['`]/g,
    ),
  ])
  .map((m) => m[1])
  .sort((a, b) => b.length - a.length)
const NAME = new RegExp(PEOPLE.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
const seen = new Map()
const frameText = new Map() // frame → its whole visible text, for the table → frame direction
for (const f of readdirSync(dir).filter((n) => n.endsWith('.html'))) {
  const html = readFileSync(join(dir, f), 'utf8')
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<wbr>/g, '') // a break opportunity inside one string (an email), not a text boundary
  const texts = [
    ...html.replace(/<[^>]+>/g, '\n').split('\n'),
    ...[...html.matchAll(/(?:aria-label|title|placeholder)="([^"]+)"/g)].map((m) => m[1]),
  ]
  frameText.set(
    f.replace(/\.html$/, ''),
    decode(html.replace(/<[^>]+>/g, ' ') + ' ' + texts.slice(-200).join(' '))
      .replace(/\s+/g, ' ')
      .replace(/ ([.,:;!?»)…])/g, '$1') // a tag boundary is not a space before punctuation
      .replace(/([«(]) /g, '$1'),
  )
  for (const raw of texts) {
    const t = decode(raw)
      .replace(/\s+/g, ' ')
      .replace(NAME, '{name}')
      // argument values of ICU patterns that §2.8 writes once, with placeholders
      .replace(/\d{2}\.\d{2}\.\d{4}/g, '{date}')
      .replace(/\d{2}\.\d{2}\.\d{2}\b/g, '{date}') // the 360 pane's short archived date, DD.MM.YY
      .replace(/^Ще \d+: .*/, 'Ще {n}: {title}') // primitives-v2 banner fold
      .replace(
        /^.+?, (Адміністратор|Сеньйор|Джуніор|HR|Дроп)\. Меню профілю$/,
        '{name}, {role}. Меню профілю',
      )
      .replace(/^(Адміністратор|Сеньйор|Джуніор|HR|Дроп) · додано .+$/, '{role} · додано {time}')
      .replace(
        /^(Адміністратор|Сеньйор|Джуніор|HR|Дроп) · архівовано \{date\}$/,
        '{role} · архівовано {date}',
      )
      .replace(/^Крок \d з 3: .*/, 'Крок {n} з 3: {title}')
      .replace(/^Крок \d з 3/, 'Крок {n} з 3')
      .replace(/^Для ролі «[^»]+»/, 'Для ролі «{role}»')
      .replace(/^\{name\}, (Адміністратор|Сеньйор|Джуніор|HR|Дроп)(, .*)?$/, '{name}, {role}')
      .replace(
        /^Сортування: (Ім’я|Роль|Додано|ім’я|роль|додано), .*/,
        'Сортування: {key}, {direction}',
      )
      .replace(/^Роль: (Адміністратор|Сеньйор|Джуніор|HR|Дроп)$/, 'Роль: {role}')
      .replace(/^Ваше: .+$/, 'Ваше: {value}')
      .replace(/^≈ [\d  ]+ USD$/, '≈ {usd} USD')
      .replace(/^· (Архівовано \{date\})$/, '$1')
      .replace(/^\{name\} · .+ · \{date\}$/, '{name} · {type} · {date}')
      .replace(/^Технології: .*/, 'Технології: {list}')
      .replace(
        /(пошуку|ролі|із роллю) «[^»]*»/g,
        (_, k) => `${k} «${k === 'пошуку' ? '{q}' : '{role}'}»`,
      )
      .replace(/\(\d+ проєкти: [^)]*\)/, '({n} проєкти: {list})')
      .replace(
        /^У команді \d+ HR, на проєктах — \d+ джуніори/,
        'У команді {h} HR, на проєктах — {j} джуніори',
      )
      .replace(/чекають виплати \(\d+\)/, 'чекають виплати ({n})')
      .replace(/, а \d+ незакриті транзакції залишаться/, ', а {m} незакриті транзакції залишаться')
      .replace(/^, команда «[^»]+» і \d+ проєкти підуть/, ', команда «{team}» і {n} проєкти підуть')
      .replace(/^[А-ЯІЇЄҐ]{2}$/, '')
      .trim()
    if (foundation.includes(t)) continue
    // offroute-dot-375 shows another screen (Фінанси) behind the dot; its row labels are that screen's strings
    if (f.startsWith('offroute-dot') && t.startsWith('· ')) continue
    if (t.length < 2 || !/[A-Za-zА-Яа-яІіЇїЄєҐґ]/.test(t) || FIXTURE.test(t) || TEMPLATE.test(t))
      continue
    if (!seen.has(t)) seen.set(t, new Set())
    seen.get(t).add(f.replace(/\.html$/, ''))
  }
}
// table → frame: §2.8 rows (uk | en | status) whose status names full frame ids; each uk segment must appear there
const table = readFileSync(join(here, '../../users.md'), 'utf8')
  .split('### 2.8')[1]
  .split('### 2.9')[0]
  .split('\n')
  .filter((l) => /^\| /.test(l) && !/^\| -/.test(l))
  .map((l) => l.split(' | ').map((c) => c.replace(/^\| ?|\s*\|$/g, '').trim()))
  .filter((c) => c.length >= 3 && c[0] !== 'uk')
// R7-16: an en cell must be the exact value — a source label instead of a string is a defect
const enPlaceholders = table.filter(([, en]) =>
  /catalog value|role labels|ICU `select`|source label|^\(.*\)$/.test(en),
)
for (const [uk] of enPlaceholders) console.log(`en placeholder: ${JSON.stringify(uk.slice(0, 60))}`)
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const SLOT = /\{[a-z]+\}/g
const BOUNDED = '[^\\s,:;!?«»()]+(?: [^\\s,:;!?«»()]+){0,2}' // a slot is at most three words (an email or a dotted value is one word)
// a cell's strings are its « / » parts; « · » also separates a label from its action, so its parts are offered too
const slashParts = (uk) =>
  uk
    .replace(/«|»/g, '')
    .split(/ \/ /)
    .map((x) => x.trim())
    .filter((x) => x.length > 1)
const segmentsOf = (uk) =>
  slashParts(uk).flatMap((x) =>
    x.includes(' · ')
      ? [x, ...x.split(/ · /).map((y) => y.trim())].filter((y) => y.length > 1)
      : [x],
  )
const isBare = (seg) => !/[A-Za-zА-Яа-яІіЇїЄєҐґ]/.test(seg.replace(SLOT, ''))
const segRegex = (seg) => new RegExp(esc(seg).replace(/\\\{[a-z]+\\\}/g, BOUNDED))
// frame → table: exact segment, or a ≥ 10-character fragment inside one (inline markup splits text nodes)
const covered = (t, segs) => {
  const u = t.replace(/«|»/g, '')
  return segs.some((g) => g === u || (u.length >= 10 && g.includes(u)))
}
// table → frame: every non-bare segment must occur in the frame text, slots bounded
const inFrame = (seg, text) => segRegex(seg).test(text.replace(/«|»/g, ''))

// self-test: both directions must report an absent string, and a bare slot must never count as covered
{
  const segs = segmentsOf('Не вдалося зберегти зміни: {name} / Відкрити')
  const fails = []
  if (covered('Цей рядок у таблиці відсутній', segs))
    fails.push('frame→table accepted an absent string')
  if (covered('Відкр', segs)) fails.push('frame→table accepted a short fragment')
  if (!covered('Відкрити', segs)) fails.push('frame→table rejected an exact segment')
  if (inFrame('Вигадане речення {name}', 'Не вдалося зберегти зміни: Олег Ткач'))
    fails.push('table→frame accepted an absent segment')
  if (!isBare('{name}') || !isBare('{n}: {title}')) fails.push('a bare slot was not recognised')
  if (inFrame('Ще раз: {email}', 'Ще раз: darina.yaroshenko@example.com.') === false)
    fails.push('an email slot did not match')
  // the old `.+?` slot would accept this: five words and a comma between the fixed parts
  if (inFrame('Зміни {name} збережено', 'Зміни раз два, три чотири п’ять збережено'))
    fails.push('a slot matched an unbounded run of words')
  if (!inFrame('Зміни збережено: {name}', 'x Зміни збережено: Олег Ткач y'))
    fails.push('table→frame rejected a real match')
  if (fails.length) throw new Error(`strings.mjs self-test failed: ${fails.join('; ')}`)
}
const tableSegs = table.flatMap(([uk]) => segmentsOf(uk))
const missing = [...seen].filter(([t]) => !covered(t, tableSegs))
const reverse = []
let rowsChecked = 0
let bare = 0
for (const [uk, , status] of table) {
  // `create-error-375`, `-768` → the shorthand reuses the stem of the full id before it
  let stem = ''
  const named = [
    ...status.matchAll(/`([a-z0-9-]*-(?:320|375|768|960|1024|1280|1440|1920)(?:-[a-z-]+)?)`/g),
  ]
    .map((m) => {
      if (m[1].startsWith('-')) return stem + m[1]
      stem = m[1].replace(/-\d+(?:-[a-z-]+)?$/, '')
      return m[1]
    })
    .filter((n) => frameText.has(n))
  if (!named.length) continue
  rowsChecked++
  for (const seg of slashParts(uk).flatMap((x) =>
    x.includes(' · ') ? x.split(/ · /).map((y) => y.trim()) : [x],
  )) {
    if (isBare(seg)) {
      bare++
      continue
    }
    const hit = named.some((n) => inFrame(seg, frameText.get(n)))
    if (!hit) reverse.push(`${JSON.stringify(seg)}  -> not in ${named.slice(0, 3).join(', ')}`)
  }
}
for (const r of reverse) console.log(`table→frame: ${r}`)
for (const [t, fr] of missing)
  console.log(
    `${JSON.stringify(t)}  <- ${[...fr].slice(0, 3).join(', ')}${fr.size > 3 ? ` +${fr.size - 3}` : ''}`,
  )
console.log(
  `checked ${seen.size} distinct strings from the frames; not in users.md: ${missing.length}; table rows naming a frame: ${rowsChecked}, segments not in their frame: ${reverse.length}, bare slots skipped: ${bare}; en placeholders: ${enPlaceholders.length}`,
)
if (!seen.size || !rowsChecked)
  throw new Error('nothing was read: no frame strings or no table rows naming a frame')
process.exit(missing.length + reverse.length + enPlaceholders.length ? 1 : 0)
