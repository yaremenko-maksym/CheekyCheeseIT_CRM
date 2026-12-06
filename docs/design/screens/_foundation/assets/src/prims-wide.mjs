import { msgRow } from './od.mjs'
// Primitives v2 at 768 (tablet, touch) and 1440 (desktop, pointer): ListRow, FormField, undo toast,
// upload pill, skeleton. Sample data is invented.
import { icon, phone } from './base.mjs'
import { txnRow, TXNS, PEOPLE, searchField, chips, peopleList, topBar } from './mobile.mjs'
import { skRow } from './mobile-overlays.mjs'
import { field, toggle, userFields } from './prims-mobile.mjs'
import { interviewPane, tableRows } from './prims-viz.mjs'
import { tablet, txnPane } from './tablet.mjs'
import { desktop, deskToolbar, kebab, KEBAB_TH } from './desktop.mjs'

const board = (w, title, sub, body) =>
  `<div style="width:${w}px;padding:28px 32px 32px;background:var(--bg)"><div class="t-head" data-note>${title}</div><div class="t-foot muted" data-note style="margin-top:2px">${sub}</div><div style="margin-top:20px">${body}</div></div>`
// OD round: the board title, subtitle and captions are annotation ([data-note]), not UI text.
const cap = (t) => `<div class="t-over" data-note style="margin:18px 0 8px">${t}</div>`
const navRow = (ic, label, extra = '') =>
  `<div class="lrow" style="--inset:60px"><div class="lead" style="width:32px;height:32px;border-radius:9px">${icon(ic, { size: 18 })}</div><div class="grow t-body trunc">${label}</div>${extra || icon('chevron-right', { size: 18, cls: 'chev' })}</div>`

// ---------- ListRow ----------
export function listrowTablet() {
  // від 640 до 899 is one pane: a row pushes its detail, so there is no selected (aria-current) row here.
  // The pane is 768 − 80 (rail) = 688 px wide; a row carries its 44 px «…» trigger (R1-10) and never truncates the amount.
  const pressed = txnRow(TXNS[1], { menu: true }).replace(
    'class="lrow two txn"',
    'class="lrow two txn pressed"',
  )
  const one = `<div style="width:688px">${cap('Одна панель · від 640 до 899 · 688 px')}<div class="group" style="margin:0">${txnRow(TXNS[0], { menu: true })}${pressed}${txnRow(TXNS[2], { menu: true })}</div>
  <div class="t-cap muted" data-note style="margin-top:8px">натиснутий · очікує; кнопка меню 44 px: меню дій рядка; без обраного рядка</div></div>`
  const two = `<div style="width:688px">${cap('Повна ширина · налаштування')}<div class="group" style="margin:0">${navRow('languages', 'Мова', '<span class="muted t-sub">Українська</span>')}${navRow('bell', 'Сповіщення', toggle(true, 'Сповіщення'))}${navRow('shield', 'Безпека')}</div>
  <div class="t-cap muted" style="margin-top:8px">висоти як на мобільному: 56 / 64, ціль ≥ 44</div></div>`
  return board(
    768,
    'ListRow · 768',
    'Планшет, дотик: метрики мобільного рядка. від 640 до 899: одна панель (688 px), рядок відкриває деталь окремим екраном, дії, кнопкою «…». Обраний рядок, лише від 900 px.',
    `<div class="col" style="gap:8px">${one}${two}</div>`,
  )
}

export function listrowDesktop() {
  const side = (label, ic, st) => {
    const s = {
      default: 'color:var(--muted-fg)',
      hover: 'color:var(--fg);background:oklch(0.15 0.004 85)',
      active:
        'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary);font-weight:600',
      focus: 'color:var(--fg);outline:2px solid var(--primary);outline-offset:-2px',
    }[st]
    return `<div class="row" style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:500;${s}"><span>${icon(ic, { size: 17 })}</span><span class="grow">${label}</span><span class="t-cap" style="color:oklch(0.64 0 0)">${st}</span></div>`
  }
  const nav = `<div style="width:248px;padding:10px;border:1px solid var(--border);border-radius:14px;background:oklch(0.095 0.002 85)">${side('Дашборд', 'layout-dashboard', 'default')}${side('Фінанси', 'dollar-sign', 'active')}${side('Статистика', 'chart-column', 'hover')}${side('Користувачі', 'users', 'focus')}</div>`
  const table = tableRows().replace('padding:24px;background:var(--bg);width:960px', 'width:1040px')
  return board(
    1440,
    'ListRow · 1440',
    'Десктоп, вказівник: рядок таблиці 40 px, пункт бічної панелі 36 px; є hover; фокус клавіатури, кільце 2 px.',
    `<div class="row" style="gap:32px;align-items:flex-start"><div>${cap('Бічна панель')}${nav}</div><div>${cap('Рядок таблиці')}${table}</div></div>`,
  )
}

// ---------- FormField ----------
// R10-16: the one user-form fixture, its states drawn: focus, a field error, an optional field, a disabled one.
const fieldSet = () =>
  userFields({
    focus: 'up',
    err: 'ue',
    teamDisabled: true,
    ids: { un: 'a', ue: 'd', up: 'b', ph: 'c', ur: 'e', ut: 'f' },
  })

export function formfieldTablet() {
  return board(
    768,
    'FormField · 768',
    'Планшет, дотик: поле 48 px, текст 16 px (iOS не масштабує сторінку), дві колонки, коли контейнер форми ≥ 560 px (тут 704); у вужчому, одна.',
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:18px 20px">${fieldSet().join('')}</div>`,
  )
}

export function formfieldDesktop() {
  const css = `<style>.dsk .input{height:36px;font-size:14px;border-radius:8px;padding:0 10px}.dsk label{font-size:13px;line-height:18px}.dsk .hint{font-size:12px;line-height:16px}.dsk .field{gap:6px}</style>`
  return board(
    1440,
    'FormField · 1440',
    'Десктоп, вказівник: поле 36 px, текст 14 px, підпис 13 px; ціль ≥ 24 px (SC 2.5.8); стани ті самі, що на мобільному.',
    `${css}<div class="dsk" style="display:grid;grid-template-columns:repeat(3,360px);gap:18px 24px">${fieldSet().join('')}</div>`,
  )
}

// ---------- Undo toast ----------
// Fine pointer (btnH 40) shows the live shortcut: ⌘Z / Ctrl+Z undoes while the toast is alive (F0-03).
const undoToast = (extra = '', btnH = 40) =>
  `<div role="status" class="row" style="position:absolute;z-index:80;gap:12px;height:52px;padding:0 6px 0 16px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 14px 40px oklch(0 0 0 / 0.55);font-size:15px;overflow:hidden;${extra}"><span style="color:var(--positive)">${icon('archive', { size: 18 })}</span><span class="grow trunc">Архівовано: Олена Коваль</span><span class="btn sm ghost" style="color:var(--primary);height:${btnH}px;font-size:15px">Скасувати${btnH < 44 ? '<span class="kbdkey" style="margin-left:6px">⌘Z</span>' : ''}</span><i style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary);opacity:0.7"></i></div>`

const pickOne = `<section class="grow" style="display:grid;place-items:center;color:var(--muted-fg);font-size:15px">Оберіть співбесіду</section>`

export const toastUndoTablet = (w, h) =>
  tablet({
    w,
    h,
    active: '/interviews',
    list: interviewPane({ omit: 'Олена Коваль' }),
    detail: pickOne,
    overlay: undoToast('right:24px;bottom:24px;width:420px', 44),
  })

// The archived person (the toast says so) is no longer listed; columns carry what the cell holds (R1-17).
// R10-03 (r10): `banner` sits in the one banner slot UNDER the toolbar, so the toolbar never moves on entry or exit.
export const interviewTable = ({ omit = 'Олена Коваль', banner = '' } = {}) => {
  const tr = PEOPLE.filter((r) => r[1] !== omit)
    .map(
      ([i, n, s, p]) =>
        `<tr><td><span class="row" style="gap:10px"><span style="width:28px;height:28px;border-radius:14px;background:var(--surface);display:grid;place-items:center;font-size:11px;font-weight:600">${i}</span>${n}</span></td><td class="muted">${s}</td><td class="num muted">${p}</td><td class="kcell">${kebab(n)}</td></tr>`,
    )
    .join('')
  // R3-15: the one loaded table template: the toolbar (search + filter chips) above, the «…» column last.
  return `${deskToolbar({ ph: 'Пошук співбесід', count: '', filters: ['Етап', 'Дата'] })}${banner ? `<div data-banner-slot class="col" style="margin:0 -12px">${banner}</div>` : ''}<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)"><table style="width:100%;border-collapse:separate;border-spacing:0;font-size:14px"><thead><tr><th style="text-align:left">Ім’я</th><th style="text-align:left">Етап</th><th style="text-align:left">Наступна зустріч</th>${KEBAB_TH}</tr></thead><tbody>${tr}</tbody></table></div>`
}

export const toastUndoDesktop = (w, h) =>
  desktop({
    w,
    h,
    active: '/interviews',
    crumb: ['Робота', 'Співбесіди'],
    cta: 'Нова співбесіда',
    content: interviewTable(),
    overlay: undoToast('right:24px;bottom:24px;width:420px'),
  })

// ---------- Upload pill ----------
const ring = (pct, size) => {
  const c = 2 * Math.PI * 15
  return `<svg width="${size}" height="${size}" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="oklch(1 0 0 / 0.14)" stroke-width="3"/><circle cx="18" cy="18" r="15" fill="none" stroke="var(--primary)" stroke-width="3" stroke-linecap="round" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct / 100)).toFixed(1)}" transform="rotate(-90 18 18)"/></svg>`
}
const pill = (pos, h = 44) =>
  `<div class="row" style="position:absolute;z-index:80;gap:10px;height:${h}px;padding:0 6px 0 10px;border-radius:${h / 2}px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;${pos}"><span role="progressbar" aria-label="Завантаження 2 чеків" aria-valuemin="0" aria-valuemax="100" aria-valuenow="40" style="display:grid">${ring(40, 26)}</span><span class="grow num" aria-hidden="true">Завантаження 2 чеків · 40%</span><span role="status" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">Почалося завантаження 2 чеків</span><span class="iconbtn" style="width:${h - 8}px;height:${h - 8}px" aria-label="Показати завантаження">${icon('chevron-up', { size: 18 })}</span></div>`

export const uploadPillTablet = (w, h) =>
  tablet({ w, h, overlay: pill('right:24px;bottom:24px;width:320px', 52) })

export const uploadPillDesktop = (w, h) =>
  desktop({ w, h, overlay: pill('right:24px;bottom:24px;width:300px', 40) })

// ---------- Skeleton ----------
export function skeletonTablet(w, h) {
  const sk = (n) =>
    `<div class="sechead"><div class="sk" style="height:11px;width:70px"></div></div><div class="group" style="margin:0 12px" aria-hidden="true">${skRow(true).repeat(n)}</div>`
  const list = txnPane(
    `<div role="status" aria-label="Завантаження транзакцій">${sk(4)}${sk(3)}</div>`,
  )
  const detail = `<section class="grow col" aria-hidden="true" style="padding:24px;gap:12px"><div class="sk" style="height:22px;width:46%"></div><div class="sk" style="height:12px;width:30%"></div><div class="sk" style="height:40px;width:52%;margin-top:6px"></div>
  <div class="row" style="gap:8px"><div class="sk" style="height:24px;width:90px;border-radius:12px"></div><div class="sk" style="height:24px;width:120px;border-radius:12px"></div></div>
  <div class="sk" style="height:220px;border-radius:14px;margin-top:12px"></div></section>`
  return tablet({ w, h, list, detail })
}

export function skeletonDesktop(w, h) {
  return desktop({ w, h, skeleton: true })
}

// ---------- ListRow empty / error (mobile) ----------
/** Empty and error inside a list: a filtered-empty block, an empty group, a failed group with a safe re-fetch. */
// R11-05: the filtered-empty message is the state family's first row (`state-filtered-375`), not a centred block.
export function listrowEmptyError(w, h) {
  const sec = (t) => `<div class="sechead"><span class="t-over">${t}</span></div>`
  const inner = `${topBar({ title: 'ListRow · порожньо і помилка', bell: false, search: false })}<div class="content">
  ${chips(['Витрати', 'Проєкт «Альфа» ✕', 'Листопад 2026 ✕'])}
  ${sec('Порожньо після фільтра')}<div class="group" data-grid>${msgRow('filtered')}</div>
  ${sec('Порожній розділ')}<div class="group"><div class="lrow" style="--inset:16px"><div class="grow t-body muted">Чеків ще немає</div><span class="btn sm ghost" role="button" style="color:var(--primary);height:44px;font-size:15px;padding:0 8px">Додати чек</span></div></div>
  ${sec('Розділ не завантажився')}<div class="group"><div role="alert" class="lrow two" style="--inset:64px"><div class="lead" style="color:var(--destructive)">${icon('circle-alert', { size: 18 })}</div><div class="grow col" style="gap:2px"><div class="t-body" style="font-weight:500">Не вдалося завантажити документи</div><div class="t-foot muted">Решта сторінки працює.</div></div><span class="btn sm secondary" style="height:44px">${icon('rotate-cw', { size: 14 })}Повторити</span></div></div>
  <div style="padding:14px 16px 0" class="t-foot muted">«Повторити» тут лише перечитує дані (GET), це безпечно. Збереження грошей так не повторюється.</div></div>`
  return phone({ w, h, inner })
}

// Owner look 2026-11-30 (item 4): data chips (skills and similar) in a list or table row take ONE line: as many as
// fit, then a «+N» chip whose accessible name and tooltip list the rest (the full set is also in the detail). The
// row never grows because chips wrap; a row without chips keeps line 2 empty, so every typical row has one height.
// A badge («Ви») has its own slot after the name and never pushes it. Filter chips above the list still wrap.
const USERS = [
  [
    'АБ',
    'Анна Бондар',
    'anna.bondar@example.com',
    '',
    'Сеньйор',
    '@anna_b',
    ['React', 'Node.js'],
    ['TypeScript'],
    '2 дні тому',
  ],
  [
    'ВК',
    'Віктор Кравець',
    'viktor.kravets@example.com',
    'Ви',
    'Адміністратор',
    '@vkravets',
    [],
    [],
    '1 рік тому',
  ],
  [
    'ДЛ',
    'Дмитро Лисенко',
    'dmytro.lysenko@example.com',
    '',
    'Джуніор',
    '@d_lysenko',
    ['Vue', 'TypeScript'],
    [],
    '5 днів тому',
  ],
  [
    'ІМ',
    'Ірина Мельник',
    'iryna.melnyk@example.com',
    '',
    'HR',
    '@iryna_hr',
    [],
    [],
    '3 тижні тому',
  ],
  [
    'ОТ',
    'Олег Ткач',
    'oleh.tkach@example.com',
    '',
    'Сеньйор',
    '@oleh_t',
    ['Python', 'Django'],
    ['FastAPI', 'PostgreSQL', 'Docker', 'AWS', 'Redis'],
    '1 місяць тому',
  ],
  [
    'ЮГ',
    'Юлія Гнатюк',
    'yuliia.hnatiuk@example.com',
    '',
    'Джуніор',
    '',
    ['Java', 'Spring'],
    [],
    '6 днів тому',
  ],
]
const dchip = (t) =>
  `<span class="pill" data-chip style="flex:none;min-height:24px;height:24px;font-size:12px;border-radius:8px">${t}</span>`
// the «+N» chip is a 44 px touch target around the 24 px chip (negative margin keeps line 2 at 24 px)
const plusChip = (rest) =>
  `<span role="button" tabindex="0" data-chip aria-label="Ще ${rest.length}: ${rest.join(', ')}" title="${rest.join(', ')}" style="flex:none;display:inline-grid;place-items:center;min-width:44px;height:44px;margin:-10px 0">${dchip(`+${rest.length}`).replace(' data-chip', '')}</span>`
const moreChip = (rest) => (rest.length ? plusChip(rest) : '')
export function usersChipList(w, h) {
  const row = ([ini, name, mail, badge, role, handle, shown, rest, seen]) =>
    `<div class="lrow two" data-row style="--inset:64px;display:grid;grid-template-columns:36px minmax(0,1fr) 196px 104px 44px;column-gap:12px;row-gap:4px;align-items:start;padding:12px 4px 12px 16px">
    <div class="lead av" data-track="lead" style="grid-row:1 / span 2">${ini}</div>
    <div data-track="name" style="display:grid;grid-template-columns:minmax(0,1fr) 28px;column-gap:8px;align-items:start;min-width:0"><span class="t-body" style="font-weight:500;overflow-wrap:anywhere">${name}</span><span data-slot="badge">${badge ? `<span class="pill y" style="min-height:20px;height:20px;padding:0 6px;font-size:11px">${badge}</span>` : ''}</span></div>
    <div class="t-foot muted" data-track="handle" style="grid-column:3;grid-row:1;min-height:20px;line-height:20px">${handle}</div>
    <div class="t-foot muted num" data-track="seen" data-edge="end" style="grid-column:4;grid-row:1;text-align:right;line-height:20px;white-space:nowrap">${seen}</div>
    <div class="t-foot muted" data-track="mail" style="grid-column:2;grid-row:2;overflow-wrap:anywhere">${mail}</div>
    <div data-track="chips" data-chips style="grid-column:3;grid-row:2;display:flex;gap:6px;min-height:24px;flex-wrap:nowrap;align-items:center">${shown.map((c) => dchip(c)).join('')}${moreChip(rest)}</div>
    <div data-track="role" data-edge="end" style="grid-column:4;grid-row:2;display:flex;justify-content:flex-end"><span class="pill">${role}</span></div>
    <button type="button" class="iconbtn" aria-haspopup="menu" aria-label="Дії: ${name}" style="grid-column:5;grid-row:1 / span 2;align-self:center">${icon('ellipsis', { size: 22 })}</button></div>`
  const list = `<section aria-label="Користувачі" class="col" style="flex:1;min-width:0">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><div class="grow t-title">Користувачі</div><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  ${searchField('Ім’я, email, Telegram')}${chips(['Активні', 'Архів', 'Усі', 'Роль ▾'])}
  <div class="t-foot muted num" style="padding:6px 16px 8px">38 користувачів</div>
  <div class="group" data-grid data-uniform>${USERS.map(row).join('')}</div></section>`
  return tablet({ w, h, active: '/users', list })
}
