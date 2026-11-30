// Mobile (< 640) building blocks shared by the shell and primitive frames. Sample data is invented.
import { icon, phone, safeBottom } from './base.mjs'
import { DEST, TABS, QUICK_ADD, ACTIONS } from './nav.mjs'

export const TABBAR_H = 50

export function tabBar(role, active, { w = 375, moreBadge = 3 } = {}) {
  const tabs = TABS[role]
    .map((d) => {
      const on = d === active
      return `<div class="tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}">${icon(DEST[d].icon, { size: 24, stroke: on ? 2.1 : 1.75 })}<span>${DEST[d].label}</span></div>`
    })
    .join('')
  const more = `<div class="tab ${active === 'more' ? 'on' : ''}">${icon('ellipsis', { size: 24 })}<span>Ще</span>${moreBadge ? `<b class="badge num">${moreBadge}</b>` : ''}</div>`
  return `<nav class="tabbar" aria-label="Основна навігація" style="padding-bottom:${safeBottom(w)}px"><div class="tabs">${tabs}${more}</div></nav>`
}

// Context «+»: on a tab whose screen owns a create action in the role's set, «+» opens that action
// directly; elsewhere it opens the «Створити» menu. Offline it stays enabled (saving gives the definite alert).
export const CONTEXT_ADD = {
  '/finance': 'txn',
  '/users': 'user',
  '/interviews': 'interview',
  '/vacancies': 'vacancy',
}
export function fab(role, w = 375, active = '') {
  if (!QUICK_ADD[role].length) return ''
  const direct = QUICK_ADD[role].includes(CONTEXT_ADD[active])
    ? ACTIONS[CONTEXT_ADD[active]].label
    : ''
  return `<div class="fab" role="button" aria-label="${direct || 'Створити'}" ${direct ? '' : 'aria-haspopup="dialog"'} style="bottom:${TABBAR_H + safeBottom(w) + 16}px">${icon('plus', { size: 26, stroke: 2.4 })}</div>`
}
// Floating layer: toast and upload pill sit left of the FAB (16 + 56 + 8 = 80 px right inset) above the tab bar.
export const FLOAT_RIGHT = 80
// R1-04 / D-8: no per-row inset and no band. A MONEY list (Фінанси) has no floating «+»: its one create entry is a
// docked 48 px primary button in a 64 px strip above the tab bar, so nothing floats over an amount and a row is never
// covered (the list ends with the strip + 16). Lists without an amount column (people, interviews, vacancies) keep the FAB.
export const MONEY_LISTS = new Set(['/finance'])
// R5-26: the bar's magnifier only where the page has an inline search (Статистика and Дашборд have none).
export const NO_SEARCH = new Set(['/stats', '/'])
export const DOCK_H = 64
// R5-27: under a 600 px viewport (320 × 568) the dock is compact: a 44 px button in a 52 px strip.
export const dockH = (h = 812) => (h < 600 ? 52 : DOCK_H)
export function createDock(role, active, w, h = 812) {
  const key = CONTEXT_ADD[active]
  if (!MONEY_LISTS.has(active) || !QUICK_ADD[role].includes(key)) return ''
  const label = ACTIONS[key].label
  const c = h < 600
  return `<div class="dock" style="position:absolute;left:0;right:0;bottom:${TABBAR_H + safeBottom(w)}px;z-index:44;height:${dockH(h)}px;padding:${c ? 4 : 8}px 16px;background:var(--bg);border-top:1px solid var(--separator)"><div class="btn primary" role="button" aria-label="${label}" style="position:relative;width:100%;height:${c ? 44 : 48}px;font-size:17px">${icon('plus', { size: 22, stroke: 2.4 })}${label}</div></div>`
}

export function topBar({
  back = false,
  title = '',
  bell = true,
  search = true,
  trailing = '',
  side = 56,
} = {}) {
  // Pushed page: the title is centred on the bar, inset on both sides by the wider side (back or the
  // trailing actions), so it truncates before it collides and never drifts off centre.
  if (back)
    return `<div class="topbar" style="position:relative"><button type="button" class="iconbtn" style="margin-left:-12px" aria-label="Назад">${icon('chevron-left', { size: 28, stroke: 2 })}</button>
  <div class="title trunc" style="position:absolute;left:${side}px;right:${side}px;top:0;line-height:44px">${title}</div><div class="grow"></div>${trailing}${search ? `<div class="iconbtn" aria-label="Пошук">${icon('search', { size: 22 })}</div>` : ''}${bell ? `<div class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></div>` : ''}</div>`
  return `<div class="topbar"><div style="width:${Math.max(44, (trailing ? 44 : 0) + (search ? 44 : 0) + (bell ? 44 : 0))}px"></div>
  <div class="title">${title}</div>${trailing}${search ? `<div class="iconbtn" aria-label="Пошук">${icon('search', { size: 22 })}</div>` : ''}${bell ? `<div class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></div>` : ''}</div>`
}

export function largeTitle(t, sub = '') {
  return `<div class="largetitle"><div class="t-large">${t}</div>${sub ? `<div class="t-foot muted" style="margin-top:2px">${sub}</div>` : ''}</div>`
}

export function searchField(ph = 'Пошук') {
  return `<div style="padding:4px 16px 10px"><div class="row" role="searchbox" style="gap:8px;height:44px;border-radius:12px;background:var(--surface);padding:0 12px;color:var(--placeholder);font-size:16px">${icon('search', { size: 18 })}<span>${ph}</span></div></div>`
}

export function chips(list, active = 0) {
  // R10-14 (r10, research «wrap vs truncate»: a chip group wraps as a group): the filter chips wrap to a second row
  // when they do not fit, so no chip is ever cut at the edge and no fade is needed (supersedes the F0-24 scroll).
  return `<div class="row" style="gap:8px;padding:0 16px 6px;flex-wrap:wrap">${list
    .map(
      (c, i) =>
        `<span class="row" role="button" style="gap:4px;height:44px;padding:0 16px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;${i === active ? 'background:var(--fg);color:var(--bg);border:1px solid var(--fg)' : c.endsWith('▾') ? 'background:none;color:var(--muted-fg);border:1px dashed var(--input-border)' : 'background:var(--surface);color:var(--fg);border:1px solid var(--border)'}">${c.endsWith('▾') ? `${icon('plus', { size: 14 })}${c.slice(0, -2)}` : c}</span>`,
    )
    .join('')}</div>`
}

// Invented sample transactions — no real names or amounts.
export const TXNS = [
  {
    day: 'Сьогодні',
    t: 'Оренда офісу',
    s: 'Витрата · Проєкт «Альфа»',
    a: '−1 200,00 USD',
    time: '14:20',
    ic: 'receipt',
    neg: true,
    att: true,
  },
  {
    day: 'Сьогодні',
    t: 'Оплата від клієнта',
    s: 'Дохід · Проєкт «Бета»',
    a: '+4 800,00 USD',
    time: '11:05',
    ic: 'arrow-down-left',
    att: false,
  },
  {
    day: 'Сьогодні',
    t: 'Хмарний хостинг',
    s: 'Витрата · Інфраструктура',
    a: '−86,40 USD',
    time: '09:12',
    ic: 'receipt',
    neg: true,
    att: true,
    pending: true,
  },
  {
    day: 'Вчора',
    t: 'Зарплата, Розробник 4',
    s: 'Зарплата · Проєкт «Альфа»',
    a: '−2 150,00 USD',
    time: '18:40',
    ic: 'wallet',
    neg: true,
  },
  {
    day: 'Вчора',
    t: 'Переказ на рахунок компанії',
    s: 'Переказ · Рахунок компанії',
    a: '−3 000,00 USDT',
    time: '16:02',
    ic: 'arrow-left-right',
    neg: true,
  },
  {
    day: 'Вчора',
    t: 'Оплата від клієнта',
    s: 'Дохід · Проєкт «Гамма»',
    a: '+6 250,00 USD',
    time: '10:30',
    ic: 'arrow-down-left',
  },
  {
    day: '9 листопада',
    t: 'Канцтовари',
    s: 'Витрата · Офіс',
    a: '−42,15 USD',
    time: '13:15',
    ic: 'receipt',
    neg: true,
    att: true,
  },
  {
    day: '9 листопада',
    t: 'Підписка на дизайн-інструмент',
    s: 'Витрата · Інструменти',
    a: '−29,00 USD',
    time: '08:00',
    ic: 'receipt',
    neg: true,
  },
]

/**
 * R1-03: a day total is derived from the rows drawn, per currency, and never sums two currencies
 * (USD and USDT stay apart). Each total is a nowrap span, so an amount and its code never break.
 */
export function dayTotal(rows) {
  const sums = new Map()
  for (const r of rows) {
    const m = r.a.match(/^([+−])([\d ]+,\d\d) ([A-Z]+)$/)
    if (!m) throw new Error(`dayTotal: unparsable amount ${r.a}`)
    const cents = Math.round(parseFloat(m[2].replace(/ /g, '').replace(',', '.')) * 100)
    sums.set(m[3], (sums.get(m[3]) ?? 0) + (m[1] === '−' ? -cents : cents))
  }
  return [...sums]
    .map(([cur, c]) => {
      const n = (Math.abs(c) / 100)
        .toFixed(2)
        .replace('.', ',')
        .replace(/\B(?=(\d{3})+,)/g, ' ')
      return `<span style="white-space:nowrap">${c < 0 ? '−' : '+'}${n} ${cur}</span>`
    })
    .join(' · ')
}

// R1-00 / R2-36, the one list-row rule (primitives-v2 §12.0): the title wraps to at most 2 lines (the full text stays in
// the accessible name), the meta wraps to at most 2 lines, status first, then time, clip, type, project.
// Amount, percentage and time never truncate.

// OD-1 / OD-3 / OD-7 row anatomy (primitives-v2 §12.0, the one rule; r10 after council r9 R9-01 / R9-02):
// ONE grid template for every row of every list of a class, so every track has the same x AND width in every row
// and every section (no content-sized column):
//   [lead 36] 12 [main minmax(0,1fr)] 12 [trail var(--amt)] [act var(--act)]
//   line 1: title (wraps, OD-7)  | amount (right, tabular; the track fits «−12 400,00 UAH», 128 px at 16 px)
//   line 2: type label           | [status chip slot] [clip slot 14] [time] (right-aligned, in the fixed track)
//   line 3: project (phone only, the full width of main + trail, so typical values never wrap; OD-7 re-balance)
//   a list ≥ 552 px wide (a container query on .txnlist; never on a card, containment would break the subgrid):
//   the project returns to line 2 at x = type + 80;
//   a narrower card (the two-pane list pane) keeps it on line 3, so the project track is never 113 px (R9-01).
// Status and receipt slots live in the fixed trailing track, so a chip never moves the project; the clip slot is
// reserved on every row. A number never wraps (research 2026-11-29): the track is sized to «−12 400,00 UAH». --amt: 128 (≥ 360), 120 at 15 px (< 360); --act: 44 when the list has row menus.
// The skeleton is this same function (skeleton: true): the same cells, placeholder bars at the same line heights.
export const TYPE_SLOT = 72
// r10 (R10-06): the trailing track is sized to its CONTENT, the widest amount of the whole list, not a guessed width:
// in code one `grid-template-columns` with a `max-content` trail on the list and `subgrid` rows; in these mockups the
// list wrapper (.txnlist, or a lone card) gets `--amt` measured from its widest amount (AMT_FIT below), so every row
// and section shares one x and width per track (R9-01) and typical titles fit one line. In a list under 552 px (the phone,
// the two-pane list pane; a container query on .txnlist) the lead tile goes: the type label already names the kind (OD-5: no icons in rounded squares), and the title gets 48 px. R11-03: line 2 is one wrapping line, the type and then the project when both fit (else the project wraps under the type); from 552 the type has a 72 px slot and the project never wraps.
export const TXN_CSS = `.txn{display:grid;grid-template-columns:var(--lead,36px) minmax(0,1fr) var(--amt,128px) var(--act,0px);column-gap:12px;row-gap:2px;align-items:start;min-height:64px;padding:8px 16px}
.narrow .txn{padding:8px 12px}
.narrow .txn .amount{font-size:15px}
.txn > .lead{grid-row:1 / span 3;margin-top:2px}
.txn .l2{grid-column:2 / 4;grid-row:2;display:flex;align-items:flex-start;column-gap:12px;min-width:0}
.txn .meta{flex:1;display:flex;flex-wrap:wrap;column-gap:8px;min-width:0}
.txn .typ{flex:none;white-space:nowrap}
.txn .proj{min-width:0;max-width:100%}
.txnlist,.group:has(> .txn){container-type:inline-size}
.txn .t2{flex:none;margin-left:auto;display:flex;justify-content:flex-end;align-items:center;gap:6px;white-space:nowrap}
.txn .act{grid-column:4;grid-row:1 / span 3;align-self:center;margin-right:-8px}
.txn.sel{background:var(--raised);box-shadow:inset 2px 0 0 var(--primary)}
.txn.mark{background:var(--raised)}
.txn.pressed{background:var(--accent)}
.txn[data-bg=card]{background:var(--card)}
.skb{display:inline-block;vertical-align:middle;border-radius:6px}
@container (min-width:552px){.txn .meta{flex-wrap:nowrap}.txn .typ{width:${TYPE_SLOT}px}}
@container (max-width:551px){.txn{--lead:0px;--inset:16px !important}.txn > .lead{display:none}.txn > :is([data-track=title],.l2,[data-slot=action],.msg){margin-left:-12px}}`
// The measured trailing track (mockup stand-in for max-content + subgrid): per list, the widest amount, at least 72.
export const AMT_FIT = `<script>document.fonts.ready.then(()=>{const lists=new Set([...document.querySelectorAll('.txn')].map((r)=>r.closest('.txnlist')||r.parentElement));for(const l of lists){const w=Math.max(72,...[...l.querySelectorAll('.txn [data-track=amount]')].map((a)=>{const s=a.firstElementChild||a;return Math.ceil(s.offsetWidth)}));l.style.setProperty('--amt',w+'px')}})</script>`
export function txnRow(
  x,
  { compact = false, menu = false, skeleton = false, i = 0, action = '', tone = '' } = {},
) {
  const sk = (w, h) => `<span class="sk skb" style="width:${w}px;height:${h}px"></span>`
  const [type, ...rest] = skeleton ? ['', ''] : x.s.split(' · ')
  const secondary = rest.join(', ')
  const chip = (txt, tone) =>
    `<span class="pill ${tone}" data-slot="status" style="flex:none;min-height:18px;height:18px;line-height:16px;padding:0 6px;font-size:11px;border-radius:6px">${txt}</span>` // R10-10: 18 px = the meta line, so a chip never makes its row taller than the skeleton
  const status = skeleton
    ? ''
    : x.pending
      ? chip('Очікує', 'warn')
      : x.match
        ? chip('збіг', 'y')
        : x.isNew
          ? chip('нова', '')
          : x.tag
            ? chip(x.tag, x.warn ? 'warn' : '')
            : ''
  const clip = `<span class="muted" data-slot="clip" ${!skeleton && x.att ? 'aria-label="Є чек"' : 'aria-hidden="true"'} style="display:inline-flex;width:14px;justify-content:center">${!skeleton && x.att ? icon('paperclip', { size: 13 }) : ''}</span>`
  const hl = tone
    ? `;box-shadow:inset 2px 0 0 ${tone};background:color-mix(in oklch, ${tone} 6%, transparent)`
    : !skeleton && x.match
      ? ';background:oklch(0.84 0.183 85.3 / 0.1);box-shadow:inset 3px 0 0 var(--primary)'
      : ''
  // research 2026-11-29: a number never wraps and is never cut; the trailing track fits the widest realistic value.
  const amt = (a) => `<span style="white-space:nowrap">${a}</span>`
  return `<div class="lrow two txn" data-row style="--inset:64px${menu ? ';--act:44px;padding-right:8px' : ''}${hl}"><div class="lead${skeleton ? ' sk' : ''}" data-track="lead">${skeleton ? '' : icon(x.ic, { size: 18 })}</div>
  <div class="t-body clamp2" data-track="title" style="font-weight:500;grid-column:2;grid-row:1">${skeleton ? sk([110, 90, 120][i % 3], 14) : x.t}</div><span class="amount ${!skeleton && !x.neg ? 'pos' : ''}" data-track="amount" data-edge="end" style="grid-column:3;grid-row:1;text-align:right;line-height:22px">${skeleton ? sk(96, 14) : amt(x.a)}</span>
  <span class="l2"><span class="t-foot muted meta" data-track="type"><span class="typ" style="font-weight:600">${skeleton ? sk(TYPE_SLOT - 16, 10) : type}</span>${action ? '' : `<span class="trunc proj">${skeleton ? sk(120, 10) : secondary}</span>`}</span><span class="t-foot muted t2" data-track="trail2" data-edge="end">${status}${clip}<span class="num" data-track="time" data-edge="end">${skeleton ? sk(40, 10) : x.time}</span></span></span>
  ${action ? `<span data-slot="action" style="grid-column:2 / 4;grid-row:3;justify-self:end">${action}</span>` : ''}${menu ? (skeleton ? '<span class="act" aria-hidden="true" style="width:44px;height:44px"></span>' : `<button type="button" class="iconbtn act" aria-haspopup="menu" aria-label="Дії: ${x.t}">${icon('ellipsis', { size: 22 })}</button>`) : ''}</div>`
}

/** OD-4: the loading row IS the row (txnRow with skeleton: true), kept as a name for its callers. */
export const txnRowSkeleton = (i = 0) => txnRow(null, { skeleton: true, i })

export function txnList(rows = TXNS, { stickyFirst = true } = {}) {
  const days = [...new Set(rows.map((r) => r.day))]
  return `<div class="txnlist" data-list>${days
    .map(
      (d, i) =>
        `<div class="sechead"><span class="t-over">${d}</span></div><div class="group" data-grid>${rows
          .filter((r) => r.day === d)
          .map((r) => txnRow(r))
          .join('')}</div>`,
    )
    .join('')}</div>`
}

// One stage vocabulary everywhere (F0-27): the board's column names; the pill is the next slot (as on the card).
export const PEOPLE = [
  ['ОК', 'Олена Коваль', 'Англійська', '12.11 · 11:00', 'y'],
  ['ІМ', 'Ігор Мельник', 'Технічна', '12.11 · 16:00', 'y'],
  ['ТС', 'Тарас Савчук', 'HR-скринінг', '12.11 · 10:00', ''],
  ['МП', 'Марія Петренко', 'Офер', 'до 18.11', 'ok'],
  ['ДЛ', 'Дмитро Лисенко', 'HR-скринінг', '12.11 · 15:30', ''],
  ['АБ', 'Анна Бондар', 'Технічна', '13.11 · 10:30', 'y'],
]

// R3-08: `fine` (pointer: fine) reserves the «…» slot but draws the button only on the `hover` row (hover / focus / selected).
export function peopleList({ menu = false, omit = '', fine = false, hover = -1 } = {}) {
  return `<div class="sechead"><span class="t-over">Цього тижня</span></div><div class="group">${PEOPLE.filter(
    ([, n]) => n !== omit,
  )
    .map(
      ([i, n, s, p, k], idx) =>
        `<div class="lrow two" style="--inset:64px"><div class="lead av">${i}</div><div class="grow col" style="gap:2px"><div class="t-body clamp2" style="font-weight:500">${n}</div><div class="t-foot muted" style="overflow-wrap:anywhere">${s}<span class="nw-only"> · ${p}</span></div></div><span class="pill wide-only ${k}">${p}</span>${menu ? `<button type="button" class="iconbtn" aria-haspopup="menu" aria-label="Дії: ${n}" style="margin-right:-8px;flex:none${fine && idx !== hover ? ';visibility:hidden' : ''}">${icon('ellipsis', { size: 22 })}</button>` : icon('chevron-right', { size: 18, cls: 'chev' })}</div>`,
    )
    .join('')}</div>`
}

/** A tab-root screen: status bar, top bar, large title, scroll content, tab bar, «+». */
export function tabScreen({
  w = 375,
  h = 812,
  role,
  active,
  title,
  sub = '',
  body,
  banner = '',
  overlay = '',
  moreBadge = 3,
  showFab = true,
  scrolled = false,
  search = !NO_SEARCH.has(active),
}) {
  // Scrolled past the large title: it collapses into the inline 44 px bar (title centred, hairline below).
  const dockOn = createDock(role, active, w, h)
  // A modal layer (scrim, alert dialog, dialog) takes the dock out, as it does the FAB (shell-v2 §2): no yellow band peeks between the sheet groups. The list keeps its padding, so nothing shifts.
  const dock = /class="scrim"|role="(alert)?dialog"/.test(overlay) ? '' : dockOn
  const bar = scrolled
    ? topBar({ title, search }).replace(
        '<div class="topbar">',
        '<div class="topbar" style="border-bottom:1px solid var(--separator)">',
      )
    : topBar({ search })
  // Tab-root lists end with tab bar + FAB clearance (FAB 56 + 16), so «+» never covers a value; money lists have no FAB (R1-04).
  // Banners sit in the slot under the top bar (F0-15), above the large title.
  // R6-04: a scroll offset moves the title and everything under it as ONE scrollport, clipped by .content, so the outgoing
  // large title never paints over the chips. `scrolled` may be a number: the offset in px.
  const off = typeof scrolled === 'number' ? scrolled : 0
  // R9-08 (r10): ONE banner slot on every class: under the title AND the toolbar, above the list, so the title and the
  // toolbar never move when a banner enters or leaves; only the list below moves, by the banner's height, in one step.
  const k = banner ? body.indexOf('<div class="sechead"') : -1
  const withBanner = !banner
    ? body
    : k < 0
      ? banner + body
      : body.slice(0, k) +
        `<div data-banner-slot style="padding:8px 0 0">${banner}</div>` +
        body.slice(k)
  const inner = `${bar}<div class="content">${off ? `<div style="transform:translateY(-${off}px)">` : ''}${largeTitle(title, sub)}${withBanner}${off ? '</div>' : ''}<div style="height:${TABBAR_H + safeBottom(w) + (dockOn ? dockH(h) + 16 : 72)}px"></div></div>${tabBar(role, active, { w, moreBadge })}${dock}${showFab && !MONEY_LISTS.has(active) ? fab(role, w, active) : ''}`
  // The pill and the toast stack above the dock and span the width: no FAB slot beside them.
  if (dockOn)
    overlay = overlay.replace(
      // r10: any float inset from the FAB slot (80, or 80 + the «Ще {n}» sibling) loses the FAB's 68 px.
      /right:(\d+)px;bottom:(\d+)px/g,
      (m, r, b) =>
        Number(r) >= FLOAT_RIGHT
          ? `right:${Number(r) - FLOAT_RIGHT + 12}px;bottom:${Number(b) + dockH(h)}px`
          : m,
    )
  // R9-09 / R10-04 (r10): on every class the scrollport ends 8 px above the floating stack (pills, «Ще {n}», the
  // snackbar), so nothing actionable is ever painted under a float; the stack is reserved in the scroll geometry.
  const RESERVE = overlay.includes('data-float')
    ? `<script>document.fonts.ready.then(()=>{const fs=[...document.querySelectorAll('[data-float]')];if(!fs.length)return;const top=Math.min(...fs.map((f)=>f.getBoundingClientRect().top));const c=document.querySelector('.device .content');if(!c)return;const r=c.getBoundingClientRect();c.style.flex='none';c.style.height=Math.max(0,top-8-r.top)+'px'})</script>`
    : ''
  return phone({ w, h, inner, overlay: overlay + RESERVE })
}

// Role-plausible rows: a SENIOR sees only their own projects' money, a DROP only drop income and
// payouts, a JUNIOR only their own salary. ADMIN sees the company-wide TXNS above.
const r = (day, t, s, a, time, ic, neg = false, att = false) => ({
  day,
  t,
  s,
  a,
  time,
  ic,
  neg,
  att,
})
const SENIOR_TXNS = [
  r(
    'Сьогодні',
    'Оплата від клієнта',
    'Дохід · Проєкт «Альфа»',
    '+4 800,00 USD',
    '11:05',
    'arrow-down-left',
  ),
  r(
    'Сьогодні',
    'Ліцензія IDE',
    'Витрата · Проєкт «Альфа»',
    '−24,90 USD',
    '09:40',
    'receipt',
    true,
    true,
  ),
  r(
    'Вчора',
    'Виплата за жовтень',
    'Виплата · Проєкт «Альфа»',
    '−2 400,00 USD',
    '18:10',
    'wallet',
    true,
  ),
  r(
    'Вчора',
    'Тестові пристрої',
    'Витрата · Проєкт «Альфа»',
    '−180,00 USD',
    '12:30',
    'receipt',
    true,
    true,
  ),
  r(
    '9 листопада',
    'Оплата від клієнта',
    'Дохід · Проєкт «Альфа»',
    '+3 900,00 USD',
    '10:00',
    'arrow-down-left',
  ),
  r(
    '9 листопада',
    'Хмарний хостинг',
    'Витрата · Проєкт «Альфа»',
    '−42,00 USD',
    '08:15',
    'receipt',
    true,
    true,
  ),
]
const DROP_TXNS = [
  r(
    'Сьогодні',
    'Надходження від клієнта',
    'Дохід · Проєкт «Бета»',
    '+2 600,00 USD',
    '10:20',
    'arrow-down-left',
  ),
  r('Вчора', 'Виплата частки', 'Виплата · Проєкт «Бета»', '−2 340,00 USD', '17:45', 'wallet', true),
  r(
    '6 листопада',
    'Надходження від клієнта',
    'Дохід · Проєкт «Бета»',
    '+2 600,00 USD',
    '09:30',
    'arrow-down-left',
  ),
  r(
    '6 листопада',
    'Виплата частки',
    'Виплата · Проєкт «Бета»',
    '−2 340,00 USD',
    '16:05',
    'wallet',
    true,
  ),
]
export const JUNIOR_TXNS = [
  r('Сьогодні', 'Зарплата за жовтень', 'Зарплата', '+1 200,00 USD', '12:00', 'wallet'),
  r('10 жовтня', 'Зарплата за вересень', 'Зарплата', '+1 200,00 USD', '12:00', 'wallet'),
  r('10 вересня', 'Зарплата за серпень', 'Зарплата', '+1 150,00 USD', '12:00', 'wallet'),
].map((x) => ({ ...x, tag: 'виплачено' })) // R3-23: the status leads the meta («виплачено · 12:00 · Зарплата»)
const ROLE_FINANCE = {
  SENIOR: [SENIOR_TXNS, ['Усі', 'Витрати', 'Доходи', 'Період ▾']],
  SENIOR_TEAMLESS: [SENIOR_TXNS, ['Усі', 'Витрати', 'Доходи', 'Період ▾']],
  DROP: [DROP_TXNS, ['Усі', 'Доходи', 'Виплати', 'Період ▾']],
  JUNIOR: [JUNIOR_TXNS, ['Усі', 'Період ▾']],
}

export function financeBody(role = 'ADMIN') {
  const [rows, chipList] = ROLE_FINANCE[role] ?? [
    TXNS,
    ['Усі', 'Витрати', 'Доходи', 'Проєкт ▾', 'Період ▾'],
  ]
  return `${searchField('Пошук транзакцій')}${chips(chipList)}${txnList(rows)}`
}

/** Interviews list body (HR): search, stage chips, people rows. */
export function interviewsBody() {
  return `${searchField('Пошук співбесід')}${chips(['Усі', 'HR-скринінг', 'Технічна', 'З клієнтом', 'Офер'])}${peopleList()}`
}
