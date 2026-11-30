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
  emptyHr: ['Створіть сеньйора, і команда з’явиться тут.', 'Create a senior and the team will appear here.'],
  emptyAdmin: ['Команда з’являється, коли в систему додають сеньйора.', 'A team appears when a senior is added.'],
  noResults: ['Нічого не знайдено', 'Nothing found'],
  noResultsHelp: ['Змініть запит або скиньте фільтр.', 'Change the search or reset the filter.'],
  reset: ['Скинути', 'Reset'],
  archiveEmpty: ['В архіві немає команд', 'No archived teams'],
  error: ['Не вдалося завантажити команди', 'Could not load teams'],
  errorHelp: ['Перевірте з’єднання і спробуйте ще раз.', 'Check your connection and try again.'],
  retry: ['Спробувати ще раз', 'Try again'],
  notFound: ['Команду не знайдено', 'Team not found'],
  notFoundHelp: ['Можливо, її архівували або у вас немає доступу.', 'It may be archived, or you have no access to it.'],
  toList: ['До списку команд', 'Back to teams'],
  // Edit team
  editTitle: ['Редагувати команду', 'Edit team'],
  fName: ['Назва', 'Name'],
  fChat: ['Посилання на Telegram-чат', 'Telegram chat link'],
  fChatHint: ['Починається з https://t.me/', 'Starts with https://t.me/'],
  fNotes: ['Нотатки', 'Notes'],
  optional: ['(необов’язково)', '(optional)'],
  fShare: ['Частка сеньйора в команді', 'Senior share in this team'],
  fShareHint: ['Порожньо: діє частка з профілю сеньйора', 'Empty: the share from the senior profile applies'],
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
  rotateHelp: ['Поточного сеньйора буде знято з команди. Дроп та інші учасники залишаються.', 'The current senior leaves the team. The drop and other members stay.'],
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
  csHelp: ['Буде створено акаунт сеньйора і команду, де ви HR.', 'This creates a senior account and a team where you are the HR.'],
  csName: ['Ім’я та прізвище', 'Full name'],
  csEmail: ['Робоча пошта', 'Work email'],
  csPhone: ['Телефон', 'Phone'],
  csShare: ['Частка сеньйора, %', 'Senior share, %'],
  csDo: ['Створити', 'Create'],
}

// ---------- People and teams (invented). Exactly two company partners: the two admins. ----------
const P = {
  ADMIN: { i: 'ВК', name: 'Віктор Кравець', role: 'ADMIN' },
  HR: { i: 'ОБ', name: 'Оксана Бойко', role: 'HR', mail: 'oksana.boiko@cheekycheese.example', seen: 'online' },
  HR2: { i: 'ТМ', name: 'Тарас Мельничук', role: 'HR', mail: 'taras.melnychuk@cheekycheese.example', seen: 'Учора' },
  SENIOR: { i: 'ОК', name: 'Олексій Коваленко', role: 'SENIOR', mail: 'oleksii.kovalenko@cheekycheese.example', seen: 'online' },
  SENIOR2: { i: 'ЮГ', name: 'Юлія Гнатюк', role: 'SENIOR', mail: 'yuliia.hnatiuk@cheekycheese.example', seen: '2 год тому' },
  SENIOR3: { i: 'МБ', name: 'Максим Бондар', role: 'SENIOR', mail: 'maksym.bondar@cheekycheese.example', seen: '12 листопада' },
  SENIOR4: { i: 'РШ', name: 'Роман Шевчук', role: 'SENIOR', mail: 'roman.shevchuk@cheekycheese.example', seen: '3 вересня' },
  JUNIOR: { i: 'ІС', name: 'Ігор Сидоренко', role: 'JUNIOR', mail: 'ihor.sydorenko@cheekycheese.example', seen: '25 хв тому' },
  JUNIOR2: { i: 'СТ', name: 'Софія Ткаченко-Вербицька', role: 'JUNIOR', mail: 'sofiia.tkachenko-verbytska@cheekycheese.example', seen: '4 дні тому' },
  DROP: { i: 'ДМ', name: 'Денис Мороз', role: 'DROP', mail: 'denys.moroz@cheekycheese.example', seen: 'online' },
}
const T = {
  alfa: { name: 'Альфа', type: 'SENIOR', lead: 'SENIOR', hr: ['HR'], members: ['SENIOR', 'HR', 'JUNIOR', 'JUNIOR2'], projects: 2, created: '14 січня 2025', chat: true, notes: 'Щопонеділка синк о 10:00.' },
  beta: { name: 'Бета', type: 'DROP', lead: 'DROP', senior: 'SENIOR2', hr: ['HR', 'HR2'], members: ['DROP', 'SENIOR2', 'HR', 'HR2'], projects: 1, created: '3 березня 2026', chat: true },
  gamma: { name: 'Гамма, підтримка мобільного застосунку та внутрішніх сервісів', type: 'SENIOR', lead: 'SENIOR3', hr: ['HR2'], members: ['SENIOR3', 'HR2'], projects: 0, created: '20 травня 2026', chat: false },
  delta: { name: 'Дельта', type: 'SENIOR', lead: 'SENIOR4', hr: ['HR'], members: ['SENIOR4', 'HR'], projects: 0, created: '2 лютого 2025', chat: false, archived: true },
}
const ACTIVE_LIST = ['alfa', 'beta', 'gamma']
const ALL_LIST = ['alfa', 'beta', 'delta', 'gamma']

// ---------- The viewer matrix (from team-access / teams.service findAll + mapTeam and the web route). ----------
// list: which teams the list shows. tabs: ADMIN only. manage: add member + edit (ADMIN, HR of the team).
// archive: ADMIN only. rotate: drop team + manage. hideJuniors: SENIOR viewer (mapTeam drops junior rows).
// links: member names open the profile (a DROP viewer has no profile access, names are plain text).
// back: the detail has a way back to the list (SENIOR and DROP land on their one team, no list behind it).
export const VARIANTS = {
  admin: { viewer: 'ADMIN', list: ACTIVE_LIST, tabs: true, manage: true, archive: true, links: true, back: true },
  hr: { viewer: 'HR', self: 'HR', list: ['alfa', 'beta'], create: true, manage: true, links: true, back: true },
  senior: { viewer: 'SENIOR', self: 'SENIOR', list: ['alfa'], hideJuniors: true, links: true, back: false },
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
const SR = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'
const ROLE_KEY = { ADMIN: 'roleAdmin', SENIOR: 'roleSenior', JUNIOR: 'roleJunior', HR: 'roleHr', DROP: 'roleDrop' }
const avatar = (ini, size = 36, square = false, muted = false) =>
  `<span data-fixture aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:${square ? 10 : size / 2}px;background:${muted ? 'var(--surface)' : 'var(--yellow-subtle)'};color:${muted ? 'var(--muted-fg)' : 'var(--primary)'};display:grid;place-items:center;font-size:${Math.round(size * 0.36)}px;font-weight:700;flex:none">${ini}</span>`
const pill = (k, tone = '') =>
  `<span class="pill ${tone}" style="height:24px;padding:0 8px;border-radius:6px;font-size:13px;white-space:nowrap">${c(k)}</span>`
const teamIni = (t) => t.name.slice(0, 2).toUpperCase()
const moreBtn = (label, size = 44, hit = 0) =>
  `<button type="button" class="iconbtn" aria-label="${label}" aria-haspopup="menu"${hit ? ` data-hit="${hit}"` : ''} style="width:${size}px;height:${size}px">${icon('ellipsis', { size: 20 })}</button>`
const plural = (n, [one, few, many]) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`
const membersCount = (t) => d(plural(t.members.length, ['учасник', 'учасники', 'учасників']), ' class="num"')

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
function memberRow(key, V, { trigger = false, self = false } = {}) {
  const x = P[key]
  const tag = V.links ? 'a' : 'div'
  const label = `${x.name}, ${strings[ROLE_KEY[x.role]][0]}, ${strings.presenceHead[0]}: ${x.seen === 'online' ? strings.online[0] : x.seen}`
  const you = self ? `<span class="pill y" style="height:20px;font-size:11px;font-weight:600;padding:0 6px;margin-left:6px;vertical-align:2px">${c('you')}</span>` : ''
  const removable = trigger && V.manage && x.role !== 'SENIOR' && x.role !== 'JUNIOR' && x.role !== 'DROP' && (V.viewer === 'ADMIN' || self)
  const slot = trigger
    ? removable
      ? `<button type="button" class="iconbtn" aria-label="${strings.moreActions[0]}: ${x.name}" aria-haspopup="menu" style="width:44px;height:44px;margin:-2px 0">${icon('ellipsis', { size: 20 })}</button>`
      : '<span aria-hidden="true"></span>'
    : ''
  const tracks = `36px minmax(0,1fr) ${PRESENCE_W}px${trigger ? ' 44px' : ''}`
  return `<div class="lrow" data-trow style="display:grid;grid-template-columns:${tracks};column-gap:8px;align-items:start;padding:12px ${trigger ? 8 : 16}px 12px 16px;min-height:64px;--inset:60px"><span data-track="avatar" style="grid-row:span 3">${avatar(x.i, 36)}</span><${tag}${tag === 'a' ? ' href="#"' : ''} aria-label="${label}" class="t-body" data-track="name" style="font-weight:500;color:inherit;text-decoration:none;line-height:24px;min-width:0;overflow-wrap:anywhere">${d(x.name)}${you}</${tag}>${presence(x)}${slot}<span class="t-foot muted" data-track="role" style="grid-column:2/${trigger ? '-2' : '-1'};font-weight:500">${c(ROLE_KEY[x.role])}</span><span class="t-foot muted" data-track="mail" style="grid-column:2/${trigger ? '-2' : '-1'};overflow-wrap:anywhere">${d(x.mail.replace('@', '<wbr>@'))}</span></div>`
}

/**
 * Team list row (phone, list pane): 36 team mark | name (wraps) + lead + HR lines | 88 px end track: the type or
 * archive pill on line 1, the member count on line 2. The pill never follows the name.
 */
function teamRow(id, { selected = false } = {}) {
  const t = T[id]
  const lead = t.type === 'DROP' ? ['leadDrop', P[t.lead].name] : ['leadSenior', P[t.lead].name]
  const pl = t.archived ? pill('pillArchived', 'warn') : t.type === 'DROP' ? pill('pillDrop') : '<span></span>'
  const bg = selected ? 'var(--raised);box-shadow:inset 2px 0 0 var(--primary)' : 'var(--card)'
  return `<a class="lrow" href="#" data-trow${selected ? ' aria-current="true"' : ''} aria-label="${t.name}" style="display:grid;grid-template-columns:36px minmax(0,1fr) 88px;column-gap:8px;row-gap:2px;align-items:start;padding:12px 16px;min-height:84px;text-decoration:none;color:inherit;background:${bg};--inset:60px"><span style="grid-row:span 3">${avatar(teamIni(t), 36, true, !!t.archived)}</span><span class="t-body" data-fixture style="font-weight:600;line-height:24px;overflow-wrap:anywhere;${t.archived ? 'color:var(--muted-fg)' : ''}">${t.name}</span><span data-edge="end" style="display:flex;justify-content:flex-end">${pl}</span><span class="t-foot muted">${c(lead[0])} ${d(lead[1])}</span><span class="t-foot muted" data-edge="end" style="text-align:right;white-space:nowrap">${membersCount(t)}</span><span class="t-foot muted" style="grid-column:2/-1">${c('hrLabel')} ${d(t.hr.map((h) => P[h].name).join(', '))}</span></a>`
}
