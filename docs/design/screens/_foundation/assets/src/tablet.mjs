// Tablet (640–1023): slim rail + one pane with push below 900, list/detail from 900. Touch rules (44 px), desktop-like layout.
import { icon } from './base.mjs'
import { DEST, TABS, GROUPS, allowed, QUICK_ADD, ACTIONS, whoOf, railLabel } from './nav.mjs'
import { TXNS, txnRow, searchField, chips } from './mobile.mjs'
import { detailPane as odDetailPane } from './detail.mjs'

export const brandMark = (s = 32) =>
  `<div aria-label="Cheeky Cheese CRM" style="width:${s}px;height:${s}px;border-radius:${Math.round(s * 0.28)}px;background:var(--primary);display:grid;place-items:center;flex:none"><svg width="${s * 0.56}" height="${s * 0.56}" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6l9 6-9 6z" fill="oklch(0.08 0 0)"/><rect x="15" y="15" width="5" height="3" rx="1" fill="oklch(0.08 0 0)"/></svg></div>`

// Rail order: the role's tab-bar destinations, then the rest in sidebar group order (Профіль = the avatar).
function railItems(role) {
  const rest = GROUPS.flatMap((g) => g.items).filter(
    (d) => allowed(role).includes(d) && !TABS[role].includes(d),
  )
  return [...TABS[role], ...rest]
}
const itemH = (d) => 16 + 24 + 4 + 13 * Math.ceil(DEST[d].label.length / 10) + 2
// Height budget: status 24 + brand / «+» 120 + avatar 64 + home indicator 20.
function railFit(role, h) {
  const all = railItems(role)
  const budget = h - 24 - 120 - 64 - 20
  const sum = (xs) => xs.reduce((a, d) => a + itemH(d), 0)
  if (sum(all) <= budget) return { shown: all, overflow: [] }
  const shown = []
  for (const d of all) if (sum([...shown, d]) + 58 <= budget) shown.push(d)
  return { shown, overflow: all.filter((d) => !shown.includes(d)) }
}

// The rail «+» follows the phone FAB: none for a role without create actions (JUNIOR), a direct action for one.
const createBtn = (role) => {
  const acts = QUICK_ADD[role] || []
  if (!acts.length) return ''
  const label = acts.length === 1 ? ACTIONS[acts[0]].label : 'Створити'
  return `<div role="button" aria-label="${label}" ${acts.length > 1 ? 'aria-haspopup="dialog"' : ''} style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>`
}

function rail(role, active, h, more = false) {
  const { shown, overflow } = railFit(role, h)
  const item = (d, on, label, ic, badge = 0, open = false, full = label) =>
    `<div ${open ? 'role="button" aria-haspopup="dialog" aria-expanded="true" ' : 'role="link" '}aria-label="${full}${badge ? `, ${badge}` : ''}" title="${full}" class="col" style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;position:relative;${on ? 'background:var(--raised)' : ''}${open ? 'box-shadow:inset 0 0 0 1px var(--input-border);color:var(--fg)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}">
    <span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span aria-hidden="true" style="font-size:11px;line-height:13px;font-weight:500;text-align:center;white-space:nowrap">${label}</span>${badge ? `<b class="num" style="position:absolute;top:4px;right:14px;min-width:17px;height:17px;border-radius:9px;background:var(--primary);color:var(--primary-fg);font-size:11px;line-height:17px;text-align:center;padding:0 4px">${badge}</b>` : ''}</div>`
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  ${createBtn(role)}
  ${shown.map((d) => item(d, d === active, railLabel(d), DEST[d].icon, d === '/pending' ? 3 : 0, false, DEST[d].label)).join('')}
  ${overflow.length ? item('more', active === 'more', 'Ще', 'ellipsis', overflow.includes('/pending') ? 3 : 0, more) : ''}
  <div style="flex:1"></div><button type="button" class="tgt" aria-haspopup="menu" aria-label="${whoOf(role).name}. Меню профілю" style="width:44px;height:44px;border-radius:22px;border:0;display:grid;place-items:center;background:var(--yellow-subtle);color:var(--primary);font:inherit;font-size:14px;font-weight:600">${whoOf(role).ini}</button></nav>`
}

// ≥ 900 the detail pane is the OD-5 detail pattern (detail.mjs): header with the actions on the right, the
// summary, the <dl> sections on a fixed key track, the history.
const detailPane = () => odDetailPane()

// R4-04: bounded to the safe viewport (24 px top and bottom); the list scrolls inside, the header stays.
// It closes by its own controls only: ✕, a scrim tap (the dimmed «Ще» trigger is under the scrim, so a tap there
// is a scrim tap), Esc, system back. measure.mjs `reach` asserts every overflow destination scrolls into view.
function morePanel(role, h, end = false) {
  const items = railFit(role, h).overflow
  const groups = GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((d) => items.includes(d)),
  })).filter((g) => g.items.length)
  return `<div style="position:absolute;inset:0;background:var(--scrim);z-index:60"></div>
  <div role="dialog" aria-label="Ще" style="position:absolute;left:96px;bottom:24px;width:320px;max-height:calc(100% - 48px);display:flex;flex-direction:column;z-index:70;background:var(--popover);border:1px solid var(--border);border-radius:18px;box-shadow:0 20px 60px oklch(0 0 0 / 0.6);padding:8px 0 10px">
  <div class="row" style="height:48px;padding:0 16px;flex:none"><div class="grow t-head">Ще</div><button type="button" class="iconbtn" aria-label="Закрити" style="margin-right:-10px">${icon('x', { size: 20 })}</button></div>
  <div data-reach="${items.length}"${end ? ' data-scroll-end' : ''} style="flex:1;min-height:0;overflow:hidden auto;overscroll-behavior:contain">${groups
    .map(
      (g) =>
        `<div class="t-over" style="padding:10px 16px 4px">${g.title}</div>${g.items
          .map(
            (d) =>
              `<div class="row" data-dest="${d}" style="gap:12px;height:44px;padding:0 16px"><span class="muted">${icon(DEST[d].icon, { size: 18 })}</span><span class="grow t-sub trunc">${DEST[d].label}</span>${d === '/pending' ? '<span class="pill y num" style="font-weight:700">3</span>' : ''}</div>`,
          )
          .join('')}`,
    )
    .join('')}
  </div></div>${end ? `<script>document.querySelectorAll('[data-scroll-end]').forEach((e) => (e.scrollTop = e.scrollHeight))</script>` : ''}`
}

// R2-02: the ONE Фінанси list pane of a tablet: header, search, chips, then a body. A loaded list, a skeleton, an
// empty or error state, a footer and a banner frame all pass through it, so nothing moves between them.
// R10-07 (r10): search and filters are sticky at the head of the list pane (outside its scrollport), and the
// scrollport ends 20 px above the bottom edge: the home-indicator strip is outside both panes' scrollports.
export const txnPane = (body, chipList = ['Усі', 'Витрати', 'Доходи', 'Проєкт ▾']) =>
  `<section aria-label="Транзакції" class="col" style="width:440px;flex:none;border-right:1px solid var(--border)">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><div class="grow t-title">Фінанси</div><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  ${searchField('Пошук транзакцій')}${chips(chipList)}<div style="flex:1;min-height:0;overflow:hidden;margin-bottom:20px">${body}</div></section>`
// Every row at ≥ 640 carries the «…» slot (R2-30), except in the two-pane list (≥ 900, R12-01): the detail is on
// screen and its header holds the actions, as on desktop with the panel open, so the title gets the 44 px. `selected` is the
// index of the row the detail pane shows (R2-03: the selected row IS the detail record); -1 = none (one pane).
export function txnGroups(twoPane = false, { rows = TXNS, selected = 0, marked = -1 } = {}) {
  // r10: the selected / marked row is styled by a class (the r9 txnRow markup made the old string replace miss, so
  // the two-pane list lost its selection); the list is one .txnlist with the «…» track reserved (--act 44).
  const row = (x, i) => {
    const r = txnRow(x, { menu: !twoPane })
    if (i === selected && twoPane)
      return r.replace('class="lrow two txn"', 'aria-current="true" class="lrow two txn sel"')
    if (i === marked) return r.replace('class="lrow two txn"', 'class="lrow two txn mark"')
    return r
  }
  const days = [...new Set(rows.map((x) => x.day))]
  return `<div class="txnlist" data-list style="--act:44px">${days
    .map(
      (d) =>
        `<div class="sechead"><span class="t-over">${d}</span></div><div class="group" data-grid>${rows
          .map((x, i) => [x, i])
          .filter(([x]) => x.day === d)
          .map(([x, i]) => row(x, i))
          .join('')}</div>`,
    )
    .join('')}</div>`
}

// `list` / `detail` replace the two panes (skeleton / other screens); `active` follows them.
export function tablet({
  w,
  h,
  more = false,
  overlay = '',
  list: listPane = '',
  detail = '',
  active = '/finance',
  role = 'ADMIN',
}) {
  // 640–899: one pane, detail pushes; ≥ 900: list + detail side by side.
  const twoPane = w >= 900
  const list = listPane || txnPane(txnGroups(twoPane))
  const listHtml = twoPane
    ? list
    : // Any fixed list width becomes the one pane (the 360-only match left 320 px lists split, F0-20).
      list.replace(/style="width:\d+px;flex:none;/, 'style="flex:1;min-width:0;')
  return `<div class="device touch" style="width:${w}px;height:${h}px">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 11 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, active, h, more)}${listHtml}${twoPane ? detail || detailPane() : ''}${more ? morePanel(role, h, more === 'end') : ''}${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}
