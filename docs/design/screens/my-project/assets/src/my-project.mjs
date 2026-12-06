// My project + legend (Task 5.2): the JUNIOR surfaces `/project` and `/legend`, on the foundation v2 helpers.
// Masking allowlist unchanged: the frames draw exactly the fields the API gives a JUNIOR today
// (project-map.util.ts: name, company, domain, logo, start date, the legend persona instead of the real
// senior; hr-contact: display name, telegram, phone; the JUNIOR's own salary and payouts; project passwords
// read-only). Every name, number and text below is invented.
import {
  icon,
  page,
  safeBottom,
  segmented,
  snackbar,
} from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]) ----------
export const strings = {
  title: ['Мій проєкт', 'My project'],
  legendTitle: ['Легенда', 'Legend'],
  pickLabel: ['Вибір проєкту', 'Choose a project'],
  hProject: ['Проєкт', 'Project'],
  kCompany: ['Компанія', 'Company'],
  kDomain: ['Домен', 'Domain'],
  kStart: ['Старт', 'Start'],
  kStatus: ['Статус', 'Status'],
  stActive: ['Активний', 'Active'],
  hSenior: ['Сеньйор проєкту', 'Project senior'],
  openLegend: ['Відкрити легенду', 'Open the legend'],
  hHr: ['Ваш HR', 'Your HR'],
  kTelegram: ['Telegram', 'Telegram'],
  kPhone: ['Телефон', 'Phone'],
  noHr: ['HR не призначений', 'No HR assigned'],
  hSalary: ['Моя зарплата', 'My salary'],
  perMonth: ['на місяць', 'per month'],
  changedOn: ['Змінено', 'Changed on'],
  hPayouts: ['Останні виплати', 'Recent payouts'],
  paid: ['Виплачено', 'Paid'],
  waiting: ['Очікує', 'Pending'],
  hPasswords: ['Паролі проєкту', 'Project passwords'],
  kLogin: ['Логін', 'Login'],
  show: ['Показати пароль', 'Show password'],
  copy: ['Копіювати пароль', 'Copy password'],
  copied: ['Пароль скопійовано', 'Password copied'],
  noPasswords: ['Немає збережених паролів', 'No saved passwords'],
  noneTitle: ['Вас ще не додали до проєкту', 'You are not on a project yet'],
  noneText: [
    'Зв’яжіться з вашим HR, щоб він додав вас до проєкту.',
    'Contact your HR to be added to a project.',
  ],
  loading: ['Завантаження проєкту', 'Loading the project'],
  errorTitle: ['Не вдалося завантажити проєкт', 'Could not load the project'],
  errorText: [
    'Сервер не відповів. Нічого не змінено. Спробуйте ще раз.',
    'The server did not respond. Nothing changed. Try again.',
  ],
  retry: ['Повторити', 'Retry'],
  offline: [
    'Немає з’єднання. Показано останні завантажені дані. Паролі зараз недоступні.',
    'No connection. Showing the data loaded last. Passwords are unavailable now.',
  ],
  // legend
  hPersona: ['Персона', 'Persona'],
  kFullName: ['ПІБ', 'Full name'],
  kBirth: ['Дата народження', 'Date of birth'],
  kAddress: ['Адреса', 'Address'],
  kHobby: ['Хобі', 'Hobbies'],
  hCover: ['Кавер-сторі', 'Cover story'],
  kRole: ['Посада для клієнта', 'Role for the client'],
  kStack: ['Стек для клієнта', 'Stack for the client'],
  kBackstory: ['Бекстори', 'Backstory'],
  readMore: ['Читати повністю', 'Read in full'],
  edit: ['Редагувати', 'Edit'],
  create: ['Заповнити', 'Fill in'],
  personaEmpty: ['Персону ще не заповнено', 'The persona is not filled in yet'],
  coverEmpty: ['Кавер-сторі ще не заповнено', 'The cover story is not filled in yet'],
  hLog: ['Журнал подій', 'Event log'],
  addEntry: ['Додати запис', 'Add an entry'],
  logEmpty: ['Записів ще немає', 'No entries yet'],
  entryPh: [
    'Що сталося? Наприклад, клієнт запитав про освіту.',
    'What happened? For example, the client asked about education.',
  ],
  kEntry: ['Запис', 'Entry'],
  kEventDate: ['Дата події, необов’язково', 'Event date, optional'],
  save: ['Зберегти', 'Save'],
  cancel: ['Скасувати', 'Cancel'],
  editPersona: ['Персона', 'Persona'],
  newEntry: ['Новий запис', 'New entry'],
  savedToast: ['Персону збережено', 'Persona saved'],
  // a log entry is append-only (POST only, no edit or delete endpoint): confirm before adding, no undo
  entryConfirmTitle: ['Додати запис до журналу?', 'Add the entry to the log?'],
  entryConfirmText: [
    'Змінити чи видалити запис потім не вийде.',
    'The entry cannot be edited or deleted afterwards.',
  ],
  kDate: ['Дата', 'Date'],
  addSubmit: ['Додати', 'Add'],
}
const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`
let ACTIVE = '/project'
// Keys a JUNIOR must never see: the project vocabulary that carries finance or real identity.
// These keys exist only in the projects screen; asserts.mjs proves no such key is drawn here.
const FORBID = [
  'kRate',
  'kSeniorShare',
  'kDropShare',
  'tFinance',
  'rDrop',
  'pillDrop',
  'addMember',
  'hTxns',
  'hSplit',
]

// ---------- Shell: tablet rail and desktop sidebar (copied from the foundation tablet/desktop frames) ----------
function railItems(role) {
  const rest = GROUPS.flatMap((g) => g.items).filter(
    (d) => allowed(role).includes(d) && !TABS[role].includes(d),
  )
  return [...TABS[role], ...rest]
}
function rail(role, h) {
  const budget = h - 24 - 120 - 64 - 20
  const itemH = (d) => 16 + 24 + 4 + 13 * Math.ceil(DEST[d].label.length / 10) + 2
  const shown = []
  for (const d of railItems(role))
    if (shown.reduce((a, x) => a + itemH(x), 0) + itemH(d) + 58 <= budget) shown.push(d)
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div style="height:62px"></div>
  ${shown.map((d) => item(d, d === ACTIVE, DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function sidebar(role) {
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
            const on = d === ACTIVE
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
// ---------- CSS ----------
const CSS = `
.sec{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);padding:4px 16px}
.sech{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:44px;padding:8px 0 0}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:136px minmax(0,1fr);column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
dl[data-keytrack]>.kv:last-child{border-bottom:0}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.narrow dl[data-keytrack]>.kv{grid-template-columns:112px minmax(0,1fr)}
.logo{width:56px;height:56px;border-radius:14px;display:grid;place-items:center;font-size:20px;font-weight:700;background:var(--surface);border:1px solid var(--border);flex:none}
.av{width:40px;height:40px;border-radius:20px;display:grid;place-items:center;background:var(--surface);border:1px solid var(--border);font-size:14px;font-weight:600;flex:none}
.pay{display:grid;grid-template-columns:minmax(0,1fr) 112px 104px;column-gap:12px;align-items:center;min-height:44px;padding:6px 0;border-bottom:1px solid var(--separator);font-size:15px;line-height:20px}
.pay:last-child{border-bottom:0}
.pay>:nth-child(2){text-align:right;font-variant-numeric:tabular-nums}
.pay>:nth-child(3){display:flex;justify-content:flex-end}
.narrow .pay{grid-template-columns:minmax(0,1fr) 96px 92px;column-gap:8px}
.pw{display:grid;grid-template-columns:minmax(0,1fr) 44px 44px;column-gap:4px;align-items:center;min-height:64px;padding:6px 0;border-bottom:1px solid var(--separator)}
.pw:last-child{border-bottom:0}
.desk .pw{grid-template-columns:minmax(0,1fr) 36px 36px;min-height:52px}
.log{display:grid;grid-template-columns:96px minmax(0,1fr);column-gap:12px;padding:10px 0;border-bottom:1px solid var(--separator);font-size:15px;line-height:22px}
.log:last-child{border-bottom:0}
.narrow .log{grid-template-columns:84px minmax(0,1fr)}
.pill.sm{min-height:20px;height:20px;line-height:18px;padding:0 6px;font-size:12px;border-radius:6px;white-space:nowrap}
.sk{display:inline-block}
.chip{display:inline-flex;align-items:center;gap:4px;height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;background:var(--surface);color:var(--fg);border:1px solid var(--border)}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
.clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
`
const kv = (k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
const sec = (head, inner, action = '') =>
  `<section class="sec"><div class="sech">${c(head, 'h2', 'class="t-over" style="margin:0"')}${action}</div>${inner}</section>`
const ghost = (k, ic = '') =>
  `<button type="button" class="btn ghost" style="padding:0 10px;color:var(--primary)">${ic ? icon(ic, { size: 16 }) : ''}${c(k)}</button>`
const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:300px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`

// ---------- My project ----------
const identity = () =>
  `<div data-identity class="row" style="gap:14px;align-items:flex-start;padding:4px 0 6px"><span class="logo" data-fixture aria-hidden="true">АР</span><div class="col grow" style="min-width:0;gap:2px">${fx('Мобільний застосунок лояльності', 'style="font-size:17px;line-height:24px;font-weight:500;overflow-wrap:anywhere"')}${fx('Альфа Ритейл', 'class="t-foot muted"')}</div></div>`
const details = () =>
  sec(
    'hProject',
    `<dl data-keytrack>${kv('kCompany', fx('Альфа Ритейл'))}${kv('kDomain', fx('E-Commerce'))}${kv('kStart', fx('01.09.2026', 'class="num"'))}${kv('kStatus', `<span class="pill ok sm">${c('stActive')}</span>`)}</dl>`,
  )
// The senior card shows the legend persona (name, presented role): the real senior stays masked.
const senior = () =>
  sec(
    'hSenior',
    `<div class="row" style="gap:12px;padding:8px 0 12px"><span class="av" data-fixture aria-hidden="true">МК</span><div class="col grow" style="min-width:0">${fx('Максим Карпенко', 'style="font-size:15px;line-height:20px"')}${fx('Senior Frontend Engineer', 'class="t-foot muted"')}</div></div>`,
    ghost('openLegend', 'book-open'),
  )
const hr = (none = false) =>
  sec(
    'hHr',
    none
      ? c('noHr', 'div', 'class="t-foot muted" style="padding:8px 0 12px"')
      : `<div class="row" style="gap:12px;padding:8px 0 4px"><span class="av" data-fixture aria-hidden="true">ОБ</span>${fx('Оксана Бойко', 'style="font-size:15px;line-height:20px"')}</div><dl data-keytrack>${kv('kTelegram', fx('@oksana_hr_demo'))}${kv('kPhone', fx('+380 00 000 00 00', 'class="num"'))}</dl>`,
  )
const salary = () =>
  sec(
    'hSalary',
    `<div class="col" style="gap:2px;padding:6px 0 12px"><div class="row" style="gap:8px;align-items:baseline">${fx('1 200 USD', 'class="num" style="font-size:28px;line-height:34px;font-weight:600"')}${c('perMonth', 'span', 'class="muted t-foot"')}</div><span class="t-foot muted">${c('changedOn')} ${fx('01.10.2026', 'class="num"')}</span></div>`,
  )
const PAYOUTS = [
  ['01.12.2026', '1 200 USD', 'waiting'],
  ['01.11.2026', '1 200 USD', 'paid'],
  ['01.10.2026', '1 100 USD', 'paid'],
]
const payouts = () =>
  sec(
    'hPayouts',
    `<div>${PAYOUTS.map(([d, a, s]) => `<div class="pay" data-trow>${fx(d, 'class="num muted"')}${fx(a)}<span><span class="pill sm ${s === 'paid' ? 'ok' : 'warn'}">${c(s)}</span></span></div>`).join('')}</div>`,
  )
const PASSWORDS = [
  ['Jira клієнта', 'ihor.s@alpha-retail.example'],
  ['Staging, адмінка', 'qa-team'],
]
const passwords = (desk, revealed = -1) => {
  const b = desk ? 36 : 44
  return sec(
    'hPasswords',
    `<div class="${desk ? 'desk' : ''}">${PASSWORDS.map(([l, login], i) => `<div class="pw" data-trow><span class="col" style="min-width:0">${fx(l, 'style="font-size:15px;line-height:20px;font-weight:500;overflow-wrap:anywhere"')}<span class="t-foot muted" style="overflow-wrap:anywhere">${c('kLogin')} ${fx(login)}</span>${fx(i === revealed ? 'Tr0ub4dor-Demo-42' : '••••••••••', 'class="num" style="font-size:14px;line-height:20px;letter-spacing:0.04em"')}</span><button type="button" class="iconbtn" aria-label="${S.show[0]}: ${l}" style="width:${b}px;height:${b}px">${icon(i === revealed ? 'eye-off' : 'eye', { size: 18 })}</button><button type="button" class="iconbtn" aria-label="${S.copy[0]}: ${l}" style="width:${b}px;height:${b}px">${icon('copy', { size: 18 })}</button></div>`).join('')}</div>`,
  )
}
const skSec = (lines) =>
  `<section class="sec" aria-hidden="true" style="padding:16px">${lines.map((w) => `<span class="sk" style="display:block;width:${w}%;height:12px;margin:8px 0"></span>`).join('')}</section>`
function projectBody(state, w) {
  const desk = w >= 1024
  const two = w >= 1440
  if (state === 'none') return stateBlock({ ic: 'briefcase', title: 'noneTitle', text: 'noneText' })
  if (state === 'error')
    return stateBlock({
      ic: 'cloud-alert',
      tone: 'var(--destructive)',
      title: 'errorTitle',
      text: 'errorText',
      alert: true,
      action: `<button type="button" class="btn secondary">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`,
    })
  if (state === 'loading')
    return `<div role="status" aria-label="${S.loading[0]}" class="col" style="gap:12px"><div class="row" style="gap:14px"><span class="logo sk" style="border:0"></span><span class="col grow" style="gap:8px"><span class="sk" style="width:70%;height:14px"></span><span class="sk" style="width:40%;height:12px"></span></span></div>${skSec([40, 90, 80, 85])}${skSec([40, 70])}${skSec([40, 60, 60])}</div>`
  const left = `${details()}${senior()}${hr()}`
  const right = `${salary()}${payouts()}${passwords(desk, state === 'copied' ? 0 : -1)}`
  const pick =
    state === 'switch'
      ? // Owner R9: 2 to 4 projects are a segmented control (a dropdown only above 4; hidden with one).
        segmented([fx('Альфа Ритейл'), fx('Бета Маркет')], 0, { fit: w >= 640 }).replace(
          'role="radiogroup"',
          `role="radiogroup" aria-label="${S.pickLabel[0]}"`,
        )
      : ''
  return `<div class="col" style="gap:12px">${pick}${identity()}${state === 'offline' ? offlineBanner : ''}${two ? `<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:start"><div class="col" style="gap:12px">${left}</div><div class="col" style="gap:12px">${right}</div></div>` : `${left}${right}`}</div>`
}

// ---------- Legend ----------
const persona = (empty) =>
  sec(
    'hPersona',
    empty
      ? c('personaEmpty', 'div', 'class="t-foot muted" style="padding:8px 0 12px"')
      : `<dl data-keytrack>${kv('kFullName', fx('Максим Карпенко'))}${kv('kBirth', fx('14.03.1994', 'class="num"'))}${kv('kAddress', fx('Львів, вул. Прикладна, 7'))}${kv('kHobby', fx('Велоспорт, настільні ігри'))}</dl>`,
    ghost(empty ? 'create' : 'edit', empty ? 'plus' : 'pencil'),
  )
const cover = (empty) =>
  sec(
    'hCover',
    empty
      ? c('coverEmpty', 'div', 'class="t-foot muted" style="padding:8px 0 12px"')
      : `<dl data-keytrack>${kv('kRole', fx('Senior Frontend Engineer'))}${kv('kStack', fx('React, TypeScript, Node.js'))}${kv('kBackstory', `${fx('Шість років у продуктових командах e-commerce. Вів міграцію великого магазину на React, налаштовував CI і код-рев’ю для команди з восьми людей. Любить доводити інтерфейси до дрібниць.', 'class="clamp"')}<button type="button" class="btn ghost" style="padding:0 8px;margin-left:-8px;color:var(--primary)">${c('readMore')}</button>`)}</dl>`,
    empty ? ghost('create', 'plus') : ghost('edit', 'pencil'),
  )
const LOG = [
  [
    '18.11.2026',
    'Клієнт запитав про попередній проєкт. Відповіли про міграцію магазину на React.',
    'Ігор Сидоренко',
  ],
  ['04.11.2026', 'На демо згадали хобі, велоспорт. Клієнт теж катається.', 'Оксана Бойко'],
]
const log = (empty) =>
  sec(
    'hLog',
    empty
      ? c('logEmpty', 'div', 'class="t-foot muted" style="padding:8px 0 12px"')
      : `<div>${LOG.map(([d, t, a]) => `<div class="log" data-trow>${fx(d, 'class="num muted"')}<span class="col" style="min-width:0">${fx(t, 'style="overflow-wrap:anywhere"')}${fx(a, 'class="t-foot muted"')}</span></div>`).join('')}</div>`,
    ghost('addEntry', 'plus'),
  )
function legendBody(state, w) {
  const empty = state === 'empty'
  const two = w >= 1440
  const left = `${persona(empty)}${cover(empty)}`
  return `<div class="col" style="gap:12px">${two ? `<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:start"><div class="col" style="gap:12px">${left}</div><div class="col" style="gap:12px">${log(empty)}</div></div>` : `${left}${log(empty)}`}</div>`
}

// ---------- Overlays: the persona form and a new log entry ----------
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
const scrim = '<div class="scrim" style="z-index:70"></div>'
const field = (k, v, h = 48) =>
  `<div style="padding:0 20px 14px">${c(k, 'div', 'class="t-foot muted" style="margin-bottom:6px"')}<div role="textbox" style="min-height:${h}px;padding:12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px;line-height:22px">${v}</div></div>`
const formBody = (kind) =>
  kind === 'entry'
    ? `<div style="padding-top:12px">${field('kEntry', c('entryPh', 'span', 'class="muted"'), 120)}${field('kEventDate', fx('18.11.2026', 'class="num"'))}</div>`
    : `<div style="padding-top:12px">${field('kFullName', fx('Максим Карпенко'))}${field('kBirth', fx('14.03.1994', 'class="num"'))}${field('kAddress', fx('Львів, вул. Прикладна, 7'))}${field('kHobby', fx('Велоспорт, настільні ігри'))}</div>`
const formSheet = (w, kind) => {
  const t = kind === 'entry' ? 'newEntry' : 'editPersona'
  return `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S[t][0]}" style="top:${w <= 320 ? 12 : 54}px;display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c('cancel')}</button></div>${c(t, 'div', 'class="t"')}<div class="a r"></div></div>
  <div style="flex:1;min-height:0;overflow:hidden">${formBody(kind)}</div><div style="padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary" style="width:100%">${c('save')}</button></div></div>`
}
const formPanel = (w, kind) => {
  const t = kind === 'entry' ? 'newEntry' : 'editPersona'
  const touch = w < 1024
  return `<aside data-ov role="dialog" ${w < 1440 ? 'aria-modal="true"' : ''} aria-label="${S[t][0]}" class="col" style="${w < 1440 ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${c(t, 'div', 'class="grow t-head"')}<button type="button" class="iconbtn" aria-label="${S.cancel[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;overflow:hidden">${formBody(kind)}</div>
  <div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${touch ? 44 : 36}px">${c('save')}</button></div></aside>`
}
// undo: persona and cover story saves are a PUT; «Скасувати» saves the previous value again within 6 s.
// Owner R1: the undo case is the foundation snackbar (one line, no icon, bottom centre on every width).
const undoSnack = (w, btn = 44) =>
  snackbar(c('savedToast'), c('cancel'), {
    bottom: w < 640 ? TABBAR_H + safeBottom(w) + 8 : 24,
    btn,
  })
const toast = (pos, k, ic, btn = 44, undo = false) =>
  `<div data-ov data-float class="row" role="status" style="position:absolute;z-index:80;gap:10px;min-height:52px;padding:4px 16px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}"><span style="color:var(--positive);flex:none">${icon(ic, { size: 18 })}</span>${c(k, 'span', 'class="grow"')}${undo ? `<button type="button" class="btn ghost" style="color:var(--primary);min-height:${btn}px;padding:0 10px;margin-right:-12px">${c('cancel')}</button><i style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary);opacity:0.7"></i>` : ''}</div>`

const entryConfirmBody = () =>
  `${c('entryConfirmTitle', 'div', 'class="t-head" style="padding:0 20px"')}${c('entryConfirmText', 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px">${kv('kEntry', fx('Клієнт попросив щотижневий звіт у пʼятницю.'))}${kv('kDate', fx('18.11.2026', 'class="num"'))}</dl>`
const entryConfirm = (w) => {
  const touch = w < 1024
  const h = touch ? 44 : 36
  return w < 640
    ? `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.entryConfirmTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${entryConfirmBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary">${c('addSubmit')}</button><button type="button" class="btn secondary">${c('cancel')}</button></div></div>`
    : `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.entryConfirmTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${entryConfirmBody()}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${h}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${h}px">${c('addSubmit')}</button></div></div>`
}

// ---------- Frames per class ----------
const ROLE = 'JUNIOR'
const h1Large = (html) =>
  html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
function phoneFrame(w, h, { view, state, overlay }) {
  const title = view === 'legend' ? S.legendTitle[0] : S.title[0]
  const inner = view === 'legend' ? legendBody(state, w) : projectBody(state, w)
  return h1Large(
    tabScreen({
      w,
      h,
      role: ROLE,
      active: ACTIVE,
      title,
      body: `<div data-screen style="padding:4px 16px 16px">${inner}</div>`,
      overlay,
      showFab: false,
      search: false,
    }),
  )
}
function tabletFrame(w, h, { view, state, overlay }) {
  const title = view === 'legend' ? S.legendTitle[0] : S.title[0]
  const inner = view === 'legend' ? legendBody(state, w) : projectBody(state, w)
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(ROLE, h)}
  <section aria-label="${title}" class="col grow" style="min-width:0">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${title}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:680px;padding:0 16px 16px">${inner}</div></section></div>
  <div class="homebar" style="width:180px"></div>${overlay}</div>`
}
function desktopFrame(w, h, { view, state, overlay, panel }) {
  const title = view === 'legend' ? S.legendTitle[0] : S.title[0]
  const inner = view === 'legend' ? legendBody(state, w) : projectBody(state, w)
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(ROLE)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px"><span class="muted">Огляд</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${title}</h1></div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button></header>
  <div class="row grow" style="min-height:0;align-items:stretch"><div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;${w >= 1440 ? 'max-width:1200px' : 'max-width:760px'}">${inner}</div>${panel}</div></main>${overlay}</div>`
}
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${CSS}</style>${html}`, { width: w })
function frameFor(base, w, h, { view = 'project', state = 'ok', ov = '' }) {
  ACTIVE = view === 'legend' ? '/legend' : '/project'
  let html
  if (w < 640) {
    const pos = `left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16}px`
    const overlay =
      ov === 'persona' || ov === 'entry'
        ? formSheet(w, ov)
        : ov === 'copied'
          ? toast(pos, 'copied', 'check')
          : ov === 'saved'
            ? undoSnack(w)
            : ov === 'saved-first'
              ? toast(pos, 'savedToast', 'check')
              : ov === 'entry-confirm'
                ? entryConfirm(w)
                : ''
    html = phoneFrame(w, h, { view, state, overlay })
  } else if (w < 1024) {
    const pos = 'right:24px;bottom:24px;width:320px'
    const overlay =
      ov === 'persona' || ov === 'entry'
        ? scrim + formPanel(w, ov)
        : ov === 'copied'
          ? toast(pos, 'copied', 'check')
          : ov === 'saved'
            ? undoSnack(w)
            : ov === 'saved-first'
              ? toast(pos, 'savedToast', 'check')
              : ov === 'entry-confirm'
                ? entryConfirm(w)
                : ''
    html = tabletFrame(w, h, { view, state, overlay })
  } else {
    const modal = w < 1440
    const side = ov === 'persona' || ov === 'entry' ? formPanel(w, ov) : ''
    const pos = 'right:24px;bottom:24px;width:340px'
    const overlay =
      (side && modal ? scrim + side : '') +
      (ov === 'copied'
        ? toast(pos, 'copied', 'check')
        : ov === 'saved'
          ? undoSnack(w, 32)
          : ov === 'saved-first'
            ? toast(pos, 'savedToast', 'check', 32)
            : ov === 'entry-confirm'
              ? entryConfirm(w)
              : '')
    html = desktopFrame(w, h, { view, state, overlay, panel: side && !modal ? side : '' })
  }
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(html, w), forbid: FORBID }
}
const VARIANTS = [
  ['view-project', {}],
  ['project-loading', { state: 'loading' }],
  ['project-none', { state: 'none' }],
  ['project-error', { state: 'error' }],
  ['view-project-offline', { state: 'offline' }],
  ['project-switch', { state: 'switch' }],
  ['view-project-copied', { state: 'copied', ov: 'copied' }],
  ['legend', { view: 'legend' }],
  ['legend-empty', { view: 'legend', state: 'empty' }],
  ['legend-persona-edit', { view: 'legend', ov: 'persona' }],
  ['legend-new-entry', { view: 'legend', ov: 'entry' }],
  ['legend-entry-confirm', { view: 'legend', ov: 'entry-confirm' }],
  // the first persona save cannot be undone: fullName is required and the legend has no DELETE
  ['legend-saved-first', { view: 'legend', ov: 'saved-first' }],
  ['legend-saved', { view: 'legend', ov: 'saved' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
