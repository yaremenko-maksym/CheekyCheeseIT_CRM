// Profiles (redesign v2, Task 2.2): my profile (/profile) and someone else's (/profile/$userId).
// One generator for the whole frame matrix. Built from the Foundation v2 primitives at 6b6c6dcf4: phone chrome,
// top bar, tab bar, tablet rail, desktop sidebar, the record-detail section anatomy (detail.mjs), the money-edit
// confirm (money-form.mjs), the offline banner. Sample data is invented.
import { icon, page, phone, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { TABBAR_H, tabBar, topBar } from '../../../_foundation/assets/src/mobile.mjs'
import { offlineBanner } from '../../../_foundation/assets/src/mobile-overlays.mjs'
import { moneyEditConfirm } from '../../../_foundation/assets/src/money-form.mjs'
import { KEY } from '../../../_foundation/assets/src/detail.mjs'
import { tablet } from '../../../_foundation/assets/src/tablet.mjs'
import { desktop } from '../../../_foundation/assets/src/desktop.mjs'

export const widths = [320, 375, 768, 1024, 1440]

// ---------- Strings (uk, en). Every visible string of this screen; the spec's Strings table mirrors it. ----------
export const strings = {
  title: ['Профіль', 'Profile'],
  sections: ['Розділи', 'Sections'],
  overview: ['Огляд', 'Overview'],
  finance: ['Фінанси', 'Finance'],
  projects: ['Проєкти', 'Projects'],
  project: ['Проєкт', 'Project'],
  team: ['Команда', 'Team'],
  interviews: ['Співбесіди', 'Interviews'],
  requisites: ['Реквізити', 'Payout details'],
  documents: ['Документи', 'Documents'],
  contract: ['Контракт', 'Contract'],
  resume: ['Резюме', 'Resume'],
  notifications: ['Сповіщення', 'Notifications'],
  board: ['Дошка співбесід', 'Interview board'],
  contacts: ['Контакти', 'Contacts'],
  workEmail: ['Робоча пошта', 'Work email'],
  personalEmail: ['Особиста пошта', 'Personal email'],
  unverified: ['Не підтверджено', 'Not confirmed'],
  phone: ['Телефон', 'Phone'],
  telegram: ['Telegram', 'Telegram'],
  money: ['Гроші', 'Money'],
  salary: ['Зарплата', 'Salary'],
  share: ['Частка', 'Share'],
  payMethod: ['Спосіб виплати', 'Payout method'],
  fop: ['ФОП (UAH)', 'Sole proprietor (UAH)'],
  usdt: ['Гаманець USDT', 'USDT wallet'],
  recipient: ['Отримувач', 'Recipient'],
  taxId: ['РНОКПП', 'Taxpayer number'],
  bank: ['Банк', 'Bank'],
  work: ['Робота', 'Work'],
  techRoles: ['Технічні ролі', 'Technical roles'],
  tech: ['Технології', 'Technologies'],
  availability: ['Доступність', 'Availability'],
  freeFrom: ['Вільно з', 'Free from'],
  account: ['Обліковий запис', 'Account'],
  registered: ['Дата реєстрації', 'Registered'],
  tos: ['Умови використання', 'Terms of use'],
  tosAccepted: ['Прийнято', 'Accepted'],
  language: ['Мова інтерфейсу', 'Interface language'],
  langUk: ['Українська', 'Ukrainian'],
  adminNote: ['Нотатка адміністратора', 'Admin note'],
  credentials: ['Паролі проєкту', 'Project passwords'],
  change: ['Змінити', 'Change'],
  add: ['Додати', 'Add'],
  reqMissing: ['Реквізити не заповнено', 'Payout details are missing'],
  reqFill: ['Заповнити реквізити', 'Add payout details'],
  sharePending: [
    'Діє попередня частка, поки нову не підтверджено',
    'The previous share applies until the new one is confirmed',
  ],
  shareNow: ['Зараз', 'Current'],
  shareProposed: ['Пропонують', 'Proposed'],
  confirm: ['Підтвердити', 'Confirm'],
  reject: ['Відхилити', 'Decline'],
  noAccess: ['Немає доступу до цього профілю', 'You have no access to this profile'],
  noAccessHelp: [
    'Попросіть адміністратора, якщо доступ потрібен для роботи.',
    'Ask an admin if you need access for your work.',
  ],
  home: ['На головну', 'Go to home'],
  loading: ['Завантажуємо профіль', 'Loading profile'],
  error: ['Не вдалося завантажити профіль', 'Could not load the profile'],
  errorHelp: ['Перевірте з’єднання і спробуйте ще раз.', 'Check your connection and try again.'],
  retry: ['Спробувати ще раз', 'Try again'],
  savedPhone: ['Телефон збережено', 'Phone saved'],
  undo: ['Скасувати', 'Undo'],
  avatarTitle: ['Аватар профілю', 'Profile avatar'],
  avatarPick: ['Вибрати зображення', 'Choose image'],
  avatarReset: ['Повернути стандартний', 'Restore default'],
  avatarHint: ['PNG, JPEG, GIF або WebP, до 5 МБ', 'PNG, JPEG, GIF or WebP, up to 5 MB'],
  cancel: ['Скасувати', 'Cancel'],
  avatarUploading: ['Завантажуємо аватар', 'Uploading avatar'],
  resumeUploading: ['Завантажуємо резюме', 'Uploading resume'],
  uploadFailed: ['Резюме не завантажено', 'Resume not uploaded'],
  uploadFailedHelp: ['Файл залишився в черзі', 'The file is still queued'],
  uploadRetry: ['Повторити', 'Retry'],
  paidTotal: ['Усього виплачено цій людині', 'Total paid to this person'],
  search: ['Пошук', 'Search'],
  allTypes: ['Усі типи', 'All types'],
  allStatuses: ['Усі статуси', 'All statuses'],
  colProject: ['Учасник або проєкт', 'Member or project'],
  colDate: ['Дата', 'Date'],
  colType: ['Тип', 'Type'],
  colAmount: ['Сума', 'Amount'],
  colStatus: ['Статус', 'Status'],
  typePayout: ['Виплата', 'Payout'],
  statusPaid: ['Виплачено', 'Paid'],
  statusPending: ['Очікує', 'Pending'],
  active: ['Активні', 'Active'],
  history: ['Історія', 'History'],
  pillActive: ['Активний', 'Active'],
  pillArchived: ['В архіві', 'Archived'],
  roleSenior: ['Сеньйор', 'Senior'],
  roleJunior: ['Джуніор', 'Junior'],
  roleHr: ['HR', 'HR'],
  roleAdmin: ['Адміністратор', 'Admin'],
  docsEmpty: ['Тут з’являться документи профілю', 'Profile documents will appear here'],
  docAdd: ['Додати документ', 'Add document'],
  contractStatus: ['Статус контракту', 'Contract status'],
  signed: ['Підписаний', 'Signed'],
  template: ['Шаблон', 'Template'],
  contractOpen: ['Відкрити контракт', 'Open contract'],
  resumeVersion: ['Версія', 'Version'],
  sourceFile: ['Вихідний файл', 'Source file'],
  replaceFile: ['Замінити файл', 'Replace file'],
  resumeOpen: ['Відкрити резюме', 'Open resume'],
  channelEmail: ['Пошта', 'Email'],
  channelTg: ['Telegram', 'Telegram'],
  notifyHelp: ['Канали сповіщень', 'Notification channels'],
}

// ---------- People (invented). Exactly two company partners: the two admins. ----------
const P = {
  ADMIN: {
    ini: 'ВК',
    name: 'Віктор Кравець',
    role: 'roleAdmin',
    mail: 'viktor.kravets@cheekycheese.example',
    phone: '+380 67 000 00 01',
    tg: '@v_kravets',
  },
  ADMIN2: {
    ini: 'МЛ',
    name: 'Марта Левченко',
    role: 'roleAdmin',
    mail: 'marta.levchenko@cheekycheese.example',
    phone: '+380 67 000 00 02',
    tg: '@marta_l',
    share: '50%',
    pay: 'usdt',
  },
  SENIOR: {
    ini: 'ОК',
    name: 'Олексій Коваленко',
    role: 'roleSenior',
    mail: 'oleksii.kovalenko@cheekycheese.example',
    personal: 'o.kovalenko@example.com',
    phone: '+380 67 000 00 11',
    tg: '@o_kovalenko',
    share: '30%',
    pay: 'usdt',
    techRoles: 'Backend, DevOps',
    tech: 'Node.js, PostgreSQL, AWS, Terraform',
  },
  JUNIOR: {
    ini: 'ІС',
    name: 'Ігор Сидоренко',
    role: 'roleJunior',
    mail: 'ihor.sydorenko@cheekycheese.example',
    personal: 'ihor.s@example.com',
    unverified: true,
    phone: '+380 67 000 00 21',
    tg: '@ihor_s',
    salary: '1 200,00 USD',
    pay: 'fop',
    techRoles: 'Frontend',
    tech: 'React, TypeScript',
  },
  HR: {
    ini: 'ОБ',
    name: 'Оксана Бойко',
    role: 'roleHr',
    mail: 'oksana.boiko@cheekycheese.example',
    phone: '+380 67 000 00 31',
    tg: '@oksana_b',
    salary: '900,00 USD',
    pay: 'fop',
    techRoles: 'Рекрутинг',
    tech: 'LinkedIn Recruiter',
  },
}

// ---------- The viewer to target matrix (from users-access.service.ts getViewPermissions + the web route). ----------
// tabs: what the page offers, in the order the code builds it; fields: the flags that gate visible blocks.
// admin=true: ADMIN viewing someone else (actions menu, section «Змінити» on money). self: the /profile route.
export const VARIANTS = {
  'self-admin': {
    viewer: 'ADMIN',
    target: 'ADMIN',
    self: true,
    tabs: ['requisites', 'notifications'],
    f: { regDate: false, tos: true },
  },
  'self-senior': {
    viewer: 'SENIOR',
    target: 'SENIOR',
    self: true,
    tabs: ['requisites', 'resume', 'notifications'],
    f: {
      share: true,
      pay: true,
      regDate: true,
      tos: true,
      pending: true,
      avail: true,
      board: true,
    },
  },
  'self-salaried': {
    viewer: 'JUNIOR',
    target: 'JUNIOR',
    self: true,
    tabs: ['requisites', 'notifications'],
    f: { salary: true, pay: true, regDate: true, tos: true, reqMissing: true },
  },
  'admin-senior': {
    viewer: 'ADMIN',
    target: 'SENIOR',
    admin: true,
    tabs: ['finance', 'projects', 'team', 'requisites', 'documents', 'contract', 'resume'],
    f: { share: true, pay: true, regDate: true, tos: true, note: true, avail: true, board: true },
  },
  'admin-junior': {
    viewer: 'ADMIN',
    target: 'JUNIOR',
    admin: true,
    tabs: ['finance', 'project', 'team', 'requisites', 'documents', 'contract'],
    f: { salary: true, pay: true, regDate: true, tos: true, note: true, creds: true },
  },
  'admin-hr': {
    viewer: 'ADMIN',
    target: 'HR',
    admin: true,
    tabs: ['finance', 'projects', 'team', 'requisites', 'documents', 'contract'],
    f: { salary: true, pay: true, regDate: true, tos: true, note: true },
  },
  'admin-admin': {
    viewer: 'ADMIN',
    target: 'ADMIN2',
    admin: true,
    tabs: ['finance', 'projects', 'team', 'requisites', 'documents'],
    f: { share: true, pay: true, regDate: true, tos: true, note: true },
  },
  'hr-senior': {
    viewer: 'HR',
    target: 'SENIOR',
    tabs: ['projects', 'team', 'interviews', 'resume'],
    f: { regDate: true, board: true },
  },
  'hr-junior': {
    viewer: 'HR',
    target: 'JUNIOR',
    tabs: ['project', 'team'],
    f: { regDate: true, creds: true, credsEdit: true },
  },
  'hr-hr': { viewer: 'HR', target: 'HR', tabs: ['team'], f: { regDate: true } },
}
// Keys that must never render in a variant (the masking assert). Money, payout details, admin-only and self-only.
const MONEY_KEYS = ['salary', 'share', 'payMethod', 'requisites', 'money', 'finance', 'contract']
export function forbidden(v) {
  const V = VARIANTS[v]
  const out = []
  if (!V.f.salary) out.push('salary')
  if (!V.f.share) out.push('share', 'sharePending')
  if (!V.f.pay) out.push('payMethod', 'money')
  if (!V.tabs.includes('requisites')) out.push('requisites')
  if (!V.f.note) out.push('adminNote')
  if (!V.f.creds) out.push('credentials')
  if (!V.self) out.push('language', 'notifications', 'reqMissing')
  if (V.viewer === 'HR') out.push(...MONEY_KEYS)
  for (const t of [
    'finance',
    'contract',
    'resume',
    'documents',
    'interviews',
    'projects',
    'project',
    'team',
  ])
    if (!V.tabs.includes(t)) out.push(t)
  return [...new Set(out)]
}

// ---------- Small helpers ----------
const c = (k, extra = '') => `<span data-copy="${k}"${extra}>${strings[k][0]}</span>`
const d = (v, extra = '') => `<span data-fixture${extra}>${v}</span>`
const isPhone = (w) => w < 640
const isWide = (w) => w >= 1024
const touch = (w) => w < 1024
const avatar = (ini, size) =>
  `<span data-fixture aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:${size / 2}px;background:var(--yellow-subtle);color:var(--primary);display:grid;place-items:center;font-size:${Math.round(size * 0.36)}px;font-weight:700;flex:none">${ini}</span>`
// The self avatar is a button: a 44 px camera badge on its corner, the whole avatar is the hit area.
const avatarBtn = (ini, size) =>
  `<button type="button" aria-label="Змінити аватар" style="appearance:none;border:0;background:none;padding:0;position:relative;width:${size}px;height:${size}px;min-width:44px;min-height:44px;cursor:pointer;color:inherit">${avatar(ini, size)}<span aria-hidden="true" style="position:absolute;right:-4px;bottom:-4px;width:24px;height:24px;border-radius:12px;background:var(--secondary);border:2px solid var(--bg);display:grid;place-items:center;color:var(--fg)">${icon('camera', { size: 13 })}</span></button>`
const pill = (k, tone = '') =>
  `<span class="pill ${tone}" style="height:24px;padding:0 8px;border-radius:6px;font-size:13px;white-space:nowrap">${c(k)}</span>`
// Section header with its one trailing action slot (detail.mjs sectionHead, owner 2026-11-29): one height with or without.
const sectionHead = (id, k, act) =>
  `<div class="row" style="justify-content:space-between;align-items:baseline;gap:12px;min-height:16px;margin:0 0 ${act === undefined ? 16 : 16}px"><h2 id="${id}" class="t-over" style="margin:0">${c(k)}</h2>${act ? `<button type="button" class="sact" data-hit="44" aria-label="${strings[act][0]}: ${strings[k][0].toLowerCase()}" style="appearance:none;border:0;background:none;font:inherit;font-size:13px;line-height:16px;font-weight:600;color:var(--primary);padding:14px 8px;margin:-14px -8px;cursor:pointer">${c(act)}</button>` : ''}</div>`
// One <dl> section, exactly the detail.mjs anatomy: stacked key over value on the phone, a fixed key track wider.
function section(k, rows, key, act = '') {
  const row = ([rk, v]) =>
    key
      ? `<div class="kv" style="display:grid;grid-template-columns:${key}px minmax(0,1fr);column-gap:16px;padding:12px 0;align-items:start"><dt class="t-sub muted" style="padding-top:2px">${c(rk)}</dt><dd class="t-sub" style="margin:0;min-width:0">${v}</dd></div>`
      : `<div class="kv" style="display:grid;row-gap:4px;padding:12px 16px"><dt class="t-foot muted">${c(rk)}</dt><dd class="t-body" style="margin:0;min-width:0">${v}</dd></div>`
  return `<section aria-labelledby="s-${k}" data-section="${k}" style="margin-top:24px">${sectionHead(`s-${k}`, k, act)}<dl data-keytrack class="${key ? '' : 'group'}" style="margin:0;${key ? 'border-top:1px solid var(--separator)' : ''}">${rows.map(row).join('')}</dl></section>`
}
// Values wrap at word gaps; an email breaks only before «@» (a <wbr>), never inside a word.
const wrapV = (v) =>
  `<span data-fixture style="overflow-wrap:break-word">${v.replace('@', '<wbr>@')}</span>`

// ---------- The overview: identity, banners, sections (the record page body) ----------
function identity(V, w) {
  const t = P[V.target]
  const size = isWide(w) ? 64 : 56
  const av = V.self ? avatarBtn(t.ini, size) : avatar(t.ini, size)
  return `<div data-identity style="display:grid;grid-template-columns:${size}px minmax(0,1fr);column-gap:16px;align-items:center"><div>${av}</div><div class="col" style="gap:2px;min-width:0"><h1 class="t-title" style="margin:0;overflow-wrap:anywhere">${d(t.name)}</h1><div class="t-foot muted">${c(t.role)}</div></div></div>`
}
function banners(V, key) {
  const out = []
  const box = (inner, tone = 'var(--border)') =>
    `<div role="status" style="margin-top:16px;padding:14px 16px;border-radius:12px;background:var(--surface);border:1px solid ${tone}">${inner}</div>`
  if (V.f.reqMissing)
    out.push(
      box(
        `<div class="row" style="gap:12px;align-items:center;flex-wrap:wrap"><span style="color:var(--warning);display:grid">${icon('triangle-alert', { size: 20 })}</span><span class="grow t-sub" style="font-weight:600;min-width:160px">${c('reqMissing')}</span><button type="button" class="btn secondary" style="min-height:44px">${c('reqFill')}</button></div>`,
      ),
    )
  if (V.f.pending)
    out.push(
      box(
        `<div class="t-sub" style="font-weight:600">${c('sharePending')}</div><dl data-compare style="display:grid;grid-template-columns:${key || 96}px minmax(0,1fr);row-gap:8px;column-gap:16px;margin:12px 0 0"><dt class="t-foot muted">${c('shareNow')}</dt><dd class="num" style="margin:0">${d('30%')}</dd><dt class="t-foot muted">${c('shareProposed')}</dt><dd class="num" style="margin:0;font-weight:600">${d('35%')}</dd></dl><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px;max-width:360px"><button type="button" class="btn primary" style="min-height:44px">${c('confirm')}</button><button type="button" class="btn secondary" style="min-height:44px">${c('reject')}</button></div>`,
        'oklch(0.42 0.09 85)',
      ),
    )
  return out.join('')
}
function overviewSections(V, key) {
  const t = P[V.target]
  const out = []
  const contacts = [['workEmail', wrapV(t.mail)]]
  if (t.personal)
    contacts.push([
      'personalEmail',
      `<span style="display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:8px;align-items:start">${wrapV(t.personal)}${t.unverified ? pill('unverified') : '<span></span>'}</span>`,
    ])
  contacts.push(['phone', wrapV(t.phone)], ['telegram', wrapV(t.tg)])
  out.push(section('contacts', contacts, key, V.self ? 'change' : ''))
  if (V.f.salary || V.f.share || V.f.pay) {
    const rows = []
    if (V.f.salary) rows.push(['salary', `<span class="num" data-fixture>${t.salary}</span>`])
    if (V.f.share) rows.push(['share', `<span class="num" data-fixture>${t.share}</span>`])
    if (V.f.pay) rows.push(['payMethod', c(t.pay)])
    out.push(section('money', rows, key, V.admin ? 'change' : ''))
  }
  if (t.techRoles)
    out.push(
      section(
        'work',
        [
          ['techRoles', wrapV(t.techRoles)],
          ['tech', wrapV(t.tech)],
        ],
        key,
        V.self || V.admin ? 'change' : '',
      ),
    )
  if (V.f.avail)
    out.push(
      section(
        'availability',
        [['freeFrom', `<span class="num" data-fixture>1 лютого 2027</span>`]],
        key,
        'change',
      ),
    )
  if (V.f.creds)
    out.push(
      section(
        'credentials',
        [
          [
            'project',
            `<span style="display:grid;grid-template-columns:minmax(0,1fr) 44px;column-gap:8px;align-items:center">${wrapV('Проєкт «Альфа»: GitLab')}<button type="button" class="iconbtn" aria-label="Показати пароль">${icon('eye', { size: 18 })}</button></span>`,
          ],
        ],
        key,
        V.f.credsEdit || V.admin ? 'change' : '',
      ),
    )
  if (V.f.note)
    out.push(
      section(
        'adminNote',
        [['adminNote', wrapV('Домовились про перегляд умов у березні.')]],
        key,
        'change',
      ),
    )
  const acc = []
  if (V.f.regDate) acc.push(['registered', `<span class="num" data-fixture>14 січня 2025</span>`])
  if (V.f.tos)
    acc.push(['tos', `${c('tosAccepted')} <span class="num" data-fixture>2 березня 2026</span>`])
  if (V.self) acc.push(['language', c('langUk')])
  if (acc.length) out.push(section('account', acc, key, V.self ? 'change' : ''))
  return out.join('')
}
// «Розділи»: every other tab the matrix offers, as rows that push the section page (phone, tablet).
const TAB_ICON = {
  finance: 'wallet',
  projects: 'folder-kanban',
  project: 'folder-kanban',
  team: 'users-round',
  interviews: 'messages-square',
  requisites: 'landmark',
  documents: 'file-text',
  contract: 'file-signature',
  resume: 'file-user',
  notifications: 'bell',
  board: 'kanban',
}
function sectionRows(V) {
  const items = [...V.tabs, ...(V.f.board ? ['board'] : [])]
  const row = (k) =>
    `<a class="lrow" href="#" style="--inset:52px;min-height:52px"><span style="color:var(--muted-fg);flex:none;display:grid">${icon(TAB_ICON[k], { size: 20 })}</span><div class="grow t-body">${c(k)}</div>${icon('chevron-right', { size: 18, cls: 'chev' })}</a>`
  return `<section aria-labelledby="s-sections" style="margin-top:24px">${sectionHead('s-sections', 'sections', '')}<nav aria-labelledby="s-sections" class="group">${items.map(row).join('')}</nav></section>`
}
// Desktop: the same sections as a vertical list in a fixed 200 px track; «Огляд» first.
function sideNav(V, on = 'overview') {
  const items = ['overview', ...V.tabs, ...(V.f.board ? ['board'] : [])]
  const it = (k) => {
    const sel = k === on
    return `<a href="#" ${sel ? 'aria-current="page"' : ''} class="row" style="gap:10px;min-height:40px;padding:0 12px;border-radius:8px;text-decoration:none;color:${sel ? 'var(--fg)' : 'var(--muted-fg)'};${sel ? 'background:var(--raised);font-weight:600' : ''}"><span style="display:grid;${sel ? 'color:var(--primary)' : ''}">${icon(k === 'overview' ? 'user-round' : TAB_ICON[k], { size: 18 })}</span><span class="t-sub" style="color:inherit">${c(k)}</span></a>`
  }
  return `<nav aria-label="Розділи профілю" data-sidenav class="col" style="gap:2px;position:sticky;top:0">${items.map(it).join('')}</nav>`
}

// ---------- Section pages (one per tab; drawn for one viewer that sees it) ----------
const tableRow = (cells, tracks, head = false) =>
  `<div class="row" data-trow style="display:grid;grid-template-columns:${tracks};column-gap:16px;align-items:start;padding:12px 16px;${head ? 'border-bottom:1px solid var(--separator)' : 'border-top:1px solid var(--separator)'}">${cells.join('')}</div>`
function sectionBody(kind, V, w) {
  const key = isPhone(w) ? 0 : KEY.pane
  const narrow = isPhone(w)
  if (kind === 'finance') {
    const rows = [
      ['1 грудня 2026', 'typePayout', '1 500,00 USD', 'statusPending', '', 'Проєкт «Альфа»'],
      ['5 листопада 2026', 'typePayout', '1 450,00 USD', 'statusPaid', 'ok', 'Проєкт «Альфа»'],
      [
        '5 жовтня 2026',
        'typePayout',
        '1 380,00 USD',
        'statusPaid',
        'ok',
        'Проєкт «Бета», підтримка мобільного застосунку',
      ],
    ]
    const total = `<div class="col" style="gap:4px"><div class="t-foot muted">${c('paidTotal')}</div><div class="num" data-fixture style="font-size:28px;line-height:34px;font-weight:700">17 640,00 USD</div></div>`
    const chip = (k) =>
      `<button type="button" class="btn secondary" aria-haspopup="listbox" style="min-height:44px;padding:0 12px;font-size:15px;white-space:nowrap">${c(k)}${icon('chevron-down', { size: 16 })}</button>`
    const tools = `<div data-tools style="display:grid;grid-template-columns:${narrow ? '1fr 1fr' : 'minmax(0,1fr) auto auto'};gap:8px;margin-top:24px"><label class="row" style="${narrow ? 'grid-column:1 / -1;' : ''}gap:8px;min-height:44px;padding:0 12px;border-radius:10px;background:var(--surface);border:1px solid var(--border)"><span class="muted" style="display:grid">${icon('search', { size: 18 })}</span><span class="muted t-body" data-copy="search">${strings.search[0]}</span></label>${chip('allTypes')}${chip('allStatuses')}</div>`
    const list = narrow
      ? `<div class="group" style="margin-top:24px">${rows
          .map(
            ([dt, ty, am, st, tone, pr]) =>
              `<div class="lrow" data-trow style="display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;row-gap:2px;padding:12px 16px;min-height:64px"><span class="t-body">${c(ty)}</span><span class="num t-body" data-fixture style="text-align:right;white-space:nowrap">${am}</span><span class="t-foot muted" data-fixture style="overflow-wrap:break-word">${dt}, ${pr}</span><span style="display:flex;justify-content:flex-end">${pill(st, tone)}</span></div>`,
          )
          .join('')}</div>`
      : `<div style="margin-top:24px;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${tableRow(
          ['colDate', 'colType', 'colProject', 'colAmount', 'colStatus'].map(
            (k, i) =>
              `<span class="t-foot muted" style="${i === 3 ? 'text-align:right' : ''}">${c(k)}</span>`,
          ),
          '150px 96px minmax(0,1fr) 130px 112px',
          true,
        )}${rows
          .map(([dt, ty, am, st, tone, pr]) =>
            tableRow(
              [
                `<span class="num t-sub" data-fixture>${dt}</span>`,
                `<span class="t-sub">${c(ty)}</span>`,
                `<span class="t-sub" data-fixture style="overflow-wrap:break-word">${pr}</span>`,
                `<span class="num t-sub" data-fixture style="text-align:right;white-space:nowrap">${am}</span>`,
                `<span>${pill(st, tone)}</span>`,
              ],
              '150px 96px minmax(0,1fr) 130px 112px',
            ),
          )
          .join('')}</div>`
    return total + tools + list.replace('margin-top:24px', 'margin-top:16px')
  }
  if (kind === 'projects') {
    const r = (name, st, tone) =>
      `<div class="lrow" data-trow style="display:grid;grid-template-columns:minmax(0,1fr) 96px;column-gap:12px;align-items:center;padding:12px 16px;min-height:52px"><span class="t-body" data-fixture style="overflow-wrap:anywhere">${name}</span><span style="display:flex;justify-content:flex-end">${pill(st, tone)}</span></div>`
    return `<section style="margin-top:0">${sectionHead('p-a', 'active', '')}<div class="group">${r('Проєкт «Альфа»', 'pillActive', 'ok')}${r('Проєкт «Бета», підтримка мобільного застосунку', 'pillActive', 'ok')}</div></section><section style="margin-top:24px">${sectionHead('p-h', 'history', '')}<div class="group">${r('Проєкт «Гамма»', 'pillArchived', '')}</div></section>`
  }
  if (kind === 'team') {
    const m = [
      ['ОК', 'Олексій Коваленко', 'roleSenior'],
      ['ОБ', 'Оксана Бойко', 'roleHr'],
      ['ІС', 'Ігор Сидоренко', 'roleJunior'],
    ]
    return `<div class="group">${m
      .map(
        ([i, n, r]) =>
          `<a class="lrow" href="#" data-trow style="display:grid;grid-template-columns:40px minmax(0,1fr) 18px;column-gap:12px;align-items:center;padding:8px 16px;min-height:56px;text-decoration:none;color:inherit">${avatar(i, 40)}<span class="col" style="gap:2px;min-width:0"><span class="t-body" data-fixture>${n}</span><span class="t-foot muted">${c(r)}</span></span>${icon('chevron-right', { size: 18, cls: 'chev' })}</a>`,
      )
      .join('')}</div>`
  }
  if (kind === 'requisites')
    return section(
      'requisites',
      [
        ['payMethod', c('fop')],
        ['recipient', wrapV('ФОП Сидоренко Ігор Петрович')],
        ['taxId', `<span class="num" data-fixture>0000000000</span>`],
        ['bank', wrapV('Банк «Приклад»')],
      ],
      key,
      'change',
    ).replace('margin-top:24px', 'margin-top:0')
  if (kind === 'documents')
    return `<div role="status" class="col" style="gap:12px;align-items:flex-start;padding:16px 0"><span style="width:44px;height:44px;border-radius:12px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:var(--muted-fg)">${icon('file-text', { size: 22 })}</span><div class="t-sub">${c('docsEmpty')}</div><button type="button" class="btn secondary" style="min-height:44px">${icon('plus', { size: 18 })}${c('docAdd')}</button></div>`
  if (kind === 'contract')
    return `${section(
      'contract',
      [
        ['contractStatus', pill('signed', 'ok')],
        ['template', wrapV('Контракт джуніора, версія 3')],
      ],
      key,
    ).replace(
      'margin-top:24px',
      'margin-top:0',
    )}<div style="margin-top:16px"><button type="button" class="btn secondary" style="min-height:44px">${icon('file-signature', { size: 18 })}${c('contractOpen')}</button></div>`
  if (kind === 'resume')
    return `${section(
      'resume',
      [
        ['resumeVersion', `<span class="num" data-fixture>4</span>`],
        ['sourceFile', wrapV('kovalenko-cv-2026.pdf')],
      ],
      key,
      'replaceFile',
    ).replace(
      'margin-top:24px',
      'margin-top:0',
    )}<div style="margin-top:16px"><button type="button" class="btn secondary" style="min-height:44px">${icon('file-user', { size: 18 })}${c('resumeOpen')}</button></div>`
  if (kind === 'notifications') {
    const tg = (k, on) =>
      `<div class="lrow" data-trow style="display:grid;grid-template-columns:minmax(0,1fr) 52px;column-gap:12px;align-items:center;padding:8px 16px;min-height:52px"><span class="t-body">${c(k)}</span><button type="button" role="switch" aria-checked="${on}" aria-label="${strings[k][0]}" style="appearance:none;border:0;width:52px;height:44px;background:none;padding:6px 0;cursor:pointer"><span style="display:block;width:52px;height:32px;border-radius:16px;background:${on ? 'var(--primary)' : 'var(--secondary)'};position:relative"><i style="position:absolute;top:3px;${on ? 'right:3px' : 'left:3px'};width:26px;height:26px;border-radius:13px;background:${on ? 'var(--primary-fg)' : 'var(--fg)'}"></i></span></button></div>`
    return `<div class="t-foot muted" style="margin-bottom:12px">${c('notifyHelp')}</div><div class="group">${tg('channelEmail', true)}${tg('channelTg', false)}</div>`
  }
  return ''
}

// ---------- Page assembly per device class ----------
const ACTIVE = { ADMIN: '/users', HR: '/team' }
function railActive(V) {
  return V.self ? '/profile' : ACTIVE[V.viewer]
}
const moreBtn = (size = 44) =>
  `<button type="button" class="iconbtn" aria-label="Інші дії" aria-haspopup="menu" style="width:${size}px;height:${size}px">${icon('ellipsis', { size: 22 })}</button>`

/** One screen. `content`: page body html (no chrome). `sectionTitle`: a pushed section page (back + its title). */
function screen({ w, h, V, content, sectionTitle = '', overlay = '', banner = '', wideMain }) {
  if (isPhone(w)) {
    const title = sectionTitle ? strings[sectionTitle][0] : strings.title[0]
    const tt = `<span data-copy="${sectionTitle || 'title'}">${title}</span>`
    const bar = topBar({
      back: true,
      title: sectionTitle ? `<h1 style="font:inherit;margin:0;display:inline">${tt}</h1>` : tt,
      bell: false,
      search: false,
      trailing: V.admin && !sectionTitle ? moreBtn() : '',
    })
    const inner = `${bar}${banner ? `<div style="padding-top:4px">${banner}</div>` : ''}<div class="content dtl" data-screen style="padding:8px 16px 24px">${content}<div style="height:${TABBAR_H + safeBottom(w) + 24}px"></div></div>${tabBar(V.viewer, V.self ? 'more' : ACTIVE[V.viewer], { w })}`
    return phone({ w, h, inner, overlay })
  }
  if (!isWide(w)) {
    // Tablet: one pane on the rail; the pane header is the detail header (title left, actions right, 56 px).
    const title = sectionTitle ? strings[sectionTitle][0] : strings.title[0]
    const head = `<div class="row" data-panehead style="height:56px;padding:0 12px 0 ${sectionTitle ? 8 : 24}px;gap:8px;border-bottom:1px solid var(--border);flex:none">${sectionTitle ? `<button type="button" class="iconbtn" aria-label="Назад">${icon('chevron-left', { size: 24 })}</button>` : ''}<${sectionTitle ? 'h1' : 'div'} class="grow t-head" style="margin:0" data-copy="${sectionTitle || 'title'}">${title}</${sectionTitle ? 'h1' : 'div'}>${V.admin && !sectionTitle ? moreBtn() : ''}</div>`
    const pane = `<section style="width:360px;flex:none;display:flex;flex-direction:column;background:var(--bg);min-width:0;position:relative" aria-label="${strings.title[0]}">${head}${banner ? `<div style="padding-top:8px">${banner}</div>` : ''}<div data-screen style="flex:1;min-height:0;overflow:hidden;padding:20px 24px 24px">${content}</div></section>`
    return tablet({ w, h, role: V.viewer, active: railActive(V), list: pane, overlay })
  }
  const t = P[V.target]
  const crumb = V.self
    ? [strings.title[0], t.name]
    : [V.viewer === 'ADMIN' ? 'Користувачі' : 'Команда', t.name]
  let html = desktop({
    w,
    h,
    role: V.viewer,
    active: railActive(V),
    crumb,
    content: `${banner}<div data-screen class="grow" style="min-height:0;overflow:hidden">${wideMain ?? content}</div>`,
    overlay,
  })
  // The page header keeps its geometry; its trailing action is the profile's (an admin's «Інші дії»), not a create.
  html = html.replace(
    /<span class="btn primary"[^]*?C<\/span><\/span>(?=<\/header>)/,
    V.admin ? moreBtn(36).replace('<button', '<button data-hit="36"') : '',
  )
  return html
}

// Desktop body: identity on top, then [200 px section list | content capped at 720 px], one grid.
function wideBody(V, w, inner, on = 'overview') {
  return `<div class="col" style="gap:24px">${identity(V, w)}<div style="display:grid;grid-template-columns:200px minmax(0,720px);column-gap:40px;align-items:start">${sideNav(V, on)}<div data-content style="min-width:0">${inner}</div></div></div>`
}

function overview(V, w) {
  const key = isPhone(w) ? 0 : KEY.pane
  const body = `${banners(V, key)}${overviewSections(V, key)}`
  if (isWide(w))
    return {
      wideMain: wideBody(V, w, body.replace('margin-top:24px', 'margin-top:0')),
      content: '',
    }
  return { content: `${identity(V, w)}${body}${sectionRows(V)}` }
}

// ---------- Overlays ----------
const SR =
  'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'
function floatPos(w) {
  return isPhone(w)
    ? `left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16}px`
    : `right:24px;bottom:${isWide(w) ? 24 : 40}px;width:380px`
}
function snackbar(w) {
  return `<div data-ov class="toast" role="status" data-snackbar="6000" style="position:absolute;${floatPos(w)};z-index:44;min-height:56px;overflow:hidden;display:flex;align-items:center;gap:12px;padding:0 8px 0 14px"><span style="color:var(--positive);display:grid">${icon('circle-check', { size: 20 })}</span><span class="grow t-sub">${c('savedPhone')}</span><button type="button" class="btn ghost" style="color:var(--primary);min-height:44px;padding:0 10px;font-size:15px">${c('undo')}</button><i style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary);opacity:0.7"></i></div>`
}
// The upload pill (foundation §11 pill geometry): one button, icon + title + muted meta, accent action last.
function uploadPill(w, kind) {
  const failed = kind === 'failed'
  const title = failed ? 'uploadFailed' : kind === 'avatar' ? 'avatarUploading' : 'resumeUploading'
  const tone = failed ? '0.42 0.12 22' : '0.34 0.05 85'
  const ic = failed
    ? `<span style="color:var(--destructive);display:grid">${icon('circle-alert', { size: 24 })}</span>`
    : `<span style="color:var(--primary);display:grid">${icon('loader-circle', { size: 24 })}</span>`
  const meta = failed ? c('uploadFailedHelp') : `<span class="num" data-fixture>62%</span>`
  const act = failed
    ? `<button type="button" class="btn ghost" style="color:var(--primary);min-height:44px;padding:0 10px;font-size:15px">${c('uploadRetry')}</button>`
    : ''
  const bar = failed
    ? ''
    : `<i aria-hidden="true" style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary)"></i>`
  return `<div data-ov data-float role="status" class="row" style="position:absolute;${floatPos(w)};z-index:44;height:56px;border-radius:16px;background:oklch(0.2 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);gap:10px;padding:0 6px 0 10px;border:1px solid oklch(${tone});overflow:hidden">${ic}<span class="grow col" style="gap:1px;min-width:0"><span style="font-size:13px;font-weight:600">${c(title)}</span><span class="t-cap muted">${meta}</span></span>${act}${bar}</div>`
}
function avatarSheet(w) {
  const t = P.ADMIN
  const body = `<div class="col" style="gap:20px"><h2 id="av-t" class="t-head" style="margin:0">${c('avatarTitle')}</h2><div style="display:grid;grid-template-columns:72px minmax(0,1fr);column-gap:16px;align-items:center">${avatar(t.ini, 72)}<span class="t-foot muted">${c('avatarHint')}</span></div><div class="col" style="gap:8px"><button type="button" class="btn primary" style="width:100%;min-height:50px">${icon('image-up', { size: 18 })}${c('avatarPick')}</button><button type="button" class="btn secondary" style="width:100%;min-height:50px">${c('avatarReset')}</button><button type="button" class="btn ghost" style="width:100%;min-height:50px">${c('cancel')}</button></div></div>`
  return isPhone(w)
    ? `<div data-ov><div class="scrim" style="z-index:70"></div><div role="dialog" aria-modal="true" aria-labelledby="av-t" style="position:absolute;left:0;right:0;bottom:0;z-index:75;background:var(--popover);border-radius:16px 16px 0 0;border-top:1px solid var(--border);padding:12px 16px ${16 + safeBottom(w)}px"><div aria-hidden="true" style="width:36px;height:5px;border-radius:3px;background:var(--secondary);margin:0 auto 16px"></div>${body}</div></div>`
    : `<div data-ov><div class="scrim" style="z-index:80"></div><div role="dialog" aria-modal="true" aria-labelledby="av-t" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:400px;z-index:90;background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px;box-shadow:0 30px 80px oklch(0 0 0 / 0.7);padding:24px">${body}</div></div>`
}
function confirm(w, kind) {
  const opt =
    kind === 'salary'
      ? {
          title: strings.salary[0],
          date: P.JUNIOR.name,
          was: '1 200,00 USD',
          next: '1 350,00 USD',
          diff: '+150,00 USD',
        }
      : {
          title: strings.requisites[0],
          date: P.JUNIOR.name,
          was: 'Банк «Приклад»',
          next: 'Банк «Зразок»',
          diff: '',
        }
  let html = moneyEditConfirm(w, { ...opt, wide: !isPhone(w), touch: touch(w) })
  if (kind !== 'salary')
    html = html
      .replace('Змінити суму?', 'Змінити реквізити?')
      .replace('white-space:nowrap;font-variant', 'overflow-wrap:anywhere;font-variant')
  return `<div data-ov data-foundation>${html}</div>`
}

// ---------- States ----------
function skeleton(w) {
  const key = isPhone(w) ? 0 : KEY.pane
  const sk = (wd, hh = 12) =>
    `<span class="sk" style="display:block;width:${wd};height:${hh}px;border-radius:4px"></span>`
  const size = isWide(w) ? 64 : 56
  const id = `<div data-identity style="display:grid;grid-template-columns:${size}px minmax(0,1fr);column-gap:16px;align-items:center"><span class="sk" style="width:${size}px;height:${size}px;border-radius:${size / 2}px"></span><div class="col" style="gap:8px"><h1 style="margin:0;height:28px;display:flex;align-items:center">${sk('180px', 20)}</h1>${sk('72px')}</div></div>`
  const sec = (n) =>
    `<section style="margin-top:24px"><div style="height:16px;margin-bottom:16px">${sk('64px', 10)}</div><div data-keytrack class="${key ? '' : 'group'}" style="${key ? 'border-top:1px solid var(--separator)' : ''}">${Array.from({ length: n }, () => (key ? `<div style="display:grid;grid-template-columns:${key}px minmax(0,1fr);column-gap:16px;padding:16px 0">${sk('80px')}${sk('60%')}</div>` : `<div style="display:grid;row-gap:8px;padding:14px 16px">${sk('72px', 10)}${sk('60%')}</div>`)).join('')}</div></section>`
  const body = `${sec(4)}${sec(3)}`
  const content = `<div role="status" aria-busy="true"><span data-copy="loading" style="${SR}">${strings.loading[0]}</span>${isWide(w) ? '' : id + body}</div>`
  return isWide(w)
    ? {
        wideMain: `<div role="status" aria-busy="true"><span data-copy="loading" style="${SR}">${strings.loading[0]}</span><div class="col" style="gap:24px">${id}<div style="display:grid;grid-template-columns:200px minmax(0,720px);column-gap:40px"><div class="col" style="gap:14px;padding:12px">${Array.from({ length: 6 }, () => sk('120px')).join('')}</div><div>${body.replace('margin-top:24px', 'margin-top:0')}</div></div></div></div>`,
      }
    : { content }
}
function notice(ic, tone, title, help, action) {
  return `<div role="alert" class="col" style="gap:8px;align-items:flex-start;padding:8px 0;max-width:520px"><span style="width:44px;height:44px;border-radius:12px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 22 })}</span><h1 class="t-head" style="margin:8px 0 0">${c(title)}</h1><div class="t-sub muted">${c(help)}</div><div style="margin-top:8px">${action}</div></div>`
}

// ---------- The frame matrix ----------
const SECTION_FRAMES = {
  finance: 'admin-senior',
  projects: 'admin-senior',
  team: 'hr-senior',
  requisites: 'self-salaried',
  documents: 'admin-senior',
  contract: 'admin-junior',
  resume: 'hr-senior',
  notifications: 'self-admin',
}
const heightOf = (w, tall) =>
  isPhone(w)
    ? tall
      ? 1960
      : w <= 320
        ? 568
        : 812
    : isWide(w)
      ? tall
        ? 1180
        : 900
      : tall
        ? 1700
        : 1024

function frame(name, w, opts) {
  const { v, build, tall = false, forbid = [], require = [] } = opts
  const V = VARIANTS[v]
  const h = heightOf(w, tall)
  const body = screen({ w, h, V, ...build(V, w, h) })
  return {
    name: `${name}-${w}`,
    base: name,
    width: w,
    height: h,
    lang: 'uk',
    variant: v,
    forbid,
    require,
    html: page(body, { width: w }),
  }
}

export function frames() {
  const out = []
  for (const w of widths) {
    for (const v of Object.keys(VARIANTS))
      out.push(
        frame(`view-${v}`, w, {
          v,
          tall: true,
          build: (V) => overview(V, w),
          forbid: forbidden(v),
        }),
      )
    out.push(
      frame('view-no-access', w, {
        v: 'hr-hr',
        build: () => {
          const n = notice(
            'lock',
            'var(--muted-fg)',
            'noAccess',
            'noAccessHelp',
            `<button type="button" class="btn secondary" style="min-height:44px">${c('home')}</button>`,
          )
          return isWide(w) ? { wideMain: n } : { content: n }
        },
        forbid: [...MONEY_KEYS, 'contacts', 'adminNote', 'credentials'],
      }),
    )
    for (const [kind, v] of Object.entries(SECTION_FRAMES)) {
      const tabKey = kind === 'projects' && VARIANTS[v].target === 'JUNIOR' ? 'project' : kind
      out.push(
        frame(`section-${kind}`, w, {
          v,
          build: (V) =>
            isWide(w)
              ? { wideMain: wideBody(V, w, sectionBody(kind, V, w), tabKey) }
              : { content: sectionBody(kind, V, w), sectionTitle: tabKey },
          forbid: forbidden(v),
        }),
      )
    }
    // Flows
    const ov = (v) => (V) => overview(V, w)
    out.push(
      frame('edit-phone-saved', w, {
        v: 'self-salaried',
        build: (V) => ({ ...overview(V, w), overlay: snackbar(w) }),
        forbid: forbidden('self-salaried'),
      }),
    )
    out.push(
      frame('confirm-salary', w, {
        v: 'admin-junior',
        build: (V) => ({ ...overview(V, w), overlay: confirm(w, 'salary') }),
      }),
    )
    out.push(
      frame('confirm-requisites', w, {
        v: 'self-salaried',
        build: (V) => ({
          content: sectionBody('requisites', V, w),
          sectionTitle: 'requisites',
          ...(isWide(w)
            ? { wideMain: wideBody(V, w, sectionBody('requisites', V, w), 'requisites') }
            : {}),
          overlay: confirm(w, 'requisites'),
        }),
      }),
    )
    out.push(
      frame('avatar-sheet', w, {
        v: 'self-admin',
        build: (V) => ({ ...overview(V, w), overlay: avatarSheet(w) }),
      }),
    )
    out.push(
      frame('avatar-uploading', w, {
        v: 'self-admin',
        build: (V) => ({ ...overview(V, w), overlay: uploadPill(w, 'avatar') }),
      }),
    )
    out.push(
      frame('resume-uploading', w, {
        v: 'hr-senior',
        build: (V) =>
          isWide(w)
            ? {
                wideMain: wideBody(V, w, sectionBody('resume', V, w), 'resume'),
                overlay: uploadPill(w, 'resume'),
              }
            : {
                content: sectionBody('resume', V, w),
                sectionTitle: 'resume',
                overlay: uploadPill(w, 'resume'),
              },
      }),
    )
    out.push(
      frame('upload-failed', w, {
        v: 'hr-senior',
        build: (V) =>
          isWide(w)
            ? {
                wideMain: wideBody(V, w, sectionBody('resume', V, w), 'resume'),
                overlay: uploadPill(w, 'failed'),
              }
            : {
                content: sectionBody('resume', V, w),
                sectionTitle: 'resume',
                overlay: uploadPill(w, 'failed'),
              },
      }),
    )
    // States
    out.push(frame('state-loading', w, { v: 'admin-senior', build: () => skeleton(w) }))
    out.push(
      frame('state-error', w, {
        v: 'admin-senior',
        build: () => {
          const n = notice(
            'circle-alert',
            'var(--destructive)',
            'error',
            'errorHelp',
            `<button type="button" class="btn secondary" style="min-height:44px">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`,
          )
          return isWide(w) ? { wideMain: n } : { content: n }
        },
      }),
    )
    out.push(
      frame('state-offline', w, {
        v: 'self-salaried',
        tall: true,
        build: (V) => ({
          ...overview(V, w),
          banner: `<div data-foundation>${offlineBanner()}</div>`,
        }),
        forbid: forbidden('self-salaried'),
      }),
    )
    void ov
  }
  return out
}
