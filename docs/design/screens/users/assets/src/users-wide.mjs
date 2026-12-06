// Users screen — tablet (640–1023) and desktop (≥ 1024) frames. Same data and form bodies as the phone.
import { icon, page, segmented, snackbar } from '../../../_foundation/assets/src/base.mjs'
import { searchField } from '../../../_foundation/assets/src/mobile.mjs'
import { desktop } from '../../../_foundation/assets/src/desktop.mjs'
import { DEST, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tablet } from '../../../_foundation/assets/src/tablet.mjs'
import { textKeyboard } from '../../../_foundation/assets/src/money-form.mjs'
import * as F from './users-forms.mjs'
import {
  USERS,
  ARCHIVED,
  LONG,
  R,
  userRow,
  stateBlock,
  filterRow,
  sortHead,
  youPill,
  moreBtn,
  unknownBanner,
  failedBanner,
  archiveUnknownBanner,
  archiveFailedBanner,
  foldBanner,
  wideBanners,
  noResults,
  withNavDot,
  CHECK_FAILED_NOTE,
  permissionBlock,
} from './users.mjs'

// R7-23: fixtures are sorted by name, so rows are found by name, not by position
const IDX = (n) => USERS.findIndex((x) => x.name === n)
const D = (name, w, h, body) => ({ name, w, h, dpr: 1, html: page(body, { width: w }) })
const T = (name, w, h, body) => ({ name, w, h, dpr: 1, html: page(body, { width: w }) })
const kbd = (k, onPrimary = false) =>
  `<span class="kbdkey"${onPrimary ? ' style="background:oklch(0 0 0 / 0.12);border-color:oklch(0 0 0 / 0.2);color:var(--primary-fg)"' : ''}>${k}</span>`
const SCRIM = (z = 60) =>
  `<div style="position:absolute;inset:0;background:oklch(0 0 0 / 0.5);z-index:${z}"></div>`

/**
 * R3-21: the foundation desktop() always draws the ADMIN sidebar and identity. A non-admin sees their own navigation, so the
 * rows their role may not open, the group headings left empty, and the identity footer are rewritten here (foundation untouched).
 */
const asRole = (html, role, { ini, name, label }) => {
  const ok = new Set(allowed(role).map((d) => DEST[d].label))
  const row =
    /<div class="row" +(?:aria-current="page" )?class="srow"[\s\S]*?<span class="grow trunc">([^<]+)<\/span>(?:<span class="num"[\s\S]*?<\/span>)?<\/div>/g
  const head = /<div class="row" style="height:28px;margin-top:10px[\s\S]*?<\/span><\/div>/g
  const parts = html.split(head)
  const heads = html.match(head) || []
  const out = parts.map((part, i) => {
    const kept = part.replace(row, (m, l) => (ok.has(l) ? m : ''))
    const hasItem = row.test(kept)
    row.lastIndex = 0
    return i === 0 ? kept : hasItem ? heads[i - 1] + kept : kept
  })
  return out
    .join('')
    .replace('>ВК<', `>${ini}<`)
    .replace('Віктор Кравець', name)
    .replace('Адміністратор</div>', `${label}</div>`)
}

// ---------- desktop table ----------
const av = (x, s = 28) =>
  `<span aria-hidden="true" style="width:${s}px;height:${s}px;border-radius:${s / 2}px;flex:none;display:grid;place-items:center;font-size:11px;font-weight:600;${x.archived ? 'background:var(--surface);color:var(--muted-fg)' : 'background:var(--yellow-subtle);color:var(--primary)'}">${x.i}</span>`
/**
 * R4-05 + owner look 2026-11-30 (foundation `listrow-data-chips-768`): in a row or a cell the chips take ONE line, at
 * most `max` and only those that fit `budget` px (estimated at 12 px type), then a «+N» chip whose accessible name and
 * tooltip list the rest («Ще N: …», a 44 px target). A chip is never cut or wrapped. With no budget (the detail) the
 * full set is drawn and wraps.
 */
const CHIP_W = (s) => Math.ceil(s.length * 6.6) + 18
const dchip = (s) =>
  `<span class="pill" style="flex:none;height:24px;min-height:24px;font-size:12px;padding:0 8px;border-radius:8px">${s}</span>`
const plusChip = (rest) =>
  `<span role="button" tabindex="0" aria-label="Ще ${rest.length}: ${rest.join(', ')}" title="Ще ${rest.length}: ${rest.join(', ')}" style="position:relative;z-index:1;pointer-events:auto;flex:none;display:inline-grid;place-items:center;min-width:44px;height:44px;margin:-10px 0">${dchip(`+${rest.length}`)}</span>`
const techCell = (t, max = 3, budget = Infinity) => {
  if (!t.length) return '<span class="muted">Немає</span>'
  if (budget === Infinity)
    return `<span class="row" style="gap:6px;flex-wrap:wrap">${t.map(dchip).join('')}</span>`
  const shown = []
  let used = 0
  for (const s of t.slice(0, max)) {
    const more = t.length > shown.length + 1 ? 50 : 0 // room for the 44 px «+N» and its gap
    if (used + (shown.length ? 6 : 0) + CHIP_W(s) + more > budget) break
    used += (shown.length ? 6 : 0) + CHIP_W(s)
    shown.push(s)
  }
  const rest = t.slice(shown.length)
  return `<span data-chips style="display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-height:24px;min-width:0">${shown.map(dchip).join('')}${rest.length ? plusChip(rest) : ''}</span>`
}

/** Row actions: «Редагувати» icon + «⋯» menu; visible on hover / focus-within, always present for keyboard. */
function rowActions(x, { shown = false, touch = false } = {}) {
  const s = touch ? 44 : 32
  // an ADMIN cannot edit or archive another ADMIN: no controls, but the slot keeps the row's height (owner look 2026-11-30)
  if (x.otherAdmin) return `<span aria-hidden="true" style="display:block;height:${s}px"></span>`
  const btn = (ic, label, extra = '') =>
    `<button type="button" class="iconbtn" aria-label="${label}" ${extra} style="width:${s}px;height:${s}px;color:var(--muted-fg)">${icon(ic, { size: 16 })}</button>`
  // Owner 2026-12-05: an archived row offers only «Відновити» (as the code today); the «⋯» slot stays empty.
  const set = x.archived
    ? btn('archive-restore', `Відновити з архіву ${x.name}`)
    : btn('pencil', `Редагувати ${x.name}`)
  const more = x.archived
    ? `<span aria-hidden="true" style="width:${s}px;height:${s}px"></span>`
    : btn('ellipsis', `Дії: ${x.name}`, 'aria-haspopup="menu"')
  return `<span class="row" style="gap:2px;justify-content:flex-end;${shown || touch ? '' : 'opacity:0'}">${set}${more}</span>`
}

const SORTABLE = ['Користувач', 'Роль', 'Додано'] // today's sort keys: name / role / date added
const link = (href, v) => `<a href="${href}" style="color:inherit;text-decoration:none">${v}</a>`

// Desktop shell geometry (foundation desktop()): sidebar 248, main padding 24 + 24, card border 1 + 1.
const SIDE = 248
const MIN_EMAIL = 240
/**
 * P11: the foundation caps the content column at 1280 and leaves it left-aligned. The non-modal 480 panel is fixed to the
 * viewport's right edge, so the column gives up only the part the panel would cover: all 480 px up to 1528, less above it, none from 2008.
 */
const panelShift = (w) => Math.max(0, 480 - Math.max(0, w - SIDE - 1280))
const ACT_W = (touch) => (touch ? 124 : 84) // two 44 px targets + gap + padding, or two 32 px ones

/**
 * R2-12 / N11: Email is the one flexible column and is never squeezed below MIN_EMAIL.
 * Optional columns are dropped in this order until it fits: Telegram, Технології, Додано
 * (so with the 480 px panel open «Додано» goes). A coarse pointer below 1280 stacks the email under the name.
 */
export function tableCols(w, { touch = false, archivedCol = false, panelOpen = false } = {}) {
  const act = panelOpen ? 0 : ACT_W(touch)
  if (touch && w < 1280)
    return {
      stacked: true,
      avail: w - SIDE - 50,
      cols: [
        ['Користувач', 0],
        ['Роль', 150],
        ...(archivedCol ? [['Архівовано', 124]] : []),
        ['Додано', 136],
        ...(act ? [['', act]] : []),
      ],
    }
  const avail = Math.min(w - SIDE, 1280) - 50 - (panelOpen ? panelShift(w) : 0)
  let opt = [
    ...(archivedCol ? [['Архівовано', 124]] : []),
    ['Додано', 136],
    ...(w >= 1280 ? [['Технології', 170]] : []),
    ...(w >= 1440 ? [['Telegram', 128]] : []),
  ]
  const fixed = () => 220 + 124 + act + opt.reduce((a, [, cw]) => a + cw, 0)
  for (const drop of ['Telegram', 'Технології', 'Додано'])
    if (avail - fixed() < MIN_EMAIL) opt = opt.filter(([c]) => c !== drop)
  // R6-17: still under MIN_EMAIL (1440 + the 480 panel: 234 px; 110 with «Архівовано») → the email moves under the name
  if (avail - fixed() < MIN_EMAIL)
    return {
      stacked: true,
      avail,
      cols: [
        ['Користувач', 220],
        ['Роль', 124],
        ...opt.filter(([c]) => c === 'Архівовано'),
        ...(act ? [['', act]] : [['', 0]]),
      ],
    }
  return {
    stacked: false,
    avail,
    cols: [['Користувач', 220], ['Роль', 124], ['Email', 0], ...opt, ...(act ? [['', act]] : [])],
  }
}

function userTable(
  w,
  rows,
  {
    hover = -1,
    selected = -1,
    touch = false,
    sortCol = 'Користувач',
    skeleton = 0,
    archivedCol = false,
    panelOpen = false,
  } = {},
) {
  const { stacked, cols } = tableCols(w, { touch, archivedCol, panelOpen })
  const rowH = stacked ? (touch ? 60 : 52) : 0
  const colgroup = `<colgroup>${cols.map(([, cw]) => `<col${cw ? ` style="width:${cw}px"` : ''}>`).join('')}</colgroup>`
  const th = cols
    .map(
      ([c]) =>
        `<th scope="col" style="text-align:left"${SORTABLE.includes(c) ? ` aria-sort="${c === sortCol ? 'ascending' : 'none'}"` : ''}>${c ? (SORTABLE.includes(c) ? `<button type="button" style="appearance:none;border:0;background:none;font:inherit;color:inherit;padding:0 4px;margin:0 -4px;display:inline-flex;align-items:center;gap:4px;height:${touch ? 44 : 28}px;min-width:${touch ? 44 : 0}px">${c}${c === sortCol ? icon('arrow-up', { size: 12 }) : ''}</button>` : `<span style="display:inline-flex;align-items:center;gap:4px">${c}</span>`) : '<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Дії</span>'}</th>`,
    )
    .join('')
  // Loading: skeleton rows in the final cell shapes, one per column.
  const skCell = (c, j) =>
    `<td>${
      j === 0
        ? '<span class="row" style="gap:10px"><span class="sk" style="width:28px;height:28px;border-radius:14px;flex:none"></span><span class="sk" style="height:12px;width:60%"></span></span>'
        : c
          ? `<span class="sk" style="display:block;height:12px;width:${[0, 70, 75, 60, 80, 55][j] ?? 60}%"></span>`
          : ''
    }</td>`
  const skRows = Array.from(
    { length: skeleton },
    () => `<tr>${cols.map(([c], j) => skCell(c, j)).join('')}</tr>`,
  ).join('')
  const tdH = rowH ? ` style="height:${rowH}px"` : ''
  const tr = rows
    .map((x, i) => {
      const dim = x.archived ? 'color:var(--muted-fg)' : ''
      const name = stacked
        ? `<td${tdH}><a href="#" class="row" style="gap:10px;min-width:0;min-height:${touch ? 44 : 24}px;color:inherit;text-decoration:none">${av(x)}<span class="col" style="gap:1px;min-width:0"><span class="row" style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px;min-width:0"><span class="trunc" style="font-weight:500;${dim}">${x.name}</span>${x.self ? youPill : ''}</span></span></a><a href="mailto:${x.email}" class="muted trunc" style="display:block;font-size:13px;color:var(--muted-fg);text-decoration:none;margin-left:38px;min-height:${touch ? 44 : 0}px;line-height:${touch ? 44 : 18}px" title="${x.email}">${x.email}</a></td>`
        : `<td><span class="row" style="display:grid;grid-template-columns:28px minmax(0,1fr) auto;gap:8px;min-width:0">${av(x)}<a href="#" class="trunc" style="font-weight:500;color:inherit;text-decoration:none;${dim}">${x.name}</a>${x.self ? youPill : ''}</span></td>`
      const by = {
        Користувач: name,
        Роль: `<td style="${dim}${rowH ? `;height:${rowH}px` : ''}">${R[x.role]}</td>`,
        Email: `<td class="muted" style="overflow-wrap:anywhere" title="${x.email}">${link(`mailto:${x.email}`, x.email)}</td>`,
        Telegram: `<td class="muted">${x.tg ? link(`https://t.me/${x.tg.slice(1)}`, x.tg) : 'Не вказано'}</td>`,
        Технології: `<td>${techCell(x.tech, 2, 146)}</td>`,
        Архівовано: `<td class="num"${tdH}>${x.archived ?? ''}</td>`,
        Додано: `<td class="muted num"${tdH}>${x.added}</td>`,
        '': `<td${tdH} style="text-align:right;padding-right:8px${rowH ? `;height:${rowH}px` : ''}">${panelOpen ? '' : rowActions(x, { shown: i === hover, touch })}</td>`,
      }
      const st =
        i === selected
          ? ' aria-selected="true" style="background:var(--raised)"'
          : i === hover
            ? ' style="background:oklch(0.15 0.004 85)"'
            : ''
      return `<tr data-row${x === LONG ? ' data-atypical' : ''}${st}>${cols.map(([c]) => by[c]).join('')}</tr>`
    })
    .join('')
  // primitives-v2 §12.0: the selected table row also carries the 2 px `--primary` leading bar
  return `<style>tr[aria-selected="true"]>td:first-child{box-shadow:inset 2px 0 0 var(--primary)}tbody[data-uniform]>tr:last-child>td{border-bottom:1px solid transparent}</style><table data-grid${skeleton ? ' aria-label="Завантаження користувачів" aria-busy="true"' : ''} style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;font-size:14px">${colgroup}<thead><tr>${th}</tr></thead><tbody${skeleton ? '' : ' data-uniform'}>${skRows}${tr}</tbody></table>`
}

const STATUS = ['Активні', 'Архів', 'Усі']
function toolbar(
  w,
  {
    seg = 0,
    role = '',
    q = '',
    count = '38 користувачів',
    touch = false,
    sort = false,
    panelOpen = false,
  } = {},
) {
  const hgt = touch ? 44 : 32
  const tabs = `<div role="radiogroup" aria-label="Статус" class="row" style="gap:2px;padding:2px;border-radius:9px;background:var(--surface);border:1px solid var(--border)">${STATUS.map(
    (t, i) =>
      `<span role="radio" aria-checked="${i === seg}" style="height:${touch ? 44 : hgt - 6}px;min-width:${touch ? 44 : 0}px;padding:0 12px;border-radius:7px;display:grid;place-items:center;font-size:13px;font-weight:600;${i === seg ? 'background:var(--fg);color:var(--bg)' : 'color:var(--muted-fg)'}">${t}</span>`,
  ).join('')}</div>`
  const roleChip = role
    ? `<span class="row" style="gap:0;height:${hgt}px;border-radius:8px;background:var(--yellow-subtle);color:var(--primary);border:1px solid oklch(0.32 0.06 85);font-size:13px;font-weight:500"><button type="button" aria-haspopup="listbox" style="appearance:none;border:0;background:none;font:inherit;color:inherit;height:${hgt}px;padding:0 4px 0 10px">Роль: ${role}</button><button type="button" aria-label="Скинути роль" style="appearance:none;border:0;background:none;color:inherit;display:grid;place-items:center;width:${touch ? 44 : 24}px;height:${touch ? 44 : 24}px">${icon('x', { size: touch ? 16 : 13 })}</button></span>`
    : `<span class="row" role="button" aria-haspopup="listbox" style="gap:6px;height:${hgt}px;padding:0 10px;border-radius:8px;border:1px dashed var(--input-border);font-size:13px;color:var(--muted-fg)">${icon('plus', { size: 13 })}Роль</span>`
  // P10: «Додано» is not a column here, so its sort lives in a menu beside the filters (same options as the phone sort sheet)
  const sortBtn = sort
    ? `<span class="row" role="button" aria-haspopup="listbox" aria-label="Сортування: ім’я, за зростанням" style="gap:6px;height:${hgt}px;padding:0 10px;border-radius:8px;border:1px solid var(--input-border);font-size:13px;color:var(--muted-fg);white-space:nowrap">${icon('arrow-up-down', { size: 14 })}Сортування</span>`
    : ''
  // w = the width of the content column; the search narrows with it (180 / 240 / 300)
  const searchW = w < 680 ? 180 : w < 900 ? 240 : 300
  return `<div class="row" style="gap:8px"><span class="row dsearch" style="gap:8px;height:${hgt}px;width:${searchW}px;padding:0 10px;border-radius:8px;background:var(--surface);border:1px solid var(--input-border);color:${q ? 'var(--fg)' : 'var(--muted-fg)'};font-size:${touch ? 16 : 13}px">${icon('search', { size: 14 })}<span class="grow trunc">${q || (touch || searchW < 300 ? 'Ім’я, email' : 'Ім’я, email, Telegram')}</span>${q ? icon('x', { size: 14 }) : touch ? '' : kbd('/')}</span>${tabs}${roleChip}${sortBtn}<span class="grow"></span><span class="t-foot muted num" role="status" style="white-space:nowrap">${count}</span></div>`
}
const card = (inner) =>
  `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${inner}</div>`

function usersDesk(w, h, o = {}) {
  const rows = o.rows ?? USERS
  // R6-15: «Архівовано» shows whenever the results hold an archived row (the «Архів» tab, or «Усі» with archived users)
  const archivedCol = o.seg === 1 || rows.some((x) => x.archived)
  const { cols } = tableCols(w, { touch: o.touch, archivedCol, panelOpen: o.panelOpen })
  const sort = !cols.some(([c]) => c === 'Додано')
  const inner =
    o.content ??
    `${o.banner ?? ''}${toolbar(Math.min(w - SIDE, 1280) - 48 - (o.panelOpen ? panelShift(w) : 0), { ...o, sort })}${card(o.inner ? userTable(w, [], { archivedCol, ...o }) + o.inner : userTable(w, rows, { archivedCol, ...o }))}`
  const content = o.panelOpen
    ? `<div class="col grow" style="min-height:0;gap:14px;margin-right:${panelShift(w)}px">${inner}</div>`
    : inner
  return desktop({
    w,
    h,
    active: '/users',
    crumb: ['Люди', 'Користувачі'],
    cta: 'Додати користувача',
    content,
    overlay: o.overlay ?? '',
    touch: o.touch ?? false,
  })
}

// ---------- side panel (≥ 1440 non-modal 480; 1024–1439 modal 420; tablet 400 touch) ----------
const PANEL_CSS = `<style>.dpanel .field label{font-size:13px}.dpanel .input{height:40px;font-size:14px;border-radius:8px}.dpanel .hint{font-size:12px;line-height:16px}.dpanel [role=radiogroup]{min-height:36px}.dpanel [role=radiogroup]>span{height:36px}.dpanel [role=radiogroup]>span>span{height:28px;font-size:13px}.dpanel .t-over{font-size:11px}</style>`
function panel(
  width,
  {
    modal = true,
    touch = false,
    title = 'Створення',
    step = 0,
    steps = F.STEPS,
    body,
    foot,
    z = 70,
    lead = 'Скасувати',
    kbdH = 0, // R6-18: a coarse desktop with the on-screen keyboard up — the panel ends above it
  },
) {
  // P1: the visible title is the short one; the long catalog title is the accessible name only.
  const LONG = { Створення: 'Новий користувач', Редагувати: 'Редагувати користувача' }
  const head = touch
    ? `<div style="display:grid;grid-template-columns:minmax(max-content,1fr) max-content minmax(max-content,1fr);column-gap:8px;align-items:center;height:60px;flex:none;padding:0 8px;border-bottom:1px solid var(--border)"><button type="button" class="btn ghost" style="justify-self:start;height:44px;font-size:17px;font-weight:400;padding:0 8px">${lead}</button><div id="pn-t" class="t-head" style="text-align:center;white-space:nowrap">${title}</div><span></span></div>`
    : `<div class="row" style="height:56px;flex:none;padding:0 12px 0 24px;border-bottom:1px solid var(--border)"><div id="pn-t" class="grow t-head">${title}</div>${kbd('Esc')}<button type="button" class="iconbtn" aria-label="Закрити" style="width:32px;height:32px;margin-left:6px">${icon('x', { size: 18 })}</button></div>`
  const pad = touch ? 24 : 24
  return `${modal ? SCRIM(z - 10) : ''}${touch ? '' : PANEL_CSS}<aside role="dialog"${modal ? ' aria-modal="true"' : ''} aria-label="${LONG[title] || title}" class="${touch ? '' : 'dpanel'}" style="position:absolute;top:${modal ? 0 : 56}px;right:0;bottom:${kbdH}px;width:${width}px;z-index:${z};background:var(--popover);border-left:1px solid oklch(0.28 0.006 85);box-shadow:-24px 0 60px oklch(0 0 0 / ${modal ? 0.5 : 0.35});display:flex;flex-direction:column">
  ${head}<div class="grow" style="min-height:0;overflow:auto;scrollbar-gutter:stable"><div class="col" style="gap:${touch ? 16 : 14}px;padding:16px ${pad}px 24px">${step ? F.stepper(step, steps) : ''}${body}</div></div>
  <div style="padding:12px ${pad}px ${touch ? 20 : 14}px;border-top:1px solid var(--border)">${foot}</div></aside>`
}
/** Desktop footer: «Назад» left, «Скасувати» + primary (⌘↵) right; tablet uses the phone action bar. */
// cancel: «Скасувати» before the create POST, «Закрити» after it (the user exists, nothing to discard).
const dFoot = ({
  back = false,
  primary = 'Далі',
  pending = false,
  secondary = '',
  cancel = 'Скасувати',
  hint = true, // the ⌘↵ hint is dropped when the primary label is long (still works)
} = {}) =>
  `<div class="row" style="gap:8px;justify-content:flex-end">${back ? '<span class="btn sm secondary" style="height:36px;font-size:14px">Назад</span><span class="grow"></span>' : ''}${secondary ? `<span class="btn sm secondary" style="height:36px;font-size:14px;padding:0 14px">${secondary}</span>` : cancel ? `<span class="btn sm ghost" style="height:36px;font-size:14px">${cancel}</span>` : ''}<span class="btn sm primary${pending ? ' pend' : ''}" style="height:36px;font-size:14px;padding:0 14px"${pending ? ' aria-disabled="true"' : ''}>${pending ? '<span aria-hidden="true" style="width:14px;height:14px;border-radius:7px;border:2px solid oklch(0 0 0 / 0.25);border-top-color:var(--primary-fg)"></span>' : ''}${primary}${pending || !hint ? '' : kbd('⌘↵', true)}</span></div>`

const deskPanel = (w, o) => panel(w >= 1440 ? 480 : 420, { modal: w < 1440, ...o })

// ---------- desktop dialogs ----------
// top: N2 — with the soft keyboard up (coarse pointer) the dialog pins to the top edge of the visual viewport.
const dialog = (width, inner, { role = 'alertdialog', z = 80, top = null } = {}) =>
  `${SCRIM(z - 2)}<div role="${role}" aria-modal="true" aria-labelledby="dg-t" aria-describedby="dg-d" style="position:absolute;left:50%;${top === null ? 'top:50%;transform:translate(-50%,-50%)' : `top:${top}px;transform:translateX(-50%)`};width:${width}px;max-height:calc(100% - ${top === null ? 48 : top + 12}px);overflow:hidden;z-index:${z};background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px;box-shadow:0 30px 80px oklch(0 0 0 / 0.7);padding:22px 24px 18px">${inner}</div>`
const focusRing = 'box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--primary)'
const dirtyDialog = ({ touch = false } = {}) =>
  dialog(
    420,
    `<div id="dg-t" class="t-head">Вийти без збереження?</div><div id="dg-d" class="t-foot muted" style="margin-top:6px;font-size:${touch ? 16 : 14}px;line-height:${touch ? 22 : 20}px">Користувача не створено. Введені дані буде втрачено.</div>
  <div class="row" style="gap:8px;justify-content:flex-end;margin-top:20px"><span class="btn sm secondary" style="height:${touch ? 44 : 36}px;font-size:${touch ? 16 : 14}px;${focusRing}">Залишитися</span><span class="btn sm" style="height:${touch ? 44 : 36}px;font-size:${touch ? 16 : 14}px;background:${F.DESTRUCTIVE_FILL};color:#fff">Вийти</span></div>`,
  )
/**
 * Archive confirm dialog. impact: 'shown' | 'plain' (N5: nothing attached, no typed name) | 'summary' (keyboard up).
 * unknown (N6): no answer → «Перевірити». pending (N3): read-only, both buttons aria-disabled, «Скасувати» stays.
 */
const archiveDialog = ({
  armed = false,
  touch = false,
  impact = 'shown',
  pending = false,
  failed = false,
  unknown = false,
  top = null,
} = {}) => {
  const plain = impact === 'plain'
  const on = plain || armed || pending || failed
  const typed = armed || pending || failed || unknown ? 'Олег Ткач' : 'Олег Тк'
  const hgt = touch ? 44 : 36
  const fs = touch ? 16 : 14
  const spin = `<span aria-hidden="true" style="width:14px;height:14px;border-radius:7px;border:2px solid oklch(0 0 0 / 0.25);border-top-color:#fff"></span>`
  const primary = unknown
    ? `<span class="btn sm primary" style="height:${hgt}px;font-size:${fs}px">Перевірити</span>`
    : `<span class="btn sm" style="height:${hgt}px;font-size:${fs}px;background:${F.DESTRUCTIVE_FILL};color:#fff;${on && !pending ? '' : 'opacity:0.45'}"${on && !pending ? '' : ' aria-disabled="true"'}>${pending ? spin : icon('archive', { size: 15 })}Архівувати</span>${pending ? '<span class="sr-only" role="status">Архівуємо</span>' : ''}`
  return dialog(
    520,
    `<div id="dg-t" class="t-head">Архівувати користувача</div><div class="${touch ? '' : 'dpanel'}" style="margin-top:12px">${touch ? '' : PANEL_CSS}${F.archiveBody({ typed, impact, pending, failed, unknown }).replace('id="ar-d"', 'id="dg-d"')}</div>
  <div class="row" style="gap:8px;justify-content:flex-end;margin-top:20px"><span class="btn sm secondary" style="height:${hgt}px;font-size:${fs}px">${unknown ? 'Закрити' : 'Скасувати'}</span>${primary}</div>`,
    { top },
  )
}
const emailDialog = () =>
  dialog(
    420,
    `<div id="dg-t" class="t-head">Змінити email?</div><div id="dg-d" class="t-foot" style="margin-top:8px;font-size:14px;line-height:22px"><span class="muted">Старий:</span> oleh.tkach@example.com<br><span class="muted">Новий:</span> oleh.tkach@example.org<div class="muted" style="margin-top:10px;line-height:20px">Зміна email може розірвати вхід через Google для <b style="font-weight:600;color:var(--fg)">Олег Ткач</b>. Переконайтеся, що користувач знає про зміну і за потреби змінить свій обліковий запис Google.</div></div>
  <div class="row" style="gap:8px;justify-content:flex-end;margin-top:20px"><span class="btn sm secondary" style="height:36px;font-size:14px;${focusRing}">Скасувати</span><span class="btn sm primary" style="height:36px;font-size:14px">Підтвердити зміну</span></div>`,
  )

/** N5: the undo toast (placement: R4-09). */
/** R4-09: foundation placement — bottom-right, 24 px from the edges, 420 px wide (tablet and desktop). */
const undoToast = ({ touch = false } = {}) =>
  snackbar(`Архівовано: ${F.PLAIN_NAME}`, 'Відновити', { bottom: 24, btn: touch ? 44 : 36 })

/** A banner inside the desktop card column: no side margin; ≥ 640 anatomy (actions right), 36 px buttons. */
const deskBanner = (html) =>
  wideBanners(
    html
      .replaceAll('margin:0 12px 6px', 'margin:0 0 6px')
      .replaceAll('width:calc(100% - 24px)', 'width:100%'),
    { touch: false },
  )

/** Row «⋯» menu (anchored to the hovered row). Self: archive disabled with its reason. touch: 44 px rows. */
function rowMenu(top, right, { self = false, touch = false } = {}) {
  const hgt = touch ? 44 : 36
  const it = (ic, t, { danger = false, off = '' } = {}) =>
    `<div role="menuitem"${off ? ' aria-disabled="true"' : ''} class="row" style="gap:10px;height:${hgt}px;padding:0 12px;font-size:${touch ? 16 : 14}px;${danger ? 'color:var(--destructive)' : ''}"><span class="row grow" style="gap:10px;${off ? 'opacity:0.5' : ''}">${icon(ic, { size: 16 })}<span class="grow">${t}</span></span>${off ? `<span class="t-cap" style="color:var(--muted-fg)">${off}</span>` : ''}</div>`
  return `<div role="menu" aria-label="Дії з користувачем" style="position:absolute;top:${top}px;right:${right}px;width:${self ? 320 : touch ? 280 : 240}px;z-index:40;background:var(--popover);border:1px solid var(--border);border-radius:12px;box-shadow:0 20px 50px oklch(0 0 0 / 0.6);padding:4px 0">
  ${it('user-round', 'Відкрити профіль')}${it('pencil', 'Редагувати')}<div style="height:1px;background:var(--separator);margin:4px 0"></div>${self ? it('archive', 'Архівувати', { danger: true, off: 'Не можна архівувати себе' }) : it('archive', 'Архівувати', { danger: true })}</div>`
}

// ---------- tablet ----------
const tabList = (
  w,
  {
    selected = -1,
    rows = USERS,
    seg = 0,
    role = '',
    count = '38 користувачів',
    banner = '',
    body = '',
  } = {},
) =>
  `<section aria-label="Користувачі" class="col" style="${w >= 900 ? 'width:360px;flex:none;border-right:1px solid var(--border)' : 'flex:1;min-width:0'}">
  <div class="row" style="height:56px;padding:0 8px 0 16px"><div class="grow t-title">Користувачі</div><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  <div style="flex:1;min-height:0;overflow:hidden">${banner}${searchField('Ім’я, email, Telegram')}${
    w >= 900
      ? filterRow(seg, role)
          .replace('overflow-x:auto', 'flex-wrap:wrap;overflow:visible')
          .replace(/-webkit-mask-image:[^;]+;mask-image:[^;"]+/, '')
      : filterRow(seg, role)
  }${
    body ||
    `${sortHead(count)}<div class="group" data-grid data-uniform style="margin:0 12px">${rows
      .map((x, i) =>
        w >= 900
          ? userRow(x, { selected: i === selected, compact: true, trigger: true })
          : tabletRow(x),
      )
      .join('')}</div>`
  }</div></section>`

/**
 * 640–899 row (R2-13; owner look 2026-11-30, foundation `listrow-data-chips-768`): every row has one height.
 * Line 1: name with the «Ви» badge in its own slot (it never pushes the name), the Telegram handle, the added time.
 * Line 2: the email, the skill chips on ONE line with «+N» (left empty when there are none), the role pill in a fixed
 * 104 px track, right-aligned. The row link is an overlay under the text; «+N» and «⋯» sit above it.
 */
const SKILLS_W = 196
function tabletRow(x) {
  const acts = x.self || x.role !== 'ADMIN'
  const badge = `<span class="pill" style="min-height:20px;height:20px;font-size:12px;padding:0 8px;white-space:nowrap">${R[x.role]}</span>`
  return `<div class="lrow two" data-row${x === LONG ? ' data-atypical' : ''} style="padding:0;gap:0;--inset:64px;position:relative"><a href="#" aria-label="${x.name}, ${R[x.role]}${x.self ? ', це ви' : ''}" style="position:absolute;inset:0"></a><div style="flex:1;min-width:0;pointer-events:none;display:grid;grid-template-columns:36px minmax(0,1fr) ${SKILLS_W}px 104px;column-gap:12px;row-gap:4px;align-items:start;padding:12px 4px 12px 16px;min-height:64px">
  <span data-track="avatar" style="grid-row:1 / span 2">${av(x, 36)}</span><span data-track="name" style="display:grid;grid-template-columns:minmax(0,1fr) 32px;column-gap:8px;align-items:center;height:22px;min-width:0"><span class="t-body trunc" style="font-weight:500">${x.name}</span><span data-slot="badge" style="display:flex">${x.self ? youPill : ''}</span></span><span data-track="contact" class="t-foot muted trunc" style="grid-column:3;grid-row:1;line-height:22px">${x.tg}</span><span data-track="time" data-edge="end" class="t-foot muted num" style="grid-column:4;grid-row:1;text-align:right;white-space:nowrap;line-height:22px">${x.added}</span>
  <span data-track="email" class="t-foot muted trunc" style="grid-column:2;grid-row:2;line-height:24px">${x.email}</span><span data-track="skills" style="grid-column:3;grid-row:2;min-height:24px;min-width:0">${x.tech.length ? techCell(x.tech, 3, SKILLS_W) : ''}</span><span data-track="role" data-edge="end" style="grid-column:4;grid-row:2;display:flex;justify-content:flex-end;align-items:center;min-height:24px">${badge}</span></div>${acts ? moreBtn(x).replace('style="', 'style="position:relative;z-index:1;align-self:center;') : '<span aria-hidden="true" style="width:48px;flex:none"></span>'}</div>`
}

/** ≥ 900 detail pane with a list summary and authorized profile details. */
function detailPane(x, { archived = false, outside = false } = {}) {
  const contactLink = (href, label) =>
    `<a href="${href}" style="display:inline-flex;align-items:center;min-height:44px;min-width:44px;max-width:100%;color:var(--primary);text-decoration:none">${label}</a>`
  const section = (title, rows, action = '') =>
    `<section class="col" style="gap:8px"><header class="row" style="min-height:44px;justify-content:space-between;gap:8px"><h3 class="t-head" style="margin:0">${title}</h3>${action}</header><dl class="group" style="margin:0;padding:12px;display:grid;grid-template-columns:88px minmax(0,1fr);gap:8px 12px">${rows.map(([label, value]) => `<dt class="t-foot muted">${label}</dt><dd class="t-body trunc" style="margin:0">${value}</dd>`).join('')}</dl></section>`
  const copy = (label) =>
    `<button type="button" class="btn ghost" aria-label="${label}" style="width:44px;height:44px;padding:0;flex:none">${icon('copy', { size: 18 })}</button>`
  const wallet =
    x.name === 'Анна Бондар'
      ? section('Реквізити для виплат', [
          ['Мережа', 'ERC-20'],
          [
            'Адреса',
            `<code style="font-family:monospace;overflow-wrap:anywhere">${F.DEMO_WALLET}</code>${copy('Копіювати адресу гаманця')}`,
          ],
        ])
      : ''
  return `<section aria-label="Користувач" class="grow col" style="background:var(--bg);min-width:0">
  <div class="row" style="height:56px;padding:0 8px 0 20px;gap:4px;border-bottom:1px solid var(--border);flex:none"><div class="grow"></div>${x.otherAdmin ? '' : `<button type="button" class="btn ghost" style="height:44px;padding:0 10px;font-size:17px;font-weight:500;color:var(--primary)">${archived ? `${icon('archive-restore', { size: 18 })}Відновити з архіву` : 'Редагувати'}</button><button type="button" class="iconbtn" aria-label="Дії з користувачем" aria-haspopup="menu">${icon('ellipsis', { size: 22 })}</button>`}</div>${outside ? `<div role="status" class="row" style="gap:10px;margin:12px 16px 0;padding:8px 8px 8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);flex:none"><span class="grow t-foot">Цього користувача немає в поточних результатах.</span><button type="button" class="btn ghost" style="height:44px;padding:0 10px;font-size:15px;font-weight:600;color:var(--primary)">Зняти вибір</button></div>` : ''}
  <div class="col" style="flex:1;min-height:0;overflow:auto;padding:16px;gap:24px">
  <div class="row" style="gap:12px;align-items:flex-start">${av(x, 56)}<div class="col" style="gap:4px;min-width:0"><div class="t-title trunc">${x.name}</div><div class="row t-foot muted" style="gap:12px;flex-wrap:wrap"><span>${R[x.role]}</span><span>${x.archived ? `Архівовано ${x.archived}` : `Додано ${x.added}`}</span></div></div></div>
  ${section(
    'Контакти',
    [
      [
        'Email',
        `<span style="color:var(--primary)">${contactLink(`mailto:${x.email}`, x.email)}</span>${copy('Копіювати email')}`,
      ],
      ['Telegram', x.tg ? contactLink(`https://t.me/${x.tg.slice(1)}`, x.tg) : 'Не вказано'],
      [
        'Телефон',
        x.phone ? contactLink(`tel:${x.phone.replaceAll(' ', '')}`, x.phone) : 'Не вказано',
      ],
    ],
    x.otherAdmin
      ? ''
      : '<button type="button" class="btn ghost" style="height:44px;color:var(--primary)">Змінити контакти</button>',
  )}
  ${wallet}
  ${x.tech.length ? section('Професія', [['Технології', techCell(x.tech, x.tech.length)]]) : ''}
  <div class="col" style="gap:8px;align-items:flex-start"><a class="btn secondary" href="#">Відкрити профіль</a><div class="t-foot muted">Фінанси, контракти й документи є у профілі.</div></div></div></section>`
}

/** R6-08: the detail pane while the list pane shows an error or no results — no selection, the reason in one line. */
const detailState = (title, text) =>
  `<section aria-label="Користувач" class="grow col" style="background:var(--bg);min-width:0">${stateBlock({ ic: 'user-round', title, text })}</section>`
/** P12: two-pane with no selection — the detail pane says what to do, the list pane keeps working. */
const detailEmpty = `<section aria-label="Користувач" class="grow col" style="background:var(--bg);min-width:0">${stateBlock({ ic: 'user-round', title: 'Оберіть користувача', text: 'Профіль і контакти з’являться тут.' })}</section>`
/** P12: loading in the list pane — rows in the final shape, announced once. */
const listSkeleton = `<div role="status" aria-label="Завантаження користувачів" class="group" style="margin:12px 12px 0">${Array.from(
  { length: 9 },
  () =>
    `<div class="lrow" style="min-height:64px;gap:12px"><span class="sk" style="width:40px;height:40px;border-radius:20px;flex:none"></span><span class="grow col" style="gap:8px"><span class="sk" style="height:12px;width:50%"></span><span class="sk" style="height:10px;width:72%"></span></span></div>`,
).join('')}</div>`
/** P10: the sort menu (same options as the phone sort sheet) for a layout where «Додано» is not a column. */
const sortMenu = (top, left, { touch = false } = {}) => {
  const opts = [
    ['За ім’ям', 'А → Я', true],
    ['За ім’ям', 'Я → А'],
    ['За роллю', 'А → Я'],
    ['За роллю', 'Я → А'],
    ['Спочатку нові', 'Додано'],
    ['Спочатку старі', 'Додано'],
  ]
  return `<div role="listbox" aria-label="Сортування" style="position:absolute;top:${top}px;left:${left}px;width:260px;z-index:40;background:var(--popover);border:1px solid var(--border);border-radius:12px;box-shadow:0 20px 50px oklch(0 0 0 / 0.6);padding:4px 0">${opts.map(([t, s, cur]) => `<div role="option" aria-selected="${Boolean(cur)}" class="row" style="gap:10px;height:${touch ? 44 : 40}px;padding:0 12px;font-size:${touch ? 16 : 14}px"><span class="grow row" style="gap:8px"><span style="${cur ? 'font-weight:600' : ''}">${t}</span><span class="muted">${s}</span></span>${cur ? `<span style="color:var(--primary)">${icon('check', { size: 16, stroke: 2.6 })}</span>` : ''}</div>`).join('')}</div>`
}

const touchFoot = (o) => F.actions(o)
// shortcut: the foundation keyboard's height at 1024 is read off the render, not a foundation constant; re-measure if textKeyboard() changes
const KBD_1024 = 300

export function wideFrames() {
  const OLEH_I = IDX('Олег Ткач') // resolved at call time: users.mjs and this module import each other
  const CREATE = 'Створити користувача'
  const EDIT = 'Редагувати'
  const READY = 'Позначити готовим до підписання'
  const DRAFT = 'Зберегти чернетку'
  const T768 = (o = {}) =>
    tablet({
      w: 768,
      h: 1024,
      active: '/users',
      list: tabList(768, o.listOpts),
      overlay: o.overlay ?? '',
    })
  const touchPanel = (o) => panel(400, { touch: true, ...o })
  // M11: the ≥ 1440 panel is non-modal, so the table reflows (Додано dropped) beside it.
  const P = (o) => ({ panelOpen: true, ...o })
  const SENIORS = USERS.filter((x) => x.role === 'SENIOR')
  const WITHOUT_YULIIA = USERS.filter((x) => x.name !== F.PLAIN_NAME)
  const errorBlock = (h = 36, fs = 14) =>
    stateBlock({
      ic: 'cloud-alert',
      tone: 'var(--destructive)',
      role: 'alert',
      title: 'Не вдалося завантажити користувачів',
      text: 'Сервер не відповів. Спробуйте ще раз.',
      action: `<span class="btn sm secondary" style="height:${h}px;font-size:${fs}px">${icon('rotate-cw', { size: 15 })}Спробувати ще раз</span>`,
    })
  // N7 footer: the way out is the primary, the create button stays disabled and points at the alert.
  const dConflictFoot = `<div class="row" style="gap:8px"><span class="grow"></span><span class="btn sm secondary" aria-disabled="true" aria-describedby="cf-r" style="height:36px;font-size:14px;opacity:0.45">${CREATE}</span><span class="btn sm primary" style="height:36px;font-size:14px">Почати з іншим email</span></div>`
  const desk = (name, o) => D(name, 1440, 900, usersDesk(1440, 900, o))
  const deskPanelFrame = (name, panelOpts, o = {}) =>
    desk(name, P({ ...o, overlay: deskPanel(1440, panelOpts) + (o.over ?? '') }))
  const tab = (name, o) => T(name, 768, 1024, T768(o))
  return [
    // ---------- tablet ----------
    tab('list-768', {}),
    tab('error-768', { listOpts: { body: errorBlock(44, 16) } }),
    tab('long-768', { listOpts: { rows: [LONG, ...USERS] } }),
    tab('filtered-768', {
      listOpts: { role: 'Сеньйор', rows: SENIORS, count: `${SENIORS.length} з 38` },
    }),
    tab('row-actions-768', {
      // R6-16: the anchored row menu is a non-modal popover (primitives-v2 §12): no scrim
      overlay: rowMenu(404, 24, { touch: true }),
    }),
    T(
      'list-960',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { selected: 0 }),
        detail: detailPane(USERS[0]),
      }),
    ),
    T(
      'list-960-archived',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { selected: 0, rows: ARCHIVED, seg: 1, count: '3 в архіві' }),
        detail: detailPane(ARCHIVED[0], { archived: true }),
      }),
    ),
    // P12: two-pane (≥ 900) states are frames, not rules. The banner lives in the list pane; the detail pane has no selection.
    T(
      'list-960-none',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, {}),
        detail: detailEmpty,
      }),
    ),
    T(
      'list-960-loading',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { body: listSkeleton }),
        detail: detailEmpty,
      }),
    ),
    T(
      'list-960-banner',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, {
          selected: 0,
          // the 360 list pane is under 640 wide, so the banner keeps the phone anatomy (actions under the text)
          banner: unknownBanner(),
          rows: USERS.slice(0, 8),
        }),
        detail: detailPane(USERS[0]),
      }),
    ),
    tab('create-768', {
      overlay: touchPanel({ step: 1, body: F.stepIdentity(), foot: touchFoot({}) }),
    }),
    tab('create-2-768', {
      overlay: touchPanel({ step: 2, body: F.stepRole('SENIOR'), foot: touchFoot({ back: true }) }),
    }),
    tab('create-3-768', {
      overlay: touchPanel({
        step: 3,
        body: F.stepPay('SENIOR'),
        foot: touchFoot({ back: true, primary: CREATE }),
      }),
    }),
    tab('create-3-junior-768', {
      overlay: touchPanel({
        step: 3,
        body: F.stepPay('JUNIOR'),
        foot: touchFoot({ back: true, primary: CREATE }),
      }),
    }),
    tab('create-3-drop-768', {
      overlay: touchPanel({
        step: 3,
        body: F.stepPay('DROP'),
        foot: touchFoot({ back: true, primary: 'Створити дропа' }),
      }),
    }),
    tab('create-pending-768', {
      overlay: touchPanel({
        lead: 'Закрити',
        step: 3,
        body: F.ro(F.stepPay('SENIOR', { filled: true })),
        foot: touchFoot({
          back: true,
          primary: 'Створити дропа',
          pending: true,
          status: 'Створюємо',
        }),
      }),
    }),
    tab('create-error-768', {
      overlay: touchPanel({
        lead: 'Закрити',
        step: 3,
        body: F.stepPay('SENIOR', { alert: F.conflictAlert, filled: true }),
        foot: F.conflictBar(),
      }),
    }),
    // R4-21: the contract step in the 400 panel
    tab('create-4-768', {
      overlay: touchPanel({
        lead: 'Закрити',
        body: F.stepContract(),
        foot: touchFoot({ primary: READY, secondary: DRAFT }),
      }),
    }),
    tab('create-result-768', {
      overlay: touchPanel({
        lead: 'Закрити',
        body: F.stepResult(),
        foot: touchFoot({ primary: 'Готово', secondary: 'Додати контракт' }),
      }),
    }),
    tab('edit-768', {
      overlay: touchPanel({
        title: EDIT,
        body: F.editBody({ role: 'SENIOR' }),
        foot: touchFoot({ primary: 'Зберегти' }),
      }),
    }),
    tab('create-unknown-768', {
      overlay: touchPanel({
        lead: 'Закрити',
        step: 3,
        body: F.ro(F.stepPay('SENIOR', { alert: F.unknownAlert, filled: true })),
        foot: touchFoot({ primary: 'Спробувати ще раз' }),
      }),
    }),
    tab('edit-save-unknown-768', {
      overlay: touchPanel({
        title: EDIT,
        body: F.ro(F.editBody({ role: 'SENIOR', alert: F.editUnknownAlert })),
        foot: touchFoot({ primary: 'Перевірити' }),
      }),
    }),
    tab('archive-confirm-768', { overlay: archiveDialog({ touch: true }) }),
    // N2: soft keyboard up → dialog pinned to the top, impact collapsed, field and buttons above the keyboard
    tab('archive-confirm-keyboard-768', {
      overlay: archiveDialog({ touch: true, impact: 'summary', top: 16 }) + textKeyboard('done'),
    }),
    tab('archive-undo-toast-768', {
      listOpts: { rows: WITHOUT_YULIIA, count: '37 користувачів' },
      overlay: undoToast({ touch: true }),
    }),
    tab('list-write-failed-banner-768', {
      listOpts: {
        banner: wideBanners(failedBanner()),
        rows: USERS.slice(0, 8),
      },
    }),
    // P12: the remaining closed-container outcomes and the dialogs that were rules at 768
    tab('list-unknown-banner-768', {
      listOpts: {
        banner: wideBanners(unknownBanner()),
        rows: USERS.slice(0, 8),
      },
    }),
    tab('list-archive-unknown-banner-768', {
      listOpts: {
        banner: wideBanners(archiveUnknownBanner()),
        rows: USERS.slice(0, 8),
      },
    }),
    // r5 (sonnet 2, fable 2-3): the tablet banner stack — two shown, the rest folded, the rail item carries the dot
    tab('list-banners-stack-768', {
      listOpts: {
        banner: wideBanners(
          `${archiveFailedBanner('Тарас Савчук', true)}${unknownBanner()}${foldBanner(2, 'Невідомо, чи користувача Олег Ткач архівовано')}`,
        ),
        rows: USERS.slice(0, 8),
      },
    }),
    tab('dirty-close-768', {
      overlay:
        touchPanel({
          step: 1,
          body: F.stepIdentity({ focus: '' }),
          foot: touchFoot({}),
        }) + dirtyDialog({ touch: true }),
    }),
    tab('archive-impact-failed-768', {
      overlay: archiveDialog({ touch: true, impact: 'failed' }),
    }),
    // ---------- desktop main ----------
    D('list-1024', 1024, 768, usersDesk(1024, 768, { hover: 2 })),
    D('list-1280', 1280, 800, usersDesk(1280, 800, { hover: 2 })),
    D('list-1440', 1440, 900, usersDesk(1440, 900, { hover: 2 })),
    D('touch-1024', 1024, 768, usersDesk(1024, 768, { touch: true })),
    // R2-18: the chip's «Скинути роль» is a 44 × 44 target on a coarse pointer
    D(
      'filtered-touch-1024',
      1024,
      768,
      usersDesk(1024, 768, {
        touch: true,
        role: 'Сеньйор',
        rows: SENIORS,
        count: `${SENIORS.length} з 38`,
      }),
    ),
    desk('list-unknown-banner-1440', { banner: deskBanner(unknownBanner()) }),
    desk('list-write-failed-banner-1440', { banner: deskBanner(failedBanner()) }),
    desk('list-archive-unknown-banner-1440', {
      banner: deskBanner(archiveUnknownBanner()),
    }),
    // P3 / P4: banners stack newest first (two shown, the rest fold); a failed check keeps the unknown banner and says so
    // R4-02: the sidebar «Користувачі» row carries the off-route dot while banners are unresolved
    D(
      'list-banners-stack-1440',
      1440,
      900,
      withNavDot(
        usersDesk(1440, 900, {
          banner: deskBanner(
            `${archiveFailedBanner('Тарас Савчук', true)}${unknownBanner()}${foldBanner(2, 'Невідомо, чи користувача Олег Ткач архівовано')}`,
          ),
        }),
      ),
    ),
    desk('list-banner-check-failed-1440', {
      banner: deskBanner(archiveUnknownBanner('Олег Ткач', false, CHECK_FAILED_NOTE)),
    }),
    // P10: at 1024 «Додано» is not a column, so the sort lives in a menu beside the filters
    D('sort-menu-1024', 1024, 768, usersDesk(1024, 768, { overlay: sortMenu(114, 620) })),
    // ---------- desktop states ----------
    D(
      'loading-1440',
      1440,
      900,
      usersDesk(1440, 900, {
        rows: [],
        skeleton: 10,
        count: '',
      }),
    ),
    desk('filtered-1440', { role: 'Сеньйор', rows: SENIORS, count: `${SENIORS.length} з 38` }),
    desk('no-results-1440', {
      role: 'Сеньйор',
      q: 'Залізняк',
      count: '0 з 38',
      inner: stateBlock({
        ic: 'search-x',
        title: 'Нічого не знайдено',
        text: 'Немає користувачів, що відповідають пошуку «Залізняк» і ролі «Сеньйор».',
        action: `<span class="btn sm secondary" style="height:36px;font-size:14px">${icon('rotate-ccw', { size: 15 })}Скинути фільтри</span>`,
      }),
    }),
    desk('archive-1440', { seg: 1, rows: ARCHIVED, count: '3 в архіві', hover: 0 }),
    desk('archive-empty-1440', {
      seg: 1,
      count: '0 в архіві',
      inner: stateBlock({
        ic: 'archive',
        title: 'В архіві нікого немає',
        text: 'Тут з’являться архівовані користувачі. Будь-кого з них можна відновити.',
        action: `<span class="btn sm secondary" style="height:36px;font-size:14px">Показати активних</span>`,
      }),
    }),
    D('error-1440', 1440, 900, usersDesk(1440, 900, { count: '', inner: errorBlock() })),
    D('long-1440', 1440, 900, usersDesk(1440, 900, { rows: [LONG, ...USERS] })),
    D('long-1024', 1024, 768, usersDesk(1024, 768, { rows: [LONG, ...USERS] })),
    desk('row-menu-1440', { hover: 2, overlay: rowMenu(275, 40) }),
    desk('row-menu-self-1440', { hover: 1, overlay: rowMenu(235, 40, { self: true }) }),
    // ---------- desktop create ----------
    deskPanelFrame('create-1-1440', { step: 1, body: F.stepIdentity(), foot: dFoot() }),
    D(
      'create-1-1024',
      1024,
      768,
      usersDesk(1024, 768, {
        overlay: deskPanel(1024, { step: 1, body: F.stepIdentity(), foot: dFoot() }),
      }),
    ),
    // R4-04: the longest footer of the 420 modal panel (step 3: «Назад» + «Скасувати» + the long primary)
    D(
      'create-3-1024',
      1024,
      768,
      usersDesk(1024, 768, {
        overlay: deskPanel(1024, {
          step: 3,
          body: F.stepPay('SENIOR'),
          foot: dFoot({ back: true, primary: CREATE, hint: false }),
        }),
      }),
    ),
    deskPanelFrame('create-2-1440', {
      step: 2,
      body: F.stepRole('SENIOR'),
      foot: dFoot({ back: true }),
    }),
    deskPanelFrame('create-3-1440', {
      step: 3,
      body: F.stepPay('SENIOR'),
      foot: dFoot({ back: true, primary: CREATE }),
    }),
    deskPanelFrame('create-3-junior-1440', {
      step: 3,
      body: F.stepPay('JUNIOR'),
      foot: dFoot({ back: true, primary: CREATE }),
    }),
    deskPanelFrame('create-3-drop-1440', {
      step: 3,
      body: F.stepPay('DROP'),
      foot: dFoot({ back: true, primary: 'Створити дропа' }),
    }),
    // N3: while the POST is in flight fields are read-only, «Створити» and «Назад» are aria-disabled, ✕ / Esc stay enabled
    deskPanelFrame('create-pending-1440', {
      step: 3,
      body: `${F.ro(F.stepPay('SENIOR', { filled: true }))}<span class="sr-only" role="status">Створюємо користувача</span>`,
      foot: dFoot({
        back: true,
        primary: 'Створити дропа',
        pending: true,
        cancel: 'Закрити',
      }).replace(
        '<span class="btn sm secondary" style="height:36px;font-size:14px">Назад',
        '<span class="btn sm secondary" aria-disabled="true" style="height:36px;font-size:14px;opacity:0.45">Назад',
      ),
    }),
    deskPanelFrame('create-error-1440', {
      step: 3,
      body: F.stepPay('SENIOR', { alert: F.conflictAlert, filled: true }),
      foot: dConflictFoot,
    }),
    deskPanelFrame('create-unknown-1440', {
      step: 3,
      body: F.ro(F.stepPay('SENIOR', { alert: F.unknownAlert, filled: true })),
      foot: dFoot({ back: true, primary: 'Спробувати ще раз', cancel: 'Закрити' }),
    }),
    // N4: result screen after the POST, then the contract
    deskPanelFrame('create-result-1440', {
      lead: 'Закрити',
      body: F.stepResult(),
      foot: dFoot({ primary: 'Готово', secondary: 'Додати контракт', hint: false }),
    }),
    deskPanelFrame('create-result-none-1440', {
      body: F.stepResult({ none: true }),
      foot: dFoot({ primary: 'Готово', cancel: '', hint: false }),
    }),
    deskPanelFrame('create-4-1440', {
      body: F.stepContract(),
      foot: dFoot({ primary: READY, secondary: DRAFT, hint: false }),
    }),
    // P11: above 1440 the column keeps its 1280 cap, stays left-aligned and gives up only what the 480 panel would cover
    D(
      'create-1-1920',
      1920,
      1080,
      usersDesk(1920, 1080, {
        panelOpen: true,
        overlay: deskPanel(1920, { step: 1, body: F.stepIdentity(), foot: dFoot() }),
      }),
    ),
    deskPanelFrame(
      'dirty-close-1440',
      { step: 1, body: F.stepIdentity({ focus: '' }), foot: dFoot() },
      { over: dirtyDialog() },
    ),
    // R2-21: Технології comes from the list row, so the loading frame shows the real chips
    deskPanelFrame(
      'edit-1440',
      {
        title: EDIT,
        body: F.editBody({ loading: true }),
        foot: dFoot({ primary: 'Зберегти' }).replace(
          'class="btn sm primary" style="',
          'class="btn sm primary" aria-disabled="true" style="opacity:0.5;',
        ),
      },
      { selected: OLEH_I },
    ),
    deskPanelFrame(
      'email-change-1440',
      {
        title: EDIT,
        body: F.editBody({ loading: false, email: 'oleh.tkach@example.org' }),
        foot: dFoot({ primary: 'Зберегти' }),
      },
      { selected: OLEH_I, over: emailDialog() },
    ),
    // R6-03: the return path at 1440 — the edit panel reopened with the kept input after «unchanged»
    deskPanelFrame(
      'edit-check-reopened-1440',
      {
        title: EDIT,
        body: F.editBody({ state: 'reopened' }),
        foot: dFoot({ primary: 'Зберегти' }),
      },
      { selected: OLEH_I },
    ),
    // R6-03: mark-ready unknown at 1440 — fields read-only, the primary checks the contract status
    deskPanelFrame('create-4-ready-unknown-1440', {
      lead: 'Закрити',
      body: F.ro(F.stepContract({ alert: F.readyUnknownAlert })),
      foot: dFoot({ primary: 'Перевірити', cancel: 'Закрити', hint: false }),
    }),
    // R7-27: the loaded edit panel at 1440 (edit-1440 is the loading state)
    deskPanelFrame(
      'edit-loaded-1440',
      { title: EDIT, body: F.editBody({ loading: false }), foot: dFoot({ primary: 'Зберегти' }) },
      { selected: OLEH_I },
    ),
    // R7-02: the check conflict at 1440 — current values in the fields, the person's own value under each changed field
    deskPanelFrame(
      'edit-check-conflict-1440',
      {
        title: EDIT,
        body: F.editBody({ state: 'conflict' }),
        foot: dFoot({ primary: 'Зберегти' }),
      },
      { selected: OLEH_I },
    ),
    // ---------- desktop archive ----------
    desk('archive-confirm-1440', { selected: OLEH_I, overlay: archiveDialog() }),
    // P6: the impact count failed — one retry in the block, no typed-name field until it loads
    desk('archive-impact-failed-1440', {
      selected: OLEH_I,
      overlay: archiveDialog({ impact: 'failed' }),
    }),
    desk('archive-armed-1440', { selected: OLEH_I, overlay: archiveDialog({ armed: true }) }),
    // P7 + R3-20: an HR user (list index 3) with nothing attached; the selected-row cue is on the row being archived
    desk('archive-plain-confirm-1440', {
      selected: 3,
      overlay: archiveDialog({ impact: 'plain' }),
    }),
    desk('archive-undo-toast-1440', {
      rows: WITHOUT_YULIIA,
      count: '37 користувачів',
      overlay: undoToast(),
    }),
    desk('archive-unknown-1440', {
      selected: OLEH_I,
      overlay: archiveDialog({ unknown: true }),
    }),
    // ---------- permission ----------
    // R6-10: the refused role's own shell (foundation desktop() role) — no «Користувачі» destination, no CTA
    D(
      'permission-1440',
      1440,
      900,
      desktop({
        w: 1440,
        h: 900,
        role: 'HR',
        active: '',
        crumb: ['Люди', 'Користувачі'],
        content: permissionBlock(),
      }).replace(/<span class="btn primary"[\s\S]*?<\/span><\/span><\/header>/, '</header>'),
    ),
    // ---------- round 7 frames (council r6) ----------
    // R6-10: another ADMIN selected — the preview header has no edit and no «⋯»
    T(
      'list-960-other-admin',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { selected: IDX('Олена Коваль') }),
        detail: detailPane(USERS[IDX('Олена Коваль')]),
      }),
    ),
    // R6-11: the selected user fell out of the filter — marked, with «Зняти вибір»
    T(
      'list-960-filtered-out',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { role: 'Сеньйор', rows: SENIORS, count: `${SENIORS.length} з 38` }),
        detail: detailPane(USERS[3], { outside: true }),
      }),
    ),
    // R6-08: the detail pane during a list error and with no results
    T(
      'list-960-error',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { body: errorBlock(44, 16) }),
        detail: detailState(
          'Список не завантажився',
          'Профіль з’явиться, коли список завантажиться.',
        ),
      }),
    ),
    T(
      'list-960-no-results',
      960,
      720,
      tablet({
        w: 960,
        h: 720,
        active: '/users',
        list: tabList(960, { role: 'Сеньйор', body: noResults() }),
        detail: detailState('Нікого не обрано', 'Скиньте фільтри, щоб обрати користувача.'),
      }),
    ),
    // R6-08: offline before the list ever loaded
    tab('offline-cold-768', { listOpts: { body: F.offlineColdBlock() } }),
    D(
      'offline-cold-1440',
      1440,
      900,
      usersDesk(1440, 900, { count: '', inner: F.offlineColdBlock(36, 14) }),
    ),
    // R6-16: the tablet sort menu, 44 px options, anchored to the sort control
    tab('sort-menu-768', { overlay: sortMenu(196, 470, { touch: true }) }),
    // R6-15: «Усі» with archived users gets the «Архівовано» column at 1024
    D(
      'all-mixed-1024',
      1024,
      768,
      usersDesk(1024, 768, {
        seg: 2,
        rows: [...USERS.slice(0, 6), ...ARCHIVED].sort((a, b) =>
          new Intl.Collator('uk').compare(a.name, b.name),
        ),
        count: '41 користувач',
      }),
    ),
    // R6-17: the «Архів» tab with the 480 create panel open — email under the name (MIN_EMAIL fallback)
    deskPanelFrame(
      'archive-panel-1440',
      { step: 1, body: F.stepIdentity(), foot: dFoot() },
      { seg: 1, rows: ARCHIVED, count: '3 в архіві' },
    ),
    // R6-18: coarse pointer at desktop width, on-screen keyboard up — the 420 panel ends above it, focused field visible
    D(
      'create-touch-1024',
      1024,
      768,
      usersDesk(1024, 768, {
        touch: true,
        overlay:
          panel(420, {
            modal: true,
            touch: true,
            step: 1,
            body: F.stepIdentity(),
            foot: touchFoot({}),
            kbdH: KBD_1024,
          }) + textKeyboard('next'),
      }),
    ),
  ]
}
