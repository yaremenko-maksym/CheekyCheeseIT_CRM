// Teams (redesign v2, Task 2.3): the team list (/team) and a team (/team/$teamId). One layout for both routes.
// One generator for the whole frame matrix. Built from the Foundation v2 primitives at 6b6c6dcf4: phone chrome,
// top bar, tab bar, tablet rail (one pane 640-899, list + detail from 900), desktop sidebar + side panel, the
// record-detail key track (detail.mjs KEY), the money-edit confirm (money-form.mjs), the offline banner.
// Member rows keep the users list row anatomy (users screen, PR #1392): 36 px avatar, name, role line, email line.
// Sample data is invented.
import { field, icon, page, phone, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { TABBAR_H, tabBar, topBar } from '../../../_foundation/assets/src/mobile.mjs'
import { offlineBanner } from '../../../_foundation/assets/src/mobile-overlays.mjs'
import { moneyEditConfirm } from '../../../_foundation/assets/src/money-form.mjs'
import { KEY } from '../../../_foundation/assets/src/detail.mjs'
import { tablet } from '../../../_foundation/assets/src/tablet.mjs'
import { desktop } from '../../../_foundation/assets/src/desktop.mjs'

// 960 is the two-pane tablet (list + detail from 900, shell-v2 Panes); 768 is the one-pane tablet.
export const widths = [320, 375, 768, 960, 1024, 1440]

// ---------- Strings (uk, en). Every visible string of this screen; the spec's Strings table mirrors it. ----------
export const strings = {
  title: ['Команди', 'Teams'],
  teamTitle: ['Команда', 'Team'],
  tabActive: ['Активні', 'Active'],
  tabAll: ['Усі', 'All'],
  tabArchived: ['Архів', 'Archive'],
  searchPh: ['Пошук за назвою', 'Search by name'],
  sort: ['Сортування', 'Sort'],
  createSenior: ['Створити сеньйора', 'Create senior'],
  colTeam: ['Команда', 'Team'],
  colType: ['Тип', 'Type'],
  colLead: ['Сеньйор або дроп', 'Senior or drop'],
  colHr: ['HR', 'HR'],
  colMembers: ['Учасники', 'Members'],
  colProjects: ['Проєкти', 'Projects'],
  colStatus: ['Статус', 'Status'],
  leadSenior: ['Сеньйор:', 'Senior:'],
  leadDrop: ['Дроп:', 'Drop:'],
  hrLabel: ['HR:', 'HR:'],
  noSenior: ['Сеньйора не призначено', 'No senior assigned'],
  noHr: ['HR не призначено', 'No HR assigned'],
  pillDrop: ['Дроп', 'Drop'],
  pillSenior: ['Сеньйор', 'Senior'],
  pillArchived: ['В архіві', 'Archived'],
  pillActive: ['Активна', 'Active'],
  typeSenior: ['Команда сеньйора', 'Senior team'],
  typeDrop: ['Команда дропа', 'Drop team'],
  about: ['Про команду', 'About the team'],
  kSenior: ['Сеньйор', 'Senior'],
  kDrop: ['Дроп', 'Drop'],
  kHr: ['HR', 'HR'],
  kCreated: ['Створено', 'Created'],
  kChat: ['Telegram-чат', 'Telegram chat'],
  kStatus: ['Статус', 'Status'],
  kNotes: ['Нотатки', 'Notes'],
  openChat: ['Відкрити чат', 'Open chat'],
  members: ['Учасники', 'Members'],
  projects: ['Активні проєкти', 'Active projects'],
  juniorSet: ['Джуніора призначено', 'Junior assigned'],
  juniorNone: ['Джуніора не призначено', 'No junior assigned'],
  noProjects: ['Немає активних проєктів', 'No active projects'],
  online: ['Онлайн', 'Online'],
  presenceHead: ['Активність', 'Activity'],
  roleSenior: ['Сеньйор', 'Senior'],
  roleJunior: ['Джуніор', 'Junior'],
  roleHr: ['HR', 'HR'],
  roleDrop: ['Дроп', 'Drop'],
  roleAdmin: ['Адміністратор', 'Admin'],
  you: ['Ви', 'You'],
  addMember: ['Додати учасника', 'Add member'],
  edit: ['Редагувати', 'Edit'],
  moreActions: ['Інші дії', 'More actions'],
  rotateSenior: ['Змінити сеньйора', 'Change senior'],
  assignSenior: ['Призначити сеньйора', 'Assign senior'],
  archive: ['Архівувати', 'Archive'],
  unarchive: ['Відновити з архіву', 'Restore from archive'],
  removeMember: ['Виключити з команди', 'Remove from team'],
  readOnly: ['Лише перегляд', 'View only'],
  selectHint: ['Оберіть команду зі списку', 'Choose a team from the list'],
  // States
  loading: ['Завантажуємо команди', 'Loading teams'],
  loadingTeam: ['Завантажуємо команду', 'Loading the team'],
  emptyTitle: ['Команд поки немає', 'No teams yet'],
  emptyHr: [
    'Створіть сеньйора, і команда з’явиться тут.',
    'Create a senior and the team will appear here.',
  ],
  emptyAdmin: [
    'Команда з’являється, коли в систему додають сеньйора.',
    'A team appears when a senior is added.',
  ],
  noResults: ['Нічого не знайдено', 'Nothing found'],
  noResultsHelp: ['Змініть запит або скиньте фільтр.', 'Change the search or reset the filter.'],
  reset: ['Скинути', 'Reset'],
  archiveEmpty: ['В архіві немає команд', 'No archived teams'],
  error: ['Не вдалося завантажити команди', 'Could not load teams'],
  errorHelp: ['Перевірте з’єднання і спробуйте ще раз.', 'Check your connection and try again.'],
  retry: ['Спробувати ще раз', 'Try again'],
  notFound: ['Команду не знайдено', 'Team not found'],
  notFoundHelp: [
    'Можливо, її архівували або у вас немає доступу.',
    'It may be archived, or you have no access to it.',
  ],
  toList: ['До списку команд', 'Back to teams'],
  // Edit team
  editTitle: ['Редагувати команду', 'Edit team'],
  fName: ['Назва', 'Name'],
  fChat: ['Посилання на Telegram-чат', 'Telegram chat link'],
  fChatHint: ['Починається з https://t.me/', 'Starts with https://t.me/'],
  fNotes: ['Нотатки', 'Notes'],
  optional: ['(необов’язково)', '(optional)'],
  fShare: ['Частка сеньйора в команді', 'Senior share in this team'],
  fShareHint: [
    'Порожньо: діє частка з профілю сеньйора',
    'Empty: the share from the senior profile applies',
  ],
  save: ['Зберегти', 'Save'],
  cancel: ['Скасувати', 'Cancel'],
  savedTeam: ['Зміни збережено', 'Changes saved'],
  undo: ['Скасувати', 'Undo'],
  removed: ['Учасника виключено', 'Member removed'],
  // Add member
  addTitle: ['Додати учасника', 'Add member'],
  addHelp: ['Оберіть, кого додати до команди.', 'Choose who to add to the team.'],
  addSearch: ['Ім’я або email', 'Name or email'],
  hasSenior: ['У команді вже є сеньйор', 'The team already has a senior'],
  addCount: ['Додати: 2', 'Add: 2'],
  // Rotate senior
  rotateHelp: [
    'Поточного сеньйора буде знято з команди. Дроп та інші учасники залишаються.',
    'The current senior leaves the team. The drop and other members stay.',
  ],
  newSenior: ['Новий сеньйор', 'New senior'],
  was: ['Було', 'Before'],
  next: ['Стане', 'After'],
  rotateDo: ['Змінити', 'Change'],
  // Archive
  archiveTitle: ['Архівувати команду?', 'Archive the team?'],
  archiveImpact: ['Що зміниться', 'What changes'],
  impactMembers: ['Учасники втратять доступ', 'Members lose access'],
  impactProjects: ['Активні проєкти', 'Active projects'],
  archiveDo: ['Архівувати', 'Archive'],
  // HR create senior
  csTitle: ['Створити сеньйора', 'Create senior'],
  csHelp: [
    'Буде створено акаунт сеньйора і команду, де ви HR.',
    'This creates a senior account and a team where you are the HR.',
  ],
  csName: ['Ім’я та прізвище', 'Full name'],
  csEmail: ['Робоча пошта', 'Work email'],
  csPhone: ['Телефон', 'Phone'],
  csShare: ['Частка сеньйора, %', 'Senior share, %'],
  csDo: ['Створити', 'Create'],
}

// ---------- People and teams (invented). Exactly two company partners: the two admins. ----------
const P = {
  ADMIN: { i: 'ВК', name: 'Віктор Кравець', role: 'ADMIN' },
  HR: {
    i: 'ОБ',
    name: 'Оксана Бойко',
    role: 'HR',
    mail: 'oksana.boiko@cheekycheese.example',
    seen: 'online',
  },
  HR2: {
    i: 'ТМ',
    name: 'Тарас Мельничук',
    role: 'HR',
    mail: 'taras.melnychuk@cheekycheese.example',
    seen: 'Учора',
  },
  SENIOR: {
    i: 'ОК',
    name: 'Олексій Коваленко',
    role: 'SENIOR',
    mail: 'oleksii.kovalenko@cheekycheese.example',
    seen: 'online',
  },
  SENIOR2: {
    i: 'ЮГ',
    name: 'Юлія Гнатюк',
    role: 'SENIOR',
    mail: 'yuliia.hnatiuk@cheekycheese.example',
    seen: '2 год тому',
  },
  SENIOR3: {
    i: 'МБ',
    name: 'Максим Бондар',
    role: 'SENIOR',
    mail: 'maksym.bondar@cheekycheese.example',
    seen: '12 листопада',
  },
  SENIOR4: {
    i: 'РШ',
    name: 'Роман Шевчук',
    role: 'SENIOR',
    mail: 'roman.shevchuk@cheekycheese.example',
    seen: '3 вересня',
  },
  JUNIOR: {
    i: 'ІС',
    name: 'Ігор Сидоренко',
    role: 'JUNIOR',
    mail: 'ihor.sydorenko@cheekycheese.example',
    seen: '25 хв тому',
  },
  JUNIOR2: {
    i: 'СТ',
    name: 'Софія Ткаченко-Вербицька',
    role: 'JUNIOR',
    mail: 'sofiia.tkachenko-verbytska@cheekycheese.example',
    seen: '4 дні тому',
  },
  DROP: {
    i: 'ДМ',
    name: 'Денис Мороз',
    role: 'DROP',
    mail: 'denys.moroz@cheekycheese.example',
    seen: 'online',
  },
}
const T = {
  alfa: {
    name: 'Альфа',
    type: 'SENIOR',
    lead: 'SENIOR',
    hr: ['HR'],
    members: ['SENIOR', 'HR', 'JUNIOR', 'JUNIOR2'],
    projects: 2,
    created: '14 січня 2025',
    chat: true,
    notes: 'Щопонеділка синк о 10:00.',
  },
  beta: {
    name: 'Бета',
    type: 'DROP',
    lead: 'DROP',
    senior: 'SENIOR2',
    hr: ['HR', 'HR2'],
    members: ['DROP', 'SENIOR2', 'HR', 'HR2'],
    projects: 1,
    created: '3 березня 2026',
    chat: true,
  },
  gamma: {
    name: 'Гамма, підтримка мобільного застосунку та внутрішніх сервісів',
    type: 'SENIOR',
    lead: 'SENIOR3',
    hr: ['HR2'],
    members: ['SENIOR3', 'HR2'],
    projects: 0,
    created: '20 травня 2026',
    chat: false,
  },
  delta: {
    name: 'Дельта',
    type: 'SENIOR',
    lead: 'SENIOR4',
    hr: ['HR'],
    members: ['SENIOR4', 'HR'],
    projects: 0,
    created: '2 лютого 2025',
    chat: false,
    archived: true,
  },
}
const ACTIVE_LIST = ['alfa', 'beta', 'gamma']
const ALL_LIST = ['alfa', 'beta', 'delta', 'gamma']

// ---------- The viewer matrix (from team-access / teams.service findAll + mapTeam and the web route). ----------
// list: which teams the list shows. tabs: ADMIN only. manage: add member + edit (ADMIN, HR of the team).
// archive: ADMIN only. rotate: drop team + manage. hideJuniors: SENIOR viewer (mapTeam drops junior rows).
// links: member names open the profile (a DROP viewer has no profile access, names are plain text).
// back: the detail has a way back to the list (SENIOR and DROP land on their one team, no list behind it).
export const VARIANTS = {
  admin: {
    viewer: 'ADMIN',
    list: ACTIVE_LIST,
    tabs: true,
    manage: true,
    archive: true,
    links: true,
    back: true,
  },
  hr: {
    viewer: 'HR',
    self: 'HR',
    list: ['alfa', 'beta'],
    create: true,
    manage: true,
    links: true,
    back: true,
  },
  senior: {
    viewer: 'SENIOR',
    self: 'SENIOR',
    list: ['alfa'],
    hideJuniors: true,
    links: true,
    back: false,
  },
  drop: { viewer: 'DROP', self: 'DROP', list: ['beta'], links: false, back: false },
}
// Keys that must never render for a viewer (the masking assert).
export function forbidden(v, team = 'alfa') {
  const V = VARIANTS[v]
  const out = []
  if (!V.tabs) out.push('tabActive', 'tabAll', 'tabArchived')
  if (!V.create) out.push('createSenior')
  if (!V.manage) out.push('addMember', 'edit', 'removeMember', 'rotateSenior', 'assignSenior')
  if (!V.archive) out.push('archive', 'unarchive')
  if (V.hideJuniors) out.push('roleJunior')
  if (V.manage) out.push('readOnly')
  if (T[team].type !== 'DROP') out.push('rotateSenior', 'kDrop', 'typeDrop')
  return [...new Set(out)]
}

// ---------- Small helpers ----------
const c = (k, extra = '') => `<span data-copy="${k}"${extra}>${strings[k][0]}</span>`
const d = (v, extra = '') => `<span data-fixture${extra}>${v}</span>`
const isPhone = (w) => w < 640
const isWide = (w) => w >= 1024
const twoPane = (w) => w >= 900 && w < 1024
const SR =
  'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'
const ROLE_KEY = {
  ADMIN: 'roleAdmin',
  SENIOR: 'roleSenior',
  JUNIOR: 'roleJunior',
  HR: 'roleHr',
  DROP: 'roleDrop',
}
const avatar = (ini, size = 36, square = false, muted = false) =>
  `<span data-fixture aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:${square ? 10 : size / 2}px;background:${muted ? 'var(--surface)' : 'var(--yellow-subtle)'};color:${muted ? 'var(--muted-fg)' : 'var(--primary)'};display:grid;place-items:center;font-size:${Math.round(size * 0.36)}px;font-weight:700;flex:none">${ini}</span>`
const pill = (k, tone = '') =>
  `<span class="pill ${tone}" style="height:24px;padding:0 8px;border-radius:6px;font-size:13px;white-space:nowrap">${c(k)}</span>`
const teamIni = (t) => t.name.slice(0, 2).toUpperCase()
const moreBtn = (label, size = 44, hit = 0) =>
  `<button type="button" class="iconbtn" aria-label="${label}" aria-haspopup="menu"${hit ? ` data-hit="${hit}"` : ''} style="width:${size}px;height:${size}px">${icon('ellipsis', { size: 20 })}</button>`
const plural = (n, [one, few, many]) =>
  `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`
const membersCount = (t) =>
  d(plural(t.members.length, ['учасник', 'учасники', 'учасників']), ' class="num"')

/**
 * Presence: one fixed track on line 1 of every member row (never a dot on its own, never a line under the name).
 * «Онлайн» = a 8 px `--positive` dot + the word; otherwise the last activity as words («25 хв тому», «Учора»,
 * «12 листопада»). The accessible name says «Активність: …». The track is right-aligned on its end edge.
 */
function presence(x) {
  const on = x.seen === 'online'
  const inner = on
    ? `<span class="row" style="gap:6px;justify-content:flex-end"><i aria-hidden="true" style="width:8px;height:8px;border-radius:4px;background:var(--positive);flex:none"></i>${c('online', ' style="color:var(--fg)"')}</span>`
    : d(x.seen, ' class="num"')
  return `<span data-track="presence" data-edge="end" class="t-foot muted" style="text-align:right;white-space:nowrap;line-height:24px">${inner}</span>`
}

/**
 * Member row: the users list row anatomy (avatar 36, name, role on its own line, email) plus the presence track.
 * Tracks: 36 | name (flexible, wraps, never cut) | presence 104 | [actions 48 on >= 640 when the viewer manages].
 * Every row of one list carries the same children, so every value sits on the same x (measure: data-trow).
 */
const PRESENCE_W = 104
function memberRow(key, V, { trigger = false, self = false, lastHr = false } = {}) {
  const x = P[key]
  const tag = V.links ? 'a' : 'div'
  const label = `${x.name}, ${strings[ROLE_KEY[x.role]][0]}, ${strings.presenceHead[0]}: ${x.seen === 'online' ? strings.online[0] : x.seen}`
  const you = self
    ? `<span class="pill y" style="height:20px;font-size:11px;font-weight:600;padding:0 6px;margin-left:6px;vertical-align:2px">${c('you')}</span>`
    : ''
  // teams MembersCard canRemove, unchanged: never the senior or a junior, never the last HR; HR only removes itself.
  const removable =
    trigger &&
    V.manage &&
    x.role !== 'SENIOR' &&
    x.role !== 'JUNIOR' &&
    !(x.role === 'HR' && lastHr) &&
    (V.viewer === 'ADMIN' || self)
  const slot = trigger
    ? removable
      ? `<button type="button" class="iconbtn" aria-label="${strings.moreActions[0]}: ${x.name}" aria-haspopup="menu" style="width:44px;height:44px;margin:10px 4px 0 0;flex:none">${icon('ellipsis', { size: 20 })}</button>`
      : '<span aria-hidden="true" style="width:48px;flex:none"></span>'
    : ''
  // The whole row is the link (users anatomy, R2-30); «⋯» is a sibling in a reserved 48 px slot, never nested.
  const tracks = `36px minmax(0,1fr) ${PRESENCE_W}px`
  return `<div class="lrow" data-trow style="display:flex;align-items:stretch;padding:0;gap:0;--inset:60px"><${tag}${tag === 'a' ? ' href="#"' : ''} aria-label="${label}" style="flex:1;min-width:0;display:grid;grid-template-columns:${tracks};column-gap:8px;align-items:start;padding:12px ${trigger ? 4 : 16}px 12px 16px;min-height:64px;color:inherit;text-decoration:none"><span data-track="avatar" style="grid-row:span 3">${avatar(x.i, 36)}</span><span class="t-body" data-track="name" style="font-weight:500;line-height:24px;min-width:0;overflow-wrap:anywhere">${d(x.name)}${you}</span>${presence(x)}<span class="t-foot muted" data-track="role" style="grid-column:2/-1;font-weight:500">${c(ROLE_KEY[x.role])}</span><span class="t-foot muted" data-track="mail" style="grid-column:2/-1;overflow-wrap:anywhere">${d(x.mail.replace('@', '<wbr>@'))}</span></${tag}>${slot}</div>`
}

/**
 * Team list row (phone, list pane): 36 team mark | name (wraps) + lead + HR lines | 88 px end track: the type or
 * archive pill on line 1, the member count on line 2. The pill never follows the name.
 */
function teamRow(id, { selected = false } = {}) {
  const t = T[id]
  const lead = t.type === 'DROP' ? ['leadDrop', P[t.lead].name] : ['leadSenior', P[t.lead].name]
  const pl = t.archived
    ? pill('pillArchived', 'warn')
    : t.type === 'DROP'
      ? pill('pillDrop')
      : '<span></span>'
  const bg = selected ? 'var(--raised);box-shadow:inset 2px 0 0 var(--primary)' : 'var(--card)'
  return `<a class="lrow" href="#" data-trow${selected ? ' aria-current="true"' : ''} aria-label="${t.name}" style="display:grid;grid-template-columns:36px minmax(0,1fr) 88px;column-gap:8px;row-gap:2px;align-items:start;padding:12px 16px;min-height:84px;text-decoration:none;color:inherit;background:${bg};--inset:60px"><span style="grid-row:span 3">${avatar(teamIni(t), 36, true, !!t.archived)}</span><span class="t-body" data-fixture style="font-weight:600;line-height:24px;overflow-wrap:anywhere;${t.archived ? 'color:var(--muted-fg)' : ''}">${t.name}</span><span data-edge="end" style="display:flex;justify-content:flex-end">${pl}</span><span class="t-foot muted">${c(lead[0])} ${d(lead[1])}</span><span class="t-foot muted" data-edge="end" style="text-align:right;white-space:nowrap">${membersCount(t)}</span><span class="t-foot muted" style="grid-column:2/-1">${c('hrLabel')} ${d(t.hr.map((h) => P[h].name).join(', '))}</span></a>`
}

// ---------- The team detail body (one component: phone page, tablet pane, desktop panel) ----------
const PROJ = {
  alfa: [
    ['ПК', 'Портал для клієнтів', 'Приклад Логістика', 'JUNIOR'],
    ['МЗ', 'Мобільний застосунок', 'Зразок Ритейл', ''],
  ],
  beta: [['АП', 'Аналітика продажів', 'Приклад Маркет', '']],
  gamma: [],
  delta: [],
}
// Section header with its one trailing action slot (detail.mjs sectionHead): one height with or without.
const sectionHead = (id, k, act) =>
  `<div class="row" style="justify-content:space-between;align-items:baseline;gap:12px;min-height:16px;margin:0 0 16px"><h2 id="${id}" class="t-over" style="margin:0">${c(k)}</h2>${act ? `<button type="button" class="sact" data-hit="44" aria-label="${strings[act][0]}" style="appearance:none;border:0;background:none;font:inherit;font-size:13px;line-height:16px;font-weight:600;color:var(--primary);padding:14px 8px;margin:-14px -8px;cursor:pointer">${c(act)}</button>` : ''}</div>`
function kvSection(id, k, rows, key, act = '') {
  const row = ([rk, v]) =>
    key
      ? `<div class="kv" style="display:grid;grid-template-columns:${key}px minmax(0,1fr);column-gap:16px;padding:12px 0;align-items:start"><dt class="t-sub muted" style="padding-top:2px">${c(rk)}</dt><dd class="t-sub" style="margin:0;min-width:0">${v}</dd></div>`
      : `<div class="kv" style="display:grid;row-gap:4px;padding:12px 16px"><dt class="t-foot muted">${c(rk)}</dt><dd class="t-body" style="margin:0;min-width:0">${v}</dd></div>`
  return `<section aria-labelledby="${id}" style="margin-top:24px">${sectionHead(id, k, act)}<dl data-keytrack class="${key ? '' : 'group'}" style="margin:0;${key ? 'border-top:1px solid var(--separator)' : ''}">${rows.map(row).join('')}</dl></section>`
}
const person = (key, V) =>
  V.links
    ? `<a href="#" data-hit="44" style="color:var(--primary);text-decoration:none;font-weight:500;padding:12px 0;margin:-12px 0">${d(P[key].name)}</a>`
    : d(P[key].name)
function aboutRows(t, V) {
  const rows = []
  if (t.type === 'DROP') {
    rows.push(['kDrop', person(t.lead, V)])
    rows.push([
      'kSenior',
      t.senior ? person(t.senior, V) : `<span style="color:var(--warning)">${c('noSenior')}</span>`,
    ])
  } else rows.push(['kSenior', person(t.lead, V)])
  rows.push([
    'kHr',
    t.hr.length
      ? `<span class="col" style="gap:4px">${t.hr.map((h) => `<span>${person(h, V)}</span>`).join('')}</span>`
      : c('noHr'),
  ])
  rows.push(['kStatus', t.archived ? pill('pillArchived', 'warn') : pill('pillActive', 'ok')])
  rows.push(['kCreated', d(t.created, ' class="num"')])
  if (t.chat)
    rows.push([
      'kChat',
      `<a href="#" class="row" style="display:inline-flex;gap:6px;color:var(--primary);text-decoration:none;font-weight:500;min-height:44px;margin:-12px 0">${icon('send', { size: 16 })}${c('openChat')}</a>`,
    ])
  if (t.notes) rows.push(['kNotes', d(t.notes, ' style="overflow-wrap:break-word"')])
  return rows
}
function projectRows(id, V) {
  const list = PROJ[id]
  if (!list.length) return `<div class="t-sub muted" style="padding:4px 0">${c('noProjects')}</div>`
  const r = ([ini, name, co, jr]) => {
    const junior = jr
      ? V.hideJuniors
        ? c('juniorSet', ' class="t-foot muted"')
        : `<span class="t-foot muted">${d(P[jr].name)}</span>`
      : c('juniorNone', ' class="t-foot" style="color:var(--warning)"')
    return `<a class="lrow" href="#" data-trow style="display:grid;grid-template-columns:36px minmax(0,1fr) 18px;column-gap:12px;align-items:start;padding:12px 16px;min-height:64px;text-decoration:none;color:inherit;--inset:64px">${avatar(ini, 36, true)}<span class="col" style="gap:2px;min-width:0"><span class="t-body" data-fixture style="font-weight:500;overflow-wrap:anywhere">${name}</span><span class="t-foot muted" data-fixture>${co}</span>${junior}</span><span style="padding-top:3px;display:grid">${icon('chevron-right', { size: 18, cls: 'chev' })}</span></a>`
  }
  return `<div class="group" style="margin:0">${list.map(r).join('')}</div>`
}
function membersSection(id, V, w) {
  const t = T[id]
  const keys = t.members.filter((k) => !(V.hideJuniors && P[k].role === 'JUNIOR'))
  const trigger = !isPhone(w) && V.manage && !t.archived
  const rows = keys
    .map((k) => memberRow(k, V, { trigger, self: V.self === k, lastHr: t.hr.length <= 1 }))
    .join('')
  return `<section aria-labelledby="s-members" style="margin-top:24px">${sectionHead('s-members', 'members', V.manage && !t.archived ? 'addMember' : '')}<div class="group" data-members style="margin:0">${rows}</div></section>`
}
function detailSections(id, V, w, key) {
  const t = T[id]
  return `${kvSection('s-about', 'about', aboutRows(t, V), key, V.manage && !t.archived ? 'edit' : '')}${membersSection(id, V, w)}<section aria-labelledby="s-proj" style="margin-top:24px">${sectionHead('s-proj', 'projects', '')}${projectRows(id, V)}</section>`
}
// Identity: a 56 px team mark (square: a team, not a person), the name as the page h1, the type under it.
function identity(id, w) {
  const t = T[id]
  const size = isWide(w) ? 64 : 56
  return `<div data-identity style="display:grid;grid-template-columns:${size}px minmax(0,1fr);column-gap:16px;align-items:center">${avatar(teamIni(t), size, true, !!t.archived)}<div class="col" style="gap:2px;min-width:0"><h1 class="t-title" style="margin:0;overflow-wrap:anywhere">${d(t.name)}</h1><div class="t-foot muted">${c(t.type === 'DROP' ? 'typeDrop' : 'typeSenior')}</div></div></div>`
}
// The header «Інші дії» holds what has no section slot: change / assign senior (drop team), archive or restore.
const hasMenu = (id, V) => V.archive || (V.manage && T[id].type === 'DROP' && !T[id].archived)

// ---------- Lists ----------
function seg(on, w) {
  const h = isWide(w) ? 32 : 44
  const b = (k, i) =>
    `<button type="button" role="tab" aria-selected="${i === on}" style="appearance:none;border:0;min-height:${h}px;border-radius:8px;font:inherit;font-size:14px;font-weight:600;cursor:pointer;background:${i === on ? 'var(--raised)' : 'transparent'};color:${i === on ? 'var(--fg)' : 'var(--muted-fg)'}">${c(k)}</button>`
  return `<div role="tablist" aria-label="Фільтр команд" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;padding:2px;border-radius:10px;background:var(--surface);border:1px solid var(--border);${isWide(w) ? 'width:300px' : ''}">${['tabActive', 'tabAll', 'tabArchived'].map(b).join('')}</div>`
}
function tools(V, w, { tab = 0, query = '' } = {}) {
  const h = isWide(w) ? 36 : 44
  const search = `<label class="row" style="gap:8px;min-height:${h}px;padding:0 12px;border-radius:10px;background:var(--surface);border:1px solid var(--border);min-width:0"><span class="muted" style="display:grid">${icon('search', { size: 18 })}</span>${query ? d(query, ' class="t-body"') : `<span class="muted t-body" data-copy="searchPh">${strings.searchPh[0]}</span>`}</label>`
  const sort = `<button type="button" class="iconbtn" aria-label="${strings.sort[0]}" aria-haspopup="menu" style="width:${h}px;height:${h}px;border-radius:10px;background:var(--surface);border:1px solid var(--border)">${icon('arrow-up-down', { size: 18 })}</button>`
  return `<div class="col" data-tools style="gap:12px">${V.tabs ? seg(tab, w) : ''}<div style="display:grid;grid-template-columns:minmax(0,1fr) ${h}px;gap:8px">${search}${sort}</div></div>`
}
const createBtn = (w) =>
  `<button type="button" class="btn primary" style="min-height:${isWide(w) ? 36 : 44}px;width:100%">${icon('plus', { size: 18 })}${c('createSenior')}</button>`
const listIds = (V, tab) => (V.tabs ? [ACTIVE_LIST, ALL_LIST, ['delta']][tab] : V.list)
function listRows(V, { tab = 0, selected = '' } = {}) {
  return `<div class="group" style="margin:0">${listIds(V, tab)
    .map((id) => teamRow(id, { selected: id === selected }))
    .join('')}</div>`
}
// Desktop table: a computed column budget (as the users table): projects, then HR, then members leave first.
function deskCols(avail) {
  let cols = [
    ['colTeam', 0],
    ['colLead', 200],
    ['colHr', 200],
    ['colMembers', 112],
    ['colProjects', 96],
    ['colStatus', 112],
  ]
  const need = (cs) => 32 + 200 + cs.slice(1).reduce((s, [, x]) => s + x + 16, 0)
  for (const drop of ['colProjects', 'colHr', 'colMembers'])
    if (need(cols) > avail) cols = cols.filter(([k]) => k !== drop)
  return cols
}
function deskTable(V, avail, { tab = 0, selected = '' } = {}) {
  const cols = deskCols(avail)
  const tracks = cols.map(([, x]) => (x ? `${x}px` : 'minmax(0,1fr)')).join(' ')
  const right = (k) => k === 'colMembers' || k === 'colProjects'
  const head = `<div data-trow style="display:grid;grid-template-columns:${tracks};column-gap:16px;padding:0 16px;height:36px;align-items:center;border-bottom:1px solid var(--separator)">${cols.map(([k]) => `<span class="t-foot muted" style="font-weight:600;${right(k) ? 'text-align:right' : ''}">${c(k)}</span>`).join('')}</div>`
  const cell = (k, id) => {
    const t = T[id]
    if (k === 'colTeam')
      return `<a href="#" class="t-sub" style="font-weight:600;color:${t.archived ? 'var(--muted-fg)' : 'inherit'};text-decoration:none;overflow-wrap:anywhere;line-height:24px">${d(t.name)}</a>`
    if (k === 'colLead')
      return `<span class="col" style="gap:0"><span class="t-sub">${d(P[t.lead].name)}</span><span class="t-foot muted">${c(t.type === 'DROP' ? 'roleDrop' : 'roleSenior')}</span></span>`
    if (k === 'colHr')
      return `<span class="t-sub" style="overflow-wrap:break-word">${d(t.hr.map((h) => P[h].name).join(', '))}</span>`
    if (k === 'colMembers')
      return `<span class="t-sub num" style="text-align:right">${d(String(t.members.length))}</span>`
    if (k === 'colProjects')
      return `<span class="t-sub num" style="text-align:right">${d(String(t.projects))}</span>`
    return `<span>${t.archived ? pill('pillArchived', 'warn') : pill('pillActive', 'ok')}</span>`
  }
  const rows = (ids) =>
    ids
      .map((id) => {
        const sel = id === selected
        return `<div data-trow${sel ? ' aria-current="true"' : ''} style="display:grid;grid-template-columns:${tracks};column-gap:16px;padding:10px 16px;min-height:52px;align-items:start;border-top:1px solid var(--separator);${sel ? 'background:var(--raised);box-shadow:inset 2px 0 0 var(--primary)' : ''}">${cols.map(([k]) => cell(k, id)).join('')}</div>`
      })
      .join('')
  return {
    tracks,
    cols,
    html: (ids, sk = '') =>
      `<div style="border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden"><div>${head}${sk || rows(ids)}</div></div>`,
  }
}
// ---------- Panes and pages per device class ----------
const sk = (wd, hh = 12, r = 4) =>
  `<span class="sk" style="display:block;width:${wd};height:${hh}px;border-radius:${r}px"></span>`
// A skeleton row is the exact size of a team row (84) / a table row (52).
const skTeamRow = () =>
  `<div class="lrow" style="display:grid;grid-template-columns:36px minmax(0,1fr) 88px;column-gap:8px;row-gap:8px;padding:14px 16px;min-height:84px;align-items:start;--inset:60px"><span class="sk" style="width:36px;height:36px;border-radius:10px;grid-row:span 3"></span>${sk('60%', 14)}${sk('100%', 20, 6)}${sk('70%')}<span></span>${sk('50%')}</div>`
const skDeskRows = (cols) =>
  Array.from(
    { length: 4 },
    () =>
      `<div style="display:grid;grid-template-columns:${cols};column-gap:16px;padding:18px 16px;min-height:52px;border-top:1px solid var(--separator)">${cols
        .split(' ')
        .map(() => sk('70%'))
        .join('')}</div>`,
  ).join('')
function notice(ic, tone, title, help, action, tag = 'h2') {
  return `<div role="${tone === 'var(--destructive)' ? 'alert' : 'status'}" class="col" style="gap:8px;align-items:flex-start;padding:16px 0;max-width:520px"><span style="width:44px;height:44px;border-radius:12px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 22 })}</span><${tag} class="t-head" style="margin:8px 0 0">${c(title)}</${tag}>${help ? `<div class="t-sub muted">${c(help)}</div>` : ''}${action ? `<div style="margin-top:8px">${action}</div>` : ''}</div>`
}
const btn2 = (k, ic = '', cls = 'secondary', w = 375) =>
  `<button type="button" class="btn ${cls}" style="min-height:${isWide(w) ? 36 : 44}px">${ic ? icon(ic, { size: 18 }) : ''}${c(k)}</button>`
// List body states: rows, loading, empty, no results, error.
function listBody(V, w, s) {
  if (s.state === 'loading')
    return `<div role="status" aria-busy="true"><span data-copy="loading" style="${SR}">${strings.loading[0]}</span><div class="group" style="margin:0">${Array.from({ length: 3 }, skTeamRow).join('')}</div></div>`
  if (s.state === 'empty')
    return notice(
      'users-round',
      'var(--muted-fg)',
      'emptyTitle',
      V.create ? 'emptyHr' : 'emptyAdmin',
      '',
    )
  if (s.state === 'none')
    return notice(
      'search-x',
      'var(--muted-fg)',
      'noResults',
      'noResultsHelp',
      btn2('reset', 'rotate-ccw', 'secondary', w),
    )
  if (s.state === 'error')
    return notice(
      'circle-alert',
      'var(--destructive)',
      'error',
      'errorHelp',
      btn2('retry', 'rotate-cw', 'secondary', w),
    )
  return listRows(V, s)
}
function listColumn(V, w, s) {
  const create = V.create && isPhone(w) && s.state !== 'error' ? createBtn(w) : ''
  return `${s.banner ? `<div data-foundation style="margin:0 -12px">${offlineBanner()}</div>` : ''}${s.state === 'error' ? '' : tools(V, w, s)}${create ? `<div style="margin-top:12px">${create}</div>` : ''}<div style="margin-top:16px">${listBody(V, w, s)}</div>`
}
function detailBodyState(id, V, w, key, s, withIdentity) {
  if (s.state === 'loading') {
    const sec = (n) =>
      `<section style="margin-top:24px"><div style="height:16px;margin-bottom:16px">${sk('80px', 10)}</div><div class="${key ? '' : 'group'}" style="${key ? 'border-top:1px solid var(--separator)' : ''}">${Array.from({ length: n }, () => (key ? `<div style="display:grid;grid-template-columns:${key}px minmax(0,1fr);column-gap:16px;padding:16px 0">${sk('72px')}${sk('60%')}</div>` : `<div style="display:grid;row-gap:8px;padding:14px 16px">${sk('72px', 10)}${sk('60%')}</div>`)).join('')}</div></section>`
    const size = isWide(w) ? 64 : 56
    const idb = withIdentity
      ? `<div data-identity style="display:grid;grid-template-columns:${size}px minmax(0,1fr);column-gap:16px;align-items:center"><span class="sk" style="width:${size}px;height:${size}px;border-radius:10px"></span><div class="col" style="gap:8px"><h1 style="margin:0;height:28px;display:flex;align-items:center">${sk('160px', 20)}</h1>${sk('110px')}</div></div>`
      : ''
    return `<div role="status" aria-busy="true"><span data-copy="loadingTeam" style="${SR}">${strings.loadingTeam[0]}</span>${idb}${sec(5)}${sec(3)}</div>`
  }
  if (s.state === 'notfound')
    return notice(
      'search-x',
      'var(--muted-fg)',
      'notFound',
      'notFoundHelp',
      btn2('toList', 'arrow-left', 'secondary', w),
      withIdentity ? 'h1' : 'h2',
    )
  const body = detailSections(id, V, w, key)
  return withIdentity
    ? `${identity(id, w)}${body}`
    : body.replace('margin-top:24px', 'margin-top:0')
}
// The pane / panel header of a team: type over the name (h2), then «Інші дії» or «Лише перегляд».
function teamHead(id, V, s, { pad = 24, close = false, back = false } = {}) {
  const t = T[id]
  const ld = s.state === 'loading' || s.state === 'notfound'
  const title = ld
    ? `<span style="height:36px;display:flex;align-items:center">${sk('140px', 14)}</span>`
    : `<span class="t-cap muted" style="font-weight:600">${c(t.type === 'DROP' ? 'typeDrop' : 'typeSenior')}</span><h2 class="t-head" style="margin:0;overflow-wrap:anywhere">${d(t.name)}</h2>`
  const act = ld
    ? ''
    : hasMenu(id, V)
      ? moreBtn(strings.moreActions[0], close ? 36 : 44, close ? 36 : 0)
      : V.manage
        ? ''
        : `<span class="t-cap muted">${c('readOnly')}</span>`
  const x = close
    ? `<button type="button" class="iconbtn" aria-label="Закрити панель" data-hit="36" style="width:36px;height:36px">${icon('x', { size: 18 })}</button>`
    : ''
  const b = back
    ? `<button type="button" class="iconbtn" aria-label="Назад">${icon('chevron-left', { size: 24 })}</button>`
    : ''
  return `<div class="row" data-panehead style="min-height:56px;padding:6px ${pad - 12}px 6px ${back ? 8 : pad}px;gap:8px;border-bottom:1px solid var(--border);flex:none">${b}<div class="grow col" style="min-width:0">${title}</div>${act}${x}</div>`
}
const listHead = (V, w) =>
  `<div class="row" data-panehead style="height:56px;padding:0 12px 0 24px;gap:8px;border-bottom:1px solid var(--border);flex:none"><h1 class="grow t-head" style="margin:0">${c('title')}</h1>${V.create ? `<button type="button" class="btn primary" style="min-height:44px;padding:0 12px">${icon('plus', { size: 18 })}${c('createSenior')}</button>` : ''}</div>`

/** One screen. kind: 'list' | 'detail'. s: { id, tab, query, state, banner, overlay }. */
function screen(w, h, V, kind, s) {
  const id = s.id || V.list[0]
  if (isPhone(w)) {
    let inner
    const nav = tabBar(V.viewer, V.viewer === 'ADMIN' ? 'more' : '/team', { w })
    const pad = `<div style="height:${TABBAR_H + safeBottom(w) + 24}px"></div>`
    if (kind === 'list') {
      const bar = topBar({
        title: `<h1 style="font:inherit;margin:0;display:inline">${c('title')}</h1>`,
        bell: false,
        search: false,
      })
      inner = `${bar}<div class="content" data-screen style="padding:8px 16px 24px">${listColumn(V, w, s)}${pad}</div>${nav}`
    } else {
      const trailing = s.state ? '' : hasMenu(id, V) ? moreBtn(strings.moreActions[0]) : ''
      const bar = topBar({
        back: V.back,
        title: c('teamTitle'),
        bell: false,
        search: false,
        trailing,
      })
      inner = `${bar}${s.banner ? `<div data-foundation style="padding-top:4px">${offlineBanner()}</div>` : ''}<div class="content dtl" data-screen style="padding:8px 16px 24px">${detailBodyState(id, V, w, 0, s, true)}${pad}</div>${nav}`
    }
    return phone({ w, h, inner, overlay: s.overlay || '' })
  }
  if (!isWide(w)) {
    const listPane = `<section style="width:440px;flex:none;display:flex;flex-direction:column;background:var(--bg);min-width:0" aria-label="${strings.title[0]}">${listHead(V, w)}<div data-screen style="flex:1;min-height:0;overflow:hidden;padding:16px 24px 24px">${listColumn(V, w, { ...s, selected: kind === 'detail' && twoPane(w) ? id : '' })}</div></section>`
    const detailOf = (one) =>
      `<section class="grow col" aria-label="${strings.teamTitle[0]}" style="background:var(--bg);min-width:0;${one ? '' : 'border-left:1px solid var(--border)'}">${one ? `<div class="row" data-panehead style="height:56px;padding:0 12px 0 8px;gap:8px;border-bottom:1px solid var(--border);flex:none">${V.back ? `<button type="button" class="iconbtn" aria-label="Назад">${icon('chevron-left', { size: 24 })}</button>` : '<span style="width:16px"></span>'}<div class="grow t-head" data-copy="teamTitle">${strings.teamTitle[0]}</div>${!s.state && hasMenu(id, V) ? moreBtn(strings.moreActions[0]) : ''}</div>` : teamHead(id, V, s)}${s.banner && one ? `<div data-foundation style="padding-top:8px">${offlineBanner()}</div>` : ''}<div data-screen style="flex:1;min-height:0;overflow:hidden;padding:20px 24px 24px">${detailBodyState(id, V, w, one ? KEY.pane : KEY.panel, s, one)}</div></section>`
    const empty = `<section class="grow col" style="background:var(--bg);min-width:0;border-left:1px solid var(--border)"><div data-screen role="status" class="col" style="flex:1;align-items:center;justify-content:center;gap:12px;color:var(--muted-fg)">${icon('users-round', { size: 28 })}${c('selectHint', ' class="t-sub"')}</div></section>`
    if (twoPane(w))
      return tablet({
        w,
        h,
        role: V.viewer,
        active: '/team',
        list: listPane,
        detail: kind === 'detail' ? detailOf(false) : empty,
        overlay: s.overlay || '',
      })
    return tablet({
      w,
      h,
      role: V.viewer,
      active: '/team',
      list:
        kind === 'detail'
          ? detailOf(true).replace('class="grow col"', 'style="width:440px;flex:none;" class="col"')
          : listPane,
      overlay: s.overlay || '',
    })
  }
  // Desktop
  const panelW = w >= 1440 ? 480 : 0
  const colW = Math.min(w - 248 - panelW, w >= 1440 ? 1280 : 9999) - 48
  const crumb = ['Люди', strings.title[0]]
  const h1 = `<h1 style="${SR}">${c('title')}</h1>`
  let content
  let panel = ''
  let overlay = s.overlay || ''
  if (!V.tabs && !V.create) {
    // SENIOR / DROP: their one team as a page (identity on top, sections capped at 720), no table behind it.
    const body = detailBodyState(id, V, w, KEY.pane, s, true)
    content = `<div data-screen style="max-width:720px">${body}</div>`
  } else {
    const tb = deskTable(V, colW - 2, { ...s, selected: kind === 'detail' ? id : '' })
    const tools = `<div class="row" data-tools style="gap:12px">${V.tabs ? seg(s.tab || 0, w) : ''}<label class="row" style="gap:8px;width:280px;min-height:36px;padding:0 12px;border-radius:10px;background:var(--surface);border:1px solid var(--border)"><span class="muted" style="display:grid">${icon('search', { size: 16 })}</span>${s.query ? d(s.query, ' class="t-sub"') : `<span class="muted t-sub" data-copy="searchPh">${strings.searchPh[0]}</span>`}</label><button type="button" class="iconbtn" aria-label="${strings.sort[0]}" aria-haspopup="menu" style="width:36px;height:36px;border-radius:9px;background:var(--surface);border:1px solid var(--border)">${icon('arrow-up-down', { size: 16 })}</button><span class="grow"></span>${s.state ? '' : d(plural(listIds(V, s.tab || 0).length, ['команда', 'команди', 'команд']), ' class="t-foot muted num" role="status" style="white-space:nowrap"')}</div>`
    let table
    if (s.state === 'loading') table = tb.html([], skDeskRows(tb.tracks))
    else if (s.state === 'error' || s.state === 'empty' || s.state === 'none')
      table = listBody(V, w, s)
    else table = tb.html(listIds(V, s.tab || 0))
    content = `<div data-screen class="col" style="gap:16px">${h1}${s.banner ? `<div data-foundation>${offlineBanner()}</div>` : ''}${tools}${table}</div>`
    if (kind === 'detail') {
      const body = `${teamHead(id, V, s, { close: true })}<div data-screen style="flex:1;min-height:0;overflow:hidden;padding:20px 24px 24px">${detailBodyState(id, V, w, KEY.panel, s, false)}</div>`
      if (panelW)
        panel = `<aside aria-label="${strings.teamTitle[0]}" style="width:${panelW}px;flex:none;display:flex;flex-direction:column;border-left:1px solid var(--border);background:var(--bg)">${body}</aside>`
      else
        overlay = `<div data-ov><div class="scrim" style="z-index:70"></div><aside role="dialog" aria-modal="true" aria-label="${strings.teamTitle[0]}" style="position:absolute;top:0;right:0;bottom:0;width:420px;z-index:75;display:flex;flex-direction:column;background:var(--bg);border-left:1px solid var(--border);box-shadow:-20px 0 60px oklch(0 0 0 / 0.5)">${body}</aside></div>${overlay}`
    }
  }
  if (!V.tabs && !V.create) content = `${content}`
  let html = desktop({
    w,
    h,
    role: V.viewer,
    active: '/team',
    crumb,
    cta: strings.createSenior[0],
    content,
    panel,
    overlay,
  })
  if (!V.create)
    html = html.replace(/<span class="btn primary"[^]*?C<\/span><\/span>(?=<\/header>)/, '')
  return html
}

// ---------- Overlays ----------
function floatPos(w) {
  return isPhone(w)
    ? `left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16}px`
    : `right:24px;bottom:${isWide(w) ? 24 : 40}px;width:380px`
}
function snackbar(w, k) {
  return `<div data-ov class="toast" role="status" data-snackbar="6000" style="position:absolute;${floatPos(w)};z-index:44;min-height:56px;overflow:hidden;display:flex;align-items:center;gap:12px;padding:0 8px 0 14px"><span style="color:var(--positive);display:grid">${icon('circle-check', { size: 20 })}</span><span class="grow t-sub">${c(k)}</span><button type="button" class="btn ghost" style="color:var(--primary);min-height:44px;padding:0 10px;font-size:15px">${c('undo')}</button><i style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary);opacity:0.7"></i></div>`
}
/** Phone: a bottom sheet; tablet and desktop: a centred dialog, 480 wide. Footer: «Скасувати» + the action. */
function sheet(w, titleKey, body, doKey, { danger = false, help = '' } = {}) {
  const bh = isWide(w) ? 40 : 48
  const foot = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:20px"><button type="button" class="btn secondary" style="min-height:${bh}px">${c('cancel')}</button><button type="button" class="btn ${danger ? 'destructive' : 'primary'}" style="min-height:${bh}px">${c(doKey)}</button></div>`
  const inner = `<h2 id="sh-t" class="t-head" style="margin:0">${c(titleKey)}</h2>${help ? `<div class="t-sub muted" style="margin-top:6px">${c(help)}</div>` : ''}<div style="margin-top:16px">${body}</div>${foot}`
  return isPhone(w)
    ? `<div data-ov><div class="scrim" style="z-index:70"></div><div role="dialog" aria-modal="true" aria-labelledby="sh-t" style="position:absolute;left:0;right:0;bottom:0;z-index:75;background:var(--popover);border-radius:16px 16px 0 0;border-top:1px solid var(--border);padding:12px 16px ${16 + safeBottom(w)}px"><div aria-hidden="true" style="width:36px;height:5px;border-radius:3px;background:var(--secondary);margin:0 auto 16px"></div>${inner}</div></div>`
    : `<div data-ov><div class="scrim" style="z-index:80"></div><div role="dialog" aria-modal="true" aria-labelledby="sh-t" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;z-index:90;background:var(--popover);border:1px solid oklch(0.28 0.006 85);border-radius:16px;box-shadow:0 30px 80px oklch(0 0 0 / 0.7);padding:24px">${inner}</div></div>`
}
const F = (o) => field({ ...o, id: o.id || 'f' + Math.random().toString(36).slice(2, 6) })
function editSheet(w, V) {
  const fields = [
    F({ label: c('fName'), value: d('Альфа'), id: 'f-name' }),
    F({
      label: c('fChat'),
      value: d('https://t.me/+alfa_team'),
      hint: c('fChatHint'),
      id: 'f-chat',
    }),
    F({
      label: `${c('fNotes')} ${c('optional', ' class="muted" style="font-weight:400"')}`,
      value: d(T.alfa.notes),
      id: 'f-notes',
    }),
  ]
  // The share override is money: ADMIN only (teams.service rejects it from anyone else), it confirms on save.
  if (V.viewer === 'ADMIN')
    fields.push(
      F({
        label: `${c('fShare')} ${c('optional', ' class="muted" style="font-weight:400"')}`,
        value: d('35'),
        suffix: d('%', ' class="muted"'),
        hint: c('fShareHint'),
        id: 'f-share',
        attrs: 'inputmode="decimal"',
      }),
    )
  return sheet(w, 'editTitle', `<div class="col" style="gap:12px">${fields.join('')}</div>`, 'save')
}
function confirmShare(w) {
  let html = moneyEditConfirm(w, {
    title: strings.fShare[0],
    date: T.alfa.name,
    was: '30%',
    next: '35%',
    diff: '+5%',
    wide: !isPhone(w),
    touch: !isWide(w),
  })
  html = html.replace('Змінити суму?', 'Змінити частку?')
  return `<div data-ov data-foundation>${html}</div>`
}
const pairGrid = (rows) =>
  `<dl style="display:grid;grid-template-columns:96px minmax(0,1fr);row-gap:10px;column-gap:16px;margin:0;padding:14px 16px;border-radius:12px;background:var(--surface);border:1px solid var(--border)">${rows.map(([k, v]) => `<dt class="t-foot muted" style="padding-top:2px">${c(k)}</dt><dd class="t-sub" style="margin:0;min-width:0;overflow-wrap:anywhere">${v}</dd>`).join('')}</dl>`
function rotateSheet(w) {
  const pick = F({
    label: c('newSenior'),
    value: d('Роман Шевчук'),
    tag: 'button',
    suffix: icon('chevron-down', { size: 18 }),
    id: 'f-sen',
  })
  return sheet(
    w,
    'rotateSenior',
    `${pick}${pairGrid([
      ['was', d(P.SENIOR2.name)],
      ['next', d(P.SENIOR4.name, ' style="font-weight:600"')],
    ])}`,
    'rotateDo',
    { help: 'rotateHelp' },
  )
}
function archiveSheet(w) {
  return sheet(
    w,
    'archiveTitle',
    `<div class="t-foot muted" style="margin-bottom:8px">${c('archiveImpact')}</div>${pairGrid([
      ['impactMembers', d('4', ' class="num"')],
      ['impactProjects', d('2', ' class="num"')],
    ]).replace('grid-template-columns:96px', 'grid-template-columns:200px')}`,
    'archiveDo',
    { danger: true },
  )
}
function addSheet(w) {
  const opt = (key, on, dis = '') => {
    const x = P[key]
    return `<label class="lrow" style="display:grid;grid-template-columns:24px 36px minmax(0,1fr);column-gap:12px;align-items:center;padding:10px 16px;min-height:60px;${dis ? 'opacity:0.55' : ''}"><span aria-hidden="true" style="width:22px;height:22px;border-radius:6px;border:2px solid ${on ? 'var(--primary)' : 'var(--input-border)'};background:${on ? 'var(--primary)' : 'transparent'};display:grid;place-items:center;color:var(--primary-fg)">${on ? icon('check', { size: 14, stroke: 3 }) : ''}</span>${avatar(x.i, 36)}<span class="col" style="gap:2px;min-width:0"><span class="t-body" data-fixture style="font-weight:500">${x.name}</span>${dis ? c(dis, ' class="t-foot muted"') : c(ROLE_KEY[x.role], ' class="t-foot muted"')}</span></label>`
  }
  const search = `<label class="row" style="gap:8px;min-height:44px;padding:0 12px;border-radius:10px;background:var(--surface);border:1px solid var(--border)"><span class="muted" style="display:grid">${icon('search', { size: 18 })}</span><span class="muted t-body" data-copy="addSearch">${strings.addSearch[0]}</span></label>`
  return sheet(
    w,
    'addTitle',
    `${search}<div class="group" style="margin-top:12px">${opt('HR2', true)}${opt('JUNIOR2', true)}${opt('SENIOR3', false, 'hasSenior')}</div>`,
    'addCount',
    { help: 'addHelp' },
  )
}
function createSheet(w) {
  const f = [
    F({ label: c('csName'), value: d('Марко Литвин'), id: 'c-n' }),
    F({ label: c('csEmail'), value: d('marko.lytvyn@cheekycheese.example'), id: 'c-e' }),
    F({
      label: `${c('csPhone')} ${c('optional', ' class="muted" style="font-weight:400"')}`,
      value: d('+380 67 000 00 41'),
      id: 'c-p',
    }),
    F({
      label: c('csShare'),
      value: d('30'),
      suffix: d('%', ' class="muted"'),
      id: 'c-s',
      attrs: 'inputmode="decimal"',
    }),
  ]
  return sheet(w, 'csTitle', `<div class="col" style="gap:12px">${f.join('')}</div>`, 'csDo', {
    help: 'csHelp',
  })
}

// ---------- The frame matrix ----------
const heightOf = (w, tall) =>
  isPhone(w) ? (tall ? 1500 : w <= 320 ? 568 : 812) : isWide(w) ? 900 : tall ? 1180 : 1024
function frame(name, w, v, kind, s = {}, { tall = false, team } = {}) {
  const V = VARIANTS[v]
  const h = heightOf(w, tall)
  const st = { ...s }
  if (typeof st.overlay === 'function') st.overlay = st.overlay(w, V)
  return {
    name: `${name}-${w}`,
    base: name,
    width: w,
    height: h,
    lang: 'uk',
    variant: v,
    forbid: forbidden(v, team || s.id || V.list[0]),
    html: page(screen(w, h, V, kind, st), { width: w }),
  }
}
export function frames() {
  const out = []
  for (const w of widths) {
    const L = (n, v, s = {}) => out.push(frame(n, w, v, 'list', s))
    const D = (n, v, s = {}) =>
      out.push(frame(n, w, v, 'detail', s, { tall: !s.overlay && !s.state }))
    L('list-admin', 'admin')
    L('list-admin-all', 'admin', { tab: 1 })
    L('list-admin-archive', 'admin', { tab: 2 })
    L('list-hr', 'hr')
    D('detail-admin', 'admin', { id: 'alfa' })
    D('detail-admin-drop', 'admin', { id: 'beta' })
    D('detail-admin-archived', 'admin', { id: 'delta', tab: 1 })
    D('detail-hr', 'hr', { id: 'alfa' })
    D('detail-hr-drop', 'hr', { id: 'beta' })
    D('detail-senior', 'senior', { id: 'alfa' })
    D('detail-drop', 'drop', { id: 'beta' })
    L('state-list-loading', 'admin', { state: 'loading' })
    L('state-list-empty', 'hr', { state: 'empty' })
    L('state-no-results', 'admin', { state: 'none', query: 'Омега' })
    L('state-list-error', 'admin', { state: 'error' })
    D('state-detail-loading', 'admin', { id: 'alfa', state: 'loading' })
    D('state-not-found', 'admin', { id: 'alfa', state: 'notfound' })
    L('state-offline', 'hr', { banner: true })
    D('flow-edit', 'admin', { id: 'alfa', overlay: (w2, V) => editSheet(w2, V) })
    D('flow-confirm-share', 'admin', { id: 'alfa', overlay: (w2) => confirmShare(w2) })
    D('flow-saved', 'admin', { id: 'alfa', overlay: (w2) => snackbar(w2, 'savedTeam') })
    D('flow-add-member', 'hr', { id: 'alfa', overlay: (w2) => addSheet(w2) })
    D('flow-rotate', 'hr', { id: 'beta', overlay: (w2) => rotateSheet(w2) })
    D('flow-archive', 'admin', { id: 'alfa', overlay: (w2) => archiveSheet(w2) })
    D('flow-removed', 'admin', { id: 'beta', overlay: (w2) => snackbar(w2, 'removed') })
    L('flow-create-senior', 'hr', { overlay: (w2) => createSheet(w2) })
  }
  return out
}
