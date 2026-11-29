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
import { icon, page, GUIDES, btnStack, phone, field } from './base.mjs'
import { topBar } from './mobile.mjs'
import { tabScreen, txnList, txnRow, txnRowSkeleton, searchField, chips, TXNS } from './mobile.mjs'
import { tablet } from './tablet.mjs'
import { desktop, amt } from './desktop.mjs'
import { detailPane, KEY } from './detail.mjs'

const grid = (html) => html.replaceAll('class="group"', 'class="group" data-grid')
const note = (t, style = '') =>
  `<div data-note class="t-cap" style="position:absolute;z-index:210;left:8px;right:8px;bottom:8px;padding:6px 8px;border-radius:6px;background:oklch(0.84 0.183 85.3 / 0.92);color:var(--primary-fg);font-weight:600;${style}">${t}</div>`
const M = (name, w, h, body) => ({ name, w, h, dpr: 2, html: page(body, { width: w }) })
const D = (name, w, h, body) => ({ name, w, h, dpr: 1, html: page(body, { width: w }) })

// ---- OD-4: one phone screen, four states -------------------------------------------------------------------
const TOOLBAR = `${searchField('Пошук транзакцій')}${chips(['Усі', 'Витрати', 'Доходи', 'Проєкт ▾', 'Період ▾'])}`
// The message block sits where the list sits: the day header's slot and the row's lead track (16 + 16 px), so
// nothing above it or at its left line moves between states.
const message = (ic, title, body, action = '') =>
  `<div class="sechead"><span class="t-over">Сьогодні</span></div><div class="group" data-grid><div class="lrow two" data-row style="align-items:flex-start;padding-top:16px;padding-bottom:16px"><div class="lead" data-track="lead" data-geo="col1">${icon(ic, { size: 18 })}</div><div class="grow col" style="gap:4px;min-width:0"><div class="t-body" style="font-weight:600">${title}</div><div class="t-foot muted">${body}</div>${action}</div></div></div>`
const STATES = {
  loaded: () => grid(txnList(TXNS.slice(0, 5))),
  loading: () =>
    `<div role="status" aria-label="Завантаження транзакцій"><div class="sechead"><span class="sk" style="display:block;width:72px;height:12px"></span></div><div class="group" data-grid aria-hidden="true">${[0, 1, 2, 3, 4].map(txnRowSkeleton).join('')}</div></div>`,
  empty: () =>
    message('receipt', 'Транзакцій поки немає', 'Додайте першу кнопкою «Нова транзакція» внизу.'),
  error: () =>
    message(
      'circle-alert',
      'Не вдалося завантажити транзакції',
      'Перевірте з’єднання. Дані на сервері не змінено.',
      `<div style="margin-top:8px">${btnStack(['Повторити', 'Повторюємо…'], 0, { cls: 'secondary', style: 'height:44px;font-size:15px' })}</div>`,
    ),
}
const stateFrames = () =>
  Object.entries(STATES).map(([k, body]) =>
    M(
      `od-state-${k}-375`,
      375,
      812,
      tabScreen({
        w: 375,
        h: 812,
        role: 'ADMIN',
        active: '/finance',
        title: 'Фінанси',
        body: `${TOOLBAR}${body()}`,
      }),
    ),
  )

// ---- OD-1 / OD-3: the phone row anatomy and its variants ---------------------------------------------------
function rowVariants() {
  const rows = [
    TXNS[0],
    { ...TXNS[2] },
    { ...TXNS[3] },
    {
      t: 'Підписка на сервіс для дизайну інтерфейсів і прототипів',
      s: 'Витрата · Проєкт «Гамма» для клієнта з Нідерландів',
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
      'Рядок: назва до 2 рядків і сума; рядок 2: тип (72 px), проєкт, статус, час. Доступна назва: «Оренда офісу, витрата, проєкт «Альфа», 14:20, мінус 1 200,00 USD».',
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
  return `<style>th{height:36px;padding:0 12px;font-size:12px;font-weight:600;color:var(--muted-fg);border-bottom:1px solid var(--border)}td{height:40px;padding:0 12px;border-bottom:1px solid var(--separator);font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style><div class="device" style="width:1024px;height:300px;padding:24px 32px"><div class="t-title" style="margin-bottom:16px">Виплати</div><div style="border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden"><table data-grid style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${cols}<thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div></div>${GUIDES}`
}

// ---- OD-4: a button keeps its width for all its labels -----------------------------------------------------
function buttonStack() {
  const cell = (on, cap) =>
    `<div class="col" style="gap:8px;align-items:flex-start"><span class="t-cap muted" data-note>${cap}</span>${btnStack(['Зберегти', 'Зберігаємо…'], on, { style: 'height:36px;font-size:14px;padding:0 14px;border-radius:9px' })}</div>`
  return `<div class="device" style="width:640px;height:200px;padding:32px;flex-direction:row;gap:48px">${cell(0, 'Готово до збереження')}${cell(1, 'Збереження триває')}</div>`
}

// ---- OD-4 (forms, r10): a blur error never pushes the next field --------------------------------------------
// Two frames of one form: idle, and the email field left with an error. geometry.mjs compares the next field's box.
function formPair(error) {
  const f = [
    field({ id: 'f1', label: 'Ім’я та прізвище', value: 'Ірина Мельник' }),
    field({
      id: 'f2',
      label: 'Особистий email',
      value: 'iryna.m@',
      state: error ? 'error' : '',
      err: error ? 'Перевірте адресу: бракує домену' : '',
    }),
    field({ id: 'f3', label: 'Телефон', value: '', ph: '+380', optional: true }),
    field({ id: 'f4', label: 'Нотатка', ph: 'Коротко, для команди', optional: true }),
  ].join('')
  return phone({
    w: 375,
    h: 812,
    inner: `${topBar({ back: true, title: 'Новий користувач', bell: false, search: false })}<div class="content col" style="padding:16px;gap:12px">${f}</div>`,
  })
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
      'detail-panel-1440',
      1440,
      900,
      desktop({ w: 1440, h: 900, panel: detailPanel(), panelW: PANEL_W }),
    ),
    ...stateFrames(),
    D('od-payer-768', 768, 420, payerTablet()),
    D('od-payer-1024', 1024, 300, payerDesktop()),
    D('od-button-stack', 640, 200, buttonStack()),
    M('od-form-idle-375', 375, 812, formPair(false)),
    M('od-form-error-375', 375, 812, formPair(true)),
  ]
}
