// OD-5 (owner 2026-11-29: "the whole thing is not good, and not on the grid either"): the ONE record-detail pattern,
// redesigned from scratch. Research: docs/design/research/2026-11-29-owner-design-rules.md Q5 (GOV.UK summary list,
// Linear properties, Stripe timeline, Android list-detail). The reason is grid and hierarchy, not fashion.
//
//   1 header      phone: the shared top bar (back, «Інші дії»). Pane / panel: type label + title on the left,
//                 the actions on the right («Редагувати», «…»), on the 56 px pane header.
//   2 identity    the type label (line 1) and the title (2 lines max), on the left grid line.
//   3 summary     one grid: [amount minmax(0,1fr)] [status auto]. The amount is large, tabular, left; the status
//                 lozenge has its own trailing slot, so it never moves with the amount's length. The date below.
//   4 sections    <dl> groups in a fixed order: Сторони, Гроші, Контекст, Аудит. Phone: the key above the value
//                 (stacked, one left line). Pane / panel: a fixed key track (KEY px) so every value starts on one x.
//                 A fact the summary already shows (the amount) is not repeated in a section.
//   5 history     a timestamped list (time track 96 px tabular, event, actor), newest last.
//   6 actions     phone: a sticky bottom bar (the D-8 dock geometry: 64 px + safe area, hairline top): one primary
//                 button and «Інші дії». Never two equal big buttons in the flow. Pane / panel: in the header.
// Nothing is centred. Every block starts on the container's one left line (the 16 px phone gutter, 24 px pane).
import { icon, phone, safeBottom, fileName, wallet, WALLETS } from './base.mjs'
import { topBar } from './mobile.mjs'
import { thumb } from './money-form.mjs'
import { EMPTY } from './uirules.mjs'

export const KEY = { pane: 144, panel: 128 }

const REC = {
  type: 'Витрата',
  title: 'Оренда офісу',
  amount: '−1 200,00 USD',
  status: ['Оплачено', 'ok', 'check'],
  date: '11 листопада 2026, 14:20',
  sections: [
    [
      'Сторони',
      [
        ['Платник', 'Компанія'],
        ['Отримувач', 'ТОВ «Бізнес-центр Поділ»'],
      ],
    ],
    [
      'Гроші',
      [
        ['Рахунок', 'Рахунок компанії, USD'],
        ['Чек', 'receipt'],
      ],
    ],
    [
      'Контекст',
      [
        ['Проєкт', 'Проєкт «Альфа»', 'link'],
        ['Опис', null], // R12-07: the form's and the table's key
      ],
    ],
    [
      'Аудит',
      [
        ['Створив', 'Віктор Кравець'],
        ['Створено', '11 листопада 2026, 14:22'],
      ],
    ],
  ],
  history: [
    ['11.11 14:22', 'Створено', 'Віктор Кравець'],
    ['11.11 14:25', 'Додано чек', 'Віктор Кравець'],
    ['12.11 09:00', 'Оплачено', 'Система'],
  ],
}
const JUNIOR_REC = {
  type: 'Зарплата',
  title: 'Зарплата за вересень',
  amount: '+1 200,00 USD',
  pos: true,
  status: ['Виплачено', 'ok', 'check'],
  date: '10 жовтня 2026, 12:00',
  sections: [
    [
      'Сторони',
      [
        ['Платник', 'Компанія'],
        ['Отримувач', 'Ви'],
      ],
    ],
    ['Контекст', [['Період', 'Вересень 2026']]],
  ],
  history: [
    ['01.10 10:00', 'Нараховано', 'Система'],
    ['10.10 12:00', 'Виплачено', 'Система'],
  ],
}

const lozenge = ([t, tone, ic]) =>
  `<span class="pill ${tone}" style="height:24px;padding:0 8px;border-radius:6px;font-size:13px">${icon(ic, { size: 13, stroke: 2.4 })}${t}</span>`

const receiptValue = () =>
  `<button type="button" class="row" aria-label="Переглянути чек receipt-office-nov.jpg" style="appearance:none;border:0;background:none;font:inherit;color:inherit;padding:0;gap:12px;min-height:44px;text-align:left;cursor:pointer;width:100%">${thumb(40)}<span class="col grow" style="min-width:0;gap:2px">${fileName('receipt-office-nov.jpg', 't-body', '')}<span class="t-foot muted">220 КБ</span></span><span class="muted">${icon('maximize-2', { size: 18 })}</span></button>`

function value(v, kind) {
  if (kind === 'receipt' || v === 'receipt') return receiptValue()
  if (kind === 'wallet') return wallet(...WALLETS[v], { copied: v === 'erc20' })
  if (v == null) return `<span class="muted">${EMPTY.uk}</span>`
  if (kind === 'link')
    return `<a href="#" class="row" style="color:var(--fg);text-decoration:none;gap:4px;min-height:44px;margin:-10px 0">${v}<span class="muted">${icon('chevron-right', { size: 16 })}</span></a>`
  return `<span class="${kind === 'num' ? 'num' : ''}" style="overflow-wrap:anywhere">${v}</span>`
}

/** One <dl> section. `key` = 0 stacks the key above the value (phone); otherwise a fixed key track. */
// Owner 2026-11-29: the section header's trailing slot carries one per-section action when the viewer's role can
// act (Гроші «Замінити чек», Контекст «Змінити» opens the edit form at that group, Аудит «Уся історія» scrolls to
// the history); otherwise it is empty. A text button on the header's baseline, right-aligned to the card's trailing
// edge, a 44 px hit area on a coarse pointer drawn by negative margins, so a header with or without an action has
// one height (OD-4).
export const SECTION_ACTION = { Гроші: 'Замінити чек', Контекст: 'Змінити', Аудит: 'Уся історія' }
const sectionHead = (id, title, act) =>
  `<div class="row" style="justify-content:space-between;align-items:baseline;gap:12px;min-height:16px;margin:0 0 16px"><h2 id="${id}" class="t-over" style="margin:0">${title}</h2>${act ? `<button type="button" class="sact" data-hit="44" aria-label="${act}: ${title.toLowerCase()}" style="appearance:none;border:0;background:none;font:inherit;font-size:13px;line-height:16px;font-weight:600;color:var(--primary);padding:14px 8px;margin:-14px -8px;cursor:pointer">${act}</button>` : ''}</div>`
function section([title, rows], key, { act = true } = {}) {
  const row = ([k, v, kind]) =>
    key
      ? `<div class="kv" style="display:grid;grid-template-columns:${key}px minmax(0,1fr);column-gap:16px;padding:12px 0;align-items:start"><dt class="t-sub muted" style="padding-top:2px">${k}</dt><dd class="t-sub" style="margin:0;min-width:0">${value(v, kind)}</dd></div>`
      : `<div class="kv" style="display:grid;row-gap:4px;padding:12px 16px"><dt class="t-foot muted">${k}</dt><dd class="t-body" style="margin:0;min-width:0">${value(v, kind)}</dd></div>`
  return `<section aria-labelledby="s-${title}" style="margin-top:24px">${sectionHead(`s-${title}`, title, act && SECTION_ACTION[title])}<dl class="${key ? '' : 'group'}" style="margin:0;${key ? 'border-top:1px solid var(--separator)' : ''}">${rows.map(row).join('')}</dl></section>`
}

function history(items, key) {
  return `<section aria-labelledby="s-hist" style="margin-top:24px">${sectionHead('s-hist', 'Історія', '')}<ol class="${key ? '' : 'group'}" style="list-style:none;margin:0;padding:0;${key ? 'border-top:1px solid var(--separator)' : ''}">${items
    .map(
      ([t, ev, who]) =>
        `<li style="display:grid;grid-template-columns:96px minmax(0,1fr);column-gap:16px;padding:12px ${key ? 0 : 16}px;align-items:baseline"><span class="t-foot muted num" style="white-space:nowrap">${t}</span><span class="col" style="gap:2px;min-width:0"><span class="t-sub">${ev}</span><span class="t-foot muted trunc">${who}</span></span></li>`,
    )
    .join('')}</ol></section>`
}

/** The shared body: identity, summary, sections, history. `key` 0 = phone (stacked). */
export function detailBody({ junior = false, key = 0, identity = true } = {}) {
  const r = junior ? JUNIOR_REC : REC
  const id = identity
    ? `<div class="col" style="gap:4px"><div class="t-foot muted" style="font-weight:600">${r.type}</div><h1 class="t-title clamp2" style="margin:0">${r.title}</h1></div>`
    : ''
  const summary = `<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;align-items:center;margin-top:${identity ? 16 : 0}px"><div class="num" style="font-size:32px;line-height:40px;font-weight:700;letter-spacing:-0.02em;white-space:nowrap;${r.pos ? 'color:var(--positive)' : ''}">${r.amount}</div>${lozenge(r.status)}</div><div class="t-foot muted num" style="margin-top:4px">${r.date}</div>`
  return `${id}${summary}${r.sections.map((s) => section(s, key, { act: !junior })).join('')}${history(r.history, key)}`
}

/** Pane / panel header: the type + title on the left, the actions on the right (OD-4: one fixed place). */
export function detailHeader({
  junior = false,
  title = 'Оренда офісу',
  type = 'Витрата',
  pad = 24,
} = {}) {
  const actions = junior
    ? `<span class="t-cap muted">Лише перегляд</span>`
    : `<button type="button" class="btn secondary sm" style="font-size:14px">${icon('pencil', { size: 15 })}Редагувати</button><button type="button" class="iconbtn" aria-label="Інші дії" aria-haspopup="menu">${icon('ellipsis', { size: 20 })}</button>`
  return `<div class="row" style="height:56px;padding:0 ${pad - 12}px 0 ${pad}px;gap:8px;border-bottom:1px solid var(--border);flex:none"><div class="grow col" style="min-width:0"><span class="t-cap muted" style="font-weight:600">${type}</span><span class="t-head trunc">${title}</span></div>${actions}</div>`
}

/** Pane / panel: header + scrolling body on the pane's one left line. */
export function detailPane({
  junior = false,
  key = KEY.pane,
  pad = 24,
  label = 'Деталі транзакції',
} = {}) {
  const r = junior ? JUNIOR_REC : REC
  return `<section aria-label="${label}" class="grow col" style="background:var(--bg);min-width:0">${detailHeader({ junior, title: r.title, type: r.type, pad })}
  <div style="flex:1;min-height:0;overflow:hidden;padding:20px ${pad}px 24px;margin-bottom:20px">${detailBody({ junior, key, identity: false })}</div></section>`
}

/** Phone: the pushed page, the sticky action bar at the bottom. */
export function detailPhone(w, h, { scrolled = false } = {}) {
  const sb = safeBottom(w)
  const bar = `<div class="row" style="position:absolute;left:0;right:0;bottom:0;z-index:40;gap:8px;padding:8px 16px ${8 + sb}px;background:var(--bg);border-top:1px solid var(--border)"><button type="button" class="btn primary grow" style="height:48px">${icon('pencil', { size: 18 })}Редагувати</button><button type="button" class="iconbtn" aria-label="Інші дії" aria-haspopup="menu" style="width:48px;height:48px;border-radius:12px;background:var(--secondary);border:1px solid var(--border)">${icon('ellipsis', { size: 22 })}</button></div>`
  // The scrollport ends above the sticky action bar (OD-4 / R9-09: nothing actionable is painted under a fixed bar).
  // R6-24 kept: once the summary scrolls out, a compact identity line under the bar keeps the record named.
  const idLine = scrolled
    ? `<div class="row t-foot" style="flex:none;height:32px;padding:0 16px;gap:12px;border-bottom:1px solid var(--separator)"><span class="grow trunc muted">${REC.title}</span><span class="num" style="white-space:nowrap;font-weight:600">${REC.amount}</span></div>`
    : ''
  const body = detailBody()
  const shown = scrolled ? body.slice(body.indexOf('<section')) : body
  const inner = `${topBar({ back: true, title: '', bell: false, search: false, trailing: `<button type="button" class="iconbtn" aria-label="Поділитися">${icon('share', { size: 22 })}</button>` })}${idLine}<div class="content dtl" style="padding:${scrolled ? 0 : 8}px 16px 24px;margin-bottom:${64 + sb}px">${shown}</div>`
  return phone({ w, h, inner, overlay: bar })
}

/** Person detail (phone): the same pattern. Identity on the left (a fixed 56 px avatar, OD-4), then sections. */
export function personPhone(w, h) {
  const head = `<div style="display:grid;grid-template-columns:56px minmax(0,1fr);column-gap:16px;align-items:center"><span style="width:56px;height:56px;border-radius:28px;background:var(--yellow-subtle);color:var(--primary);display:grid;place-items:center;font-size:20px;font-weight:700">ІМ</span><div class="col" style="gap:2px;min-width:0"><h1 class="t-title clamp2" style="margin:0">Ірина Мельник</h1><div class="t-foot muted">Джуніор</div></div></div>`
  const contact = (ic, v, label, href) =>
    `<a class="lrow" href="${href}" aria-label="${label}" style="--inset:52px;min-height:56px"><span style="color:var(--primary);flex:none">${icon(ic, { size: 20 })}</span><div class="grow t-body trunc">${v}</div>${icon('chevron-right', { size: 18, cls: 'chev' })}</a>`
  const contacts = `<section aria-labelledby="s-c" style="margin-top:24px"><h2 id="s-c" class="t-over" style="margin:0 0 8px">Контакти</h2><div class="group">${contact('phone', '+380 67 000 00 00', 'Подзвонити: +380 67 000 00 00', 'tel:+380670000000')}${contact('mail', 'iryna.melnyk@example.com', 'Написати: iryna.melnyk@example.com', 'mailto:iryna.melnyk@example.com')}${contact('send', '@iryna_m', 'Telegram: @iryna_m', 'https://t.me/iryna_m')}</div></section>`
  // R11-14: one field set per person on every class (phone, email, Telegram; both wallets), as the panel has it.
  const money = section(
    [
      'Гроші',
      [
        ['Гаманець', 'trc20', 'wallet'],
        ['Гаманець', 'erc20', 'wallet'],
      ],
    ],
    0,
    { act: false },
  )
  const work = section(
    [
      'Робота',
      [
        ['Команда', 'Команда «Альфа»', 'link'],
        ['Проєкти', '3', 'link'],
      ],
    ],
    0,
  )
  // R10-19 (r10): one action slot on every class: «Редагувати» + «…» (the sticky bar here, the panel header on desktop)
  const sb = safeBottom(w)
  const bar = `<div class="row" style="position:absolute;left:0;right:0;bottom:0;z-index:40;gap:8px;padding:8px 16px ${8 + sb}px;background:var(--bg);border-top:1px solid var(--border)"><button type="button" class="btn primary grow" style="min-height:48px">${icon('pencil', { size: 18 })}Редагувати</button><button type="button" class="iconbtn" aria-label="Інші дії" aria-haspopup="menu" style="width:48px;height:48px;border-radius:12px;background:var(--secondary);border:1px solid var(--border)">${icon('ellipsis', { size: 22 })}</button></div>`
  const inner = `${topBar({ back: true, title: '', bell: false, search: false })}<div class="content dtl" style="padding:8px 16px 24px;margin-bottom:${64 + sb}px">${head}${contacts}${money}${work}</div>`
  return phone({ w, h, inner, overlay: bar })
}

/** Person detail as the ≥ 1440 panel (owner 2026-11-29 wallet rule): the same sections on the panel key track. */
export function personPanel({ key = KEY.panel, pad = 24 } = {}) {
  const head = `<div class="row" style="height:56px;padding:0 ${pad - 12}px 0 ${pad}px;gap:8px;border-bottom:1px solid var(--border);flex:none"><div class="grow col" style="min-width:0"><span class="t-cap muted" style="font-weight:600">Джуніор</span><span class="t-head">Ірина Мельник</span></div><button type="button" class="btn secondary sm" style="font-size:14px">${icon('pencil', { size: 15 })}Редагувати</button><button type="button" class="iconbtn" aria-label="Інші дії" aria-haspopup="menu">${icon('ellipsis', { size: 20 })}</button></div>`
  const body = [
    section(
      [
        'Контакти',
        [
          ['Телефон', '+380 67 000 00 00'],
          ['Email', 'iryna.melnyk@example.com'],
          ['Telegram', '@iryna_m'],
        ],
      ],
      key,
      { act: false },
    ),
    section(
      [
        'Гроші',
        [
          ['Гаманець', 'trc20', 'wallet'],
          ['Гаманець', 'erc20', 'wallet'],
        ],
      ],
      key,
      { act: false },
    ),
    section(
      [
        'Робота',
        [
          ['Команда', 'Команда «Альфа»', 'link'],
          ['Проєкти', '3', 'link'],
        ],
      ],
      key,
      { act: false },
    ),
  ].join('')
  return `<section aria-label="Профіль: Ірина Мельник" class="grow col" style="background:var(--bg);min-width:0">${head}<div style="flex:1;min-height:0;overflow:hidden;padding:0 ${pad}px 24px">${body}</div></section>`
}
