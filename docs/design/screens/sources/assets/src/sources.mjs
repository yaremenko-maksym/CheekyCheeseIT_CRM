// Sources (Task 7.3): `admin/sources.index.tsx` (job source health list) and `admin/sources.$sourceId.tsx`
// (one source: health, event history with notes, collection runs), drawn inside the admin layout (Task 3.1).
import {
  SIZES,
  copy,
  fx,
  icon,
  sk,
  kv,
  stateBlock,
  floatBox,
  phoneFloat,
  deskFloat,
  wrap,
} from './kit.mjs'
import { LAYOUT_STRINGS, adminFrame } from './layout.mjs'

export const strings = {
  ...LAYOUT_STRINGS,
  stHealthy: ['Справний', 'Healthy'],
  stDegraded: ['Погіршення', 'Degraded'],
  stFailing: ['Збої', 'Failing'],
  stCapped: ['Ліміт збоїв', 'Failure cap'],
  stPaused: ['Призупинено', 'Paused'],
  rsNoNew: ['Немає нових вакансій', 'No new jobs'],
  rsThrottled: ['Обмеження швидкості', 'Rate limited'],
  rsSchema: ['Змінився формат', 'Format changed'],
  lastAttempt: ['Остання спроба:', 'Last attempt:'],
  lastSuccess: ['Остання успішна спроба:', 'Last successful attempt:'],
  newest: ['Остання вакансія:', 'Newest job:'],
  neverRun: ['Ще не запускалося', 'Never run yet'],
  every2h: ['кожні 2 год', 'every 2 h'],
  every30m: ['кожні 30 хв', 'every 30 min'],
  noSchedule: ['Без розкладу', 'No schedule'],
  listError: ['Не вдалося завантажити стан джерел.', 'Could not load the source health.'],
  listEmpty: ['Джерел ще не налаштовано.', 'No sources set up yet.'],
  retry: ['Повторити', 'Retry'],
  allSources: ['Усі джерела', 'All sources'],
  kSchedule: ['Періодичність', 'Schedule'],
  kAttempt: ['Остання спроба', 'Last attempt'],
  kSuccess: ['Остання успішна спроба', 'Last successful attempt'],
  kNewest: ['Остання вакансія', 'Newest job'],
  kReason: ['Причина', 'Reason'],
  history: ['Історія подій', 'Event history'],
  noEvents: ['Подій ще немає.', 'No events yet.'],
  runs: ['Запуски', 'Runs'],
  noRuns: ['Запусків ще не було.', 'No runs yet.'],
  noteBy: ['Нотатка:', 'Note:'],
  corrAdapter: ['Почалося зі зміни адаптера на', 'Started with the adapter change to'],
  corrNone: [
    'Без змін адаптера чи конфігурації з нашого боку',
    'No adapter or configuration change on our side',
  ],
  addNote: ['Додати нотатку', 'Add a note'],
  noteHint: ['Введіть нотатку (до 500 символів).', 'Enter a note (up to 500 characters).'],
  notePh: [
    'Напр.: провайдер повідомив про зміну автентифікації',
    'E.g. the provider announced an authentication change',
  ],
  saveNote: ['Зберегти нотатку', 'Save the note'],
  noteSaved: ['Нотатку додано', 'Note added'],
  detailError: ['Не вдалося завантажити джерело.', 'Could not load the source.'],
  outOk: ['Успішно', 'Succeeded'],
  outFail: ['Помилка', 'Failed'],
  outPartial: ['Частково', 'Partial'],
  received: ['отримано', 'received'],
  created: ['нових', 'new'],
  invalid: ['відхилено', 'rejected'],
  adapter: ['адаптер', 'adapter'],
}
const S = strings
const c = copy(S)

// Invented sources (the type is the adapter code, the id a short hash).
const SRC = [
  {
    type: 'WORK_UA',
    id: 'a3f9c2',
    st: ['stHealthy', 'ok'],
    reason: null,
    sched: 'every2h',
    attempt: '5 груд. 2026, 00:00',
    success: '5 груд. 2026, 00:00',
    newest: '4 груд. 2026, 23:41',
  },
  {
    type: 'DJINNI',
    id: '7b21e0',
    st: ['stDegraded', 'warn'],
    reason: 'rsNoNew',
    sched: 'every30m',
    attempt: '5 груд. 2026, 00:00',
    success: '4 груд. 2026, 23:30',
    newest: '2 груд. 2026, 16:05',
  },
  {
    type: 'GREENHOUSE_BOARD_ACME_TALENT_EU',
    id: 'c0d4a8',
    st: ['stFailing', 'err'],
    reason: 'rsSchema',
    sched: 'every2h',
    attempt: '4 груд. 2026, 22:00',
    success: '3 груд. 2026, 08:00',
    newest: '3 груд. 2026, 07:52',
  },
  {
    type: 'LINKEDIN_RSS',
    id: '19e7f3',
    st: ['stPaused', ''],
    reason: null,
    sched: 'noSchedule',
    attempt: null,
    success: null,
    newest: null,
  },
]
const D = SRC[1]
const EVENTS = [
  {
    at: '4 груд. 2026, 23:30',
    from: 'stHealthy',
    to: ['stDegraded', 'warn'],
    reason: 'rsNoNew',
    corr: 'corrNone',
  },
  {
    at: '3 груд. 2026, 10:12',
    note: 'Олена Прикладна',
    text: 'Провайдер попередив про технічні роботи до 6 грудня, нові вакансії можуть не з’являтися.',
  },
  {
    at: '1 груд. 2026, 09:00',
    from: 'stFailing',
    to: ['stHealthy', 'ok'],
    reason: null,
    corr: 'corrAdapter',
    ver: 'v14',
  },
]
const RUNS = [
  ['5 груд. 2026, 00:00', ['outOk', 'ok'], [212, 0, 0], 200, 'v14'],
  ['4 груд. 2026, 23:30', ['outOk', 'ok'], [208, 0, 1], 200, 'v14'],
  ['4 груд. 2026, 23:00', ['outPartial', 'warn'], [97, 0, 3], 429, 'v14'],
  ['4 груд. 2026, 22:30', ['outFail', 'err'], [0, 0, 0], 503, 'v14'],
]

const CSS = `
:root{--content-max:880px}
.card{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden}
.mono{font-family:ui-monospace,'SF Mono',Menlo,Consolas,monospace;overflow-wrap:anywhere}
.srow{display:grid;grid-template-columns:minmax(0,1fr) 20px;column-gap:12px;align-items:start;padding:12px 12px 12px 16px;border-top:1px solid var(--separator);text-decoration:none;color:inherit}
.srow.w{grid-template-columns:220px 176px minmax(0,1fr) 20px}
.card>.srow:first-child,.card>.erow:first-child,.card>.rrow:first-child{border-top:0}
.erow{display:grid;grid-template-columns:minmax(0,1fr);row-gap:6px;padding:12px 16px;border-top:1px solid var(--separator)}
.erow.w{grid-template-columns:152px minmax(0,1fr);column-gap:16px}
.rrow{display:grid;grid-template-columns:minmax(0,1fr) 96px;column-gap:12px;row-gap:4px;padding:12px 16px;border-top:1px solid var(--separator);font-size:13px;line-height:18px}
.rrow.w{grid-template-columns:152px 96px minmax(0,1fr);column-gap:16px}
.meta{font-size:13px;line-height:18px;color:var(--muted-fg)}
.area{border-radius:var(--r-lg);background:var(--surface);border:1px solid var(--input-border);padding:12px 14px;font-size:15px;line-height:22px;min-height:88px}
`
const touchOf = (w) => w < 1024
const ov = (html) => `<div data-ov style="display:contents">${html}</div>`
const pill = ([k, tone]) => c(k, 'span', `class="pill ${tone}"`)
const when = (k, v) => `<div class="meta">${c(k)} ${v ? fx(v, 'class="num"') : c('neverRun')}</div>`
const sid = (s) =>
  `<div class="col" style="gap:2px;min-width:0">${fx(s.type.replace(/_/g, '_<wbr>'), 'class="mono" style="font-size:14px;line-height:20px;font-weight:600"')}${fx(s.id, 'class="mono meta"')}</div>`

// ---------- List ----------
function srow(s, w) {
  const status = `<div class="col" style="gap:4px;align-items:flex-start">${pill(s.st)}${s.reason ? c(s.reason, 'span', 'class="meta"') : ''}</div>`
  const times = `<div class="col" style="gap:2px">${c(s.sched, 'div', 'class="meta"')}${when('lastAttempt', s.attempt)}${s.attempt ? `${when('lastSuccess', s.success)}${when('newest', s.newest)}` : ''}</div>`
  const chev = `<span class="muted" aria-hidden="true" style="display:grid;padding-top:2px">${icon('chevron-right', { size: 18 })}</span>`
  if (w < 640)
    return `<a class="srow" data-trow href="/admin/sources/${s.id}"><div class="col" style="gap:8px;min-width:0">${sid(s)}${status}${times}</div>${chev}</a>`
  return `<a class="srow w" data-trow href="/admin/sources/${s.id}">${sid(s)}${status}${times}${chev}</a>`
}
const skList = (w) =>
  `<div class="card" aria-hidden="true">${[0, 1, 2, 3]
    .map((i) =>
      w < 640
        ? `<div class="srow" data-trow><span class="col" style="gap:8px">${sk([150, 110, 180, 130][i], 16)}${sk(84, 20)}${sk(200, 10)}${sk(170, 10)}</span><span></span></div>`
        : `<div class="srow w" data-trow><span class="col" style="gap:6px">${sk([150, 110, 180, 130][i], 16)}${sk(60, 10)}</span><span>${sk(84, 20)}</span><span class="col" style="gap:6px">${sk(80, 10)}${sk(220, 10)}${sk(240, 10)}${sk(200, 10)}</span><span></span></div>`,
    )
    .join('')}</div>`
function listBody(state, w) {
  if (state === 'loading') return skList(w)
  if (state === 'empty')
    return `<div class="card">${stateBlock(c, { ic: 'rss', title: 'listEmpty' })}</div>`
  if (state === 'error')
    return `<div class="card">${stateBlock(c, { ic: 'circle-alert', tone: 'var(--destructive)', title: 'listError', action: `<button type="button" class="btn secondary ${touchOf(w) ? '' : 'sm'}" style="${touchOf(w) ? '' : 'min-height:32px'}">${c('retry')}</button>`, alert: true })}</div>`
  return `<div class="card">${SRC.map((s) => srow(s, w)).join('')}</div>`
}

// ---------- Detail ----------
const backLink = (w) =>
  `<a href="/admin/sources" class="row" style="gap:4px;min-height:${touchOf(w) ? 44 : 32}px;padding:0 8px 0 2px;margin-left:-2px;border-radius:8px;color:var(--muted-fg);text-decoration:none;font-size:14px">${icon('chevron-left', { size: 16 })}${c('allSources')}</a>`
function eventRow(e, w) {
  const wide = w >= 640
  const at = fx(e.at, 'class="meta num"')
  const content = e.note
    ? `<div class="col" style="gap:4px"><div class="meta">${c('noteBy')} ${fx(e.note)}</div>${fx(e.text, 'class="t-sub" style="display:block"')}</div>`
    : `<div class="col" style="gap:4px"><div class="row" style="gap:8px;flex-wrap:wrap">${c(e.from, 'span', 'class="meta"')}<span class="muted" aria-hidden="true" style="display:grid">${icon('arrow-right', { size: 14 })}</span>${pill(e.to)}</div>${e.reason ? c(e.reason, 'div', 'class="meta"') : ''}<div class="meta">${c(e.corr)}${e.ver ? ` ${fx(e.ver, 'class="mono"')}` : ''}</div></div>`
  return `<li class="erow ${wide ? 'w' : ''}" data-trow>${at}${content}</li>`
}
function runRow([at, out, [r, n, x], http, ad], w) {
  const counts = `<div class="meta num">${c('received')} ${fx(`${r},`)} ${c('created')} ${fx(`${n},`)} ${c('invalid')} ${fx(String(x))}</div><div class="meta num">${fx(`HTTP ${http},`)} ${c('adapter')} ${fx(ad, 'class="mono"')}</div>`
  if (w < 640)
    return `<li class="rrow" data-trow>${fx(at, 'class="num" style="font-weight:500;font-size:14px"')}<div>${pill(out)}</div><div class="col" style="gap:2px;grid-column:1 / -1">${counts}</div></li>`
  return `<li class="rrow w" data-trow>${fx(at, 'class="num" style="font-weight:500;font-size:14px"')}<div>${pill(out)}</div><div class="col" style="gap:2px">${counts}</div></li>`
}
function noteForm(w, typing) {
  const text = typing
    ? fx('Провайдер підтвердив нову схему відповіді з 5 грудня.', 'class="grow"')
    : c('notePh', 'span', 'style="color:var(--placeholder)"')
  return `<div class="col" style="gap:8px;padding:12px 16px 16px;border-top:1px solid var(--separator)">${c('addNote', 'label', 'for="nt" class="t-foot" style="font-weight:500;color:var(--muted-fg)"')}<div class="area ${typing ? 'input focus' : ''}" id="nt" role="textbox" aria-multiline="true" aria-describedby="nt-h" style="${typing ? 'height:auto;display:block' : ''}">${text}</div><div class="row" style="gap:12px;justify-content:space-between;align-items:flex-start">${c('noteHint', 'div', 'id="nt-h" class="meta"')}<button type="button" class="btn ${typing ? 'primary' : 'secondary'} ${touchOf(w) ? '' : 'sm'}" ${typing ? '' : 'aria-disabled="true"'} style="flex:none;${touchOf(w) ? '' : 'min-height:32px'}">${c('saveNote')}</button></div></div>`
}
const section = (k, inner) =>
  `<section class="col" style="gap:8px" aria-labelledby="h-${k}">${c(k, 'h3', `id="h-${k}" class="t-head" style="margin:0"`)}${inner}</section>`
function detailBody(state, w) {
  // The phone bar's back chevron already returns to the list; the text link is for tablet / desktop only.
  const head = w < 640 ? '' : `<div class="col" style="gap:8px">${backLink(w)}</div>`
  if (state === 'error')
    return `${head}<div class="card">${stateBlock(c, { ic: 'circle-alert', tone: 'var(--destructive)', title: 'detailError', action: `<button type="button" class="btn secondary ${touchOf(w) ? '' : 'sm'}" style="${touchOf(w) ? '' : 'min-height:32px'}">${c('retry')}</button>`, alert: true })}</div>`
  if (state === 'loading')
    return `${head}<div class="card" aria-hidden="true" style="padding:16px"><div class="col" style="gap:10px">${sk(84, 20)}${[0, 1, 2, 3].map(() => `<div style="display:grid;grid-template-columns:112px minmax(0,1fr);column-gap:16px;padding:6px 0">${sk(90)}${sk(150)}</div>`).join('')}</div></div>${section('history', `<div class="card" aria-hidden="true">${[0, 1].map(() => `<div class="erow ${w >= 640 ? 'w' : ''}">${sk(120, 10)}<span class="col" style="gap:6px">${sk(180, 20)}${sk(240, 10)}</span></div>`).join('')}</div>`)}`
  const empty = state === 'empty'
  const facts = `<div class="card"><div class="col" style="gap:4px;padding:16px 16px 4px;align-items:flex-start">${pill(D.st)}</div><div style="padding:0 16px 4px"><dl data-keytrack>${kv(c, 'kReason', c(D.reason))}${kv(c, 'kSchedule', c(D.sched))}${kv(c, 'kAttempt', fx(D.attempt, 'class="num"'))}${kv(c, 'kSuccess', fx(D.success, 'class="num"'))}${kv(c, 'kNewest', fx(D.newest, 'class="num"'))}</dl></div></div>`
  const events = empty
    ? `<div class="card">${c('noEvents', 'p', 'class="meta" style="margin:0;padding:16px"')}${noteForm(w, false)}</div>`
    : `<div class="card"><ul style="list-style:none;margin:0;padding:0">${EVENTS.map((e) => eventRow(e, w)).join('')}</ul>${noteForm(w, state === 'note')}</div>`
  const runs = empty
    ? `<div class="card">${c('noRuns', 'p', 'class="meta" style="margin:0;padding:16px"')}</div>`
    : `<div class="card"><ul style="list-style:none;margin:0;padding:0">${RUNS.map((r) => runRow(r, w)).join('')}</ul></div>`
  return `${head}${facts}${section('history', events)}${section('runs', runs)}`
}

// ---------- frames ----------
const h2 = (k) => c(k, 'h2', 'class="t-title grow" style="margin:0"')
function listFrame(w, h, state = 'ready') {
  return adminFrame(c, w, h, {
    active: 'sources',
    head: h2('tabSources'),
    phoneTitle: c('tabSources'),
    body: `<div style="max-width:880px">${listBody(state, w)}</div>`,
  })
}
function detailFrame(w, h, state = 'ready', overlay = '') {
  // The detail h2 is the source type (data); on the phone the bar title is it, and the back link is the bar's.
  const title = fx(D.type, 'class="mono"')
  return adminFrame(c, w, h, {
    active: 'sources',
    head:
      state === 'loading'
        ? `<span aria-hidden="true">${sk(160, 20)}</span>`
        : state === 'error'
          ? h2('tabSources')
          : `<h2 class="t-title grow" style="margin:0">${title}</h2>`,
    phoneTitle: state === 'loading' || state === 'error' ? c('tabSources') : title,
    body: `<div class="col" style="gap:16px;max-width:880px">${detailBody(state, w)}</div>`,
    overlay,
  })
}
const snack = (w) =>
  ov(
    floatBox(
      w < 640 ? phoneFloat(w) : deskFloat(w),
      `${icon('check', { size: 18 })}${c('noteSaved', 'span', 'class="grow"')}`,
    ),
  )
const VARIANTS = {
  list: (w, h) => listFrame(w, h),
  'list-loading': (w, h) => listFrame(w, h, 'loading'),
  'list-empty': (w, h) => listFrame(w, h, 'empty'),
  'list-error': (w, h) => listFrame(w, h, 'error'),
  detail: (w, h) => detailFrame(w, h),
  'detail-loading': (w, h) => detailFrame(w, h, 'loading'),
  'detail-error': (w, h) => detailFrame(w, h, 'error'),
  'detail-empty': (w, h) => detailFrame(w, h, 'empty'),
  'detail-note': (w, h) => detailFrame(w, h, 'note'),
  'detail-saved': (w, h) => detailFrame(w, h, 'ready', snack(w)),
}
export function frames() {
  return Object.entries(VARIANTS).flatMap(([base, f]) =>
    SIZES.map(([w, h]) => ({
      name: `${base}-${w}`,
      base,
      width: w,
      height: h,
      html: wrap(CSS, f(w, h), w),
      forbid: [],
    })),
  )
}
