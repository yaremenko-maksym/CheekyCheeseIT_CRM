// Owner decisions OD-1 … OD-5 (2026-11-29): the frames that define the replacement patterns once.
// Research: docs/design/research/2026-11-29-owner-design-rules.md. Rules: foundation.md §0 and primitives-v2 §12.0.
//   od-grid-*            OD-3: the column tracks per device class, drawn with track guides (base.mjs GUIDES).
//   od-state-*-375       OD-4: one screen in four states; geometry.mjs asserts header, toolbar, first column and
//                        primary action keep their boxes across the group.
//   od-row-variants-375  OD-1: the row anatomy with a status chip, a draft row, a long title, accessible names.
//   od-payer-*           OD-3: payer → receiver as a defined cell (two lines + icon slot on tablet, two columns
//                        on desktop), never a wrapping staircase.
//   od-button-stack-*    OD-4: a button sized by all its labels.
//   detail-panel-1440    OD-5: the detail pattern as the desktop panel beside the table.
import { icon, page, GUIDES, pendingBtn, phone, field } from './base.mjs'
import { topBar } from './mobile.mjs'
import { tabScreen, txnList, txnRow, txnRowSkeleton, searchField, chips, TXNS } from './mobile.mjs'
import { tablet, txnPane } from './tablet.mjs'
import { desktop, amt, deskToolbar } from './desktop.mjs'
import { detailPane, KEY, personPanel } from './detail.mjs'
import { userFields } from './prims-mobile.mjs'
import { moneyForm } from './money-form.mjs'

const grid = (html) => html.replaceAll('class="group"', 'class="group" data-grid')
const note = (t, style = '') =>
  `<div data-note class="t-cap" style="position:absolute;z-index:210;left:8px;right:8px;bottom:8px;padding:6px 8px;border-radius:6px;background:oklch(0.84 0.183 85.3 / 0.92);color:var(--primary-fg);font-weight:600;${style}">${t}</div>`
const M = (name, w, h, body) => ({ name, w, h, dpr: 2, html: page(body, { width: w }) })
const D = (name, w, h, body) => ({ name, w, h, dpr: 1, html: page(body, { width: w }) })

// ---- OD-4 (r10, R9-04 / R9-05) + owner 2026-11-29 empty states: ONE state pattern for every list and class ----
// Loading, empty, filtered, first run, error and loaded share the header, the toolbar, the primary action and the
// first row's slot. The skeleton is txnRow({ skeleton }). Every other state is ONE message row in the first row's
// slot: its icon on the lead track (phone, tablet) or in the first column (desktop table), never a centred hero.
//   empty    (a) typed quick actions, only the kinds the role may create («Додати витрату», «Додати дохід», «Переказ»)
//   filtered (g) a line naming what is filtered, and «Скинути фільтри»
//   firstrun (b) the very first run only (no records ever): a 3-step "how it works", then the quick actions
//   error    what failed, that nothing changed on the server, and «Повторити»
export const TOOLBAR = `${searchField('Пошук транзакцій')}${chips(['Усі', 'Витрати', 'Доходи', 'Проєкт ▾', 'Період ▾'])}`
const FILTERED_TOOLBAR = `${searchField('Пошук транзакцій')}${chips(['Усі', 'Витрати', 'Доходи', 'Проєкт «Альфа» ▾', 'Період ▾'], 1)}`
// The finance create kinds per role (nav.mjs QUICK_ADD: finance canCreate = ADMIN | SENIOR | DROP).
const KINDS = {
  ADMIN: ['Додати витрату', 'Додати дохід', 'Переказ'],
  SENIOR: ['Додати витрату', 'Додати дохід'],
  DROP: ['Додати витрату'],
}
const STEPS = [
  'Додайте витрату або дохід.',
  'Прикріпіть фото чека.',
  'Сума потрапить у підсумок дня.',
]
const sbtn = (l, touch, primary = false) =>
  `<button type="button" class="btn ${primary ? 'primary' : 'secondary'} sm" style="${touch ? 'font-size:15px;padding:0 14px' : 'font-size:13px'}">${l}</button>`
const actions = (list, touch) =>
  `<div class="row" style="gap:8px;flex-wrap:wrap;margin-top:12px">${list.map((l) => sbtn(l, touch)).join('')}</div>`
function stateMsg(k, { touch = true, role = 'ADMIN' } = {}) {
  const kinds = KINDS[role] || []
  const M = {
    empty: [
      'receipt',
      'Транзакцій поки немає',
      kinds.length ? 'Додайте першу:' : 'Нові транзакції з’являться тут.',
      actions(kinds, touch),
    ],
    filtered: [
      'search-x',
      'Нічого не знайдено',
      'Фільтри: витрати, проєкт «Альфа», листопад 2026.',
      actions(['Скинути фільтри'], touch),
    ],
    firstrun: [
      'sparkles',
      'Тут будуть ваші транзакції',
      'Як це працює:',
      `<ol class="t-foot" style="margin:8px 0 0;padding-left:20px;display:grid;gap:4px">${STEPS.map((x) => `<li>${x}</li>`).join('')}</ol>${actions(kinds, touch)}`,
    ],
    error: [
      'circle-alert',
      'Не вдалося завантажити транзакції',
      'Перевірте з’єднання. Дані на сервері не змінено.',
      `<div style="margin-top:12px">${pendingBtn('Повторити', 'Повторюємо', false, { cls: 'secondary sm', style: touch ? 'font-size:15px;padding:0 14px' : 'font-size:13px' })}</div>`,
    ],
  }
  return M[k]
}
export const msgRow = (k, opts = {}) => {
  const [ic, title, body, extra] = stateMsg(k, opts)
  return `<div class="lrow two txn" data-row style="--inset:64px${opts.menu ? ';--act:44px;padding-right:8px' : ''}"><div class="lead" data-track="lead">${icon(ic, { size: 18 })}</div><div class="col msg" style="grid-column:2 / 5;grid-row:1 / span 3;gap:4px;min-width:0"><div class="t-body" data-track="title" data-geo="col1" style="font-weight:600">${title}</div><div class="t-foot muted">${body}</div>${extra}</div></div>`
}
const SK_HEAD =
  '<div class="sechead"><span class="t-over"><span class="sk skb" style="width:72px;height:12px"></span></span></div>'
const HEAD = '<div class="sechead"><span class="t-over">Сьогодні</span></div>'
// R10-10 (r10): the skeleton breaks into sections where the loaded list does (3 rows, a section header, the rest),
// inside the same .txnlist as the loaded rows. R10-20: a message state keeps the section-header slot (same height)
// but draws no invented header text above it.
const BLANK_HEAD =
  '<div class="sechead" aria-hidden="true"><span class="t-over">\u00a0</span></div>'
const listBody = (
  k,
  { menu = false, role = 'ADMIN', g = (r) => `<div class="group" data-grid>${r}</div>` } = {},
) => {
  const wrap = (html) =>
    `<div class="txnlist" data-list${menu ? ' style="--act:44px"' : ''}>${html}</div>`
  const sk = (i) => txnRow(null, { skeleton: true, i, menu })
  return k === 'loading'
    ? `<div role="status" aria-label="Завантаження транзакцій">${wrap(`${SK_HEAD}${g([0, 1, 2].map(sk).join(''))}${SK_HEAD}${g([3, 4].map(sk).join(''))}`)}</div>`
    : wrap(`${BLANK_HEAD}${g(msgRow(k, { menu, role }))}`)
}

/** Phone (375 / 320): the Фінанси tab in a state. */
export const stateScreen = (k, w = 375, h = 812, role = 'ADMIN') =>
  tabScreen({
    w,
    h,
    role,
    active: '/finance',
    title: 'Фінанси',
    body: `${k === 'filtered' ? FILTERED_TOOLBAR : TOOLBAR}${k === 'loaded' ? txnList(TXNS) : listBody(k, { role })}`,
  })

/** Tablet 768 (one pane, touch): the same pattern inside the list pane, rows with the «…» track. */
export const stateTablet = (k, w = 768, h = 1024) =>
  tablet({
    w,
    h,
    list: txnPane(
      listBody(k, {
        menu: true,
        g: (r) => `<div class="group" data-grid>${r}</div>`,
      }),
      k === 'filtered' ? ['Усі', 'Витрати', 'Доходи', 'Проєкт «Альфа» ▾'] : undefined,
    ),
  })

/** Desktop 1440: the table keeps its header row and every track; the message is the first body row. */
export function stateDesktop(k, w = 1440, h = 900) {
  if (k === 'loading') return desktop({ w, h, skeleton: true })
  const [ic, title, body, extra] = stateMsg(k, { touch: false })
  const msg = `<div class="row" style="gap:12px;align-items:flex-start;padding:4px 0;white-space:normal"><span class="muted" data-geo="col1" style="display:grid;place-items:center;width:20px;height:20px;flex:none">${icon(ic, { size: 18 })}</span><div class="col" style="gap:4px;min-width:0"><div style="font-weight:600">${title}</div><div class="t-foot muted">${body}</div>${extra}</div></div>`
  // R12-09: a filtered result keeps its applied filters visible and counts the result; an error has no count.
  const set = { Тип: 'Витрати', Проєкт: 'Проєкт: Альфа', Період: 'Листопад 2026' }
  const out = desktop({
    w,
    h,
    message: msg,
    openFilter: k === 'filtered' ? set : {},
    count:
      k === 'filtered' ? '0 транзакцій' : k === 'error' ? 'Кількість недоступна' : '312 транзакцій',
  })
  return k === 'filtered' ? out.replaceAll('aria-expanded="true"', 'aria-expanded="false"') : out
}

// ---- OD-1 / OD-3: the phone row anatomy and its variants ---------------------------------------------------
function rowVariants() {
  const rows = [
    TXNS[0],
    { ...TXNS[2] },
    { ...TXNS[3] },
    {
      t: 'Підписка на дизайн-інструмент',
      s: 'Витрата · Проєкт «Гамма»',
      a: '−29,00 USD',
      time: '08:00',
      ic: 'receipt',
      neg: true,
    },
    { ...TXNS[4], tag: 'Чернетка', warn: true },
    { ...TXNS[1], match: true },
  ]
  const body = `${TOOLBAR}<div class="sechead"><span class="t-over">Сьогодні</span></div><div class="group" data-grid>${rows.map((r) => txnRow(r)).join('')}</div>`
  return (
    tabScreen({ w: 375, h: 812, role: 'ADMIN', active: '/finance', title: 'Фінанси', body }) +
    note(
      'Рядок 1: назва й сума; рядок 2: тип, за ним проєкт, коли вміщається; статус і час справа. Довга назва переноситься. Доступна назва: «Оренда офісу, витрата, проєкт «Альфа», 14:20, мінус 1 200,00 USD».',
      'bottom:118px',
    ) +
    GUIDES
  )
}

// ---- OD-3: payer → receiver ---------------------------------------------------------------------------------
const PAY = [
  ['Компанія', 'Олег Ткач', 'Проєкт «Альфа»', '−2 150,00 USD'],
  ['Клієнт «Нортвінд Трейдинг Інтернешнл»', 'Компанія', 'Проєкт «Бета»', '+4 800,00 USD', true],
  ['Компанія', 'Вікторія Кравченко-Мельниченко', 'Проєкт «Гамма»', '−1 640,00 USD'],
]
function payerTablet() {
  // Tablet: one cell, payer on line 1, receiver on line 2 behind a fixed 16 px direction slot, so both names start
  // on one x; each line clamps to one line inside its track. Project and amount have their own tracks.
  const row = ([p, r, pr, a, pos]) =>
    `<div data-row style="display:grid;grid-template-columns:minmax(0,1fr) 160px 132px;column-gap:16px;align-items:center;min-height:64px;padding:8px 16px;border-top:1px solid var(--separator)"><div data-track="учасник" class="col" style="gap:2px;min-width:0"><div class="row" style="gap:8px;min-width:0"><span style="width:16px;flex:none"></span><span class="t-sub trunc">${p}</span></div><div class="row" style="gap:8px;min-width:0"><span class="muted" style="width:16px;flex:none;display:grid">${icon('corner-down-right', { size: 16 })}</span><span class="t-sub trunc">${r}</span></div></div><div data-track="проєкт" class="t-foot muted trunc">${pr}</div><div data-track="сума" data-edge="end" class="amount ${pos ? 'pos' : ''}" style="text-align:right">${a}</div></div>`
  const head = `<div style="display:grid;grid-template-columns:minmax(0,1fr) 160px 132px;column-gap:16px;height:36px;align-items:center;padding:0 16px" class="t-cap muted"><span style="padding-left:24px">Платник і отримувач</span><span>Проєкт</span><span style="text-align:right">Сума</span></div>`
  return `<div class="device touch" style="width:768px;height:420px;padding:24px">${'<div class="t-title" style="margin-bottom:16px">Виплати</div>'}<div data-grid class="group" style="margin:0">${head}${PAY.map(row).join('')}</div></div>${GUIDES}`
}
function payerDesktop() {
  // Desktop: two columns «Платник» and «Отримувач», one fact per column, one line each with an ellipsis and the
  // full name in the accessible name and tooltip (a fixed 40 px table row, research Q3).
  const cols =
    '<colgroup><col style="width:96px"><col><col><col style="width:180px"><col style="width:168px"></colgroup>'
  const th = ['Дата', 'Платник', 'Отримувач', 'Проєкт', 'Сума']
    .map((h, i) => `<th style="text-align:${i === 4 ? 'right' : 'left'}">${h}</th>`)
    .join('')
  const tr = PAY.map(
    ([p, r, pr, a, pos], i) =>
      `<tr data-row><td class="num muted">${['10.11', '10.11', '09.11'][i]}</td><td class="trunc" title="${p}">${p}</td><td class="trunc" title="${r}">${r}</td><td class="muted trunc">${pr}</td><td class="num" style="text-align:right;font-weight:600;${pos ? 'color:var(--positive)' : ''}">${amt(a)}</td></tr>`,
  ).join('')
  return `<style>th{height:36px;padding:0 12px;font-size:12px;font-weight:600;color:var(--muted-fg);border-bottom:1px solid var(--border)}td{height:40px;padding:0 12px;border-bottom:1px solid var(--separator);font-size:14px;overflow-wrap:anywhere}</style><div class="device" style="width:1024px;height:300px;padding:24px 32px"><div class="t-title" style="margin-bottom:16px">Виплати</div><div style="border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden"><table data-grid style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${cols}<thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div></div>${GUIDES}`
}

// ---- OD-4: a button keeps its width for all its labels -----------------------------------------------------
function buttonStack() {
  const cell = (on, cap) =>
    `<div class="col" style="gap:8px;align-items:flex-start"><span class="t-cap muted" data-note>${cap}</span>${pendingBtn('Зберегти', 'Зберігаємо', on === 1, { style: 'height:36px;font-size:14px;padding:0 14px;border-radius:9px' })}</div>`
  return `<div class="device" style="width:640px;height:200px;padding:32px;flex-direction:row;gap:48px">${cell(0, 'Готово до збереження')}${cell(1, 'Збереження триває')}</div>`
}

// ---- OD-4 (forms, r10): a blur error never pushes the next field --------------------------------------------
// Two frames of one form: idle, and the email field left with an error. geometry.mjs compares the next field's box.
function formPair(error) {
  // R10-16: the one user-form fixture, with its submit footer; `error` leaves the personal email with the one message
  const f = userFields({
    focus: error ? '' : 'up',
    err: error ? 'up' : '',
    ids: { un: 'f1', ue: 'f2', up: 'f3', ph: 'f4', ur: 'f5', ut: 'f6' },
  }).join('')
  return phone({
    w: 375,
    h: 812,
    inner: `${topBar({ back: true, title: 'Новий користувач', bell: false, search: false })}<div class="content col" style="padding:16px;gap:12px">${f}</div><div style="position:absolute;left:0;right:0;bottom:0;padding:8px 16px 42px;background:var(--popover);border-top:1px solid var(--border)">${pendingBtn('Додати', 'Додаємо', false, { style: 'width:100%;min-height:48px' })}</div>`,
  })
}

// R10-19: a small users table for the person panel's host page (the users screen spec owns the real one).
const USERS = [
  ['Ірина Мельник', 'Джуніор', 'Команда «Альфа»'],
  ['Олексій Коваленко', 'Сеньйор', 'Команда «Альфа»'],
  ['Оксана Бойко', 'HR', 'Без команди'],
  ['Денис Мороз', 'Дроп', 'Команда «Бета»'],
]
function usersTable() {
  const tr = USERS.map(
    ([n, r, t], i) =>
      `<tr data-row ${i === 0 ? 'aria-selected="true" style="background:var(--raised)"' : ''}><td>${n}</td><td class="muted">${r}</td><td class="muted">${t}</td></tr>`,
  ).join('')
  return `${deskToolbar({ ph: 'Пошук користувачів', count: '4 користувачі', filters: ['Роль', 'Команда'], mainW: 1192 })}<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)"><table data-grid style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;font-size:14px"><colgroup><col><col style="width:160px"><col style="width:220px"></colgroup><thead><tr><th style="text-align:left">Ім’я</th><th style="text-align:left">Роль</th><th style="text-align:left">Команда</th></tr></thead><tbody>${tr}</tbody></table></div>`
}

// ---- OD-5: the detail panel beside the desktop table --------------------------------------------------------
const PANEL_W = 480 // primitives-v2 §2: the non-modal panel at ≥ 1440
const detailPanel = () =>
  `<aside aria-label="Деталі транзакції" class="col" style="width:${PANEL_W}px;flex:none;border-left:1px solid var(--border);background:var(--bg)">${detailPane({ key: KEY.panel, pad: 24 })}</aside>`

export function frames() {
  return [
    M('od-row-variants-375', 375, 812, rowVariants()),
    M(
      'od-grid-375',
      375,
      812,
      tabScreen({
        w: 375,
        h: 812,
        role: 'ADMIN',
        active: '/finance',
        title: 'Фінанси',
        body: `${TOOLBAR}${grid(txnList(TXNS))}`,
      }) + GUIDES,
    ),
    D('od-grid-768', 768, 1024, grid(tablet({ w: 768, h: 1024 })) + GUIDES),
    D('od-grid-1000', 1000, 768, grid(tablet({ w: 1000, h: 768 })) + GUIDES),
    D('od-grid-1024', 1024, 768, desktop({ w: 1024, h: 768 }) + GUIDES),
    D('od-grid-1440', 1440, 900, desktop({ w: 1440, h: 900 }) + GUIDES),
    D(
      'od-grid-1440-panel',
      1440,
      900,
      desktop({ w: 1440, h: 900, panel: detailPanel(), panelW: PANEL_W }) + GUIDES,
    ),
    D(
      'detail-person-panel-1440',
      1440,
      900,
      // R10-19: hosted on Користувачі, the selected user's row is the panel's record
      desktop({
        w: 1440,
        h: 900,
        active: '/users',
        crumb: ['Люди', 'Користувачі'],
        cta: 'Новий користувач',
        content: usersTable(),
        panel: `<aside aria-label="Профіль: Ірина Мельник" class="col" style="width:${PANEL_W}px;flex:none;border-left:1px solid var(--border);background:var(--bg)">${personPanel()}</aside>`,
        panelW: PANEL_W,
      }),
    ),
    D(
      'detail-panel-1440',
      1440,
      900,
      desktop({ w: 1440, h: 900, panel: detailPanel(), panelW: PANEL_W }),
    ),
    D('od-payer-768', 768, 420, payerTablet()),
    D('od-payer-1024', 1024, 300, payerDesktop()),
    D('od-button-stack', 640, 200, buttonStack()),
    // R10-02: one sheet, USD and USDT, receipt empty: geometry.mjs compares the header, the Вид control, the amount
    // and the save bar (nothing moves when the currency switches)
    M('od-sheet-usd-375', 375, 812, moneyForm({ w: 375, h: 812, receipt: 'empty', cur: 'USD' })),
    // R11-02 pairs: a USD file (vs USDT file) and a finished upload (vs the failed one) at the 60 px slot.
    M(
      'od-sheet-file-375',
      375,
      812,
      moneyForm({ w: 375, h: 812, receipt: 'uploading', cur: 'USD' }),
    ),
    // R12-05: a clean finished receipt is no draft, so the sheet keeps its «Скасувати» chrome.
    M('od-sheet-done-375', 375, 812, moneyForm({ w: 375, h: 812, receipt: 'done', cur: 'USD' })),
    M('od-form-idle-375', 375, 812, formPair(false)),
    M('od-form-error-375', 375, 812, formPair(true)),
  ]
}
