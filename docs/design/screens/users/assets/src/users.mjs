// Users list + add employee — HTML prototypes (design-gate: degraded). Built only from the foundation
// v2 tokens and primitives in docs/design/screens/_foundation/assets/src; sample data is invented.
import {
  icon,
  page,
  phone,
  field,
  segmented,
  safeBottom,
  snackbar,
} from '../../../_foundation/assets/src/base.mjs'
import {
  tabScreen,
  topBar,
  largeTitle,
  searchField,
  chips,
  financeBody,
  TABBAR_H,
} from '../../../_foundation/assets/src/mobile.mjs'
import {
  sheet,
  closeBtn,
  safeTop,
  skeletonList,
  SCROLL_END,
} from '../../../_foundation/assets/src/mobile-overlays.mjs'
import {
  actionConfirm,
  primaryBtn,
  submitBar,
  textKeyboard,
  TEXT_H,
} from '../../../_foundation/assets/src/money-form.mjs'
import * as F from './users-forms.mjs'
import { wideFrames } from './users-wide.mjs'
import { desktop } from '../../../_foundation/assets/src/desktop.mjs'
import { tablet } from '../../../_foundation/assets/src/tablet.mjs'

const M = (name, w, h, body) => ({ name, w, h, dpr: 2, html: page(body, { width: w }) })
const D = (name, w, h, body) => ({ name, w, h, dpr: 1, html: page(body, { width: w }) })

// ---------- invented sample data (no real people) ----------
export const R = {
  ADMIN: 'Адміністратор',
  SENIOR: 'Сеньйор',
  JUNIOR: 'Джуніор',
  HR: 'HR',
  DROP: 'Дроп',
}
const u = (i, name, email, role, tg, phone, tech, added, extra = {}) => ({
  i,
  name,
  email,
  role,
  tg,
  phone,
  tech,
  added,
  ...extra,
})
export const USERS = [
  u(
    'АБ',
    'Анна Бондар',
    'anna.bondar@example.com',
    'SENIOR',
    '@anna_b',
    '+380 50 000 01 01',
    ['React', 'Node.js', 'PostgreSQL'],
    '2 дні тому',
  ),
  u(
    'ВК',
    'Віктор Кравець',
    'viktor.kravets@example.com',
    'ADMIN',
    '@vkravets',
    '',
    [],
    '1 рік тому',
    { self: true },
  ),
  u(
    'ДЛ',
    'Дмитро Лисенко',
    'dmytro.lysenko@example.com',
    'JUNIOR',
    '@d_lysenko',
    '',
    ['Vue', 'TypeScript'],
    '5 днів тому',
  ),
  u(
    'ІМ',
    'Ірина Мельник',
    'iryna.melnyk@example.com',
    'HR',
    '@iryna_hr',
    '+380 67 000 02 02',
    [],
    '3 тижні тому',
  ),
  u(
    'МП',
    'Марія Петренко',
    'mariia.petrenko@example.com',
    'HR',
    '',
    '+380 63 000 03 03',
    [],
    '2 місяці тому',
  ),
  u('ОК', 'Олена Коваль', 'olena.koval@example.com', 'ADMIN', '@okoval', '', [], '8 місяців тому', {
    otherAdmin: true,
  }),
  u(
    'ОТ',
    'Олег Ткач',
    'oleh.tkach@example.com',
    'SENIOR',
    '@oleh_t',
    '',
    ['Python', 'Django', 'AWS', 'Docker', 'Redis', 'Celery', 'Go'],
    '1 місяць тому',
  ),
  u(
    'ТС',
    'Тарас Савчук',
    'taras.savchuk@example.com',
    'DROP',
    '@t_savchuk',
    '',
    [],
    '4 місяці тому',
  ),
  u(
    'ЮГ',
    'Юлія Гнатюк',
    'yuliia.hnatiuk@example.com',
    'JUNIOR',
    '',
    '',
    ['Java', 'Spring'],
    '6 днів тому',
  ),
  u(
    'СШ',
    'Сергій Шевчук',
    'serhii.shevchuk@example.com',
    'SENIOR',
    '@s_shevchuk',
    '+380 93 000 04 04',
    ['iOS', 'Swift'],
    '3 місяці тому',
  ),
]
USERS.sort((a, b) => new Intl.Collator('uk').compare(a.name, b.name)) // R7-23: the list's own «↑ Ім’я» order
export const ARCHIVED = [
  u(
    'ПЗ',
    'Павло Зінченко',
    'pavlo.zinchenko@example.com',
    'JUNIOR',
    '',
    '',
    ['PHP'],
    '1 рік тому',
    { archived: '12.10.2026' },
  ),
  u(
    'НР',
    'Наталія Руденко',
    'nataliia.rudenko@example.com',
    'SENIOR',
    '@n_rudenko',
    '',
    ['C#', '.NET'],
    '2 роки тому',
    { archived: '03.09.2026' },
  ),
  u('КВ', 'Костянтин Волошин', 'kostiantyn.voloshyn@example.com', 'HR', '', '', [], '1 рік тому', {
    archived: '21.08.2026',
  }),
]
export const LONG = u(
  'ОЛ',
  'Олександра-Вікторія Литвиненко-Старовойтенко',
  'oleksandra-viktoriia.lytvynenko-starovoitenko@example.com',
  'SENIOR',
  '@oleksandra_viktoriia_lytvynenko',
  '+380 50 000 05 05',
  ['TypeScript', 'React Native', 'GraphQL', 'Kubernetes', 'Terraform', 'Elixir', 'Rust', 'Kafka'],
  'щойно',
)

// ---------- mobile list ----------
const sr = (t) =>
  `<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">${t}</span>`
export const youPill = `<span class="pill y" style="height:20px;font-size:11px;font-weight:600;padding:0 6px">Ви</span>`
const PHONE_TRACKS = '36px minmax(0,1fr) 32px'
const avatar = (x, size = 40) =>
  `<div class="lead av" aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:${size / 2}px${x.archived ? ';background:var(--surface);color:var(--muted-fg)' : ''}">${x.i}</div>`
/** Another ADMIN's row has no actions (as today); every other row has the 44 px «⋯» (M10). */
const hasActions = (x) => x.self || x.role !== 'ADMIN'
// SOL-D-7 / owner 2026-12-05: an archived row's one action is visible on the row itself: «Відновити».
const restoreBtn = (x) =>
  `<button type="button" aria-label="Відновити з архіву ${x.name}" style="appearance:none;border:0;background:none;color:var(--primary);width:44px;height:44px;margin-right:4px;border-radius:22px;display:grid;place-items:center;flex:none">${icon('archive-restore', { size: 20 })}</button>`
export const moreBtn = (x, focus = false) =>
  `<button type="button" aria-label="Дії: ${x.name}" aria-haspopup="dialog" style="appearance:none;border:0;background:none;color:var(--muted-fg);width:44px;height:44px;margin-right:4px;border-radius:22px;display:grid;place-items:center;flex:none${focus ? ';box-shadow:0 0 0 2px var(--bg),0 0 0 4px var(--primary)' : ''}">${icon('ellipsis', { size: 20 })}</button>`

/**
 * Row: a link (avatar, name wrapping to two lines, «Роль · email» or «Архівовано {date}», optional match line).
 * primitives-v2 «Row actions» (R2-30): a phone row pushes the profile, so it has no «⋯» — swipe, long-press
 * (`row-actions-375`) and the profile carry its actions. `trigger` (the ≥ 640 list pane) adds the 44 px «⋯» in a
 * reserved trailing slot; a row with no actions keeps the empty slot. The link and «⋯» are never nested.
 */
export function userRow(
  x,
  {
    selected = false,
    swipe = '',
    added = false,
    match = '',
    pressed = false,
    compact = false,
    trigger = false,
    busy = false,
  } = {},
) {
  // R3-15: in the 360 px list pane of the two-pane layout the archive date is DD.MM.YY, so it is never cut
  // owner look 2026-11-30: the role always takes its own line («Адміністратор» + an email never fits one line at
  // 375 and is never cut, OD-7), so every row of a list has one height
  const archivedOn = compact
    ? x.archived?.replace(/^(\d\d\.\d\d\.)\d\d(\d\d)$/, '$1$2')
    : x.archived
  const time = added && !x.archived ? x.added : ''
  const meta = x.archived ? `Архівовано ${archivedOn}` : x.email
  const m = match
    ? `<div class="t-foot trunc" style="color:var(--fg);grid-column:2/-1">${match}</div>`
    : ''
  const label = `${x.name}, ${R[x.role]}${x.archived ? `, архівовано ${x.archived}` : ''}${x.self ? ', це ви' : ''}${match ? `, ${match.replace(/<[^>]+>/g, '')}` : ''}`
  // primitives-v2 §12.0: one selection cue — `--raised`, a 2 px `--primary` leading bar, `aria-current`; pressed is `--accent`
  const bg = selected
    ? 'var(--raised);box-shadow:inset 2px 0 0 var(--primary)'
    : pressed
      ? 'var(--accent)'
      : 'var(--card)'
  // R6-35 / R4-11: an optimistic restore shows a spinner in the trailing slot until the server answers
  const slot = busy
    ? '<span role="status" aria-label="Відновлюємо" style="width:44px;height:44px;margin-right:4px;display:grid;place-items:center;flex:none"><span style="width:18px;height:18px;border-radius:9px;border:2px solid var(--input-border);border-top-color:var(--primary)"></span></span>'
    : // SOL-D-7: an archived row shows «Відновити» on every class, the phone list included.
      x.archived && hasActions(x)
      ? restoreBtn(x)
      : !trigger
        ? ''
        : hasActions(x)
          ? moreBtn(x)
          : '<span aria-hidden="true" style="width:48px;flex:none"></span>'
  const row = `<div class="lrow two" data-row${x === LONG ? ' data-atypical' : ''} style="padding:0;gap:0;--inset:64px;background:${bg}${swipe ? ';transform:translateX(-176px)' : ''}">
  <a href="#" aria-label="${label}"${selected ? ' aria-current="true"' : ''} style="flex:1;min-width:0;display:grid;grid-template-columns:${added ? '36px minmax(0,1fr) auto auto' : PHONE_TRACKS};column-gap:8px;align-items:start;padding:12px ${trigger ? 4 : 16}px 12px 16px;color:inherit;text-decoration:none;min-height:64px">
  <span data-track="avatar" style="grid-row:span 2">${avatar(x, 36)}</span><span data-track="name" class="t-body trunc" style="grid-column:${x.self ? 2 : '2/4'};font-weight:500;${x.archived ? 'color:var(--muted-fg)' : ''}">${x.name}</span>${x.self ? `<span data-track="self" style="display:flex">${youPill}</span>` : ''}${added ? `<span data-track="added" data-edge="end" class="t-cap muted num" style="text-align:right;white-space:nowrap">${time}</span>` : ''}
  <span class="row t-foot muted" data-track="meta" style="grid-column:2/-1;gap:2px 8px;flex-wrap:wrap"><span style="font-weight:500;flex-basis:100%">${R[x.role]}</span><span class="trunc">${meta}</span></span>${m}</a>${slot}</div>`
  return swipe ? `<div style="position:relative;overflow:hidden">${swipe}${row}</div>` : row
}
const list = (rows, opts) =>
  `<div class="group" data-grid data-uniform>${rows.map((x) => userRow(x, opts)).join('')}</div>`
/** Count (sentence case, never the uppercase overline) + the sort control (a real 44 px button). */
export const sortHead = (count, sort = 'Ім’я', dir = '↑') =>
  `<div class="sechead" style="padding-top:12px;align-items:center"><span role="status" class="t-foot muted num" style="font-weight:500">${count}</span><button type="button" class="btn ghost" aria-haspopup="dialog" aria-label="Сортування: ${sort}, ${dir === '↑' ? 'за зростанням' : 'спочатку нові'}" style="height:44px;padding:0 4px 0 12px;margin-right:-4px;font-size:15px;font-weight:500;color:var(--muted-fg);gap:6px">${icon(dir === '↑' ? 'arrow-up' : 'arrow-down', { size: 16 })}${sort}</button></div>`

const STATUS = ['Активні', 'Архів', 'Усі']
/** Status (single choice, URL) + role chip; the row scrolls with a 16 px edge fade when it does not fit. */
export function filterRow(seg = 0, role = '', w = 375, busySeg = -1) {
  // R6-09: under 360 the Role chip leads the row and the status pills tighten, so «Роль» is never cropped at 320
  const narrow = w < 360
  const c = STATUS.map(
    (t, i) =>
      `<span class="row" role="radio" aria-checked="${i === seg}"${i === busySeg ? ' aria-busy="true"' : ''} style="flex:none;gap:8px;height:44px;padding:0 ${narrow ? 12 : 16}px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;${i === seg ? 'background:var(--fg);color:var(--bg)' : 'background:var(--surface);color:var(--fg);border:1px solid var(--border)'}">${t}${i === busySeg ? '<span aria-hidden="true" style="width:14px;height:14px;border-radius:7px;border:2px solid var(--input-border);border-top-color:var(--primary)"></span>' : ''}</span>`,
  ).join('')
  const r = role
    ? `<span class="row" style="flex:none;gap:0;height:44px;padding:0 0 0 16px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;background:var(--yellow-subtle);color:var(--primary);border:1px solid oklch(0.32 0.06 85)"><span role="button" aria-haspopup="dialog" aria-label="Роль: ${role}" style="display:flex;align-items:center;height:44px">${role}</span><span role="button" aria-label="Скинути роль" style="width:44px;height:44px;display:grid;place-items:center">${icon('x', { size: 16 })}</span></span>`
    : `<span class="row" role="button" aria-haspopup="dialog" style="flex:none;gap:4px;height:44px;padding:0 12px 0 16px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;background:var(--surface);color:var(--fg);border:1px dashed var(--input-border)">Роль${icon('chevron-down', { size: 15 })}</span>`
  const grp = `<span role="radiogroup" aria-label="Статус" class="row" style="gap:8px;flex:none">${c}</span>`
  return `<div class="row" style="gap:8px;padding:0 16px 6px;overflow-x:auto;scrollbar-width:none;-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 16px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 16px),transparent)">${role || narrow ? r + grp : grp + r}<span style="flex:none;width:8px"></span></div>`
}

function listBody({
  w = 375,
  busySeg = -1,
  seg = 0,
  rows = USERS,
  count = '38 користувачів',
  role = '',
  sort,
  dir,
  extra = '',
  q = '',
  match = {},
} = {}) {
  const s = q ? searchWith(q) : searchField(SEARCH_PH)
  return `${s}${filterRow(seg, role, w, busySeg)}${extra || `${sortHead(count, sort, dir)}<div class="group" data-grid data-uniform>${rows.map((x) => userRow(x, { added: sort === 'Додано', match: match[x.name] ?? '' })).join('')}</div>`}`
}

/** FAB clearance: the foundation tab-root spacer is tab bar + safe area + 80 (FAB 56 + 16 + 8). */
const usersScreen = (w, h, o = {}) =>
  tabScreen({
    w,
    h,
    role: o.navRole ?? 'ADMIN',
    active: o.active ?? '/users',
    title: 'Користувачі',
    sub: o.sub ?? '38 активних',
    body: o.body ?? listBody({ w, ...o }),
    banner: o.banner ?? '',
    overlay: `${SHEET_CSS}${o.overlay ?? ''}`,
    showFab: o.showFab ?? true,
  })
// R1-15: a gap between the sheet lead and the centred title at 375 / 320 (the grid itself is foundation).
const SHEET_CSS = `<style>.sheethead{grid-template-columns:minmax(0,1fr) max-content minmax(0,1fr);column-gap:8px;padding:0 12px}.sheethead .a{padding:0}</style>`

// ---------- mobile: list states ----------
const ROLE_SENIOR = USERS.filter((x) => x.role === 'SENIOR')
export function stateBlock({ title, text, action = '', role = '' }) {
  return `<div ${role ? `role="${role}"` : ''} class="col" style="align-items:flex-start;text-align:left;gap:8px;padding:12px 16px;min-height:64px"><div class="t-head">${title}</div>${text ? `<div class="t-foot muted">${text}</div>` : ''}${action ? `<div style="margin-top:8px">${action}</div>` : ''}</div>`
}
const resetBtn = `<span class="btn secondary" role="button">${icon('rotate-ccw', { size: 18 })}Скинути фільтри</span>`
const SEARCH_PH = 'Ім’я, email, Telegram'
/** Relative created time → age in days, for the «Додано» order (fixtures carry relative strings only). */
const ageDays = (s) => {
  if (s === 'щойно') return 0
  const n = parseInt(s, 10) || 1
  if (/дн/.test(s)) return n
  if (/тиж/.test(s)) return n * 7
  if (/міс/.test(s)) return n * 30
  if (/рік|рок/.test(s)) return n * 365
  return n
}
const BY_ADDED = [...USERS].sort((a, b) => ageDays(a.added) - ageDays(b.added))

/** The phone skeleton reserves the same avatar, name and metadata slots as a loaded row. */
const skRow = (wide = 60) =>
  `<div class="lrow two" data-row style="--inset:64px;display:grid;grid-template-columns:${PHONE_TRACKS};gap:4px 8px;align-items:start;padding:12px 16px" aria-hidden="true"><div class="sk" data-track="avatar" style="width:36px;height:36px;border-radius:18px;grid-row:span 2"></div><div data-track="name"><div class="sk" style="height:14px;width:${wide}%;border-radius:7px"></div></div><div data-track="self"></div><div data-track="meta" style="grid-column:2/-1"><div class="sk" style="height:12px;width:${wide + 22}%;border-radius:6px"></div></div></div>`
const loadingBody = () =>
  `${searchField(SEARCH_PH)}${filterRow(0)}<div class="sechead" style="height:64px"></div><div role="status" aria-label="Завантаження користувачів"><div class="group" data-grid>${[58, 44, 62, 50, 40, 56, 48].map(skRow).join('')}</div></div>`
const firstRunEmpty = () =>
  stateBlock({
    title: 'Користувачів ще немає',
    text: '<ol style="margin:0;padding-inline-start:24px"><li>Додайте користувача.</li><li>Виберіть роль і заповніть профіль.</li></ol>',
    action: '<button type="button" class="btn secondary">Додати користувача</button>',
  })
export const noResults = () =>
  stateBlock({
    ic: 'search-x',
    title: 'Нічого не знайдено',
    text: 'Немає користувачів, що відповідають пошуку «Залізняк» і ролі «Сеньйор».',
    action: resetBtn,
  })
const archiveEmpty = () =>
  stateBlock({
    ic: 'archive',
    title: 'В архіві нікого немає',
    text: 'Тут з’являться архівовані користувачі. Будь-кого з них можна відновити.',
    action: `<span class="btn secondary" role="button">Показати активних</span>`,
  })
const loadError = () =>
  stateBlock({
    ic: 'cloud-alert',
    tone: 'var(--destructive)',
    role: 'alert',
    title: 'Не вдалося завантажити користувачів',
    text: 'Сервер не відповів. Спробуйте ще раз.',
    action: `<span class="btn secondary" role="button">${icon('rotate-cw', { size: 18 })}Спробувати ще раз</span>`,
  })
/** The search field with a typed query and its 44 px clear button. */
function searchWith(q) {
  return searchField(SEARCH_PH).replace(
    `<span>${SEARCH_PH}</span>`,
    `<span class="grow" style="color:var(--fg)">${q}</span><span role="button" aria-label="Очистити пошук" style="width:44px;height:44px;margin-right:-12px;display:grid;place-items:center">${icon('circle-x', { size: 18 })}</span>`,
  )
}
/** M4 banner: an unresolved create stays visible above the list after the wizard closed. */
export const writeBanner = (title, action = 'Перевірити', { failed = false, note = '' } = {}) => {
  const tone = failed ? 22 : 85
  // Classes wb-* let the ≥ 640 wrapper (wideBanners) put the actions right of the text on one line (primitives-v2 §12, R5-32).
  return `<div role="status" class="wb" data-unresolved style="margin:0 12px 6px;padding:10px 12px;border-radius:12px;background:oklch(0.2 0.04 ${tone});border:1px solid oklch(0.38 0.09 ${tone})"><div class="row wb-row" style="gap:10px;align-items:flex-start"><span style="color:${failed ? 'var(--destructive)' : 'var(--warning)'};margin-top:1px">${icon(failed ? 'circle-alert' : 'circle-help', { size: 18 })}</span><div class="grow wb-main" style="min-width:0"><div class="wb-text" style="min-width:0"><div style="font-size:15px;font-weight:600;overflow-wrap:normal">${title.replace(/([\w.+-]+)@([\w.-]+)/g, (m, a, d) => `${a}<wbr>@${d.replace(/\./g, '.<wbr>')}`)}</div>${note ? `<div class="t-foot muted" style="margin-top:4px;font-size:14px;line-height:20px">${note}</div>` : ''}</div><div class="row wb-acts" style="gap:8px;margin-top:8px"><span class="btn secondary" role="button" style="height:44px;font-size:15px;flex:1">${action}</span><span class="btn ghost" role="button" style="height:44px;font-size:15px;flex:1">Приховати</span></div></div></div></div>`
}
/**
 * ≥ 640 banner anatomy (primitives-v2 §12 Banner stack, R5-32): text left, actions right on the same line, vertically
 * centred; only the text wraps. touch keeps 44 px buttons (tablet, coarse desktop); fine pointer 36 px.
 */
export const wideBanners = (html, { touch = true } = {}) =>
  `<style>.wbs .wb-main{display:flex;align-items:center;gap:16px}.wbs .wb-text{flex:1}.wbs .wb-acts{margin-top:0;flex:none}.wbs .wb-acts .btn{flex:none;padding:0 14px${touch ? '' : ';height:36px;font-size:14px'}}.wbs .wb-row{align-items:center!important}.wbs .wb-row>span{margin-top:0!important}</style><div class="wbs">${html}</div>`
// P3: one banner per unresolved write whose container was closed. Newest first; the action is the only way forward.
export const unknownBanner = (email = F.NEW.email, note = '') =>
  writeBanner(`Невідомо, чи створено ${email}`, 'Перевірити', { note })
/** P3: a create that failed after the panel closed — «Відкрити» reopens the form with what the browser still holds. */
export const createFailedBanner = (name = 'Дарина Ярошенко') =>
  writeBanner(`Не вдалося створити користувача: ${name}`, 'Відкрити', { failed: true })
/** N3 + P3: an edit save that failed after the sheet was closed — one action reopens the same form with every value kept. */
export const failedBanner = (name = 'Олег Ткач', note = '') =>
  writeBanner(`Не вдалося зберегти зміни: ${name}`, 'Відкрити', { failed: true, note })
/** P3: the contract save or «Готовий до підписання» failed after the step closed. */
export const contractFailedBanner = (name = 'Дарина Ярошенко') =>
  writeBanner(`Не вдалося зберегти контракт: ${name}`, 'Відкрити', { failed: true })
/** P3: archive, restore or undo that failed after the dialog closed or the row moved — no form, so the action re-sends. */
// R6-04: an archive with an impact is never resent blind — «Відкрити» reopens the typed confirm with a refetched impact;
// only restore and the plain-confirm archive resend directly («Повторити»).
export const archiveFailedBanner = (
  name = 'Олег Ткач',
  restore = false,
  { impact = !restore } = {},
) =>
  writeBanner(
    `Не вдалося ${restore ? 'відновити' : 'архівувати'}: ${name}`,
    impact ? 'Відкрити' : 'Повторити',
    { failed: true },
  )
/** N6: archive / restore with no answer — nothing is claimed until «Перевірити» refetches. */
export const archiveUnknownBanner = (name = 'Олег Ткач', restore = false, note = '') =>
  writeBanner(
    `Невідомо, чи користувача ${name} ${restore ? 'відновлено' : 'архівовано'}`,
    'Перевірити',
    { note },
  )
/** Keep the result summary readable and the disclosure control on one line. */
export const foldBanner = (n, title) =>
  `<div class="row" style="margin:0 12px 6px;justify-content:space-between;gap:8px;padding:0 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px"><span class="num trunc" style="min-width:0">Ще ${n}: ${title}</span><button type="button" aria-expanded="false" class="btn ghost" style="color:var(--primary);height:44px;padding:0;font-weight:600;flex:none;white-space:nowrap">Показати</button></div>`
/**
 * R4-02: while a failed or unknown banner is unresolved the «Користувачі» nav item carries an 8 px dot, so the outcome
 * is not lost off-route. The foundation shell is not edited: the dot is injected into the rendered markup (phone tab,
 * desktop / tablet sidebar row).
 */
export const NAV_DOT_LABEL = 'Користувачі: є невирішені повідомлення'
const navDot = (style) =>
  `<i role="img" aria-label="${NAV_DOT_LABEL}" style="width:8px;height:8px;border-radius:4px;background:var(--destructive);flex:none;${style}"></i>`
export const withNavDot = (html) => {
  if (html.includes(NAV_DOT_LABEL)) return html
  const out = html
    .replace(
      '<span>Користувачі</span></div>',
      `<span>Користувачі</span>${navDot('position:absolute;top:4px;left:calc(50% + 6px);box-shadow:0 0 0 2px var(--bg)')}</div>`,
    )
    .replace(
      '<span class="grow trunc">Користувачі</span>',
      `<span class="grow trunc">Користувачі</span>${navDot('')}`,
    )
  return out.replace(
    /<div role="link" aria-label="Користувачі" title="Користувачі"[^>]*>/,
    (railItem) =>
      `${railItem}${navDot('position:absolute;top:6px;left:calc(50% + 8px);box-shadow:0 0 0 2px var(--card)')}`,
  )
}
/** R6-02: a write closed while in flight stays visible as a named pending item, then as its result until acknowledged. */
export const pendingItem = (title) =>
  `<div role="status" data-unresolved class="row" style="gap:10px;margin:0 12px 6px;padding:10px 12px;min-height:44px;border-radius:12px;background:var(--surface);border:1px solid var(--border)"><span aria-hidden="true" style="width:16px;height:16px;border-radius:8px;border:2px solid var(--input-border);border-top-color:var(--primary);flex:none"></span><span class="grow" style="font-size:15px;font-weight:500;min-width:0;overflow-wrap:anywhere">${title}</span></div>`
export const successSnackbar = (w, title, action = '') =>
  `<div class="toast" role="status" style="left:12px;right:${w < 360 ? 12 : 80}px;bottom:${TABBAR_H + safeBottom(w) + 16 + (w < 360 ? 64 : 0)}px;min-height:48px;height:auto;padding:4px 12px"><span class="grow trunc">${title}</span>${action ? `<button type="button" class="btn ghost" style="height:44px;padding:0 4px;white-space:nowrap;color:var(--primary)">${action}</button>` : ''}</div>`
/** P4: the check itself failed — the unknown banner stays and says so. */
export const CHECK_FAILED_NOTE = 'Перевірка не вдалася. Спробуйте ще раз.'
/** P5: a banner restored from sessionStorage cannot reopen unsaved values. */
export const RELOAD_NOTE =
  'Сторінку перезавантажено: зміни не збережено. «Відкрити» покаже дані з сервера.'
/** N5: the undo toast (left of the FAB, above the tab bar). */
// R7-08 / R7-09: the foundation undo toast with «Архівовано: {name}», 6 s and the progress line; left of the FAB,
// and below 360 full width (12 px insets) above the FAB. The action stays «Відновити» (open point 24).
// Owner R1: the foundation snackbar (bottom centre, 16 px gutters, the FAB moves up above it).
export const undoToast = (w) =>
  snackbar(`Архівовано: ${F.PLAIN_NAME}`, 'Відновити', { bottom: TABBAR_H + safeBottom(w) + 8 })

const swipeCell = (bg, ic, t, extra = '') =>
  `<div class="col" style="width:88px;height:100%;background:${bg};justify-content:center;align-items:center;gap:3px;font-size:12px;font-weight:600;text-align:center;${extra}">${ic ? icon(ic, { size: 18 }) : ''}${t}</div>`
/** Swipe left (a shortcut; «⋯» is the visible path): active «Змінити» + «Архівувати», archived only «Відновити» (owner 2026-12-05), self «Змінити» + a muted reason. */
const swipeActions = (kind = 'active') =>
  `<div class="row" style="position:absolute;right:0;top:0;bottom:0" aria-hidden="true">${kind === 'archived' ? '' : swipeCell('oklch(0.42 0.02 250)', 'pencil', 'Змінити')}${
    kind === 'archived'
      ? swipeCell('oklch(0.42 0.08 150)', 'archive-restore', 'Відновити')
      : kind === 'self'
        ? swipeCell(
            'var(--surface)',
            'ban',
            'Не можна архівувати себе',
            'color:var(--muted-fg);font-weight:500;line-height:14px;padding:0 6px',
          )
        : swipeCell(F.DESTRUCTIVE_FILL, 'archive', 'Архівувати', 'color:#fff')
  }</div>`

// ---------- mobile: create / edit sheets ----------
const lead = (t) => `<span style="font-size:17px">${t}</span>`
function formSheet(
  w,
  h,
  {
    title = 'Створення',
    leadText = 'Скасувати',
    step = 0,
    steps = F.STEPS,
    body,
    bar,
    over = '',
    kbdH = 0,
    kbd = '',
    end = false,
    barPad = 0,
  },
) {
  const s = sheet({
    w,
    h,
    top: safeTop(w) + 10,
    title,
    lead: lead(leadText),
    body: F.formBody(`${step ? F.stepper(step, steps) : ''}${body}`, { w, padBottom: barPad }),
    footer: submitBar({ w, kbdH, inner: bar }),
    scroll: `data-scroll-body${end ? ' data-scroll-end' : ''}`,
  })
  return usersScreen(w, h, {
    overlay: s + kbd + over + (end ? SCROLL_END : ''),
    showFab: false,
    rows: USERS.slice(0, 7), // owner look 2026-11-30: rows are 3 lines, so 7 fill the full-height frames
  })
}
// A sheet stacked above the form sheet (picker): its own scrim above the first sheet.
const stacked = (html) =>
  html
    .replace('class="scrim"', 'class="scrim" style="z-index:76"')
    .replace('style="top:', 'style="z-index:77;top:')

const roleOpt = (label, cur = false) =>
  `<div class="lrow" role="option" aria-selected="${cur}" style="min-height:56px"><div class="grow t-body" style="${cur ? 'font-weight:600' : ''}">${label}</div>${cur ? `<span style="color:var(--primary)">${icon('check', { size: 20, stroke: 2.6 })}</span>` : ''}</div>`

/** List filter «Роль»: «Усі ролі» + every role incl. Адміністратор (as today's select). */
function roleFilter(w, h) {
  const body = `<div role="listbox" aria-label="Фільтр за роллю"><div class="group">${['Усі ролі', 'Адміністратор', 'Сеньйор', 'Джуніор', 'HR', 'Дроп'].map((r) => roleOpt(r, r === 'Усі ролі')).join('')}</div></div>`
  return sheet({ w, h, top: Math.round(h * 0.36), title: 'Роль', trail: closeBtn, body })
}

/** Sort sheet «Сортування»: name / role / added, each direction a 56 px option; the current one checked. */
function sortSheet(w, h) {
  const opts = [
    ['За ім’ям', 'А → Я', true],
    ['За ім’ям', 'Я → А'],
    ['За роллю', 'А → Я'],
    ['За роллю', 'Я → А'],
    ['Спочатку нові', 'Додано'],
    ['Спочатку старі', 'Додано'],
  ]
  const body = `<div role="listbox" aria-label="Сортування"><div class="group">${opts.map(([t, s, cur]) => `<div class="lrow" role="option" aria-selected="${Boolean(cur)}" style="min-height:56px"><div class="grow col"><span class="t-body" style="${cur ? 'font-weight:600' : ''}">${t}</span><span class="t-foot muted">${s}</span></div>${cur ? `<span style="color:var(--primary)">${icon('check', { size: 20, stroke: 2.6 })}</span>` : ''}</div>`).join('')}</div></div>`
  return sheet({ w, h, top: Math.round(h * 0.4), title: 'Сортування', trail: closeBtn, body })
}

/** «⋯» action sheet «Дії з користувачем» (foundation action-sheet pattern; the M10 in-screen path). */
function rowActionsSheet(w, x) {
  const item = (ic, t, ink = 'var(--fg)') =>
    `<button type="button" style="appearance:none;margin:0;border:0;border-top:1px solid var(--separator);background:none;font:inherit;width:100%;height:56px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:17px;color:${ink}">${icon(ic, { size: 18 })}${t}</button>`
  return `<div class="scrim" style="z-index:70"></div><div role="dialog" aria-modal="true" aria-label="Дії з користувачем" style="position:absolute;left:8px;right:8px;bottom:${safeBottom(w) + 8}px;z-index:75;display:grid;gap:8px">
  <div style="background:var(--popover);border-radius:14px;border:1px solid var(--border);overflow:hidden;text-align:center"><div style="padding:14px 20px 12px"><div class="t-foot muted">Дії з користувачем</div><div class="t-sub" style="font-weight:600;margin-top:2px">${x.name}</div></div>
  ${x.archived ? item('archive-restore', 'Відновити з архіву', 'var(--primary)') : `${item('user-round', 'Відкрити профіль', 'var(--primary)')}${item('pencil', 'Редагувати', 'var(--primary)')}${item('archive', 'Архівувати користувача', 'var(--destructive)')}`}</div>
  <button type="button" data-initial-focus style="appearance:none;margin:0;border:1px solid var(--border);background:var(--popover);border-radius:14px;font:inherit;width:100%;height:56px;font-size:17px;font-weight:600;color:var(--fg)">Скасувати</button></div>`
}

/** Create picker: every role except ADMIN (the create role list today). */
function rolePicker(w, h) {
  const body = `<div role="listbox" aria-label="Роль"><div class="group">${['Сеньйор', 'Джуніор', 'HR', 'Дроп'].map((r) => roleOpt(r, r === 'Сеньйор')).join('')}</div></div>`
  return stacked(sheet({ w, h, top: Math.round(h * 0.48), title: 'Роль', trail: closeBtn, body }))
}

/** Edit sheet. state: '' | 'loading' | 'loadFailed' | 'pending' | 'failed' | 'unknown' (§2.9). */
function editSheet(w, h, o = {}) {
  const state = o.loading ? 'loading' : (o.state ?? '')
  const blocked = state === 'loading' || state === 'loadFailed'
  const pending = state === 'pending'
  const primary = state === 'unknown' ? 'Спробувати ще раз' : 'Зберегти' // a pending button keeps its label
  const bar = `<span class="btn primary${pending ? ' pend' : ''}" role="button"${blocked || pending ? ' aria-disabled="true"' : ''}${pending ? ' aria-busy="true"' : ''} style="width:100%${blocked ? ';opacity:0.5' : ''}">${pending ? F.spin : ''}${primary}</span>${pending ? '<span role="status" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Зберігаємо</span>' : ''}`
  const isEnd =
    o.end ?? ['loading', 'loadFailed', 'failed', 'unknown', 'reopened', 'conflict'].includes(state)
  return formSheet(w, h, {
    title: 'Редагувати',
    // R6-06: once the save is sent closing does not cancel it, so the lead says «Закрити»
    leadText: ['pending', 'unknown', 'failed'].includes(state) ? 'Закрити' : 'Скасувати',
    body: F.editBody({ ...o, state }),
    bar,
    over: o.over ?? '',
    end: isEnd,
  })
}

/** Sheet height in px for the short archive states (header + body + the pinned bar). */
const SHORT_DETENT = { plain: 262, failed: 360, loading: 360 }
function archiveSheet(
  w,
  h,
  {
    armed = false,
    impact = 'shown',
    pending = false,
    failed = false,
    keyboard = false,
    unknown = false,
    end = false,
  } = {},
) {
  // The foundation textKeyboard() renders 301 px tall in this frame while TEXT_H says 290; the bar rides the real top edge.
  const kbdH = keyboard ? TEXT_H + 11 : 0
  const typed = armed || pending || failed || unknown ? 'Олег Ткач' : 'Олег Тк'
  // N2: with the keyboard up the impact collapses to one line, so the label and the field stay above the bar.
  const imp = keyboard ? 'summary' : impact
  const short = ['plain', 'loading', 'failed'].includes(imp) // R7-31: unknown uses the full-height sheet, as failed
  const bar = unknown
    ? `<span class="btn primary" role="button" style="width:100%">Перевірити</span>`
    : F.archiveBtn(armed || pending || failed, pending)
  const isEnd = end || failed || unknown
  const s = sheet({
    w,
    h,
    // R4-19: a short state sits at its content height (a detent), not at a fixed 28 % with a void below
    top:
      SHORT_DETENT[imp] && !unknown
        ? h - SHORT_DETENT[imp]
        : short
          ? Math.round(h * 0.28)
          : safeTop(w) + 10,
    title: 'Архівувати',
    lead: lead(unknown || pending || failed ? 'Закрити' : 'Скасувати'),
    body: `<div style="padding:4px 16px ${60 + (kbdH || safeBottom(w)) + 24}px">${F.archiveBody({ typed, impact: imp, pending, failed, unknown })}</div>`,
    footer: submitBar({ w, kbdH, inner: bar }),
    scroll: `data-scroll-body${isEnd ? ' data-scroll-end' : ''}`,
  })
    .replace('role="dialog"', 'role="alertdialog" aria-describedby="ar-d"')
    .replace('aria-label="Архівувати"', 'aria-label="Архівувати користувача"')
  return usersScreen(w, h, {
    overlay: s + (keyboard ? textKeyboard('done') : '') + (isEnd ? SCROLL_END : ''),
    showFab: false,
  })
}

const dirtyConfirm = (w, created = false) =>
  actionConfirm(w, {
    id: 'dc',
    title: 'Вийти без збереження?',
    desc: created
      ? 'Користувача вже створено. Незбережені зміни на цьому кроці буде втрачено.'
      : 'Користувача не створено. Введені дані буде втрачено.',
    action: 'Вийти',
    cancel: 'Залишитися',
    overSheet: true,
    focusCancel: true,
  })
/** M4: closing while the create outcome is unknown says nothing is lost and what happens next. */
const closeUnknownConfirm = (w) =>
  actionConfirm(w, {
    id: 'cu',
    title: 'Закрити форму?',
    desc: `Ще невідомо, чи створено ${F.NEW.email}. Список оновиться, а над ним залишиться нагадування, доки це не з’ясується.`,
    action: 'Закрити',
    cancel: 'Залишитися',
    ink: 'var(--primary)',
    overSheet: true,
    focusCancel: true,
  })
/** M7: today's consequence sentence, from the catalog. */
const emailConfirm = (w) =>
  actionConfirm(w, {
    id: 'ec',
    title: 'Змінити email?',
    desc: 'Старий: oleh.tkach@example.com<br>Новий: oleh.tkach@example.org<br><br>Зміна email може розірвати вхід через Google для <b style="font-weight:600;color:var(--fg)">Олег Ткач</b>. Переконайтеся, що користувач знає про зміну і за потреби змінить свій обліковий запис Google.',
    action: 'Підтвердити зміну',
    ink: 'var(--primary)',
    overSheet: true,
    focusCancel: true,
  })

/** Full-height frame: the device grows to the content height (foundation primitives pattern). */
const C = (name, w, h, body) => ({ name, w, h, dpr: 2, full: true, html: page(body, { width: w }) })

const READY = 'Позначити готовим до підписання'
const DRAFT = 'Зберегти чернетку'
// Full-height frame heights (measured by measure.mjs: the sheet body must not clip)
const CREATE_3_H = 1148
const CREATE_3_JUNIOR_H = 1398
const CREATE_3_DROP_H = 1198
const CREATE_3_320_H = 1346
const CREATE_ERR_320_H = 1200
const EDIT_H = 2200
const EDIT_DROP_H = 1834
const EDIT_320_H = 2165
/** The page's own fallback panel (reachable only until the redirect to the role home has run). */
export const permissionBlock = (action = 'На головний екран') =>
  stateBlock({
    ic: 'lock',
    title: 'Доступ лише для адміністратора',
    text: 'Цей розділ відкривається тільки адміністраторам. Зазвичай вас одразу переносить на ваш головний екран.',
    action: `<span class="btn secondary" role="button">${icon('house', { size: 18 })}${action}</span>`,
  })

/** R3-25: one slim line under the top bar (never above it, never three lines); the save consequence is stated where it matters, in the form frames. */
const OFFLINE_SLIM = `<div role="status" class="row" style="gap:8px;margin:0 16px 8px;padding:8px 12px;min-height:36px;border-radius:10px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);margin-top:1px">${icon('wifi-off', { size: 16 })}</span><span class="grow" style="min-width:0">Немає з’єднання. Показано збережені дані.</span></div>`

function mobileFrames() {
  const w = 375
  const h = 812
  const back = { back: true }
  const create = (name, o) => M(name, w, h, formSheet(w, h, o))
  const CREATE = 'Створити користувача'
  const LIST_H = 1332 // owner look 2026-11-30: ten rows of one height (role on its own line)
  const fullList = (ww, hh) => usersScreen(ww, hh)
  const OLEH = USERS.find((x) => x.name === 'Олег Ткач')
  const SELF = USERS.find((x) => x.self)
  const swipeList = (who, kind) =>
    usersScreen(w, h, {
      extra: `${sortHead('38 користувачів')}<div class="group">${USERS.map((x) =>
        userRow(x, x.name === who ? { swipe: swipeActions(kind) } : {}),
      ).join('')}</div>`,
    })
  return [
    C('list-320', 320, 1262, fullList(320, 1262)),
    C('list-375', w, LIST_H, fullList(w, LIST_H)),
    M('role-filter-375', w, h, usersScreen(w, h, { overlay: roleFilter(w, h) })),
    M('sort-sheet-375', w, h, usersScreen(w, h, { overlay: sortSheet(w, h) })),
    M('loading-375', w, h, usersScreen(w, h, { sub: '&nbsp;', body: loadingBody() })),
    M(
      'empty-first-run-375',
      w,
      h,
      usersScreen(w, h, {
        sub: '0 активних',
        body: `${searchField(SEARCH_PH)}${filterRow(0)}${sortHead('0 користувачів')}${firstRunEmpty()}`,
      }),
    ),
    M(
      'filtered-375',
      w,
      h,
      usersScreen(w, h, {
        role: 'Сеньйор',
        rows: ROLE_SENIOR,
        count: `${ROLE_SENIOR.length} з 38`,
        sub: `${ROLE_SENIOR.length} з 38 активних`,
      }),
    ),
    M(
      'search-match-375',
      w,
      h,
      usersScreen(w, h, {
        q: 'go',
        rows: USERS.filter((x) => x.name === 'Олег Ткач'),
        count: '1 з 38',
        sub: '1 з 38 активних',
        match: {
          'Олег Ткач':
            'Технології: Djan<mark style="background:none;color:var(--fg);font-weight:600">go</mark>, <mark style="background:none;color:var(--fg);font-weight:600">Go</mark>',
        },
      }),
    ),
    M(
      'no-results-375',
      w,
      h,
      usersScreen(w, h, {
        sub: '0 з 38 активних',
        body: `${searchWith('Залізняк')}${filterRow(0, 'Сеньйор')}${sortHead('0 з 38')}${noResults()}`,
      }),
    ),
    M('sorted-added-375', w, h, usersScreen(w, h, { sort: 'Додано', dir: '↓', rows: BY_ADDED })),
    M(
      'archive-375',
      w,
      h,
      usersScreen(w, h, { seg: 1, rows: ARCHIVED, count: '3 в архіві', sub: '3 в архіві' }),
    ),
    M(
      'archive-empty-375',
      w,
      h,
      usersScreen(w, h, {
        sub: 'Архів порожній',
        body: `${searchField(SEARCH_PH)}${filterRow(1)}${sortHead('0 в архіві')}${archiveEmpty()}`,
      }),
    ),
    M(
      'error-375',
      w,
      h,
      usersScreen(w, h, {
        sub: '&nbsp;',
        body: `${searchField(SEARCH_PH)}${filterRow(0)}<div class="sechead" style="height:64px"></div>${loadError()}`,
      }),
    ),
    M(
      'offline-375',
      w,
      h,
      usersScreen(w, h, {
        banner: OFFLINE_SLIM,
      }),
    ),
    M(
      'list-unknown-banner-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${unknownBanner()}${listBody({ rows: USERS.slice(0, 3) })}`,
      }),
    ),
    C('long-320', 320, 972, usersScreen(320, 972, { rows: [LONG, ...USERS.slice(0, 5)] })),
    M('long-375', w, h, usersScreen(w, h, { rows: [LONG, ...USERS.slice(0, 7)] })),
    M('swipe-375', w, h, swipeList('Дмитро Лисенко', 'active')),
    M('swipe-self-375', w, h, swipeList(SELF.name, 'self')),
    M(
      'row-actions-375',
      w,
      h,
      usersScreen(w, h, {
        extra: `${sortHead('38 користувачів')}<div class="group">${USERS.map((x) => userRow(x, { pressed: x === OLEH })).join('')}</div>`,
        overlay: rowActionsSheet(w, OLEH),
      }),
    ),
    // create — three steps, then the result screen and the contract (N4)
    create('create-1-375', { step: 1, body: F.stepIdentity(), bar: F.actions() }),
    create('create-1-locked-375', {
      leadText: 'Закрити',
      step: 1,
      body: F.stepIdentity({ locked: true, focus: '' }),
      bar: F.actions(),
    }),
    create('create-2-375', { step: 2, body: F.stepRole('SENIOR'), bar: F.actions(back) }),
    create('create-2-locked-375', {
      leadText: 'Закрити',
      step: 2,
      body: F.stepRole('SENIOR', { locked: true }),
      bar: F.actions(back),
      end: true,
    }),
    create('create-2-junior-375', { step: 2, body: F.stepRole('JUNIOR'), bar: F.actions(back) }),
    create('create-2-drop-375', { step: 2, body: F.stepRole('DROP'), bar: F.actions(back) }),
    create('role-picker-375', {
      step: 2,
      body: F.stepRole('SENIOR'),
      bar: F.actions(back),
      over: rolePicker(w, h),
    }),
    C(
      'create-3-375',
      w,
      CREATE_3_H,
      formSheet(w, CREATE_3_H, {
        step: 3,
        body: F.stepPay('SENIOR'),
        bar: F.actions({ ...back, primary: CREATE }),
      }),
    ),
    C(
      'create-3-junior-375',
      w,
      CREATE_3_JUNIOR_H,
      formSheet(w, CREATE_3_JUNIOR_H, {
        step: 3,
        body: F.stepPay('JUNIOR'),
        bar: F.actions({ ...back, primary: CREATE }),
      }),
    ),
    C(
      'create-3-drop-375',
      w,
      CREATE_3_DROP_H,
      formSheet(w, CREATE_3_DROP_H, {
        step: 3,
        body: F.stepPay('DROP'),
        bar: F.actions({ ...back, primary: 'Створити дропа' }),
      }),
    ),
    C(
      'create-3-320',
      320,
      CREATE_3_320_H,
      formSheet(320, CREATE_3_320_H, {
        step: 3,
        body: F.stepPay('JUNIOR'),
        bar: F.actions({ ...back, primary: CREATE, stack: true }),
      }),
    ),
    // N3: while the POST is in flight the fields are read-only, the primary and «Назад» are aria-disabled, «Скасувати» stays
    create('create-pending-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.ro(F.stepPay('SENIOR', { filled: true })),
      bar: F.actions({ ...back, primary: CREATE, pending: true, status: 'Створюємо' }),
    }),
    create('create-error-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.stepPay('SENIOR', { alert: F.conflictAlert, filled: true }),
      bar: F.conflictBar(),
      end: true,
      barPad: 168,
    }),
    // R3-24: rendered full height, so the reader sees every field is reachable behind the aria-disabled primary
    C(
      'create-error-320',
      320,
      CREATE_ERR_320_H,
      formSheet(320, CREATE_ERR_320_H, {
        leadText: 'Закрити',
        step: 3,
        body: F.stepPay('SENIOR', { alert: F.conflictAlert, filled: true }),
        bar: F.conflictBar(),
      }),
    ),
    // open point 12 (decided 2026-11-29): the resend after an unknown outcome was answered 409 → neutral notice
    create('create-retry-exists-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.stepPay('SENIOR', { alert: F.existsNotice, filled: true }),
      bar: F.existsBar(),
    }),
    // R6-28: the lookup behind the notice failed — notice text stays, «Перевірити ще раз»
    create('create-retry-exists-failed-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.stepPay('SENIOR', { alert: F.existsLookupFailed, filled: true }),
      bar: F.existsLookupBar(),
    }),
    // R6-01: a first-submit 409 EMAIL_TAKEN_BY_ANOTHER_USER / EMAIL_ALREADY_IN_USE — nothing created, every value kept
    create('create-email-conflict-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.stepPay('SENIOR', { alert: F.emailConflictAlert, filled: true }),
      bar: F.emailConflictBar(),
    }),
    create('create-failed-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.stepPay('SENIOR', { alert: F.failAlert, filled: true }),
      bar: F.actions({ ...back, primary: CREATE }),
      end: true,
    }),
    // P8: while the outcome is unknown the fields are read-only (what is shown is what was sent)
    create('create-unknown-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.ro(F.stepPay('SENIOR', { alert: F.unknownAlert, filled: true })),
      bar: F.actions({ ...back, primary: 'Спробувати ще раз' }),
      end: true,
    }),
    create('close-unknown-375', {
      leadText: 'Закрити',
      step: 3,
      body: F.ro(F.stepPay('SENIOR', { alert: F.unknownAlert, filled: true })),
      bar: F.actions({ ...back, primary: 'Спробувати ще раз' }),
      over: closeUnknownConfirm(w),
      end: true,
    }),
    // result screen + contract
    create('create-result-375', {
      leadText: 'Закрити',
      body: F.stepResult(),
      bar: F.actions({ primary: 'Готово', secondary: 'Додати контракт' }),
    }),
    create('create-result-none-375', {
      leadText: 'Закрити',
      body: F.stepResult({ none: true }),
      bar: F.actions({ primary: 'Готово' }),
    }),
    create('create-4-375', {
      leadText: 'Закрити',
      body: F.stepContract(),
      bar: F.actions({ primary: READY, secondary: DRAFT }),
    }),
    create('create-4-saving-375', {
      leadText: 'Закрити',
      body: F.ro(F.stepContract({ saving: true })),
      bar: F.actions({
        primary: READY,
        pending: true,
        secondary: DRAFT,
        secondaryOff: true,
      }),
    }),
    // R6-03: mark ready — definite failure (text saved as a draft, retry) apart from the unknown outcome («Перевірити»)
    create('create-4-ready-failed-375', {
      leadText: 'Закрити',
      body: F.stepContract({ alert: F.readyFailAlert }),
      bar: F.actions({ primary: READY, secondary: DRAFT }),
      end: true,
    }),
    create('create-4-ready-unknown-375', {
      leadText: 'Закрити',
      body: F.ro(F.stepContract({ alert: F.readyUnknownAlert })),
      bar: F.actions({ primary: 'Перевірити' }),
    }),
    create('create-4-save-failed-375', {
      leadText: 'Закрити',
      body: F.stepContract({ failed: true }),
      bar: F.actions({ primary: READY, secondary: DRAFT }),
    }),
    create('dirty-close-375', {
      step: 1,
      body: F.stepIdentity({ focus: '' }),
      bar: F.actions(),
      over: dirtyConfirm(w),
    }),
    M('edit-375', w, h, editSheet(w, h, { loading: true })),
    M('edit-load-failed-375', w, h, editSheet(w, h, { state: 'loadFailed' })),
    C('edit-loaded-375', w, EDIT_H, editSheet(w, EDIT_H, {})),
    C('edit-junior-375', w, 2238, editSheet(w, 2238, { role: 'JUNIOR' })),
    C('edit-drop-375', w, EDIT_DROP_H, editSheet(w, EDIT_DROP_H, { role: 'DROP' })),
    C('edit-320', 320, EDIT_320_H, editSheet(320, EDIT_320_H, {})),
    M('edit-self-375', w, h, editSheet(w, h, { self: true })),
    M('edit-save-pending-375', w, h, editSheet(w, h, { state: 'pending' })),
    M('edit-save-failed-375', w, h, editSheet(w, h, { state: 'failed' })),
    M('edit-save-unknown-375', w, h, editSheet(w, h, { state: 'unknown' })),
    // R6-27: the field behind the confirm shows the newly typed address
    M(
      'email-change-375',
      w,
      h,
      editSheet(w, h, { email: 'oleh.tkach@example.org', over: emailConfirm(w) }),
    ),
    // N3: the sheet was closed while the save was in flight and it failed — the banner reopens the form
    M(
      'list-write-failed-banner-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${failedBanner()}${listBody({ rows: USERS.slice(0, 3) })}`,
      }),
    ),
    // N6: archive / restore that got no answer — the sheet closed, the banner keeps the doubt visible until «Перевірити»
    M(
      'list-archive-unknown-banner-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${archiveUnknownBanner()}${listBody({ rows: USERS.slice(0, 3) })}`,
      }),
    ),
    // P3 / P4 / P5: every closed-container outcome is a banner; stack, check failure and reload are drawn
    ...[
      ['list-create-failed-banner-375', createFailedBanner()],
      ['list-archive-failed-banner-375', archiveFailedBanner()],
      [
        'list-banners-stack-375',
        // primitives-v2 §12: two banners show on every class, the rest fold into «Ще {n}: {title} · Показати»
        `${archiveFailedBanner('Наталія Руденко', true)}${unknownBanner()}${foldBanner(2, 'Невідомо, чи користувача Олег Ткач архівовано')}`,
      ],
      ['list-banner-check-failed-375', archiveUnknownBanner('Олег Ткач', false, CHECK_FAILED_NOTE)],
      ['list-banner-reload-375', failedBanner('Олег Ткач', RELOAD_NOTE)],
    ].map(([name, banner]) => {
      const screen = usersScreen(w, h, {
        body: `${banner}${listBody({ rows: USERS.slice(0, 3) })}`,
      })
      return M(name, w, h, name === 'list-banners-stack-375' ? withNavDot(screen) : screen)
    }),
    // R6-03: «Перевірити» on a closed unknown edit — three results, each with its way back to the kept input.
    // The wizard PATCH and the contract save use the same three banners and the same reopen (§2.9).
    M(
      'list-check-saved-375',
      w,
      h,
      usersScreen(w, h, {
        body: listBody({ rows: USERS.slice(0, 3) }),
        overlay: successSnackbar(w, 'Зміни збережено: Олег Ткач', 'Відкрити профіль'),
      }),
    ),
    M(
      'list-check-unchanged-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${failedBanner('Олег Ткач', 'Схоже, зміни не збережено. «Відкрити» поверне введене.')}${listBody({ rows: USERS.slice(0, 3) })}`,
      }),
    ),
    M(
      'list-check-unavailable-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${writeBanner('Невідомо, чи зміни збережено: Олег Ткач', 'Перевірити', { note: CHECK_FAILED_NOTE })}${listBody({ rows: USERS.slice(0, 3) })}`,
      }),
    ),
    // the return path of «unchanged»: «Відкрити» reopens the edit form with the input kept from before the close
    M('edit-check-reopened-375', w, h, editSheet(w, h, { state: 'reopened' })),
    // R6-02: writes closed while in flight — a named pending item, then a result that stays until «Гаразд»
    M(
      'list-closed-writes-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${pendingItem('Зберігаємо зміни: Олег Ткач')}${listBody({ rows: USERS.slice(0, 3) })}`,
        overlay: successSnackbar(w, `Користувача ${F.NEW.email} створено`, 'Відкрити профіль'),
      }),
    ),
    // R6-35 / R7-07: optimistic restore — the row lands in its «↑ Ім’я» place in «Активні», with its spinner until the answer
    M(
      'restore-pending-375',
      w,
      h,
      usersScreen(w, h, {
        extra: `${sortHead('39 користувачів')}<div class="group">${[
          ...USERS,
          { ...ARCHIVED[1], archived: undefined, busy: true },
        ]
          .sort((a, b) => new Intl.Collator('uk').compare(a.name, b.name))
          .slice(0, 8)
          .map((x) => userRow(x, { busy: Boolean(x.busy) }))
          .join('')}</div>`,
        sub: '39 активних',
      }),
    ),
    // R7-07: the «Архів» view right after «Відновити»: the row has left, the «Активні» pill carries the pending cue
    M(
      'restore-pending-archive-375',
      w,
      h,
      usersScreen(w, h, {
        seg: 1,
        busySeg: 0,
        rows: ARCHIVED.filter((_, i) => i !== 1),
        count: '2 в архіві',
        sub: '2 в архіві',
      }),
    ),
    // R7-28: «Приховати» on a banner that holds form values asks first (the foundation action confirm)
    M(
      'list-dismiss-confirm-375',
      w,
      h,
      usersScreen(w, h, {
        body: `${failedBanner()}${listBody({ rows: USERS.slice(0, 3) })}`,
        overlay: actionConfirm(w, {
          id: 'dc',
          title: 'Приховати й забути введене?',
          desc: 'Значення з форми не збережено, після «Приховати» їх не повернути.',
          action: 'Приховати',
          cancel: 'Залишити',
          focusCancel: true,
        }),
      }),
    ),
    // R7-02: the check found values different from both the original and the submitted ones — compare, then save by hand
    M('edit-check-conflict-375', w, h, editSheet(w, h, { state: 'conflict' })),
    // R6-08: offline before the list ever loaded
    M(
      'offline-cold-375',
      w,
      h,
      usersScreen(w, h, {
        sub: '',
        body: `${searchField(SEARCH_PH)}${filterRow(0)}${F.offlineColdBlock()}`,
      }),
    ),
    // R6-09: the 320 overlays
    M(
      'row-actions-320',
      320,
      h,
      usersScreen(320, h, {
        extra: `${sortHead('38 користувачів')}<div class="group">${USERS.map((x) => userRow(x, { pressed: x === OLEH })).join('')}</div>`,
        overlay: rowActionsSheet(320, OLEH),
      }),
    ),
    M(
      'archive-undo-toast-320',
      320,
      h,
      usersScreen(320, h, {
        rows: USERS.filter((x) => x.name !== F.PLAIN_NAME),
        count: '37 користувачів',
        sub: '37 активних',
        overlay: undoToast(320),
      }),
    ),
    M(
      'list-banners-stack-320',
      320,
      h,
      usersScreen(320, h, {
        body: `${archiveFailedBanner('Наталія Руденко', true)}${unknownBanner()}${foldBanner(2, 'Невідомо, чи користувача Олег Ткач архівовано')}${listBody({ w: 320, rows: USERS.slice(0, 3) })}`,
      }),
    ),
    // R4-02: off-route — the person is on Фінанси and the unresolved banner shows as a dot on the «Користувачі» tab
    M(
      'offroute-dot-375',
      w,
      h,
      withNavDot(
        tabScreen({
          w,
          h,
          role: 'ADMIN',
          active: '/finance',
          title: 'Фінанси',
          body: financeBody('ADMIN'),
          showFab: true,
        }),
      ),
    ),
    M('archive-impact-loading-375', w, h, archiveSheet(w, h, { impact: 'loading' })),
    M('archive-impact-failed-375', w, h, archiveSheet(w, h, { impact: 'failed' })),
    M('archive-confirm-375', w, h, archiveSheet(w, h)),
    M('archive-confirm-keyboard-375', w, h, archiveSheet(w, h, { keyboard: true })),
    M('archive-armed-375', w, h, archiveSheet(w, h, { armed: true })),
    M('archive-pending-375', w, h, archiveSheet(w, h, { pending: true })),
    M('archive-failed-375', w, h, archiveSheet(w, h, { failed: true })),
    M('archive-unknown-375', w, h, archiveSheet(w, h, { unknown: true })),
    // N5: nothing attached → plain confirm, then the toast with «Відновити»
    M('archive-plain-confirm-375', w, h, archiveSheet(w, h, { impact: 'plain', armed: true })),
    M(
      'archive-undo-toast-375',
      w,
      h,
      usersScreen(w, h, {
        rows: USERS.filter((x) => x.name !== F.PLAIN_NAME),
        count: '37 користувачів',
        sub: '37 активних',
        overlay: undoToast(w),
      }),
    ),
    M(
      'permission-375',
      w,
      h,
      usersScreen(w, h, {
        sub: '',
        showFab: false,
        navRole: 'SENIOR',
        active: '',
        body: permissionBlock(),
      }),
    ),
    // N13: HR gets the same panel with their own navigation (no «Користувачі» entry)
    M(
      'permission-hr-375',
      w,
      h,
      usersScreen(w, h, {
        sub: '',
        showFab: false,
        navRole: 'HR',
        active: '',
        body: permissionBlock(),
      }),
    ),
  ]
}

// ---------- frames ----------
/**
 * P2: one disabled style for the whole screen. Every `aria-disabled="true"` control is dimmed here, so no frame can draw
 * one as enabled. Exceptions: a pending primary that shows its spinner (`.pend`), a locked field (own lock icon), a menu
 * item (dims its own content) and the destructive / share controls that already carry opacity.
 */
const DISABLED_CSS = `<style>[aria-disabled="true"].btn:not(.pend),[aria-disabled="true"][role="button"]:not(.pend){opacity:.45}</style>`
export function frames() {
  return [...mobileFrames(), ...wideFrames()].map((f) => {
    // fable r5-4: every frame that shows an unresolved write banner also shows the nav dot (R4-02)
    // R7-05: any frame that draws an unresolved entry (write banner or pending item) also draws the nav dot
    const html = f.html.includes('data-unresolved') ? withNavDot(f.html) : f.html
    return {
      ...f,
      html: html.includes('</head>')
        ? html.replace('</head>', `${DISABLED_CSS}</head>`)
        : DISABLED_CSS + html,
    }
  })
}
