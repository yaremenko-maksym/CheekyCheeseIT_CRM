// System screens (Task 8.2): 404, the route error component, the app crash boundary and the shared
// empty / filtered-empty / load-error / offline blocks. Inside the shell (signed in) and outside it (public).
// No stack trace, id or error message is ever shown: the legacy screens show none either.
import { icon, page } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]) ----------
export const strings = {
  product: ['Cheeky Cheese CRM', 'Cheeky Cheese CRM'],
  nfEyebrow: ['Помилка 404', 'Error 404'],
  nfTitle: ['Сторінку не знайдено', 'Page not found'],
  nfText: [
    'Можливо, посилання застаріло або сторінку перемістили.',
    'The link may be out of date, or the page has moved.',
  ],
  home: ['На головну', 'Go to home'],
  reTitle: ['Не вдалося відкрити сторінку', 'Could not open the page'],
  reText: [
    'Сталася непередбачена помилка. Ми вже знаємо про неї. Спробуйте ще раз.',
    'An unexpected error happened. We already know about it. Try again.',
  ],
  tryAgain: ['Спробувати ще раз', 'Try again'],
  crashTitle: ['Щось пішло не так', 'Something went wrong'],
  crashText: [
    'Сталася непередбачена помилка. Ми вже знаємо про неї. Спробуйте оновити сторінку.',
    'An unexpected error happened. We already know about it. Try reloading the page.',
  ],
  reload: ['Оновити сторінку', 'Reload page'],
  exTitle: ['Користувачі', 'Users'],
  exSearch: ['Пошук за ім’ям', 'Search by name'],
  emptyTitle: ['Ще нікого немає', 'Nobody here yet'],
  emptyText: [
    'Тут з’являться люди, щойно адміністратор їх додасть.',
    'People appear here once an administrator adds them.',
  ],
  noMatchTitle: ['Нічого не знайдено', 'Nothing found'],
  noMatchText: ['Змініть пошук або скиньте фільтри.', 'Change the search or reset the filters.'],
  reset: ['Скинути фільтри', 'Reset filters'],
  loadTitle: ['Не вдалося завантажити дані', 'Could not load the data'],
  loadText: [
    'Сервер не відповів. Нічого не змінено. Спробуйте ще раз.',
    'The server did not respond. Nothing changed. Try again.',
  ],
  retry: ['Повторити', 'Retry'],
  offline: [
    'Немає з’єднання. Показано останні завантажені дані.',
    'No connection. Showing the data loaded last.',
  ],
  notif: ['Сповіщення, 2 нові', 'Notifications, 2 new'],
}
const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

const CSS = `
.state{display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:520px}
.state .sic{width:48px;height:48px;border-radius:14px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:var(--muted-fg);margin-bottom:8px}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.srch{display:flex;align-items:center;gap:8px;height:44px;border-radius:12px;background:var(--surface);padding:0 12px;color:var(--muted-fg);font-size:16px}
.chrome{display:flex;align-items:center;gap:8px;flex:none;padding:0 12px;background:oklch(0.16 0 0);color:oklch(0.75 0 0);font-size:13px}
.chrome .url{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;height:32px;border-radius:9px;background:oklch(0.22 0 0)}
.prow{display:grid;grid-template-columns:40px minmax(0,1fr);column-gap:12px;align-items:center;min-height:64px;padding:10px 16px;position:relative}
.prow+.prow::before{content:'';position:absolute;left:68px;right:0;top:0;height:1px;background:var(--separator)}
.prow .av{width:40px;height:40px;border-radius:50%;background:var(--yellow-subtle);color:var(--primary);font-size:14px;font-weight:600;display:grid;place-items:center}
`
const btn = (k, kind, ic, touch) =>
  `<button type="button" class="btn ${kind}" style="${touch ? '' : 'min-height:36px;font-size:14px;padding:0 14px;border-radius:9px'}">${ic ? icon(ic, { size: 16 }) : ''}${c(k)}</button>`
// One state block for every page-level state: icon, optional eyebrow, title, text, actions. Left-aligned
// in the content column (never a centred hero).
function stateBlock({
  ic,
  tone = 'var(--muted-fg)',
  eyebrow = '',
  title,
  text,
  acts = [],
  touch,
  h1 = false,
  alert = false,
}) {
  return `<div class="state" ${alert ? 'role="alert"' : ''}><span class="sic" style="color:${tone}">${icon(ic, { size: 22 })}</span>${eyebrow ? c(eyebrow, 'div', 'class="t-over"') : ''}${c(title, h1 ? 'h1' : 'h2', 'class="t-head" style="margin:0"')}${c(text, 'p', 'class="t-foot muted" style="margin:0;max-width:420px"')}${acts.length ? `<div class="acts">${acts.map(([k, kind, i]) => btn(k, kind, i, touch)).join('')}</div>` : ''}</div>`
}

// ---------- Content per state ----------
const PEOPLE = [
  ['МД', 'Марта Демо'],
  ['ОД', 'Олег Демо'],
  ['ІТ', 'Ірина Тест'],
]
const people = () =>
  `<div class="group" style="margin:0">${PEOPLE.map(([i, n]) => `<div class="prow" data-trow><span class="av" aria-hidden="true">${fx(i)}</span>${fx(n, 'style="font-size:16px;font-weight:500"')}</div>`).join('')}</div>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`
const search = (q = '') =>
  `<div class="srch" role="searchbox" aria-label="${S.exSearch[0]}">${icon('search', { size: 18 })}${q ? fx(q, 'style="color:var(--fg)"') : c('exSearch')}</div>`

function body(kind, touch, { titled = true } = {}) {
  switch (kind) {
    case 'not-found':
      return stateBlock({
        ic: 'compass',
        eyebrow: 'nfEyebrow',
        title: 'nfTitle',
        text: 'nfText',
        acts: [['home', 'primary', 'house']],
        touch,
        h1: !titled,
      })
    case 'route-error':
      return stateBlock({
        ic: 'cloud-alert',
        tone: 'var(--destructive)',
        title: 'reTitle',
        text: 'reText',
        acts: [
          ['tryAgain', 'primary', 'rotate-cw'],
          ['home', 'secondary', ''],
        ],
        touch,
        h1: !titled,
        alert: true,
      })
    case 'crash':
      return stateBlock({
        ic: 'triangle-alert',
        tone: 'var(--destructive)',
        title: 'crashTitle',
        text: 'crashText',
        acts: [['reload', 'primary', 'rotate-cw']],
        touch,
        h1: true,
        alert: true,
      })
    case 'empty':
      return `<div class="col" style="gap:24px">${search()}${stateBlock({ ic: 'users', title: 'emptyTitle', text: 'emptyText', touch })}</div>`
    case 'filtered':
      return `<div class="col" style="gap:24px">${search('Ярина')}${stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', acts: [['reset', 'secondary', '']], touch })}</div>`
    case 'load-error':
      return `<div class="col" style="gap:24px">${search()}${stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'loadTitle', text: 'loadText', acts: [['retry', 'secondary', 'rotate-cw']], touch, alert: true })}</div>`
    case 'offline':
      return `<div class="col" style="gap:16px">${offlineBanner}${search()}${people()}</div>`
  }
  throw new Error(kind)
}
// The shell title per state: the page's own title for list states; the state title for 404 and route errors.
const TITLE = { 'not-found': 'nfTitle', 'route-error': 'reTitle' }
const LIST = new Set(['empty', 'filtered', 'load-error', 'offline'])

// ---------- In the shell (ADMIN, signed in) ----------
function phoneShell(w, h, kind) {
  const list = LIST.has(kind)
  const title = list ? S.exTitle[0] : S[TITLE[kind]][0]
  const inner = list
    ? body(kind, true)
    : body(kind, true).replace(/<h2[^>]*data-copy="(nfTitle|reTitle)"[^>]*>[^<]*<\/h2>/, '')
  const html = tabScreen({
    w,
    h,
    role: 'ADMIN',
    active: list ? '/users' : '',
    title,
    body: `<div data-screen style="padding:8px 16px 24px">${inner}</div>`,
    showFab: false,
    search: false,
  })
  return html.replace(
    /<div class="t-large">[^<]*<\/div>/,
    `<h1 class="t-large" style="margin:0">${c(list ? 'exTitle' : TITLE[kind])}</h1>`,
  )
}
function rail(active) {
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  const rest = GROUPS.flatMap((g) => g.items).filter(
    (d) => allowed('ADMIN').includes(d) && !TABS.ADMIN.includes(d),
  )
  const shown = [...TABS.ADMIN, ...rest].slice(0, 6)
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div aria-label="Нова транзакція" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === active, DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}<div style="flex:1"></div></nav>`
}
function tabletShell(w, h, kind) {
  const list = LIST.has(kind)
  const tk = list ? 'exTitle' : TITLE[kind]
  const inner = list
    ? body(kind, true)
    : body(kind, true).replace(/<h2[^>]*data-copy="(nfTitle|reTitle)"[^>]*>[^<]*<\/h2>/, '')
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0">${rail(list ? '/users' : '')}
  <section class="col grow" style="min-width:0">
  <div class="row" data-panehead style="height:56px;padding:0 8px 0 24px;flex:none">${c(tk, 'h1', 'class="grow t-title" style="margin:0"')}<button type="button" class="iconbtn" aria-label="${S.notif[0]}">${icon('bell', { size: 22 })}<i class="dot"></i></button></div>
  <div data-screen style="flex:1;min-height:0;padding:16px 24px 24px;max-width:640px">${inner}</div></section></div>
  <div class="homebar" style="width:180px"></div></div>`
}
function sidebar(active) {
  const ok = new Set(allowed('ADMIN'))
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
function desktopShell(w, h, kind) {
  const list = LIST.has(kind)
  // A list state keeps the page's crumb; 404 and route errors have no section, the crumb is the state title.
  const crumb = list
    ? `<span class="muted">Люди</span><span class="muted">${icon('chevron-right', { size: 14 })}</span>${c('exTitle', 'h1', 'style="font-size:14px;font-weight:600;margin:0"')}`
    : c(TITLE[kind], 'h1', 'style="font-size:14px;font-weight:600;margin:0"')
  const inner = list
    ? body(kind, false)
    : body(kind, false).replace(
        /<h2[^>]*data-copy="(nfTitle|reTitle)"[^>]*>[^<]*<\/h2>/,
        c(TITLE[kind], 'div', 'class="t-head" aria-hidden="true"'),
      )
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(list ? '/users' : '')}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)"><div class="grow row" style="gap:8px;font-size:14px">${crumb}</div>
  <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="${S.notif[0]}">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button></header>
  <div data-screen style="flex:1;min-height:0;padding:${list ? '20px' : '64px'} 24px 24px;max-width:${list ? 720 : 640}px">${inner}</div></main></div>`
}

// ---------- Outside the shell (public routes, the crash boundary) ----------
const urlBar = (h = 44) =>
  `<div class="chrome" data-foundation style="height:${h}px"><span class="url">${icon('lock', { size: 12 })}app.cheekycheese.tech</span></div>`
function publicFrame(w, h, kind) {
  const phone = w < 640
  const top = phone
    ? `<div class="row" data-foundation style="height:24px;padding:0 24px;justify-content:space-between;font-size:14px;font-weight:600;flex:none"><span>9:41</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>${urlBar()}`
    : urlBar()
  const pad = phone ? '40px 24px 32px' : w < 1024 ? '120px 24px 48px' : '96px 24px 48px'
  // Same column as the login page: brand row, then the state block (h1 inside it).
  return `<div class="device${w < 1024 ? ' touch' : ''}" style="width:${w}px;height:${h}px;position:relative">${top}
  <main data-screen class="col" style="flex:1;min-height:0;align-items:center;padding:${pad}"><div class="col" style="width:100%;max-width:400px;gap:40px"><div class="row" style="gap:12px">${brandMark(40)}${c('product', 'span', 'style="font-size:15px;font-weight:600"')}</div>${body(kind, w < 1024, { titled: false })}</div></main></div>`
}

const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${CSS}</style>${html}`, { width: w })
const VARIANTS = [
  ['not-found-shell', 'not-found', true],
  ['not-found-public', 'not-found', false],
  ['route-error-shell', 'route-error', true],
  ['route-error-public', 'route-error', false],
  ['crash', 'crash', false],
  ['empty', 'empty', true],
  ['filtered-empty', 'filtered', true],
  ['load-error', 'load-error', true],
  ['offline', 'offline', true],
]
export function frames() {
  return VARIANTS.flatMap(([base, kind, shell]) =>
    SIZES.map(([w, h]) => {
      const html = !shell
        ? publicFrame(w, h, kind)
        : w < 640
          ? phoneShell(w, h, kind)
          : w < 1024
            ? tabletShell(w, h, kind)
            : desktopShell(w, h, kind)
      return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(html, w), forbid: [] }
    }),
  )
}
