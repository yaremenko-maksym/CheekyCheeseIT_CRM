// Screen kit: the shell pieces this screen draws, built only from foundation primitives
// (copied from the documents screen and adapted; never imported from another screen).
import { icon, page, phone, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabBar, topBar, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

export { icon, safeBottom, TABBAR_H }

export const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]

// A mapped string: textContent equals the uk value exactly (strings.mjs checks it).
export function copy(S) {
  return (k, tag = 'span', attrs = '') => {
    if (!S[k]) throw new Error(`no string ${k}`)
    return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
  }
}
export const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

export const KIT_CSS = `
.sk{display:inline-block}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:112px minmax(0,1fr);column-gap:16px;padding:12px 0;font-size:15px;line-height:20px}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.tbl th{position:sticky;top:0;background:var(--card);font-size:12px;font-weight:600;color:var(--muted-fg);height:36px;padding:0 12px;border-bottom:1px solid var(--border);white-space:nowrap;text-align:left}
.tbl td{height:40px;padding:8px 12px;border-bottom:1px solid var(--separator);overflow-wrap:anywhere;vertical-align:top;font-size:14px;line-height:22px}
.tbl tr:last-child td{border-bottom:0}
.tbl .pill{white-space:nowrap}
.atabs{display:flex;gap:4px;flex:none;overflow-x:auto;scrollbar-width:none;border-bottom:1px solid var(--border)}
.atabs a{display:flex;align-items:center;gap:8px;flex:none;padding:0 12px;font-size:14px;font-weight:500;color:var(--muted-fg);text-decoration:none;white-space:nowrap;position:relative}
.atabs a[aria-current=page]{color:var(--fg);font-weight:600}
.atabs a[aria-current=page]::after{content:'';position:absolute;left:8px;right:8px;bottom:-1px;height:2px;border-radius:2px;background:var(--primary)}
.paper{border-radius:12px;background:oklch(0.93 0 0);color:oklch(0.2 0 0);padding:20px 18px;display:flex;flex-direction:column;gap:8px}
.paper i{display:block;height:6px;border-radius:3px;background:oklch(0.78 0 0)}
.code{font-family:'JetBrains Mono',ui-monospace,Menlo,monospace;font-size:13px;line-height:22px}
.code .ln{color:var(--muted-fg);text-align:right;user-select:none;padding-right:12px}
.var{display:inline-block;padding:0 4px;border-radius:5px;background:var(--yellow-subtle);color:var(--primary)}
.cbx{width:22px;height:22px;flex:none;border-radius:6px;border:1.5px solid var(--input-border);display:grid;place-items:center}
.cbx.on{background:var(--primary);border-color:var(--primary);color:var(--primary-fg)}
`

export const kv = (c, k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
export const stateBlock = (
  c,
  { ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false },
) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:320px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
export const sk = (w, h = 12) =>
  `<span class="sk" style="width:${w}px;height:${h}px;vertical-align:middle"></span>`
export const scrim = '<div class="scrim" style="z-index:70"></div>'

// The floating snackbar (foundation toast geometry): never pushes content.
export const floatBox = (pos, inner, h = 52) =>
  `<div data-ov data-float class="row" style="position:absolute;z-index:80;gap:10px;min-height:${h}px;padding:4px 4px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}">${inner}</div>`
export const phoneFloat = (w, tabbar = true) =>
  `left:12px;right:12px;bottom:${(tabbar ? TABBAR_H : 0) + safeBottom(w) + 16}px`
export const deskFloat = (w) => `right:24px;bottom:24px;width:${w < 1024 ? 360 : 380}px`

// ---------- Phone: a pushed stack screen inside the «Адмін» tab (bar title = the page h1) ----------
export function phoneStack({
  w,
  h,
  title,
  back = true,
  body,
  overlay = '',
  trailing = '',
  tabs = true,
}) {
  const bar = topBar({
    back,
    title: `<h1 style="font:inherit;margin:0">${title}</h1>`,
    bell: false,
    search: false,
    trailing,
  })
  const spacer = tabs ? TABBAR_H + safeBottom(w) + 24 : safeBottom(w) + 24
  const inner = `${bar}<div class="content"><div data-screen>${body}</div><div style="height:${spacer}px"></div></div>${tabs ? tabBar('ADMIN', '/admin', { w }) : ''}`
  return phone({ w, h, inner, overlay })
}
// Phone without any shell chrome (onboarding): status bar, own bar, body, own bottom action.
export function phoneBare({ w, h, bar, body, bottom = '', overlay = '' }) {
  const inner = `${bar}<div class="content"><div data-screen>${body}</div></div>${bottom}`
  return phone({ w, h, inner, overlay })
}

// ---------- Tablet (640-1023): rail + one pane ----------
function railItems(role) {
  const rest = GROUPS.flatMap((g) => g.items).filter(
    (d) => allowed(role).includes(d) && !TABS[role].includes(d),
  )
  return [...TABS[role], ...rest]
}
function rail(role, h, active) {
  const budget = h - 24 - 120 - 64 - 20
  const itemH = (d) => 16 + 24 + 4 + 13 * Math.ceil(DEST[d].label.length / 10) + 2
  const shown = []
  for (const d of railItems(role))
    if (shown.reduce((a, x) => a + itemH(x), 0) + itemH(d) + 58 <= budget) shown.push(d)
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div aria-label="Створити" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === active, DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
export function tabletFrame(
  w,
  h,
  { role = 'ADMIN', active = '/admin', title, head = '', body, overlay = '', maxW = 'none' },
) {
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h, active)}
  <section aria-label="${title}" class="col grow" style="min-width:0;flex:1 1 0">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${title}</h1><button type="button" class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></button></div>
  ${head}<div data-screen class="col" style="flex:1;min-height:0;overflow:hidden;align-self:stretch;max-width:${maxW}">${body}</div></section></div>
  <div class="homebar" style="width:180px"></div>${overlay}</div>`
}

// ---------- Desktop (>= 1024): sidebar + header ----------
function sidebar(role, active) {
  const ok = new Set(allowed(role))
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((d) => ok.has(d)) })).filter(
    (g) => g.items.length,
  )
  return `<nav aria-label="Основна навігація" class="col" style="width:248px;flex:none;border-right:1px solid var(--border);background:oklch(0.095 0.002 85);padding:12px 10px">
  <div class="row" style="gap:10px;height:40px;padding:0 6px">${brandMark(28)}<div class="grow"><div style="font-size:14px;font-weight:600;line-height:17px">Cheeky Cheese</div><div class="t-cap muted">CRM</div></div></div>
  <div class="row" style="gap:8px;height:36px;margin:12px 0 6px;padding:0 10px;border-radius:9px;background:var(--surface);border:1px solid var(--border);color:var(--muted-fg);font-size:13px">${icon('search', { size: 15 })}<span class="grow">Пошук або команда</span><span class="kbdkey">⌘K</span></div>
  ${groups
    .map(
      (g) =>
        `<div class="row" style="height:28px;margin-top:10px;padding:0 10px"><span class="t-over" style="font-size:11px">${g.title}</span></div>${g.items
          .map((d) => {
            const on = d === active
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
export function desktopFrame(
  w,
  h,
  {
    role = 'ADMIN',
    active = '/admin',
    crumb = 'Система',
    title,
    actions = '',
    head = '',
    body,
    overlay = '',
    maxW = 1320,
  },
) {
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role, active)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px"><span class="muted">${crumb}</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${title}</h1></div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button>${actions}</header>
  ${head}<div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;gap:14px;${w >= 1440 ? `max-width:${maxW}px` : ''}">${body}</div></main>${overlay}</div>`
}

export const wrap = (css, html, w) => page(`<style>${KIT_CSS}${css}</style>${html}`, { width: w })
