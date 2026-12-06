// Login as (Task 7.2): `admin/login-as.tsx`, drawn inside the admin layout (Task 3.1). Impersonation: the guard,
// the confirm step and the «Ви увійшли як» banner stay exactly as today; only the layout changes.
import {
  SIZES,
  copy,
  fx,
  icon,
  sk,
  stateBlock,
  floatBox,
  phoneFloat,
  deskFloat,
  safeBottom,
  wrap,
} from './kit.mjs'
import { LAYOUT_STRINGS, adminFrame } from './layout.mjs'

export const strings = {
  ...LAYOUT_STRINGS,
  searchLabel: ['Пошук користувача', 'Find a user'],
  searchPh: ["Ім'я, email або telegram", 'Name, email or telegram'],
  of: ['із', 'of'],
  roleSenior: ['Сеньйор', 'Senior'],
  roleJunior: ['Джуніор', 'Junior'],
  roleHr: ['HR', 'HR'],
  roleDrop: ['Дроп', 'Drop'],
  enterAs: ['Увійти як', 'Log in as'],
  enter: ['Увійти', 'Log in'],
  notFound: ['Користувачів не знайдено', 'No users found'],
  confirmTitle: ['Увійти як', 'Log in as'],
  confirmDesc: [
    'Ви працюватимете від імені цього користувача. Банер нагадає про активний сеанс. Натисніть «Повернутися до свого профілю», щоб вийти.',
    'You will act as this user. A banner reminds you of the active session. Press «Back to my profile» to leave.',
  ],
  entering: ['Входимо', 'Logging in'],
  cancel: ['Скасувати', 'Cancel'],
  failed: ['Не вдалося увійти:', 'Could not log in:'],
}
const S = strings
const c = copy(S)

// Invented people only; ADMIN users are never listed (the API call is `fetchNonAdminUsers`).
const USERS = [
  ['Оксана Бойко', 'oksana.boiko@example.test', 'roleHr'],
  ['Андрій Ткачук', 'andrii.tkachuk@example.test', 'roleSenior'],
  ['Марта Левченко', 'marta.levchenko.recruiting@example.test', 'roleJunior'],
  ['Денис Савчук', 'denys.savchuk@example.test', 'roleJunior'],
  ['Ірина Мельник', 'iryna.melnyk@example.test', 'roleSenior'],
  ['Павло Гнатюк', 'pavlo.hnatiuk@example.test', 'roleDrop'],
]
const TOTAL = 14

const CSS = `
:root{--content-max:760px}
.card{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden}
.urow{display:grid;grid-template-columns:36px minmax(0,1fr) 96px 104px;column-gap:12px;align-items:center;min-height:60px;padding:8px 12px 8px 16px;border-top:1px solid var(--separator)}
.urow:first-child{border-top:0}
.urow.ph{grid-template-columns:36px minmax(0,1fr) 88px;align-items:center;padding:12px 12px 12px 16px}
/* owner R14: on the phone the email stays on one line and is cut with an ellipsis (full text stays in the DOM) */
.urow.ph .em{overflow-wrap:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.av{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;font-size:13px;font-weight:600;background:var(--raised);color:var(--fg)}
.urow .nm{font-size:15px;line-height:20px;font-weight:500;overflow-wrap:anywhere}
.urow .em{font-size:13px;line-height:18px;color:var(--muted-fg);overflow-wrap:anywhere}
.dlg{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;z-index:90;background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px;box-shadow:0 30px 80px oklch(0 0 0 / 0.7);padding:24px}
`
const touchOf = (w) => w < 1024
const ov = (html) => `<div data-ov style="display:contents">${html}</div>`
const initials = (n) =>
  n
    .split(' ')
    .map((p) => p[0])
    .join('')

// The search field (foundation .input) and the count «n із N» on one line under the section head.
function search(w, value = '') {
  const lead = `<span class="muted" style="display:grid">${icon('search', { size: 18 })}</span>`
  const text = value
    ? fx(value, 'class="grow"')
    : c('searchPh', 'span', 'class="grow ph" style="color:var(--placeholder)"')
  return `<div class="row" style="gap:12px;max-width:760px"><div class="input ${value ? 'focus' : ''}" role="searchbox" aria-label="${S.searchLabel[0]}" style="flex:1;min-width:0;${touchOf(w) ? '' : 'height:40px'}">${lead}${text}</div></div>`
}
const count = (n) =>
  `<div class="t-foot muted num">${fx(String(n))} ${c('of')} ${fx(String(TOTAL))}</div>`

// One grid track set per class: avatar | name + email | role pill | button (phone: the pill moves under the email).
function row([name, email, role], w, i) {
  const phone = w < 640
  const pill = c(role, 'span', 'class="pill"')
  // R13 covers the confirm button only; the row keeps today's labels (phone «Увійти», wider «Увійти як»).
  const label = phone ? 'enter' : 'enterAs'
  const b = `<button type="button" class="btn secondary sm" aria-label="${S.enterAs[0]} ${name}" style="width:100%;${touchOf(w) ? '' : 'min-height:32px'}">${c(label)}</button>`
  if (phone)
    return `<div class="urow ph" data-trow><span class="av" aria-hidden="true">${fx(initials(name))}</span><div class="col" style="gap:2px;min-width:0">${fx(name, 'class="nm"')}${fx(email, 'class="em"')}<div style="margin-top:4px">${pill}</div></div><div>${b}</div></div>`
  return `<div class="urow" data-trow><span class="av" aria-hidden="true">${fx(initials(name))}</span><div class="col" style="gap:2px;min-width:0">${fx(name, 'class="nm"')}${fx(email.replace(/([._@])/g, '$1<wbr>'), 'class="em"')}</div><div>${pill}</div><div>${b}</div></div>`
}
const skRow = (w, i) => {
  const phone = w < 640
  const a = `<span class="sk" style="width:36px;height:36px;border-radius:18px"></span>`
  const t = `<span class="col" style="gap:6px">${sk([140, 120, 160, 110, 130][i % 5], 14)}${sk([190, 170, 200, 150, 180][i % 5], 10)}${phone ? sk(64, 20) : ''}</span>`
  return phone
    ? `<div class="urow ph" data-trow aria-hidden="true">${a}${t}<span>${sk(88, 44)}</span></div>`
    : `<div class="urow" data-trow aria-hidden="true">${a}${t}<span>${sk(72, 22)}</span><span>${sk(104, touchOf(w) ? 44 : 32)}</span></div>`
}

function body(state, w) {
  let list
  if (state === 'loading')
    list = `<div class="card">${[0, 1, 2, 3, 4].map((i) => skRow(w, i)).join('')}</div>`
  else if (state === 'empty')
    list = `<div class="card">${stateBlock(c, { ic: 'search-x', title: 'notFound' })}</div>`
  else {
    const rows = state === 'filtered' ? USERS.slice(1, 2) : USERS
    list = `<div class="card">${rows.map((u, i) => row(u, w, i)).join('')}</div>`
  }
  const value = state === 'filtered' ? 'ткачук' : state === 'empty' ? 'ткачено' : ''
  const n = state === 'filtered' ? 1 : state === 'empty' ? 0 : TOTAL
  const counter = state === 'loading' ? `<span aria-hidden="true">${sk(56, 12)}</span>` : count(n)
  return `${search(w, value)}${counter}<div style="max-width:760px">${list}</div>`
}

// Confirm: phone = bottom sheet with full-width stacked actions; ≥ 640 = 440 px dialog. Title and copy as today.
function confirm(w, pending = false) {
  const name = USERS[0][0]
  const title = `${c('confirmTitle')} ${fx(`«${name}»?`)}`
  // Master A1 (R13, #906): while it runs the button keeps «Увійти», shows a spinner and is disabled, and so is
  // «Скасувати»; the width never changes. «Входимо» is only the screen-reader status.
  const spin = `<span aria-hidden="true" style="width:16px;height:16px;border-radius:8px;border:2px solid oklch(0 0 0 / 0.25);border-top-color:var(--primary-fg);flex:none"></span>`
  const go = `<span class="row" style="gap:8px;justify-content:center">${pending ? spin : ''}${c('enter')}</span>`
  const live = pending ? c('entering', 'span', 'class="sr" role="status"') : ''
  const off = pending ? ' dis' : ''
  const dis = pending ? 'aria-disabled="true"' : ''
  const busy = pending ? 'aria-disabled="true" aria-busy="true"' : '' // only «Увійти» is busy
  const desc = c('confirmDesc', 'div', 'id="la-d" class="t-foot muted"')
  if (w < 640)
    return ov(
      `<div class="scrim" style="z-index:70"></div><div class="sheet" role="dialog" aria-modal="true" aria-labelledby="la-t" aria-describedby="la-d" style="padding:0 16px ${safeBottom(w) + 16}px"><div class="grabber"></div><div class="col" style="gap:16px;padding-top:12px"><div id="la-t" class="t-head">${title}</div>${desc}${live}<div class="col" style="gap:8px"><button type="button" class="btn primary${off}" ${busy} style="width:100%;min-height:50px">${go}</button><button type="button" class="btn secondary${off}" ${dis} style="width:100%;min-height:50px">${c('cancel')}</button></div></div></div>`,
    )
  const bh = touchOf(w) ? 'min-height:44px' : 'min-height:36px;font-size:14px'
  return ov(
    `<div class="scrim" style="z-index:80"></div><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="la-t" aria-describedby="la-d"><div class="col" style="gap:20px"><div id="la-t" class="t-head">${title}</div>${desc}${live}<div class="row" style="gap:8px;justify-content:flex-end"><button type="button" class="btn secondary${off}" ${dis} style="${bh}">${c('cancel')}</button><button type="button" class="btn primary${off}" ${busy} style="${bh};width:136px">${go}</button></div></div></div>`,
  )
}
const failed = (w) =>
  ov(
    floatBox(
      w < 640 ? phoneFloat(w) : deskFloat(w),
      `<span style="color:var(--destructive);display:grid">${icon('circle-alert', { size: 18 })}</span><span class="grow">${c('failed')} ${fx('сервер не відповідає')}</span>`,
    ),
  )

function frame(w, h, state = 'list', overlay = '') {
  return adminFrame(c, w, h, {
    active: 'login-as',
    head: c('tabLoginAs', 'h2', 'class="t-title grow" style="margin:0"'),
    phoneTitle: c('tabLoginAs'),
    body: body(state, w),
    overlay,
  })
}
const VARIANTS = {
  list: (w, h) => frame(w, h),
  loading: (w, h) => frame(w, h, 'loading'),
  filtered: (w, h) => frame(w, h, 'filtered'),
  empty: (w, h) => frame(w, h, 'empty'),
  confirm: (w, h) => frame(w, h, 'list', confirm(w)),
  pending: (w, h) => frame(w, h, 'list', confirm(w, true)),
  error: (w, h) => frame(w, h, 'list', failed(w)),
}
export function frames() {
  return Object.entries(VARIANTS).flatMap(([base, f]) =>
    SIZES.map(([w, h]) => ({
      name: `${base}-${w}`,
      base,
      width: w,
      height: h,
      html: wrap(CSS, f(w, h), w),
      forbid: [],
    })),
  )
}
