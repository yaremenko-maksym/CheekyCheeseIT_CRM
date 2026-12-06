// Home blocks: one function per block, the same markup on every class; the class only changes columns.
import { icon } from '../../../_foundation/assets/src/base.mjs'
import { txnRow } from '../../../_foundation/assets/src/mobile.mjs'
import { stateBlock } from '../../../_foundation/assets/src/mobile-overlays.mjs'
import {
  money,
  plural,
  card,
  retry,
  ADMIN_KPIS,
  ADMIN_TX,
  SENIOR,
  SENIOR_ROWS,
  APPROVALS,
  HR_KPIS,
  DROP,
  DROP_ROWS,
  DROP_APPROVALS,
} from './data.mjs'

// Skeleton = the real block with its text painted as bars (OD-4: same geometry by construction).
export const SKEL_CSS = `<style>.skel :is(.t-over,.t-foot,.t-body,.t-head,.t-title,.amount,.kv-l,.kv-v,.kpi-v,.pill,.btn,.lead,.bar,.spark){color:transparent!important;background:linear-gradient(90deg,oklch(0.2 0 0),oklch(0.24 0 0),oklch(0.2 0 0))!important;border-color:transparent!important;border-radius:6px;box-shadow:none!important}.skel :is(svg,i){visibility:hidden}.skel h2.grow{flex:none}</style>`

// A grouped list on the screen's own margins (no inset, keeps its frame below 360 px too).
export const GROUP_ST = 'margin:0;border:1px solid var(--border);border-radius:var(--r-xl)'
// Every section header is one 24 px row (title + optional trailing action), so split columns start level.
export const h2 = (t, toolbar = '') =>
  `<div class="row" style="height:24px;gap:8px;margin-bottom:8px"><h2 class="t-over grow" style="margin:0">${t}</h2>${toolbar}</div>`

// ---------- KPI: key / value rows on the phone, tiles from 640 ----------
// A row: label wraps in its track, the value is a fixed trailing track (never wraps, never cut, OD-7).
const kvRow = (label, value, sub = '') =>
  `<div class="lrow" data-row style="align-items:flex-start;min-height:48px;padding-top:12px;padding-bottom:12px"><div class="grow"><div class="t-body kv-l">${label}</div>${sub ? `<div class="t-foot muted kv-l">${sub}</div>` : ''}</div><span class="amount num kv-v" data-track="amount" data-edge="end" style="white-space:nowrap;line-height:22px">${value}</span></div>`
const tile = (label, value, sub = '') =>
  `<div class="col" data-tile style="gap:6px;padding:14px 16px;background:var(--card);border:1px solid var(--border);border-radius:var(--r-xl);min-width:0"><div class="t-foot muted kv-l" style="min-height:36px">${label}</div><div class="kpi-v num" style="font-size:22px;line-height:28px;font-weight:650;letter-spacing:-0.01em;white-space:nowrap">${value}</div><div class="t-foot muted kv-l" style="min-height:18px">${sub}</div></div>`

export function kpis(items, { phone = true, cols = 4, label = 'Зведення' } = {}) {
  if (phone)
    return `<section aria-label="${label}">${h2(label)}<div class="group" data-grid style="${GROUP_ST}">${items.map((x) => kvRow(x.label, x.value, x.sub)).join('')}</div></section>`
  return `<section aria-label="${label}">${h2(label)}<div data-grid style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:12px">${items.map((x) => tile(x.label, x.value, x.sub)).join('')}</div></section>`
}

export const KPI = {
  ADMIN: () => ADMIN_KPIS.map((x) => ({ label: x.label, value: String(x.v) })),
  SENIOR: () => [
    {
      label: 'Активні проєкти',
      value: String(SENIOR.activeProjects.length),
      sub: 'Проєкти, де ви сеньйор',
    },
    {
      label: 'Дохід за місяць',
      value: money(SENIOR.thisMonth),
      sub: `Усього ${money(SENIOR.total)}`,
    },
    {
      label: 'Очікують виплати',
      value: String(SENIOR.pendingPayouts.count),
      sub: money(SENIOR.pendingPayouts.amount),
    },
  ],
  HR: () => HR_KPIS.map((x) => ({ label: x.label, value: String(x.v), sub: x.sub })),
  DROP: () => [
    { label: 'Активні проєкти', value: String(DROP.projects), sub: 'Проєкти, де ви дроп' },
    {
      label: 'Мій баланс (частка)',
      value: money(DROP.balance),
      sub: `Частка ${DROP.sharePercent} %`,
    },
    {
      label: 'Очікує виплати',
      value: money(DROP.obligation.amount),
      sub: `${DROP.obligation.count} ${plural(DROP.obligation.count, { one: 'зобов’язання', few: 'зобов’язання', many: 'зобов’язань', other: 'зобов’язання' })}`,
    },
    { label: 'Доходи в роботі', value: String(DROP.pendingIncomes), sub: 'Очікують валідації' },
  ],
}

// ---------- Money rows (foundation txnRow: title + amount on line 1, type + status on line 2) ----------
// Row actions are secondary: the screen keeps one primary (the shell's «+» / the share strip). Stable widths (OD-4).
// Owner R4: the action sits in one fixed trailing column on every row (a button wide, «…» on the phone),
// never stacked under the name; rows without an action keep the empty column, so amounts stay on one edge.
const actBtn = (label, t) =>
  `<button type="button" class="btn secondary sm act-wide" style="width:188px">${icon(label === 'Створити виплату' ? 'hand-coins' : 'wallet', { size: 15 })}${label}</button><button type="button" class="iconbtn act-narrow" aria-haspopup="menu" aria-label="Дії: ${t}" style="width:44px;height:44px">${icon('ellipsis', { size: 20 })}</button>`
// txnRow hides the project when it draws an action; home keeps it (legacy «Учасник / Проєкт»), so the action
// goes into the same grid slot (row 3, text column) after the row is built.
const withAction = (html, a) =>
  a ? html.replace(/<\/div>$/, `<span data-slot="action" class="rowact">${a}</span></div>`) : html
const row = (r, { showProj = true } = {}) =>
  withAction(rowBase(r, showProj), r.act ? actBtn(r.act, r.t) : '')
const rowBase = (r, showProj) =>
  txnRow({
    t: r.t,
    s: showProj && r.proj ? `${r.type} · Проєкт «${r.proj}»` : r.type,
    a: money(r.a),
    ic: r.ic,
    neg: true,
    tag: r.st,
    warn: /Очікує/.test(r.st),
  })

export function txList({ title, rows, showProj = true, empty = null, toolbar = '' }) {
  const body = rows.length
    ? `<div class="group txnlist" data-list data-grid style="${GROUP_ST}">${rows.map((r) => row(r, { showProj })).join('')}</div>`
    : `<div class="group" style="${GROUP_ST};padding:20px 16px 24px">${empty}</div>`
  return `<section aria-label="${title}">${h2(title, toolbar)}${body}</section>`
}

// Owner R7: an empty state is a centred block (one line of text, one button); the FAB hides meanwhile.
const emptyLine = (text, action = '') =>
  `<div class="col" style="gap:14px;align-items:center;text-align:center;padding:12px 0"><div class="t-body muted" style="max-width:420px">${text}</div>${action}</div>`

export const ADMIN_LIST = ({ empty = false } = {}) =>
  txList({
    title: 'Активні транзакції',
    rows: empty ? [] : ADMIN_TX,
    empty: emptyLine('Активних транзакцій немає. Усі виплати проведено.'),
  })

const inProgress = (rows, { empty = false } = {}) =>
  txList({
    title: 'Транзакції в роботі',
    rows: empty ? [] : rows,
    showProj: false,
    empty: emptyLine(
      'Немає транзакцій у роботі. Додайте дохід, щоб почати.',
      `<button type="button" class="btn secondary">${icon('plus', { size: 16 })}Додати дохід</button>`,
    ),
    toolbar: empty
      ? ''
      : `<button type="button" class="btn ghost sm" style="margin:-10px 0;padding-right:0">${icon('plus', { size: 15 })}Додати дохід</button>`,
  })
export const SENIOR_LIST = (o) => inProgress(SENIOR_ROWS, o)
export const DROP_LIST = (o) => inProgress(DROP_ROWS, o)

// ---------- «Очікують вашого рішення»: project share approvals (GET /api/pending) ----------
export function approvals(list = APPROVALS, { cls = 'phone', cols = 3 } = {}) {
  if (!list.length) return ''
  // Owner R5 + pending Q1: project + client, the key fact large as «Було / Стане» (the card is the confirm, one
  // click), «Пропонує» / «Сеньйор» as a label/value grid, «Відхилити» left of «Підтвердити». Labels carry
  // kv-l / kv-v, so the skeleton paints them as bars too (owner R8). Owner 2026-12-06 («where is the grid»):
  // desktop puts the three parts on the «Зведення» column grid; tablet two columns + an equal-halves action row.
  const head = (x) =>
    `<div class="row" style="gap:4px 10px;flex-wrap:wrap;align-items:baseline"><span class="t-body" style="font-weight:600">Проєкт «${x.project}»</span><span class="t-foot muted">${x.company}</span></div>`
  const kv = (x) =>
    `<dl data-kv class="t-foot" style="margin:0;display:grid;grid-template-columns:max-content minmax(0,1fr);column-gap:16px;row-gap:6px"><dt class="muted kv-l">Пропонує</dt><dd class="kv-v" style="margin:0">${x.proposer}</dd><dt class="muted kv-l">Сеньйор</dt><dd class="kv-v" style="margin:0">${x.senior}</dd></dl>`
  const share = (x) =>
    `<div class="col" style="gap:6px"><span class="t-foot muted kv-l">Ваша частка</span><dl data-compare class="row" style="margin:0;gap:24px;align-items:flex-start"><div class="col" style="gap:2px"><dt class="t-foot muted kv-l">Було</dt><dd class="kpi-v num muted" style="margin:0;font-size:22px;line-height:28px;font-weight:500"><s>${x.was} %</s></dd></div><div class="col" style="gap:2px"><dt class="t-foot muted kv-l">Стане</dt><dd class="kpi-v num" style="margin:0;font-size:22px;line-height:28px;font-weight:650">${x.share} %</dd></div></dl></div>`
  const reject = (w = 'width:120px') =>
    `<button type="button" class="btn secondary sm" style="${w}">Відхилити</button>`
  const confirm = (w = 'width:140px') =>
    `<button type="button" class="btn primary sm" style="${w}">${icon('check', { size: 15 })}Підтвердити</button>`
  let item
  let wrap = `${GROUP_ST};border-color:oklch(0.38 0.07 55)`
  if (cls === 'desk') {
    // The «Зведення» grid: the same width, the same tracks, the same 12 px gap; a cell is inset like a tile
    // (1 px border + 16 px padding), and the card's border is drawn inside its box, so the tracks match exactly.
    wrap =
      'margin:0;border:0;border-radius:var(--r-xl);box-shadow:inset 0 0 0 1px oklch(0.38 0.07 55);overflow:hidden'
    item = (x) =>
      `<div data-row data-dcard style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));column-gap:12px;align-items:center"><div data-dcol="0" class="col" style="gap:10px;padding:16px 17px">${head(x)}${kv(x)}</div><div data-dcol="1" style="padding:16px 17px">${share(x)}</div><div data-dcol="2" data-dend class="row" style="grid-column:3 / -1;gap:8px;justify-content:flex-end;padding:16px 17px">${reject()}${confirm()}</div></div>`
  } else if (cls === 'tablet') {
    // Tablet: the «Зведення» tracks (2 or 3); the info takes all but the last, «Було / Стане» the last; the actions
    // are two equal halves across the card (the dialog footer rule).
    wrap =
      'margin:0;border:0;border-radius:var(--r-xl);box-shadow:inset 0 0 0 1px oklch(0.38 0.07 55);overflow:hidden'
    item = (x) =>
      `<div data-row data-dcard style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));column-gap:12px;align-items:start"><div data-dcol="0" class="col" style="grid-column:1 / span ${cols - 1};gap:10px;padding:16px 17px 12px">${head(x)}${kv(x)}</div><div data-dcol="${cols - 1}" style="padding:16px 17px 12px">${share(x)}</div><div data-dcol="0" data-dend style="grid-column:1 / -1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:4px 17px 16px">${reject('width:100%')}${confirm('width:100%')}</div></div>`
  } else
    item = (x) =>
      `<div class="lrow" data-row style="flex-direction:column;align-items:stretch;gap:12px;padding:14px 16px">${head(x)}${share(x)}${kv(x)}<div class="row" style="gap:8px;justify-content:flex-end">${reject()}${confirm()}</div></div>`
  return `<section aria-label="Очікують вашого рішення"><div class="row" style="height:24px;gap:6px;margin-bottom:12px;color:var(--warning)">${icon('clock', { size: 14 })}<h2 class="t-over" style="margin:0;color:var(--warning)">Очікують вашого рішення</h2></div><div class="group" style="${wrap}">${list.map(item).join('')}</div></section>`
}
export const DROP_APPROVALS_BLOCK = (o) => approvals(DROP_APPROVALS, o)

// ---------- SENIOR: company share strip (CompanySharePayoutStrip) ----------
export const shareStrip = () =>
  card(
    `<div class="row" style="gap:12px;align-items:flex-start;padding:14px 16px;flex-wrap:wrap"><div class="col grow" style="gap:2px;min-width:180px"><div class="t-foot muted">Частка CheekyCheeseIT до сплати</div><div class="amount num" style="font-size:22px;line-height:28px">${money(SENIOR.companyShare)}</div><div class="t-foot muted">За перевіреними доходами, які ще не включено в заявку на виплату</div></div><button type="button" class="btn primary" style="min-width:132px;align-self:center">${icon('wallet', { size: 16 })}Оплатити</button></div>`,
    'box-shadow:inset 3px 0 0 var(--primary)',
    'Частка CheekyCheeseIT до сплати',
  )

// ---------- SENIOR: earnings (EarningsStatsBlock) ----------
export function earnings({ W = 343 } = {}) {
  const max = Math.max(...SENIOR.history.map(([, v]) => v))
  const n = SENIOR.history.length
  const bw = Math.floor((W - 34 - (n - 1) * 8) / n)
  const bars = SENIOR.history
    .map(
      ([m, v], i) =>
        `<div class="col" style="width:${bw}px;gap:4px;align-items:center"><div style="height:64px;display:flex;align-items:flex-end;width:100%"><div class="spark" style="width:100%;height:${Math.round((v / max) * 64)}px;border-radius:4px;background:${i === n - 1 ? 'var(--chart-1)' : 'oklch(0.42 0.06 85)'}"></div></div><span class="t-cap muted" style="font-size:11px;line-height:14px${i === n - 1 ? ';color:var(--fg);font-weight:600' : ''}">${m}</span></div>`,
    )
    .join('')
  const p = SENIOR.progress
  const proj = SENIOR.activeProjects
    .map(
      (x) =>
        `<div class="lrow" data-row style="padding:8px 0;--inset:0px;align-items:flex-start"><div class="grow"><div class="t-body" style="font-weight:500">${x.name}</div><div class="t-foot muted">${x.company}</div></div><span class="num t-body" data-track="amount" data-edge="end" style="white-space:nowrap">${x.share} %</span></div>`,
    )
    .join('')
  return `<section aria-label="Мій заробіток">${h2('Мій заробіток')}${card(
    `<div style="padding:14px 16px 4px"><div class="t-foot muted">Усього зароблено за весь час</div><div class="amount num" style="font-size:28px;line-height:34px">${money(SENIOR.total)}</div><div class="t-foot" style="color:var(--positive)">${money(SENIOR.thisMonth, 'USD', { sign: true })} цього місяця</div>
    <div role="img" aria-label="Заробіток за останні 6 місяців, від ${money(SENIOR.history[0][1])} до ${money(SENIOR.thisMonth)}" class="row" style="gap:8px;margin-top:14px;align-items:flex-end">${bars}</div></div>
    <div style="padding:12px 16px;border-top:1px solid var(--separator);margin-top:12px"><div class="row" style="justify-content:space-between"><span class="t-foot muted">Надходження від компаній за цей місяць</span><span class="t-foot num" style="font-weight:600">${p.received} з ${p.total}</span></div><div role="progressbar" aria-valuenow="${p.received}" aria-valuemin="0" aria-valuemax="${p.total}" aria-label="Надходження від компаній за цей місяць" style="height:6px;border-radius:3px;background:var(--surface);margin-top:8px;overflow:hidden"><div class="bar" style="height:100%;width:${(p.received / p.total) * 100}%;background:var(--positive)"></div></div></div>
    <div style="padding:4px 16px 8px;border-top:1px solid var(--separator)"><div class="row" style="justify-content:space-between;padding-top:10px"><span class="t-over">Мої проєкти</span><span class="t-over">Ваша частка</span></div>${proj}</div>`,
  )}</section>`
}

// ---------- States ----------
export const errorCard = ({ touch = true, offline = false } = {}) =>
  card(
    stateBlock({
      ic: offline ? 'wifi-off' : 'cloud-alert',
      tone: offline ? 'var(--muted-fg)' : 'var(--destructive)',
      role: offline ? 'status' : 'alert',
      title: offline ? 'Немає з’єднання' : 'Не вдалося завантажити зведення',
      text: offline
        ? 'Зведення з’явиться, щойно мережа повернеться.'
        : 'Оновіть сторінку або спробуйте пізніше.',
      action: retry({ touch, disabled: offline }),
    }).replace('padding:56px 32px 0', 'padding:28px 24px 24px'),
  )

export const offlineStrip = () =>
  `<div role="status" class="row t-foot" style="gap:8px;padding:10px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border)">${icon('wifi-off', { size: 16 })}<span class="grow">Немає з’єднання. Показано дані на 14:32.</span></div>`

// Owner 2026-12-05 (share proposal): after the one-click «Підтвердити» the card leaves and a success toast
// says so. Owner 2026-12-06: a success with no undo keeps today's toast style (foundation .toast, as the
// pending screen's «Підтверджено»), not the undo snackbar. Phone: above the tab bar, clear of the FAB.
export const confirmedToast = (phone, bottom) =>
  `<div data-ov data-float class="toast" role="status" style="${phone ? `right:80px;bottom:${bottom}px` : `left:auto;right:24px;width:340px;bottom:${bottom}px`}"><span style="color:var(--positive);display:grid;flex:none">${icon('check', { size: 18 })}</span><span class="grow">Частку підтверджено</span></div>`
